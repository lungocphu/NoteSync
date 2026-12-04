# NoteSync — Đặc tả Kỹ thuật & Kiến trúc Hệ thống (SPEC.md)

> **Phiên bản tài liệu:** Cập nhật theo trạng thái hiện tại (2026-12-05)  
> **Mục tiêu:** Mô tả đầy đủ kiến trúc, mô hình dữ liệu, tính năng, và lộ trình từng giai đoạn để có thể xây dựng lại toàn bộ hệ thống **NoteSync** từ đầu hoặc mở rộng tiếp.

---

## 1. Tổng quan Hệ thống (System Overview)

**NoteSync** là hệ thống ghi chú đa thiết bị theo mô hình **Offline-First**, tối ưu cho ghi chú hiện trường (ảnh chụp, chú thích bút cảm ứng Apple Pencil / S Pen, giọng nói, bảng biểu) trên **iPad / Android / Web PWA** và biên tập báo cáo trình chiếu trên **macOS / Windows Desktop**, đồng bộ 2 chiều qua thư mục `/NoteSync/` trên **Google Drive**.

### Kiến trúc 2 ứng dụng chính
1. **`mobile-pwa/`** — Ứng dụng di động & tablet (React 19 + Vite + Tailwind CSS v4 + Dexie/IndexedDB + Capacitor 8):
   - Chạy dưới dạng **iOS App** (`com.notesync.mobile` trên iPad mini), **Android APK** (`com.notesync.mobile` trên Samsung S26 Ultra), và **Web PWA**.
   - Lưu trữ cục bộ hoàn toàn bằng **IndexedDB** (`Dexie`), tự động đồng bộ nền lên Google Drive khi có internet và chỉ giữ trạng thái `Pending` khi mất mạng hoặc mạng rất yếu.
2. **`mac-desktop/`** — Ứng dụng Desktop (Tauri v2 Rust + React 19 + Zustand + TipTap + `pptxgenjs` + `docx` + `xlsx`):
   - Đóng gói thành `/Applications/NoteSync.app` trên macOS (bundle id: `com.linelog.desktop`).
   - Quản lý thư mục ghi chú cục bộ (tự theo dõi thay đổi bằng Rust `notify` watcher), đồng bộ 2 chiều với Google Drive, dịch nhanh `VI → EN`, cắt/sửa ảnh, và tích hợp trình soạn thảo **Free-Canvas Slide Report** xuất trực tiếp sang `.pptx`, PDF, hoặc Google Slides.

---

## 2. Quy tắc Giao diện & Thiết kế (UI/UX Rules)

- **Light-First Design:** Mặc định dùng nền sáng sạch sẽ (`#FFFFFF`, `#F8FAFC`, `#F1F5F9`), chữ độ tương phản cao (`#0F172A`, `#334155`), viền mảnh (`#E2E8F0`), nhấn bằng màu **Amber (`#F59E0B`)** và **Blue (`#2563EB`)**.
- **Tránh lạm dụng nền đen:** Không dùng đen thuần (`#000000`, `bg-black`) hoặc xám quá tối làm nền chính cho panel, khung ảnh, modal hay app icon.
- **Tối ưu thao tác cảm ứng & bút:** Nút bấm dưới thanh điều hướng đặt ở cạnh dưới (`pb-[max(0.5rem,env(safe-area-inset-bottom))]`), hỗ trợ bàn phím ảo (ô nhập caption tự đẩy lên trên khi focus trên mobile/tablet).

---

## 3. Mô hình Dữ liệu & Cấu trúc Lưu trữ (Data Model & Storage)

Mỗi **Note Session** là một thư mục theo định dạng `YYYY-MM-DD_HHMM_<slug>/` chứa file `session.json` và các ảnh đính kèm `entry_XX_annot.png`.

