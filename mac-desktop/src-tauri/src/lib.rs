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
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionEntry {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    #[serde(default)]
    pub image_file: Option<String>,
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

fn read_session_file(session_dir: &Path) -> Result<SessionJson, String> {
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
    let selected_str = selected.to_string_lossy().to_string();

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

#[tauri::command]
async fn add_image_entry_desktop(
    session_path: String,
    image_base64: String,
    caption: String,
    timestamp_hms: String,
    iso_now: String,
    author: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let image_bytes = STANDARD
            .decode(&image_base64)
            .map_err(|e| format!("Failed to decode image base64: {e}"))?;
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;
        let next_id = generate_entry_id();
        let image_file = format!("{next_id}_annot.png");
        let dest_path = dir.join(&image_file);
        let clean_author = author.and_then(|a| {
            let t = a.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });

        fs::write(&dest_path, &image_bytes)
            .map_err(|e| format!("Failed to save image {image_file}: {e}"))?;

        parsed.entries.push(SessionEntry {
            id: next_id,
            timestamp: timestamp_hms,
            entry_type: "image_note".to_string(),
            image_file: Some(image_file),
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
        Ok(dest_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn overwrite_image_entry_desktop(
    session_path: String,
    entry_id: String,
    image_base64: String,
    caption: String,
    iso_now: String,
    author: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let image_bytes = STANDARD
            .decode(&image_base64)
            .map_err(|e| format!("Failed to decode image base64: {e}"))?;
        let dir = Path::new(&session_path);
        let mut parsed = read_session_file(dir)?;

        let target = parsed
            .entries
            .iter_mut()
            .find(|e| e.id == entry_id)
            .ok_or_else(|| format!("Entry not found: {entry_id}"))?;

        let image_file = target
            .image_file
            .clone()
            .unwrap_or_else(|| format!("{entry_id}_annot.png"));
        let dest_path = dir.join(&image_file);
        fs::write(&dest_path, &image_bytes)
            .map_err(|e| format!("Failed to overwrite image {image_file}: {e}"))?;

        target.image_file = Some(image_file);
        target.caption = Some(caption);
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

use std::sync::atomic::{AtomicU64, Ordering};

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

            let output = Command::new("curl")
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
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
            start_google_gemini_oauth_desktop,
            open_external_url,
            shorten_url,
            translate_text,
            ollama_health_check,
            start_ollama_service,
            ollama_chat_proxy,
            resolve_video_link
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
