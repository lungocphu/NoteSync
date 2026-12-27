# Project Handoff State
- **Last Updated:** 2026-12-27 10:23
- **Current Goal:** Released `mac-desktop` `v1.2.5` (macOS & Windows OTA), `mobile-pwa` `v1.2.4` (iPad/Web PWA & Android/iOS OTA), fixed desktop release upload race condition, and built + uploaded `NoteSync_1.2.4_Android.apk` (`versionCode 3`) to Release `v1.2.5`.

## 1. Completed Tasks (Đã hoàn thành)
- **Android APK `v1.2.4` (`versionCode 3`):**
  - Bumped `mobile-pwa/android/app/build.gradle` (`versionCode 3`, `versionName "1.2.4"`).
  - Rebuilt `mobile-pwa` with `VITE_BASE_PATH=/`, synced Capacitor Android, assembled APK via Gradle (`openjdk@21` + Android SDK), copied to `/Users/luphu/Developer/NoteSync/NoteSync-S26Ultra.apk` (6.6 MB), and uploaded `NoteSync_1.2.4_Android.apk` to GitHub Release `v1.2.5`.
- **Desktop Release CI Race Fix:**
  - Re-ran failed Windows job for `v1.2.5` (`gh run rerun 52048231864 --failed`) and added `create-release` job in `.github/workflows/release-desktop-ota.yml` so macOS and Windows never race to create releases.
- **Earlier This Session (`v1.2.5` / `mobile v1.2.4`):**
  - Scoped Zalo Desktop media picker (`Khung chat hiện tại` via `the-real-index` `last_used_time`) + JPEG XL & short video import.
  - Added direct API-key integrations (ChatGPT, Meta Muse AI, Claude) and 3-layer no-API-key access (Local MCP Server, Drive AI Hub `.gdoc`/`.gsheet`/`.md`, 1-click Web AI Bridge).
  - Added `native_http_request` Rust `curl` fallback fixing false `Network unreachable` on macOS WKWebView.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/android/app/build.gradle`: Bumped `versionCode` to `3`, `versionName` to `"1.2.4"`.
- `.github/workflows/release-desktop-ota.yml`: Added `create-release` job before matrix uploads.
- `NoteSync-S26Ultra.apk` (local untracked root copy): Updated to `v1.2.4` (6.6 MB).

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Android APK:** Built via `./gradlew assembleDebug` (signed debug APK directly installable without external keystore) matching `mobile-pwa` `v1.2.4`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Verify Windows `v1.2.5` rerun completed cleanly and `NoteSync_1.2.5_x64-setup.exe` + `.msi` are attached to Release `v1.2.5`.
- [ ] Install `NoteSync_1.2.4_Android.apk` on Android device (or accept OTA update `1.2.4`).
- [ ] Refresh iPad/Web PWA at `https://lungocphu.github.io/NoteSync/`.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Local `npx tauri build --bundles app` emits the expected updater signing warning because `TAURI_SIGNING_PRIVATE_KEY` is only configured in CI.
