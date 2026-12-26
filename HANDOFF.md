# Project Handoff State
- **Last Updated:** 2026-12-26 14:08
- **Current Goal:** Released persistent Google auth keep-alive & IndexedDB backup across all platforms (`mac-desktop` `v1.2.4`, `mobile-pwa` `v1.2.3`) and installed `/Applications/NoteSync.app`.

## 1. Completed Tasks (Đã hoàn thành)
- **Mac Desktop Persistent Auth & Keep-Alive (`mac-desktop` `v1.2.4`):**
  - Added OAuth2 PKCE flow + `google_auth.json` disk store (`lib.rs`, `driveSyncDesktop.ts`, `SessionsSidebar.tsx`).
  - Deduplicated `hydrateDesktopAuthFromDisk()` with `inFlightHydratePromise`.
  - Added `shouldRefreshDesktopTokenSoon(10 min)` and `ensureFreshDesktopToken()`.
  - Added independent mount disk hydration, startup proactive refresh (even when `autoSyncEnabled` is `false`), 4-minute keep-alive interval, and silent refresh on `onReconnecting`/`onOnline`/`onFocusResume` (`App.tsx`).
  - Fixed left sidebar overflow/clipping (`SyncStatusPill.tsx`, `SessionsSidebar.tsx`).
  - Rebuilt and installed `/Applications/NoteSync.app` `v1.2.4` (`Dec 26 14:07`).
- **Mobile Native & Web PWA Auth Backup & Keep-Alive (`mobile-pwa` `v1.2.3`):**
  - Added standalone IndexedDB auth backup (`notesync_auth_backup_v1`, store `kv`, key `google_auth`) mirroring `localStorage` auth keys (`driveSync.ts`).
  - Added `waitForGoogleGis(5_000)` in `refreshMobileSessionSilently()` to eliminate startup GIS load race on Web PWA.
  - Updated Web GIS `initTokenClient` silent refresh with `hint`, `error_callback`, and timeout (`15s` silent / `120s` interactive).
  - Added mount backup hydration + silent refresh, 4-minute visible keep-alive interval, and pre-sync silent refresh on `onOnline`/`onAppResume` (`App.tsx`).
- **Release & Deployment:**
  - Bumped versions: `mac-desktop` `v1.2.4` (`package.json`, `tauri.conf.json`, `Cargo.toml`) and `mobile-pwa` `v1.2.3` (`package.json`).
  - Committed and tagged `v1.2.4` to trigger GitHub Actions (`deploy-pages.yml` for Web PWA + Mobile OTA, and `release-desktop-ota.yml` for Desktop OTA).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/src/lib.rs`: Desktop PKCE callback server & `google_auth.json` disk store commands.
- `mac-desktop/src/services/driveSyncDesktop.ts`: PKCE flow, refresh token auto-refresh, disk hydration/persistence, `inFlightHydratePromise`, `shouldRefreshDesktopTokenSoon()`, `ensureFreshDesktopToken()`.
- `mac-desktop/src/App.tsx`: Mount disk hydration, startup proactive refresh, 4-min keep-alive, and online/reconnect/focus refresh.
- `mac-desktop/src/store/useAppStore.ts`: Switched auth guards to `canAutoAuthDesktopDrive()`.
- `mac-desktop/src/components/SessionsSidebar.tsx` & `SyncStatusPill.tsx`: Fixed horizontal overflow and added `Persistent Login (Desktop OAuth)` UI.
- `mobile-pwa/src/services/driveSync.ts`: IndexedDB auth backup, `waitForGoogleGis()`, `shouldRefreshMobileTokenSoon()`, `refreshMobileSessionSilently()`, safe Web GIS silent refresh.
- `mobile-pwa/src/App.tsx`: Mount backup hydration + silent refresh, 4-min keep-alive, resume/online silent refresh.
- `mac-desktop/package.json`, `mac-desktop/src-tauri/tauri.conf.json`, `mac-desktop/src-tauri/Cargo.toml`, `mobile-pwa/package.json`: Version bumps.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Dual OAuth (`mac-desktop`):** Authorization Code + PKCE (`http://127.0.0.1:42813/callback`, `access_type=offline`, `prompt=consent`) when Desktop Client ID & Secret are set; GIS implicit flow fallback (1h access token only) otherwise.
- **Auth Backup (`mobile-pwa`):** Standalone IndexedDB (`notesync_auth_backup_v1`) mirrors `localStorage` auth keys without altering Dexie schema.
- **Proactive Refresh:** Both apps refresh access tokens 10 minutes before expiry via a 4-minute keep-alive interval and on startup/online/resume.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] User one-time setup: Paste Google Cloud OAuth "Desktop app" Client ID & Secret in Mac Desktop -> Team Settings -> Persistent Login (Desktop OAuth) -> Save -> Reconnect once.
- [ ] User one-time setup: Ensure Google Cloud Console -> OAuth Consent Screen -> Publishing status is **In production** (otherwise Google expires refresh tokens after 7 days in Testing mode).
- [ ] Verify GitHub Actions `deploy-pages.yml` and `release-desktop-ota.yml` finish green for `v1.2.4`.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Local `npx tauri build --bundles app` produces `NoteSync.app` cleanly; trailing updater signing step warns locally because `TAURI_SIGNING_PRIVATE_KEY` is only configured in CI.
- On Web PWA, Google GIS does not issue refresh tokens without a backend, so silent refresh requires the browser Google session cookie to stay active.
