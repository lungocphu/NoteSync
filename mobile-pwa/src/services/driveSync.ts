import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { App as CapApp } from '@capacitor/app';
import { buildSessionJson, db } from '../db';
import type { LocalSession, SessionJson } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const CLIENT_ID_STORAGE_KEY = 'linelog_google_client_id';
const ANDROID_CLIENT_ID_STORAGE_KEY = 'linelog_google_android_client_id';
const IOS_CLIENT_ID_STORAGE_KEY = 'linelog_google_ios_client_id';
const REFRESH_TOKEN_KEY = 'linelog_google_refresh_token';
const ANDROID_REDIRECT_URI = 'com.notesync.mobile:/oauth2redirect';

function getNativeRedirectUri(clientId: string): string {
  if (Capacitor.getPlatform() === 'ios') {
    const prefix = clientId.replace(/\.apps\.googleusercontent\.com$/i, '');
    return `com.googleusercontent.apps.${prefix}:/oauth2redirect`;
  }
  return ANDROID_REDIRECT_URI;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: TokenResponse) => void;
          }) => TokenClient;
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
}

let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

export function getGoogleClientId(): string {
  const stored = localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim();
  if (stored) return stored;
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';
}

export function setGoogleClientId(clientId: string): void {
  const trimmed = clientId.trim();
  if (trimmed) {
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, trimmed);
  } else {
    localStorage.removeItem(CLIENT_ID_STORAGE_KEY);
  }
}

export function getGoogleAndroidClientId(): string {
  if (Capacitor.getPlatform() === 'ios') {
    const iosStored = localStorage.getItem(IOS_CLIENT_ID_STORAGE_KEY)?.trim();
    if (iosStored) return iosStored;
    const iosEnv = (import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID as string | undefined)?.trim();
    if (iosEnv) return iosEnv;
  }
  const stored = localStorage.getItem(ANDROID_CLIENT_ID_STORAGE_KEY)?.trim();
  if (stored) return stored;
  return (import.meta.env.VITE_GOOGLE_ANDROID_CLIENT_ID as string | undefined)?.trim() || '';
}

export function setGoogleAndroidClientId(clientId: string): void {
  const trimmed = clientId.trim();
  const key =
    Capacitor.getPlatform() === 'ios' ? IOS_CLIENT_ID_STORAGE_KEY : ANDROID_CLIENT_ID_STORAGE_KEY;
  if (trimmed) {
    localStorage.setItem(key, trimmed);
  } else {
    localStorage.removeItem(key);
  }
}

export function hasValidAccessToken(): boolean {
  return Boolean(cachedAccessToken && Date.now() < tokenExpiresAt - 30_000);
}

export function signOutGoogle(): void {
  if (cachedAccessToken && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(cachedAccessToken, () => {});
  }
  cachedAccessToken = null;
  tokenExpiresAt = 0;
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(48);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlEncode(randomBytes);
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

async function refreshNativeAccessToken(androidClientId: string): Promise<string | null> {
  const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;
  const body = new URLSearchParams({
    client_id: androidClientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    return null;
  }
  const data = (await res.json()) as TokenResponse;
  if (!data.access_token) return null;
  cachedAccessToken = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
  return data.access_token;
}

async function requestNativeAndroidAccessToken(): Promise<string> {
  const androidClientId = getGoogleAndroidClientId();
  if (!androidClientId) {
    throw new Error(
      'Missing Android OAuth Client ID. Open Settings to paste your Google Android Client ID.'
    );
  }

  const refreshed = await refreshNativeAccessToken(androidClientId);
  if (refreshed) return refreshed;

  const redirectUri = getNativeRedirectUri(androidClientId);
  const { verifier, challenge } = await generatePkcePair();
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', androidClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', DRIVE_SCOPE);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');

  const code = await new Promise<string>((resolve, reject) => {
    let settled = false;
    let handlePromise: Promise<{ remove: () => Promise<void> }> | null = null;

    const cleanup = () => {
      void Browser.close().catch(() => {});
      void handlePromise?.then((h) => h.remove()).catch(() => {});
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Google Sign-In timed out.'));
      }
    }, 120_000);

    handlePromise = CapApp.addListener('appUrlOpen', (event) => {
      if (!event.url.startsWith(redirectUri)) return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();

      const parsed = new URL(event.url);
      const err = parsed.searchParams.get('error');
      const authCode = parsed.searchParams.get('code');
      if (err || !authCode) {
        reject(new Error(err || 'Authorization code missing'));
        return;
      }
      resolve(authCode);
    });

    void Browser.open({ url: authUrl.toString() }).catch((err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(err);
      }
    });
  });

  const tokenBody = new URLSearchParams({
    client_id: androidClientId,
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString(),
  });
  const tokenData = (await tokenRes.json()) as TokenResponse;
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
  }

  cachedAccessToken = tokenData.access_token;
  tokenExpiresAt = Date.now() + (tokenData.expires_in ?? 3600) * 1000;
  if (tokenData.refresh_token) {
    localStorage.setItem(REFRESH_TOKEN_KEY, tokenData.refresh_token);
  }
  return tokenData.access_token;
}

