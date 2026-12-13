# Project Handoff State
- **Last Updated:** 2026-12-13 16:13
- **Current Goal:** Tích hợp hoàn chỉnh OTA Update tự động (miễn phí, giữ 100% offline-first) lên toàn bộ nền tảng: macOS, Windows, Android, iPadOS và Web PWA (`v1.2.0`).

## 1. Completed Tasks (Đã hoàn thành)
- **Desktop OTA (macOS & Windows — Tauri v2 Updater):**
  - Tạo cặp khóa ký minisign tại `~/.tauri/notesync.key` (ngoài repo) và nạp secret `TAURI_SIGNING_PRIVATE_KEY` lên GitHub Actions.
  - Cài `tauri-plugin-updater` + `tauri-plugin-process`, bật `createUpdaterArtifacts: true`, cấu hình `pubkey` và endpoint `https://github.com/lungocphu/NoteSync/releases/latest/download/latest.json` trong `tauri.conf.json`.
  - Tạo `mac-desktop/src/services/otaUpdaterDesktop.ts`, thêm banner tự kiểm tra cập nhật khi mở app trong `App.tsx` và mục **Cập nhật ứng dụng (OTA)** trong modal Team/Settings (`SessionsSidebar.tsx`).
- **Mobile Native OTA (Android & iPadOS — `@capgo/capacitor-updater@8.54.3`):**
  - Cấu hình `autoUpdate: false`, `statsUrl: ''` trong `capacitor.config.ts`; gọi `CapacitorUpdater.notifyAppReady()` ngay khi khởi động trong `mobile-pwa/src/main.tsx`.
  - Tạo `mobile-pwa/src/services/otaUpdaterMobile.ts` tải manifest `https://lungocphu.github.io/NoteSync/ota/mobile-ota.json` qua `CapacitorHttp`, tự tải zip (`base: '/'`) lưu offline, thêm banner OTA trong `App.tsx` và mục **Cập nhật ứng dụng (OTA)** trong `SettingsModal.tsx` (hỗ trợ cả Web PWA reload).
- **GitHub Actions Tự động hóa OTA:**
  - `.github/workflows/deploy-pages.yml`: Mỗi khi push `main` có thay đổi `mobile-pwa/**`, tự build cả Web PWA (`base: '/NoteSync/'`) lẫn gói zip Native OTA (`base: '/'`) tại `ota/mobile-ota.json` + `ota/mobile-ota-bundle.zip`.
  - `.github/workflows/release-desktop-ota.yml`: Mỗi khi push tag `v*` (hoặc chạy tay `workflow_dispatch`), tự build & ký bản macOS (`aarch64`) + Windows (`x64`) và xuất `latest.json` lên GitHub Releases.
- **Build & Cài đặt `v1.2.0`:**
  - **macOS:** Đã build, ký `.sig`, cài vào `/Applications/NoteSync.app` (`17.98 MiB`) và khởi chạy.
  - **Windows:** Đã build & ký `.sig`, xuất `NoteSync-Windows-Setup.exe` (`4.1M`).
  - **iPadOS (Phu’s iPad `00008130-000650890A90001C`):** `xcodebuild` thành công với `CapgoCapacitorUpdater` (SPM), đã cài và khởi chạy `com.notesync.mobile`.
  - **Android:** Đã build `NoteSync-S26Ultra.apk` (`8.6M`) kèm `@capgo/capacitor-updater` (S26 Ultra chưa cắm USB tại thời điểm cài cuối).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/{Cargo.toml,tauri.conf.json,capabilities/default.json,src/lib.rs}`, `mac-desktop/package.json`, `src/services/otaUpdaterDesktop.ts`, `src/App.tsx`, `src/components/SessionsSidebar.tsx`.
- `mobile-pwa/{package.json,capacitor.config.ts,vite.config.ts,src/vite-env.d.ts,src/main.tsx}`, `src/services/otaUpdaterMobile.ts`, `src/App.tsx`, `src/components/SettingsModal.tsx`, `ios/App/CapApp-SPM/Package.swift`.
- `.github/workflows/deploy-pages.yml`, `.github/workflows/release-desktop-ota.yml`.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Phát hành OTA Mobile:** Chỉ cần `git push origin main` (GitHub Pages tự xuất cả Web PWA và gói zip OTA `base: '/'` cho Android/iPad).
- **Phát hành OTA Desktop (macOS + Windows):** Tăng version trong `tauri.conf.json`/`package.json`/`Cargo.toml` rồi `git tag v1.2.x && git push origin v1.2.x`.
- Khi build Desktop cục bộ cần biến `TAURI_SIGNING_PRIVATE_KEY=/Users/luphu/.tauri/notesync.key` và `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Cắm lại Samsung S26 Ultra (`adb install -r NoteSync-S26Ultra.apk`) và cài `NoteSync-Windows-Setup.exe` trên Windows **1 lần cuối** để hai máy nhận động cơ OTA v1.2.0 (từ lần sau tự cập nhật OTA).

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Không có blocker; cần giữ an toàn file private key `~/.tauri/notesync.key`.
