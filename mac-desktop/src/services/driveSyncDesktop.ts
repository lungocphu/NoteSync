import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { SessionDetail, SessionSummary } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_CLIENT_ID =
  '681528401198-9cg693hs9ojgn8m1i0daj54j5pgmu0bu.apps.googleusercontent.com';

const TOKEN_STORAGE_KEY = 'notesync_desktop_drive_token';
const TOKEN_EXP_STORAGE_KEY = 'notesync_desktop_drive_token_exp';
const AUTHOR_STORAGE_KEY = 'notesync_author_name';
const TEAM_FOLDER_STORAGE_KEY = 'notesync_team_folder';
const TEAM_FOLDER_NAME_STORAGE_KEY = 'notesync_team_folder_name';

export function getDesktopAuthorName(): string {
  return (localStorage.getItem(AUTHOR_STORAGE_KEY) || '').trim();
}

export function setDesktopAuthorName(name: string): void {
  const trimmed = name.trim();
  if (trimmed) {
    localStorage.setItem(AUTHOR_STORAGE_KEY, trimmed);
  } else {
    localStorage.removeItem(AUTHOR_STORAGE_KEY);
  }
}

export function getDesktopTeamFolderSetting(): string {
  return (localStorage.getItem(TEAM_FOLDER_STORAGE_KEY) || '').trim();
}

export function getDesktopTeamDisplayName(): string {
  const setting = getDesktopTeamFolderSetting();
  if (!setting) return '';
  const savedName = (localStorage.getItem(TEAM_FOLDER_NAME_STORAGE_KEY) || '').trim();
  if (savedName) return savedName;
  if (extractDriveFolderId(setting)) return 'Team';
  return setting;
}

export function setDesktopTeamFolderSetting(val: string, displayName?: string): void {
  const trimmed = val.trim();
  if (trimmed) {
    localStorage.setItem(TEAM_FOLDER_STORAGE_KEY, trimmed);
    if (displayName?.trim()) {
      localStorage.setItem(TEAM_FOLDER_NAME_STORAGE_KEY, displayName.trim());
    } else if (!extractDriveFolderId(trimmed)) {
      localStorage.setItem(TEAM_FOLDER_NAME_STORAGE_KEY, trimmed);
    }
  } else {
    localStorage.removeItem(TEAM_FOLDER_STORAGE_KEY);
    localStorage.removeItem(TEAM_FOLDER_NAME_STORAGE_KEY);
  }
}

function extractDriveFolderId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const urlMatch = /\/folders\/([a-zA-Z0-9_-]{10,})/.exec(trimmed);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{18,}$/.test(trimmed)) return trimmed;
  return null;
}

export async function resolveDesktopSyncRootFolder(token: string): Promise<string> {
  const setting = getDesktopTeamFolderSetting();
  if (!setting) {
    return ensureFolder(token, 'NoteSync');
  }
  const directId = extractDriveFolderId(setting);
  if (directId) {
    return directId;
  }
  return ensureFolder(token, setting);
}

export function getStoredDesktopToken(): string | null {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  const exp = Number(localStorage.getItem(TOKEN_EXP_STORAGE_KEY) || '0');
  if (token && Date.now() < exp - 30_000) {
    return token;
  }
  return null;
}

export function clearDesktopToken(): void {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  localStorage.removeItem(TOKEN_EXP_STORAGE_KEY);
}

export async function authorizeDesktopDrive(): Promise<string> {
  const existing = getStoredDesktopToken();
  if (existing) return existing;

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | undefined;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        unlisten?.();
        reject(new Error('Google sign-in timed out. Please try again.'));
      }
    }, 120_000);

    listen<string>('google-auth-token', (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unlisten?.();
      const token = event.payload;
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
      localStorage.setItem(TOKEN_EXP_STORAGE_KEY, String(Date.now() + 3500_000));
      resolve(token);
    })
      .then((fn) => {
        unlisten = fn;
        return invoke('start_google_oauth_desktop', { clientId: DEFAULT_CLIENT_ID });
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          unlisten?.();
          reject(err);
        }
      });
  });
}