export function requestGoogleAccessToken(interactive = true): Promise<string> {
  if (hasValidAccessToken() && cachedAccessToken) {
    return Promise.resolve(cachedAccessToken);
  }

  if (Capacitor.isNativePlatform()) {
    return requestNativeAndroidAccessToken();
  }

  const clientId = getGoogleClientId();
  if (!clientId || clientId.startsWith('your-google-oauth')) {
    return Promise.reject(
      new Error('Missing Google OAuth Client ID. Open Settings to paste your Client ID.')
    );
  }

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    return Promise.reject(
      new Error('Google Identity Services script is not loaded yet. Check your internet connection.')
    );
  }

  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (resp: TokenResponse) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'OAuth sign-in failed'));
          return;
        }
        cachedAccessToken = resp.access_token;
        tokenExpiresAt = Date.now() + (resp.expires_in ?? 3600) * 1000;
        resolve(resp.access_token);
      },
    });
    client.requestAccessToken({ prompt: interactive ? 'consent' : '' });
  });
}

async function driveFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    cachedAccessToken = null;
    tokenExpiresAt = 0;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Drive API ${res.status}: ${body || res.statusText}`);
  }
  return res;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findFolder(
  token: string,
  name: string,
  parentId?: string
): Promise<string | null> {
  const parentClause = parentId ? ` and '${escapeDriveQuery(parentId)}' in parents` : ` and 'root' in parents`;
  const q = `name = '${escapeDriveQuery(
    name
  )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parentClause}`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`;
  const res = await driveFetch(url, token);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files?.[0]?.id ?? null;
}

async function ensureFolder(token: string, name: string, parentId?: string): Promise<string> {
  const existing = await findFolder(token, name, parentId);
  if (existing) return existing;

  const metadata: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const res = await driveFetch(`${DRIVE_API}/files?fields=id`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata),
  });
  const created = (await res.json()) as { id: string };
  return created.id;
}

async function listChildFolders(
  token: string,
  parentId: string
): Promise<Array<{ id: string; name: string }>> {
  const q = `'${escapeDriveQuery(
    parentId
  )}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=100`;
  const res = await driveFetch(url, token);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files ?? [];
}

async function listFilesInFolder(
  token: string,
  folderId: string
): Promise<Array<{ id: string; name: string }>> {
  const q = `'${escapeDriveQuery(folderId)}' in parents and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=100`;
  const res = await driveFetch(url, token);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files ?? [];
}

async function downloadFileBlob(token: string, fileId: string): Promise<Blob> {
  const res = await driveFetch(`${DRIVE_API}/files/${fileId}?alt=media`, token);
  return res.blob();
}

