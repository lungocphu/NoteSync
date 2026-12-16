# Project Handoff State
- **Last Updated:** 2026-12-16 15:05
- **Current Goal:** Release `v1.2.1` desktop builds (Windows & macOS) including the `NoteSync` Drive/watch-root consolidation and `orderBy=createdTime` fix.

## 1. Completed Tasks (Đã hoàn thành)
- **Drive Root Consolidation & Migration (`mobile-pwa` & `mac-desktop`):** Enforced single `NoteSync` root container across Drive sync, report/living doc exports, and team creation (`createTeamDriveFolder` / `createDesktopTeamFolder`), plus safe legacy migration (`migrateLegacyNoteSyncFolders`), and fixed Drive API v3 `orderBy=createdTime` (commit `2145ded`, deployed to mobile OTA/Pages).
- **Desktop Release Bump (`v1.2.1`):** Bumped `mac-desktop` version from `1.2.0` to `1.2.1` in `package.json`, `tauri.conf.json`, and `Cargo.toml` to trigger `release-desktop-ota.yml` for Windows (`x64-setup.exe`, `.msi`) and macOS (`.dmg`, updater `.tar.gz`).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/package.json`: Bumped version to `1.2.1`.
- `mac-desktop/src-tauri/tauri.conf.json`: Bumped version to `1.2.1`.
- `mac-desktop/src-tauri/Cargo.toml`: Bumped version to `1.2.1`.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Drive API v3 `orderBy`:** Ascending order is implicit in Drive API v3 (`orderBy=createdTime`, not `createdTime asc`).
- **No Double Nesting & Permission Isolation:** Folders named `NoteSync` are reused directly; shared Team folder IDs keep permissions on the parent Team folder while NoteSync writes inside `<TeamFolder>/NoteSync/`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Download/install `NoteSync_1.2.1_x64-setup.exe` on Windows (or update via OTA from `v1.2.0`).
- [ ] On Samsung S26 Ultra, install `NoteSync-v1.2.0-Android.apk` once (via Release `v1.2.0` or USB) so future mobile OTA updates include SHA-256 checksums natively.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Previously installed S26 Ultra APK lacks `checksum` in `CapacitorUpdater.download()`, so that device must update the APK once via GitHub Release `v1.2.0` or USB before future OTA updates succeed.