### 3.1. `SessionJson` & `SessionEntry`
```ts
type SyncStatus = 'pending' | 'synced';

interface ImageNoteEntry {
  id: string;           // vd: "entry_01"
  timestamp: string;    // "HH:mm:ss"
  type: 'image_note';
  image_file: string;   // vd: "entry_01_annot.png"
  caption: string;
  sync_status: SyncStatus;
}

interface TextNoteEntry {
  id: string;
  timestamp: string;
  type: 'text_note';
  content: string;
  sync_status: SyncStatus;
}

interface TableNoteEntry {
  id: string;
  timestamp: string;
  type: 'table_note';
  title: string;
  rows: string[][];
  sync_status: SyncStatus;
}

interface SessionJson {
  session_id: string;   // "YYYYMMDD_HHMMSS"
  title: string;
  created_at: string;   // ISO 8601 kèm local offset (+07:00)
  updated_at: string;
  tags?: string[];
  topic?: string;       // Category
  pinned?: boolean;
  entries: (ImageNoteEntry | TextNoteEntry | TableNoteEntry)[];
}
```

### 3.2. `SlideDeck` (trình soạn thảo báo cáo trên Desktop)
Lưu tự động vào `localStorage` (`notesync_slide_deck_v1`):
```ts
type SlideLayout = 'title' | 'content' | 'two_column' | 'media_caption' | 'table' | 'blank';
type SlideAspect = '16:9' | '4:3';

interface SlideElement {
  id: string;
  kind: 'text' | 'image' | 'table';
  x: number; y: number; w: number; h: number; // Tọa độ % (0..100) ánh xạ 1:1 sang PPTX
  text?: string; fontSize?: number; bold?: boolean; italic?: boolean;
  align?: 'left' | 'center' | 'right'; color?: string; fillColor?: string; borderColor?: string;
  src?: string;
  rows?: string[][];
}
```

---

## 4. Đặc tả Chi tiết Các Phân hệ

### 4.1. Phân hệ `mobile-pwa/`
| Thành phần / File | Chức năng chính |
|---|---|
| `src/main.tsx` | Chỉ đăng ký PWA Service Worker (`registerSW`) trên trình duyệt Web; **tắt Service Worker và xóa cache/SW cũ** khi chạy trên Capacitor native (`Capacitor.isNativePlatform()`) để tránh giữ bản cũ sau khi cài đè. |
| `src/db.ts` | Database IndexedDB (`Dexie`): bảng `sessions`, `images` (`LocalImageBlob`), `tags`. Quản lý tạo/sửa/xóa note, sinh ID `entry_XX`, đánh dấu `sync_status: 'pending'`. |
| `src/services/driveSync.ts` | OAuth2 PKCE cho Native (`@capacitor/browser` + deep link `appUrlOpen`) và Google Identity Services cho Web. Tự động phân biệt `VITE_GOOGLE_IOS_CLIENT_ID` (iOS), `VITE_GOOGLE_ANDROID_CLIENT_ID` (Android), `VITE_GOOGLE_CLIENT_ID` (Web). Kiểm tra mạng qua `isVeryWeakConnection()` + `probeNetworkConnectivity()` (timeout `4000ms`), upload các entry pending rồi pull cập nhật từ `/NoteSync/`. |
| `src/services/voiceInput.ts` | Chuyển giọng nói thành văn bản (Web Speech API) hỗ trợ chuyển ngôn ngữ nhanh. |
| `src/components/AnnotatorModal.tsx` | Modal thêm ảnh với hàng đợi nhiều ảnh (`1 / N`), nút **Save & Next** và **Save All (N)**, chọn kích thước xuất (`800px`, `1200px`, `1600px`, `Orig`). **Mặc định `drawingMode = false`** (không bật công cụ vẽ, chỉ ưu tiên nhập chữ/giọng nói và pinch-to-zoom); chỉ kích hoạt thanh công cụ vẽ (`Pen`, `Arrow`, `Rect`, `Text`, màu, nét bút, `Stylus Only`, `Undo`, `Clear`) khi bấm nút **Draw**. |
| `src/components/TableNoteModal.tsx` | Tạo bảng mới, nhập dữ liệu từ Excel/CSV (`.xlsx`), hoặc dán ô từ Google Sheets / Excel. |
| `src/components/SettingsModal.tsx` | Hiển thị nền tảng & phiên bản, thẻ trạng thái Google Drive (`Sign In` / `Reconnect` / `Disconnect`), chọn **Default Image Size**, chuyển Light/Dark mode, và cấu hình OAuth Client ID theo đúng nền tảng (ẩn Web Client ID vào mục mở rộng khi chạy native). |
| `src/components/ShareNoteModal.tsx` & `SharedNoteViewer.tsx` | Mã hóa/chia sẻ nhanh nội dung note và xem note được chia sẻ. |
| `src/App.tsx` | Timeline ghi chú, lọc theo Category/Tag/Pin/Search, ngăn kéo danh sách Note, Empty Note với 4 nút nhanh (`Camera`, `Add Images` hỗ trợ `multiple`, `Text Note`, `Sync Drive`), Lightbox xem ảnh toàn màn hình, và **cơ chế Auto-Sync (`triggerAutoSync`)** tự chạy khi mở app, quay lại foreground, có mạng lại, và ngay sau mọi thao tác dữ liệu (hàng đợi `pendingAutoSyncRef` khi đang sync; giữ `Pending` êm ái & tự retry `scheduleRetry` khi mạng yếu). |

