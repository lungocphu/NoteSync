# Project Handoff State
- **Last Updated:** 2026-12-13 16:45
- **Current Goal:** Fix dual-root sync (Team + Personal notes stuck in `Pending (6)` on MacBook) and deploy updated builds across Mac, Windows, Android APK, and iPad mini.

## 1. Completed Tasks (Đã hoàn thành)
- **Fixed MacBook `Pending (6)` Dual-Root Sync:** Previously, configuring a Team folder (`Candy Team 2025`) caused both Desktop (`driveSyncDesktop.ts`, `useAppStore.ts`) and Mobile (`driveSync.ts`) to skip all Personal notes (`!shared_team`). Updated both clients to sync Team-tagged notes against the Team Drive folder AND Personal notes against `/NoteSync` on My Drive in parallel, while preventing Team-tagged mirrors from colliding (`skipTeamTaggedRemotes`).
- **Fixed Desktop Duplicate Conflict Folders & Stale Pending Count:** Added `dedupeLocalSessionsById` in `driveSyncDesktop.ts`, pruned non-existent `dirtySessionIds` on sync start in `useAppStore.ts`, and aligned sidebar `pendingCount` in `SessionsSidebar.tsx`.
- **Rebuilt & Deployed:** Installed updated `NoteSync.app` on MacBook and `com.notesync.mobile` on iPad mini; exported `NoteSync-S26Ultra.apk` (`8.6M`) and `NoteSync-Windows-Setup.exe`.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src/services/driveSyncDesktop.ts`: Added `resolveDesktopPersonalRootFolder`, `dedupeLocalSessionsById`, dual-root handling for both fast `skipPull` pushes and full 2-way `syncRootPass`, plus `skipTeamTaggedRemotes` guard on personal root pull.
- `mac-desktop/src/store/useAppStore.ts`: Updated `countSyncableDirty` for dual-root sync and pruned stale `dirtySessionIds`/`dirtyMediaKeys` against `list_sessions`.
- `mac-desktop/src/components/SessionsSidebar.tsx`: Filtered `pendingCount` to valid loaded session IDs.
- `mobile-pwa/src/services/driveSync.ts`: Added `resolvePersonalRootFolder`, `prefetchedRemoteJsonFiles`, `skipTeamTaggedRemotes`, and dual-root upload/pull routing in `syncSessionToDrive` + `pullUpdatesFromDrive`.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Dual-Root Routing:** When a Team folder is active, notes with `shared_team` sync with the configured Team Drive root; notes without `shared_team` sync with `/NoteSync` on Google My Drive.
- **Light-First Theme & Security:** `.agent/rules/ui-theme.md` enforces bright surfaces; `~/.tauri/notesync.key` remains local-only.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Reconnect Samsung S26 Ultra (`R5GL11HJMYN`) via USB if needed and install updated `NoteSync-S26Ultra.apk` (`adb install -r NoteSync-S26Ultra.apk`).
- [ ] Click `Pending` / `Sync` on MacBook to verify the 6 personal notes push cleanly to `/NoteSync` on Drive and badge turns `Synced`.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- `adb devices -l` showed no attached Android device during this build; `NoteSync-S26Ultra.apk` was regenerated at project root for install.
