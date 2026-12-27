use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

const SIMPLE_CACHE_HEADER_MAGIC: u64 = 0xfcfb_6d1b_a772_5c30;
const SIMPLE_CACHE_EOF_MAGIC: u64 = 0xf4fa_6f45_970d_41d8;
const SIMPLE_CACHE_INDEX_MAGIC: u64 = 0x656e_7465_7220_796f;
const SIMPLE_CACHE_INDEX_HEADER_LEN: usize = 40;
const SIMPLE_CACHE_INDEX_ENTRY_LEN: usize = 24;
const WIN_TO_UNIX_EPOCH_US: u64 = 11_644_473_600_000_000;
const SIMPLE_CACHE_HEADER_LEN: usize = 24;
const SIMPLE_CACHE_EOF_LEN: usize = 24;
const SIMPLE_CACHE_FLAG_HAS_KEY_SHA256: u32 = 2;

const CURRENT_VIEW_BURST_MS: u64 = 120_000; // 2 minutes
const CURRENT_VIEW_FALLBACK_MS: u64 = 600_000; // 10 minutes
const TODAY_WINDOW_MS: u64 = 86_400_000; // 24 hours

const MAX_IMAGE_BYTES: u64 = 40 * 1024 * 1024;
const MIN_IMAGE_BYTES: u64 = 12_000;
const MAX_VIDEO_BYTES: u64 = 50 * 1024 * 1024;
const MIN_VIDEO_BYTES: u64 = 50_000;
const INLINE_THUMB_MAX_BYTES: usize = 220 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct ZaloMediaItem {
    pub id: String,
    pub path: String,
    pub source: String,
    pub kind: String,
    pub ext: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub display_name: String,
    pub thumb_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ZaloMediaListResult {
    pub zalo_detected: bool,
    pub items: Vec<ZaloMediaItem>,
    pub scanned_dirs: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ZaloVideoPayload {
    pub base64: String,
    pub ext: String,
    pub mime_type: String,
    pub filename: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone)]
struct CandidateFile {
    path: PathBuf,
    source: &'static str,
    modified_ms: u64,
    size_bytes: u64,
}

#[derive(Debug, Clone)]
struct ParsedCacheHeader {
    key: String,
    body_start: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DetectedMedia {
    Image {
        ext: &'static str,
        mime: &'static str,
    },
    Video {
        ext: &'static str,
        mime: &'static str,
    },
}

fn read_u32_le(buf: &[u8], offset: usize) -> Option<u32> {
    let slice = buf.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u64_le(buf: &[u8], offset: usize) -> Option<u64> {
    let slice = buf.get(offset..offset + 8)?;
    Some(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

pub(crate) fn is_jxl_bytes(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0x0A])
        || bytes.starts_with(&[
            0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A,
        ])
}

fn parse_simple_cache_header(buf: &[u8]) -> Option<ParsedCacheHeader> {
    if buf.len() < SIMPLE_CACHE_HEADER_LEN {
        return None;
    }
    let magic = read_u64_le(buf, 0)?;
    if magic != SIMPLE_CACHE_HEADER_MAGIC {
        return None;
    }
    let key_len = read_u32_le(buf, 12)? as usize;
    if key_len == 0 || key_len > 16 * 1024 {
        return None;
    }
    let body_start = SIMPLE_CACHE_HEADER_LEN.checked_add(key_len)?;
    let key_end = body_start.min(buf.len());
    let key_bytes = buf.get(SIMPLE_CACHE_HEADER_LEN..key_end)?;
    let key = String::from_utf8_lossy(key_bytes).to_string();
    Some(ParsedCacheHeader { key, body_start })
}

pub(crate) fn extract_simple_cache_stream1(raw: &[u8]) -> Option<(&[u8], String)> {
    let header = parse_simple_cache_header(raw)?;
    if raw.len() < header.body_start.saturating_add(SIMPLE_CACHE_EOF_LEN * 2) {
        return None;
    }

    let eof0_pos = raw.len().checked_sub(SIMPLE_CACHE_EOF_LEN)?;
    let eof0_magic = read_u64_le(raw, eof0_pos)?;
    if eof0_magic != SIMPLE_CACHE_EOF_MAGIC {
        return None;
    }
    let flags0 = read_u32_le(raw, eof0_pos + 8)?;
    let sz0 = read_u32_le(raw, eof0_pos + 16)? as usize;
    let sha_extra = if (flags0 & SIMPLE_CACHE_FLAG_HAS_KEY_SHA256) != 0 {
        32usize
    } else {
        0usize
    };

    let s1_eof_pos = eof0_pos
        .checked_sub(sha_extra)?
        .checked_sub(sz0)?
        .checked_sub(SIMPLE_CACHE_EOF_LEN)?;
    if s1_eof_pos <= header.body_start {
        return None;
    }

    let eof1_magic = read_u64_le(raw, s1_eof_pos)?;
    if eof1_magic != SIMPLE_CACHE_EOF_MAGIC {
        return None;
    }

    let payload = raw.get(header.body_start..s1_eof_pos)?;
    if payload.is_empty() {
        return None;
    }
    Some((payload, header.key))
}

fn detect_media_magic(bytes: &[u8]) -> Option<DetectedMedia> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(DetectedMedia::Image {
            ext: "jpg",
            mime: "image/jpeg",
        });
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        return Some(DetectedMedia::Image {
            ext: "png",
            mime: "image/png",
        });
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(DetectedMedia::Image {
            ext: "webp",
            mime: "image/webp",
        });
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(DetectedMedia::Image {
            ext: "gif",
            mime: "image/gif",
        });
    }
    if is_jxl_bytes(bytes) {
        return Some(DetectedMedia::Image {
            ext: "jxl",
            mime: "image/jxl",
        });
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if matches!(
            brand,
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis" | b"mif1" | b"msf1" | b"avif"
        ) {
            let is_avif = brand == b"avif";
            return Some(DetectedMedia::Image {
                ext: if is_avif { "avif" } else { "heic" },
                mime: if is_avif { "image/avif" } else { "image/heic" },
            });
        }
        if brand == b"qt  " {
            return Some(DetectedMedia::Video {
                ext: "mov",
                mime: "video/quicktime",
            });
        }
        return Some(DetectedMedia::Video {
            ext: "mp4",
            mime: "video/mp4",
        });
    }
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return Some(DetectedMedia::Video {
            ext: "webm",
            mime: "video/webm",
        });
    }
    None
}