async function findFileInFolder(
  token: string,
  fileName: string,
  folderId: string
): Promise<string | null> {
  const q = `name = '${escapeDriveQuery(fileName)}' and '${escapeDriveQuery(
    folderId
  )}' in parents and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`;
  const res = await driveFetch(url, token);
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function uploadMultipartFile(
  token: string,
  opts: {
    name: string;
    mimeType: string;
    blob: Blob;
    folderId: string;
    existingFileId?: string | null;
  }
): Promise<string> {
  const boundary = `-------linelog_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata: Record<string, unknown> = {
    name: opts.name,
    mimeType: opts.mimeType,
  };
  if (!opts.existingFileId) {
    metadata.parents = [opts.folderId];
  }

  const preamble =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${opts.mimeType}\r\n\r\n`;
  const epilogue = `\r\n--${boundary}--`;

  const multipartBody = new Blob([preamble, opts.blob, epilogue], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const url = opts.existingFileId
    ? `${DRIVE_UPLOAD_API}/files/${opts.existingFileId}?uploadType=multipart&fields=id`
    : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id`;

  const res = await driveFetch(url, token, {
    method: opts.existingFileId ? 'PATCH' : 'POST',
    body: multipartBody,
  });
  const data = (await res.json()) as { id: string };
  return data.id;
}

export async function syncSessionToDrive(
  session: LocalSession,
  onProgress?: (msg: string) => void
): Promise<LocalSession> {
  if (!navigator.onLine) {
    throw new Error('Device is offline. Entries remain saved locally.');
  }

  const token = await requestGoogleAccessToken(true);

  onProgress?.('Locating Google Drive /NoteSync...');
  const noteSyncRootId = await ensureFolder(token, 'NoteSync');
  const hasPendingLocal =
    !session.drive_json_file_id || session.entries.some((e) => e.sync_status !== 'synced');

  let syncedSession: LocalSession = session;

  if (hasPendingLocal) {
    const sessionFolderId =
      session.drive_folder_id || (await ensureFolder(token, session.folder_name, noteSyncRootId));

    // Upload any unsynced image blobs
    const updatedEntries = [...session.entries];
    for (let i = 0; i < updatedEntries.length; i++) {
      const entry = updatedEntries[i];
      if (entry.type === 'image_note' && entry.sync_status !== 'synced') {
        const imgKey = `${session.session_id}::${entry.image_file}`;
        const imgRecord = await db.images.get(imgKey);
        if (imgRecord) {
          onProgress?.(`Uploading ${entry.image_file}...`);
          const existingId =
            imgRecord.drive_file_id ||
            (await findFileInFolder(token, entry.image_file, sessionFolderId));
          const fileId = await uploadMultipartFile(token, {
            name: entry.image_file,
            mimeType: 'image/png',
            blob: imgRecord.blob,
            folderId: sessionFolderId,
            existingFileId: existingId,
          });
          await db.images.update(imgKey, {
            sync_status: 'synced',
            drive_file_id: fileId,
          });
        }
        updatedEntries[i] = { ...entry, sync_status: 'synced' };
      } else if (entry.sync_status !== 'synced') {
        updatedEntries[i] = { ...entry, sync_status: 'synced' };
      }
    }

    // Build final session.json with all entries marked synced
    syncedSession = {
      ...session,
      drive_folder_id: sessionFolderId,
      entries: updatedEntries,
    };

    onProgress?.('Uploading session.json...');
    const existingJsonId =
      syncedSession.drive_json_file_id ||
      (await findFileInFolder(token, 'session.json', sessionFolderId));

    const jsonBlob = new Blob([JSON.stringify(buildSessionJson(syncedSession), null, 2)], {
      type: 'application/json',
    });
    const jsonFileId = await uploadMultipartFile(token, {
      name: 'session.json',
      mimeType: 'application/json',
      blob: jsonBlob,
      folderId: sessionFolderId,
      existingFileId: existingJsonId,
    });

    syncedSession.drive_json_file_id = jsonFileId;
    await db.sessions.put(syncedSession);
  }

  // Pull updates from Google Drive /NoteSync back to Android (e.g., cropped/new images or notes from Mac)
  onProgress?.('Checking updates from Drive...');
  const remoteFolders = await listChildFolders(token, noteSyncRootId);
  const localSessions = await db.sessions.toArray();
  const localByFolder = new Map(localSessions.map((s) => [s.folder_name, s]));
  const localById = new Map(localSessions.map((s) => [s.session_id, s]));

  for (const rf of remoteFolders) {
    const files = await listFilesInFolder(token, rf.id);
    const remoteJsonFile = files.find((f) => f.name === 'session.json');
    if (!remoteJsonFile) continue;

    const jsonText = await (await downloadFileBlob(token, remoteJsonFile.id)).text();
    const remoteJson = JSON.parse(jsonText) as SessionJson;
    const localMatch = localById.get(remoteJson.session_id) || localByFolder.get(rf.name);

    const shouldPull =
      !localMatch || (remoteJson.updated_at || '') > (localMatch.updated_at || '');
    if (!shouldPull) continue;

    onProgress?.(`Downloading ${remoteJson.title}...`);
    const normalizedEntries = remoteJson.entries.map((e) => ({
      ...e,
      sync_status: 'synced' as const,
    }));

    for (const entry of normalizedEntries) {
      if (entry.type === 'image_note' && entry.image_file) {
        const remoteImg = files.find((f) => f.name === entry.image_file);
        if (remoteImg) {
          const blob = await downloadFileBlob(token, remoteImg.id);
          await db.images.put({
            key: `${remoteJson.session_id}::${entry.image_file}`,
            session_id: remoteJson.session_id,
            image_file: entry.image_file,
            blob,
            sync_status: 'synced',
            drive_file_id: remoteImg.id,
          });
        }
      }
    }

    await db.sessions.put({
      ...remoteJson,
      entries: normalizedEntries,
      folder_name: localMatch?.folder_name || rf.name,
      drive_folder_id: rf.id,
      drive_json_file_id: remoteJsonFile.id,
    });
  }

  return (await db.sessions.get(syncedSession.session_id)) || syncedSession;
}
