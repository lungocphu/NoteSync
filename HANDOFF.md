# Project Handoff State
- **Last Updated:** 2026-12-16 20:38
- **Current Goal:** Released NoteSync v1.2.2 (Fast Google Photos video link insertion on Mobile & Desktop + Local Ollama `gemma4:e4b` structured JSON report reliability fix).

## 1. Completed Tasks (Đã hoàn thành)
- **Version Bump to v1.2.2:** Bumped `mac-desktop` (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) and `mobile-pwa` (`package.json`, `android/app/build.gradle` -> `versionCode 2`, `versionName "1.2.2"`).
- **Android APK Built & Verified:** Built `mobile-pwa` (`VITE_BASE_PATH=/`), ran `npx cap sync android`, and compiled `mobile-pwa/android/app/build/outputs/apk/debug/app-debug.apk` (6.6 MB) using Homebrew OpenJDK 21 (`/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`) and `ANDROID_HOME=/Users/luphu/Library/Android/sdk` — 0 Java/Gradle errors for new `ShareIntentPlugin.java`, `VideoResolverPlugin.java`, and `AndroidManifest.xml` Share Sheet intent filters.
- **macOS Desktop Built & Installed Locally:** Built Tauri release bundle `NoteSync.app` (v1.2.2, 18.07 MiB) and installed directly to `/Applications/NoteSync.app`.
- **Git Release Pushed (`v1.2.2`):** Committed (`33f9f74`), tagged `v1.2.2`, and pushed `main` + `v1.2.2` to `origin`, triggering:
  - `deploy-pages.yml` (GitHub Pages PWA + Mobile Native OTA bundle & `mobile-ota.json`).
  - `release-desktop-ota.yml` (Signed macOS & Windows Tauri OTA release `v1.2.2`).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/package.json`, `mac-desktop/src-tauri/tauri.conf.json`, `mac-desktop/src-tauri/Cargo.toml`: Bumped Desktop version `1.2.1` -> `1.2.2`.
- `mobile-pwa/package.json`, `mobile-pwa/android/app/build.gradle`: Bumped Mobile version to `1.2.2` (`versionCode 2`).
- `mobile-pwa/android/app/build/outputs/apk/debug/app-debug.apk`: Freshly compiled Android APK (gitignored build output) with Share Sheet & `ShareIntentPlugin`.
- `/Applications/NoteSync.app`: Replaced with newly built macOS v1.2.2 app bundle.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Local Android Build Toolchain:** Use `JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home` and `ANDROID_HOME=/Users/luphu/Library/Android/sdk` with `/Users/luphu/Library/Android/sdk/platform-tools/adb`.
- **OTA vs Native APK:** `minNativeSchema` remains `1` so existing APKs can still pull web UI updates over OTA cleanly, while reinstalling the v1.2.2 APK activates the new native Android Share Sheet (`ACTION_SEND`) and `ShareIntentPlugin`.
- **Desktop OTA Signing:** Local `tauri build --bundles app` produces `/Applications/NoteSync.app` cleanly without `TAURI_SIGNING_PRIVATE_KEY`; signed `.tar.gz`/Windows updater bundles are built and published automatically by `release-desktop-ota.yml` on `v*` tags.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Connect Android phone (S26 Ultra) via USB/wireless ADB and install the freshly built APK:
      `/Users/luphu/Library/Android/sdk/platform-tools/adb install -r mobile-pwa/android/app/build/outputs/apk/debug/app-debug.apk`
      (or copy `app-debug.apk` to phone and install directly).
- [ ] Verify `Deploy mobile-pwa to GitHub Pages & Native OTA` and `Release Desktop OTA (macOS & Windows)` finish green on GitHub Actions.
- [ ] Smoke-test Share from Google Photos -> NoteSync on Android, clipboard video banner on Desktop/Mobile, and local Ollama (`gemma4:e4b`) daily report generation.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- No Android device was attached to ADB during this update run (`adb devices` returned empty), so APK installation onto the phone still needs to be run once the device is connected.
