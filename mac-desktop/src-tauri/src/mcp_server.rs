use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct ClaudeMcpStatus {
    pub installed: bool,
    pub config_path: String,
    pub binary_path: String,
    pub watch_folder: Option<String>,
    pub claude_dir_exists: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportedAiBundle {
    pub md_path: String,
    pub csv_path: Option<String>,
    pub folder_path: String,
}

#[derive(Debug, Clone, Deserialize)]
struct StoredLocalSop {
    #[serde(rename = "topicKey", default)]
    topic_key: String,
    #[serde(rename = "fileName", default)]
    file_name: String,
    #[serde(rename = "textContent", default)]
    text_content: String,
}

#[derive(Debug, Clone, Deserialize)]
struct StoredAppConfig {
    watch_folder: Option<String>,
}

fn default_app_config_path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")?;
        Some(
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("com.linelog.desktop")
                .join("linelog_config.json"),
        )
    }
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var_os("APPDATA")?;
        Some(
            PathBuf::from(appdata)
                .join("com.linelog.desktop")
                .join("linelog_config.json"),
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let home = std::env::var_os("HOME")?;
        Some(
            PathBuf::from(home)
                .join(".config")
                .join("com.linelog.desktop")
                .join("linelog_config.json"),
        )
    }
}

fn claude_config_path() -> Result<(PathBuf, bool), String> {
    #[cfg(target_os = "macos")]
    let base = {
        let home = std::env::var_os("HOME").ok_or("Không xác định được thư mục HOME.")?;
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("Claude")
    };
    #[cfg(target_os = "windows")]
    let base = {
        let appdata = std::env::var_os("APPDATA").ok_or("Không xác định được APPDATA.")?;
        PathBuf::from(appdata).join("Claude")
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let base = {
        let home = std::env::var_os("HOME").ok_or("Không xác định được thư mục HOME.")?;
        PathBuf::from(home).join(".config").join("Claude")
    };
    let exists = base.is_dir();
    Ok((base.join("claude_desktop_config.json"), exists))
}

fn resolve_watch_folder(explicit: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = explicit {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                return Some(p);
            }
        }
    }

    if let Some(cfg_path) = default_app_config_path() {
        if let Ok(raw) = fs::read_to_string(&cfg_path) {
            if let Ok(cfg) = serde_json::from_str::<StoredAppConfig>(&raw) {
                if let Some(folder) = cfg.watch_folder {
                    let p = PathBuf::from(folder.trim());
                    if p.is_dir() {
                        return Some(p);
                    }
                }
            }
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if let Some(home) = std::env::var_os("HOME") {
        let fallback = PathBuf::from(home).join("Documents").join("NoteSync");
        if fallback.is_dir() {
            return Some(fallback);
        }
    }
    #[cfg(target_os = "windows")]
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let fallback = PathBuf::from(profile).join("Documents").join("NoteSync");
        if fallback.is_dir() {
            return Some(fallback);
        }
    }

    None
}

fn load_all_sessions(watch_folder: &Path) -> Vec<(String, PathBuf, crate::SessionJson)> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(watch_folder) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let folder_name = entry.file_name().to_string_lossy().to_string();
        if folder_name.starts_with('.') || folder_name.starts_with('_') {
            continue;
        }
        if !path.join("session.json").is_file() {
            continue;
        }
        if let Ok(session) = crate::read_session_file(&path) {
            out.push((folder_name, path, session));
        }
    }
    out.sort_by(|a, b| b.2.updated_at.cmp(&a.2.updated_at));
    out
}