async function driveFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    clearDesktopToken();
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Drive API ${res.status}: ${text || res.statusText}`);
  }
  return res;
}

function esc(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findFolder(token: string, name: string, parentId?: string): Promise<string | null> {
  const parent = parentId ? ` and '${esc(parentId)}' in parents` : ` and 'root' in parents`;
  const q = `name = '${esc(
    name
  )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parent}`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`,
    token
  );
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function ensureFolder(token: string, name: string, parentId?: string): Promise<string> {
  const existing = await findFolder(token, name, parentId);
  if (existing) return existing;
  const meta: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) meta.parents = [parentId];
  const res = await driveFetch(`${DRIVE_API}/files?fields=id`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(meta),
  });
  const created = (await res.json()) as { id: string };
  return created.id;
}

async function listChildFolders(
  token: string,
  parentId: string
): Promise<Array<{ id: string; name: string }>> {
  const q = `'${esc(
    parentId
  )}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=100`,
    token
  );
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files ?? [];
}

async function listFilesInFolder(
  token: string,
  folderId: string
): Promise<Array<{ id: string; name: string }>> {
  const q = `'${esc(folderId)}' in parents and trashed = false`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=100`,
    token
  );
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files ?? [];
}

async function downloadFileBytes(token: string, fileId: string): Promise<Uint8Array> {
  const res = await driveFetch(`${DRIVE_API}/files/${fileId}?alt=media`, token);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

async function uploadMultipart(
  token: string,
  opts: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    folderId: string;
    existingFileId?: string;
  }
): Promise<string> {
  const boundary = `-------notesync_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const meta: Record<string, unknown> = { name: opts.name, mimeType: opts.mimeType };
  if (!opts.existingFileId) meta.parents = [opts.folderId];

  const preamble =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${opts.mimeType}\r\n\r\n`;
  const epilogue = `\r\n--${boundary}--`;

  const body = new Blob([preamble, new Uint8Array(opts.bytes), epilogue], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const url = opts.existingFileId
    ? `${DRIVE_UPLOAD_API}/files/${opts.existingFileId}?uploadType=multipart&fields=id`
    : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id`;

  const res = await driveFetch(url, token, {
    method: opts.existingFileId ? 'PATCH' : 'POST',
    body,
  });
  const data = (await res.json()) as { id: string };
  return data.id;
}

interface RawSessionEntry {
  id: string;
  timestamp: string;
  type: string;
  image_file?: string | null;
  video_file?: string | null;
  video_url?: string | null;
  mime_type?: string | null;
  caption?: string | null;
  content?: string | null;
  title?: string | null;
  rows?: string[][] | null;
  sync_status?: string | null;
  author?: string | null;
  updated_at?: string | null;
}

interface RawSessionJson {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  tags?: string[];
  topic?: string | null;
  pinned?: boolean;
  shared_team?: string | null;
  deleted_ids?: string[];
  entries: RawSessionEntry[];
}

function mergeDesktopSessionJson(
  local: RawSessionJson,
  remote: RawSessionJson,
  teamLabel?: string
): RawSessionJson {
  const deletedIds = Array.from(
    new Set([...(local.deleted_ids || []), ...(remote.deleted_ids || [])])
  );
  const deletedSet = new Set(deletedIds);

  const remoteById = new Map(remote.entries.map((e) => [e.id, e]));
  const localById = new Map(local.entries.map((e) => [e.id, e]));
  const remoteIsNewer = (remote.updated_at || '') > (local.updated_at || '');

  const mergedEntries: RawSessionEntry[] = [];
  for (const le of local.entries) {
    if (deletedSet.has(le.id)) continue;
    const re = remoteById.get(le.id);
    if (re) {
      let pickRemote = remoteIsNewer;
      if (le.updated_at && re.updated_at) {
        pickRemote = re.updated_at > le.updated_at;
      }
      mergedEntries.push(pickRemote ? { ...re, sync_status: 'synced' } : le);
    } else {
      mergedEntries.push(le);
    }
  }

  for (const re of remote.entries) {
    if (deletedSet.has(re.id) || localById.has(re.id)) continue;
    mergedEntries.push({ ...re, sync_status: 'synced' });
  }

  const meta = remoteIsNewer ? remote : local;
  const effectiveTeam = local.shared_team || remote.shared_team || teamLabel;
  const result: RawSessionJson = {
    session_id: local.session_id || remote.session_id,
    title: meta.title,
    created_at: local.created_at || remote.created_at,
    updated_at: remoteIsNewer ? remote.updated_at : local.updated_at,
    tags: meta.tags ?? [],
    ...(meta.topic ? { topic: meta.topic } : {}),
    pinned: Boolean(meta.pinned),
    ...(effectiveTeam ? { shared_team: effectiveTeam } : {}),
    ...(deletedIds.length > 0 ? { deleted_ids: deletedIds } : {}),
    entries: mergedEntries,
  };
  return result;
}

