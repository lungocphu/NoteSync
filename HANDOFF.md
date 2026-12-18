# Project Handoff State
- **Last Updated:** 2026-12-18 18:27
- **Current Goal:** Added inline text/caption & timestamp editing for text, image, and video notes (`v1.2.3`), installed `/Applications/NoteSync.app`, and triggered Mac + Windows OTA release (`v1.2.3`).

## 1. Completed Tasks (Đã hoàn thành)
- **Inline Editing for Text, Image & Video Notes (`mac-desktop`):**
  - Added Rust helper `update_entry_text_in_session_dir` and Tauri command `update_entry_text_desktop` in `mac-desktop/src-tauri/src/lib.rs` (updates `content`/`caption`/`title`, optional `timestamp`, `author`, `updated_at`, and rejects empty `text_note` content; covered by unit test).
  - Added `updateEntryText` optimistic action + `queueAutoPush` sync trigger in `mac-desktop/src/store/useAppStore.ts`.
  - Added inline editor in `mac-desktop/src/components/FieldLogViewer.tsx`: `Edit` button in card header, click-to-edit on text/caption (and `+ Thêm ghi chú...` on image/video entries without captions), editable `HH:MM:SS` timestamp, `Cmd/Ctrl+Enter` save, `Esc` cancel, and Light Mode styling.
- **Google Photos Extraction & Shareable Photo Link Fallback (`mac-desktop` & `mobile-pwa`):**
  - Included all `image_url` dual-mode image note support, `AddImageModal`, `ReplaceImageModal`, and `mobile-pwa` link cards.
- **Release `v1.2.3` (macOS & Windows OTA):**
  - Bumped desktop version to `1.2.3`, verified `mac-desktop` (`npm run build`), `cargo test` (3 passed), and `mobile-pwa` (`npm run build`).
  - Rebuilt and installed `/Applications/NoteSync.app` (18.16 MiB) locally and pushed tag `v1.2.3` for `.github/workflows/release-desktop-ota.yml`.

## 2. Modified Files & Key Changes (Các file vừa thay đổi)
- `mac-desktop/src-tauri/src/lib.rs`: Added `update_entry_text_desktop` command, handler registration, and unit test.
- `mac-desktop/src/store/useAppStore.ts`: Added `updateEntryText` action with optimistic UI update and Drive auto-push.
- `mac-desktop/src/components/FieldLogViewer.tsx`: Added inline note & timestamp editing UI for `text_note`, `image_note`, and `video_note`.
- `mac-desktop/package.json`, `mac-desktop/src-tauri/tauri.conf.json`, `mac-desktop/src-tauri/Cargo.toml`, `mac-desktop/src-tauri/Cargo.lock`: Bumped version to `1.2.3`.

## 3. Current Architecture & Decisions (Quyết định kỹ thuật quan trọng)
- **Monotonic `updated_at` on Edits:** `updateEntryText` uses `nextMonotonicLocalIso` so Google Drive 2-way sync always recognizes inline edits as newer than previously synced revisions.
- **Light-First Inline Editor:** Uses `bg-amber-50/40`, `border-amber-200`, and `bg-white` inputs in keeping with the Light-First theme rule.

## 4. In-Progress & Next Steps (Đang làm dở & Việc tiếp theo)
- [ ] Verify GitHub Actions workflow `Release Desktop OTA (macOS & Windows)` succeeds for `v1.2.3` and Windows receives the auto-update.

## 5. Known Issues / Blockers (Lỗi tồn đọng nếu có)
- Local `tauri build --bundles app` stops at the updater signature check when `TAURI_SIGNING_PRIVATE_KEY` is unset locally, after producing `NoteSync.app`; CI signs both macOS & Windows OTA bundles using GitHub Secrets.