fn format_session_markdown(folder_name: &str, session: &crate::SessionJson) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("# {}", if session.title.trim().is_empty() { &session.session_id } else { &session.title }));
    lines.push(format!("- Session ID: {}", session.session_id));
    lines.push(format!("- Folder: {folder_name}"));
    lines.push(format!("- Created: {}", session.created_at));
    lines.push(format!("- Updated: {}", session.updated_at));
    if let Some(ref topic) = session.topic {
        if !topic.trim().is_empty() {
            lines.push(format!("- Topic: {}", topic.trim()));
        }
    }
    if !session.tags.is_empty() {
        let tags = session
            .tags
            .iter()
            .map(|t| format!("#{t}"))
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!("- Tags: {tags}"));
    }
    lines.push(String::new());

    let mut sorted_entries = session.entries.clone();
    sorted_entries.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));

    for e in sorted_entries {
        let author = e
            .author
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| format!(" · {s}"))
            .unwrap_or_default();
        match e.entry_type.as_str() {
            "text_note" => {
                lines.push(format!("## [{}{}] Ghi chú", e.timestamp, author));
                lines.push(e.content.unwrap_or_default().trim().to_string());
                lines.push(String::new());
            }
            "table_note" => {
                let title = e.title.unwrap_or_else(|| "Bảng thông số".to_string());
                lines.push(format!("## [{}{}] Bảng dữ liệu: {}", e.timestamp, author, title));
                if let Some(rows) = e.rows {
                    if !rows.is_empty() {
                        let cols = rows.iter().map(|r| r.len()).max().unwrap_or(1).max(1);
                        let fmt_row = |r: &[String]| -> String {
                            let cells: Vec<String> = (0..cols)
                                .map(|i| {
                                    r.get(i)
                                        .map(|s| s.replace('|', "\\|").replace('\n', " "))
                                        .unwrap_or_default()
                                })
                                .collect();
                            format!("| {} |", cells.join(" | "))
                        };
                        lines.push(fmt_row(&rows[0]));
                        let sep = (0..cols).map(|_| "---").collect::<Vec<_>>().join(" | ");
                        lines.push(format!("| {sep} |"));
                        for r in &rows[1..] {
                            lines.push(fmt_row(r));
                        }
                    }
                }
                lines.push(String::new());
            }
            "image_note" => {
                let name = e.image_file.unwrap_or_else(|| "image".to_string());
                lines.push(format!("## [{}{}] Hình ảnh: {}", e.timestamp, author, name));
                if let Some(cap) = e.caption {
                    if !cap.trim().is_empty() {
                        lines.push(format!("Chú thích: {}", cap.trim()));
                    }
                }
                lines.push(String::new());
            }
            "video_note" => {
                let name = e
                    .video_file
                    .or(e.video_url)
                    .unwrap_or_else(|| "video".to_string());
                lines.push(format!("## [{}{}] Video: {}", e.timestamp, author, name));
                if let Some(cap) = e.caption {
                    if !cap.trim().is_empty() {
                        lines.push(format!("Mô tả: {}", cap.trim()));
                    }
                }
                lines.push(String::new());
            }
            _ => {}
        }
    }

    lines.join("\n")
}

fn load_local_sops(watch_folder: &Path, topic_filter: Option<&str>) -> Vec<StoredLocalSop> {
    let sop_path = watch_folder.join("_reports").join("local-sops.json");
    let Ok(raw) = fs::read_to_string(&sop_path) else {
        return Vec::new();
    };
    let parsed: Vec<StoredLocalSop> = if let Ok(list) = serde_json::from_str::<Vec<StoredLocalSop>>(&raw) {
        list
    } else if let Ok(val) = serde_json::from_str::<Value>(&raw) {
        val.get("items")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    match topic_filter {
        Some(t) if !t.trim().is_empty() && t.trim() != "__all__" => {
            let needle = t.trim().to_lowercase();
            parsed
                .into_iter()
                .filter(|s| {
                    let k = s.topic_key.trim().to_lowercase();
                    k == needle || k == "__all__"
                })
                .collect()
        }
        _ => parsed,
    }
}

fn matches_topic(session: &crate::SessionJson, topic_filter: Option<&str>) -> bool {
    let Some(t) = topic_filter else {
        return true;
    };
    let trimmed = t.trim();
    if trimmed.is_empty() || trimmed == "__all__" {
        return true;
    }
    session
        .topic
        .as_deref()
        .is_some_and(|st| st.trim().eq_ignore_ascii_case(trimmed))
}

fn truncate_utf8_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    let mut out: String = input.chars().take(max_chars).collect();
    out.push_str("\n\n...(cắt bớt do đạt giới hạn max_chars)...");
    out
}

