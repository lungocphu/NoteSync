# Project Handoff State
- **Last Updated:** 2026-11-30 16:08
- **Current Goal:** Đã thêm tùy chọn chọn **Size chữ (pt)** khi xem và xuất Report (`.docx`, `Google Docs`, `PDF`) trên Mac và Windows.

## 1. Completed Tasks (Đã hoàn thành)
- Thêm dropdown chọn **Size (`9pt`, `10pt`, `11pt`, `12pt`, `13pt`, `14pt`, `16pt`)** trên thanh công cụ `ReportEditor.tsx` (lưu tự động vào `localStorage`).
- Áp dụng trực tiếp kích thước chữ đã chọn lên khung soạn thảo Report (và khi xuất `PDF` qua `window.print()`).
- Cập nhật `exportDocx.ts` (`buildDocxBlob` & `exportTipTapToDocx`) để truyền `fontSizePt` vào toàn bộ `TextRun`, Heading (tỉ lệ theo body), Table, Blockquote khi xuất `.docx` và `Google Docs`.
- Build & cài `/Applications/NoteSync.app` (Mac), build lại `NoteSync-Windows-Setup.exe` (Windows) và push lên GitHub.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src/utils/exportDocx.ts`: Thêm tham số `fontSizePt = 11` cho `buildDocxBlob`, `exportTipTapToDocx`, `convertBlockNode`, `convertInlineNodes`.
- `mac-desktop/src/components/ReportEditor.tsx`: Thêm dropdown chọn size chữ (`9pt`–`16pt`) và áp dụng vào preview + export `.docx` / Google Docs / PDF.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Lưu size chữ mặc định ở `localStorage` (`notesync_report_font_size`), mặc định `11pt`.
- Tuân thủ Light-first UI theme (`.agent/rules/ui-theme.md`).

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Mở phần Report trên Mac, chọn thử các mức size chữ (`10pt`, `12pt`, `14pt`) và xuất `.docx` / Google Docs / PDF để kiểm tra.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có.