export async function syncDesktopWithGoogleDrive(
  watchFolder: string,
  localSessions: SessionSummary[],
  onProgress?: (msg: string) => void
): Promise<{ pulled: number; pushed: number }> {
  const token = await authorizeDesktopDrive();

  onProgress?.('Locating Google Drive sync folder...');
  const noteSyncRootId = await resolveDesktopSyncRootFolder(token);
  const activeTeamLabel = getDesktopTeamDisplayName() || undefined;

  const remoteFolders = await listChildFolders(token, noteSyncRootId);
  const localByFolder = new Map(localSessions.map((s) => [s.folder_name, s]));
  const localById = new Map(localSessions.map((s) => [s.session_id, s]));
  const remoteUpdatedMap = new Map<string, string>();
  const remoteFolderById = new Map<string, { id: string; folderName: string }>();

  let pulled = 0;
  let pushed = 0;

  // 1. Pull remote sessions & missing/newer images from Drive to Mac (dedup by session_id)
  for (const rf of remoteFolders) {
    if (rf.name.startsWith('_')) continue;
    onProgress?.(`Checking ${rf.name}...`);
    const remoteFiles = await listFilesInFolder(token, rf.id);
    const jsonFile = remoteFiles.find((f) => f.name === 'session.json');
    if (!jsonFile) continue;

    const remoteJsonBytes = await downloadFileBytes(token, jsonFile.id);
    const remoteText = new TextDecoder().decode(remoteJsonBytes);
    const remoteJson = JSON.parse(remoteText) as RawSessionJson;
    const remoteId = remoteJson.session_id || rf.name;
    const remoteUpdated = remoteJson.updated_at || '';

    const prevRemoteUpdated = remoteUpdatedMap.get(remoteId) || '';
    if (prevRemoteUpdated && prevRemoteUpdated >= remoteUpdated) {
      continue;
    }
    remoteUpdatedMap.set(remoteId, remoteUpdated);
    remoteFolderById.set(remoteId, { id: rf.id, folderName: rf.name });

    const localMatch = localById.get(remoteId) || localByFolder.get(rf.name);
    const targetFolderName = localMatch?.folder_name || rf.name;

    if (!localMatch) {
      const deletedSet = new Set(remoteJson.deleted_ids || []);
      const cleanedRemote: RawSessionJson = {
        ...remoteJson,
        ...(activeTeamLabel ? { shared_team: remoteJson.shared_team || activeTeamLabel } : {}),
        entries: (remoteJson.entries || []).filter((e) => !deletedSet.has(e.id)),
      };
      const outBytes = new TextEncoder().encode(JSON.stringify(cleanedRemote, null, 2));
      await invoke('write_session_file_bytes', {
        rootPath: watchFolder,
        folderName: targetFolderName,
        fileName: 'session.json',
        bytes: Array.from(outBytes),
      });
      pulled++;

      for (const f of remoteFiles) {
        if (
          f.name.endsWith('.png') ||
          f.name.endsWith('.jpg') ||
          f.name.endsWith('.jpeg') ||
          f.name.endsWith('.mp4') ||
          f.name.endsWith('.mov') ||
          f.name.endsWith('.webm') ||
          f.name.endsWith('.m4v')
        ) {
          const imgBytes = await downloadFileBytes(token, f.id);
          await invoke('write_session_file_bytes', {
            rootPath: watchFolder,
            folderName: targetFolderName,
            fileName: f.name,
            bytes: Array.from(imgBytes),
          });
        }
      }
    } else if (remoteUpdated !== (localMatch.updated_at || '')) {
      const localBytes = await invoke<number[]>('read_file_bytes', {
        filePath: `${localMatch.session_path}/session.json`,
      });
      const localJson = JSON.parse(new TextDecoder().decode(new Uint8Array(localBytes))) as RawSessionJson;
      const merged = mergeDesktopSessionJson(localJson, remoteJson, activeTeamLabel);
      const mergedBytes = new TextEncoder().encode(JSON.stringify(merged, null, 2));
      await invoke('write_session_file_bytes', {
        rootPath: watchFolder,
        folderName: targetFolderName,
        fileName: 'session.json',
        bytes: Array.from(mergedBytes),
      });
      pulled++;

      const neededMedia = new Set<string>();
      for (const e of merged.entries) {
        if (e.type === 'image_note' && e.image_file) neededMedia.add(e.image_file);
        if (e.type === 'video_note' && e.video_file) neededMedia.add(e.video_file);
      }
      for (const f of remoteFiles) {
        if (neededMedia.has(f.name)) {
          const imgBytes = await downloadFileBytes(token, f.id);
          await invoke('write_session_file_bytes', {
            rootPath: watchFolder,
            folderName: targetFolderName,
            fileName: f.name,
            bytes: Array.from(imgBytes),
          });
        }
      }
    }
  }

  // 2. Push local sessions created/updated on Mac to Drive (including overwritten images)
  const remoteByFolder = new Map(remoteFolders.map((f) => [f.name, f.id]));
  for (const ls of localSessions) {
    if (activeTeamLabel && !ls.shared_team) {
      continue; // In Team mode, do not push personal notes unless explicitly shared
    }
    const remoteUpdated = remoteUpdatedMap.get(ls.session_id) || '';
    if (remoteUpdated && remoteUpdated >= (ls.updated_at || '')) {
      continue; // Remote is already up-to-date or newer
    }

    onProgress?.(`Uploading ${ls.title}...`);
    const remoteFolderId =
      remoteFolderById.get(ls.session_id)?.id ||
      remoteByFolder.get(ls.folder_name) ||
      (await ensureFolder(token, ls.folder_name, noteSyncRootId));
    const remoteFiles = await listFilesInFolder(token, remoteFolderId);
    const remoteFileMap = new Map(remoteFiles.map((f) => [f.name, f.id]));

    const detail = await invoke<SessionDetail>('load_session_detail', {
      sessionPath: ls.session_path,
    });

    for (const entry of detail.entries) {
      if (entry.type === 'image_note' && entry.image_file && entry.image_path) {
        const bytes = await invoke<number[]>('read_file_bytes', {
          filePath: entry.image_path,
        });
        await uploadMultipart(token, {
          name: entry.image_file,
          mimeType: 'image/png',
          bytes: new Uint8Array(bytes),
          folderId: remoteFolderId,
          existingFileId: remoteFileMap.get(entry.image_file),
        });
      } else if (entry.type === 'video_note' && entry.video_file && entry.video_path) {
        const bytes = await invoke<number[]>('read_file_bytes', {
          filePath: entry.video_path,
        });
        await uploadMultipart(token, {
          name: entry.video_file,
          mimeType: entry.mime_type || 'video/mp4',
          bytes: new Uint8Array(bytes),
          folderId: remoteFolderId,
          existingFileId: remoteFileMap.get(entry.video_file),
        });
      }
    }

    let sessionJsonBytes = new Uint8Array(
      await invoke<number[]>('read_file_bytes', {
        filePath: `${ls.session_path}/session.json`,
      })
    );
    const existingRemoteJsonId = remoteFileMap.get('session.json');
    if (existingRemoteJsonId) {
      try {
        const remoteBytes = await downloadFileBytes(token, existingRemoteJsonId);
        const remoteJson = JSON.parse(new TextDecoder().decode(remoteBytes)) as RawSessionJson;
        const localJson = JSON.parse(new TextDecoder().decode(sessionJsonBytes)) as RawSessionJson;
        const merged = mergeDesktopSessionJson(localJson, remoteJson, activeTeamLabel);
        sessionJsonBytes = new TextEncoder().encode(JSON.stringify(merged, null, 2));
        await invoke('write_session_file_bytes', {
          rootPath: watchFolder,
          folderName: ls.folder_name,
          fileName: 'session.json',
          bytes: Array.from(sessionJsonBytes),
        });
      } catch {
        // Fallback to local sessionJsonBytes if remote parse fails
      }
    }

    await uploadMultipart(token, {
      name: 'session.json',
      mimeType: 'application/json',
      bytes: sessionJsonBytes,
      folderId: remoteFolderId,
      existingFileId: existingRemoteJsonId,
    });
    pushed++;
  }

  // 3. Sync SlideDeck (_reports/current.deck.json) 2-way with Drive
  try {
    const reportsFolderId =
      remoteFolders.find((f) => f.name === '_reports')?.id ||
      (await ensureFolder(token, '_reports', noteSyncRootId));
    const reportFiles = await listFilesInFolder(token, reportsFolderId);
    const remoteDeckFile = reportFiles.find((f) => f.name === 'current.deck.json');

    let localDeck: { updatedAt?: string } | null = null;
    let localDeckBytes: Uint8Array | null = null;
    try {
      const raw = await invoke<number[]>('read_file_bytes', {
        filePath: `${watchFolder}/_reports/current.deck.json`,
      });
      localDeckBytes = new Uint8Array(raw);
      localDeck = JSON.parse(new TextDecoder().decode(localDeckBytes)) as { updatedAt?: string };
    } catch {
      // Local deck file does not exist yet
    }

    let remoteDeck: { updatedAt?: string } | null = null;
    let remoteDeckBytes: Uint8Array | null = null;
    if (remoteDeckFile) {
      remoteDeckBytes = await downloadFileBytes(token, remoteDeckFile.id);
      remoteDeck = JSON.parse(new TextDecoder().decode(remoteDeckBytes)) as { updatedAt?: string };
    }

    const localTs = localDeck?.updatedAt || '';
    const remoteTs = remoteDeck?.updatedAt || '';

    if (remoteDeckBytes && (!localDeck || remoteTs > localTs)) {
      await invoke('write_session_file_bytes', {
        rootPath: watchFolder,
        folderName: '_reports',
        fileName: 'current.deck.json',
        bytes: Array.from(remoteDeckBytes),
      });
      pulled++;
    } else if (localDeckBytes && (!remoteDeck || localTs > remoteTs)) {
      await uploadMultipart(token, {
        name: 'current.deck.json',
        mimeType: 'application/json',
        bytes: localDeckBytes,
        folderId: reportsFolderId,
        existingFileId: remoteDeckFile?.id,
      });
      pushed++;
    }
  } catch {
    // Non-fatal if deck sync fails
  }

  return { pulled, pushed };
}

