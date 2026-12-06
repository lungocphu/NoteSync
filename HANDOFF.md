# Project Handoff State
- **Last Updated:** 2026-12-06 17:24
- **Current Goal:** Nâng cấp NoteSync trên cả Mobile và Desktop với 3 tính năng mới: thay ảnh tại chỗ (giữ nguyên vị trí), kéo-thả sắp xếp thứ tự entry trong note, và thêm video ngắn (từ Gallery/máy tính hoặc link Google Photos).

## 1. Completed Tasks (Đã hoàn thành)
- **Thay đổi hình ảnh tại chỗ (không mất vị trí trong mạch ghi chú):**
  - Mobile (`db.ts`, `App.tsx`): `replaceImageNote` ghi đè blob ảnh theo đúng `entry.image_file` và vị trí cũ trong mảng `entries`; nút **Replace image** (`ImagePlus`) trên header mỗi thẻ ảnh.
  - Desktop (`useAppStore.ts`, `FieldLogViewer.tsx`): `replaceImageNote` tái sử dụng `overwrite_image_entry_desktop` + xóa cache `imageCache[imagePath]`; nút **Replace** cạnh nút **Crop** trên mỗi thẻ ảnh.
- **Sắp xếp thứ tự entry (Kéo thả + nút ↑/↓):**
  - Mobile (`db.ts`, `App.tsx`): `reorderSessionEntries`, hỗ trợ kéo-thả thẻ (`GripVertical`, `draggable`) và nút `↑`/`↓` tiện cho màn hình cảm ứng, tự sync Drive sau khi đổi thứ tự.
  - Desktop (`lib.rs`, `useAppStore.ts`, `FieldLogViewer.tsx`): Rust command `reorder_entries_desktop`, kéo-thả thẻ + nút `↑`/`↓`.
- **Thêm Video ngắn (`video_note`) từ Gallery hoặc Link Google Photos:**
  - Data model (`types.ts`, `lib.rs`): `video_note` hỗ trợ `video_file` (≤ 50 MB, lưu cục bộ & đồng bộ Drive 2 chiều) hoặc `video_url` (Google Photos `photos.app.goo.gl/...`, link `.mp4`...).
  - Mobile: `VideoNoteModal.tsx` (2 tab **From Gallery** & **Photos / Link**, kèm nhập giọng nói) + nút **Video** ở thanh đáy 6 nút.
  - Desktop: Modal **Add Short Video** + nút **Video** trên thanh composer `FieldLogViewer.tsx`, phát trực tiếp bằng `<video controls>` hoặc mở link ngoài.
- **Cập nhật Drive Sync (`driveSync.ts`, `driveSyncDesktop.ts`)** để upload/download file video (`.mp4`, `.mov`, `.webm`, `.m4v`) và dọn file video khi xóa entry.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/src/types.ts`, `mobile-pwa/src/db.ts`, `mobile-pwa/src/services/driveSync.ts`: `VideoNoteEntry`, `replaceImageNote`, `addVideoNote`, `reorderSessionEntries`, sync video.
- `mobile-pwa/src/components/VideoNoteModal.tsx`, `mobile-pwa/src/App.tsx`, `mobile-pwa/src/components/ShareNoteModal.tsx`: UI Video modal, Replace image, Drag-and-drop + ↑/↓.
- `mac-desktop/src/types.ts`, `mac-desktop/src-tauri/src/lib.rs`, `mac-desktop/src/services/driveSyncDesktop.ts`, `mac-desktop/src/store/useAppStore.ts`, `mac-desktop/src/components/FieldLogViewer.tsx`: `add_video_entry_desktop`, `reorder_entries_desktop`, `replaceImageNote`, UI Video/Replace/Drag-and-drop.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Trên `mobile-pwa`, blob video ngắn (≤ 50 MB) dùng chung bảng Dexie `db.images` (key `${session_id}::${video_file}`) nên không cần nâng version IndexedDB và tự tái sử dụng cơ chế `URL.createObjectURL` + dọn dẹp khi xóa.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [x] Build & cài đặt bản mới (Replace Image, Drag-and-drop Reorder, Short Video) lên **Mac** (`/Applications/NoteSync.app`), **S26 Ultra** (`R5GL11HJMYN`), và **Phu’s iPad mini** (`00008130-000650890A90001C`).
- [ ] Build lại **Windows** (`NoteSync-Windows-Setup.exe`) và `git push` lên GitHub Pages khi người dùng yêu cầu.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có; đã xác minh build `mobile-pwa`, `mac-desktop` và `cargo check` đều pass 0 lỗi.
