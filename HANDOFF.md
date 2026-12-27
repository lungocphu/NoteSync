# Project Handoff State
- **Last Updated:** 2026-12-27 10:03
- **Current Goal:** Released `mac-desktop` `v1.2.5` (macOS & Windows OTA) and `mobile-pwa` `v1.2.4` (iPad/Web PWA & Android/iOS Capacitor OTA) to GitHub Actions.

## 1. Completed Tasks (Đã hoàn thành)
- **Zalo Desktop Media Import (`mac-desktop`):**
  - Added `zalo_media.rs` parsing Chromium Simple Cache v9 (`EOF0`->`EOF1` Stream 1 + `index-dir/the-real-index` `last_used_time`), `ZaloDownloads/{picture,video,file}`, and `~/Documents/Zalo Received Files`.
  - Added JPEG XL (`.jxl`) conversion via `/usr/bin/sips` and improved macOS JXA / Windows PowerShell clipboard readers (`lib.rs`, `imageImportDesktop.ts`).
  - Built light-themed `ZaloMediaPickerPanel.tsx` with scope pills (`Khung chat hiện tại` | `Hôm nay` | `Tất cả`) and integrated into `AddImageModal`, `ReplaceImageModal`, `VideoNoteModal` (`Từ Zalo` tab), and `FieldLogViewer` video drop.
- **External AI Integration (`mac-desktop`):**
  - Direct API-key integrations for **ChatGPT (OpenAI)**, **Meta Muse AI**, and **Claude (Anthropic Direct)** with separate persistent credentials (`types/report.ts`, `aiClient.ts`, `localAnalystService.ts`, `ReportWorkspace.tsx`, `AIAnalystWorkspace.tsx`).
  - 3-layer **no-API-key** external AI access: built-in `--mcp-server` + 1-click Claude Desktop installer (`mcp_server.rs`, `main.rs`), Google Drive AI Hub `.gdoc`/`.gsheet`/`.md` (`driveSyncDesktop.ts`, `notebookLmBridge.ts`), and 1-click Web AI Context Bridge (`_AI_Exports/`).
- **Network Reliability Fix (`mac-desktop`):**
  - Added `native_http_request` Rust `curl` fallback (`lib.rs`) wired into `fetchWithTimeout()` (`driveSyncDesktop.ts`) and `probeDesktopConnectivity()` (`networkMonitorDesktop.ts`) to fix false `Network unreachable — changes saved locally` errors on macOS `WKWebView`.
- **Release `v1.2.5` / `v1.2.4`:**
  - Bumped `mac-desktop` (`package.json`, `tauri.conf.json`, `Cargo.toml`) to `1.2.5` and `mobile-pwa` (`package.json`) to `1.2.4` to trigger Windows, macOS, Android, and iPad/Web builds via GitHub Actions.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/src/zalo_media.rs`: Zalo Simple Cache parser, `the-real-index` `last_used_time` scoping, thumbnails, media readers, `activate_zalo_app`, unit tests.
- `mac-desktop/src-tauri/src/mcp_server.rs` & `main.rs`: Built-in stdio MCP server (`--mcp-server`), Claude Desktop installer, AI bundle exporter, unit test.
- `mac-desktop/src-tauri/src/lib.rs`: Registered `zalo_media`/`mcp_server` commands, JXL conversion, clipboard fixes, `native_http_request` curl fallback.
- `mac-desktop/src/services/driveSyncDesktop.ts`, `networkMonitorDesktop.ts`: Native `curl` fallback + `upsertLivingMarkdownFile()`.
- `mac-desktop/src/services/aiClient.ts`, `localAnalystService.ts`, `notebookLmBridge.ts`, `imageImportDesktop.ts`, `types/report.ts`: Multi-provider AI, external AI context bridge, Zalo wrappers.
- `mac-desktop/src/components/ZaloMediaPickerPanel.tsx`, `AddImageModal.tsx`, `ReplaceImageModal.tsx`, `VideoNoteModal.tsx`, `FieldLogViewer.tsx`, `report/ReportWorkspace.tsx`, `report/AIAnalystWorkspace.tsx`.
- `mac-desktop/package.json`, `mac-desktop/src-tauri/tauri.conf.json`, `mac-desktop/src-tauri/Cargo.toml`, `mobile-pwa/package.json`: Version bumps.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Desktop OTA:** Tag `v1.2.5` triggers `release-desktop-ota.yml` for macOS (`aarch64-apple-darwin`) and Windows (`x86_64-pc-windows-msvc`).
- **Mobile & iPad OTA:** Push to `main` touching `mobile-pwa/**` triggers `deploy-pages.yml` publishing GitHub Pages PWA (iPad/Web) and `mobile-ota.json` (`1.2.4`) for Android/iOS Capacitor native apps.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Verify GitHub Actions (`deploy-pages.yml` and `release-desktop-ota.yml`) finish green for `v1.2.5` / `1.2.4`.
- [ ] On Windows, Android, and iPad: open NoteSync and accept the OTA update prompt (or install from GitHub Releases / Pages URL).
- [ ] User test Zalo `Khung chat hiện tại` scoping, Claude Desktop MCP, and Google Drive sync stability on `/Applications/NoteSync.app`.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Local `npx tauri build --bundles app` emits the expected updater signing warning because `TAURI_SIGNING_PRIVATE_KEY` is only configured in CI.
