# Prompt cập nhật NoteSync — Mobile PWA (mobile-pwa/)

> Dán prompt này vào agent trong Antigravity. Repo: `lungocphu/NoteSync`, nhánh `main`.
> Phạm vi: chỉ thư mục `mobile-pwa/`. Không sửa `mac-desktop/` trong đợt này.
> Ngôn ngữ giao diện giữ nguyên (tiếng Anh như hiện tại). Code + comment tiếng Anh.

## Bối cảnh (đã xác minh từ code hiện tại)

- Lưu note đã offline-first: `mobile-pwa/src/db.ts` dùng Dexie IndexedDB (`LineLogDB`, version 1, 2 store `sessions` + `images`). Mọi note mới/sửa ghi local ngay với `sync_status: 'pending'`.
- `mobile-pwa/src/types.ts`: `LocalSession extends SessionJson` (`session_id, title, created_at, updated_at, tags?, pinned?, entries`) + `folder_name` (tên thư mục đồng bộ trên Drive, dạng `YYYY-MM-DD_HHmm_<slug>` — **không phải** thư mục nhóm do user đặt), `drive_folder_id?`, `drive_json_file_id?`.
- Tạo note mới: `App.tsx` → `handleCreateSession` tạo ngay `createNewSession(\`Note ${n}\`)`, không hỏi tên; đổi tên chỉ làm được sau đó qua ô title (blur).
- Tag: `App.tsx` có `PRESET_TAGS = ['Work', 'Field', 'Idea', 'Urgent']` hard-code; tag tự tạo (`handleAddCustomTag`) chỉ lưu trong mảng `tags` của session đó, **không có danh sách tag toàn cục** nên lần sau không dùng lại được.
- Danh sách note hiện phẳng: `loadSessions` sort pin trước rồi `updated_at` giảm dần; chưa có nhóm theo Folder/Topic.
- Đồng bộ: `App.tsx` → `handleSyncNow` (chỉ gọi từ nút Sync Now, không auto-sync khi lưu) → `driveSync.ts` → `syncSessionToDrive`. Mọi `fetch` (refresh token Google, `driveFetch`, upload) đều **không có timeout, không AbortController**; `navigator.onLine` trên Android vẫn báo `true` khi mạng chết/chậm.

## Yêu cầu 1 — Sửa lỗi treo khi mất mạng / mạng chậm (ưu tiên cao nhất)

Triệu chứng: bấm Sync Now khi không có mạng hoặc mạng chậm thì app treo một lúc rồi mới rớt về trạng thái pending.

1. **Timeout + fail nhanh cho mọi lệnh mạng trong `driveSync.ts`:**
   - Thêm helper `fetchWithTimeout(url, init, ms)` dùng `AbortController`.
   - Refresh token (`refreshNativeAccessToken`): timeout 8 giây.
   - `driveFetch` cho các lệnh JSON nhỏ (tìm/tạo folder, list file): timeout 15 giây.
   - Upload ảnh (`uploadMultipartFile`): timeout 60 giây.
   - Hết timeout → throw lỗi rõ ràng (vd. `Sync timed out — will retry later`), entry giữ nguyên `sync_status: 'pending'`, UI không treo.
2. **Kiểm tra mạng thật trước khi sync:** không chỉ tin `navigator.onLine`. Thêm probe nhỏ: `fetch` tới `https://www.googleapis.com/drive/v3/about?fields=user` (hoặc endpoint nhẹ tương đương) với timeout 3 giây; probe fail → dừng sync ngay, báo "Offline — saved locally, will sync later", toàn bộ quá trình dưới 3 giây.
3. **Sync chạy nền + hủy được (`App.tsx`):** nút Sync Now khi đang sync hiện trạng thái đang chạy + nút Cancel (dùng chung AbortController của lần sync đó). Không bao giờ `await` sync trong handler lưu note (hiện tại đã đúng — giữ nguyên).
4. **Hàng đợi retry:** khi có mạng lại (sự kiện `online`) hoặc lần Sync Now sau, chỉ sync lại các entry còn `pending`; thử lại theo cấp số nhân (1 phút → 5 phút → 15 phút). Tách bước kéo update từ Drive về (list folder + tải `session.json`) ra sau bước upload, để mạng chậm không chặn việc đẩy note lên.

## Yêu cầu 2 — Đặt tên ngay khi tạo note mới

1. Bấm nút **New** → mở dialog đặt tên (prefill tên mặc định hiện tại, vd. `Note 5`, cho sửa ngay trong dialog; để trống thì dùng tên mặc định đó).
2. Dialog có thêm trường chọn Topic/Folder (xem Yêu cầu 4, mặc định "Uncategorized"); bấm **Create** mới tạo session.
3. Giữ nguyên khả năng đổi tên sau đó qua ô title (blur) như hiện tại.
4. Files: `App.tsx` (`handleCreateSession`, thêm component dialog mới, vd. `components/NewSessionDialog.tsx`), `db.ts` (`createNewSession` nhận thêm `topic?`).