export async function exportReportToGoogleDocs(
  docxBlob: Blob,
  title: string,
  openInExternalBrowser = true
): Promise<{ id: string; webViewLink: string }> {
  const token = await authorizeDesktopDrive();
  const noteSyncRootId = await resolveDesktopSyncRootFolder(token);
  const reportsFolderId = await ensureFolder(token, 'Reports', noteSyncRootId);

  const boundary = `-------notesync_gdoc_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const meta = {
    name: title.trim() || 'NoteSync Report',
    mimeType: 'application/vnd.google-apps.document',
    parents: [reportsFolderId],
  };

  const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const preamble =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${docxMime}\r\n\r\n`;
  const epilogue = `\r\n--${boundary}--`;

  const body = new Blob([preamble, docxBlob, epilogue], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const res = await driveFetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,webViewLink`,
    token,
    {
      method: 'POST',
      body,
    }
  );
  const data = (await res.json()) as { id: string; webViewLink?: string };
  const webViewLink = data.webViewLink || `https://docs.google.com/document/d/${data.id}/edit`;
  if (openInExternalBrowser) {
    await invoke('open_external_url', { url: webViewLink });
  }
  return { id: data.id, webViewLink };
}

export async function exportPptxToGoogleSlides(
  pptxBlob: Blob,
  title: string
): Promise<{ id: string; webViewLink: string }> {
  const token = await authorizeDesktopDrive();
  const noteSyncRootId = await resolveDesktopSyncRootFolder(token);
  const reportsFolderId = await ensureFolder(token, 'Reports', noteSyncRootId);

  const boundary = `-------notesync_gslides_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const meta = {
    name: title.trim() || 'NoteSync Presentation',
    mimeType: 'application/vnd.google-apps.presentation',
    parents: [reportsFolderId],
  };

  const pptxMime =
    'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const preamble =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${pptxMime}\r\n\r\n`;
  const epilogue = `\r\n--${boundary}--`;

  const body = new Blob([preamble, pptxBlob, epilogue], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const res = await driveFetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,webViewLink`,
    token,
    {
      method: 'POST',
      body,
    }
  );
  const data = (await res.json()) as { id: string; webViewLink?: string };
  const webViewLink =
    data.webViewLink || `https://docs.google.com/presentation/d/${data.id}/edit`;
  await invoke('open_external_url', { url: webViewLink });
  return { id: data.id, webViewLink };
}

export interface DriveTeamMember {
  id: string;
  emailAddress?: string;
  displayName?: string;
  role: string;
  type?: string;
}

export async function createDesktopTeamFolder(
  folderName: string
): Promise<{ id: string; name: string; shareUrl: string }> {
  const token = await authorizeDesktopDrive();
  const cleanName = folderName.trim() || 'NoteSync-Team';
  const id = await ensureFolder(token, cleanName);
  const shareUrl = `https://drive.google.com/drive/folders/${id}`;
  setDesktopTeamFolderSetting(shareUrl, cleanName);
  return { id, name: cleanName, shareUrl };
}

export interface SharedTeamFolder {
  id: string;
  name: string;
  ownerName?: string;
  shareUrl: string;
}

export async function listDesktopSharedTeamFolders(): Promise<SharedTeamFolder[]> {
  const token = await authorizeDesktopDrive();
  const q = `sharedWithMe = true and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,owners(displayName,emailAddress))&pageSize=30&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token
  );
  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      owners?: Array<{ displayName?: string; emailAddress?: string }>;
    }>;
  };
  return (data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    ownerName: f.owners?.[0]?.displayName || f.owners?.[0]?.emailAddress,
    shareUrl: `https://drive.google.com/drive/folders/${f.id}`,
  }));
}