fn should_skip_cache_url(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    const SKIP_SUBSTRS: &[&str] = &[
        "avatar",
        "/ava/",
        "/ava_",
        "sticker",
        "emoji",
        "/s120/",
        "/s160/",
        "/s240/",
        "favicon",
        "icon",
        ".js",
        ".mjs",
        ".css",
        ".html",
        ".json",
        ".woff",
        ".svg",
        "zaloprofile",
    ];
    if SKIP_SUBSTRS.iter().any(|s| lower.contains(s)) {
        return true;
    }
    false
}

fn should_skip_path(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    const SKIP_PARTS: &[&str] = &[
        "/sticker/",
        "\\sticker\\",
        "/richthumb/",
        "\\richthumb\\",
        "/zinstant/",
        "\\zinstant\\",
        "/resource/",
        "\\resource\\",
        "/filethumb/",
        "\\filethumb\\",
        "/filenoise/",
        "\\filenoise\\",
        "/.rescache",
        "\\.rescache",
        "/index-dir",
        "\\index-dir",
        "/.ds_store",
    ];
    SKIP_PARTS.iter().any(|p| lower.contains(p))
}

fn display_name_from_cache_key(key: &str, ext: &str, modified_ms: u64) -> String {
    let stripped = key
        .split('?')
        .next()
        .unwrap_or(key)
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim();
    if !stripped.is_empty() && stripped.len() <= 48 {
        if stripped.contains('.') {
            return stripped.to_string();
        }
        return format!("{stripped}.{ext}");
    }
    format!("zalo_{modified_ms}.{ext}")
}

