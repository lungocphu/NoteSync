# Project Handoff State
- **Last Updated:** 2026-12-04 23:36
- **Current Goal:** Nâng cấp UI/UX và phần cài đặt (`SettingsModal`, `App.tsx`, `main.tsx`) cho `mobile-pwa` (Light-first, dễ cài đặt OAuth/Drive, mượt mà) và đã cài đặt bản mới lên **Phu’s iPad mini (A17 Pro)**.

## 1. Completed Tasks (Đã hoàn thành)
- **Tắt Service Worker trên Native (`main.tsx`):** Không đăng ký `sw.js` khi chạy trên iOS/Android Capacitor và tự xóa cache/SW cũ để tránh WebView giữ bản cũ sau khi cài đè.
- **Nâng cấp `SettingsModal.tsx`:**
  - Hiển thị phiên bản + nền tảng (`iPad / iOS`, `Android`, `Web PWA`).
  - Thẻ trạng thái **Google Drive Sync** (Connected / Not Signed In) kèm nút **Sign In / Reconnect** và **Disconnect** ngay trong Settings.
  - Tự động đổi nhãn OAuth Client ID theo nền tảng (iOS Client ID trên iPad/iPhone, Android Client ID trên APK), ẩn Web Client ID vào mục mở rộng.
  - Thêm chọn **Default Image Size** (`800px`, `1200px`, `1600px`, `Orig`) ngay trong Settings.
- **Nâng cấp `App.tsx`:**
  - Thanh báo lỗi Sync có nút **Settings** và **Retry** thao tác nhanh.
  - Màn hình **Empty Note** có sẵn 4 nút nhanh (`Camera`, `Add Images`, `Text Note`, `Sync Drive`).
  - Lightbox xem ảnh toàn màn hình có nút đóng `X` rõ ràng.
- **Tự động đồng bộ khi có internet & chỉ Pending khi mạng rất yếu (`App.tsx`, `driveSync.ts`):**
  - Tự động sync ngầm (`triggerAutoSync`) khi mở app, quay lại app (`visibilitychange`), có mạng lại (`online`), và ngay sau khi thêm/sửa/xóa note, ảnh, bảng, tiêu đề, tag, pin.
  - `probeNetworkConnectivity` kiểm tra `isVeryWeakConnection()` (`slow-2g`, `2g` < 0.25 Mbps, `rtt > 2500ms`) và probe Drive API trong `4s`: khi offline hoặc mạng rất yếu sẽ giữ trạng thái `Pending` và tự động thử lại ngầm (`scheduleRetry`), không báo lỗi đỏ gây phiền.
- **Build & Cài đặt lên iPad mini (`00008130-000650890A90001C`):** Đã build, cài đặt và khởi động lại `com.notesync.mobile`.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/src/services/driveSync.ts`: Thêm `isVeryWeakConnection()` và `strictWeakCheck` trong `probeNetworkConnectivity` (`PROBE_TIMEOUT_MS = 4000`).
- `mobile-pwa/src/main.tsx`: Tắt PWA Service Worker trên Capacitor native và xóa cache/SW cũ.
- `mobile-pwa/src/components/SettingsModal.tsx`: Giao diện Settings mới (Drive status, Sign In/Disconnect, Default Image Size, Platform-aware OAuth Client ID).
- `mobile-pwa/src/App.tsx`: Thêm `triggerAutoSync()` sau mọi thao tác dữ liệu + startup/foreground, xử lý `OfflineError` nhẹ nhàng ở chế độ auto-sync, Empty Note quick actions, banner lỗi Sync (`Settings`/`Retry`).

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- Dùng `pptxgenjs` để xuất `.pptx` offline trên `mac-desktop`.
- Khi build desktop app (`npm run build:install` trong `mac-desktop`), cài vào `/Applications/NoteSync.app` rồi xóa `mac-desktop/src-tauri/target/release/bundle`.
- Khi build iOS (`mobile-pwa/ios/App/App.xcodeproj`), truyền `DEVELOPMENT_TEAM=F3Z48V4AGG` và `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [x] Build & cài đặt bản mới (Settings mới + Empty Note quick actions + auto-sync khi có internet / pending khi mạng yếu) lên **Phu’s iPad mini (A17 Pro)** (`00008130-000650890A90001C`) và **S26 Ultra (`R5GL11HJMYN`)**.
- [ ] Build & cài lại `/Applications/NoteSync.app` (`npm run build:install`) nếu cần đồng bộ tính năng thêm nhiều hình lên Mac Desktop.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có.
