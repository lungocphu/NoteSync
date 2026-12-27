use base64::{engine::general_purpose::STANDARD, Engine as _};
use notify::{
    event::ModifyKind, Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

mod mcp_server;
mod zalo_media;
pub use mcp_server::run_mcp_server;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionEntry {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    #[serde(default)]
    pub image_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub caption: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub rows: Option<Vec<Vec<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formulas: Option<HashMap<String, String>>,
    #[serde(default)]
    pub sync_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionJson {
    pub session_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_team: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deleted_ids: Vec<String>,
    pub entries: Vec<SessionEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionSummary {
    pub session_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Vec<String>,
    pub topic: Option<String>,
    pub pinned: bool,
    pub shared_team: Option<String>,
    pub entry_count: usize,
    pub folder_name: String,
    pub session_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedEntry {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    pub image_file: Option<String>,
    pub image_path: Option<String>,
    pub image_url: Option<String>,
    pub video_file: Option<String>,
    pub video_path: Option<String>,
    pub video_url: Option<String>,
    pub mime_type: Option<String>,
    pub caption: Option<String>,
    pub content: Option<String>,
    pub title: Option<String>,
    pub rows: Option<Vec<Vec<String>>>,
    pub formulas: Option<HashMap<String, String>>,
    pub sync_status: Option<String>,
    pub author: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionDetail {
    pub session_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Vec<String>,
    pub topic: Option<String>,
    pub pinned: bool,
    pub shared_team: Option<String>,
    pub session_path: String,
    pub deleted_ids: Vec<String>,
    pub entries: Vec<ResolvedEntry>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct AppConfig {
    watch_folder: Option<String>,
}

struct WatcherState {
    watcher: Arc<Mutex<Option<RecommendedWatcher>>>,
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create config dir: {e}"))?;
    Ok(dir.join("linelog_config.json"))
}

fn load_config(app: &AppHandle) -> AppConfig {
    let Ok(path) = config_file_path(app) else {
        return AppConfig::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return AppConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_config(app: &AppHandle, config: &AppConfig) -> Result<(), String> {
    let path = config_file_path(app)?;
    let json =
        serde_json::to_string_pretty(config).map_err(|e| format!("Serialize config error: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Write config error: {e}"))
}

fn is_relevant_watch_event(root_path: &Path, event: &Event) -> bool {
    let kind_ok = matches!(
        event.kind,
        EventKind::Create(_)
            | EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Name(_) | ModifyKind::Any)
            | EventKind::Remove(_)
    );
    if !kind_ok {
        return false;
    }

    event.paths.iter().any(|p| {
        let ignored = p.components().any(|c| {
            let s = c.as_os_str().to_string_lossy();
            s == "_reports" || s.starts_with('.') || s.ends_with(".tmp")
        });
        if ignored {
            return false;
        }

        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_lowercase();

        if name == "session.json"
            || name.ends_with(".png")
            || name.ends_with(".jpg")
            || name.ends_with(".jpeg")
            || name.ends_with(".webp")
            || name.ends_with(".mp4")
            || name.ends_with(".mov")
            || name.ends_with(".webm")
            || name.ends_with(".m4v")
        {
            return true;
        }

        if matches!(event.kind, EventKind::Create(_) | EventKind::Remove(_))
            && p.parent().is_some_and(|parent| parent == root_path)
            && !name.starts_with('.')
            && !name.starts_with('_')
        {
            return true;
        }

        false
    })
}

fn start_watching_internal(
    app: &AppHandle,
    watcher_mutex: &Arc<Mutex<Option<RecommendedWatcher>>>,
    root_path: &str,
) -> Result<(), String> {
    let path = PathBuf::from(root_path);
    if !path.exists() {
        return Err(format!("Watch folder does not exist: {root_path}"));
    }

    let (tx, rx) = mpsc::channel::<()>();
    let app_for_debouncer = app.clone();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            while rx.recv_timeout(Duration::from_millis(450)).is_ok() {}
            let _ = app_for_debouncer.emit("sessions-updated", ());
        }
    });

    let root_for_filter = path.clone();
    let mut watcher = RecommendedWatcher::new(
        move |res: Result<Event, notify::Error>| {
            if let Ok(event) = res {
                if is_relevant_watch_event(&root_for_filter, &event) {
                    let _ = tx.send(());
                }
            }
        },
        Config::default(),
    )
    .map_err(|e| format!("Failed to create file watcher: {e}"))?;

    watcher
        .watch(&path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch directory: {e}"))?;

    let mut guard = watcher_mutex
        .lock()
        .map_err(|_| "Watcher mutex poisoned".to_string())?;
    *guard = Some(watcher);
    Ok(())
}

pub(crate) fn read_session_file(session_dir: &Path) -> Result<SessionJson, String> {
    let session_file = session_dir.join("session.json");
    let raw = fs::read_to_string(&session_file)
        .map_err(|e| format!("Failed to read session.json: {e}"))?;
    serde_json::from_str::<SessionJson>(&raw)
        .map_err(|e| format!("Failed to parse session.json: {e}"))
}

fn write_session_file(session_dir: &Path, data: &SessionJson) -> Result<(), String> {
    let session_file = session_dir.join("session.json");
    let tmp_file = session_dir.join("session.json.tmp");
    let json = serde_json::to_string_pretty(data)
        .map_err(|e| format!("Failed to serialize session.json: {e}"))?;
    fs::write(&tmp_file, json).map_err(|e| format!("Failed to write temp session.json: {e}"))?;
    fs::rename(&tmp_file, &session_file)
        .map_err(|e| format!("Failed to rename temp session.json: {e}"))
}

fn generate_entry_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let ms = dur.as_millis();
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mix = (dur.subsec_nanos() as u64) ^ seq.wrapping_mul(2654435761);
    const CHARS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut suffix = String::with_capacity(4);
    let mut v = mix;
    for _ in 0..4 {
        suffix.push(CHARS[(v % 36) as usize] as char);
        v /= 36;
    }
    format!("entry_{ms}_{suffix}")
}

const NOTESYNC_FOLDER_NAME: &str = "NoteSync";

fn is_notesync_root_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case(NOTESYNC_FOLDER_NAME))
}

fn is_known_reports_dir(dir: &Path) -> bool {
    const KNOWN_REPORTS: &[&str] = &[
        "current.deck.json",
        "templates.json",
        "panel-guides.json",
        "topic-notebooks.json",
        "deep-analyses.json",
        "local-deep-analyses.json",
        "local-sops.json",
        "ai-reports-index.json",
        "comparisons-index.json",
        "ai-reports",
        "comparisons",
    ];
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut has_any = false;
    for entry in entries.flatten() {
        has_any = true;
        if let Some(name) = entry.file_name().to_str() {
            if KNOWN_REPORTS.contains(&name) {
                return true;
            }
        }
    }
    !has_any
}

fn migrate_legacy_local_notesync_items(parent: &Path, target: &Path) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || path == target {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.eq_ignore_ascii_case(NOTESYNC_FOLDER_NAME) {
            continue;
        }

        let is_session = path.join("session.json").is_file();
        let is_reports = name == "_reports" && is_known_reports_dir(&path);
        let is_notebook = name == "_NotebookLM";

        if !is_session && !is_reports && !is_notebook {
            continue;
        }

        let dest = target.join(name);
        if !dest.exists() {
            let _ = fs::rename(&path, &dest);
            continue;
        }

        if is_reports || is_notebook {
            if let Ok(children) = fs::read_dir(&path) {
                let mut all_moved = true;
                for child in children.flatten() {
                    let child_path = child.path();
                    let child_dest = dest.join(child.file_name());
                    if child_dest.exists() || fs::rename(&child_path, &child_dest).is_err() {
                        all_moved = false;
                    }
                }
                if all_moved {
                    let _ = fs::remove_dir(&path);
                }
            }
        }
    }
}

fn ensure_notesync_watch_root(selected: &Path) -> Result<PathBuf, String> {
    if is_notesync_root_dir(selected) {
        return Ok(selected.to_path_buf());
    }
    let target = selected.join(NOTESYNC_FOLDER_NAME);
    fs::create_dir_all(&target)
        .map_err(|e| format!("Failed to create NoteSync folder inside {}: {e}", selected.display()))?;
    migrate_legacy_local_notesync_items(selected, &target);
    Ok(target)
}

fn detect_default_linelogs_folder() -> Option<String> {
    let home = dirs::home_dir()?;

    #[cfg(target_os = "macos")]
    {
        let cloud_storage = home.join("Library").join("CloudStorage");
        if let Ok(entries) = fs::read_dir(&cloud_storage) {
            for entry in entries.flatten() {
                let p = entry.path();
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default();
                if name.starts_with("GoogleDrive-") {
                    let candidate = p.join("My Drive").join("NoteSync");
                    if candidate.exists() {
                        return Some(candidate.to_string_lossy().to_string());
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for drive in ["G:", "H:", "D:", "E:", "C:"] {
            for sub in ["My Drive", "Drive của tôi"] {
                let candidate = Path::new(drive).join(sub).join("NoteSync");
                if candidate.exists() {
                    return Some(candidate.to_string_lossy().to_string());
                }
            }
        }
        let home_gdrive = home.join("Google Drive").join("My Drive").join("NoteSync");
        if home_gdrive.exists() {
            return Some(home_gdrive.to_string_lossy().to_string());
        }
    }

    let local_default = home.join("NoteSync");
    if fs::create_dir_all(&local_default).is_ok() {
        return Some(local_default.to_string_lossy().to_string());
    }
    None
}

#[tauri::command]
async fn get_watch_folder(
    app: AppHandle,
    watcher_state: State<'_, WatcherState>,
) -> Result<Option<String>, String> {
    let watcher_mutex = Arc::clone(&watcher_state.watcher);
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = load_config(&app);
        if cfg.watch_folder.is_none() {
            if let Some(detected) = detect_default_linelogs_folder() {
                cfg.watch_folder = Some(detected);
                let _ = save_config(&app, &cfg);
            }
        }
        if let Some(ref folder) = cfg.watch_folder {
            let folder_path = Path::new(folder);
            if folder_path.exists() && folder_path.is_dir() && !is_notesync_root_dir(folder_path) {
                if let Ok(normalized) = ensure_notesync_watch_root(folder_path) {
                    let normalized_str = normalized.to_string_lossy().to_string();
                    if normalized_str != *folder {
                        cfg.watch_folder = Some(normalized_str);
                        let _ = save_config(&app, &cfg);
                    }
                }
            }
        }
        if let Some(ref folder) = cfg.watch_folder {
            if Path::new(folder).exists() {
                let _ = start_watching_internal(&app, &watcher_mutex, folder);
            }
        }
        Ok(cfg.watch_folder)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn select_watch_folder(
    app: AppHandle,
    watcher_state: State<'_, WatcherState>,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    let default_dir = dirs::home_dir()
        .map(|h| h.join("Library").join("CloudStorage"))
        .filter(|p| p.exists());

    #[cfg(target_os = "windows")]
    let default_dir = ["G:\\My Drive", "G:\\Drive của tôi", "G:\\"]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.exists())
        .or_else(dirs::home_dir);

    #[cfg(all(unix, not(target_os = "macos")))]
    let default_dir = dirs::home_dir();

    let mut builder = app.dialog().file().set_title("Select NoteSync Folder");
    if let Some(dir) = default_dir {
        builder = builder.set_directory(dir);
    }

    let picked = builder.blocking_pick_folder();
    let Some(file_path) = picked else {
        return Ok(None);
    };

    let selected = file_path
        .into_path()
        .map_err(|e| format!("Invalid folder path: {e}"))?;
    let normalized = ensure_notesync_watch_root(&selected)?;
    let selected_str = normalized.to_string_lossy().to_string();

    let watcher_mutex = Arc::clone(&watcher_state.watcher);
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = load_config(&app_clone);
        cfg.watch_folder = Some(selected_str.clone());
        save_config(&app_clone, &cfg)?;

        start_watching_internal(&app_clone, &watcher_mutex, &selected_str)?;
        let _ = app_clone.emit("sessions-updated", ());

        Ok(Some(selected_str))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn list_sessions(root_path: String) -> Result<Vec<SessionSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root_path);
        if !root.exists() || !root.is_dir() {
            return Err(format!("Directory does not exist: {root_path}"));
        }

        let mut summaries = Vec::new();
        let entries = fs::read_dir(root).map_err(|e| format!("Failed to read directory: {e}"))?;

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let folder_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_string();
            if folder_name.starts_with('.') || folder_name.starts_with('_') {
                continue;
            }
            let Ok(parsed) = read_session_file(&path) else {
                continue;
            };

            summaries.push(SessionSummary {
                session_id: parsed.session_id,
                title: parsed.title,
                created_at: parsed.created_at,
                updated_at: parsed.updated_at,
                tags: parsed.tags,
                topic: parsed.topic,
                pinned: parsed.pinned,
                shared_team: parsed.shared_team,
                entry_count: parsed.entries.len(),
                folder_name,
                session_path: path.to_string_lossy().to_string(),
            });
        }

        // Deduplicate by session_id (keep the entry with newest updated_at)
        let mut by_id: std::collections::HashMap<String, SessionSummary> =
            std::collections::HashMap::new();
        for item in summaries {
            match by_id.get(&item.session_id) {
                Some(existing) if existing.updated_at >= item.updated_at => {}
                _ => {
                    by_id.insert(item.session_id.clone(), item);
                }
            }
        }
        let mut deduped: Vec<SessionSummary> = by_id.into_values().collect();

        // Pinned notes first, then newest created_at (fallback updated_at)
        deduped.sort_by(|a, b| {
            b.pinned
                .cmp(&a.pinned)
                .then_with(|| b.created_at.cmp(&a.created_at))
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        Ok(deduped)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn load_session_detail(session_path: String) -> Result<SessionDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let parsed = read_session_file(dir)?;

        let resolved_entries = parsed
            .entries
            .into_iter()
            .map(|entry| {
                let image_path = entry
                    .image_file
                    .as_ref()
                    .map(|file_name| dir.join(file_name).to_string_lossy().to_string());
                let video_path = entry
                    .video_file
                    .as_ref()
                    .map(|file_name| dir.join(file_name).to_string_lossy().to_string());
                ResolvedEntry {
                    id: entry.id,
                    timestamp: entry.timestamp,
                    entry_type: entry.entry_type,
                    image_file: entry.image_file,
                    image_path,
                    image_url: entry.image_url,
                    video_file: entry.video_file,
                    video_path,
                    video_url: entry.video_url,
                    mime_type: entry.mime_type,
                    caption: entry.caption,
                    content: entry.content,
                    title: entry.title,
                    rows: entry.rows,
                    formulas: entry.formulas,
                    sync_status: entry.sync_status,
                    author: entry.author,
                    updated_at: entry.updated_at,
                }
            })
            .collect();

        Ok(SessionDetail {
            session_id: parsed.session_id,
            title: parsed.title,
            created_at: parsed.created_at,
            updated_at: parsed.updated_at,
            tags: parsed.tags,
            topic: parsed.topic,
            pinned: parsed.pinned,
            shared_team: parsed.shared_team,
            session_path,
            deleted_ids: parsed.deleted_ids,
            entries: resolved_entries,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn normalize_topic(topic: Option<String>) -> Option<String> {
    topic.and_then(|t| {
        let trimmed = t.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

#[tauri::command]
async fn create_note_session(
    root_path: String,
    session_id: String,
    folder_name: String,
    title: String,
    iso_now: String,
    tags: Vec<String>,
    topic: Option<String>,
    shared_team: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&root_path).join(&folder_name);
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create note folder: {e}"))?;

        let session = SessionJson {
            session_id,
            title,
            created_at: iso_now.clone(),
            updated_at: iso_now,
            tags,
            topic: normalize_topic(topic),
            pinned: false,
            shared_team: normalize_topic(shared_team),
            deleted_ids: vec![],
            entries: vec![],
        };
        write_session_file(&dir, &session)?;
        Ok(dir.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn set_session_shared_team(
    session_path: String,
    shared_team: Option<String>,
    iso_now: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        parsed.shared_team = normalize_topic(shared_team);
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn update_note_meta(
    session_path: String,
    title: String,
    tags: Vec<String>,
    pinned: bool,
    iso_now: String,
    topic: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        parsed.title = title;
        parsed.tags = tags;
        parsed.topic = normalize_topic(topic);
        parsed.pinned = pinned;
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn add_text_entry_desktop(
    session_path: String,
    content: String,
    timestamp_hms: String,
    iso_now: String,
    author: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let next_id = generate_entry_id();
        let clean_author = author.and_then(|a| {
            let t = a.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });

        parsed.entries.push(SessionEntry {
            id: next_id,
            timestamp: timestamp_hms,
            entry_type: "text_note".to_string(),
            image_file: None,
            image_url: None,
            video_file: None,
            video_url: None,
            mime_type: None,
            caption: None,
            content: Some(content),
            title: None,
            rows: None,
            formulas: None,
            sync_status: Some("synced".to_string()),
            author: clean_author,
            updated_at: Some(iso_now.clone()),
        });
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn add_table_entry_desktop(
    session_path: String,
    title: String,
    rows: Vec<Vec<String>>,
    formulas: Option<HashMap<String, String>>,
    timestamp_hms: String,
    iso_now: String,
    author: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let next_id = generate_entry_id();
        let clean_author = author.and_then(|a| {
            let t = a.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let clean_formulas = formulas.and_then(|m| if m.is_empty() { None } else { Some(m) });

        parsed.entries.push(SessionEntry {
            id: next_id,
            timestamp: timestamp_hms,
            entry_type: "table_note".to_string(),
            image_file: None,
            image_url: None,
            video_file: None,
            video_url: None,
            mime_type: None,
            caption: None,
            content: None,
            title: Some(title),
            rows: Some(rows),
            formulas: clean_formulas,
            sync_status: Some("synced".to_string()),
            author: clean_author,
            updated_at: Some(iso_now.clone()),
        });
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn update_table_entry_desktop(
    session_path: String,
    entry_id: String,
    title: String,
    rows: Vec<Vec<String>>,
    formulas: Option<HashMap<String, String>>,
    iso_now: String,
    author: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;

        let target = parsed
            .entries
            .iter_mut()
            .find(|e| e.id == entry_id)
            .ok_or_else(|| format!("Entry not found: {entry_id}"))?;

        let clean_formulas = formulas.and_then(|m| if m.is_empty() { None } else { Some(m) });

        target.title = Some(title);
        target.rows = Some(rows);
        target.formulas = clean_formulas;
        target.sync_status = Some("synced".to_string());
        if let Some(a) = author.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        }) {
            target.author = Some(a);
        }
        target.updated_at = Some(iso_now.clone());
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn update_entry_text_in_session_dir(
    dir: &Path,
    entry_id: &str,
    text: &str,
    timestamp_hms: Option<&str>,
    iso_now: &str,
    author: Option<&str>,
) -> Result<(), String> {
    let mut parsed = read_session_file(dir)?;

    let target = parsed
        .entries
        .iter_mut()
        .find(|e| e.id == entry_id)
        .ok_or_else(|| format!("Entry not found: {entry_id}"))?;

    let trimmed = text.trim();
    match target.entry_type.as_str() {
        "text_note" => {
            if trimmed.is_empty() {
                return Err("Text note cannot be empty".to_string());
            }
            target.content = Some(trimmed.to_string());
        }
        "image_note" | "video_note" => {
            target.caption = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        "table_note" => {
            target.title = Some(if trimmed.is_empty() {
                "Standard Table".to_string()
            } else {
                trimmed.to_string()
            });
        }
        _ => {
            if target.content.is_some() {
                target.content = Some(trimmed.to_string());
            } else {
                target.caption = if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                };
            }
        }
    }

    if let Some(ts) = timestamp_hms {
        let ts_trimmed = ts.trim();
        if !ts_trimmed.is_empty() {
            target.timestamp = ts_trimmed.to_string();
        }
    }

    target.sync_status = Some("synced".to_string());
    if let Some(a) = author.and_then(|s| {
        let t = s.trim();
        if t.is_empty() { None } else { Some(t.to_string()) }
    }) {
        target.author = Some(a);
    }
    target.updated_at = Some(iso_now.to_string());
    parsed.updated_at = iso_now.to_string();
    write_session_file(dir, &parsed)
}

#[tauri::command]
async fn update_entry_text_desktop(
    session_path: String,
    entry_id: String,
    text: String,
    timestamp_hms: Option<String>,
    iso_now: String,
    author: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        update_entry_text_in_session_dir(
            Path::new(&session_path),
            &entry_id,
            &text,
            timestamp_hms.as_deref(),
            &iso_now,
            author.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn add_image_entry_desktop(
    session_path: String,
    image_base64: Option<String>,
    image_url: Option<String>,
    caption: String,
    timestamp_hms: String,
    iso_now: String,
    author: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let next_id = generate_entry_id();
        let clean_author = author.and_then(|a| {
            let t = a.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let clean_url = image_url.and_then(|u| {
            let t = u.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });

        let mut saved_image_file: Option<String> = None;
        let mut saved_path: Option<String> = None;
        if let Some(b64) = image_base64 {
            let image_bytes = STANDARD
                .decode(&b64)
                .map_err(|e| format!("Failed to decode image base64: {e}"))?;
            let image_file = format!("{next_id}_annot.png");
            let dest_path = dir.join(&image_file);
            fs::write(&dest_path, &image_bytes)
                .map_err(|e| format!("Failed to save image {image_file}: {e}"))?;
            saved_path = Some(dest_path.to_string_lossy().to_string());
            saved_image_file = Some(image_file);
        }

        if saved_image_file.is_none() && clean_url.is_none() {
            return Err("Image file or image URL is required".to_string());
        }

        parsed.entries.push(SessionEntry {
            id: next_id,
            timestamp: timestamp_hms,
            entry_type: "image_note".to_string(),
            image_file: saved_image_file,
            image_url: clean_url,
            video_file: None,
            video_url: None,
            mime_type: None,
            caption: Some(caption),
            content: None,
            title: None,
            rows: None,
            formulas: None,
            sync_status: Some("synced".to_string()),
            author: clean_author,
            updated_at: Some(iso_now.clone()),
        });
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)?;
        Ok(saved_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn overwrite_image_entry_desktop(
    session_path: String,
    entry_id: String,
    image_base64: Option<String>,
    image_url: Option<String>,
    caption: String,
    iso_now: String,
    author: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let clean_url = image_url.and_then(|u| {
            let t = u.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        if image_base64.is_none() && clean_url.is_none() {
            return Err("Image file or image URL is required".to_string());
        }

        let mut old_file_to_maybe_remove: Option<String> = None;
        {
            let target = parsed
                .entries
                .iter_mut()
                .find(|e| e.id == entry_id)
                .ok_or_else(|| format!("Entry not found: {entry_id}"))?;

            if let Some(b64) = image_base64 {
                let image_bytes = STANDARD
                    .decode(&b64)
                    .map_err(|e| format!("Failed to decode image base64: {e}"))?;
                let image_file = target
                    .image_file
                    .clone()
                    .unwrap_or_else(|| format!("{entry_id}_annot.png"));
                let dest_path = dir.join(&image_file);
                fs::write(&dest_path, &image_bytes)
                    .map_err(|e| format!("Failed to overwrite image {image_file}: {e}"))?;
                target.image_file = Some(image_file);
                target.image_url = clean_url;
            } else if let Some(url) = clean_url {
                old_file_to_maybe_remove = target.image_file.take();
                target.image_url = Some(url);
            }

            target.caption = Some(caption);
            target.sync_status = Some("synced".to_string());
            if let Some(a) = author.and_then(|s| {
                let t = s.trim().to_string();
                if t.is_empty() { None } else { Some(t) }
            }) {
                target.author = Some(a);
            }
            target.updated_at = Some(iso_now.clone());
        }

        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)?;

        if let Some(old_file) = old_file_to_maybe_remove {
            let still_referenced = parsed.entries.iter().any(|e| {
                e.image_file.as_deref() == Some(old_file.as_str())
                    || e.video_file.as_deref() == Some(old_file.as_str())
            });
            if !still_referenced {
                let _ = fs::remove_file(dir.join(&old_file));
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn add_video_entry_desktop(
    session_path: String,
    video_base64: Option<String>,
    file_ext: Option<String>,
    video_url: Option<String>,
    mime_type: Option<String>,
    caption: String,
    timestamp_hms: String,
    iso_now: String,
    author: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let next_id = generate_entry_id();
        let clean_author = author.and_then(|a| {
            let t = a.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let clean_url = video_url.and_then(|u| {
            let t = u.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });

        let mut saved_video_file: Option<String> = None;
        let mut saved_path: Option<String> = None;
        if let Some(b64) = video_base64 {
            let bytes = STANDARD
                .decode(&b64)
                .map_err(|e| format!("Failed to decode video base64: {e}"))?;
            let ext: String = file_ext
                .unwrap_or_else(|| "mp4".to_string())
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_lowercase();
            let final_ext = if ext.is_empty() { "mp4".to_string() } else { ext };
            let vf = format!("{next_id}_video.{final_ext}");
            let dest = dir.join(&vf);
            fs::write(&dest, &bytes).map_err(|e| format!("Failed to save video {vf}: {e}"))?;
            saved_path = Some(dest.to_string_lossy().to_string());
            saved_video_file = Some(vf);
        }

        if saved_video_file.is_none() && clean_url.is_none() {
            return Err("Video file or video URL is required".to_string());
        }

        parsed.entries.push(SessionEntry {
            id: next_id,
            timestamp: timestamp_hms,
            entry_type: "video_note".to_string(),
            image_file: None,
            image_url: None,
            video_file: saved_video_file,
            video_url: clean_url,
            mime_type,
            caption: Some(caption),
            content: None,
            title: None,
            rows: None,
            formulas: None,
            sync_status: Some("synced".to_string()),
            author: clean_author,
            updated_at: Some(iso_now.clone()),
        });
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)?;
        Ok(saved_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn reorder_entries_desktop(
    session_path: String,
    entry_ids: Vec<String>,
    iso_now: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let mut by_id: std::collections::HashMap<String, SessionEntry> = parsed
            .entries
            .drain(..)
            .map(|e| (e.id.clone(), e))
            .collect();
        let mut reordered = Vec::with_capacity(by_id.len());
        for id in entry_ids {
            if let Some(entry) = by_id.remove(&id) {
                reordered.push(entry);
            }
        }
        for (_, remaining) in by_id {
            reordered.push(remaining);
        }
        parsed.entries = reordered;
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn delete_entry_desktop(
    session_path: String,
    entry_id: String,
    iso_now: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let removed_files: Vec<String> = parsed
            .entries
            .iter()
            .filter(|e| e.id == entry_id)
            .flat_map(|e| {
                e.image_file
                    .clone()
                    .into_iter()
                    .chain(e.video_file.clone().into_iter())
            })
            .collect();
        parsed.entries.retain(|e| e.id != entry_id);
        if !parsed.deleted_ids.contains(&entry_id) {
            parsed.deleted_ids.push(entry_id.clone());
        }
        parsed.updated_at = iso_now;
        write_session_file(dir, &parsed)?;

        for f in removed_files {
            let still_referenced = parsed.entries.iter().any(|e| {
                e.image_file.as_deref() == Some(f.as_str())
                    || e.video_file.as_deref() == Some(f.as_str())
            });
            if !still_referenced {
                let _ = fs::remove_file(dir.join(&f));
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn delete_note_session(session_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&session_path);
        if dir.exists() && dir.is_dir() {
            fs::remove_dir_all(dir).map_err(|e| format!("Failed to delete note folder: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn read_file_bytes(file_path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        fs::read(&file_path).map_err(|e| format!("Failed to read file {file_path}: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn read_text_file(file_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs::read_to_string(&file_path).map_err(|e| format!("Failed to read text file {file_path}: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn list_folder_files(folder_path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&folder_path);
        if !dir.exists() || !dir.is_dir() {
            return Ok(vec![]);
        }
        let mut names = Vec::new();
        let entries = fs::read_dir(dir).map_err(|e| format!("Failed to read folder {folder_path}: {e}"))?;
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if !name.starts_with('.') && !name.ends_with(".tmp") {
                        names.push(name.to_string());
                    }
                }
            }
        }
        Ok(names)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn write_session_file_bytes(
    root_path: String,
    folder_name: String,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&root_path).join(&folder_name);
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder {folder_name}: {e}"))?;
        let dest = dir.join(&file_name);
        let tmp = dir.join(format!("{file_name}.tmp"));
        fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write temp {file_name}: {e}"))?;
        fs::rename(&tmp, &dest).map_err(|e| format!("Failed to rename temp {file_name}: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn write_session_text_file(
    root_path: String,
    folder_name: String,
    file_name: String,
    content: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&root_path).join(&folder_name);
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder {folder_name}: {e}"))?;
        let dest = dir.join(&file_name);
        let tmp = dir.join(format!("{file_name}.tmp"));
        fs::write(&tmp, content.as_bytes())
            .map_err(|e| format!("Failed to write temp {file_name}: {e}"))?;
        fs::rename(&tmp, &dest).map_err(|e| format!("Failed to rename temp {file_name}: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn write_session_file_base64(
    root_path: String,
    folder_name: String,
    file_name: String,
    content_base64: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = STANDARD
            .decode(&content_base64)
            .map_err(|e| format!("Failed to decode base64 for {file_name}: {e}"))?;
        let dir = Path::new(&root_path).join(&folder_name);
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder {folder_name}: {e}"))?;
        let dest = dir.join(&file_name);
        let tmp = dir.join(format!("{file_name}.tmp"));
        fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write temp {file_name}: {e}"))?;
        fs::rename(&tmp, &dest).map_err(|e| format!("Failed to rename temp {file_name}: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

static OAUTH_SERVER_GEN: AtomicU64 = AtomicU64::new(0);

fn bind_oauth_listener_42813() -> Result<(TcpListener, u64), String> {
    let my_gen = OAUTH_SERVER_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(listener) = TcpListener::bind("127.0.0.1:42813") {
        return Ok((listener, my_gen));
    }
    // Wake any idle previous OAuth accept loop on 42813 so it exits on generation mismatch
    if let Ok(mut conn) = std::net::TcpStream::connect("127.0.0.1:42813") {
        let _ = conn.write_all(b"GET /__supersede HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    }
    for _ in 0..8 {
        std::thread::sleep(Duration::from_millis(50));
        if let Ok(listener) = TcpListener::bind("127.0.0.1:42813") {
            return Ok((listener, my_gen));
        }
    }
    TcpListener::bind("127.0.0.1:42813")
        .map(|l| (l, my_gen))
        .map_err(|e| format!("Could not bind local OAuth callback port 42813: {e}"))
}

#[tauri::command]
async fn start_google_oauth_desktop(
    app: AppHandle,
    client_id: String,
    login_hint: Option<String>,
    prompt: Option<String>,
) -> Result<(), String> {
    let (listener, my_gen) = bind_oauth_listener_42813()?;
    let hint_val = login_hint.unwrap_or_default().trim().to_string();
    let prompt_val = prompt.unwrap_or_else(|| "consent".to_string());

    let html_page = format!(
        r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>NoteSync — Google Drive Sign-In</title>
  <script src="https://accounts.google.com/gsi/client" async defer></script>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #f8fafc; color: #0f172a; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }}
    .card {{ background:#ffffff; padding:32px; border-radius:20px; text-align:center; max-width:440px; border:1px solid #e2e8f0; box-shadow: 0 12px 32px rgba(15,23,42,0.08); }}
    .badge {{ width:48px; height:48px; margin:0 auto 14px; border-radius:14px; background:#fef3c7; color:#d97706; display:flex; align-items:center; justify-content:center; font-size:24px; font-weight:800; }}
    h2 {{ margin:0 0 8px 0; font-size:20px; color:#0f172a; }}
    p {{ color:#475569; font-size:14px; line-height:1.5; margin:0; }}
    button {{ background:#f59e0b; color:#0f172a; border:none; padding:12px 24px; border-radius:12px; font-weight:700; cursor:pointer; font-size:14px; margin-top:18px; }}
    button:hover {{ background:#fbbf24; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge" id="badge">N</div>
    <h2>NoteSync — Google Drive</h2>
    <p id="status">Connecting to your Google account...</p>
    <button id="btn" onclick="authorize()">Sign in with Google</button>
  </div>
  <script>
    var authTriggered = false;
    function authorize() {{
      if (!window.google?.accounts?.oauth2) {{
        document.getElementById('status').innerText = 'Loading Google Sign-In... please wait 1s and click again.';
        return;
      }}
      authTriggered = true;
      var config = {{
        client_id: {client_id:?},
        scope: 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email',
        callback: async (resp) => {{
          if (resp.access_token) {{
            await fetch('/token?access_token=' + encodeURIComponent(resp.access_token) + '&expires_in=' + encodeURIComponent(String(resp.expires_in || 3600)));
            document.getElementById('badge').innerText = '✓';
            document.getElementById('badge').style.background = '#d1fae5';
            document.getElementById('badge').style.color = '#047857';
            document.getElementById('status').innerText = 'Connected! You can close this tab and return to NoteSync.';
            document.getElementById('btn').style.display = 'none';
          }} else {{
            document.getElementById('status').innerText = 'Click below to sign in (' + (resp.error || 'Cancelled') + ').';
          }}
        }}
      }};
      var hint = {hint_val:?};
      if (hint) config.hint = hint;
      const client = google.accounts.oauth2.initTokenClient(config);
      client.requestAccessToken({{ prompt: {prompt_val:?} }});
    }}
    window.addEventListener('load', function() {{
      var attempts = 0;
      var poll = setInterval(function() {{
        attempts++;
        if (window.google?.accounts?.oauth2) {{
          clearInterval(poll);
          if (!authTriggered) authorize();
        }} else if (attempts > 25) {{
          clearInterval(poll);
          document.getElementById('status').innerText = 'Click below to connect your Google Drive account.';
        }}
      }}, 200);
    }});
  </script>
</body>
</html>"#
    );

    tauri::async_runtime::spawn_blocking(move || {
        // Serve the login page and wait for /token callback (max 10 requests)
        for _ in 0..10 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            if OAUTH_SERVER_GEN.load(Ordering::SeqCst) != my_gen {
                break;
            }
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");

            if first_line.starts_with("GET /__supersede") {
                break;
            }
            if first_line.starts_with("GET /token?") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let query = path.split('?').nth(1).unwrap_or("");
                let mut token = String::new();
                let mut expires_in: u64 = 3600;
                for pair in query.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        if k == "access_token" {
                            token = percent_decode(v);
                        } else if k == "expires_in" {
                            expires_in = percent_decode(v).parse::<u64>().unwrap_or(3600);
                        }
                    }
                }
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nOK";
                let _ = stream.write_all(resp.as_bytes());
                if !token.is_empty() {
                    let payload = serde_json::json!({
                        "access_token": token,
                        "expires_in": expires_in
                    });
                    let _ = app.emit("google-auth-token", payload);
                    break;
                }
            } else {
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html_page.len(),
                    html_page
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        }
    });

    spawn_open_url("http://localhost:42813")?;
    Ok(())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = &input[i + 1..i + 3];
            if let Ok(val) = u8::from_str_radix(hex, 16) {
                out.push(val);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn desktop_google_auth_store_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Could not determine config directory".to_string())?;
    Ok(base.join("NoteSync").join("google_auth.json"))
}

#[tauri::command]
fn load_desktop_google_auth_store() -> Result<Option<String>, String> {
    let path = desktop_google_auth_store_path()?;
    if !path.exists() {
        return Ok(None);
    }
    match fs::read_to_string(&path) {
        Ok(content) => Ok(Some(content)),
        Err(e) => Err(format!("Failed to read google_auth.json: {e}")),
    }
}

#[tauri::command]
fn save_desktop_google_auth_store(payload: String) -> Result<(), String> {
    let path = desktop_google_auth_store_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create NoteSync config dir: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write temp google_auth.json: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to save google_auth.json: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[tauri::command]
fn clear_desktop_google_auth_store() -> Result<(), String> {
    let path = desktop_google_auth_store_path()?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("Failed to remove google_auth.json: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn start_google_oauth_code_desktop(app: AppHandle, auth_url: String) -> Result<(), String> {
    let (listener, my_gen) = bind_oauth_listener_42813()?;

    let success_html = r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>NoteSync — Connected</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #f8fafc; color: #0f172a; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }
    .card { background:#ffffff; padding:32px; border-radius:20px; text-align:center; max-width:440px; border:1px solid #e2e8f0; box-shadow: 0 12px 32px rgba(15,23,42,0.08); }
    .badge { width:48px; height:48px; margin:0 auto 14px; border-radius:14px; background:#d1fae5; color:#047857; display:flex; align-items:center; justify-content:center; font-size:24px; font-weight:800; }
    h2 { margin:0 0 8px 0; font-size:20px; color:#0f172a; }
    p { color:#475569; font-size:14px; line-height:1.5; margin:0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">✓</div>
    <h2>Connected to Google Drive</h2>
    <p>NoteSync saved your sign-in securely. You can close this tab and return to NoteSync.</p>
  </div>
</body>
</html>"#;

    let error_html = r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>NoteSync — Sign-In Cancelled</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #f8fafc; color: #0f172a; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }
    .card { background:#ffffff; padding:32px; border-radius:20px; text-align:center; max-width:440px; border:1px solid #e2e8f0; box-shadow: 0 12px 32px rgba(15,23,42,0.08); }
    .badge { width:48px; height:48px; margin:0 auto 14px; border-radius:14px; background:#fee2e2; color:#b91c1c; display:flex; align-items:center; justify-content:center; font-size:24px; font-weight:800; }
    h2 { margin:0 0 8px 0; font-size:20px; color:#0f172a; }
    p { color:#475569; font-size:14px; line-height:1.5; margin:0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">!</div>
    <h2>Sign-In Not Completed</h2>
    <p>You can close this tab and return to NoteSync to try again.</p>
  </div>
</body>
</html>"#;

    tauri::async_runtime::spawn_blocking(move || {
        for _ in 0..10 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            if OAUTH_SERVER_GEN.load(Ordering::SeqCst) != my_gen {
                break;
            }
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");

            if first_line.starts_with("GET /__supersede") {
                break;
            }
            if first_line.starts_with("GET /favicon.ico") {
                let resp = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(resp.as_bytes());
                continue;
            }
            if first_line.starts_with("GET /callback?") || first_line.starts_with("GET /callback ") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let query = path.split('?').nth(1).unwrap_or("");
                let mut code = String::new();
                let mut state = String::new();
                let mut error = String::new();
                for pair in query.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        match k {
                            "code" => code = percent_decode(v),
                            "state" => state = percent_decode(v),
                            "error" => error = percent_decode(v),
                            _ => {}
                        }
                    }
                }
                let html = if !code.is_empty() && error.is_empty() {
                    success_html
                } else {
                    error_html
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html.len(),
                    html
                );
                let _ = stream.write_all(resp.as_bytes());
                let payload = serde_json::json!({
                    "code": if code.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(code) },
                    "state": if state.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(state) },
                    "error": if error.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(error) },
                });
                let _ = app.emit("google-auth-code", payload);
                break;
            } else {
                let resp = "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nNot Found";
                let _ = stream.write_all(resp.as_bytes());
            }
        }
    });

    spawn_open_url(&auth_url)?;
    Ok(())
}

#[tauri::command]
async fn start_google_gemini_oauth_desktop(
    app: AppHandle,
    client_id: String,
    scopes: Option<String>,
) -> Result<(), String> {
    let (listener, my_gen) = bind_oauth_listener_42813()?;

    let scope_str = scopes
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            "https://www.googleapis.com/auth/generative-language.retriever https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email".to_string()
        });

    let html_page = format!(
        r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>NoteSync — Google Gemini Account Sign-In</title>
  <script src="https://accounts.google.com/gsi/client" async defer></script>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #f8fafc; color: #0f172a; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }}
    .card {{ background:#ffffff; padding:32px; border-radius:16px; text-align:center; max-width:440px; border:1px solid #e2e8f0; box-shadow: 0 10px 30px rgba(15,23,42,0.08); }}
    h2 {{ margin:0 0 8px 0; font-size:20px; color:#0f172a; }}
    p {{ color:#334155; font-size:14px; line-height:1.5; }}
    button {{ background:#2563eb; color:#ffffff; border:none; padding:12px 24px; border-radius:10px; font-weight:600; cursor:pointer; font-size:14px; margin-top:16px; }}
    button:hover {{ background:#1d4ed8; }}
  </style>
</head>
<body>
  <div class="card">
    <h2>NoteSync — Google AI Sign-In</h2>
    <p id="status">Sign in with your Google account to use Gemini AI directly inside NoteSync.</p>
    <button id="btn" onclick="authorize()">Sign in with Google</button>
  </div>
  <script>
    function authorize() {{
      if (!window.google?.accounts?.oauth2) {{
        document.getElementById('status').innerText = 'Loading Google Sign-In... please wait 1s and click again.';
        return;
      }}
      const client = google.accounts.oauth2.initTokenClient({{
        client_id: {client_id:?},
        scope: {scope_str:?},
        callback: async (resp) => {{
          if (resp.access_token) {{
            await fetch('/token?access_token=' + encodeURIComponent(resp.access_token) + '&expires_in=' + encodeURIComponent(String(resp.expires_in || 3600)));
            document.getElementById('status').innerText = 'Connected! You can close this tab and return to NoteSync.';
            document.getElementById('btn').style.display = 'none';
          }} else {{
            document.getElementById('status').innerText = 'Error: ' + (resp.error || 'Sign-in failed');
          }}
        }}
      }});
      client.requestAccessToken({{ prompt: 'consent' }});
    }}
  </script>
</body>
</html>"#
    );

    tauri::async_runtime::spawn_blocking(move || {
        for _ in 0..10 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            if OAUTH_SERVER_GEN.load(Ordering::SeqCst) != my_gen {
                break;
            }
            let mut buf = [0u8; 8192];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");

            if first_line.starts_with("GET /__supersede") {
                break;
            }
            if first_line.starts_with("GET /token?") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let query = path.split('?').nth(1).unwrap_or("");
                let mut token = String::new();
                let mut expires_in: u64 = 3600;
                for pair in query.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        if k == "access_token" {
                            token = percent_decode(v);
                        } else if k == "expires_in" {
                            expires_in = percent_decode(v).parse::<u64>().unwrap_or(3600);
                        }
                    }
                }
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nOK";
                let _ = stream.write_all(resp.as_bytes());
                if !token.is_empty() {
                    let payload = serde_json::json!({
                        "access_token": token,
                        "expires_in": expires_in
                    });
                    let _ = app.emit("google-gemini-auth-token", payload);
                    break;
                }
            } else {
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html_page.len(),
                    html_page
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        }
    });

    spawn_open_url("http://localhost:42813")?;
    Ok(())
}

fn spawn_open_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        spawn_open_url(&url)?;
        Ok(url)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn try_shorten_with_curl(endpoint: &str, extra_args: &[&str], long_url: &str) -> Option<String> {
    let url_arg = format!("url={long_url}");
    let mut cmd = Command::new("curl");
    cmd.args(["-sS", "-f", "--max-time", "8", "-X", "POST"]);
    cmd.args(extra_args);
    cmd.arg("--data-urlencode");
    cmd.arg(&url_arg);
    cmd.arg(endpoint);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let body = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if body.starts_with("https://") || body.starts_with("http://") {
        Some(body)
    } else {
        None
    }
}

#[tauri::command]
async fn shorten_url(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = url.trim();
        if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
            return Err("Invalid URL".to_string());
        }

        let providers: &[(&str, &[&str])] = &[
            ("https://clck.ru/--", &[]),
            ("https://is.gd/create.php", &["-d", "format=simple"]),
            ("https://v.gd/create.php", &["-d", "format=simple"]),
            ("https://tinyurl.com/api-create.php", &[]),
        ];

        for (endpoint, extra) in providers {
            if let Some(short) = try_shorten_with_curl(endpoint, extra, trimmed) {
                return Ok(short);
            }
        }

        Err("All URL shortener services rejected or timed out (link may be too long).".to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn translate_text(
    text: String,
    source_lang: String,
    target_lang: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        let sl = if source_lang.trim().is_empty() { "vi" } else { source_lang.trim() };
        let tl = if target_lang.trim().is_empty() { "en" } else { target_lang.trim() };
        let q_arg = format!("q={trimmed}");
        let sl_arg = format!("sl={sl}");
        let tl_arg = format!("tl={tl}");

        let output = Command::new("curl")
            .args([
                "-sS",
                "-f",
                "--max-time",
                "10",
                "-X",
                "POST",
                "-d",
                "client=gtx",
                "-d",
                &sl_arg,
                "-d",
                &tl_arg,
                "-d",
                "dt=t",
                "--data-urlencode",
                &q_arg,
                "https://translate.googleapis.com/translate_a/single",
            ])
            .output()
            .map_err(|e| format!("Failed to invoke curl for translation: {e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Translation request failed: {stderr}"));
        }

        let json: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("Failed to parse translation response: {e}"))?;
        let mut translated = String::new();
        if let Some(segments) = json.get(0).and_then(|v| v.as_array()) {
            for seg in segments {
                if let Some(part) = seg.get(0).and_then(|v| v.as_str()) {
                    translated.push_str(part);
                }
            }
        }
        if translated.is_empty() {
            return Err("Translation returned empty result".to_string());
        }
        Ok(translated)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OllamaHealthInfo {
    pub running: bool,
    pub installed: bool,
    pub binary_path: Option<String>,
    pub base_url: String,
    pub models: Vec<String>,
}

fn is_localhost_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://[::1]")
}

fn normalize_ollama_origin(base_url: Option<String>) -> Result<String, String> {
    let raw = base_url
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
        .trim()
        .to_string();
    if !is_localhost_url(&raw) {
        return Err("Chỉ hỗ trợ địa chỉ localhost/127.0.0.1 cho AI Nội bộ.".to_string());
    }
    let no_slash = raw.trim_end_matches('/');
    let origin = no_slash
        .strip_suffix("/v1/chat/completions")
        .or_else(|| no_slash.strip_suffix("/chat/completions"))
        .or_else(|| no_slash.strip_suffix("/v1"))
        .unwrap_or(no_slash);
    Ok(origin.to_string())
}

fn find_ollama_binary() -> Option<String> {
    for candidate in ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"] {
        if Path::new(candidate).exists() {
            return Some(candidate.to_string());
        }
    }
    if let Ok(output) = Command::new("which").arg("ollama").output() {
        if output.status.success() {
            let p = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !p.is_empty() {
                return Some(p);
            }
        }
    }
    None
}

#[tauri::command]
async fn ollama_health_check(base_url: Option<String>) -> Result<OllamaHealthInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let origin = normalize_ollama_origin(base_url)?;
        let binary_path = find_ollama_binary();
        let installed = binary_path.is_some();
        let tags_url = format!("{origin}/api/tags");

        let mut running = false;
        let mut models: Vec<String> = Vec::new();
        if let Ok(output) = Command::new("curl")
            .args(["-sS", "-f", "--max-time", "3", &tags_url])
            .output()
        {
            if output.status.success() {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    running = true;
                    if let Some(arr) = json.get("models").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                                if !name.trim().is_empty() {
                                    models.push(name.trim().to_string());
                                }
                            }
                        }
                    }
                }
            }
        }

        Ok(OllamaHealthInfo {
            running,
            installed,
            binary_path,
            base_url: origin,
            models,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn start_ollama_service() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bin = find_ollama_binary()
            .ok_or_else(|| "Ollama chưa được cài đặt trên máy Mac.".to_string())?;
        Command::new(bin)
            .arg("serve")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Không khởi động được Ollama serve: {e}"))?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn ollama_chat_proxy(base_url: String, body_json: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = base_url.trim();
        if !is_localhost_url(trimmed) {
            return Err("ollama_chat_proxy chỉ chấp nhận localhost/127.0.0.1.".to_string());
        }
        let clean = trimmed.trim_end_matches('/');
        let endpoint = if clean.ends_with("/chat/completions") {
            clean.to_string()
        } else if clean.ends_with("/v1") {
            format!("{clean}/chat/completions")
        } else {
            format!("{clean}/v1/chat/completions")
        };

        let mut child = Command::new("curl")
            .args([
                "-sS",
                "--max-time",
                "240",
                "-X",
                "POST",
                "-H",
                "Content-Type: application/json",
                "--data-binary",
                "@-",
                &endpoint,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Không chạy được curl proxy cho Ollama: {e}"))?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(body_json.as_bytes())
                .map_err(|e| format!("Không ghi được payload gửi Ollama: {e}"))?;
        }

        let output = child
            .wait_with_output()
            .map_err(|e| format!("Lỗi chờ phản hồi từ Ollama: {e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Kết nối Ollama thất bại: {stderr}"));
        }

        String::from_utf8(output.stdout)
            .map_err(|e| format!("Phản hồi từ Ollama không hợp lệ UTF-8: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedVideoLink {
    pub kind: String,
    pub final_url: String,
    pub title: Option<String>,
    pub thumbnail_url: Option<String>,
    pub stream_urls: Vec<String>,
    pub drive_file_id: Option<String>,
}

fn extract_drive_file_id_rust(raw: &str) -> Option<String> {
    let patterns = ["/file/d/", "/d/", "id="];
    for pat in patterns {
        if let Some(pos) = raw.find(pat) {
            let rest = &raw[pos + pat.len()..];
            let id: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if id.len() >= 12 {
                return Some(id);
            }
        }
    }
    None
}

fn unescape_html_and_json_url(raw: &str) -> String {
    raw.replace("\\u003d", "=")
        .replace("\\u0026", "&")
        .replace("\\u002F", "/")
        .replace("\\u002f", "/")
        .replace("\\/", "/")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

fn extract_meta_content(html: &str, property_name: &str) -> Option<String> {
    let needles = [
        format!("property=\"{property_name}\""),
        format!("property='{property_name}'"),
        format!("name=\"{property_name}\""),
    ];
    for needle in needles {
        if let Some(prop_idx) = html.find(&needle) {
            let tag_start = html[..prop_idx].rfind('<').unwrap_or(prop_idx);
            let tag_end_rel = html[prop_idx..].find('>')?;
            let tag_slice = &html[tag_start..prop_idx + tag_end_rel];
            for attr in ["content=\"", "content='"] {
                if let Some(c_idx) = tag_slice.find(attr) {
                    let quote = attr.chars().last().unwrap_or('"');
                    let after = &tag_slice[c_idx + attr.len()..];
                    if let Some(end_q) = after.find(quote) {
                        let val = unescape_html_and_json_url(after[..end_q].trim());
                        if !val.is_empty() {
                            return Some(val);
                        }
                    }
                }
            }
        }
    }
    None
}

fn collect_matching_urls(html: &str, prefix: &str) -> Vec<String> {
    let mut results: Vec<String> = Vec::new();
    let mut offset = 0usize;
    while let Some(rel) = html[offset..].find(prefix) {
        let start = offset + rel;
        let rest = &html[start..];
        let end_rel = rest
            .find(|c: char| c == '"' || c == '\'' || c == '<' || c == '>' || c == ')' || c.is_whitespace())
            .unwrap_or_else(|| rest.len().min(600));
        let raw_url = &rest[..end_rel.min(600)];
        let clean = unescape_html_and_json_url(raw_url);
        let clean_trimmed = clean.trim_end_matches('\\').to_string();
        if clean_trimmed.len() > prefix.len() && !results.contains(&clean_trimmed) {
            results.push(clean_trimmed);
        }
        offset = start + prefix.len();
    }
    results
}

#[tauri::command]
async fn resolve_video_link(url: String) -> Result<ResolvedVideoLink, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = url.trim().to_string();
        if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
            return Err("Link video phải bắt đầu bằng https:// hoặc http://".to_string());
        }

        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("drive.google.com") || lower.contains("docs.google.com") {
            let file_id = extract_drive_file_id_rust(&trimmed);
            let thumb = file_id
                .as_ref()
                .map(|id| format!("https://drive.google.com/thumbnail?id={id}&sz=w960"));
            return Ok(ResolvedVideoLink {
                kind: "google_drive".to_string(),
                final_url: trimmed,
                title: None,
                thumbnail_url: thumb,
                stream_urls: Vec::new(),
                drive_file_id: file_id,
            });
        }

        if lower.starts_with("https://lh3.googleusercontent.com/") {
            let base = trimmed.split('=').next().unwrap_or(&trimmed);
            return Ok(ResolvedVideoLink {
                kind: "google_photos".to_string(),
                final_url: trimmed.clone(),
                title: Some("Google Photos Video".to_string()),
                thumbnail_url: Some(format!("{base}=w960-h540")),
                stream_urls: vec![
                    format!("{base}=m37"),
                    format!("{base}=m22"),
                    format!("{base}=m18"),
                    format!("{base}=dv"),
                ],
                drive_file_id: None,
            });
        }

        let is_google_photos =
            lower.contains("photos.app.goo.gl") || lower.contains("photos.google.com");
        let primary_ua = if is_google_photos {
            Some("Mozilla/5.0 (compatible; WhatsApp/2.0)")
        } else {
            Some("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
        };

        let fetch_html_with_ua = |ua: Option<&str>| -> Result<(String, String), String> {
            let mut args: Vec<String> = vec![
                "-sSL".to_string(),
                "--max-time".to_string(),
                "12".to_string(),
            ];
            if let Some(u) = ua {
                args.push("-A".to_string());
                args.push(u.to_string());
            }
            args.push("-w".to_string());
            args.push("\n__FINAL_URL__:%{url_effective}".to_string());
            args.push(trimmed.clone());

            let output = no_window_command("curl")
                .args(&args)
                .output()
                .map_err(|e| format!("Không kiểm tra được link video: {e}"))?;

            let raw_stdout = String::from_utf8_lossy(&output.stdout).to_string();
            Ok(match raw_stdout.rfind("\n__FINAL_URL__:") {
                Some(idx) => (
                    raw_stdout[..idx].to_string(),
                    raw_stdout[idx + "\n__FINAL_URL__:".len()..]
                        .trim()
                        .to_string(),
                ),
                None => (raw_stdout, trimmed.clone()),
            })
        };

        let (mut html, mut final_url) = fetch_html_with_ua(primary_ua)?;

        let mut title = extract_meta_content(&html, "og:title");
        let mut og_image = extract_meta_content(&html, "og:image");
        let mut og_video = extract_meta_content(&html, "og:video")
            .or_else(|| extract_meta_content(&html, "og:video:secure_url"));
        let mut video_downloads =
            collect_matching_urls(&html, "https://video-downloads.googleusercontent.com/");
        let mut lh3_pw: Vec<String> = collect_matching_urls(&html, "https://lh3.googleusercontent.com/")
            .into_iter()
            .filter(|u| u.contains("/pw/"))
            .collect();

        if is_google_photos
            && og_image.is_none()
            && og_video.is_none()
            && video_downloads.is_empty()
            && lh3_pw.is_empty()
        {
            if let Ok((retry_html, retry_final)) = fetch_html_with_ua(None) {
                html = retry_html;
                final_url = retry_final;
                title = extract_meta_content(&html, "og:title");
                og_image = extract_meta_content(&html, "og:image");
                og_video = extract_meta_content(&html, "og:video")
                    .or_else(|| extract_meta_content(&html, "og:video:secure_url"));
                video_downloads =
                    collect_matching_urls(&html, "https://video-downloads.googleusercontent.com/");
                lh3_pw = collect_matching_urls(&html, "https://lh3.googleusercontent.com/")
                    .into_iter()
                    .filter(|u| u.contains("/pw/"))
                    .collect();
            }
        }

        let mut stream_urls = video_downloads;
        let mut thumbnail_url = og_image.clone();
        let photo_base_url = og_image
            .as_ref()
            .filter(|u| u.contains("googleusercontent.com/"))
            .or_else(|| lh3_pw.first())
            .cloned();

        if let Some(media_url) = photo_base_url {
            if thumbnail_url.is_none() {
                thumbnail_url = Some(media_url.clone());
            }
            let base = media_url.split('=').next().unwrap_or(&media_url);
            for suffix in ["=m22", "=m37", "=m18", "=dv"] {
                let cand = format!("{base}{suffix}");
                if !stream_urls.contains(&cand) {
                    stream_urls.push(cand);
                }
            }
        }

        if let Some(v) = og_video {
            if !stream_urls.contains(&v) {
                stream_urls.push(v);
            }
        }

        let final_lower = final_url.to_ascii_lowercase();
        let kind = if is_google_photos || final_lower.contains("photos.google.com") {
            "google_photos"
        } else {
            "generic"
        };

        Ok(ResolvedVideoLink {
            kind: kind.to_string(),
            final_url,
            title,
            thumbnail_url,
            stream_urls,
            drive_file_id: None,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

fn no_window_command(program: &str) -> Command {
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

pub(crate) fn unique_temp_path(prefix: &str, ext: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let suffix = if ext.is_empty() {
        String::new()
    } else {
        format!(".{}", ext.trim_start_matches('.'))
    };
    std::env::temp_dir().join(format!("{prefix}_{pid}_{nanos}_{seq}{suffix}"))
}

pub(crate) fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        Some("image/png")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

pub(crate) fn looks_like_convertible_image(bytes: &[u8], hint_ext: Option<&str>) -> bool {
    let first_non_ws = bytes.iter().find(|b| !b.is_ascii_whitespace()).copied();
    if matches!(first_non_ws, Some(b'<') | Some(b'{')) {
        return false;
    }
    if zalo_media::is_jxl_bytes(bytes) {
        return true;
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        return true;
    }
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") || bytes.starts_with(b"BM") {
        return true;
    }
    if let Some(ext) = hint_ext {
        let lower = ext.trim_start_matches('.').to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "heic" | "heif" | "tif" | "tiff" | "bmp" | "avif" | "icns" | "jp2" | "jxl"
        ) {
            return true;
        }
    }
    false
}

pub(crate) fn normalize_image_bytes_to_data_url(
    bytes: Vec<u8>,
    hint_ext: Option<&str>,
) -> Result<String, String> {
    const MAX_IMAGE_BYTES: usize = 40 * 1024 * 1024;
    if bytes.is_empty() {
        return Err("Dữ liệu ảnh rỗng.".to_string());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("Ảnh quá lớn (> 40 MB).".to_string());
    }

    if let Some(mime) = detect_image_mime(&bytes) {
        let encoded = STANDARD.encode(bytes);
        return Ok(format!("data:{mime};base64,{encoded}"));
    }

    if looks_like_convertible_image(&bytes, hint_ext) {
        #[cfg(target_os = "macos")]
        {
            let in_ext = hint_ext
                .map(|e| e.trim_start_matches('.').to_ascii_lowercase())
                .filter(|e| !e.is_empty())
                .unwrap_or_else(|| {
                    if zalo_media::is_jxl_bytes(&bytes) {
                        "jxl".to_string()
                    } else {
                        "img".to_string()
                    }
                });
            let in_path = unique_temp_path("notesync_img_in", &in_ext);
            let out_path = unique_temp_path("notesync_img_out", "png");
            fs::write(&in_path, &bytes)
                .map_err(|e| format!("Không ghi được file ảnh tạm: {e}"))?;
            let status = Command::new("/usr/bin/sips")
                .arg("-s")
                .arg("format")
                .arg("png")
                .arg(&in_path)
                .arg("--out")
                .arg(&out_path)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            let _ = fs::remove_file(&in_path);

            let png_bytes = match status {
                Ok(st) if st.success() => fs::read(&out_path).ok(),
                _ => None,
            };
            let _ = fs::remove_file(&out_path);

            if let Some(out_bytes) = png_bytes {
                if out_bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                    let encoded = STANDARD.encode(out_bytes);
                    return Ok(format!("data:image/png;base64,{encoded}"));
                }
            }
            return Err("Không thể chuyển đổi định dạng ảnh này sang PNG.".to_string());
        }
        #[cfg(target_os = "windows")]
        {
            let in_ext = hint_ext
                .map(|e| e.trim_start_matches('.').to_ascii_lowercase())
                .filter(|e| !e.is_empty())
                .unwrap_or_else(|| "img".to_string());
            let in_path = unique_temp_path("notesync_img_in", &in_ext);
            let out_path = unique_temp_path("notesync_img_out", "png");
            fs::write(&in_path, &bytes)
                .map_err(|e| format!("Không ghi được file ảnh tạm: {e}"))?;
            let ps_script = "Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile($env:NOTESYNC_IMG_IN); try { $img.Save($env:NOTESYNC_IMG_OUT, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $img.Dispose() }";
            let status = no_window_command("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
                .env("NOTESYNC_IMG_IN", &in_path)
                .env("NOTESYNC_IMG_OUT", &out_path)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            let _ = fs::remove_file(&in_path);

            let png_bytes = match status {
                Ok(st) if st.success() => fs::read(&out_path).ok(),
                _ => None,
            };
            let _ = fs::remove_file(&out_path);

            if let Some(out_bytes) = png_bytes {
                if out_bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                    let encoded = STANDARD.encode(out_bytes);
                    return Ok(format!("data:image/png;base64,{encoded}"));
                }
            }
            return Err("Định dạng ảnh này chưa được hỗ trợ trực tiếp trên Windows; hãy chuyển sang PNG/JPG.".to_string());
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            return Err(
                "Định dạng ảnh này chưa được hỗ trợ trực tiếp; hãy chuyển sang PNG/JPG."
                    .to_string(),
            );
        }
    }

    Err("Dữ liệu không phải hình ảnh hợp lệ.".to_string())
}

fn strip_lh3_size_suffix(url: &str) -> &str {
    let base_no_query = url.split('?').next().unwrap_or(url);
    if let Some(last_slash) = base_no_query.rfind('/') {
        if let Some(eq_rel) = base_no_query[last_slash..].find('=') {
            return &base_no_query[..last_slash + eq_rel];
        }
    }
    base_no_query
}

fn percent_decode_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipboardImageResult {
    pub kind: String,
    pub data_url: Option<String>,
    pub url: Option<String>,
}

#[tauri::command]
async fn read_local_image_data_url(file_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = file_path.trim();
        let decoded_path = if let Some(stripped) = trimmed.strip_prefix("file://") {
            let without_host = stripped.strip_prefix("localhost").unwrap_or(stripped);
            let decoded = percent_decode_path(without_host);
            #[cfg(target_os = "windows")]
            {
                let b = decoded.as_bytes();
                if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
                    decoded[1..].to_string()
                } else {
                    decoded
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                decoded
            }
        } else {
            trimmed.to_string()
        };
        let path = Path::new(&decoded_path);
        if !path.is_file() {
            return Err(format!("Không tìm thấy file ảnh: {decoded_path}"));
        }
        let ext = path.extension().and_then(|e| e.to_str());
        let bytes =
            fs::read(path).map_err(|e| format!("Không đọc được file ảnh {decoded_path}: {e}"))?;
        normalize_image_bytes_to_data_url(bytes, ext)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn normalize_image_bytes_base64(
    image_base64: String,
    hint_ext: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = STANDARD
            .decode(image_base64.trim())
            .map_err(|e| format!("Dữ liệu ảnh không hợp lệ: {e}"))?;
        normalize_image_bytes_to_data_url(bytes, hint_ext.as_deref())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn parse_clipboard_script_output(
    raw_stdout: &str,
    temp_base_str: &str,
) -> Result<ClipboardImageResult, String> {
    let stdout = raw_stdout.trim();
    if let Some(path_str) = stdout.strip_prefix("FILE:") {
        let path = Path::new(path_str.trim());
        if !path.is_file() {
            return Err(format!("Không tìm thấy file ảnh từ clipboard: {path_str}"));
        }
        let ext = path.extension().and_then(|e| e.to_str());
        let bytes =
            fs::read(path).map_err(|e| format!("Không đọc được file từ clipboard: {e}"))?;
        let data_url = normalize_image_bytes_to_data_url(bytes, ext)?;
        return Ok(ClipboardImageResult {
            kind: "image".to_string(),
            data_url: Some(data_url),
            url: None,
        });
    }

    if let Some(ext) = stdout.strip_prefix("DATA:") {
        let clean_ext = ext.trim();
        let data_path = PathBuf::from(format!("{temp_base_str}.{clean_ext}"));
        let bytes_res = fs::read(&data_path);
        let _ = fs::remove_file(&data_path);
        let bytes = bytes_res.map_err(|e| format!("Không đọc được dữ liệu ảnh clipboard: {e}"))?;
        let data_url = normalize_image_bytes_to_data_url(bytes, Some(clean_ext))?;
        return Ok(ClipboardImageResult {
            kind: "image".to_string(),
            data_url: Some(data_url),
            url: None,
        });
    }

    if let Some(data_url) = stdout.strip_prefix("DATAURL:") {
        return Ok(ClipboardImageResult {
            kind: "image".to_string(),
            data_url: Some(data_url.trim().to_string()),
            url: None,
        });
    }

    if let Some(url) = stdout.strip_prefix("URL:") {
        return Ok(ClipboardImageResult {
            kind: "url".to_string(),
            data_url: None,
            url: Some(url.trim().to_string()),
        });
    }

    Ok(ClipboardImageResult {
        kind: "empty".to_string(),
        data_url: None,
        url: None,
    })
}

#[tauri::command]
async fn read_clipboard_image() -> Result<ClipboardImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let temp_base = unique_temp_path("notesync_clip", "");
            let temp_base_str = temp_base.to_string_lossy().to_string();
            let jxa_script = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');

function run(argv) {
  var outBase = argv[0];
  var pb = $.NSPasteboard.generalPasteboard;
  if (!pb || pb.isNil()) {
    return 'EMPTY';
  }
  var imageExts = ['png','jpg','jpeg','webp','gif','heic','heif','tif','tiff','bmp','avif','jxl'];

  function hasImageExt(p) {
    var lower = String(p || '').toLowerCase();
    var dot = lower.lastIndexOf('.');
    if (dot < 0) return false;
    var ext = lower.slice(dot + 1);
    return imageExts.indexOf(ext) >= 0;
  }

  // 1. Check public.file-url FIRST so Finder Cmd+C reads the real file instead of Finder icon TIFF
  var fileUrlObj = pb.stringForType('public.file-url');
  if (fileUrlObj && !fileUrlObj.isNil()) {
    var fileUrlStr = ObjC.unwrap(fileUrlObj);
    if (fileUrlStr) {
      var nsUrl = $.NSURL.URLWithString(fileUrlStr);
      if (nsUrl && !nsUrl.isNil()) {
        var resolved = nsUrl.filePathURL;
        var pathObj = (resolved && !resolved.isNil()) ? resolved.path : nsUrl.path;
        var posix = pathObj && !pathObj.isNil() ? ObjC.unwrap(pathObj) : '';
        if (posix && hasImageExt(posix)) {
          return 'FILE:' + posix;
        }
      }
      // Fall through to direct image / TIFF / HTML pasteboard types (e.g., Zalo extensionless file URL)
    }
  }

  // 2. Check direct image pasteboard types
  var directTypes = [
    { uti: 'public.png', ext: 'png' },
    { uti: 'public.jpeg', ext: 'jpg' },
    { uti: 'com.compuserve.gif', ext: 'gif' },
    { uti: 'org.webmproject.webp', ext: 'webp' },
    { uti: 'public.heic', ext: 'heic' }
  ];
  for (var i = 0; i < directTypes.length; i++) {
    var dt = pb.dataForType(directTypes[i].uti);
    if (dt && !dt.isNil() && Number(dt.length) > 0) {
      dt.writeToFileAtomically(outBase + '.' + directTypes[i].ext, true);
      return 'DATA:' + directTypes[i].ext;
    }
  }

  // TIFF (Apple Photos, Preview, screenshots, etc.) -> convert via NSBitmapImageRep to PNG, fallback raw tiff
  var tiffData = pb.dataForType('public.tiff');
  if (tiffData && !tiffData.isNil() && Number(tiffData.length) > 0) {
    var rep = $.NSBitmapImageRep.imageRepWithData(tiffData);
    if (rep && !rep.isNil()) {
      var pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      if (pngData && !pngData.isNil() && Number(pngData.length) > 0) {
        pngData.writeToFileAtomically(outBase + '.png', true);
        return 'DATA:png';
      }
    }
    tiffData.writeToFileAtomically(outBase + '.tiff', true);
    return 'DATA:tiff';
  }

  // 3. Check public.html for <img src="...">
  var htmlObj = pb.stringForType('public.html');
  if (htmlObj && !htmlObj.isNil()) {
    var htmlStr = ObjC.unwrap(htmlObj) || '';
    var m = htmlStr.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (m && m[1]) {
      var src = m[1].replace(/&amp;/g, '&').trim();
      if (src.indexOf('data:image/') === 0) {
        return 'DATAURL:' + src;
      }
      if (src.indexOf('https://') === 0 || src.indexOf('http://') === 0) {
        return 'URL:' + src;
      }
      if (src.indexOf('file://') === 0) {
        var htmlNsUrl = $.NSURL.URLWithString(src);
        if (htmlNsUrl && !htmlNsUrl.isNil()) {
          var htmlResolved = htmlNsUrl.filePathURL;
          var htmlPathObj = (htmlResolved && !htmlResolved.isNil()) ? htmlResolved.path : htmlNsUrl.path;
          var htmlPosix = htmlPathObj && !htmlPathObj.isNil() ? ObjC.unwrap(htmlPathObj) : '';
          if (htmlPosix) {
            return 'FILE:' + htmlPosix;
          }
        }
      }
    }
  }

  // 4. Check public.url and public.utf8-plain-text
  var candidates = [pb.stringForType('public.url'), pb.stringForType('public.utf8-plain-text')];
  for (var j = 0; j < candidates.length; j++) {
    var sObj = candidates[j];
    if (sObj && !sObj.isNil()) {
      var s = (ObjC.unwrap(sObj) || '').trim();
      if (s.indexOf('https://') === 0 || s.indexOf('http://') === 0) {
        return 'URL:' + s;
      }
      if (s.indexOf('/') === 0 && hasImageExt(s)) {
        return 'FILE:' + s;
      }
    }
  }

  return 'EMPTY';
}
"#;
            let output = Command::new("/usr/bin/osascript")
                .arg("-l")
                .arg("JavaScript")
                .arg("-e")
                .arg(jxa_script)
                .arg(&temp_base_str)
                .output()
                .map_err(|e| format!("Không đọc được Clipboard macOS: {e}"))?;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!("Lỗi đọc Clipboard: {}", stderr.trim()));
            }

            let stdout = String::from_utf8_lossy(&output.stdout);
            parse_clipboard_script_output(&stdout, &temp_base_str)
        }
        #[cfg(target_os = "windows")]
        {
            let temp_base = unique_temp_path("notesync_clip", "");
            let temp_base_str = temp_base.to_string_lossy().to_string();
            let ps_script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$outBase = $env:NOTESYNC_CLIP_OUT
$exts = @('.png','.jpg','.jpeg','.webp','.gif','.heic','.heif','.tif','.tiff','.bmp','.avif','.jxl')

if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
  $files = [System.Windows.Forms.Clipboard]::GetFileDropList()
  if ($files -and $files.Count -gt 0) {
    $first = [string]$files[0]
    $ext = [System.IO.Path]::GetExtension($first).ToLowerInvariant()
    if ($exts -contains $ext) {
      Write-Output ("FILE:" + $first)
      exit 0
    }
  }
}

if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
  $img = [System.Windows.Forms.Clipboard]::GetImage()
  if ($img) {
    try {
      $img.Save(($outBase + ".png"), [System.Drawing.Imaging.ImageFormat]::Png)
      Write-Output "DATA:png"
      exit 0
    } finally {
      $img.Dispose()
    }
  }
}

if ([System.Windows.Forms.Clipboard]::ContainsText([System.Windows.Forms.TextDataFormat]::Html)) {
  $html = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::Html)
  if ($html -match '<img[^>]+src=["'']([^"'']+)["'']') {
    $src = $Matches[1].Replace('&amp;', '&').Trim()
    if ($src.StartsWith('data:image/')) {
      Write-Output ("DATAURL:" + $src)
      exit 0
    }
    if ($src.StartsWith('https://') -or $src.StartsWith('http://')) {
      Write-Output ("URL:" + $src)
      exit 0
    }
  }
}

if ([System.Windows.Forms.Clipboard]::ContainsText()) {
  $txt = ([System.Windows.Forms.Clipboard]::GetText()).Trim()
  if ($txt.StartsWith('https://') -or $txt.StartsWith('http://')) {
    Write-Output ("URL:" + $txt)
    exit 0
  }
  if ($txt.Length -gt 2 -and [System.IO.File]::Exists($txt)) {
    $ext = [System.IO.Path]::GetExtension($txt).ToLowerInvariant()
    if ($exts -contains $ext) {
      Write-Output ("FILE:" + $txt)
      exit 0
    }
  }
}

Write-Output "EMPTY"
"#;
            let output = no_window_command("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps_script])
                .env("NOTESYNC_CLIP_OUT", &temp_base_str)
                .output()
                .map_err(|e| format!("Không đọc được Clipboard Windows: {e}"))?;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!("Lỗi đọc Clipboard: {}", stderr.trim()));
            }

            let stdout = String::from_utf8_lossy(&output.stdout);
            parse_clipboard_script_output(&stdout, &temp_base_str)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Ok(ClipboardImageResult {
                kind: "empty".to_string(),
                data_url: None,
                url: None,
            })
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn read_clipboard_text() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let output = Command::new("pbpaste")
                .output()
                .map_err(|e| format!("Không đọc được Clipboard macOS: {e}"))?;
            if !output.status.success() {
                return Ok(String::new());
            }
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        }
        #[cfg(target_os = "windows")]
        {
            let ps_script = r#"
Add-Type -AssemblyName System.Windows.Forms
if ([System.Windows.Forms.Clipboard]::ContainsText()) {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  Write-Output ([System.Windows.Forms.Clipboard]::GetText())
}
"#;
            let output = no_window_command("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps_script])
                .output()
                .map_err(|e| format!("Không đọc được Clipboard Windows: {e}"))?;
            if !output.status.success() {
                return Ok(String::new());
            }
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Ok(String::new())
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn curl_fetch_bytes(
    target_url: &str,
    user_agent: Option<&str>,
    bearer_token: Option<&str>,
) -> Result<(u16, String, String, Vec<u8>), String> {
    let body_path = unique_temp_path("notesync_curl_body", "bin");
    let mut args: Vec<String> = vec![
        "-sSL".to_string(),
        "--max-time".to_string(),
        "20".to_string(),
        "-o".to_string(),
        body_path.to_string_lossy().to_string(),
        "-w".to_string(),
        "\n__STATUS__:%{http_code}\n__CTYPE__:%{content_type}\n__FINAL__:%{url_effective}".to_string(),
    ];
    if let Some(ua) = user_agent {
        args.push("-A".to_string());
        args.push(ua.to_string());
    }
    if let Some(token) = bearer_token.filter(|t| !t.trim().is_empty()) {
        args.push("-H".to_string());
        args.push(format!("Authorization: Bearer {}", token.trim()));
    }
    args.push(target_url.to_string());

    let output = no_window_command("curl")
        .args(&args)
        .output()
        .map_err(|e| format!("Không gọi được curl để tải ảnh: {e}"));

    let body_bytes = fs::read(&body_path).unwrap_or_default();
    let _ = fs::remove_file(&body_path);

    let output = output?;
    if !output.status.success() && body_bytes.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Tải ảnh thất bại: {}", stderr.trim()));
    }

    let meta_str = String::from_utf8_lossy(&output.stdout);
    let mut status_code: u16 = 0;
    let mut content_type = String::new();
    let mut final_url = target_url.to_string();

    for line in meta_str.lines() {
        if let Some(v) = line.strip_prefix("__STATUS__:") {
            status_code = v.trim().parse::<u16>().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("__CTYPE__:") {
            content_type = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__FINAL__:") {
            if !v.trim().is_empty() {
                final_url = v.trim().to_string();
            }
        }
    }

    Ok((status_code, content_type, final_url, body_bytes))
}

fn resolve_relative_url(base_url: &str, candidate: &str) -> String {
    let trimmed = candidate.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") || trimmed.starts_with("data:") {
        return trimmed.to_string();
    }
    if trimmed.starts_with("//") {
        let scheme = if base_url.starts_with("http://") { "http:" } else { "https:" };
        return format!("{scheme}{trimmed}");
    }
    if let Some(scheme_end) = base_url.find("://") {
        let rest = &base_url[scheme_end + 3..];
        let origin_end = rest.find('/').map(|i| scheme_end + 3 + i).unwrap_or(base_url.len());
        let origin = &base_url[..origin_end];
        if trimmed.starts_with('/') {
            return format!("{origin}{trimmed}");
        }
        let dir_end = base_url.rfind('/').filter(|&i| i >= scheme_end + 3).unwrap_or(origin_end);
        return format!("{}/{}", &base_url[..dir_end], trimmed);
    }
    trimmed.to_string()
}

#[tauri::command]
async fn fetch_remote_image(url: String, bearer_token: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = url.trim().to_string();
        if trimmed.starts_with("data:image/") {
            if let Some(comma_idx) = trimmed.find(";base64,") {
                let b64 = &trimmed[comma_idx + ";base64,".len()..];
                let decoded = STANDARD
                    .decode(b64.trim())
                    .map_err(|e| format!("Data URL ảnh không hợp lệ: {e}"))?;
                return normalize_image_bytes_to_data_url(decoded, None);
            }
            return Err("Chỉ hỗ trợ data URL ảnh dạng base64.".to_string());
        }

        if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
            return Err("Đường dẫn ảnh phải bắt đầu bằng https:// hoặc http://".to_string());
        }

        let lower = trimmed.to_ascii_lowercase();
        let chrome_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

        // 1. Google Drive file URL
        if lower.contains("drive.google.com") || lower.contains("docs.google.com") {
            if let Some(file_id) = extract_drive_file_id_rust(&trimmed) {
                if let Some(token) = bearer_token.as_deref().filter(|t| !t.trim().is_empty()) {
                    let api_url = format!(
                        "https://www.googleapis.com/drive/v3/files/{file_id}?alt=media&supportsAllDrives=true"
                    );
                    if let Ok((st, _, _, bytes)) = curl_fetch_bytes(&api_url, Some(chrome_ua), Some(token)) {
                        if (200..300).contains(&st) {
                            if let Ok(data_url) = normalize_image_bytes_to_data_url(bytes, None) {
                                return Ok(data_url);
                            }
                        }
                    }
                }
                for cand in [
                    format!("https://drive.google.com/uc?export=download&id={file_id}"),
                    format!("https://drive.google.com/thumbnail?id={file_id}&sz=w2048"),
                ] {
                    if let Ok((st, _, _, bytes)) = curl_fetch_bytes(&cand, Some(chrome_ua), None) {
                        if (200..300).contains(&st) {
                            if let Ok(data_url) = normalize_image_bytes_to_data_url(bytes, None) {
                                return Ok(data_url);
                            }
                        }
                    }
                }
                return Err("Không tải được ảnh từ link Google Drive này (hãy kiểm tra quyền chia sẻ hoặc kết nối Google Drive).".to_string());
            }
        }

        // 2. Direct lh3.googleusercontent.com URL
        if lower.starts_with("https://lh3.googleusercontent.com/")
            || lower.starts_with("http://lh3.googleusercontent.com/")
        {
            let base = strip_lh3_size_suffix(&trimmed);
            let mut candidates = vec![format!("{base}=w2048"), format!("{base}=s0")];
            if !candidates.contains(&trimmed) {
                candidates.push(trimmed.clone());
            }
            for cand in candidates {
                if let Ok((st, _, _, bytes)) = curl_fetch_bytes(&cand, Some(chrome_ua), None) {
                    if (200..300).contains(&st) {
                        if let Ok(data_url) = normalize_image_bytes_to_data_url(bytes, None) {
                            return Ok(data_url);
                        }
                    }
                }
            }
            return Err("Không tải được ảnh từ Google Photos CDN.".to_string());
        }

        // 3. Google Photos share / link URL
        if lower.contains("photos.app.goo.gl") || lower.contains("photos.google.com") {
            let crawler_ua = "Mozilla/5.0 (compatible; WhatsApp/2.0)";
            let is_valid_photo_url = |u: &str| {
                !u.contains("/ogw/") && !u.contains("/a/") && !u.contains("favicon")
            };

            let extract_photo_candidate = |html: &str| -> Option<String> {
                let og_image = extract_meta_content(html, "og:image")
                    .filter(|u| is_valid_photo_url(u));
                let lh3_pw: Vec<String> =
                    collect_matching_urls(html, "https://lh3.googleusercontent.com/")
                        .into_iter()
                        .filter(|u| u.contains("/pw/") && is_valid_photo_url(u))
                        .collect();
                og_image
                    .as_ref()
                    .filter(|u| u.contains("googleusercontent.com/"))
                    .cloned()
                    .or_else(|| lh3_pw.into_iter().next())
                    .or(og_image)
            };

            let mut best_url: Option<String> = None;
            if let Ok((_, _, _, html_bytes)) = curl_fetch_bytes(&trimmed, Some(crawler_ua), None) {
                let html = String::from_utf8_lossy(&html_bytes);
                best_url = extract_photo_candidate(&html);
            }
            if best_url.is_none() {
                if let Ok((_, _, _, html_bytes)) = curl_fetch_bytes(&trimmed, None, None) {
                    let html = String::from_utf8_lossy(&html_bytes);
                    best_url = extract_photo_candidate(&html);
                }
            }

            let Some(photo_url) = best_url else {
                return Err("Ảnh Google Photos này đang ở chế độ riêng tư hoặc không đọc được trực tiếp. Hãy bấm chuột phải vào ảnh trên Google Photos → 'Copy Image' rồi dán (⌘V), hoặc chọn Share → Create link.".to_string());
            };

            let base = strip_lh3_size_suffix(&photo_url);
            let mut candidates = vec![format!("{base}=w2048"), format!("{base}=s0")];
            if !candidates.contains(&photo_url) {
                candidates.push(photo_url);
            }
            for cand in candidates {
                if let Ok((st, _, _, bytes)) = curl_fetch_bytes(&cand, Some(chrome_ua), None) {
                    if (200..300).contains(&st) {
                        if let Ok(data_url) = normalize_image_bytes_to_data_url(bytes, None) {
                            return Ok(data_url);
                        }
                    }
                }
            }
            return Err("Không tải được ảnh độ phân giải cao từ link Google Photos này. Hãy thử Copy Image rồi dán (⌘V).".to_string());
        }

        // 4. Generic HTTP(S) image or webpage with og:image / twitter:image
        let (status_code, content_type, final_url, body_bytes) =
            curl_fetch_bytes(&trimmed, Some(chrome_ua), None)?;
        if (200..300).contains(&status_code) {
            if let Ok(data_url) = normalize_image_bytes_to_data_url(body_bytes.clone(), None) {
                return Ok(data_url);
            }
            let ctype_lower = content_type.to_ascii_lowercase();
            let looks_html = ctype_lower.contains("text/html")
                || body_bytes
                    .iter()
                    .find(|b| !b.is_ascii_whitespace())
                    .copied()
                    == Some(b'<');
            if looks_html {
                let html = String::from_utf8_lossy(&body_bytes);
                let meta_img = extract_meta_content(&html, "og:image")
                    .or_else(|| extract_meta_content(&html, "twitter:image"));
                if let Some(raw_img) = meta_img {
                    let resolved = resolve_relative_url(&final_url, &raw_img);
                    if let Ok((st2, _, _, img_bytes)) =
                        curl_fetch_bytes(&resolved, Some(chrome_ua), None)
                    {
                        if (200..300).contains(&st2) {
                            if let Ok(data_url) = normalize_image_bytes_to_data_url(img_bytes, None)
                            {
                                return Ok(data_url);
                            }
                        }
                    }
                }
            }
        }

        Err("Không tải được ảnh từ đường dẫn này. Hãy thử Copy Image rồi dán (⌘V).".to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn read_image_base64(image_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&image_path);
        let bytes = fs::read(path).map_err(|e| format!("Failed to read image {image_path}: {e}"))?;
        let mime = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            "image/jpeg"
        } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
            "image/png"
        } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            "image/webp"
        } else {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("png")
                .to_lowercase();
            match ext.as_str() {
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                _ => "image/png",
            }
        };
        let encoded = STANDARD.encode(bytes);
        Ok(format!("data:{mime};base64,{encoded}"))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn drive_resumable_upload_curl(
    token: String,
    init_url: String,
    method: String,
    metadata_json: String,
    content_type: String,
    file_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&file_path);
        let file_len = fs::metadata(path)
            .map_err(|e| format!("Failed to read file size for {file_path}: {e}"))?
            .len();

        let meta_path = unique_temp_path("notesync_drive_meta", "json");
        let hdr_path = unique_temp_path("notesync_drive_hdr", "txt");
        fs::write(&meta_path, metadata_json.as_bytes())
            .map_err(|e| format!("Failed to write temp Drive metadata: {e}"))?;

        let upper_method = if method.eq_ignore_ascii_case("PATCH") {
            "PATCH"
        } else {
            "POST"
        };

        let init_out = no_window_command("curl")
            .args([
                "-sS",
                "--max-time",
                "30",
                "-D",
                hdr_path.to_string_lossy().as_ref(),
                "-X",
                upper_method,
                "-H",
                &format!("Authorization: Bearer {}", token.trim()),
                "-H",
                "Content-Type: application/json; charset=UTF-8",
                "-H",
                &format!("X-Upload-Content-Type: {content_type}"),
                "-H",
                &format!("X-Upload-Content-Length: {file_len}"),
                "--data-binary",
                &format!("@{}", meta_path.to_string_lossy()),
                init_url.trim(),
            ])
            .output();

        let _ = fs::remove_file(&meta_path);
        let headers_text = fs::read_to_string(&hdr_path).unwrap_or_default();
        let _ = fs::remove_file(&hdr_path);

        let init_out = init_out.map_err(|e| format!("Drive resumable init curl failed: {e}"))?;
        if !init_out.status.success() {
            let stderr = String::from_utf8_lossy(&init_out.stderr);
            return Err(format!("Drive resumable init failed: {}", stderr.trim()));
        }

        let mut location: Option<String> = None;
        for line in headers_text.lines() {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("location") {
                    let val = v.trim().to_string();
                    if !val.is_empty() {
                        location = Some(val);
                    }
                }
            }
        }

        let Some(upload_location) = location else {
            let body = String::from_utf8_lossy(&init_out.stdout);
            return Err(format!(
                "Drive resumable upload did not return Location header ({}): {}",
                headers_text.lines().next().unwrap_or("unknown"),
                body.trim()
            ));
        };

        let put_out = no_window_command("curl")
            .args([
                "-sS",
                "--max-time",
                "120",
                "-X",
                "PUT",
                "-H",
                &format!("Content-Type: {content_type}"),
                "--data-binary",
                &format!("@{file_path}"),
                "-w",
                "\n__STATUS__:%{http_code}",
                &upload_location,
            ])
            .output()
            .map_err(|e| format!("Drive resumable PUT curl failed: {e}"))?;

        if !put_out.status.success() {
            let stderr = String::from_utf8_lossy(&put_out.stderr);
            return Err(format!("Drive resumable PUT failed: {}", stderr.trim()));
        }

        let raw_stdout = String::from_utf8_lossy(&put_out.stdout).to_string();
        let (body, status_code) = match raw_stdout.rfind("\n__STATUS__:") {
            Some(idx) => {
                let st = raw_stdout[idx + "\n__STATUS__:".len()..]
                    .trim()
                    .parse::<u16>()
                    .unwrap_or(0);
                (raw_stdout[..idx].trim().to_string(), st)
            }
            None => (raw_stdout.trim().to_string(), 200),
        };

        if !(200..300).contains(&status_code) {
            return Err(format!("Drive API {status_code}: {body}"));
        }

        Ok(body)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeHttpResponse {
    pub status: u16,
    pub content_type: Option<String>,
    pub body_base64: String,
}

#[tauri::command]
async fn native_http_request(
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body_base64: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<NativeHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed_url = url.trim();
        if !trimmed_url.starts_with("https://") {
            return Err("native_http_request only supports https:// URLs".to_string());
        }

        let http_method = method
            .unwrap_or_else(|| "GET".to_string())
            .trim()
            .to_ascii_uppercase();
        let max_secs = timeout_ms
            .map(|ms| ((ms + 999) / 1000).clamp(3, 180))
            .unwrap_or(30);

        let hdr_path = unique_temp_path("notesync_http_hdr", "txt");
        let out_path = unique_temp_path("notesync_http_out", "bin");
        let mut req_path: Option<PathBuf> = None;

        let mut cmd = no_window_command("curl");
        cmd.args([
            "-sS",
            "--location",
            "--max-time",
            &max_secs.to_string(),
            "-X",
            &http_method,
            "-D",
            hdr_path.to_string_lossy().as_ref(),
            "-o",
            out_path.to_string_lossy().as_ref(),
            "-w",
            "%{http_code}",
        ]);

        if let Some(hdrs) = headers {
            for (k, v) in hdrs {
                let key = k.trim();
                if key.is_empty() || key.contains('\r') || key.contains('\n') {
                    continue;
                }
                let val = v.replace(['\r', '\n'], "");
                cmd.arg("-H").arg(format!("{key}: {val}"));
            }
        }

        if let Some(b64) = body_base64 {
            if !b64.is_empty() {
                let bytes = STANDARD
                    .decode(b64.trim())
                    .map_err(|e| format!("Invalid request body base64: {e}"))?;
                let rp = unique_temp_path("notesync_http_req", "bin");
                fs::write(&rp, &bytes)
                    .map_err(|e| format!("Failed to write temp request body: {e}"))?;
                cmd.arg("--data-binary")
                    .arg(format!("@{}", rp.to_string_lossy()));
                req_path = Some(rp);
            }
        }

        cmd.arg(trimmed_url);

        let output_res = cmd.output();
        if let Some(rp) = req_path {
            let _ = fs::remove_file(&rp);
        }
        let hdr_text = fs::read_to_string(&hdr_path).unwrap_or_default();
        let _ = fs::remove_file(&hdr_path);
        let body_bytes = fs::read(&out_path).unwrap_or_default();
        let _ = fs::remove_file(&out_path);

        let output = output_res.map_err(|e| format!("Native HTTP request failed: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Native HTTP curl failed: {}", stderr.trim()));
        }

        let status_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let status = status_str.parse::<u16>().unwrap_or(0);
        if status == 0 {
            return Err("Native HTTP request returned status 0".to_string());
        }

        let mut content_type: Option<String> = None;
        for line in hdr_text.lines() {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("content-type") {
                    let val = v.trim();
                    if !val.is_empty() {
                        content_type = Some(val.to_string());
                    }
                }
            }
        }

        Ok(NativeHttpResponse {
            status,
            content_type,
            body_base64: STANDARD.encode(&body_bytes),
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(WatcherState {
            watcher: Arc::new(Mutex::new(None)),
        })
        .invoke_handler(tauri::generate_handler![
            get_watch_folder,
            select_watch_folder,
            list_sessions,
            load_session_detail,
            create_note_session,
            set_session_shared_team,
            update_note_meta,
            add_text_entry_desktop,
            update_entry_text_desktop,
            add_table_entry_desktop,
            update_table_entry_desktop,
            add_image_entry_desktop,
            overwrite_image_entry_desktop,
            add_video_entry_desktop,
            reorder_entries_desktop,
            delete_entry_desktop,
            delete_note_session,
            read_image_base64,
            read_file_bytes,
            read_text_file,
            list_folder_files,
            write_session_file_bytes,
            write_session_text_file,
            write_session_file_base64,
            start_google_oauth_desktop,
            start_google_oauth_code_desktop,
            load_desktop_google_auth_store,
            save_desktop_google_auth_store,
            clear_desktop_google_auth_store,
            start_google_gemini_oauth_desktop,
            open_external_url,
            shorten_url,
            translate_text,
            ollama_health_check,
            start_ollama_service,
            ollama_chat_proxy,
            resolve_video_link,
            read_local_image_data_url,
            normalize_image_bytes_base64,
            read_clipboard_image,
            read_clipboard_text,
            fetch_remote_image,
            drive_resumable_upload_curl,
            native_http_request,
            zalo_media::list_zalo_recent_media,
            zalo_media::read_zalo_media_image_data_url,
            zalo_media::read_zalo_media_video_base64,
            zalo_media::activate_zalo_app,
            mcp_server::get_claude_mcp_status,
            mcp_server::install_claude_desktop_mcp,
            mcp_server::export_ai_context_bundle
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("notesync_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn ensure_notesync_watch_root_keeps_existing_notesync_dir() {
        let root = make_temp_dir("keep_notesync");
        let notesync = root.join("NoteSync");
        fs::create_dir_all(&notesync).unwrap();

        let resolved = ensure_notesync_watch_root(&notesync).unwrap();
        assert_eq!(resolved, notesync);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ensure_notesync_watch_root_creates_subfolder_and_migrates_only_notesync_items() {
        let team_dir = make_temp_dir("candy_team");
        let working_plan = team_dir.join("1. Working Plan");
        let materials = team_dir.join("2. Materials");
        let session_dir = team_dir.join("2026-12-01_0846_note-6");
        let reports_dir = team_dir.join("_reports");
        let pptx_file = team_dir.join("Boom Jelly.pptx");

        fs::create_dir_all(&working_plan).unwrap();
        fs::create_dir_all(&materials).unwrap();
        fs::create_dir_all(&session_dir).unwrap();
        fs::create_dir_all(&reports_dir).unwrap();
        fs::write(session_dir.join("session.json"), "{}").unwrap();
        fs::write(reports_dir.join("templates.json"), "{}").unwrap();
        fs::write(&pptx_file, "pptx").unwrap();

        let resolved = ensure_notesync_watch_root(&team_dir).unwrap();
        let expected_root = team_dir.join("NoteSync");
        assert_eq!(resolved, expected_root);

        assert!(expected_root.join("2026-12-01_0846_note-6/session.json").is_file());
        assert!(expected_root.join("_reports/templates.json").is_file());
        assert!(!session_dir.exists());
        assert!(!reports_dir.exists());

        // Non-NoteSync folders and files remain untouched in the team root
        assert!(working_plan.is_dir());
        assert!(materials.is_dir());
        assert!(pptx_file.is_file());

        let _ = fs::remove_dir_all(&team_dir);
    }

    #[test]
    fn update_entry_text_in_session_dir_updates_text_and_image_entries() {
        let dir = make_temp_dir("update_entry_text");
        let session = SessionJson {
            session_id: "s1".to_string(),
            title: "Test Session".to_string(),
            created_at: "2026-12-18T10:00:00+07:00".to_string(),
            updated_at: "2026-12-18T10:00:00+07:00".to_string(),
            tags: vec![],
            pinned: false,
            topic: None,
            shared_team: None,
            deleted_ids: vec![],
            entries: vec![
                SessionEntry {
                    id: "e_text".to_string(),
                    timestamp: "10:00:00".to_string(),
                    entry_type: "text_note".to_string(),
                    image_file: None,
                    image_url: None,
                    video_file: None,
                    video_url: None,
                    mime_type: None,
                    caption: None,
                    content: Some("Old text".to_string()),
                    title: None,
                    rows: None,
                    formulas: None,
                    sync_status: Some("synced".to_string()),
                    author: None,
                    updated_at: None,
                },
                SessionEntry {
                    id: "e_img".to_string(),
                    timestamp: "10:05:00".to_string(),
                    entry_type: "image_note".to_string(),
                    image_file: Some("e_img.jpg".to_string()),
                    image_url: None,
                    video_file: None,
                    video_url: None,
                    mime_type: None,
                    caption: Some("Trần cân".to_string()),
                    content: None,
                    title: None,
                    rows: None,
                    formulas: None,
                    sync_status: Some("synced".to_string()),
                    author: None,
                    updated_at: None,
                },
            ],
        };
        write_session_file(&dir, &session).unwrap();

        // Reject empty text_note
        assert!(update_entry_text_in_session_dir(
            &dir,
            "e_text",
            "   ",
            None,
            "2026-12-18T10:10:00+07:00",
            Some("Phu"),
        )
        .is_err());

        // Update text_note content and timestamp
        update_entry_text_in_session_dir(
            &dir,
            "e_text",
            "  Updated text content  ",
            Some("10:01:30"),
            "2026-12-18T10:11:00+07:00",
            Some("Phu"),
        )
        .unwrap();

        // Update image_note caption and timestamp
        update_entry_text_in_session_dir(
            &dir,
            "e_img",
            "  Trần cân khu vực A  ",
            Some("16:35:00"),
            "2026-12-18T10:12:00+07:00",
            None,
        )
        .unwrap();

        let after_update = read_session_file(&dir).unwrap();
        assert_eq!(after_update.entries[0].content.as_deref(), Some("Updated text content"));
        assert_eq!(after_update.entries[0].timestamp, "10:01:30");
        assert_eq!(after_update.entries[0].author.as_deref(), Some("Phu"));
        assert_eq!(after_update.entries[1].caption.as_deref(), Some("Trần cân khu vực A"));
        assert_eq!(after_update.entries[1].timestamp, "16:35:00");
        assert_eq!(after_update.updated_at, "2026-12-18T10:12:00+07:00");

        // Clear image_note caption to None
        update_entry_text_in_session_dir(
            &dir,
            "e_img",
            "   ",
            None,
            "2026-12-18T10:13:00+07:00",
            None,
        )
        .unwrap();
        let after_clear = read_session_file(&dir).unwrap();
        assert_eq!(after_clear.entries[1].caption, None);
        assert_eq!(after_clear.entries[1].timestamp, "16:35:00");

        let _ = fs::remove_dir_all(&dir);
    }
}
