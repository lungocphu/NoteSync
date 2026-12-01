use base64::{engine::general_purpose::STANDARD, Engine as _};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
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
    #[serde(default)]
    pub caption: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub rows: Option<Vec<Vec<String>>>,
    #[serde(default)]
    pub sync_status: Option<String>,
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
    pub caption: Option<String>,
    pub content: Option<String>,
    pub title: Option<String>,
    pub rows: Option<Vec<Vec<String>>>,
    pub sync_status: Option<String>,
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
    pub session_path: String,
    pub entries: Vec<ResolvedEntry>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct AppConfig {
    watch_folder: Option<String>,
}

struct WatcherState {
    watcher: Mutex<Option<RecommendedWatcher>>,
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

fn start_watching_internal(
    app: &AppHandle,
    watcher_state: &State<'_, WatcherState>,
    root_path: &str,
) -> Result<(), String> {
    let path = PathBuf::from(root_path);
    if !path.exists() {
        return Err(format!("Watch folder does not exist: {root_path}"));
    }

    let app_handle = app.clone();
    let mut watcher = RecommendedWatcher::new(
        move |res: Result<Event, notify::Error>| {
            if let Ok(event) = res {
                let is_relevant = event.paths.iter().any(|p| {
                    let name = p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or_default()
                        .to_lowercase();
                    name == "session.json"
                        || name.ends_with(".png")
                        || name.ends_with(".jpg")
                        || name.ends_with(".jpeg")
                        || event.kind.is_create()
                        || event.kind.is_modify()
                        || event.kind.is_remove()
                });
                if is_relevant {
                    let _ = app_handle.emit("sessions-updated", ());
                }
            }
        },
        Config::default(),
    )
    .map_err(|e| format!("Failed to create file watcher: {e}"))?;

    watcher
        .watch(&path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch directory: {e}"))?;

    let mut guard = watcher_state
        .watcher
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
    let json = serde_json::to_string_pretty(data)
        .map_err(|e| format!("Failed to serialize session.json: {e}"))?;
    fs::write(session_file, json).map_err(|e| format!("Failed to write session.json: {e}"))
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
fn get_watch_folder(
    app: AppHandle,
    watcher_state: State<'_, WatcherState>,
) -> Result<Option<String>, String> {
    let mut cfg = load_config(&app);
    if cfg.watch_folder.is_none() {
        if let Some(detected) = detect_default_linelogs_folder() {
            cfg.watch_folder = Some(detected);
            let _ = save_config(&app, &cfg);
        }
    }
    if let Some(ref folder) = cfg.watch_folder {
        if Path::new(folder).exists() {
            let _ = start_watching_internal(&app, &watcher_state, folder);
        }
    }
    Ok(cfg.watch_folder)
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

    let mut builder = app.dialog().file().set_title("Select Google Drive LineLogs Folder");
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

    let mut cfg = load_config(&app);
    cfg.watch_folder = Some(selected_str.clone());
    save_config(&app, &cfg)?;

    start_watching_internal(&app, &watcher_state, &selected_str)?;
    let _ = app.emit("sessions-updated", ());

    Ok(Some(selected_str))
}

#[tauri::command]
fn list_sessions(root_path: String) -> Result<Vec<SessionSummary>, String> {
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
        let Ok(parsed) = read_session_file(&path) else {
            continue;
        };

        let folder_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();

        summaries.push(SessionSummary {
            session_id: parsed.session_id,
            title: parsed.title,
            created_at: parsed.created_at,
            updated_at: parsed.updated_at,
            tags: parsed.tags,
            topic: parsed.topic,
            pinned: parsed.pinned,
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

    // Pinned notes first, then newest updated_at/created_at
    deduped.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    Ok(deduped)
}

#[tauri::command]
fn load_session_detail(session_path: String) -> Result<SessionDetail, String> {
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
            ResolvedEntry {
                id: entry.id,
                timestamp: entry.timestamp,
                entry_type: entry.entry_type,
                image_file: entry.image_file,
                image_path,
                caption: entry.caption,
                content: entry.content,
                title: entry.title,
                rows: entry.rows,
                sync_status: entry.sync_status,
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
        session_path,
        entries: resolved_entries,
    })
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
fn create_note_session(
    root_path: String,
    session_id: String,
    folder_name: String,
    title: String,
    iso_now: String,
    tags: Vec<String>,
    topic: Option<String>,
) -> Result<String, String> {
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
        entries: vec![],
    };
    write_session_file(&dir, &session)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn update_note_meta(
    session_path: String,
    title: String,
    tags: Vec<String>,
    pinned: bool,
    iso_now: String,
    topic: Option<String>,
) -> Result<(), String> {
    let dir = Path::new(&session_path);
    let mut parsed = read_session_file(dir)?;
    parsed.title = title;
    parsed.tags = tags;
    parsed.topic = normalize_topic(topic);
    parsed.pinned = pinned;
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn add_text_entry_desktop(
    session_path: String,
    content: String,
    timestamp_hms: String,
    iso_now: String,
) -> Result<(), String> {
    let dir = Path::new(&session_path);
    let mut parsed = read_session_file(dir)?;

    let max_idx = parsed
        .entries
        .iter()
        .filter_map(|e| e.id.strip_prefix("entry_")?.parse::<usize>().ok())
        .max()
        .unwrap_or(0);
    let next_id = format!("entry_{:02}", max_idx + 1);

    parsed.entries.push(SessionEntry {
        id: next_id,
        timestamp: timestamp_hms,
        entry_type: "text_note".to_string(),
        image_file: None,
        caption: None,
        content: Some(content),
        title: None,
        rows: None,
        sync_status: Some("synced".to_string()),
    });
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn add_table_entry_desktop(
    session_path: String,
    title: String,
    rows: Vec<Vec<String>>,
    timestamp_hms: String,
    iso_now: String,
) -> Result<(), String> {
    let dir = Path::new(&session_path);
    let mut parsed = read_session_file(dir)?;

    let max_idx = parsed
        .entries
        .iter()
        .filter_map(|e| e.id.strip_prefix("entry_")?.parse::<usize>().ok())
        .max()
        .unwrap_or(0);
    let next_id = format!("entry_{:02}", max_idx + 1);

    parsed.entries.push(SessionEntry {
        id: next_id,
        timestamp: timestamp_hms,
        entry_type: "table_note".to_string(),
        image_file: None,
        caption: None,
        content: None,
        title: Some(title),
        rows: Some(rows),
        sync_status: Some("synced".to_string()),
    });
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn update_table_entry_desktop(
    session_path: String,
    entry_id: String,
    title: String,
    rows: Vec<Vec<String>>,
    iso_now: String,
) -> Result<(), String> {
    let dir = Path::new(&session_path);
    let mut parsed = read_session_file(dir)?;

    let target = parsed
        .entries
        .iter_mut()
        .find(|e| e.id == entry_id)
        .ok_or_else(|| format!("Entry not found: {entry_id}"))?;

    target.title = Some(title);
    target.rows = Some(rows);
    target.sync_status = Some("synced".to_string());
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn add_image_entry_desktop(
    session_path: String,
    image_bytes: Vec<u8>,
    caption: String,
    timestamp_hms: String,
    iso_now: String,
) -> Result<(), String> {
    let dir = Path::new(&session_path);
    let mut parsed = read_session_file(dir)?;

    let max_idx = parsed
        .entries
        .iter()
        .filter_map(|e| e.id.strip_prefix("entry_")?.parse::<usize>().ok())
        .max()
        .unwrap_or(0);
    let next_id = format!("entry_{:02}", max_idx + 1);
    let image_file = format!("{next_id}_annot.png");
    let dest_path = dir.join(&image_file);

    fs::write(&dest_path, &image_bytes)
        .map_err(|e| format!("Failed to save image {image_file}: {e}"))?;

    parsed.entries.push(SessionEntry {
        id: next_id,
        timestamp: timestamp_hms,
        entry_type: "image_note".to_string(),
        image_file: Some(image_file),
        caption: Some(caption),
        content: None,
        title: None,
        rows: None,
        sync_status: Some("synced".to_string()),
    });
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn overwrite_image_entry_desktop(
    session_path: String,
    entry_id: String,
    image_bytes: Vec<u8>,
    caption: String,
    iso_now: String,
) -> Result<(), String> {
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
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn delete_entry_desktop(
    session_path: String,
    entry_id: String,
    iso_now: String,
) -> Result<(), String> {
    let dir = Path::new(&session_path);
    let mut parsed = read_session_file(dir)?;
    parsed.entries.retain(|e| e.id != entry_id);
    parsed.updated_at = iso_now;
    write_session_file(dir, &parsed)
}

#[tauri::command]
fn delete_note_session(session_path: String) -> Result<(), String> {
    let dir = Path::new(&session_path);
    if dir.exists() && dir.is_dir() {
        fs::remove_dir_all(dir).map_err(|e| format!("Failed to delete note folder: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn read_file_bytes(file_path: String) -> Result<Vec<u8>, String> {
    fs::read(&file_path).map_err(|e| format!("Failed to read file {file_path}: {e}"))
}

#[tauri::command]
fn write_session_file_bytes(
    root_path: String,
    folder_name: String,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let dir = Path::new(&root_path).join(&folder_name);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder {folder_name}: {e}"))?;
    let dest = dir.join(&file_name);
    fs::write(&dest, &bytes).map_err(|e| format!("Failed to write {file_name}: {e}"))
}

#[tauri::command]
async fn start_google_oauth_desktop(app: AppHandle, client_id: String) -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:42813")
        .map_err(|e| format!("Could not bind local OAuth callback port 42813: {e}"))?;

    let html_page = format!(
        r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>NoteSync — Google Drive Sign-In</title>
  <script src="https://accounts.google.com/gsi/client" async defer></script>
  <style>
    body {{ font-family: -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }}
    .card {{ background:#1e293b; padding:32px; border-radius:16px; text-align:center; max-width:420px; border:1px solid #334155; }}
    button {{ background:#f59e0b; color:#0f172a; border:none; padding:12px 24px; border-radius:10px; font-weight:700; cursor:pointer; font-size:15px; margin-top:16px; }}
  </style>
</head>
<body>
  <div class="card">
    <h2>NoteSync Desktop</h2>
    <p id="status">Click below to connect your Google Drive account.</p>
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
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: async (resp) => {{
          if (resp.access_token) {{
            await fetch('/token?access_token=' + encodeURIComponent(resp.access_token) + '&expires_in=' + (resp.expires_in || 3600));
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
        // Serve the login page and wait for /token callback (max 10 requests)
        for _ in 0..10 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");

            if first_line.starts_with("GET /token?") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let query = path.split('?').nth(1).unwrap_or("");
                let mut token = String::new();
                for pair in query.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        if k == "access_token" {
                            token = v.replace("%2F", "/").replace("%2B", "+").replace("%3D", "=");
                        }
                    }
                }
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nOK";
                let _ = stream.write_all(resp.as_bytes());
                if !token.is_empty() {
                    let _ = app.emit("google-auth-token", token);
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
fn open_external_url(url: String) -> Result<String, String> {
    spawn_open_url(&url)?;
    Ok(url)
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
fn shorten_url(url: String) -> Result<String, String> {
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
}

#[tauri::command]
fn translate_text(text: String, source_lang: String, target_lang: String) -> Result<String, String> {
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
}

#[tauri::command]
fn open_google_editor_window(
    app: AppHandle,
    url: String,
    title: String,
) -> Result<(), String> {
    let parsed: tauri::Url = url.parse().map_err(|e| format!("Invalid URL: {e}"))?;
    if let Some(existing) = app.get_webview_window("google-editor") {
        let _ = existing.set_focus();
        let _ = existing.navigate(parsed);
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(
        &app,
        "google-editor",
        tauri::WebviewUrl::External(parsed),
    )
    .title(if title.trim().is_empty() {
        "NoteSync — Google Docs / Slides".to_string()
    } else {
        title
    })
    .inner_size(1180.0, 820.0)
    .build()
    .map_err(|e| format!("Failed to open Google Editor window: {e}"))?;
    Ok(())
}

#[tauri::command]
fn open_embedded_google_editor(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let parsed: tauri::Url = url.parse().map_err(|e| format!("Invalid URL: {e}"))?;
    let w = width.max(100.0);
    let h = height.max(100.0);
    let bounds = tauri::Rect {
        position: tauri::LogicalPosition::new(x, y).into(),
        size: tauri::LogicalSize::new(w, h).into(),
    };

    if let Some(existing) = app.get_webview("google-editor-pane") {
        let _ = existing.navigate(parsed);
        let _ = existing.set_bounds(bounds);
        let _ = existing.show();
        return Ok(());
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let builder = tauri::WebviewBuilder::new(
        "google-editor-pane",
        tauri::WebviewUrl::External(parsed),
    )
    .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15");

    window
        .add_child(
            builder,
            tauri::LogicalPosition::new(x, y),
            tauri::LogicalSize::new(w, h),
        )
        .map_err(|e| format!("Failed to embed Google Editor: {e}"))?;
    Ok(())
}

#[tauri::command]
fn sync_embedded_google_editor(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview("google-editor-pane") {
        if visible && width > 50.0 && height > 50.0 {
            let bounds = tauri::Rect {
                position: tauri::LogicalPosition::new(x, y).into(),
                size: tauri::LogicalSize::new(width, height).into(),
            };
            let _ = webview.set_bounds(bounds);
            let _ = webview.show();
        } else {
            let _ = webview.hide();
        }
    }
    Ok(())
}

#[tauri::command]
fn close_embedded_google_editor(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("google-editor-pane") {
        let _ = webview.hide();
    }
    Ok(())
}

#[tauri::command]
fn read_image_base64(image_path: String) -> Result<String, String> {
    let path = Path::new(&image_path);
    let bytes = fs::read(path).map_err(|e| format!("Failed to read image {image_path}: {e}"))?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "image/png",
    };
    let encoded = STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(WatcherState {
            watcher: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_watch_folder,
            select_watch_folder,
            list_sessions,
            load_session_detail,
            create_note_session,
            update_note_meta,
            add_text_entry_desktop,
            add_table_entry_desktop,
            update_table_entry_desktop,
            add_image_entry_desktop,
            overwrite_image_entry_desktop,
            delete_entry_desktop,
            delete_note_session,
            read_image_base64,
            read_file_bytes,
            write_session_file_bytes,
            start_google_oauth_desktop,
            open_external_url,
            shorten_url,
            translate_text,
            open_google_editor_window,
            open_embedded_google_editor,
            sync_embedded_google_editor,
            close_embedded_google_editor
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