fn call_tool(watch_folder: &Path, name: &str, args: &Value) -> Result<String, String> {
    let sessions = load_all_sessions(watch_folder);

    match name {
        "list_topics" => {
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            for (_, _, s) in &sessions {
                let topic = s
                    .topic
                    .as_deref()
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .unwrap_or("(Chưa phân chủ đề)")
                    .to_string();
                *counts.entry(topic).or_insert(0) += 1;
            }
            let payload = json!({
                "watch_folder": watch_folder.to_string_lossy(),
                "total_sessions": sessions.len(),
                "topics": counts.into_iter().map(|(topic, count)| json!({ "topic": topic, "session_count": count })).collect::<Vec<_>>()
            });
            serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())
        }
        "list_sessions" => {
            let topic = args.get("topic").and_then(Value::as_str);
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(|q| q.trim().to_lowercase())
                .filter(|q| !q.is_empty());
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(30)
                .clamp(1, 200) as usize;

            let mut list = Vec::new();
            for (folder_name, _, s) in &sessions {
                if !matches_topic(s, topic) {
                    continue;
                }
                if let Some(ref q) = query {
                    let title_hit = s.title.to_lowercase().contains(q);
                    let topic_hit = s
                        .topic
                        .as_deref()
                        .is_some_and(|t| t.to_lowercase().contains(q));
                    let tag_hit = s.tags.iter().any(|t| t.to_lowercase().contains(q));
                    if !title_hit && !topic_hit && !tag_hit {
                        continue;
                    }
                }
                list.push(json!({
                    "session_id": s.session_id,
                    "folder_name": folder_name,
                    "title": s.title,
                    "topic": s.topic,
                    "tags": s.tags,
                    "created_at": s.created_at,
                    "updated_at": s.updated_at,
                    "entry_count": s.entries.len(),
                }));
                if list.len() >= limit {
                    break;
                }
            }
            serde_json::to_string_pretty(&list).map_err(|e| e.to_string())
        }
        "get_session_detail" => {
            let target = args
                .get("session_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Thiếu tham số bắt buộc 'session_id'.")?;
            let found = sessions
                .iter()
                .find(|(folder, _, s)| s.session_id == target || folder == target)
                .ok_or_else(|| format!("Không tìm thấy phiên ghi chú '{target}'."))?;
            Ok(format_session_markdown(&found.0, &found.2))
        }
        "search_notes" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(|q| q.trim().to_lowercase())
                .filter(|q| !q.is_empty())
                .ok_or("Thiếu tham số bắt buộc 'query'.")?;
            let topic = args.get("topic").and_then(Value::as_str);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(15)
                .clamp(1, 50) as usize;

            let mut hits = Vec::new();
            for (folder_name, _, s) in &sessions {
                if !matches_topic(s, topic) {
                    continue;
                }
                let mut snippets = Vec::new();
                if s.title.to_lowercase().contains(&query) {
                    snippets.push(format!("Title: {}", s.title));
                }
                for e in &s.entries {
                    if snippets.len() >= 5 {
                        break;
                    }
                    if let Some(ref content) = e.content {
                        if content.to_lowercase().contains(&query) {
                            snippets.push(format!("[{}] {}", e.timestamp, truncate_utf8_chars(content, 240)));
                        }
                    }
                    if let Some(ref cap) = e.caption {
                        if cap.to_lowercase().contains(&query) {
                            snippets.push(format!("[{} · Caption] {}", e.timestamp, truncate_utf8_chars(cap, 200)));
                        }
                    }
                    if let Some(ref rows) = e.rows {
                        let matched_row = rows.iter().find(|r| {
                            r.iter().any(|c| c.to_lowercase().contains(&query))
                        });
                        if let Some(r) = matched_row {
                            snippets.push(format!(
                                "[{} · Table {}] {}",
                                e.timestamp,
                                e.title.as_deref().unwrap_or(""),
                                r.join(" | ")
                            ));
                        }
                    }
                }
                if !snippets.is_empty() {
                    hits.push(json!({
                        "session_id": s.session_id,
                        "folder_name": folder_name,
                        "title": s.title,
                        "topic": s.topic,
                        "updated_at": s.updated_at,
                        "matches": snippets,
                    }));
                    if hits.len() >= limit {
                        break;
                    }
                }
            }
            serde_json::to_string_pretty(&hits).map_err(|e| e.to_string())
        }
        "get_topic_bundle" => {
            let topic = args.get("topic").and_then(Value::as_str);
            let max_chars = args
                .get("max_chars")
                .and_then(Value::as_u64)
                .unwrap_or(60_000)
                .clamp(2_000, 200_000) as usize;
            let topic_label = topic
                .map(str::trim)
                .filter(|t| !t.is_empty() && *t != "__all__")
                .unwrap_or("Tất cả ghi chú (All Topics)");

            let mut sections: Vec<String> = Vec::new();
            sections.push(format!("# NoteSync Topic Bundle: {topic_label}\n"));

            let sops = load_local_sops(watch_folder, topic);
            if !sops.is_empty() {
                sections.push("## Tài liệu SOP nội bộ".to_string());
                for sop in &sops {
                    if !sop.text_content.trim().is_empty() {
                        sections.push(format!(
                            "### SOP: {}\n{}\n",
                            sop.file_name,
                            truncate_utf8_chars(&sop.text_content, 4000)
                        ));
                    }
                }
            }

            let mut count = 0usize;
            for (folder_name, _, s) in &sessions {
                if !matches_topic(s, topic) {
                    continue;
                }
                sections.push("---".to_string());
                sections.push(format_session_markdown(folder_name, s));
                count += 1;
            }
            if count == 0 && sops.is_empty() {
                return Err(format!("Không có ghi chú nào trong chủ đề '{topic_label}'."));
            }
            Ok(truncate_utf8_chars(&sections.join("\n\n"), max_chars))
        }
        _ => Err(format!("Tool không tồn tại: {name}")),
    }
}

