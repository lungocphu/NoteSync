# Project Handoff State
- **Last Updated:** 2026-12-13 14:48
- **Current Goal:** Sửa triệt để phát video trực tiếp Google Photos, nâng cấp kéo-thả sắp xếp các entry bên trong note và mặc định sắp xếp danh sách note chính theo ngày (mới trên, cũ dưới) + tùy chỉnh thứ tự trên cả `mac-desktop` và `mobile-pwa`.

## 1. Completed Tasks (Đã hoàn thành)
- **Phát trực tiếp Video chia sẻ từ Google Photos (`photos.app.goo.gl` / `photos.google.com`):**
  - Đổi User-Agent sang `Mozilla/5.0 (compatible; WhatsApp/2.0)` khi resolve link Google Photos trong `mac-desktop/src-tauri/src/lib.rs` (`resolve_video_link`, kèm fallback UA mặc định) và `VideoResolverPlugin.java` trên Android để nhận redirect `302` tới trang share thật chứa `og:image`, `og:video` và `lh3.googleusercontent.com/pw/...` thay vì stub JS của Google.
  - Lọc bỏ URL avatar (`/ogw/`, `/a/`), ưu tiên đúng thứ tự luồng MP4 (`video-downloads`, `=m22`, `=m37`, `=m18`, `og:video`, `=dv`), không cache kết quả rỗng và sửa lỗi `EmbeddedVideoPlayer.tsx` vẫn giữ khung `<video>` khi báo lỗi (nút **Thử lại** ép `forceRefresh = true`).
- **Kéo-thả sắp xếp lại các takenote/entry tự do (Desktop + Mobile):**
  - `FieldLogViewer.tsx` (Desktop): gắn `draggable={armedEntryId === entry.id}` khi kéo từ thanh tiêu đề / grip handle, gọi `e.dataTransfer.setData('application/x-notesync-entry', ...)` cho WKWebView macOS, chặn drop lồng lên khung nhận ảnh, tính vị trí `before` / `after` kèm thanh chỉ thị màu vàng cam.
  - `mobile-pwa/src/App.tsx`: hỗ trợ cả HTML5 DnD lẫn **kéo-thả cảm ứng (Touch DnD)** trên icon kéo (`touch-none` + `document.elementFromPoint` + vạch chỉ thị `before`/`after`).
- **Sắp xếp danh sách Note chính theo ngày (Mới → Cũ) & Tùy chỉnh (Desktop + Mobile):**
  - Đổi mặc định sắp xếp trong Rust `list_sessions`, `SessionsSidebar.tsx` và `mobile-pwa/src/App.tsx` sang `created_at` giảm dần (ghim luôn lên đầu).
  - Thêm bộ chọn **Sắp xếp:** (`Ngày: Mới → Cũ`, `Ngày: Cũ → Mới`, `Vừa chỉnh sửa`, `Tùy chỉnh`) lưu trong `localStorage` (`notesync_note_sort_mode`, `notesync_custom_note_order`), cho phép kéo thả sắp xếp tự do hoặc bấm `↑` / `↓`.
- **Build & Cài đặt:**
  - `mac-desktop`: `npm run build` + `cargo check` + `npx tauri build --bundles app` (`14.10 MiB`), đã cài vào `/Applications/NoteSync.app` và khởi chạy.
  - `mobile-pwa`: `npm run build` + `npx cap sync android` + `./gradlew assembleDebug` (OpenJDK 21, `BUILD SUCCESSFUL`), đã xuất `/Users/luphu/Developer/NoteSync/NoteSync-S26Ultra.apk` và cài + khởi chạy thành công trên **Samsung S26 Ultra** (`SM-S948B`, serial `R5GL11HJMYN`).
  - **iPad mini (iPadOS):** `npx cap sync ios` + `xcodebuild` (`** BUILD SUCCEEDED **`, Team `F3Z48V4AGG`, bundle `com.notesync.mobile`) và đã cài + khởi chạy thành công trên `Phu’s iPad` (`iPad mini A17 Pro`, UDID `00008130-000650890A90001C`).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/src/lib.rs`: `resolve_video_link` (crawler UA + lọc `/pw/`) và `list_sessions` (mặc định `created_at` desc).
- `mobile-pwa/android/.../VideoResolverPlugin.java`: `CRAWLER_USER_AGENT` cho Google Photos + lọc `/pw/`.
- `mac-desktop/src/services/videoLinkService.ts`, `EmbeddedVideoPlayer.tsx`, `mobile-pwa/src/services/videoLinkService.ts`, `EmbeddedVideoPlayer.tsx`: `forceRefresh`, không cache kết quả rỗng, hiển thị nút Thử lại đúng khi lỗi.
- `mac-desktop/src/components/FieldLogViewer.tsx`: Sửa kéo-thả entry cho WKWebView (armed handle + `setData` + `before/after`).
- `mac-desktop/src/components/SessionsSidebar.tsx`, `mobile-pwa/src/App.tsx`: Bộ sắp xếp ngày mới → cũ, chế độ `Tùy chỉnh`, kéo-thả note + touch DnD entry trên mobile.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Thứ tự sắp xếp danh sách note và thứ tự `Tùy chỉnh` lưu ở client (`localStorage`) theo `session_id` để không làm phình hay xung đột schema `session.json` khi sync đa thiết bị.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Thử phát lại link video Google Photos `https://photos.app.goo.gl/1fKXbvtqEJ4omZM76` trong NoteSync trên Mac, iPad mini và S26 Ultra để xác nhận phát MP4 trực tiếp mượt.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có blocker; toàn bộ bản build Desktop (Mac), iPadOS (iPad mini) và Android (S26 Ultra) đã được cài đặt.
