# NoteSync (`line-log-system`)

Offline-first notes, S Pen annotation & desktop report management monorepo synchronized via **Google Drive** (`AI DATA/LineLogs/`).

- **`mobile-pwa/`**: Offline-first Progressive Web App optimized for Samsung Galaxy S26 Ultra / Z Fold 8 with S Pen image annotation (`PointerEvent` pressure + multi-touch pinch-to-zoom/pan), note pinning, tags, inline editing, Dexie IndexedDB storage, and pure client-side Google Drive REST API v3 sync.
- **`mac-desktop/` (`NoteSync.app`)**: Native macOS Tauri v2 desktop application (Rust + React 19 + TipTap) that watches the local Google Drive folder (`notify` crate), manages notebooks (create, pin, tag, quick note), previews chronological logs, builds rich reports with free-resizable tables and cell shading, and exports to `.docx`.

---

## Shared Data Contract (`AI DATA/LineLogs/`)

```text
AI DATA/LineLogs/
└── YYYY-MM-DD_HHmm_<slugified-title>/
    ├── session.json
    ├── entry_01_annot.png
    └── entry_02_annot.png
```

Both applications strictly share the `session.json` schema (`session_id`, `title`, `created_at`, `updated_at`, `entries`).

---

## 1. Google Cloud Console OAuth2 Setup (Free, Client-Side Only)

To enable Google Drive sync in `mobile-pwa` without any backend server:

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a project (e.g., `LineLog-Sync`).
2. Navigate to **APIs & Services → Library**, search for **Google Drive API**, and click **Enable**.
3. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External** (or Internal if using Google Workspace).
   - Add your Google account under **Test users** if the app stays in Testing mode.
   - Add scope: `https://www.googleapis.com/auth/drive.file`.
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins**:
     - `http://localhost:5173` (for local Vite dev)
     - Your deployed HTTPS origin (e.g. `https://your-app.vercel.app` or `https://username.github.io`)
5. Copy the generated **Client ID** (`*.apps.googleusercontent.com`).
6. Either:
   - Create `mobile-pwa/.env` from `mobile-pwa/.env.example` and set `VITE_GOOGLE_CLIENT_ID=...`, **OR**
   - Open **Settings** (gear icon) directly inside the `mobile-pwa` UI and paste the Client ID.

---

## 2. Running & Deploying `mobile-pwa/`

### Local Development
```bash
cd mobile-pwa
npm install
cp .env.example .env   # Optional: paste your VITE_GOOGLE_CLIENT_ID
npm run dev
```

### Production Build
```bash
cd mobile-pwa
npm run build
```
Deploy the `mobile-pwa/dist/` folder to **Vercel** or **GitHub Pages** (HTTPS is required for Service Worker / PWA installation on Android Chrome).
On your Samsung Galaxy device:
1. Open the HTTPS URL in **Chrome for Android**.
2. Tap **⋮ → Add to Home screen / Install app**.
3. Use offline on the factory floor; tap **Sync Now** whenever Wi-Fi/5G is available.

---

## 3. Running & Building `mac-desktop/` (Tauri v2)

### Prerequisites
- macOS with Xcode Command Line Tools (`xcode-select --install`)
- Node.js 20+ and Rust (`rustup`)
- Google Drive for Desktop installed and syncing `AI DATA/LineLogs/` under `~/Library/CloudStorage/...`

### Development Mode
```bash
cd mac-desktop
npm install
npm run tauri dev
```

### Build Native macOS `.app` / `.dmg` Bundle
```bash
cd mac-desktop
npm run tauri build
```
The compiled macOS bundle will be generated as `NoteSync.app` under:
`mac-desktop/src-tauri/target/release/bundle/macos/NoteSync.app`

### Using NoteSync Desktop
1. Click **Select Notes Folder** in the left sidebar and choose your local `AI DATA/LineLogs` directory inside `~/Library/CloudStorage` (or the included `sample-notes/` folder to test locally).
2. Click **+ New** to create a new notebook, pin important notes, or filter by **Pinned** and **#Tags**.
3. Any new photos or notes synced from your phone automatically appear in real time via the Rust `notify` file watcher.
4. Click **Insert →** on individual entries (or **Insert All**) to populate the TipTap editor.
5. Click **Insert Table** to add free-resizable tables, drag column dividers, and use the contextual **Table** bar to merge/split cells or apply background fill colors.
6. Click **Export .docx** to save a formatted Word document with embedded images and styled tables.
