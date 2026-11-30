# MASTER SPECIFICATION: LINE-LOG SYSTEM (MOBILE PWA + MACOS TAURI DESKTOP)

Build a complete monorepo named `line-log-system` consisting of two synchronized applications that share a strict local-first JSON + file-based folder structure synced via **Google Drive** (`AI DATA/LineLogs/`):
1. `mobile-pwa/`: Offline-first Progressive Web App optimized for Samsung Galaxy S26 Ultra / Z Fold 8 with S Pen image annotation and direct Google Drive REST API v3 sync.
2. `mac-desktop/`: Native macOS desktop application built with Tauri v2 (Rust + React) to watch the local Google Drive folder, preview field logs, edit reports using TipTap with free-resizable tables, and export to `.docx`.

Execute the build systematically across both packages and verify that TypeScript compilation and builds pass without errors.

---

## 1. SHARED DATA CONTRACT (`session.json`)

Both apps MUST strictly adhere to this directory and JSON schema inside the root sync directory `AI DATA/LineLogs/`:

```text
AI DATA/LineLogs/
└── YYYY-MM-DD_HHmm_<slugified-title>/
    ├── session.json
    ├── entry_01_annot.png
    └── entry_02_annot.png
```

### `session.json` Schema:
```json
{
  "session_id": "20261129_143000",
  "title": "Trial Run - Line 2",
  "created_at": "2026-11-29T14:30:00+07:00",
  "updated_at": "2026-11-29T15:10:00+07:00",
  "entries": [
    {
      "id": "entry_01",
      "timestamp": "14:32:10",
      "type": "image_note",
      "image_file": "entry_01_annot.png",
      "caption": "Dosing pump pressure fluctuating at 1.8 bar.",
      "sync_status": "synced"
    },
    {
      "id": "entry_02",
      "timestamp": "14:45:00",
      "type": "text_note",
      "content": "Cooking tank stabilized at 112°C, Brix 78.5°.",
      "sync_status": "synced"
    }
  ]
}
```

---

## 2. PART A: `mobile-pwa/` (FIELD DATA LOGGER FOR SAMSUNG S PEN)

### Tech Stack
- **Framework:** React 19 + TypeScript + Vite
- **Styling:** Tailwind CSS v4 (mobile-first, high contrast for factory lighting, dark/light mode support)
- **Offline Storage:** `dexie` (IndexedDB) storing sessions, entries, and raw/annotated PNG `Blob` objects
- **PWA:** `vite-plugin-pwa` with full offline asset caching (`registerType: 'autoUpdate'`)
- **Cloud Sync:** Google Identity Services (GIS) OAuth2 (`https://www.googleapis.com/auth/drive.file`) + Google Drive REST API v3 (pure client-side, no backend server)

### Core Features & UI Requirements
1. **Session List & Timeline View:**
   - Top bar: Session title input, Google Account Sign-In button, Sync status badge (`Offline` / `Pending (N)` / `Syncing...` / `Synced`), and manual `"Sync Now"` button.
   - Main body: Single-column chronological timeline displaying annotated image thumbnails + captions and text notes with timestamps.
   - Bottom sticky action bar (thumb-friendly):
     - Primary button: **Camera / Photo** (`<input type="file" accept="image/*" capture="environment">`)
     - Secondary button: **Quick Text Note** (inline input + voice-to-text friendly textarea)
2. **Full-Screen S Pen Image Annotator (`AnnotatorModal.tsx`):**
   - Triggered immediately after capturing/selecting a photo.
   - Uses HTML5 `<canvas>` with **Pointer Events API** (`onPointerDown`, `onPointerMove`, `onPointerUp`):
     - Differentiate `e.pointerType === 'pen'` (S Pen drawing with pressure-aware or crisp stroke) vs multi-touch pinch-to-zoom/pan.
   - Floating compact toolbar:
     - Tools: `Freehand Pen`, `Arrow`, `Rectangle`, `Text Label`
     - Colors: Red (`#EF4444`), Yellow (`#EAB308`), Blue (`#3B82F6`), Green (`#22C55E`)
     - Stroke sizes: Thin (`3px`), Medium (`6px`), Thick (`10px`)
     - Actions: `Undo`, `Clear All`, `Cancel`, `Save`
   - **Export Logic:** Composite the background photo and annotation layer onto an offscreen canvas resized proportionally to `max-width: 1600px`, export as PNG `Blob`, attach caption input, and save directly to Dexie IndexedDB.