async function resolveFolderIdForTeam(token: string, folderInput?: string): Promise<string> {
  const raw = (folderInput ?? getDesktopTeamFolderSetting()).trim();
  if (!raw) return ensureFolder(token, 'NoteSync');
  const direct = extractDriveFolderId(raw);
  if (direct) return direct;
  return ensureFolder(token, raw);
}

export async function listDesktopTeamMembers(
  folderInput?: string
): Promise<{ folderId: string; shareUrl: string; members: DriveTeamMember[] }> {
  const token = await authorizeDesktopDrive();
  const folderId = await resolveFolderIdForTeam(token, folderInput);
  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}/permissions?fields=permissions(id,emailAddress,displayName,role,type)&supportsAllDrives=true`,
    token
  );
  const data = (await res.json()) as { permissions?: DriveTeamMember[] };
  return {
    folderId,
    shareUrl: `https://drive.google.com/drive/folders/${folderId}`,
    members: (data.permissions || []).filter((p) => p.type === 'user' || p.emailAddress),
  };
}

export async function inviteDesktopTeamMember(
  email: string,
  role: 'writer' | 'reader' = 'writer',
  folderInput?: string
): Promise<DriveTeamMember> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please enter a valid Gmail / Google account email');
  }
  const token = await authorizeDesktopDrive();
  const folderId = await resolveFolderIdForTeam(token, folderInput);
  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}/permissions?sendNotificationEmail=true&supportsAllDrives=true&fields=id,emailAddress,displayName,role,type`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'user',
        role,
        emailAddress: cleanEmail,
      }),
    }
  );
  return (await res.json()) as DriveTeamMember;
}

export async function removeDesktopTeamMember(
  permissionId: string,
  folderInput?: string
): Promise<void> {
  const token = await authorizeDesktopDrive();
  const folderId = await resolveFolderIdForTeam(token, folderInput);
  await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`,
    token,
    { method: 'DELETE' }
  );
}
