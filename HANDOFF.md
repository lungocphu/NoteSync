# Project Handoff State
- **Last Updated:** 2026-12-27 10:28
- **Current Goal:** All platforms unified at **`v1.2.5`** — macOS, Windows, Android (`versionCode 4`), and iPad/Web PWA.

## 1. Completed Tasks (Đã hoàn thành)
- **Unified `v1.2.5` Release Across All Platforms:**
  - `mobile-pwa/package.json` bumped to `1.2.5` and `mobile-pwa/android/app/build.gradle` bumped to `versionCode 4`, `versionName "1.2.5"`.
  - Built `NoteSync_1.2.5_Android.apk` (6.6 MB), updated local `NoteSync-S26Ultra.apk`, uploaded to Release `v1.2.5`, and removed superseded `NoteSync_1.2.4_Android.apk`.
  - Pushed to `main` so `deploy-pages.yml` publishes iPad/Web PWA & Capacitor native OTA `1.2.5`.
- **Desktop Release `v1.2.5`:**
  - Both macOS (`NoteSync_1.2.5_aarch64.dmg` + `/Applications/NoteSync.app`) and Windows (`NoteSync_1.2.5_x64-setup.exe`, `NoteSync_1.2.5_x64_en-US.msi`) + merged `latest.json` are live on GitHub Release `v1.2.5`.
  - Fixed desktop release upload race in `.github/workflows/release-desktop-ota.yml` (`create-release` job).
- **Features Included in `v1.2.5`:**
  - Scoped Zalo Desktop media picker (`Khung chat hiện tại` via `the-real-index` `last_used_time`) + JPEG XL & short video import.
  - Direct API-key integrations (ChatGPT, Meta Muse AI, Claude) + 3-layer no-API-key access (Local MCP Server, Drive AI Hub `.gdoc`/`.gsheet`/`.md`, 1-click Web AI Bridge).
  - Native Rust `curl` HTTP fallback (`native_http_request`) fixing false `Network unreachable` on macOS WKWebView.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/package.json`: Bumped to `1.2.5`.
- `mobile-pwa/android/app/build.gradle`: Bumped `versionCode 4`, `versionName "1.2.5"`.
- `NoteSync-S26Ultra.apk` (local untracked root copy): Updated to `v1.2.5` (6.6 MB).

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- All platforms (`mac-desktop`, `mobile-pwa`, Android APK, GitHub Release tag) are aligned at `v1.2.5`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Verify `deploy-pages.yml` finishes green for `mobile-pwa v1.2.5`.
- [ ] Install `NoteSync_1.2.5_Android.apk` on Android, update Windows/Mac/iPad, and verify sync + features.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Local `npx tauri build --bundles app` emits the expected updater signing warning because `TAURI_SIGNING_PRIVATE_KEY` is only configured in CI.