fn file_modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_simple_cache_index(raw: &[u8]) -> HashMap<u64, u64> {
    let mut map = HashMap::new();
    if raw.len() < SIMPLE_CACHE_INDEX_HEADER_LEN {
        return map;
    }
    let Some(magic) = read_u64_le(raw, 8) else {
        return map;
    };
    if magic != SIMPLE_CACHE_INDEX_MAGIC {
        return map;
    }
    let Some(count) = read_u64_le(raw, 20) else {
        return map;
    };
    let max_possible = (raw.len() - SIMPLE_CACHE_INDEX_HEADER_LEN) / SIMPLE_CACHE_INDEX_ENTRY_LEN;
    let entry_count = (count as usize).min(max_possible);
    map.reserve(entry_count);

    for i in 0..entry_count {
        let base = SIMPLE_CACHE_INDEX_HEADER_LEN + i * SIMPLE_CACHE_INDEX_ENTRY_LEN;
        let (Some(entry_hash), Some(last_used_us)) = (read_u64_le(raw, base), read_u64_le(raw, base + 8)) else {
            break;
        };
        if last_used_us > WIN_TO_UNIX_EPOCH_US {
            let unix_ms = (last_used_us - WIN_TO_UNIX_EPOCH_US) / 1_000;
            map.insert(entry_hash, unix_ms);
        }
    }
    map
}

fn load_simple_cache_index_map(cache_dir: &Path) -> HashMap<u64, u64> {
    let idx_path = cache_dir.join("index-dir").join("the-real-index");
    let Ok(raw) = fs::read(&idx_path) else {
        return HashMap::new();
    };
    parse_simple_cache_index(&raw)
}

fn collect_files_bounded(
    dir: &Path,
    source: &'static str,
    max_depth: usize,
    want_images: bool,
    want_videos: bool,
    cache_index: Option<&HashMap<u64, u64>>,
    out: &mut Vec<CandidateFile>,
) {
    if max_depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let min_size = match (want_images, want_videos) {
        (true, false) => MIN_IMAGE_BYTES,
        (false, true) => MIN_VIDEO_BYTES,
        _ => MIN_IMAGE_BYTES.min(MIN_VIDEO_BYTES),
    };
    let max_size = match (want_images, want_videos) {
        (true, false) => MAX_IMAGE_BYTES,
        (false, true) => MAX_VIDEO_BYTES,
        _ => MAX_IMAGE_BYTES.max(MAX_VIDEO_BYTES),
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if should_skip_path(&path) {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            collect_files_bounded(
                &path,
                source,
                max_depth - 1,
                want_images,
                want_videos,
                cache_index,
                out,
            );
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let mut viewed_ms_override: u64 = 0;
        if source == "cache" {
            let name = entry.file_name().to_string_lossy().to_string();
            let Some(hex_part) = name.strip_suffix("_0") else {
                continue;
            };
            if let Some(idx_map) = cache_index {
                if let Ok(entry_hash) = u64::from_str_radix(hex_part, 16) {
                    if let Some(&last_used_ms) = idx_map.get(&entry_hash) {
                        viewed_ms_override = last_used_ms;
                    }
                }
            }
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size = meta.len();
        if size < min_size || size > max_size {
            continue;
        }
        let mtime_ms = file_modified_ms(&meta);
        out.push(CandidateFile {
            path,
            source,
            modified_ms: viewed_ms_override.max(mtime_ms),
            size_bytes: size,
        });
    }
}

fn zalo_scan_roots(want_images: bool, want_videos: bool) -> Vec<(PathBuf, &'static str, usize)> {
    let mut roots: Vec<(PathBuf, &'static str, usize)> = Vec::new();

    #[cfg(target_os = "macos")]
    if let Some(home_os) = std::env::var_os("HOME") {
        let home = PathBuf::from(home_os);
        let app_support = home.join("Library").join("Application Support");
        let zalo_data = app_support.join("ZaloData");

        roots.push((zalo_data.join("Cache").join("Cache_Data"), "cache", 1));
        roots.push((
            zalo_data
                .join("Partitions")
                .join("zalo")
                .join("Cache")
                .join("Cache_Data"),
            "cache",
            1,
        ));
        roots.push((
            app_support.join("ZaloPC").join("Cache").join("Cache_Data"),
            "cache",
            1,
        ));

        let media_dir = zalo_data.join("media");
        if let Ok(entries) = fs::read_dir(&media_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name == "temp" || name.starts_with('.') {
                    continue;
                }
                let dl = p.join("ZaloDownloads");
                if want_images {
                    roots.push((dl.join("picture"), "downloads", 3));
                }
                if want_videos {
                    roots.push((dl.join("video"), "downloads", 3));
                }
                roots.push((dl.join("file"), "downloads", 2));
            }
        }

        roots.push((
            home.join("Documents").join("Zalo Received Files"),
            "received",
            2,
        ));
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let zalo_data = PathBuf::from(appdata).join("ZaloData");
            roots.push((zalo_data.join("Cache").join("Cache_Data"), "cache", 1));
            roots.push((
                zalo_data
                    .join("Partitions")
                    .join("zalo")
                    .join("Cache")
                    .join("Cache_Data"),
                "cache",
                1,
            ));
            let media_dir = zalo_data.join("media");
            if let Ok(entries) = fs::read_dir(&media_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_dir() {
                        continue;
                    }
                    let dl = p.join("ZaloDownloads");
                    if want_images {
                        roots.push((dl.join("picture"), "downloads", 3));
                    }
                    if want_videos {
                        roots.push((dl.join("video"), "downloads", 3));
                    }
                    roots.push((dl.join("file"), "downloads", 2));
                }
            }
        }
        if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA") {
            roots.push((
                PathBuf::from(local_appdata)
                    .join("ZaloPC")
                    .join("Cache")
                    .join("Cache_Data"),
                "cache",
                1,
            ));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            roots.push((
                PathBuf::from(profile)
                    .join("Documents")
                    .join("Zalo Received Files"),
                "received",
                2,
            ));
        }
    }

    roots
}

