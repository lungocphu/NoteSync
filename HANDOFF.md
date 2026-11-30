# Project Handoff State
- **Last Updated:** 2026-11-30 16:05
- **Current Goal:** Đã bổ sung chế độ **Share Read-Only View Link** lên `https://lungocphu.github.io/NoteSync/` (và tạo link từ cả Web/Mobile/Mac/Windows) để người khác bấm vào link là xem được ngay dữ liệu Note không cần đăng nhập.

## 1. Completed Tasks (Đã hoàn thành)
- Tạo `shareNoteCodec.ts` cho `mobile-pwa` và `mac-desktop` (nén JSON bằng `CompressionStream('deflate-raw')` -> `#share=...`, hỗ trợ nén ảnh nhẹ để nhúng trực tiếp hoặc xuất `.json` qua GitHub Gist `?gist=...` / `?src=...`).
- Tạo `SharedNoteViewer.tsx` trong `mobile-pwa`: tự động kích hoạt chế độ Read-Only View sáng đẹp khi mở link có `#share=`, `?gist=`, hoặc `?src=` (hiển thị đầy đủ Text, Table tự xuống dòng, Ảnh + Lightbox, nút Print/PDF).
- Tạo `ShareNoteModal.tsx` và gắn nút **Share** vào cả Web/Mobile (`mobile-pwa/src/App.tsx`) và Mac/Windows (`mac-desktop/src/components/FieldLogViewer.tsx`).
- Build & deploy Web mới lên GitHub Pages (`https://lungocphu.github.io/NoteSync/`), cài `NoteSync.app` lên Mac, và build lại `NoteSync-Windows-Setup.exe`.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/src/utils/shareNoteCodec.ts`, `mac-desktop/src/utils/shareNoteCodec.ts`: Codec nén/giải nén payload chia sẻ và fetch Gist/JSON.
- `mobile-pwa/src/components/SharedNoteViewer.tsx`: Giao diện Read-Only Viewer khi mở link share.
- `mobile-pwa/src/components/ShareNoteModal.tsx`, `mac-desktop/src/components/ShareNoteModal.tsx`: Modal tạo link `#share=...` và link Gist `?gist=...`.
- `mobile-pwa/src/App.tsx`, `mac-desktop/src/components/FieldLogViewer.tsx`: Gắn nút Share và định tuyến Shared View.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Dùng URL hash `#share=...` (nén deflate-raw) cho note vừa/nhỏ và `?gist=<id>` cho note có nhiều ảnh HD (vì GitHub Gist API hỗ trợ CORS trực tiếp trên trình duyệt, không bị chặn như Google Drive public download).
- Tuân thủ Light-first UI theme (`.agent/rules/ui-theme.md`).

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Thử bấm nút **Share** trên Mac hoặc Web để tạo link `https://lungocphu.github.io/NoteSync/#share=...` và mở thử trên trình duyệt ẩn danh.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có.