## Yêu cầu 3 — Tag tự tạo được lưu lại để dùng sau

1. Tạo danh sách tag toàn cục, lưu bền vững: thêm store `tags` vào Dexie (bump `LineLogDB` lên **version 2**, migration giữ nguyên dữ liệu cũ; store `tags: 'name, created_at'`).
2. Tag picker hiện: 4 tag preset cũ + toàn bộ tag tự tạo đã lưu (sort theo số lần dùng hoặc A–Z). Tag mới gõ trong picker được lưu vào store `tags` ngay khi tạo.
3. Cho xóa tag khỏi danh sách toàn cục (xóa tag không xóa tag khỏi các session đã gắn; chỉ không hiện trong picker nữa). Chuẩn hóa tag: trim, không trùng (case-insensitive).
4. `session.json` không đổi: trường `tags` của session vẫn như cũ, chỉ là nguồn tag giờ lấy từ store toàn cục.
5. Files: `db.ts` (version 2 + hàm `getAllTags / addCustomTag / removeCustomTag`), `App.tsx` (tag picker dùng store mới thay cho `PRESET_TAGS` hard-code).

## Yêu cầu 4 — Nhóm note theo Folder / Topic

1. Thêm trường mới `topic?: string` vào `LocalSession` (`types.ts`). **Không dùng lại `folder_name`** — trường đó là tên thư mục đồng bộ trên Drive, không được đổi.
2. Gán topic lúc tạo note (dialog ở Yêu cầu 2) và đổi được sau đó (menu hoặc ô chọn trong header/session item).
3. Sidebar "All Notes" nhóm theo topic: mỗi topic là một section gập/mở được, hiển thị số note; có mục "All" và "Uncategorized" (note chưa gán topic). Giữ sort hiện tại trong mỗi nhóm (pin trước, rồi `updated_at` giảm dần).
4. `session.json`: thêm trường optional `topic` vào `SessionJson` để app Mac sau này cũng nhóm được. Đây là trường optional, reader phải bỏ qua field lạ — **không đổi bất kỳ field bắt buộc nào, không đổi cấu trúc thư mục Drive, không đổi tên file**.
5. Files: `types.ts`, `db.ts` (index `topic` trên store `sessions` ở version 2), `App.tsx` (sidebar grouping + filter).

## Không được thay đổi

- Data contract `session.json` (chỉ thêm field optional `topic`; không đổi tên/xóa field nào).
- Cấu trúc thư mục Drive `/NoteSync/<YYYY-MM-DD_HHmm_slug>/` và tên file (`session.json`, `entry_NN_annot.png`).
- Luồng lưu local offline-first: lưu note không được đợi mạng.
- Không thêm thư mục Google Drive hay thư mục điện thoại làm nơi lưu tạm — IndexedDB vẫn là nơi lưu tạm duy nhất.
- Không thêm animation/video.

## Tiêu chí nghiệm thu (kiểm tra tay trên điện thoại Android)

1. **Airplane mode:** lưu note → hiện ngay, không treo. Bấm Sync Now → dưới 3 giây báo offline, entry ở trạng thái pending.
2. **Mạng chậm:** bấm Sync Now → có nút Cancel, bấm Cancel dừng ngay, không treo app.
3. **Tạo note:** bấm New → dialog đặt tên hiện ra, sửa tên + chọn topic rồi Create; tên hiển thị đúng ngay.
4. **Tag:** tạo tag mới `Line A` ở note 1 → mở note 2, picker đã có `Line A` để chọn; xóa `Line A` khỏi picker → note 1 vẫn giữ tag.
5. **Nhóm:** tạo 2 topic, gán note vào từng topic → sidebar hiện 2 nhóm gập/mở được + mục Uncategorized.
6. **Đồng bộ lại:** bật mạng, bấm Sync Now → entry pending chuyển sang synced; mở app Mac thấy đủ note, không mất dữ liệu cũ.
7. `npm run build` trong `mobile-pwa/` pass; không regression: các note/session cũ (tạo trước bản này) vẫn mở được, tag cũ vẫn còn.

## Cách làm

- Làm theo thứ tự: Yêu cầu 1 → 2 → 3 → 4. Commit riêng từng yêu cầu, message rõ ràng.
- Sau mỗi yêu cầu, chạy `npm run build` và tự kiểm tra theo tiêu chí nghiệm thu tương ứng trước khi sang yêu cầu sau.
- Nếu phát hiện code hiện tại khác với mô tả bối cảnh ở trên, báo lại khác biệt rồi mới sửa.