pub(crate) fn handle_mcp_request(watch_folder: &Path, req: &Value) -> Option<Value> {
    let id = req.get("id")?;
    if id.is_null() {
        return None;
    }
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").unwrap_or(&Value::Null);

    match method {
        "initialize" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "notesync-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        })),
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": [
                    {
                        "name": "list_topics",
                        "description": "Liệt kê tất cả chủ đề (topics) và số lượng ghi chú trong NoteSync.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {},
                            "additionalProperties": false
                        }
                    },
                    {
                        "name": "list_sessions",
                        "description": "Liệt kê danh sách các phiên ghi chú NoteSync mới nhất, có thể lọc theo chủ đề hoặc từ khóa tiêu đề.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "topic": { "type": "string", "description": "Tên chủ đề cần lọc (tùy chọn)" },
                                "query": { "type": "string", "description": "Từ khóa lọc tiêu đề/tag (tùy chọn)" },
                                "limit": { "type": "integer", "description": "Số lượng tối đa (mặc định 30)" }
                            }
                        }
                    },
                    {
                        "name": "get_session_detail",
                        "description": "Đọc toàn bộ nội dung chi tiết (văn bản, bảng thông số Markdown, chú thích ảnh, video) của một phiên ghi chú NoteSync.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "session_id": { "type": "string", "description": "session_id hoặc folder_name" }
                            },
                            "required": ["session_id"]
                        }
                    },
                    {
                        "name": "search_notes",
                        "description": "Tìm kiếm toàn văn trong tiêu đề, ghi chú văn bản, bảng dữ liệu và chú thích ảnh của NoteSync.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "query": { "type": "string", "description": "Từ khóa cần tìm" },
                                "topic": { "type": "string", "description": "Giới hạn trong 1 chủ đề (tùy chọn)" },
                                "limit": { "type": "integer", "description": "Số phiên tối đa trả về (mặc định 15)" }
                            },
                            "required": ["query"]
                        }
                    },
                    {
                        "name": "get_topic_bundle",
                        "description": "Gom toàn bộ ghi chú, bảng thông số và tài liệu SOP nội bộ của một chủ đề thành 1 văn bản Markdown để phân tích chuyên sâu.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "topic": { "type": "string", "description": "Tên chủ đề (bỏ trống hoặc __all__ để lấy tất cả)" },
                                "max_chars": { "type": "integer", "description": "Giới hạn ký tự tối đa (mặc định 60000)" }
                            }
                        }
                    }
                ]
            }
        })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").unwrap_or(&Value::Null);
            let res = match call_tool(watch_folder, tool_name, args) {
                Ok(text) => json!({
                    "content": [{ "type": "text", "text": text }]
                }),
                Err(err) => json!({
                    "isError": true,
                    "content": [{ "type": "text", "text": err }]
                }),
            };
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": res
            }))
        }
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        })),
    }
}

pub fn run_mcp_server(args: &[String]) {
    let mut explicit_folder: Option<String> = None;
    for i in 0..args.len() {
        if args[i] == "--watch-folder" {
            if let Some(val) = args.get(i + 1) {
                explicit_folder = Some(val.clone());
            }
        }
    }
    let watch_folder = resolve_watch_folder(explicit_folder.as_deref())
        .unwrap_or_else(|| PathBuf::from("."));

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out_lock = stdout.lock();

    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(trimmed) else {
            let err = json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": "Parse error" }
            });
            let _ = writeln!(out_lock, "{err}");
            let _ = out_lock.flush();
            continue;
        };
        if let Some(resp) = handle_mcp_request(&watch_folder, &req) {
            let _ = writeln!(out_lock, "{resp}");
            let _ = out_lock.flush();
        }
    }
}