fn read_prefix_bytes(path: &Path, max_len: usize) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let mut buf = vec![0u8; max_len];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(buf)
}

fn hash_str(input: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    input.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn read_payload_from_path(path: &Path, source: &str) -> Result<(Vec<u8>, Option<String>), String> {
    let raw = fs::read(path).map_err(|e| format!("Không đọc được file Zalo: {e}"))?;
    if source == "cache" {
        let (payload, key) = extract_simple_cache_stream1(&raw)
            .ok_or_else(|| "Không giải mã được dữ liệu cache Zalo.".to_string())?;
        return Ok((payload.to_vec(), Some(key)));
    }
    Ok((raw, None))
}

fn build_image_thumbnail_data_url(
    path: &Path,
    source: &str,
    modified_ms: u64,
    size_bytes: u64,
    detected_ext: &str,
    detected_mime: &str,
) -> Option<String> {
    let thumb_dir = std::env::temp_dir().join("notesync_zalo_thumbs");
    let _ = fs::create_dir_all(&thumb_dir);
    let cache_key = format!("{}|{}|{}", path.to_string_lossy(), modified_ms, size_bytes);
    let thumb_path = thumb_dir.join(format!("{}.jpg", hash_str(&cache_key)));

    if thumb_path.is_file() {
        if let Ok(bytes) = fs::read(&thumb_path) {
            if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
                return Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)));
            }
        }
    }

    let (payload, _) = read_payload_from_path(path, source).ok()?;
    let is_direct_browser_mime = matches!(
        detected_mime,
        "image/jpeg" | "image/png" | "image/webp" | "image/gif"
    );
    if is_direct_browser_mime && payload.len() <= INLINE_THUMB_MAX_BYTES {
        return Some(format!(
            "data:{detected_mime};base64,{}",
            STANDARD.encode(payload)
        ));
    }

    #[cfg(target_os = "macos")]
    {
        let in_ext = if is_jxl_bytes(&payload) {
            "jxl"
        } else if !detected_ext.is_empty() {
            detected_ext
        } else {
            "img"
        };
        let tmp_in = crate::unique_temp_path("notesync_zalo_in", in_ext);
        if fs::write(&tmp_in, &payload).is_err() {
            return None;
        }
        let status = Command::new("/usr/bin/sips")
            .arg("-s")
            .arg("format")
            .arg("jpeg")
            .arg("-s")
            .arg("formatOptions")
            .arg("75")
            .arg("-Z")
            .arg("280")
            .arg(&tmp_in)
            .arg("--out")
            .arg(&thumb_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = fs::remove_file(&tmp_in);

        if let Ok(st) = status {
            if st.success() && thumb_path.is_file() {
                if let Ok(jpg_bytes) = fs::read(&thumb_path) {
                    if jpg_bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
                        return Some(format!(
                            "data:image/jpeg;base64,{}",
                            STANDARD.encode(jpg_bytes)
                        ));
                    }
                }
            }
        }
    }

    if is_direct_browser_mime && payload.len() <= 2 * 1024 * 1024 {
        return Some(format!(
            "data:{detected_mime};base64,{}",
            STANDARD.encode(payload)
        ));
    }

    None
}

