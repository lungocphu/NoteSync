import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { App as CapApp } from '@capacitor/app';
import { buildSessionJson, db } from '../db';
import type { LocalSession, SessionJson } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const TEAM_FOLDER_STORAGE_KEY = 'notesync_team_folder';
const TEAM_FOLDER_NAME_STORAGE_KEY = 'notesync_team_folder_name';
const CLIENT_ID_STORAGE_KEY = 'linelog_google_client_id';
const ANDROID_CLIENT_ID_STORAGE_KEY = 'linelog_google_android_client_id';
const IOS_CLIENT_ID_STORAGE_KEY = 'linelog_google_ios_client_id';
const REFRESH_TOKEN_KEY = 'linelog_google_refresh_token';
const ANDROID_REDIRECT_URI = 'com.notesync.mobile:/oauth2redirect';

const PROBE_TIMEOUT_MS = 4_000;
const TOKEN_REFRESH_TIMEOUT_MS = 8_000;
const DRIVE_JSON_TIMEOUT_MS = 15_000;
const DRIVE_UPLOAD_TIMEOUT_MS = 60_000;

export class SyncCancelledError extends Error {
  constructor(message = 'Sync cancelled') {
    super(message);
    this.name = 'SyncCancelledError';
  }
}

export class OfflineError extends Error {
  constructor(message = 'Offline — saved locally, will sync later') {
    super(message);
    this.name = 'OfflineError';
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new SyncCancelledError();
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(new SyncCancelledError());
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('TIMEOUT'));
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (externalSignal?.aborted || err instanceof SyncCancelledError) {
      throw new SyncCancelledError();
    }
    if (timedOut) {
      throw new Error('Sync timed out — will retry later');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function isVeryWeakConnection(): boolean {
  const nav = navigator as Navigator & {
    connection?: { effectiveType?: string; downlink?: number; rtt?: number };
  };
  const conn = nav.connection;
  if (!conn) return false;
  if (conn.effectiveType === 'slow-2g') return true;
  if (conn.effectiveType === '2g' && (conn.downlink === undefined || conn.downlink < 0.25)) {
    return true;
  }
  if (typeof conn.rtt === 'number' && conn.rtt > 2500) return true;
  return false;
}

export async function probeNetworkConnectivity(
  signal?: AbortSignal,
  strictWeakCheck = true
): Promise<void> {
  if (!navigator.onLine) {
    throw new OfflineError();
  }
  if (strictWeakCheck && isVeryWeakConnection()) {
    throw new OfflineError('Weak internet — pending sync until connection improves');
  }
  try {
    // Lightweight probe to Google Drive API; any HTTP response (even 401) proves connectivity
    await fetchWithTimeout(
      `${DRIVE_API}/about?fields=user`,
      { method: 'GET', cache: 'no-store' },
      PROBE_TIMEOUT_MS,
      signal
    );
  } catch (err) {
    if (err instanceof SyncCancelledError) {
      throw err;
    }
    throw new OfflineError('Weak or unreachable internet — pending sync');
  }
}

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

const DEFAULT_WEB_CLIENT_ID =
  '681528401198-9cg693hs9ojgn8m1i0daj54j5pgmu0bu.apps.googleusercontent.com';

export function getGoogleClientId(): string {
  const stored = localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim();
  if (stored) return stored;
  return (
    (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ||
    DEFAULT_WEB_CLIENT_ID
  );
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

export function hasStoredGoogleAuth(): boolean {
  return hasValidAccessToken() || Boolean(localStorage.getItem(REFRESH_TOKEN_KEY));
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

async function refreshNativeAccessToken(
  androidClientId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;
  const body = new URLSearchParams({
    client_id: androidClientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const res = await fetchWithTimeout(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    TOKEN_REFRESH_TIMEOUT_MS,
    signal
  );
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

async function requestNativeAndroidAccessToken(signal?: AbortSignal): Promise<string> {
  const androidClientId = getGoogleAndroidClientId();
  if (!androidClientId) {
    throw new Error(
      'Missing Android OAuth Client ID. Open Settings to paste your Google Android Client ID.'
    );
  }

  const refreshed = await refreshNativeAccessToken(androidClientId, signal);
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

  const tokenRes = await fetchWithTimeout(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    },
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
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

export function requestGoogleAccessToken(
  interactive = true,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    return Promise.reject(new SyncCancelledError());
  }
  if (hasValidAccessToken() && cachedAccessToken) {
    return Promise.resolve(cachedAccessToken);
  }

  if (Capacitor.isNativePlatform()) {
    return requestNativeAndroidAccessToken(signal);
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

async function driveFetch(
  url: string,
  token: string,
  init: RequestInit = {},
  timeoutMs = DRIVE_JSON_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetchWithTimeout(url, { ...init, headers }, timeoutMs, signal);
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
  parentId?: string,
  signal?: AbortSignal
): Promise<string | null> {
  const parentClause = parentId ? ` and '${escapeDriveQuery(parentId)}' in parents` : ` and 'root' in parents`;
  const q = `name = '${escapeDriveQuery(
    name
  )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parentClause}`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files?.[0]?.id ?? null;
}

async function ensureFolder(
  token: string,
  name: string,
  parentId?: string,
  signal?: AbortSignal
): Promise<string> {
  const existing = await findFolder(token, name, parentId, signal);
  if (existing) return existing;

  const metadata: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const res = await driveFetch(
    `${DRIVE_API}/files?fields=id`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata),
    },
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
  const created = (await res.json()) as { id: string };
  return created.id;
}

async function listChildFolders(
  token: string,
  parentId: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; name: string }>> {
  const q = `'${escapeDriveQuery(
    parentId
  )}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=100`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files ?? [];
}

async function listFilesInFolder(
  token: string,
  folderId: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; name: string }>> {
  const q = `'${escapeDriveQuery(folderId)}' in parents and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=100`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files ?? [];
}

async function downloadFileBlob(
  token: string,
  fileId: string,
  signal?: AbortSignal
): Promise<Blob> {
  const res = await driveFetch(
    `${DRIVE_API}/files/${fileId}?alt=media`,
    token,
    {},
    DRIVE_UPLOAD_TIMEOUT_MS,
    signal
  );
  return res.blob();
}

async function findFileInFolder(
  token: string,
  fileName: string,
  folderId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const q = `name = '${escapeDriveQuery(fileName)}' and '${escapeDriveQuery(
    folderId
  )}' in parents and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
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
  },
  signal?: AbortSignal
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

  const res = await driveFetch(
    url,
    token,
    {
      method: opts.existingFileId ? 'PATCH' : 'POST',
      body: multipartBody,
    },
    DRIVE_UPLOAD_TIMEOUT_MS,
    signal
  );
  const data = (await res.json()) as { id: string };
  return data.id;
}

function mergeSessionJson(
  local: LocalSession,
  remote: SessionJson
): { merged: LocalSession; hasRemoteAdditions: boolean; deletedSet: Set<string> } {
  const deletedIds = Array.from(
    new Set([...(local.deleted_ids || []), ...(remote.deleted_ids || [])])
  );
  const deletedSet = new Set(deletedIds);

  const remoteById = new Map(remote.entries.map((e) => [e.id, e]));
  const localById = new Map(local.entries.map((e) => [e.id, e]));
  const remoteIsNewer = (remote.updated_at || '') > (local.updated_at || '');

  const mergedEntries: LocalSession['entries'] = [];
  let hasRemoteAdditions = false;

  for (const le of local.entries) {
    if (deletedSet.has(le.id)) continue;
    const re = remoteById.get(le.id);
    if (re) {
      let pickRemote = remoteIsNewer;
      if (le.updated_at && re.updated_at) {
        pickRemote = re.updated_at > le.updated_at;
      } else if (le.sync_status === 'pending' && re.sync_status === 'synced') {
        pickRemote = false;
      }
      if (pickRemote) {
        mergedEntries.push({ ...re, sync_status: 'synced' as const });
        hasRemoteAdditions = true;
      } else {
        mergedEntries.push(le);
      }
    } else {
      mergedEntries.push(le);
    }
  }

  for (const re of remote.entries) {
    if (deletedSet.has(re.id) || localById.has(re.id)) continue;
    mergedEntries.push({ ...re, sync_status: 'synced' as const });
    hasRemoteAdditions = true;
  }

  const metaSource = remoteIsNewer ? remote : local;
  const maxUpdatedAt = remoteIsNewer ? remote.updated_at : local.updated_at;

  const merged: LocalSession = {
    ...local,
    title: metaSource.title,
    tags: metaSource.tags,
    topic: metaSource.topic,
    pinned: metaSource.pinned,
    updated_at: maxUpdatedAt,
    ...(deletedIds.length > 0 ? { deleted_ids: deletedIds } : { deleted_ids: undefined }),
    entries: mergedEntries,
  };

  return { merged, hasRemoteAdditions, deletedSet };
}

async function cleanupDeletedImages(
  sessionId: string,
  entries: LocalSession['entries'],
  deletedSet: Set<string>
): Promise<void> {
  if (deletedSet.size === 0) return;
  const localImgs = await db.images.where('session_id').equals(sessionId).toArray();
  const activeImageFiles = new Set(
    entries.filter((e) => e.type === 'image_note').map((e) => e.image_file)
  );
  for (const img of localImgs) {
    if (!activeImageFiles.has(img.image_file)) {
      const entryIdFromFile = img.image_file.replace(/_annot\.png$/i, '');
      if (deletedSet.has(entryIdFromFile)) {
        await db.images.delete(img.key);
      }
    }
  }
}

async function uploadSessionPending(
  token: string,
  noteSyncRootId: string,
  session: LocalSession,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
): Promise<LocalSession> {
  const hasPendingLocal =
    !session.drive_json_file_id ||
    session.entries.some((e) => e.sync_status !== 'synced') ||
    (session.deleted_ids && session.deleted_ids.length > 0);

  if (!hasPendingLocal) return session;

  const sessionFolderId =
    session.drive_folder_id ||
    (await ensureFolder(token, session.folder_name, noteSyncRootId, signal));

  // Upload any unsynced image blobs
  const updatedEntries = [...session.entries];
  for (let i = 0; i < updatedEntries.length; i++) {
    if (signal?.aborted) throw new SyncCancelledError();
    const entry = updatedEntries[i];
    if (entry.type === 'image_note' && entry.sync_status !== 'synced') {
      const imgKey = `${session.session_id}::${entry.image_file}`;
      const imgRecord = await db.images.get(imgKey);
      if (imgRecord) {
        onProgress?.(`Uploading ${entry.image_file}...`);
        const existingId =
          imgRecord.drive_file_id ||
          (await findFileInFolder(token, entry.image_file, sessionFolderId, signal));
        const fileId = await uploadMultipartFile(
          token,
          {
            name: entry.image_file,
            mimeType: 'image/png',
            blob: imgRecord.blob,
            folderId: sessionFolderId,
            existingFileId: existingId,
          },
          signal
        );
        await db.images.update(imgKey, {
          sync_status: 'synced',
          drive_file_id: fileId,
        });
      }
      updatedEntries[i] = { ...entry, sync_status: 'synced' };
    } else if (entry.type === 'video_note' && entry.video_file && entry.sync_status !== 'synced') {
      const vidKey = `${session.session_id}::${entry.video_file}`;
      const vidRecord = await db.images.get(vidKey);
      if (vidRecord) {
        onProgress?.(`Uploading ${entry.video_file}...`);
        const existingId =
          vidRecord.drive_file_id ||
          (await findFileInFolder(token, entry.video_file, sessionFolderId, signal));
        const fileId = await uploadMultipartFile(
          token,
          {
            name: entry.video_file,
            mimeType: entry.mime_type || vidRecord.blob.type || 'video/mp4',
            blob: vidRecord.blob,
            folderId: sessionFolderId,
            existingFileId: existingId,
          },
          signal
        );
        await db.images.update(vidKey, {
          sync_status: 'synced',
          drive_file_id: fileId,
        });
      }
      updatedEntries[i] = { ...entry, sync_status: 'synced' };
    } else if (entry.sync_status !== 'synced') {
      updatedEntries[i] = { ...entry, sync_status: 'synced' };
    }
  }

  let syncedSession: LocalSession = {
    ...session,
    drive_folder_id: sessionFolderId,
    entries: updatedEntries,
  };

  onProgress?.(`Uploading ${session.title}...`);
  const existingJsonId =
    syncedSession.drive_json_file_id ||
    (await findFileInFolder(token, 'session.json', sessionFolderId, signal));

  // Merge with remote session.json before overwriting so concurrent offline edits aren't lost
  if (existingJsonId) {
    try {
      const remoteText = await (await downloadFileBlob(token, existingJsonId, signal)).text();
      const remoteJson = JSON.parse(remoteText) as SessionJson;
      const { merged, hasRemoteAdditions, deletedSet } = mergeSessionJson(syncedSession, remoteJson);
      syncedSession = merged;
      await cleanupDeletedImages(syncedSession.session_id, syncedSession.entries, deletedSet);

      if (hasRemoteAdditions) {
        const remoteFiles = await listFilesInFolder(token, sessionFolderId, signal);
        for (const entry of syncedSession.entries) {
          const mediaFile =
            entry.type === 'image_note'
              ? entry.image_file
              : entry.type === 'video_note'
                ? entry.video_file
                : undefined;
          if (mediaFile) {
            const imgKey = `${syncedSession.session_id}::${mediaFile}`;
            const existingImg = await db.images.get(imgKey);
            if (!existingImg) {
              const remoteImg = remoteFiles.find((f) => f.name === mediaFile);
              if (remoteImg) {
                const blob = await downloadFileBlob(token, remoteImg.id, signal);
                await db.images.put({
                  key: imgKey,
                  session_id: syncedSession.session_id,
                  image_file: mediaFile,
                  blob,
                  sync_status: 'synced',
                  drive_file_id: remoteImg.id,
                });
              }
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof SyncCancelledError) throw err;
      // If remote parse fails, proceed with local upload
    }
  }

  const jsonBlob = new Blob([JSON.stringify(buildSessionJson(syncedSession), null, 2)], {
    type: 'application/json',
  });
  const jsonFileId = await uploadMultipartFile(
    token,
    {
      name: 'session.json',
      mimeType: 'application/json',
      blob: jsonBlob,
      folderId: sessionFolderId,
      existingFileId: existingJsonId,
    },
    signal
  );

  syncedSession.drive_json_file_id = jsonFileId;
  await db.sessions.put(syncedSession);
  return syncedSession;
}

async function pullUpdatesFromDrive(
  token: string,
  noteSyncRootId: string,
  teamLabel?: string,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
): Promise<void> {
  onProgress?.('Checking updates from Drive...');
  const remoteFolders = await listChildFolders(token, noteSyncRootId, signal);
  const localSessions = await db.sessions.toArray();
  const localByFolder = new Map(localSessions.map((s) => [s.folder_name, s]));
  const localById = new Map(localSessions.map((s) => [s.session_id, s]));

  for (const rf of remoteFolders) {
    if (rf.name.startsWith('_')) continue;
    if (signal?.aborted) throw new SyncCancelledError();
    const files = await listFilesInFolder(token, rf.id, signal);
    const remoteJsonFile = files.find((f) => f.name === 'session.json');
    if (!remoteJsonFile) continue;

    const jsonText = await (await downloadFileBlob(token, remoteJsonFile.id, signal)).text();
    const remoteJson = JSON.parse(jsonText) as SessionJson;
    const localMatch = localById.get(remoteJson.session_id) || localByFolder.get(rf.name);

    if (!localMatch) {
      onProgress?.(`Downloading ${remoteJson.title}...`);
      const deletedSet = new Set(remoteJson.deleted_ids || []);
      const normalizedEntries = remoteJson.entries
        .filter((e) => !deletedSet.has(e.id))
        .map((e) => ({
          ...e,
          sync_status: 'synced' as const,
        }));

      for (const entry of normalizedEntries) {
        const mediaFile =
          entry.type === 'image_note'
            ? entry.image_file
            : entry.type === 'video_note'
              ? entry.video_file
              : undefined;
        if (mediaFile) {
          const remoteImg = files.find((f) => f.name === mediaFile);
          if (remoteImg) {
            const blob = await downloadFileBlob(token, remoteImg.id, signal);
            await db.images.put({
              key: `${remoteJson.session_id}::${mediaFile}`,
              session_id: remoteJson.session_id,
              image_file: mediaFile,
              blob,
              sync_status: 'synced',
              drive_file_id: remoteImg.id,
            });
          }
        }
      }

      await db.sessions.put({
        ...remoteJson,
        ...(teamLabel ? { shared_team: remoteJson.shared_team || teamLabel } : {}),
        entries: normalizedEntries,
        folder_name: rf.name,
        drive_folder_id: rf.id,
        drive_json_file_id: remoteJsonFile.id,
      });
      continue;
    }

    const remoteDiffers =
      (remoteJson.updated_at || '') !== (localMatch.updated_at || '') ||
      remoteJson.entries.length !== localMatch.entries.length ||
      (remoteJson.deleted_ids?.length || 0) !== (localMatch.deleted_ids?.length || 0);

    if (!remoteDiffers) continue;

    onProgress?.(`Merging ${remoteJson.title}...`);
    const { merged, deletedSet } = mergeSessionJson(localMatch, remoteJson);
    await cleanupDeletedImages(localMatch.session_id, merged.entries, deletedSet);

    for (const entry of merged.entries) {
      const mediaFile =
        entry.type === 'image_note'
          ? entry.image_file
          : entry.type === 'video_note'
            ? entry.video_file
            : undefined;
      if (mediaFile) {
        const imgKey = `${localMatch.session_id}::${mediaFile}`;
        const existingImg = await db.images.get(imgKey);
        if (!existingImg) {
          const remoteImg = files.find((f) => f.name === mediaFile);
          if (remoteImg) {
            const blob = await downloadFileBlob(token, remoteImg.id, signal);
            await db.images.put({
              key: imgKey,
              session_id: localMatch.session_id,
              image_file: mediaFile,
              blob,
              sync_status: 'synced',
              drive_file_id: remoteImg.id,
            });
          }
        }
      }
    }

    await db.sessions.put({
      ...merged,
      ...(teamLabel ? { shared_team: merged.shared_team || remoteJson.shared_team || teamLabel } : {}),
      folder_name: localMatch.folder_name || rf.name,
      drive_folder_id: rf.id,
      drive_json_file_id: remoteJsonFile.id,
    });
  }
}

export function getTeamFolderSetting(): string {
  return (localStorage.getItem(TEAM_FOLDER_STORAGE_KEY) || '').trim();
}

export function getTeamFolderDisplayName(): string {
  const setting = getTeamFolderSetting();
  if (!setting) return '';
  const savedName = (localStorage.getItem(TEAM_FOLDER_NAME_STORAGE_KEY) || '').trim();
  if (savedName) return savedName;
  if (extractDriveFolderId(setting)) return 'Team';
  return setting;
}

export function setTeamFolderSetting(value: string, displayName?: string): void {
  const trimmed = value.trim();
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

async function resolveSyncRootFolder(
  token: string,
  signal?: AbortSignal
): Promise<{ id: string; label: string; teamLabel?: string }> {
  const setting = getTeamFolderSetting();
  if (!setting) {
    const id = await ensureFolder(token, 'NoteSync', undefined, signal);
    return { id, label: '/NoteSync' };
  }
  const directId = extractDriveFolderId(setting);
  if (directId) {
    return { id: directId, label: getTeamFolderDisplayName() || 'Team', teamLabel: getTeamFolderDisplayName() || 'Team' };
  }
  const id = await ensureFolder(token, setting, undefined, signal);
  return { id, label: `/${setting}`, teamLabel: setting };
}

export async function syncSessionToDrive(
  session: LocalSession,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  options?: { skipPull?: boolean; interactiveAuth?: boolean }
): Promise<LocalSession> {
  await probeNetworkConnectivity(signal, !options?.interactiveAuth);

  const token = await requestGoogleAccessToken(options?.interactiveAuth ?? true, signal);

  onProgress?.('Locating Google Drive sync folder...');
  const { id: noteSyncRootId, teamLabel } = await resolveSyncRootFolder(token, signal);

  // Step 1: Upload active session (in Team mode, only upload if note is marked shared_team)
  const canUploadActive = !teamLabel || Boolean(session.shared_team);
  const syncedSession = canUploadActive
    ? await uploadSessionPending(token, noteSyncRootId, session, onProgress, signal)
    : session;

  // Step 2: Upload any other sessions that have pending entries or deletions
  const allSessions = await db.sessions.toArray();
  for (const other of allSessions) {
    if (other.session_id === syncedSession.session_id) continue;
    if (teamLabel && !other.shared_team) continue;
    const otherPending =
      !other.drive_json_file_id ||
      other.entries.some((e) => e.sync_status !== 'synced') ||
      (other.deleted_ids && other.deleted_ids.length > 0);
    if (otherPending) {
      await uploadSessionPending(token, noteSyncRootId, other, onProgress, signal);
    }
  }

  // Step 3: Pull updates from Drive after uploads finish so slow pulls never block uploads
  if (!options?.skipPull) {
    try {
      await pullUpdatesFromDrive(token, noteSyncRootId, teamLabel, onProgress, signal);
    } catch (err) {
      if (err instanceof SyncCancelledError) throw err;
      // Non-fatal if uploads already succeeded; rethrow so caller can show warning
      throw err;
    }
  }

  return (await db.sessions.get(syncedSession.session_id)) || syncedSession;
}

export interface DriveTeamMember {
  id: string;
  emailAddress?: string;
  displayName?: string;
  role: string;
  type?: string;
}

export async function createTeamDriveFolder(
  folderName: string
): Promise<{ id: string; name: string; shareUrl: string }> {
  const token = await requestGoogleAccessToken(true);
  const cleanName = folderName.trim() || 'NoteSync-Team';
  const id = await ensureFolder(token, cleanName);
  const shareUrl = `https://drive.google.com/drive/folders/${id}`;
  setTeamFolderSetting(shareUrl, cleanName);
  return { id, name: cleanName, shareUrl };
}

export interface SharedTeamFolder {
  id: string;
  name: string;
  ownerName?: string;
  shareUrl: string;
}

export async function listSharedTeamFolders(): Promise<SharedTeamFolder[]> {
  const token = await requestGoogleAccessToken(true);
  const q = `sharedWithMe = true and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,owners(displayName,emailAddress))&pageSize=30&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
    DRIVE_JSON_TIMEOUT_MS
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to list shared folders (${res.status}): ${errText || res.statusText}`);
  }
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
  const raw = (folderInput ?? getTeamFolderSetting()).trim();
  if (!raw) return ensureFolder(token, 'NoteSync');
  const direct = extractDriveFolderId(raw);
  if (direct) return direct;
  return ensureFolder(token, raw);
}

export async function listTeamDriveMembers(
  folderInput?: string
): Promise<{ folderId: string; shareUrl: string; members: DriveTeamMember[] }> {
  const token = await requestGoogleAccessToken(true);
  const folderId = await resolveFolderIdForTeam(token, folderInput);
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}/permissions?fields=permissions(id,emailAddress,displayName,role,type)&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
    DRIVE_JSON_TIMEOUT_MS
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to load members (${res.status}): ${errText || res.statusText}`);
  }
  const data = (await res.json()) as { permissions?: DriveTeamMember[] };
  return {
    folderId,
    shareUrl: `https://drive.google.com/drive/folders/${folderId}`,
    members: (data.permissions || []).filter((p) => p.type === 'user' || p.emailAddress),
  };
}

export async function inviteTeamDriveMember(
  email: string,
  role: 'writer' | 'reader' = 'writer',
  folderInput?: string
): Promise<DriveTeamMember> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please enter a valid Gmail / Google account email');
  }
  const token = await requestGoogleAccessToken(true);
  const folderId = await resolveFolderIdForTeam(token, folderInput);
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}/permissions?sendNotificationEmail=true&supportsAllDrives=true&fields=id,emailAddress,displayName,role,type`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'user',
        role,
        emailAddress: cleanEmail,
      }),
    },
    DRIVE_JSON_TIMEOUT_MS
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to add member (${res.status}): ${errText || res.statusText}`);
  }
  return (await res.json()) as DriveTeamMember;
}

export async function removeTeamDriveMember(
  permissionId: string,
  folderInput?: string
): Promise<void> {
  const token = await requestGoogleAccessToken(true);
  const folderId = await resolveFolderIdForTeam(token, folderInput);
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    },
    DRIVE_JSON_TIMEOUT_MS
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to remove member (${res.status}): ${errText || res.statusText}`);
  }
}