### 4.2. Phân hệ `mac-desktop/`
| Thành phần / File | Chức năng chính |
|---|---|
| `src-tauri/src/lib.rs` | Backend Rust cung cấp 20 Tauri commands: `get_watch_folder`, `select_watch_folder`, `list_sessions`, `load_session_detail`, `create_note_session`, `update_note_meta`, `add_text_entry_desktop`, `add_table_entry_desktop`, `update_table_entry_desktop`, `add_image_entry_desktop` (trả về đường dẫn ảnh vừa ghi), `overwrite_image_entry_desktop`, `delete_entry_desktop` (xóa cả file ảnh mồ côi trên đĩa), `delete_note_session`, `read_file_bytes`, `write_session_file_bytes`, `start_google_oauth_desktop` (loopback server), `open_external_url`, `shorten_url`, `translate_text` (`VI→EN`), `read_image_base64`. Kèm file watcher (`notify`) phát sự kiện cập nhật realtime. |
| `src/store/useAppStore.ts` | Store `Zustand` quản lý danh sách session, `activeSession`, danh sách `categories` (`notesync_categories_v1`), bộ lọc, và `imageCache`. Tự động xóa `imageCache[imagePath]` trong `addImageNote`, `overwriteImageNote`, và `deleteEntry` để tránh hiển thị ảnh cũ khi ID `entry_XX_annot.png` bị tái sử dụng. |
| `src/components/SessionsSidebar.tsx` | Quản lý Note & Categories (thêm/xóa category, lọc, ghim, tìm kiếm, gập/mở nhóm). |
| `src/components/FieldLogViewer.tsx` | Hiển thị chi tiết Note: thêm text nhanh, thêm **nhiều ảnh cùng lúc** (`multiple` file picker, multi-drop, `Cmd+V` multi-paste vào hàng đợi `Save & Next` / `Save All`), `ImageCropEditModal` (cắt/chỉnh ảnh), dịch `VI→EN`, bảng `ResizableTable`, `TableImportModal`, `ShareNoteModal`, và nút `Insert →` / `Insert All` đẩy thẳng sang Slide. |
| `src/components/SlideReportEditor.tsx` | Trình soạn thảo Slide chuẩn Retina Free-Canvas (tọa độ `%`): hỗ trợ layout (`Title`, `Content`, `2 Columns`, `Photo + Text`, `Table`, `Blank`), tỉ lệ `16:9` / `4:3`, kéo-thả/resize/xếp lớp/nhân bản phần tử, định dạng chữ, `Cmd+V` dán ảnh/chữ, chèn sơ đồ (`DiagramEditorModal`), dịch slide `VI→EN`, Speaker Notes, tự lưu `localStorage`. |
| `src/utils/exportPptx.ts`, `exportDocx.ts` | Xuất báo cáo sang `.pptx` (`pptxgenjs`), `.docx`, PDF (print), và đẩy `.pptx` lên Drive mở bằng Google Slides (`driveSyncDesktop.ts`). |

---

## 5. Các Giai đoạn Xây dựng Lại Ứng dụng (Phased Build Plan)

### Giai đoạn 1 — Khởi tạo Cấu trúc & Quy ước Dữ liệu
1. Tạo 2 workspace độc lập: `mobile-pwa/` (Vite + React + TypeScript + Tailwind v4) và `mac-desktop/` (Tauri v2 + React + TypeScript + Tailwind v4).
2. Thống nhất cấu trúc `SessionJson` (`session.json` + `entry_XX_annot.png`) và quy tắc giao diện **Light-first**.
3. Tạo file `.env` trong `mobile-pwa/` chứa `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_ANDROID_CLIENT_ID`, `VITE_GOOGLE_IOS_CLIENT_ID`.

