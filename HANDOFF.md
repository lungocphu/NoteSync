# Project Handoff State
- **Last Updated:** 2026-12-13 16:30
- **Current Goal:** Fix cross-device Google Drive 2-way sync (MacBook <-> S26 Ultra / iPad), add touch image crop/rotate on Mobile/iPad, and deploy updated builds across Mac, Windows, S26 Ultra, and iPad mini.

## 1. Completed Tasks (Đã hoàn thành)
- **Fixed MacBook -> Drive Push & Pull Sync:** Resolved missing folder cache on fast push (`skipPull`), clock-skew timestamp filtering, large (>4 MB) WKWebView resumable upload failures, missing media-edit tracking, PNG bloat, and stale `imageCache` / `list_sessions` state.
- **Fixed S26 Ultra / iPad Pull Sync:** Forced re-download when replaced/cropped images reuse existing filenames, preserved remote entry order on pull, and bypassed `drive_json_modified_time` fast-skip for the active note on manual Sync.
- **Added Image Crop & Rotate on Mobile/iPad:** Upgraded `AnnotatorModal.tsx` with interactive touch crop (`Tự do`, `4:3`, `16:9`, `1:1`), `Xoay 90°`, `Áp dụng cắt`, and `Ảnh gốc` reset; added `Crop` / `Cắt / Sửa ảnh` buttons on image note cards and Lightbox in `mobile-pwa/src/App.tsx`.
- **Built & Installed Updated Binaries:** Installed `NoteSync.app` on macOS, `NoteSync-S26Ultra.apk` on Samsung S26 Ultra (`R5GL11HJMYN`), `App.app` on iPad mini (`00008130-000650890A90001C`), and exported `NoteSync-Windows-Setup.exe` (v1.2.0).

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/src/lib.rs`: Added `drive_resumable_upload_curl` command (2-step curl using `no_window_command`) to bypass WKWebView header/CORS issues on resumable uploads.
- `mac-desktop/src/services/driveSyncDesktop.ts`: Added `parseIsoEpoch`, `remoteFolderMap`, `dirtyMediaKeys`, 60s clock-skew tolerance, `desktopEntriesSignature`, order-preserving `mergeDesktopSessionJson`, `updatedImagePaths` return, and `activeFolderName` force-check on manual sync.
- `mac-desktop/src/store/useAppStore.ts`: Replaced heavy PNG re-encoding with `convertBlobToOptimizedBytes`, tracked `dirtyMediaKeys`, read fresh `list_sessions` before sync, and evicted `imageCache` for updated pulled images.
- `mobile-pwa/src/types.ts` & `mobile-pwa/src/db.ts`: Added `updated_at` and `drive_modified_time` on `LocalImageBlob` and populated them in `addImageNote` / `replaceImageNote`.
- `mobile-pwa/src/services/driveSync.ts`: Added `parseIsoEpoch`, `entriesSignature`, order-preserving `mergeSessionJson`, `forceActiveCheck`, and re-download when remote media `modifiedTime` or `entry.updated_at` is newer than local.
- `mobile-pwa/src/components/AnnotatorModal.tsx`: Added pointer-based crop box + aspect presets + 90° rotation + auto-apply crop on Save, supporting both initial capture and existing photo editing.
- `mobile-pwa/src/App.tsx`: Wired `handleOpenImageEditor`, `<Crop />` action on cards, `Cắt / Sửa ảnh` in Lightbox, and `replaceImageNote` save flow.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Light-First Theme:** `.agent/rules/ui-theme.md` requires bright light surfaces (`#FFFFFF`, `#F8FAFC`, `#F1F5F9`) and amber/blue accents across Desktop & Mobile.
- **Native Sync Reliability:** Desktop >4 MB Drive uploads use curl via Rust `drive_resumable_upload_curl`; Desktop local edits optimize photos as JPEG (`0.88`) to keep sync fast; Mobile tracks `drive_modified_time` + `updated_at` per image blob.
- **OTA Ready:** Desktop v1.2.0 uses `tauri-plugin-updater` (`~/.tauri/notesync.key` stays local, never committed); Mobile uses `@capgo/capacitor-updater`.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] User-side test: edit/replace/reorder a note on MacBook, press Sync on MacBook then Sync on S26 Ultra/iPad to confirm instant sync, and test crop/rotate on S26 Ultra & iPad.
- [ ] Optional GitHub push: run `gh auth refresh -h github.com -s workflow && git push origin main` (requires interactive OAuth `workflow` scope).

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- `git push` from automated CLI is blocked by GitHub OAuth missing `workflow` scope (`.github/workflows/*` touched in commit `132f9e7`).
- Never commit `~/.tauri/notesync.key` or `*.tsbuildinfo`.
