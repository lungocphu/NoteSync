# Project Handoff State
- **Last Updated:** 2026-12-05 08:01
- **Current Goal:** Sửa triệt để lỗi Share qua link (treo `Loading shared note...` trên Safari và lỗi đường link quá dài khi có ảnh).

## 1. Completed Tasks (Đã hoàn thành)
- **ID entry chống trùng, Merge/Tombstone, Team 5 người & chọn Share khi tạo Note:** Hoàn thiện trên cả Mobile và Desktop.
- **Sửa lỗi treo `Loading shared note...` trên Safari (`shareNoteCodec.ts`):**
  - Thay `Blob.stream().pipeThrough(DecompressionStream)` bằng `writer.write` + `reader.read()` kèm timeout `4.5s` (và timeout `10s` cho `fetch`) để không bao giờ bị treo vô hạn trên Safari/WebKit.
- **Sửa lỗi đường link quá dài (`ShareNoteModal.tsx`, `shareNoteCodec.ts`):**
  - Thêm mục **1. Short Cloud Link (Khuyên dùng khi có ảnh)** dùng `uploadSharePayloadToCloud` (`jsonblob.com` → link `?src=...` chỉ ~85 ký tự, giữ đủ ảnh & bảng, không bị cắt khi gửi Zalo/Messenger).
  - Hiển thị dung lượng (KB) trên **Direct Link** (`#share=...`) để người dùng biết khi nào link vượt 3.5 KB.
- **Build & cài đặt:** Đã build `mobile-pwa` và cài `NoteSync.app` mới vào `/Applications/NoteSync.app`.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/src/utils/shareNoteCodec.ts` & `mac-desktop/src/utils/shareNoteCodec.ts`: `runStreamTransform` an toàn cho Safari + timeout, `uploadSharePayloadToCloud`.
- `mobile-pwa/src/components/ShareNoteModal.tsx` & `mac-desktop/src/components/ShareNoteModal.tsx`: UI **Short Cloud Link** + badge dung lượng KB cho Direct Link.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Viewer công khai tại `https://lungocphu.github.io/NoteSync/` đọc dữ liệu từ `mobile-pwa` build; cần deploy lại `mobile-pwa/dist` lên GitHub Pages (`lungocphu.github.io/NoteSync/`) để trình duyệt Safari nhận bản sửa `DecompressionStream` mới.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [x] Build & cài đặt `/Applications/NoteSync.app` bản mới.
- [ ] Deploy bản `mobile-pwa` mới lên `lungocphu.github.io/NoteSync/` (GitHub Pages) để `SharedNoteViewer` hết treo trên Safari.
- [ ] Build & cài lại iPad/Android (`mobile-pwa`) khi cắm cáp thiết bị.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- `lungocphu.github.io/NoteSync/` vẫn đang chạy bản build cũ cho đến khi được deploy lại từ `mobile-pwa`.