### Giai đoạn 2 — Xây dựng `mobile-pwa` Core (Offline-First)
1. Thiết lập IndexedDB (`src/db.ts`) với Dexie cho `sessions`, `images`, `tags`.
2. Xây dựng giao diện Timeline chính (`src/App.tsx`), thanh thao tác đáy 5 nút (`Camera`, `Image`, `Table`, `Voice`, `Text`), màn hình `Empty Note` với nút thao tác nhanh, Lightbox xem ảnh, và `NewSessionDialog`.
3. Xây dựng `AnnotatorModal.tsx`:
   - Hàng đợi đa ảnh (`multiple` + `Save & Next` / `Save All`).
   - Mặc định tắt chế độ vẽ (`drawingMode = false`), ưu tiên nhập ghi chú/giọng nói; nút **Draw** bật thanh công cụ vẽ & hỗ trợ S Pen / Apple Pencil.
4. Tích hợp `TableNoteModal.tsx`, `voiceInput.ts`, `ShareNoteModal.tsx`.

### Giai đoạn 3 — Đồng bộ Google Drive 2 chiều & Auto-Sync Thông minh
1. Xây dựng `src/services/driveSync.ts`: OAuth2 PKCE (deep link cho iOS/Android, GIS cho Web), upload ảnh + `session.json`, và `pullUpdatesFromDrive`.
2. Xây dựng `SettingsModal.tsx`: hiển thị trạng thái Drive, nút `Sign In / Reconnect / Disconnect`, cấu hình `Default Image Size`, và OAuth Client ID theo nền tảng.
3. Gắn `triggerAutoSync` vào `App.tsx` (startup, `online`, `visibilitychange`, và sau mọi thao tác ghi/sửa/xóa) kết hợp `isVeryWeakConnection()` + probe `4s` để giữ `Pending` và retry ngầm khi mạng quá yếu.
4. Cấu hình Capacitor (`capacitor.config.ts`, `Info.plist` URL schemes cho iOS, `AndroidManifest.xml` deep link cho Android) và **tắt Service Worker trên native** trong `src/main.tsx`.

### Giai đoạn 4 — Xây dựng `mac-desktop` (Tauri v2)
1. Viết `src-tauri/src/lib.rs`: toàn bộ Tauri commands đọc/ghi `session.json`, xử lý ảnh PNG, xóa ảnh mồ côi khi xóa entry, File Watcher `notify`, OAuth loopback, dịch thuật `translate_text`.
2. Viết `src/store/useAppStore.ts` với cơ chế quản lý `imageCache` và dọn cache khi thêm/ghi đè/xóa ảnh.
3. Xây dựng `SessionsSidebar.tsx` (Categories, Search/Filters, Pin) và `FieldLogViewer.tsx` (multi-image paste/drop/pick, `ImageCropEditModal`, `ResizableTable`, `TableImportModal`, dịch `VI→EN`).

### Giai đoạn 5 — Trình soạn thảo Slide Report, Xuất file & Đóng gói
1. Xây dựng `SlideReportEditor.tsx`, `slideTemplates.ts`, `DiagramEditorModal.tsx`, `exportPptx.ts`, `exportDocx.ts`, `driveSyncDesktop.ts`.
2. Kết nối `Insert →` / `Insert All` từ `FieldLogViewer` sang `SlideReportEditor` trong `mac-desktop/src/App.tsx`.
3. Kiểm thử & Đóng gói thiết bị:
   - **macOS Desktop:** `cd mac-desktop && npm run build:install` (build `.app`, cài vào `/Applications/NoteSync.app`, và tự xóa `src-tauri/target/release/bundle` để tránh trùng icon trong Finder/Spotlight).
   - **Android (S26 Ultra):** `cd mobile-pwa && npm run build && npx cap sync android`, sau đó build bằng JDK 21 (`JAVA_HOME=... ./gradlew assembleDebug`) và cài qua `adb install -r`.
   - **iOS (iPad mini):** `cd mobile-pwa && npm run build && npx cap sync ios`, sau đó build bằng `xcodebuild` (`DEVELOPMENT_TEAM=F3Z48V4AGG`, `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`), cài và chạy qua `xcrun devicectl device install app` + `process launch --terminate-existing`.