fn sanitize_slug(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join("_");
    if collapsed.is_empty() {
        "All_Topics".to_string()
    } else {
        collapsed.chars().take(64).collect()
    }
}

#[tauri::command]
pub async fn get_claude_mcp_status(
    watch_folder: Option<String>,
) -> Result<ClaudeMcpStatus, String> {
    let (cfg_path, claude_dir_exists) = claude_config_path()?;
    let binary_path = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let resolved_folder = resolve_watch_folder(watch_folder.as_deref())
        .map(|p| p.to_string_lossy().to_string());

    let installed = fs::read_to_string(&cfg_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|val| val.get("mcpServers")?.get("notesync").cloned())
        .is_some();

    Ok(ClaudeMcpStatus {
        installed,
        config_path: cfg_path.to_string_lossy().to_string(),
        binary_path,
        watch_folder: resolved_folder,
        claude_dir_exists,
    })
}

#[tauri::command]
pub async fn install_claude_desktop_mcp(
    watch_folder: Option<String>,
) -> Result<ClaudeMcpStatus, String> {
    let (cfg_path, claude_dir_exists) = claude_config_path()?;
    if let Some(parent) = cfg_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Không tạo được thư mục cấu hình Claude Desktop: {e}"))?;
    }

    let binary_path = std::env::current_exe()
        .map_err(|e| format!("Không lấy được đường dẫn thực thi NoteSync: {e}"))?
        .to_string_lossy()
        .to_string();

    let resolved_folder = resolve_watch_folder(watch_folder.as_deref())
        .map(|p| p.to_string_lossy().to_string())
        .ok_or("Chưa xác định được thư mục ghi chú NoteSync (Watch Folder).")?;

    let mut root: Value = if cfg_path.is_file() {
        let raw = fs::read_to_string(&cfg_path)
            .map_err(|e| format!("Không đọc được file cấu hình Claude Desktop: {e}"))?;
        if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&raw)
                .map_err(|e| format!("File claude_desktop_config.json bị lỗi định dạng: {e}"))?
        }
    } else {
        json!({})
    };

    if !root.is_object() {
        root = json!({});
    }
    let root_obj = root.as_object_mut().unwrap();
    let servers_val = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| json!({}));
    if !servers_val.is_object() {
        *servers_val = json!({});
    }
    servers_val.as_object_mut().unwrap().insert(
        "notesync".to_string(),
        json!({
            "command": binary_path,
            "args": ["--mcp-server", "--watch-folder", resolved_folder]
        }),
    );

    let tmp_path = cfg_path.with_extension("json.tmp");
    let pretty = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("Lỗi đóng gói cấu hình MCP: {e}"))?;
    fs::write(&tmp_path, pretty)
        .map_err(|e| format!("Không ghi được file cấu hình MCP tạm: {e}"))?;
    fs::rename(&tmp_path, &cfg_path)
        .map_err(|e| format!("Không cập nhật được claude_desktop_config.json: {e}"))?;

    Ok(ClaudeMcpStatus {
        installed: true,
        config_path: cfg_path.to_string_lossy().to_string(),
        binary_path,
        watch_folder: Some(resolved_folder),
        claude_dir_exists,
    })
}