#[tauri::command]
pub async fn list_zalo_recent_media(
    kind: String,
    limit: Option<usize>,
    scope: Option<String>,
) -> Result<ZaloMediaListResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let lower_kind = kind.trim().to_ascii_lowercase();
        let want_images = lower_kind != "video";
        let want_videos = lower_kind == "video" || lower_kind == "all";
        let scope_norm = scope
            .unwrap_or_else(|| "current_view".to_string())
            .trim()
            .to_ascii_lowercase();
        let is_current_view = scope_norm == "current_view";
        let is_today = scope_norm == "today";

        let default_limit = if is_current_view {
            if want_videos && !want_images { 12 } else { 24 }
        } else if want_videos && !want_images {
            24
        } else {
            48
        };
        let max_items = limit.unwrap_or(default_limit).clamp(1, 100);

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let today_cutoff_ms = now_ms.saturating_sub(TODAY_WINDOW_MS);

        let roots = zalo_scan_roots(want_images, want_videos);
        let mut scanned_dirs: Vec<String> = Vec::new();
        let mut candidates: Vec<CandidateFile> = Vec::new();
        let mut zalo_detected = false;

        for (dir, source, depth) in roots {
            if dir.is_dir() {
                zalo_detected = true;
                if is_current_view && source != "cache" {
                    continue;
                }
                scanned_dirs.push(dir.to_string_lossy().to_string());
                let idx_map = if source == "cache" {
                    Some(load_simple_cache_index_map(&dir))
                } else {
                    None
                };
                collect_files_bounded(
                    &dir,
                    source,
                    depth,
                    want_images,
                    want_videos,
                    idx_map.as_ref(),
                    &mut candidates,
                );
            }
        }

        if is_today {
            candidates.retain(|c| c.modified_ms >= today_cutoff_ms);
        }

        candidates.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));

        let mut items: Vec<ZaloMediaItem> = Vec::new();
        let mut seen: HashSet<(String, u64)> = HashSet::new();
        let mut newest_ms: Option<u64> = None;

        for cand in candidates {
            if items.len() >= max_items {
                break;
            }
            if is_current_view {
                if let Some(newest) = newest_ms {
                    if items.len() >= 3 && cand.modified_ms < newest.saturating_sub(CURRENT_VIEW_FALLBACK_MS) {
                        break;
                    }
                    if cand.modified_ms < newest.saturating_sub(CURRENT_VIEW_FALLBACK_MS) && !items.is_empty() {
                        break;
                    }
                }
            }
            let Some(prefix) = read_prefix_bytes(&cand.path, 1024) else {
                continue;
            };

            let (media_slice, cache_key) = if cand.source == "cache" {
                let Some(header) = parse_simple_cache_header(&prefix) else {
                    continue;
                };
                if should_skip_cache_url(&header.key) {
                    continue;
                }
                let slice = match prefix.get(header.body_start..) {
                    Some(s) if s.len() >= 12 => s,
                    _ => continue,
                };
                (slice, Some(header.key))
            } else {
                (prefix.as_slice(), None)
            };

            let Some(detected) = detect_media_magic(media_slice) else {
                continue;
            };

            let (item_kind, ext, mime, min_bytes, max_bytes) = match detected {
                DetectedMedia::Image { ext, mime } => {
                    if !want_images {
                        continue;
                    }
                    ("image", ext, mime, MIN_IMAGE_BYTES, MAX_IMAGE_BYTES)
                }
                DetectedMedia::Video { ext, mime } => {
                    if !want_videos {
                        continue;
                    }
                    ("video", ext, mime, MIN_VIDEO_BYTES, MAX_VIDEO_BYTES)
                }
            };

            if cand.size_bytes < min_bytes || cand.size_bytes > max_bytes {
                continue;
            }

            let display_name = if let Some(ref key) = cache_key {
                display_name_from_cache_key(key, ext, cand.modified_ms)
            } else {
                cand.path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| {
                        if s.contains('.') {
                            s.to_string()
                        } else {
                            format!("{s}.{ext}")
                        }
                    })
                    .unwrap_or_else(|| format!("zalo_{}.{ext}", cand.modified_ms))
            };

            let dedup_key = cache_key
                .clone()
                .unwrap_or_else(|| display_name.to_ascii_lowercase());
            if !seen.insert((dedup_key, cand.size_bytes)) {
                continue;
            }

            let thumb_data_url = if item_kind == "image" {
                let thumb = build_image_thumbnail_data_url(
                    &cand.path,
                    cand.source,
                    cand.modified_ms,
                    cand.size_bytes,
                    ext,
                    mime,
                );
                if thumb.is_none() {
                    continue;
                }
                thumb
            } else {
                None
            };

            let id = hash_str(&format!(
                "{}|{}|{}",
                cand.path.to_string_lossy(),
                cand.modified_ms,
                cand.size_bytes
            ));

            if newest_ms.is_none() {
                newest_ms = Some(cand.modified_ms);
            }

            items.push(ZaloMediaItem {
                id,
                path: cand.path.to_string_lossy().to_string(),
                source: cand.source.to_string(),
                kind: item_kind.to_string(),
                ext: ext.to_string(),
                mime_type: mime.to_string(),
                size_bytes: cand.size_bytes,
                modified_ms: cand.modified_ms,
                display_name,
                thumb_data_url,
            });
        }

        if is_current_view && !items.is_empty() {
            let newest = items[0].modified_ms;
            let burst_cutoff = newest.saturating_sub(CURRENT_VIEW_BURST_MS);
            let burst_items: Vec<ZaloMediaItem> = items
                .iter()
                .filter(|it| it.modified_ms >= burst_cutoff)
                .cloned()
                .collect();
            if burst_items.len() >= 3 {
                items = burst_items;
            } else {
                let fallback_cutoff = newest.saturating_sub(CURRENT_VIEW_FALLBACK_MS);
                items.retain(|it| it.modified_ms >= fallback_cutoff);
            }
        }

        Ok(ZaloMediaListResult {
            zalo_detected,
            items,
            scanned_dirs,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn read_zalo_media_image_data_url(
    path: String,
    source: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(path.trim());
        if !p.is_file() {
            return Err("Không tìm thấy file ảnh Zalo (có thể đã bị xóa khỏi bộ nhớ đệm).".to_string());
        }
        let (bytes, _) = read_payload_from_path(p, source.trim())?;
        let hint_ext = match detect_media_magic(&bytes) {
            Some(DetectedMedia::Image { ext, .. }) => Some(ext),
            _ => p.extension().and_then(|e| e.to_str()),
        };
        crate::normalize_image_bytes_to_data_url(bytes, hint_ext)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn read_zalo_media_video_base64(
    path: String,
    source: String,
) -> Result<ZaloVideoPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(path.trim());
        if !p.is_file() {
            return Err("Không tìm thấy file video Zalo (có thể đã bị xóa khỏi bộ nhớ đệm).".to_string());
        }
        let (bytes, cache_key) = read_payload_from_path(p, source.trim())?;
        if bytes.is_empty() {
            return Err("File video Zalo bị rỗng.".to_string());
        }
        if bytes.len() as u64 > MAX_VIDEO_BYTES {
            return Err("Video Zalo vượt quá giới hạn 50 MB.".to_string());
        }
        let (ext, mime_type) = match detect_media_magic(&bytes) {
            Some(DetectedMedia::Video { ext, mime }) => (ext, mime),
            _ => return Err("Dữ liệu được chọn không phải video hợp lệ.".to_string()),
        };

        let filename = if let Some(ref key) = cache_key {
            display_name_from_cache_key(key, ext, 0)
        } else {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|s| {
                    if s.contains('.') {
                        s.to_string()
                    } else {
                        format!("{s}.{ext}")
                    }
                })
                .unwrap_or_else(|| format!("zalo_video.{ext}"))
        };

        Ok(ZaloVideoPayload {
            size_bytes: bytes.len() as u64,
            base64: STANDARD.encode(bytes),
            ext: ext.to_string(),
            mime_type: mime_type.to_string(),
            filename,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn activate_zalo_app() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .arg("-a")
            .arg("Zalo")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Không mở được ứng dụng Zalo: {e}"))?;
        if !status.success() {
            return Err("Không tìm thấy ứng dụng Zalo trên máy Mac này.".to_string());
        }
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join("Programs").join("Zalo").join("Zalo.exe"));
        }
        for c in candidates {
            if c.is_file() {
                Command::new(&c)
                    .spawn()
                    .map_err(|e| format!("Không mở được ứng dụng Zalo: {e}"))?;
                return Ok(());
            }
        }
        return Err("Không tìm thấy ứng dụng Zalo trên máy Windows này.".to_string());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Tính năng mở Zalo nhanh chưa hỗ trợ hệ điều hành này.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_synthetic_simple_cache(url: &str, stream1: &[u8], stream0: &[u8], with_sha256: bool) -> Vec<u8> {
        let key_bytes = url.as_bytes();
        let mut out = Vec::new();
        // Header (24 bytes)
        out.extend_from_slice(&SIMPLE_CACHE_HEADER_MAGIC.to_le_bytes());
        out.extend_from_slice(&5u32.to_le_bytes()); // version
        out.extend_from_slice(&(key_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // key_hash
        out.extend_from_slice(&0u32.to_le_bytes()); // pad
        out.extend_from_slice(key_bytes);
        // Stream 1 body
        out.extend_from_slice(stream1);
        // EOF1 (stream_size = 0 as in Simple Cache v5+)
        out.extend_from_slice(&SIMPLE_CACHE_EOF_MAGIC.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // flags
        out.extend_from_slice(&0u32.to_le_bytes()); // crc
        out.extend_from_slice(&0u32.to_le_bytes()); // stream_size = 0
        out.extend_from_slice(&0u32.to_le_bytes()); // pad
        // Stream 0 body
        out.extend_from_slice(stream0);
        // Optional SHA-256 of key
        let flags0 = if with_sha256 {
            out.extend_from_slice(&[0xABu8; 32]);
            SIMPLE_CACHE_FLAG_HAS_KEY_SHA256
        } else {
            0u32
        };
        // EOF0
        out.extend_from_slice(&SIMPLE_CACHE_EOF_MAGIC.to_le_bytes());
        out.extend_from_slice(&flags0.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // crc
        out.extend_from_slice(&(stream0.len() as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // pad
        out
    }

    #[test]
    fn parses_simple_cache_jpeg_jxl_and_mp4() {
        let jpeg_payload = b"\xFF\xD8\xFF\xE0\x00\x10JFIF\x00\x01payload-jpeg-bytes";
        let jxl_payload = b"\xFF\x0A\xFA\x27\xE8\x77payload-jxl-bytes";
        let mp4_payload = b"\x00\x00\x00\x1Cftypmp42\x00\x00\x00\x01payload-mp4-bytes";
        let stream0 = b"HTTP/1.1 200 OK\r\ncontent-type: application/octet-stream\r\n";

        let raw_jpg = build_synthetic_simple_cache(
            "1/0/https://photo-stal-1.zadn.vn/gr/test.jpg",
            jpeg_payload,
            stream0,
            true,
        );
        let (out_jpg, key_jpg) = extract_simple_cache_stream1(&raw_jpg).expect("jpeg stream1");
        assert_eq!(out_jpg, jpeg_payload);
        assert!(key_jpg.contains("zadn.vn/gr/test.jpg"));
        assert_eq!(
            detect_media_magic(out_jpg),
            Some(DetectedMedia::Image {
                ext: "jpg",
                mime: "image/jpeg"
            })
        );

        let raw_jxl = build_synthetic_simple_cache(
            "1/0/https://photo-stal-10.zadn.vn/gr/jxl/test.jxl",
            jxl_payload,
            stream0,
            false,
        );
        let (out_jxl, _) = extract_simple_cache_stream1(&raw_jxl).expect("jxl stream1");
        assert_eq!(out_jxl, jxl_payload);
        assert_eq!(
            detect_media_magic(out_jxl),
            Some(DetectedMedia::Image {
                ext: "jxl",
                mime: "image/jxl"
            })
        );

        let raw_mp4 = build_synthetic_simple_cache(
            "1/0/https://video-stal-27.mdchat.me/gr/clip",
            mp4_payload,
            stream0,
            true,
        );
        let (out_mp4, _) = extract_simple_cache_stream1(&raw_mp4).expect("mp4 stream1");
        assert_eq!(out_mp4, mp4_payload);
        assert_eq!(
            detect_media_magic(out_mp4),
            Some(DetectedMedia::Video {
                ext: "mp4",
                mime: "video/mp4"
            })
        );
    }

    #[test]
    fn recognizes_jxl_as_convertible_image() {
        let raw_codestream = [0xFFu8, 0x0A, 0xFA, 0x27, 0x01, 0x02];
        let bmff_container = [
            0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A,
        ];
        assert!(crate::looks_like_convertible_image(&raw_codestream, None));
        assert!(crate::looks_like_convertible_image(&bmff_container, None));
        assert!(crate::looks_like_convertible_image(&[1, 2, 3], Some("jxl")));
    }

    #[test]
    fn parses_simple_cache_index_last_used_ms() {
        let mut raw = Vec::new();
        // 40-byte header
        raw.extend_from_slice(&80u32.to_le_bytes()); // payload_size
        raw.extend_from_slice(&0u32.to_le_bytes()); // crc
        raw.extend_from_slice(&SIMPLE_CACHE_INDEX_MAGIC.to_le_bytes());
        raw.extend_from_slice(&9u32.to_le_bytes()); // version
        raw.extend_from_slice(&2u64.to_le_bytes()); // entry_count
        raw.extend_from_slice(&0u64.to_le_bytes()); // cache_size
        raw.extend_from_slice(&2u32.to_le_bytes()); // reason

        let hash1: u64 = 0x9456_1b76_5848_96c4;
        let unix_ms1: u64 = 1_798_338_707_000;
        let win_us1: u64 = WIN_TO_UNIX_EPOCH_US + unix_ms1 * 1_000;
        raw.extend_from_slice(&hash1.to_le_bytes());
        raw.extend_from_slice(&win_us1.to_le_bytes());
        raw.extend_from_slice(&226_376u64.to_le_bytes());

        let hash2: u64 = 0x65f0_fce0_54dc_14eb;
        let unix_ms2: u64 = 1_798_338_697_000;
        let win_us2: u64 = WIN_TO_UNIX_EPOCH_US + unix_ms2 * 1_000;
        raw.extend_from_slice(&hash2.to_le_bytes());
        raw.extend_from_slice(&win_us2.to_le_bytes());
        raw.extend_from_slice(&128_637u64.to_le_bytes());

        let parsed = parse_simple_cache_index(&raw);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed.get(&hash1).copied(), Some(unix_ms1));
        assert_eq!(parsed.get(&hash2).copied(), Some(unix_ms2));

        // Truncated/corrupt buffer returns empty map safely
        assert!(parse_simple_cache_index(&raw[..16]).is_empty());
        assert!(parse_simple_cache_index(&[]).is_empty());
    }
}
