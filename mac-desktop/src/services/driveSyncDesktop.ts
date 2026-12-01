import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { SessionDetail, SessionSummary } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_CLIENT_ID =
  '681528401198-9cg693hs9ojgn8m1i0daj54j5pgmu0bu.apps.googleusercontent.com';

const TOKEN_STORAGE_KEY = 'notesync_desktop_drive_token';
const TOKEN_EXP_STORAGE_KEY = 'notesync_desktop_drive_token_exp';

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

export async function syncDesktopWithGoogleDrive(
  watchFolder: string,
  localSessions: SessionSummary[],
  onProgress?: (msg: string) => void
): Promise<{ pulled: number; pushed: number }> {
  const token = await authorizeDesktopDrive();

  onProgress?.('Locating Google Drive /NoteSync...');
  const noteSyncRootId = await ensureFolder(token, 'NoteSync');

  const remoteFolders = await listChildFolders(token, noteSyncRootId);
  const localByFolder = new Map(localSessions.map((s) => [s.folder_name, s]));
  const localById = new Map(localSessions.map((s) => [s.session_id, s]));
  const remoteUpdatedMap = new Map<string, string>();
  const remoteFolderById = new Map<string, { id: string; folderName: string }>();

  let pulled = 0;
  let pushed = 0;

  // 1. Pull remote sessions & missing/newer images from Drive to Mac (dedup by session_id)
  for (const rf of remoteFolders) {
    onProgress?.(`Checking ${rf.name}...`);
    const remoteFiles = await listFilesInFolder(token, rf.id);
    const jsonFile = remoteFiles.find((f) => f.name === 'session.json');
    if (!jsonFile) continue;

    const remoteJsonBytes = await downloadFileBytes(token, jsonFile.id);
    const remoteText = new TextDecoder().decode(remoteJsonBytes);
    const remoteJson = JSON.parse(remoteText) as { session_id?: string; updated_at?: string };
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
    const shouldPullJson = !localMatch || remoteUpdated > (localMatch.updated_at || '');

    if (shouldPullJson) {
      await invoke('write_session_file_bytes', {
        rootPath: watchFolder,
        folderName: targetFolderName,
        fileName: 'session.json',
        bytes: Array.from(remoteJsonBytes),
      });
      pulled++;

      // Download images from Drive folder when remote is newer or local is missing
      for (const f of remoteFiles) {
        if (f.name.endsWith('.png') || f.name.endsWith('.jpg') || f.name.endsWith('.jpeg')) {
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
      }
    }

    const sessionJsonBytes = await invoke<number[]>('read_file_bytes', {
      filePath: `${ls.session_path}/session.json`,
    });
    await uploadMultipart(token, {
      name: 'session.json',
      mimeType: 'application/json',
      bytes: new Uint8Array(sessionJsonBytes),
      folderId: remoteFolderId,
      existingFileId: remoteFileMap.get('session.json'),
    });
    pushed++;
  }

  return { pulled, pushed };
}

export async function exportReportToGoogleDocs(
  docxBlob: Blob,
  title: string,
  openInExternalBrowser = true
): Promise<{ id: string; webViewLink: string }> {
  const token = await authorizeDesktopDrive();
  const noteSyncRootId = await ensureFolder(token, 'NoteSync');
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
  const noteSyncRootId = await ensureFolder(token, 'NoteSync');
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
