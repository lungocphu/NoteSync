# NoteSync — Đặc tả Kỹ thuật & Kiến trúc Hệ thống (SPEC.md)

> **Phiên bản tài liệu:** Cập nhật theo trạng thái hiện tại (2026-12-06)  
> **Mục tiêu:** Mô tả đầy đủ kiến trúc, mô hình dữ liệu, tính năng, và quy trình đóng gói hệ thống **NoteSync** (cá nhân đa thiết bị & nhóm 5 người dùng chung Google Drive).

---

## 1. Tổng quan Hệ thống (System Overview)

**NoteSync** là hệ thống ghi chú đa thiết bị theo mô hình **Offline-First**, hỗ trợ cả **cá nhân đa thiết bị** (trên 1 Gmail) và **nhóm 5 người** (nhật ký lab / test mẫu R&D qua thư mục chia sẻ Google Drive), đồng bộ 2 chiều qua thư mục `/NoteSync/` (Personal) hoặc thư mục Team dùng chung trên **Google Drive**.

### Kiến trúc 2 ứng dụng chính & Web Public
1. **`mobile-pwa/`** — Ứng dụng di động, tablet & Web PWA (React 19 + Vite + Tailwind CSS v4 + Dexie/IndexedDB + Capacitor 8):
   - Chạy dưới dạng **iOS App** (`com.notesync.mobile` trên iPad mini), **Android APK** (`com.notesync.mobile` trên Samsung S26 Ultra), và **Web PWA** tại `https://lungocphu.github.io/NoteSync/` (auto-deploy qua `.github/workflows/deploy-pages.yml`).
   - Lưu trữ cục bộ bằng **IndexedDB** (`Dexie`), tự động đồng bộ nền lên Google Drive khi có internet và giữ trạng thái `Pending` khi mất mạng hoặc mạng rất yếu.
   - Trên Web/khi chưa đăng nhập: khóa dữ liệu workspace sau cổng **Sign In with Google** và tự xóa cache IndexedDB khi chưa đăng nhập/đăng xuất; vẫn cho phép mở link **Share Read-only** công khai.
2. **`mac-desktop/`** — Ứng dụng Desktop (Tauri v2 Rust + React 19 + Zustand + TipTap + `pptxgenjs` + `docx` + `xlsx`):
   - Đóng gói cho **macOS** (`/Applications/NoteSync.app`, bundle id: `com.linelog.desktop`) và **Windows** (`NoteSync-Windows-Setup.exe`, NSIS x64 qua `cargo-xwin` + `makensis`).
   - Quản lý thư mục ghi chú cục bộ (tự theo dõi thay đổi bằng Rust `notify` watcher), đồng bộ 2 chiều với Google Drive, dịch nhanh `VI → EN`, cắt/sửa ảnh, và tích hợp trình soạn thảo **Free-Canvas Slide Report** xuất trực tiếp sang `.pptx`, PDF, `.docx`, hoặc Google Slides/Docs.

---

## 2. Quy tắc Giao diện & Thiết kế (UI/UX Rules)

- **Light-First Design:** Mặc định dùng nền sáng sạch sẽ (`#FFFFFF`, `#F8FAFC`, `#F1F5F9`), chữ độ tương phản cao (`#0F172A`, `#334155`), viền mảnh (`#E2E8F0`), nhấn bằng màu **Amber (`#F59E0B`)** và **Blue (`#2563EB`)**.
- **Tránh lạm dụng nền đen:** Không dùng đen thuần (`#000000`, `bg-black`) hoặc xám quá tối làm nền chính cho panel, khung ảnh, modal hay app icon.
- **Tối ưu thao tác cảm ứng & bút:** Nút bấm dưới thanh điều hướng đặt ở cạnh dưới (`pb-[max(0.5rem,env(safe-area-inset-bottom))]`), hỗ trợ bàn phím ảo (ô nhập caption tự đẩy lên trên khi focus trên mobile/tablet).

---

## 3. Mô hình Dữ liệu & Cấu trúc Lưu trữ (Data Model & Storage)

Mỗi **Note Session** là một thư mục theo định dạng `YYYY-MM-DD_HHMM_<slug>/` chứa file `session.json` (ghi atomic qua `session.json.tmp` → `rename` phía Rust) và các ảnh đính kèm `<entry_id>_annot.png`.

