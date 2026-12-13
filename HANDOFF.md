# Project Handoff State
- **Last Updated:** 2026-12-13 17:08
- **Current Goal:** Fix Android/iOS OTA download error (`Checksum required`) by adding SHA-256 checksum generation & verification across GitHub Pages OTA manifest and `otaUpdaterMobile.ts`.

## 1. Completed Tasks (Đã hoàn thành)
- **Fixed Mobile OTA Download Error (`Checksum required`):** `@capgo/capacitor-updater@8.54.3` rejects `CapacitorUpdater.download()` on Android/iOS unless a valid lowercase SHA-256 `checksum` is provided. Added SHA-256 calculation + versioned bundle URL (`mobile-ota-${BUILD_NUMBER}.zip`) in `.github/workflows/deploy-pages.yml` and wired `manifest.checksum` validation/passing in `mobile-pwa/src/services/otaUpdaterMobile.ts`.
- **Rebuilt & Updated Release / Devices:** Rebuilt `mobile-pwa`, `NoteSync-S26Ultra.apk`, and iPad `App.app`, updated `NoteSync-v1.2.0-Android.apk` on GitHub Release `v1.2.0`, and verified the live Pages manifest.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `.github/workflows/deploy-pages.yml`: Added Node `crypto` SHA-256 `checksum` calculation and versioned `mobile-ota-${BUILD_NUMBER}.zip` filename to bypass CDN `max-age=600` stale cache.
- `mobile-pwa/src/services/otaUpdaterMobile.ts`: Added `checksum?: string` to `MobileOtaManifest`, parsed `manifest.checksum`, validated it, and passed `checksum` into `CapacitorUpdater.download()`.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **OTA Zip Integrity:** Every GitHub Pages deploy generates a unique `mobile-ota-${BUILD_NUMBER}.zip` + lowercase SHA-256 `checksum` in `mobile-ota.json`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] On Samsung S26 Ultra, install `NoteSync-v1.2.0-Android.apk` once (via Release `v1.2.0` or USB) so future mobile OTA updates include SHA-256 checksums natively.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Previously installed S26 Ultra APK lacks `checksum` in `CapacitorUpdater.download()`, so that device must update the APK once via GitHub Release `v1.2.0` or USB before future OTA updates succeed.
