# Project Handoff State
- **Last Updated:** 2026-11-30 11:42
- **Current Goal:** Đã thêm tính năng kéo chỉnh chiều rộng các cột bảng tính cho App Desktop (Mac & Windows), đồng thời build lại `NoteSync.app` và `NoteSync-Windows-Setup.exe`.

## 1. Completed Tasks (Đã hoàn thành)
- Tạo component `ResizableTable` (`mac-desktop/src/components/ResizableTable.tsx`) hỗ trợ kéo thanh biên phải ở hàng đầu tiên của bảng để điều chỉnh chiều rộng từng cột (`72px–640px`), tự ước lượng chiều rộng ban đầu theo độ dài nội dung, cuộn ngang mượt mà và tự lưu `colWidths` vào `localStorage` theo `entry.id`.
- Tích hợp `ResizableTable` vào `FieldLogViewer.tsx` và thêm thanh kéo cột tương tự ở header (`C1`, `C2`, ...) trong `TableImportModal.tsx`.
- Build & cài đặt `/Applications/NoteSync.app` (Mac) và build lại `NoteSync-Windows-Setup.exe` (Windows).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src/components/ResizableTable.tsx`: Component bảng cho phép kéo chỉnh chiều rộng từng cột + lưu `localStorage`.
- `mac-desktop/src/components/FieldLogViewer.tsx`: Dùng `<ResizableTable>` cho `table_note`.
- `mac-desktop/src/components/TableImportModal.tsx`: Thêm `<colgroup>` và thanh kéo chiều rộng cột ở header `C1`, `C2`...

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Lưu `colWidths` vào `localStorage` (`notesync_col_widths_${tableId}`) để không thay đổi cấu trúc `session.json` dùng chung với Android/iPad.
- Tuân thủ Light-first UI theme (`.agent/rules/ui-theme.md`).

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Kéo thử viền cột ở hàng đầu tiên của bảng trong Note Stream và modal Import Excel/Google Sheets trên Mac.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có.