3. **Google Drive Sync Engine (`driveSync.ts`):**
   - Read `VITE_GOOGLE_CLIENT_ID` from `.env` (provide `.env.example` and a Settings modal fallback so the user can paste their Client ID directly in the UI).
   - Auto-locate or create folder hierarchy `AI DATA` -> `LineLogs` -> `<session_folder>`.
   - Upload `session.json` (multipart upload/update) and any unsynced `entry_XX_annot.png` blobs, then update local Dexie `sync_status` to `'synced'`.

---

## 3. PART B: `mac-desktop/` (TAURI V2 REPORT BUILDER FOR MACOS)

### Tech Stack
- **Desktop Runtime:** Tauri v2 (Rust backend + macOS WebKit)
- **Frontend:** React 19 + TypeScript + Tailwind CSS v4 + Zustand
- **Rich-Text & Table Editor:** `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-image`, `@tiptap/extension-table`, `@tiptap/extension-table-row`, `@tiptap/extension-table-header`, `@tiptap/extension-table-cell`
- **DOCX Export:** `docx` npm package + `@tauri-apps/plugin-dialog` + `@tauri-apps/plugin-fs`

### Rust Backend Commands (`src-tauri/src/lib.rs`)
1. `select_watch_folder`: Open native folder picker (defaulting hint to `~/Library/CloudStorage`) and persist the selected `LineLogs` path in app config.
2. `list_sessions(root_path: String)`: Scan subdirectories, parse `session.json`, and return sorted session metadata.
3. `load_session_detail(session_path: String)`: Return full `session.json` data plus resolve local image file paths.
4. `read_image_base64(image_path: String)`: Read PNG/JPG file from disk and return a `data:image/png;base64,...` string for instant rendering and TipTap/DOCX embedding.
5. **Live File Watcher:** Use the `notify` crate in Rust to watch `root_path` recursively and emit a Tauri event (`sessions-updated`) whenever Google Drive syncs new folders, `session.json`, or images from the phone.

### 3-Column macOS UI & Report Workflow
1. **Column 1 — Sessions Sidebar (240px):**
   - Folder path selector & sync indicator.
   - Search filter + chronological list of field test sessions showing title, date, and entry count.
2. **Column 2 — Field Log Stream Viewer (380px, resizable):**
   - Displays all entries from the selected `session.json` in chronological order.
   - Clickable images with lightbox zoom modal.
   - Each entry card has an **"Insert →"** button (plus a top **"Insert All to Report"** button) that appends the image (with caption) or text note directly into the active TipTap editor on the right.
3. **Column 3 — TipTap Report Editor (Flexible main area):**
   - Top formatting toolbar: Headings (`H1`, `H2`, `H3`), Bold, Italic, Bullet/Numbered Lists, **Insert Table**, and **Export `.docx`**.
   - **Free-Resizable Table Implementation:**
     - Configure `Table.configure({ resizable: true, handleWidth: 5, cellMinWidth: 60, lastColumnResizable: true })`.
     - Extend `TableCell` and `TableHeader` with a custom `backgroundColor` attribute (`data-bg-color` / inline `style="background-color: ..."`).
     - Render a contextual **Table Bubble Menu** whenever the cursor is inside a table with buttons for: `Add Row Before/After`, `Delete Row`, `Add Col Before/After`, `Delete Col`, `Merge Cells`, `Split Cell`, `Toggle Header Row`, and `Cell Fill Color` swatches (None, Light Gray, Light Blue, Light Yellow, Light Green, Light Red).
   - **DOCX Exporter (`exportDocx.ts`):**
     - Traverse the TipTap JSON document (`editor.getJSON()`).
     - Convert headings, paragraphs, lists, embedded base64 images (`ImageRun`), and TipTap tables (preserving column widths from `colwidth` attributes, merged cells `columnSpan`/`rowSpan`, and cell `backgroundColor` shading) into a clean `.docx` file saved via Tauri's native Save Dialog.

---

## 4. DELIVERABLES & VERIFICATION

1. Generate the complete directory structure for both `mobile-pwa/` and `mac-desktop/`.
2. Install all dependencies and verify `npm run build` succeeds in both projects, and `cargo check` succeeds in `mac-desktop/src-tauri`.
3. Create a clear `README.md` in the root folder explaining:
   - How to run `mobile-pwa` locally / deploy to Vercel or GitHub Pages for Android Chrome installation.
   - How to configure the free Google Cloud Console OAuth2 Web Client ID for Google Drive sync.
   - How to run and build the `.app` bundle for `mac-desktop` via `npm run tauri build`.
