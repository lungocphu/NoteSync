# Project Handoff State
- **Last Updated:** 2026-12-13 15:49
- **Current Goal:** Hoàn tất nâng cấp Replace hình ảnh đa nguồn (kéo thả từ app khác, Google Photos, Clipboard, file máy) trên cả macOS, Windows, Android và iPadOS.

## 1. Completed Tasks (Đã hoàn thành)
- **macOS & Cross-platform Desktop (`mac-desktop`):**
  - `lib.rs`: Thêm `read_local_image_data_url`, `read_clipboard_image`, `fetch_remote_image`, `parse_clipboard_script_output`, và `no_window_command` (`CREATE_NO_WINDOW` `0x08000000` trên Windows).
  - **Windows Native Support:** Đọc Clipboard Windows qua PowerShell `-STA` (`System.Windows.Forms.Clipboard` — FileDropList cho Explorer `Ctrl+C`, Bitmap từ Snipping Tool `Win+Shift+S`/Copy Image, HTML `<img>`, URL/đường dẫn file), chuyển đổi ảnh qua `System.Drawing.Image` -> PNG, chuẩn hóa đường dẫn `file:///C:/...`, và hiển thị nhãn phím tắt `Ctrl+V` / `Ctrl+C` theo hệ điều hành trong `ReplaceImageModal.tsx` & `FieldLogViewer.tsx`.
  - **macOS Native Support:** JXA `NSPasteboard` ưu tiên `public.file-url` + `NSURL.filePathURL` trước `public.tiff`, chuyển đổi `sips` sang PNG.
- **Mobile & iPad (`mobile-pwa`):**
  - `VideoResolverPlugin.java` (`fetchImage`), `imageImportMobile.ts`, `ReplaceImageModal.tsx`, `App.tsx` (hỗ trợ Clipboard, kéo thả iPad Split View, Google Photos / Drive / URL, Thư viện và Camera).
- **Build & Đóng gói / Cài đặt toàn bộ nền tảng:**
  - **Windows:** `cargo xwin check --target x86_64-pc-windows-msvc` + `npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis` thành công, xuất [NoteSync-Windows-Setup.exe](NoteSync-Windows-Setup.exe) (`3.0M`).
  - **macOS:** `/Applications/NoteSync.app` (`14.25 MiB`) đã cài đặt & khởi chạy.
  - **Android (Samsung S26 Ultra `R5GL11HJMYN`):** `NoteSync-S26Ultra.apk` (`7.3M`) đã cài đặt & khởi chạy.
  - **iPadOS (iPad mini A17 Pro `00008130-000650890A90001C`):** `App.app` đã build, cài đặt & khởi chạy.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/src/lib.rs`: Hỗ trợ đầy đủ cả macOS (`osascript`/`sips`) và Windows (`powershell.exe` `-STA` + `CREATE_NO_WINDOW` + `System.Drawing`) cho Clipboard, local file URL và remote image/Google Photos.
- `mac-desktop/src/services/imageImportDesktop.ts`, `ReplaceImageModal.tsx`, `FieldLogViewer.tsx`: Replace ảnh đa nguồn, drag-drop trực tiếp lên thẻ ảnh, nhãn phím tắt theo OS (`⌘V`/`Ctrl+V`).
- `mobile-pwa/android/.../VideoResolverPlugin.java`, `src/services/imageImportMobile.ts`, `src/components/ReplaceImageModal.tsx`, `src/App.tsx`: Replace ảnh đa nguồn cho Android/iPad/Web.
- `NoteSync-Windows-Setup.exe`: Bộ cài NSIS Windows 64-bit mới nhất (`3.00 MiB`).

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Windows `powershell.exe` và `curl` chạy qua `no_window_command` (`CREATE_NO_WINDOW`) để tránh chớp cửa sổ cmd đen; đường dẫn file tạm truyền qua biến môi trường (`NOTESYNC_CLIP_OUT`, `NOTESYNC_IMG_IN`, `NOTESYNC_IMG_OUT`) để an toàn với ký tự đặc biệt/khoảng trắng.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Cài đặt [NoteSync-Windows-Setup.exe](NoteSync-Windows-Setup.exe) trên máy Windows và kiểm tra nhanh Replace ảnh bằng `Ctrl+V` (Snipping Tool / Explorer), kéo thả từ Chrome/Google Photos và dán link Google Photos.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có blocker; toàn bộ build Windows, macOS, Android và iPadOS đều đã hoàn thành sạch sẽ.