#[tauri::command]
pub async fn export_ai_context_bundle(
    watch_folder: Option<String>,
    topic_label: String,
    markdown_content: String,
    csv_content: Option<String>,
    reveal_in_finder: bool,
) -> Result<ExportedAiBundle, String> {
    let base_dir = if let Some(folder) = resolve_watch_folder(watch_folder.as_deref()) {
        folder.join("_AI_Exports")
    } else {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let home = std::env::var_os("HOME").ok_or("Không tìm thấy thư mục HOME.")?;
        #[cfg(target_os = "windows")]
        let home = std::env::var_os("USERPROFILE").ok_or("Không tìm thấy thư mục USERPROFILE.")?;
        PathBuf::from(home).join("Downloads").join("NoteSync_AI_Exports")
    };

    fs::create_dir_all(&base_dir)
        .map_err(|e| format!("Không tạo được thư mục xuất AI Context: {e}"))?;

    let slug = sanitize_slug(&topic_label);
    let md_path = base_dir.join(format!("NoteSync_{slug}.md"));
    fs::write(&md_path, markdown_content.as_bytes())
        .map_err(|e| format!("Không ghi được file Markdown: {e}"))?;

    let csv_path = if let Some(csv) = csv_content.filter(|c| !c.trim().is_empty()) {
        let cp = base_dir.join(format!("NoteSync_{slug}_Tables.csv"));
        fs::write(&cp, csv.as_bytes())
            .map_err(|e| format!("Không ghi được file CSV: {e}"))?;
        Some(cp.to_string_lossy().to_string())
    } else {
        None
    };

    if reveal_in_finder {
        #[cfg(target_os = "macos")]
        {
            let _ = Command::new("/usr/bin/open")
                .arg("-R")
                .arg(&md_path)
                .spawn();
        }
        #[cfg(target_os = "windows")]
        {
            let _ = Command::new("explorer")
                .arg(format!("/select,{}", md_path.to_string_lossy()))
                .spawn();
        }
    }

    Ok(ExportedAiBundle {
        md_path: md_path.to_string_lossy().to_string(),
        csv_path,
        folder_path: base_dir.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn mcp_server_handles_initialize_list_search_and_bundle() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("notesync_mcp_test_{nanos}"));
        let s1 = root.join("2026-12-25_depositor");
        let s2 = root.join("2026-12-26_jelly");
        fs::create_dir_all(&s1).unwrap();
        fs::create_dir_all(&s2).unwrap();

        let session1 = json!({
            "session_id": "sess_1",
            "title": "Test Depositor 2",
            "created_at": "2026-12-25T10:00:00+07:00",
            "updated_at": "2026-12-25T11:00:00+07:00",
            "tags": ["QA"],
            "topic": "Line A",
            "pinned": false,
            "entries": [
                {
                    "id": "e1",
                    "timestamp": "10:05:00",
                    "type": "text_note",
                    "content": "Nhiệt độ nozzle tăng nhẹ lên 82C"
                },
                {
                    "id": "e2",
                    "timestamp": "10:15:00",
                    "type": "table_note",
                    "title": "Thông số khuôn",
                    "rows": [["Khuôn", "KL"], ["Outer 36", "29g"]]
                }
            ]
        });
        let session2 = json!({
            "session_id": "sess_2",
            "title": "Boom Jelly Check",
            "created_at": "2026-12-26T09:00:00+07:00",
            "updated_at": "2026-12-26T09:30:00+07:00",
            "tags": ["R&D"],
            "topic": "Line B",
            "pinned": false,
            "entries": [
                {
                    "id": "e3",
                    "timestamp": "09:10:00",
                    "type": "image_note",
                    "image_file": "sample.jpg",
                    "caption": "Bề mặt kẹo mịn"
                }
            ]
        });
        fs::write(s1.join("session.json"), serde_json::to_string_pretty(&session1).unwrap()).unwrap();
        fs::write(s2.join("session.json"), serde_json::to_string_pretty(&session2).unwrap()).unwrap();

        let init = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        )
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "notesync-mcp");

        let tools = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        )
        .unwrap();
        assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 5);

        let topics = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "list_topics", "arguments": {} } }),
        )
        .unwrap();
        let topics_text = topics["result"]["content"][0]["text"].as_str().unwrap();
        assert!(topics_text.contains("Line A"));
        assert!(topics_text.contains("Line B"));

        let search = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "search_notes", "arguments": { "query": "nozzle" } } }),
        )
        .unwrap();
        assert!(search["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Test Depositor 2"));

        let detail = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "get_session_detail", "arguments": { "session_id": "sess_1" } } }),
        )
        .unwrap();
        let detail_md = detail["result"]["content"][0]["text"].as_str().unwrap();
        assert!(detail_md.contains("| Outer 36 | 29g |"));

        let bundle = handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": { "name": "get_topic_bundle", "arguments": { "topic": "Line A" } } }),
        )
        .unwrap();
        let bundle_md = bundle["result"]["content"][0]["text"].as_str().unwrap();
        assert!(bundle_md.contains("Test Depositor 2"));
        assert!(!bundle_md.contains("Boom Jelly Check"));

        // Notification without id returns None
        assert!(handle_mcp_request(
            &root,
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        )
        .is_none());

        let _ = fs::remove_dir_all(&root);
    }
}