### 3.1. `SessionJson` & `SessionEntry` (tương thích ngược `entry_NN` cũ)
```ts
type SyncStatus = 'pending' | 'synced';

interface EntryBase {
  id: string;           // "entry_<timestamp_ms>_<4_ký_tự>" (vẫn đọc được "entry_01" cũ)
  timestamp: string;    // "HH:mm:ss"
  sync_status: SyncStatus;
  author?: string;      // Tên thành viên ghi chú
  updated_at?: string;  // ISO 8601 kèm offset (+07:00) để merge xung đột
}

interface ImageNoteEntry extends EntryBase {
  type: 'image_note';
  image_file: string;   // vd: "entry_1733380000000_a1b2_annot.png"
  caption: string;
}

interface TextNoteEntry extends EntryBase {
  type: 'text_note';
  content: string;
}

interface TableNoteEntry extends EntryBase {
  type: 'table_note';
  title: string;
  rows: string[][];
}

interface SessionJson {
  session_id: string;   // "YYYYMMDD_HHMMSS"
  title: string;
  created_at: string;   // ISO 8601 kèm local offset (+07:00)
  updated_at: string;
  tags?: string[];
  topic?: string;       // Category
  pinned?: boolean;
  shared_team?: string; // Tên Team nếu note được chia sẻ lên Team Folder
  deleted_ids?: string[]; // Tombstone: danh sách entry ID đã xóa để không bị sống lại khi pull
  entries: (ImageNoteEntry | TextNoteEntry | TableNoteEntry)[];
}
```

### 3.2. Cơ chế Sync & Merge 2 chiều (Personal & Team)
- **OAuth Scope:** Dùng `https://www.googleapis.com/auth/drive` (Google Cloud Console đặt **In production** cho nhóm nội bộ 5 người `@gmail.com`).
- **Gộp entry theo `id`:** Cả bước Push (trước khi PATCH `session.json`) và Pull đều tải `session.json` remote và chạy `mergeSessionJson` / `mergeDesktopSessionJson`: hợp nhất `deleted_ids`, gộp entry theo `id` (ưu tiên `entry.updated_at` hoặc `pending` cục bộ), không ghi đè mất entry khi 2 thiết bị sửa offline.
- **Tách biệt Personal & Team:** Khi ở chế độ Team, chỉ những note có `shared_team` mới được đẩy lên Team Folder; note cá nhân cũ không bị đẩy nhầm lên thư mục nhóm trừ khi người dùng chủ động bật **Share to `<Team>`**.

### 3.3. `SlideDeck` (trình soạn thảo báo cáo trên Desktop)
Lưu tự động vào `<watchFolder>/_reports/current.deck.json` (có `localStorage` `notesync_slide_deck_v2` làm fallback) và đồng bộ 2 chiều lên thư mục `_reports/current.deck.json` trên Google Drive:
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
| `src/main.tsx` | Chỉ đăng ký PWA Service Worker trên Web; **tắt Service Worker và xóa cache/SW cũ** khi chạy trên Capacitor native. |
| `src/db.ts` | Database IndexedDB (`Dexie`): bảng `sessions`, `images`, `tags`. Sinh ID `entry_<ms>_<4_ký_tự>`, ghi `deleted_ids` khi xóa, lưu `author` (`notesync_author_name`) và `shared_team` khi tạo/chia sẻ note. |
| `src/services/driveSync.ts` | OAuth2 PKCE (Native) và GIS (Web, có `DEFAULT_WEB_CLIENT_ID` fallback). Scope `drive`, kiểm tra mạng (`4s` probe), `mergeSessionJson`, `cleanupDeletedImages`, `resolveSyncRootFolder`, và API quản lý Team (`createTeamDriveFolder`, `listSharedTeamFolders`, `listTeamDriveMembers`, `inviteTeamDriveMember`, `removeTeamDriveMember`). |
| `src/components/NewSessionDialog.tsx` | Tạo Note mới, chọn Topic/Folder và **tùy chọn chia sẻ (`Personal` vs `Team: <tên>`)** khi đang kết nối Team. |
| `src/components/SettingsModal.tsx` | Trạng thái Drive, chọn **Default Image Size**, Light/Dark mode, OAuth Client ID theo nền tảng, và mục **Team & Profile** (Author, Team Folder, **Create Team**, **Copy Link**, **Shared with me**, **Personal**, mời/xóa Gmail **Editor/Viewer**). |
| `src/components/ShareNoteModal.tsx`, `SharedNoteViewer.tsx`, `utils/shareNoteCodec.ts` | **1. Short Cloud Link** upload qua `dpaste.com/api/v2/` (hạn 30 ngày) kèm tự động nén ảnh nhiều nấc (`<= 280 KB`) để tránh lỗi `413`; **2. Direct Link** (`#share=`) dùng `runStreamTransform` có timeout `4.5s` (fix treo Safari) và bỏ thẻ ảnh trống khi share text-only; hỗ trợ GitHub Gist & Export `.html`/`.json`. |
| `src/App.tsx` | Cổng **Sign In with Google** khi chưa đăng nhập (tự xóa IndexedDB khi chưa đăng nhập/đăng xuất), Timeline ghi chú, badge `author` & `Team`, nút `Share to Team` / `×`, Empty Note quick actions, Auto-Sync (`triggerAutoSync`). |
| `public/privacy.html` & `public/terms.html` | Trang Privacy Policy & Terms of Service phục vụ Google Auth Platform Branding. |

