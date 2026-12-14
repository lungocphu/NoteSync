# Project Handoff State
- **Last Updated:** 2026-12-14 15:47
- **Current Goal:** Consolidate all NoteSync session, report, and NotebookLM folders into a single `NoteSync` root folder on Google Drive and local watch folders so shared/root drives never get cluttered.

## 1. Completed Tasks (Đã hoàn thành)
- **Drive Root Consolidation & Migration (`mobile-pwa` & `mac-desktop`):** Enforced single `NoteSync` root container across Drive sync, report/living doc exports, and team creation (`createTeamDriveFolder` / `createDesktopTeamFolder`), plus safe legacy migration (`migrateLegacyNoteSyncFolders`).
- **Fixed Drive API `orderBy=createdTime` 400 Bug:** Replaced invalid `orderBy=createdTime%20asc` with `orderBy=createdTime` in `findFolder()` on both `mobile-pwa` and `mac-desktop`, added Drive shortcut target resolution (`shortcutDetails.targetId`) in `getDriveFolderMeta()`, added progress reporting, and ensured failed moves do not mark a parent as migrated while manual Sync re-checks migration.
- **Desktop Local Watch Root & App Install:** Enforced `ensure_notesync_watch_root` in `mac-desktop/src-tauri/src/lib.rs`, rebuilt `NoteSync.app`, and installed the updated bundle to `/Applications/NoteSync.app`.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mobile-pwa/src/services/driveSync.ts`: Fixed `findFolder` `orderBy=createdTime`, added shortcut resolution in `getDriveFolderMeta`, added `onProgress` + `failedCount` retry guard to `migrateLegacyNoteSyncFolders`, and re-checked migration on manual sync.
- `mac-desktop/src/services/driveSyncDesktop.ts`: Mirrored `findFolder` `orderBy=createdTime`, shortcut resolution, migration progress/retry guard, and manual sync check.
- `mac-desktop/src-tauri/src/lib.rs`: Enforced `NoteSync` subfolder watch root + local legacy migration + 2 unit tests.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Drive API v3 `orderBy`:** Ascending order is implicit in Drive API v3 (`orderBy=createdTime`, not `createdTime asc`).
- **No Double Nesting & Permission Isolation:** Folders named `NoteSync` are reused directly; shared Team folder IDs keep permissions on the parent Team folder while NoteSync writes inside `<TeamFolder>/NoteSync/`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Quit (`Cmd+Q`) and reopen `/Applications/NoteSync.app`, then click **Sync Google Drive** so the updated app migrates existing folders in `Candy Team 2025` into `Candy Team 2025/NoteSync/`.
- [ ] Push commits when ready so GitHub Pages / mobile OTA deploys the updated `mobile-pwa` Drive sync code.
- [ ] On Samsung S26 Ultra, install `NoteSync-v1.2.0-Android.apk` once (via Release `v1.2.0` or USB) so future mobile OTA updates include SHA-256 checksums natively.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- `npx tauri build --bundles app` exits 1 at the updater-signing step locally because `TAURI_SIGNING_PRIVATE_KEY` is only configured in CI, though `NoteSync.app` itself finishes bundling cleanly beforehand.
- Previously installed S26 Ultra APK lacks `checksum` in `CapacitorUpdater.download()`, so that device must update the APK once via GitHub Release `v1.2.0` or USB before future OTA updates succeed.