### 4.2. Phân hệ `mac-desktop/`
| Thành phần / File | Chức năng chính |
|---|---|
| `src-tauri/src/lib.rs` | Backend Rust cung cấp 21 Tauri commands (bao gồm `set_session_shared_team`), sinh ID `entry_<ms>_<4_ký_tự>`, ghi `session.json` atomic (`.tmp` → `rename`), lưu `deleted_ids`, `author`, `shared_team`, OAuth loopback (`scope: drive`), `notify` file watcher. |
| `src/services/driveSyncDesktop.ts` | Đồng bộ 2 chiều `session.json` (có `mergeDesktopSessionJson`), đồng bộ `_reports/current.deck.json`, không đẩy note cá nhân khi ở Team mode, cùng API Team (`createDesktopTeamFolder`, `listDesktopSharedTeamFolders`, `listDesktopTeamMembers`, `inviteDesktopTeamMember`, `removeDesktopTeamMember`). |
| `src/store/useAppStore.ts` | Store `Zustand` quản lý sessions, `categories`, `imageCache`, truyền `author` và `sharedTeam` khi tạo/sửa entry. |
| `src/components/SessionsSidebar.tsx` | Quản lý Note & Categories, badge trạng thái `Team: <tên>` / `Personal`, badge `Team` trên từng note, modal **Author & Team Sync** (tạo team, mời/xóa Gmail, **Find Shared Teams**, **Back to Personal**), modal **New Note** chọn `Personal` / `Team` khi ở chế độ Team. |
| `src/components/FieldLogViewer.tsx` | Chi tiết Note: badge `author`, badge `Team` (có nút `×` tắt share) hoặc nút `Share to Team`, multi-image paste/drop/pick, `ImageCropEditModal`, dịch `VI→EN`, `ResizableTable`, `TableImportModal`, `ShareNoteModal`, `Insert →` / `Insert All` sang Slide. |
| `src/components/SlideReportEditor.tsx` & `App.tsx` | Trình soạn thảo Slide Free-Canvas, lưu/đọc tự động từ `<watchFolder>/_reports/current.deck.json` (fallback `localStorage`), xuất `.pptx`, `.docx`, PDF, Google Slides/Docs. |

---

## 5. Quy trình Build, Đóng gói & Deploy

- **macOS Desktop:**
  ```bash
  cd mac-desktop && npm run build:install
  ```
  *(Build `.app`, cài vào `/Applications/NoteSync.app`, và tự xóa `src-tauri/target/release/bundle`.)*
- **Windows Installer (`.exe` NSIS x64 cross-compile từ macOS):**
  ```bash
  cd mac-desktop && npm run tauri -- build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
  ```
  Xuất ra `NoteSync-Windows-Setup.exe` ở thư mục gốc dự án.
- **Android (S26 Ultra `R5GL11HJMYN`):**
  ```bash
  cd mobile-pwa && npm run build && npx cap sync android
  cd android && JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew assembleDebug
  adb -s R5GL11HJMYN install -r app/build/outputs/apk/debug/app-debug.apk
  ```
- **iOS (iPad mini `00008130-000650890A90001C`):**
  ```bash
  cd mobile-pwa && npm run build && npx cap sync ios
  DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -destination "id=00008130-000650890A90001C" -derivedDataPath /tmp/NoteSync-iOS-DerivedData DEVELOPMENT_TEAM=F3Z48V4AGG -allowProvisioningUpdates build
  DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun devicectl device install app --device 00008130-000650890A90001C /tmp/NoteSync-iOS-DerivedData/Build/Products/Debug-iphoneos/App.app
  ```
- **Web PWA (GitHub Pages):** Tự động build & deploy từ nhánh `main` qua `.github/workflows/deploy-pages.yml` (`VITE_BASE_PATH=/NoteSync/`) lên `https://lungocphu.github.io/NoteSync/`.
