import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { SessionDetail, SessionSummary } from '../types';
import {
  DeepAnalysesStoreSchema,
  TopicNotebooksStoreSchema,
} from '../types/report';
import { uint8ArrayToBase64 } from '../utils/base64';
import {
  mergeDeepAnalysesStores,
  mergeTopicNotebooksStores,
} from './reportStorage';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_CLIENT_ID =
  '681528401198-9cg693hs9ojgn8m1i0daj54j5pgmu0bu.apps.googleusercontent.com';

const TOKEN_STORAGE_KEY = 'notesync_desktop_drive_token';
const TOKEN_EXP_STORAGE_KEY = 'notesync_desktop_drive_token_exp';
const REFRESH_TOKEN_STORAGE_KEY = 'notesync_desktop_drive_refresh_token';
const DESKTOP_CLIENT_ID_KEY = 'notesync_desktop_oauth_client_id';
const DESKTOP_CLIENT_SECRET_KEY = 'notesync_desktop_oauth_client_secret';
const ACCOUNT_EMAIL_KEY = 'notesync_desktop_account_email';
const AUTH_LINKED_KEY = 'notesync_desktop_auth_linked';
const DESKTOP_OAUTH_REDIRECT_URI = 'http://127.0.0.1:42813/callback';
const DESKTOP_OAUTH_SCOPE =
  'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email';
const TOKEN_REFRESH_TIMEOUT_MS = 12_000;

interface PersistedDesktopAuthStore {
  accessToken?: string;
  accessTokenExp?: number;
  refreshToken?: string;
  email?: string;
  authLinked?: boolean;
  desktopClientId?: string;
  desktopClientSecret?: string;
  updatedAt?: number;
}

interface TokenEndpointResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

let inFlightRefreshPromise: Promise<string | null> | null = null;
let inFlightHydratePromise: Promise<boolean> | null = null;
const NOTESYNC_ROOT_FOLDER_NAME = 'NoteSync';
const CACHED_ROOT_FOLDER_KEY = 'notesync_desktop_cached_root_v2';
const LEGACY_CACHED_ROOT_FOLDER_KEY = 'notesync_desktop_cached_root_v1';
const CACHED_PERSONAL_ROOT_FOLDER_KEY = 'notesync_desktop_cached_personal_root_v1';
const KNOWN_REPORT_ENTRIES = new Set([
  'current.deck.json',
  'templates.json',
  'panel-guides.json',
  'topic-notebooks.json',
  'deep-analyses.json',
  'local-deep-analyses.json',
  'local-sops.json',
  'ai-reports-index.json',
  'comparisons-index.json',
  'ai-reports',
  'comparisons',
]);
const migratedParentIds = new Set<string>();
const AUTHOR_STORAGE_KEY = 'notesync_author_name';
const TEAM_FOLDER_STORAGE_KEY = 'notesync_team_folder';
const TEAM_FOLDER_NAME_STORAGE_KEY = 'notesync_team_folder_name';
const DESKTOP_DRIVE_MTIME_CACHE_KEY = 'notesync_desktop_drive_mtimes_v1';
const DESKTOP_REMOTE_FOLDER_MAP_KEY = 'notesync_desktop_remote_folders_v1';

const DRIVE_JSON_TIMEOUT_MS = 12_000;
const DRIVE_UPLOAD_TIMEOUT_MS = 45_000;
const DRIVE_RESUMABLE_UPLOAD_TIMEOUT_MS = 120_000;
const RESUMABLE_THRESHOLD_BYTES = 5 * 1024 * 1024;

export class SyncCancelledError extends Error {
  constructor(message = 'Sync cancelled') {
    super(message);
    this.name = 'SyncCancelledError';
  }
}

export class OfflineError extends Error {
  constructor(message = 'Offline — changes saved locally, will sync when online') {
    super(message);
    this.name = 'OfflineError';
  }
}

export class AuthRequiredError extends Error {
  constructor(message = 'Google session expired — click Reconnect to sync.') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

interface CachedRemoteMeta {
  mtime: string;
  updatedAt: string;
  sessionId: string;
}

function loadDesktopMtimeCache(): Record<string, CachedRemoteMeta> {
  try {
    const raw = localStorage.getItem(DESKTOP_DRIVE_MTIME_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, CachedRemoteMeta>) : {};
  } catch {
    return {};
  }
}

function saveDesktopMtimeCache(cache: Record<string, CachedRemoteMeta>): void {
  try {
    localStorage.setItem(DESKTOP_DRIVE_MTIME_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

function parseIsoEpoch(ts?: string | null): number {
  if (!ts) return 0;
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : 0;
}

function loadRemoteFolderMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DESKTOP_REMOTE_FOLDER_MAP_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveRemoteFolderMap(map: Record<string, string>): void {
  try {
    localStorage.setItem(DESKTOP_REMOTE_FOLDER_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function inferImageMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

function detectMimeFromBytes(bytes: Uint8Array, fileName: string): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return inferImageMimeType(fileName);
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

interface NativeHttpResponse {
  status: number;
  content_type?: string | null;
  body_base64: string;
}

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function serializeFetchBodyToBase64(
  body: BodyInit | null | undefined
): Promise<{ base64: string | null; inferredContentType?: string }> {
  if (body == null) return { base64: null };
  if (typeof body === 'string') {
    const bytes = new TextEncoder().encode(body);
    return { base64: uint8ArrayToBase64(bytes) };
  }
  if (body instanceof URLSearchParams) {
    const bytes = new TextEncoder().encode(body.toString());
    return {
      base64: uint8ArrayToBase64(bytes),
      inferredContentType: 'application/x-www-form-urlencoded;charset=UTF-8',
    };
  }
  if (body instanceof Blob) {
    const bytes = new Uint8Array(await body.arrayBuffer());
    return {
      base64: uint8ArrayToBase64(bytes),
      inferredContentType: body.type || undefined,
    };
  }
  if (body instanceof ArrayBuffer) {
    return { base64: uint8ArrayToBase64(new Uint8Array(body)) };
  }
  if (ArrayBuffer.isView(body)) {
    return {
      base64: uint8ArrayToBase64(
        new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      ),
    };
  }
  throw new Error('Unsupported body type for native HTTP fallback');
}

async function nativeCurlFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new SyncCancelledError();
  }
  const hdrs: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    hdrs[key] = value;
  });
  const serialized = await serializeFetchBodyToBase64(init.body);
  if (serialized.inferredContentType && !Object.keys(hdrs).some((k) => k.toLowerCase() === 'content-type')) {
    hdrs['Content-Type'] = serialized.inferredContentType;
  }

  const nativeResp = await invoke<NativeHttpResponse>('native_http_request', {
    url,
    method: init.method || 'GET',
    headers: hdrs,
    bodyBase64: serialized.base64,
    timeoutMs,
  });

  if (externalSignal?.aborted) {
    throw new SyncCancelledError();
  }

  const respHeaders = new Headers();
  if (nativeResp.content_type) {
    respHeaders.set('Content-Type', nativeResp.content_type);
  }
  const noBody =
    nativeResp.status === 204 ||
    nativeResp.status === 205 ||
    nativeResp.status === 304;
  const bodyBytes = noBody ? null : base64ToBytes(nativeResp.body_base64);
  return new Response(bodyBytes ? (bodyBytes.buffer as ArrayBuffer) : null, {
    status: nativeResp.status,
    headers: respHeaders,
  });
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

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('TIMEOUT'));
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (externalSignal?.aborted || err instanceof SyncCancelledError) {
      throw new SyncCancelledError();
    }
    const canTryNative = url.startsWith('https://') && (timedOut || err instanceof TypeError);
    if (canTryNative) {
      try {
        return await nativeCurlFetch(url, init, timeoutMs, externalSignal);
      } catch (nativeErr) {
        if (externalSignal?.aborted || nativeErr instanceof SyncCancelledError) {
          throw new SyncCancelledError();
        }
        // Fall through to report OfflineError cleanly
      }
    }
    if (timedOut) {
      throw new OfflineError('Sync timed out — will retry automatically');
    }
    if (err instanceof TypeError) {
      throw new OfflineError('Network unreachable — changes saved locally');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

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

let cachedRootFolder: { setting: string; id: string; parentId?: string } | null = null;
let cachedPersonalRootFolder: string | null = null;

function clearCachedDesktopRootFolder(): void {
  cachedRootFolder = null;
  cachedPersonalRootFolder = null;
  migratedParentIds.clear();
  localStorage.removeItem(CACHED_ROOT_FOLDER_KEY);
  localStorage.removeItem(LEGACY_CACHED_ROOT_FOLDER_KEY);
  localStorage.removeItem(CACHED_PERSONAL_ROOT_FOLDER_KEY);
}

async function resolveDesktopPersonalRootFolder(
  token: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<string> {
  if (!forceRefresh) {
    if (cachedPersonalRootFolder) return cachedPersonalRootFolder;
    try {
      const stored = localStorage.getItem(CACHED_PERSONAL_ROOT_FOLDER_KEY);
      if (stored) {
        cachedPersonalRootFolder = stored;
        return stored;
      }
    } catch {
      // Ignore malformed cache
    }
  }

  const resolvedId = await ensureFolder(token, 'NoteSync', undefined, signal);
  cachedPersonalRootFolder = resolvedId;
  try {
    localStorage.setItem(CACHED_PERSONAL_ROOT_FOLDER_KEY, resolvedId);
  } catch {
    // Ignore storage error
  }
  return resolvedId;
}

export function setDesktopTeamFolderSetting(val: string, displayName?: string): void {
  clearCachedDesktopRootFolder();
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

export async function resolveDesktopSyncRootFolder(
  token: string,
  signal?: AbortSignal,
  forceRefresh = false,
  onProgress?: (msg: string) => void,
  forceMigrationCheck = false
): Promise<string> {
  const setting = getDesktopTeamFolderSetting();
  if (forceRefresh || forceMigrationCheck) {
    migratedParentIds.clear();
  }
  if (!forceRefresh) {
    if (cachedRootFolder && cachedRootFolder.setting === setting) {
      if (cachedRootFolder.parentId && cachedRootFolder.parentId !== cachedRootFolder.id) {
        await migrateLegacyNoteSyncFolders(
          token,
          cachedRootFolder.parentId,
          cachedRootFolder.id,
          signal,
          onProgress
        );
      }
      return cachedRootFolder.id;
    }
    try {
      const raw = localStorage.getItem(CACHED_ROOT_FOLDER_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as typeof cachedRootFolder;
        if (parsed && parsed.setting === setting && parsed.id) {
          cachedRootFolder = parsed;
          if (parsed.parentId && parsed.parentId !== parsed.id) {
            await migrateLegacyNoteSyncFolders(
              token,
              parsed.parentId,
              parsed.id,
              signal,
              onProgress
            );
          }
          return parsed.id;
        }
      }
    } catch {
      // Ignore malformed cache
    }
  }

  let resolvedId: string;
  let parentId: string | undefined;
  if (!setting || setting.trim().toLowerCase() === 'notesync') {
    resolvedId = await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, undefined, signal);
  } else {
    const directId = extractDriveFolderId(setting);
    if (directId) {
      const meta = await getDriveFolderMeta(token, directId, signal);
      const effectiveDirectId = meta?.targetId || directId;
      const effectiveMeta = meta?.targetId
        ? (await getDriveFolderMeta(token, effectiveDirectId, signal)) || meta
        : meta;
      const savedName = (localStorage.getItem(TEAM_FOLDER_NAME_STORAGE_KEY) || '').trim();
      if (effectiveMeta?.name?.trim() && (!savedName || savedName === 'Team')) {
        localStorage.setItem(TEAM_FOLDER_NAME_STORAGE_KEY, effectiveMeta.name.trim());
      }
      if ((effectiveMeta?.name || '').trim().toLowerCase() === 'notesync') {
        resolvedId = effectiveDirectId;
      } else {
        resolvedId = await ensureFolder(
          token,
          NOTESYNC_ROOT_FOLDER_NAME,
          effectiveDirectId,
          signal
        );
        parentId = effectiveDirectId;
        await migrateLegacyNoteSyncFolders(token, effectiveDirectId, resolvedId, signal, onProgress);
      }
    } else {
      const existingInRoot = await findFolder(token, setting, undefined, signal);
      if (existingInRoot) {
        resolvedId = await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, existingInRoot, signal);
        parentId = existingInRoot;
        await migrateLegacyNoteSyncFolders(token, existingInRoot, resolvedId, signal, onProgress);
      } else {
        const personalRootId = await resolveDesktopPersonalRootFolder(token, signal, forceRefresh);
        const teamContainerId = await ensureFolder(token, setting, personalRootId, signal);
        resolvedId = await ensureFolder(
          token,
          NOTESYNC_ROOT_FOLDER_NAME,
          teamContainerId,
          signal
        );
        parentId = teamContainerId;
      }
    }
  }

  cachedRootFolder = { setting, id: resolvedId, ...(parentId ? { parentId } : {}) };
  try {
    localStorage.setItem(CACHED_ROOT_FOLDER_KEY, JSON.stringify(cachedRootFolder));
  } catch {
    // Ignore storage error
  }
  return resolvedId;
}

export function getDesktopOAuthConfig(): { clientId: string; clientSecret: string } {
  const env = import.meta.env as Record<string, string | undefined>;
  const savedClientId = (localStorage.getItem(DESKTOP_CLIENT_ID_KEY) || '').trim();
  const savedClientSecret = (localStorage.getItem(DESKTOP_CLIENT_SECRET_KEY) || '').trim();
  return {
    clientId: savedClientId || (env.VITE_GOOGLE_DESKTOP_CLIENT_ID || '').trim(),
    clientSecret: savedClientSecret || (env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET || '').trim(),
  };
}

export function setDesktopOAuthConfig(clientId: string, clientSecret: string): void {
  const id = clientId.trim();
  const secret = clientSecret.trim();
  if (id) {
    localStorage.setItem(DESKTOP_CLIENT_ID_KEY, id);
  } else {
    localStorage.removeItem(DESKTOP_CLIENT_ID_KEY);
  }
  if (secret) {
    localStorage.setItem(DESKTOP_CLIENT_SECRET_KEY, secret);
  } else {
    localStorage.removeItem(DESKTOP_CLIENT_SECRET_KEY);
  }
  void persistDesktopAuthToDisk();
}

export async function persistDesktopAuthToDisk(): Promise<void> {
  try {
    const expRaw = Number(localStorage.getItem(TOKEN_EXP_STORAGE_KEY) || '0');
    const payload: PersistedDesktopAuthStore = {
      accessToken: localStorage.getItem(TOKEN_STORAGE_KEY) || undefined,
      accessTokenExp: Number.isFinite(expRaw) && expRaw > 0 ? expRaw : undefined,
      refreshToken: localStorage.getItem(REFRESH_TOKEN_STORAGE_KEY) || undefined,
      email: localStorage.getItem(ACCOUNT_EMAIL_KEY) || undefined,
      authLinked: localStorage.getItem(AUTH_LINKED_KEY) === '1',
      desktopClientId: localStorage.getItem(DESKTOP_CLIENT_ID_KEY) || undefined,
      desktopClientSecret: localStorage.getItem(DESKTOP_CLIENT_SECRET_KEY) || undefined,
      updatedAt: Date.now(),
    };
    await invoke('save_desktop_google_auth_store', { payload: JSON.stringify(payload) });
  } catch {
    // Ignore disk persistence errors when running outside Tauri or permission issues
  }
}

export async function hydrateDesktopAuthFromDisk(): Promise<boolean> {
  if (inFlightHydratePromise) {
    return inFlightHydratePromise;
  }
  inFlightHydratePromise = (async () => {
    try {
      const raw = await invoke<string | null>('load_desktop_google_auth_store');
      if (!raw) return false;
      const data = JSON.parse(raw) as PersistedDesktopAuthStore;
      if (!data || typeof data !== 'object') return false;

      let changed = false;

      if (data.desktopClientId && !localStorage.getItem(DESKTOP_CLIENT_ID_KEY)) {
        localStorage.setItem(DESKTOP_CLIENT_ID_KEY, data.desktopClientId);
        changed = true;
      }
      if (data.desktopClientSecret && !localStorage.getItem(DESKTOP_CLIENT_SECRET_KEY)) {
        localStorage.setItem(DESKTOP_CLIENT_SECRET_KEY, data.desktopClientSecret);
        changed = true;
      }
      if (data.refreshToken && !localStorage.getItem(REFRESH_TOKEN_STORAGE_KEY)) {
        localStorage.setItem(REFRESH_TOKEN_STORAGE_KEY, data.refreshToken);
        changed = true;
      }
      const localExp = Number(localStorage.getItem(TOKEN_EXP_STORAGE_KEY) || '0');
      const diskExp = Number(data.accessTokenExp || 0);
      if (data.accessToken && Number.isFinite(diskExp) && diskExp > Date.now() - 30_000) {
        if (!localStorage.getItem(TOKEN_STORAGE_KEY) || diskExp > localExp) {
          localStorage.setItem(TOKEN_STORAGE_KEY, data.accessToken);
          localStorage.setItem(TOKEN_EXP_STORAGE_KEY, String(diskExp));
          changed = true;
        }
      }
      if (data.email && !localStorage.getItem(ACCOUNT_EMAIL_KEY)) {
        localStorage.setItem(ACCOUNT_EMAIL_KEY, data.email);
        changed = true;
      }
      if (data.authLinked && localStorage.getItem(AUTH_LINKED_KEY) !== '1') {
        localStorage.setItem(AUTH_LINKED_KEY, '1');
        changed = true;
      }
      return changed;
    } catch {
      return false;
    }
  })();

  try {
    return await inFlightHydratePromise;
  } finally {
    inFlightHydratePromise = null;
  }
}

export function getStoredDesktopToken(): string | null {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  const exp = Number(localStorage.getItem(TOKEN_EXP_STORAGE_KEY) || '0');
  if (token && Number.isFinite(exp) && Date.now() < exp - 30_000) {
    return token;
  }
  return null;
}

export function hasStoredDesktopToken(): boolean {
  return Boolean(getStoredDesktopToken());
}

export function hasStoredDesktopRefreshToken(): boolean {
  const rt = (localStorage.getItem(REFRESH_TOKEN_STORAGE_KEY) || '').trim();
  const cfg = getDesktopOAuthConfig();
  return Boolean(rt && cfg.clientId && cfg.clientSecret);
}

export function shouldRefreshDesktopTokenSoon(leadTimeMs = 10 * 60 * 1000): boolean {
  if (!hasStoredDesktopRefreshToken()) return false;
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  const exp = Number(localStorage.getItem(TOKEN_EXP_STORAGE_KEY) || '0');
  if (!token || !Number.isFinite(exp) || exp <= 0) return true;
  return Date.now() >= exp - leadTimeMs;
}

export async function ensureFreshDesktopToken(signal?: AbortSignal): Promise<string | null> {
  const existing = getStoredDesktopToken();
  if (existing && !shouldRefreshDesktopTokenSoon()) {
    return existing;
  }
  if (hasStoredDesktopRefreshToken()) {
    try {
      return await refreshDesktopDriveToken(signal);
    } catch (err) {
      if (err instanceof SyncCancelledError) {
        throw err;
      }
      if (err instanceof OfflineError) {
        return null;
      }
      return null;
    }
  }
  return existing;
}

export function canAutoAuthDesktopDrive(): boolean {
  return hasStoredDesktopToken() || hasStoredDesktopRefreshToken();
}

export function hasEverLinkedDesktopAuth(): boolean {
  return (
    hasStoredDesktopToken() ||
    hasStoredDesktopRefreshToken() ||
    localStorage.getItem(AUTH_LINKED_KEY) === '1'
  );
}

export function getDesktopAccountEmail(): string {
  return (localStorage.getItem(ACCOUNT_EMAIL_KEY) || '').trim();
}

function persistDesktopTokens(accessToken: string, expiresInSec?: number, refreshToken?: string): void {
  const expiresIn = Number.isFinite(expiresInSec) && (expiresInSec ?? 0) > 0 ? (expiresInSec as number) : 3500;
  localStorage.setItem(TOKEN_STORAGE_KEY, accessToken);
  localStorage.setItem(
    TOKEN_EXP_STORAGE_KEY,
    String(Date.now() + Math.max(60, expiresIn - 60) * 1000)
  );
  if (refreshToken && refreshToken.trim()) {
    localStorage.setItem(REFRESH_TOKEN_STORAGE_KEY, refreshToken.trim());
  }
  localStorage.setItem(AUTH_LINKED_KEY, '1');
  void persistDesktopAuthToDisk();
}

export function clearDesktopToken(): void {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  localStorage.removeItem(TOKEN_EXP_STORAGE_KEY);
}

export function clearDesktopAuth(fullDisconnect = false): void {
  clearDesktopToken();
  if (fullDisconnect) {
    localStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    localStorage.removeItem(ACCOUNT_EMAIL_KEY);
    localStorage.removeItem(AUTH_LINKED_KEY);
    clearCachedDesktopRootFolder();
    void persistDesktopAuthToDisk();
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generateDesktopPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlEncode(randomBytes);
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

export async function refreshDesktopDriveToken(signal?: AbortSignal): Promise<string | null> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }
  const refreshToken = (localStorage.getItem(REFRESH_TOKEN_STORAGE_KEY) || '').trim();
  const { clientId, clientSecret } = getDesktopOAuthConfig();
  if (!refreshToken || !clientId || !clientSecret) return null;

  inFlightRefreshPromise = (async () => {
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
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
      const errData = (await res.json().catch(() => ({}))) as TokenEndpointResponse;
      if (
        res.status === 400 &&
        (errData.error === 'invalid_grant' || errData.error === 'unauthorized_client')
      ) {
        localStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
        clearDesktopToken();
        void persistDesktopAuthToDisk();
        return null;
      }
      throw new OfflineError('Unable to refresh Google session right now — will retry');
    }
    const data = (await res.json()) as TokenEndpointResponse;
    if (!data.access_token) return null;
    persistDesktopTokens(data.access_token, data.expires_in, data.refresh_token);
    return data.access_token;
  })();

  try {
    return await inFlightRefreshPromise;
  } finally {
    inFlightRefreshPromise = null;
  }
}

export async function fetchAndCacheDesktopEmail(
  token: string,
  signal?: AbortSignal
): Promise<string> {
  try {
    const res = await fetchWithTimeout(
      `${DRIVE_API}/about?fields=user(emailAddress,displayName)`,
      { headers: { Authorization: `Bearer ${token}` } },
      DRIVE_JSON_TIMEOUT_MS,
      signal
    );
    if (!res.ok) return getDesktopAccountEmail();
    const data = (await res.json()) as {
      user?: { emailAddress?: string; displayName?: string };
    };
    const email = data.user?.emailAddress?.trim() || '';
    if (email) {
      localStorage.setItem(ACCOUNT_EMAIL_KEY, email);
      void persistDesktopAuthToDisk();
    }
    return email || getDesktopAccountEmail();
  } catch {
    return getDesktopAccountEmail();
  }
}

async function authorizeDesktopDriveWithPkce(
  clientId: string,
  clientSecret: string,
  savedEmail: string,
  signal?: AbortSignal
): Promise<string> {
  const { verifier, challenge } = await generateDesktopPkcePair();
  const stateBytes = new Uint8Array(16);
  crypto.getRandomValues(stateBytes);
  const expectedState = base64UrlEncode(stateBytes);

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', DESKTOP_OAUTH_REDIRECT_URI);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', DESKTOP_OAUTH_SCOPE);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('state', expectedState);
  if (savedEmail) {
    authUrl.searchParams.set('login_hint', savedEmail);
  }

  const code = await new Promise<string>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | undefined;

    const cleanup = () => {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      unlisten?.();
    };

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new SyncCancelledError());
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timeout = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Google sign-in timed out. Please try again.'));
      }
    }, 120_000);

    listen<{ code?: string | null; state?: string | null; error?: string | null }>(
      'google-auth-code',
      (event) => {
        if (settled) return;
        const payload = event.payload || {};
        settled = true;
        cleanup();
        if (payload.error) {
          reject(new Error(`Google sign-in failed: ${payload.error}`));
          return;
        }
        if (payload.state && payload.state !== expectedState) {
          reject(new Error('Google sign-in state mismatch. Please try again.'));
          return;
        }
        if (!payload.code) {
          reject(new Error('Google sign-in did not return an authorization code.'));
          return;
        }
        resolve(payload.code);
      }
    )
      .then((fn) => {
        unlisten = fn;
        return invoke('start_google_oauth_code_desktop', { authUrl: authUrl.toString() });
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      });
  });

  const tokenBody = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: DESKTOP_OAUTH_REDIRECT_URI,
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
  const tokenData = (await tokenRes.json().catch(() => ({}))) as TokenEndpointResponse;
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description || tokenData.error || 'Failed to exchange Google auth code.'
    );
  }

  persistDesktopTokens(tokenData.access_token, tokenData.expires_in, tokenData.refresh_token);
  void fetchAndCacheDesktopEmail(tokenData.access_token);
  return tokenData.access_token;
}

export async function authorizeDesktopDrive(
  interactive = true,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    throw new SyncCancelledError();
  }
  const existing = getStoredDesktopToken();
  if (existing) return existing;

  if (hasStoredDesktopRefreshToken()) {
    const refreshed = await refreshDesktopDriveToken(signal);
    if (refreshed) return refreshed;
  }

  if (!interactive) {
    throw new AuthRequiredError('Google session expired — click Reconnect to sync.');
  }

  const savedEmail = getDesktopAccountEmail();
  const desktopOAuth = getDesktopOAuthConfig();
  if (desktopOAuth.clientId && desktopOAuth.clientSecret) {
    return authorizeDesktopDriveWithPkce(
      desktopOAuth.clientId,
      desktopOAuth.clientSecret,
      savedEmail,
      signal
    );
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | undefined;

    const onAbort = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timeout);
        unlisten?.();
        reject(new SyncCancelledError());
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timeout = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        unlisten?.();
        reject(new Error('Google sign-in timed out. Please try again.'));
      }
    }, 120_000);

    listen<string | { access_token?: string; expires_in?: number }>('google-auth-token', (event) => {
      if (settled) return;
      const payload = event.payload;
      const token =
        typeof payload === 'string' ? payload : payload?.access_token || '';
      const expiresIn =
        typeof payload === 'object' && payload?.expires_in ? Number(payload.expires_in) : 3500;
      if (!token) return;

      settled = true;
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      unlisten?.();
      persistDesktopTokens(token, expiresIn);
      void fetchAndCacheDesktopEmail(token);
      resolve(token);
    })
      .then((fn) => {
        unlisten = fn;
        return invoke('start_google_oauth_desktop', {
          clientId: DEFAULT_CLIENT_ID,
          loginHint: savedEmail || null,
          prompt: savedEmail ? '' : 'consent',
        });
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          signal?.removeEventListener('abort', onAbort);
          unlisten?.();
          reject(err);
        }
      });
  });
}

async function driveFetch(
  url: string,
  token: string,
  init: RequestInit = {},
  timeoutMs = DRIVE_JSON_TIMEOUT_MS,
  signal?: AbortSignal,
  allowRetryAfterRefresh = true
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetchWithTimeout(url, { ...init, headers }, timeoutMs, signal);
  if (res.status === 401) {
    clearDesktopToken();
    if (allowRetryAfterRefresh && hasStoredDesktopRefreshToken()) {
      const refreshed = await refreshDesktopDriveToken(signal);
      if (refreshed) {
        return driveFetch(url, refreshed, init, timeoutMs, signal, false);
      }
    }
    throw new AuthRequiredError('Google session expired — click Reconnect to continue syncing.');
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

async function findFolder(
  token: string,
  name: string,
  parentId?: string,
  signal?: AbortSignal
): Promise<string | null> {
  const parent = parentId ? ` and '${esc(parentId)}' in parents` : ` and 'root' in parents`;
  const q = `name = '${esc(
    name
  )}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parent}`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&orderBy=createdTime&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token,
    {},
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
  const data = (await res.json()) as { files?: Array<{ id: string }> };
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
  const meta: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) meta.parents = [parentId];
  const res = await driveFetch(
    `${DRIVE_API}/files?fields=id&supportsAllDrives=true`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meta),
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
): Promise<Array<{ id: string; name: string; modifiedTime?: string }>> {
  const q = `'${esc(
    parentId
  )}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const results: Array<{ id: string; name: string; modifiedTime?: string }> = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const res = await driveFetch(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime),nextPageToken&orderBy=modifiedTime%20desc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${tokenParam}`,
      token,
      {},
      DRIVE_JSON_TIMEOUT_MS,
      signal
    );
    const data = (await res.json()) as {
      files?: Array<{ id: string; name: string; modifiedTime?: string }>;
      nextPageToken?: string;
    };
    if (data.files) results.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return results;
}

async function findFileInFolder(
  token: string,
  fileName: string,
  folderId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const q = `name = '${esc(fileName)}' and '${esc(folderId)}' in parents and trashed = false`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token,
    {},
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function getDriveFolderMeta(
  token: string,
  folderId: string,
  signal?: AbortSignal
): Promise<{ id: string; name: string; targetId?: string } | null> {
  try {
    const res = await driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`,
      token,
      {},
      DRIVE_JSON_TIMEOUT_MS,
      signal
    );
    const data = (await res.json()) as {
      id?: string;
      name?: string;
      mimeType?: string;
      shortcutDetails?: { targetId?: string; targetMimeType?: string };
    };
    if (data.id && data.name) {
      const targetId =
        data.mimeType === 'application/vnd.google-apps.shortcut'
          ? data.shortcutDetails?.targetId
          : undefined;
      return { id: data.id, name: data.name, ...(targetId ? { targetId } : {}) };
    }
    return null;
  } catch (err) {
    if (err instanceof SyncCancelledError || err instanceof AuthRequiredError) {
      throw err;
    }
    return null;
  }
}

async function moveDriveItemToFolder(
  token: string,
  itemId: string,
  fromParentId: string,
  toParentId: string,
  signal?: AbortSignal
): Promise<void> {
  const url = `${DRIVE_API}/files/${encodeURIComponent(itemId)}?addParents=${encodeURIComponent(toParentId)}&removeParents=${encodeURIComponent(fromParentId)}&supportsAllDrives=true&fields=id,parents`;
  await driveFetch(
    url,
    token,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    },
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
}

async function trashDriveItem(
  token: string,
  itemId: string,
  signal?: AbortSignal
): Promise<void> {
  await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(itemId)}?supportsAllDrives=true`,
    token,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    },
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
}

async function migrateLegacyNoteSyncFolders(
  token: string,
  parentId: string,
  noteSyncFolderId: string,
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<void> {
  if (!parentId || !noteSyncFolderId || parentId === noteSyncFolderId || migratedParentIds.has(parentId)) {
    return;
  }

  const [parentChildFolders, targetChildFolders, remoteJsonFiles] = await Promise.all([
    listChildFolders(token, parentId, signal),
    listChildFolders(token, noteSyncFolderId, signal),
    listRemoteSessionJsonFiles(token, signal),
  ]);

  const targetFolderByName = new Map(targetChildFolders.map((f) => [f.name, f.id]));
  const sessionJsonParentIds = new Set<string>();
  for (const jf of remoteJsonFiles) {
    for (const p of jf.parents || []) {
      sessionJsonParentIds.add(p);
    }
  }

  const candidates: Array<{ id: string; name: string }> = [];
  for (const rf of parentChildFolders) {
    if (signal?.aborted) throw new SyncCancelledError();
    if (rf.id === noteSyncFolderId || rf.name.trim().toLowerCase() === 'notesync') {
      continue;
    }

    if (sessionJsonParentIds.has(rf.id)) {
      candidates.push({ id: rf.id, name: rf.name });
      continue;
    }

    if (/^\d{4}-\d{2}-\d{2}_\d{4}_/.test(rf.name)) {
      const hasJson = Boolean(await findFileInFolder(token, 'session.json', rf.id, signal));
      if (hasJson) {
        candidates.push({ id: rf.id, name: rf.name });
      }
      continue;
    }

    if (rf.name === '_reports') {
      const children = await listFilesInFolder(token, rf.id, signal);
      if (children.length === 0 || children.some((c) => KNOWN_REPORT_ENTRIES.has(c.name))) {
        candidates.push({ id: rf.id, name: rf.name });
      }
      continue;
    }

    if (rf.name === '_NotebookLM') {
      candidates.push({ id: rf.id, name: rf.name });
    }
  }

  if (candidates.length > 0) {
    onProgress?.(`Moving ${candidates.length} folder(s) into NoteSync/...`);
  }

  let failedCount = 0;
  await runWithConcurrency(candidates, 3, async (rf) => {
    if (signal?.aborted) throw new SyncCancelledError();
    try {
      const existingTargetId = targetFolderByName.get(rf.name);
      if (!existingTargetId) {
        await moveDriveItemToFolder(token, rf.id, parentId, noteSyncFolderId, signal);
        return;
      }

      if (rf.name === '_reports' || rf.name === '_NotebookLM') {
        const [sourceFiles, targetFiles] = await Promise.all([
          listFilesInFolder(token, rf.id, signal),
          listFilesInFolder(token, existingTargetId, signal),
        ]);
        const targetNames = new Set(targetFiles.map((f) => f.name));
        let allMoved = true;
        for (const sf of sourceFiles) {
          if (!targetNames.has(sf.name)) {
            await moveDriveItemToFolder(token, sf.id, rf.id, existingTargetId, signal);
            targetNames.add(sf.name);
          } else {
            allMoved = false;
          }
        }
        if (allMoved) {
          await trashDriveItem(token, rf.id, signal);
        }
      }
    } catch (err) {
      if (err instanceof SyncCancelledError || err instanceof AuthRequiredError) {
        throw err;
      }
      failedCount++;
      console.warn('[NoteSync] Failed to move legacy folder:', rf.name, err);
    }
  });

  if (failedCount === 0) {
    migratedParentIds.add(parentId);
  }
}

async function listFilesInFolder(
  token: string,
  folderId: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; name: string; modifiedTime?: string }>> {
  const q = `'${esc(folderId)}' in parents and trashed = false`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token,
    {},
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );
  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime?: string }>;
  };
  return data.files ?? [];
}

async function listRemoteSessionJsonFiles(
  token: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; parents?: string[]; modifiedTime?: string }>> {
  const q = `name = 'session.json' and trashed = false`;
  const results: Array<{ id: string; parents?: string[]; modifiedTime?: string }> = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 3; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,parents,modifiedTime),nextPageToken&orderBy=modifiedTime%20desc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${tokenParam}`;
    const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
    const data = (await res.json()) as {
      files?: Array<{ id: string; parents?: string[]; modifiedTime?: string }>;
      nextPageToken?: string;
    };
    if (data.files) results.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return results;
}

async function downloadFileBytes(
  token: string,
  fileId: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const res = await driveFetch(
    `${DRIVE_API}/files/${fileId}?alt=media&supportsAllDrives=true`,
    token,
    {},
    DRIVE_UPLOAD_TIMEOUT_MS,
    signal
  );
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

async function uploadResumableFile(
  token: string,
  opts: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    folderId: string;
    existingFileId?: string;
    localFilePath?: string;
  },
  signal?: AbortSignal
): Promise<{ id: string; modifiedTime?: string }> {
  const meta: Record<string, unknown> = { name: opts.name, mimeType: opts.mimeType };
  if (!opts.existingFileId) meta.parents = [opts.folderId];

  const initUrl = opts.existingFileId
    ? `${DRIVE_UPLOAD_API}/files/${opts.existingFileId}?uploadType=resumable&supportsAllDrives=true&fields=id,modifiedTime`
    : `${DRIVE_UPLOAD_API}/files?uploadType=resumable&supportsAllDrives=true&fields=id,modifiedTime`;

  if (opts.localFilePath) {
    if (signal?.aborted) throw new SyncCancelledError();
    const rawResp = await invoke<string>('drive_resumable_upload_curl', {
      token,
      initUrl,
      method: opts.existingFileId ? 'PATCH' : 'POST',
      metadataJson: JSON.stringify(meta),
      contentType: opts.mimeType,
      filePath: opts.localFilePath,
    });
    return JSON.parse(rawResp) as { id: string; modifiedTime?: string };
  }

  const initRes = await driveFetch(
    initUrl,
    token,
    {
      method: opts.existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': opts.mimeType,
        'X-Upload-Content-Length': String(opts.bytes.byteLength),
      },
      body: JSON.stringify(meta),
    },
    DRIVE_JSON_TIMEOUT_MS,
    signal
  );

  const uploadLocation = initRes.headers.get('Location');
  if (!uploadLocation) {
    throw new Error('Drive resumable upload did not return Location header');
  }

  const putRes = await fetchWithTimeout(
    uploadLocation,
    {
      method: 'PUT',
      headers: { 'Content-Type': opts.mimeType },
      body: new Blob([new Uint8Array(opts.bytes)], { type: opts.mimeType }),
    },
    DRIVE_RESUMABLE_UPLOAD_TIMEOUT_MS,
    signal
  );
  if (!putRes.ok) {
    const body = await putRes.text().catch(() => '');
    throw new Error(`Drive API ${putRes.status}: ${body || putRes.statusText}`);
  }
  return (await putRes.json()) as { id: string; modifiedTime?: string };
}

async function uploadMultipartWithMeta(
  token: string,
  opts: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    folderId: string;
    existingFileId?: string;
    localFilePath?: string;
  },
  signal?: AbortSignal
): Promise<{ id: string; modifiedTime?: string }> {
  const doUpload = async (existingFileId?: string) => {
    if (opts.bytes.byteLength > RESUMABLE_THRESHOLD_BYTES) {
      return uploadResumableFile(token, { ...opts, existingFileId }, signal);
    }

    const boundary = `-------notesync_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const meta: Record<string, unknown> = { name: opts.name, mimeType: opts.mimeType };
    if (!existingFileId) meta.parents = [opts.folderId];

    const preamble =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${opts.mimeType}\r\n\r\n`;
    const epilogue = `\r\n--${boundary}--`;

    const body = new Blob([preamble, new Uint8Array(opts.bytes), epilogue], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const url = existingFileId
      ? `${DRIVE_UPLOAD_API}/files/${existingFileId}?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime`
      : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime`;

    const res = await driveFetch(
      url,
      token,
      {
        method: existingFileId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
      DRIVE_UPLOAD_TIMEOUT_MS,
      signal
    );
    return (await res.json()) as { id: string; modifiedTime?: string };
  };

  try {
    return await doUpload(opts.existingFileId);
  } catch (err) {
    if (opts.existingFileId && err instanceof Error && err.message.includes('Drive API 404')) {
      return doUpload(undefined);
    }
    throw err;
  }
}

async function uploadMultipart(
  token: string,
  opts: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    folderId: string;
    existingFileId?: string;
  },
  signal?: AbortSignal
): Promise<string> {
  const data = await uploadMultipartWithMeta(token, opts, signal);
  return data.id;
}

interface RawSessionEntry {
  id: string;
  timestamp: string;
  type: string;
  image_file?: string | null;
  image_url?: string | null;
  video_file?: string | null;
  video_url?: string | null;
  mime_type?: string | null;
  caption?: string | null;
  content?: string | null;
  title?: string | null;
  rows?: string[][] | null;
  formulas?: Record<string, string> | null;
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

function desktopEntriesSignature(entries: RawSessionEntry[]): string {
  return entries
    .map(
      (e) =>
        `${e.id}:${e.updated_at || ''}:${e.image_file || ''}:${e.image_url || ''}:${e.video_file || ''}`
    )
    .join('|');
}

function dedupeLocalSessionsById(sessions: SessionSummary[]): SessionSummary[] {
  const bestById = new Map<string, SessionSummary>();
  for (const s of sessions) {
    const prev = bestById.get(s.session_id);
    if (!prev) {
      bestById.set(s.session_id, s);
      continue;
    }
    const curEpoch = parseIsoEpoch(s.updated_at);
    const prevEpoch = parseIsoEpoch(prev.updated_at);
    if (curEpoch !== prevEpoch) {
      if (curEpoch > prevEpoch) bestById.set(s.session_id, s);
      continue;
    }
    const curTeam = Boolean(s.shared_team);
    const prevTeam = Boolean(prev.shared_team);
    if (curTeam !== prevTeam) {
      if (curTeam) bestById.set(s.session_id, s);
      continue;
    }
    if (prev.folder_name.endsWith(')') && !s.folder_name.endsWith(')')) {
      bestById.set(s.session_id, s);
    }
  }
  return Array.from(bestById.values());
}

function mergeDesktopSessionJson(
  local: RawSessionJson,
  remote: RawSessionJson,
  teamLabel?: string
): { merged: RawSessionJson; updatedMediaFiles: string[] } {
  const deletedIds = Array.from(
    new Set([...(local.deleted_ids || []), ...(remote.deleted_ids || [])])
  );
  const deletedSet = new Set(deletedIds);

  const remoteById = new Map(remote.entries.map((e) => [e.id, e]));
  const localById = new Map(local.entries.map((e) => [e.id, e]));
  const remoteIsNewer = parseIsoEpoch(remote.updated_at) > parseIsoEpoch(local.updated_at);

  const mergedEntries: RawSessionEntry[] = [];
  const updatedMediaFiles: string[] = [];

  if (remoteIsNewer) {
    for (const re of remote.entries) {
      if (deletedSet.has(re.id)) continue;
      const le = localById.get(re.id);
      if (le) {
        let pickRemote = true;
        if (le.updated_at && re.updated_at) {
          pickRemote = parseIsoEpoch(re.updated_at) >= parseIsoEpoch(le.updated_at);
        } else if (le.updated_at && !re.updated_at) {
          pickRemote = false;
        }
        if (pickRemote) {
          mergedEntries.push({ ...re, sync_status: 'synced' });
          const mediaChanged =
            (re.updated_at || '') !== (le.updated_at || '') ||
            (re.image_file || '') !== (le.image_file || '') ||
            (re.video_file || '') !== (le.video_file || '');
          if (mediaChanged) {
            if (re.type === 'image_note' && re.image_file) updatedMediaFiles.push(re.image_file);
            if (re.type === 'video_note' && re.video_file) updatedMediaFiles.push(re.video_file);
          }
        } else {
          mergedEntries.push(le);
        }
      } else {
        mergedEntries.push({ ...re, sync_status: 'synced' });
        if (re.type === 'image_note' && re.image_file) updatedMediaFiles.push(re.image_file);
        if (re.type === 'video_note' && re.video_file) updatedMediaFiles.push(re.video_file);
      }
    }
    for (const le of local.entries) {
      if (deletedSet.has(le.id) || remoteById.has(le.id)) continue;
      mergedEntries.push(le);
    }
  } else {
    for (const le of local.entries) {
      if (deletedSet.has(le.id)) continue;
      const re = remoteById.get(le.id);
      if (re) {
        let pickRemote = false;
        if (le.updated_at && re.updated_at) {
          pickRemote = parseIsoEpoch(re.updated_at) > parseIsoEpoch(le.updated_at);
        }
        if (pickRemote) {
          mergedEntries.push({ ...re, sync_status: 'synced' });
          if (re.type === 'image_note' && re.image_file) updatedMediaFiles.push(re.image_file);
          if (re.type === 'video_note' && re.video_file) updatedMediaFiles.push(re.video_file);
        } else {
          mergedEntries.push(le);
        }
      } else {
        mergedEntries.push(le);
      }
    }
    for (const re of remote.entries) {
      if (deletedSet.has(re.id) || localById.has(re.id)) continue;
      mergedEntries.push({ ...re, sync_status: 'synced' });
      if (re.type === 'image_note' && re.image_file) updatedMediaFiles.push(re.image_file);
      if (re.type === 'video_note' && re.video_file) updatedMediaFiles.push(re.video_file);
    }
  }

  const meta = remoteIsNewer ? remote : local;
  const effectiveTeam = local.shared_team || remote.shared_team || teamLabel;
  return {
    merged: {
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
    },
    updatedMediaFiles,
  };
}

async function pushLocalSessionToDrive(opts: {
  token: string;
  watchFolder: string;
  noteSyncRootId: string;
  ls: SessionSummary;
  remoteFolderId?: string;
  activeTeamLabel?: string;
  dirtyMediaSet?: Set<string>;
  mtimeCache: Record<string, CachedRemoteMeta>;
  remoteFolderMap: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}): Promise<string> {
  const {
    token,
    watchFolder,
    noteSyncRootId,
    ls,
    activeTeamLabel,
    dirtyMediaSet,
    mtimeCache,
    remoteFolderMap,
    signal,
    onProgress,
  } = opts;
  if (signal?.aborted) throw new SyncCancelledError();
  onProgress?.(`Uploading ${ls.title}...`);

  const cachedFolderKey = `${noteSyncRootId}:${ls.session_id}`;
  let remoteFolderId =
    opts.remoteFolderId ||
    remoteFolderMap[cachedFolderKey] ||
    (await ensureFolder(token, ls.folder_name, noteSyncRootId, signal));
  let remoteFiles: Array<{ id: string; name: string; modifiedTime?: string }>;
  try {
    remoteFiles = await listFilesInFolder(token, remoteFolderId, signal);
  } catch (err) {
    if (err instanceof Error && err.message.includes('Drive API 404')) {
      delete remoteFolderMap[cachedFolderKey];
      remoteFolderId = await ensureFolder(token, ls.folder_name, noteSyncRootId, signal);
      remoteFiles = await listFilesInFolder(token, remoteFolderId, signal);
    } else {
      throw err;
    }
  }
  remoteFolderMap[cachedFolderKey] = remoteFolderId;

  const remoteFileMap = new Map(
    remoteFiles.map((f) => [f.name, { id: f.id, modifiedTime: f.modifiedTime }])
  );

  const detail = await invoke<SessionDetail>('load_session_detail', {
    sessionPath: ls.session_path,
  });

  const mediaEntries = detail.entries.filter(
    (entry) =>
      (entry.type === 'image_note' && entry.image_file && entry.image_path) ||
      (entry.type === 'video_note' && entry.video_file && entry.video_path)
  );

  const sessionAllMediaDirty = Boolean(dirtyMediaSet?.has(`${ls.session_id}::*`));

  await runWithConcurrency(mediaEntries, 3, async (entry) => {
    if (signal?.aborted) throw new SyncCancelledError();
    if (entry.type === 'image_note' && entry.image_file && entry.image_path) {
      const existingRemote = remoteFileMap.get(entry.image_file);
      const isExplicitlyDirty =
        sessionAllMediaDirty || Boolean(dirtyMediaSet?.has(`${ls.session_id}::${entry.id}`));
      if (existingRemote && !isExplicitlyDirty) {
        const entryEpoch = parseIsoEpoch(entry.updated_at);
        const remoteEpoch = existingRemote.modifiedTime
          ? parseIsoEpoch(existingRemote.modifiedTime)
          : Number.MAX_SAFE_INTEGER;
        if (!entryEpoch || remoteEpoch >= entryEpoch + 60_000) {
          return;
        }
      }
      const buf = await invoke<ArrayBuffer>('read_file_bytes', {
        filePath: entry.image_path,
      });
      const bytes = new Uint8Array(buf);
      await uploadMultipartWithMeta(
        token,
        {
          name: entry.image_file,
          mimeType: detectMimeFromBytes(bytes, entry.image_file),
          bytes,
          folderId: remoteFolderId,
          existingFileId: existingRemote?.id,
          localFilePath: entry.image_path,
        },
        signal
      );
    } else if (entry.type === 'video_note' && entry.video_file && entry.video_path) {
      const existingRemote = remoteFileMap.get(entry.video_file);
      const isExplicitlyDirty =
        sessionAllMediaDirty || Boolean(dirtyMediaSet?.has(`${ls.session_id}::${entry.id}`));
      if (existingRemote && !isExplicitlyDirty) {
        const entryEpoch = parseIsoEpoch(entry.updated_at);
        const remoteEpoch = existingRemote.modifiedTime
          ? parseIsoEpoch(existingRemote.modifiedTime)
          : Number.MAX_SAFE_INTEGER;
        if (!entryEpoch || remoteEpoch >= entryEpoch + 60_000) {
          return;
        }
      }
      const buf = await invoke<ArrayBuffer>('read_file_bytes', {
        filePath: entry.video_path,
      });
      const bytes = new Uint8Array(buf);
      await uploadMultipartWithMeta(
        token,
        {
          name: entry.video_file,
          mimeType: entry.mime_type || 'video/mp4',
          bytes,
          folderId: remoteFolderId,
          existingFileId: existingRemote?.id,
          localFilePath: entry.video_path,
        },
        signal
      );
    }
  });

  let localText = await invoke<string>('read_text_file', {
    filePath: `${ls.session_path}/session.json`,
  });
  let mergedUpdatedAt = ls.updated_at || '';
  const existingRemoteJson = remoteFileMap.get('session.json');
  if (existingRemoteJson) {
    try {
      const remoteBytes = await downloadFileBytes(token, existingRemoteJson.id, signal);
      const remoteJson = JSON.parse(new TextDecoder().decode(remoteBytes)) as RawSessionJson;
      const localJson = JSON.parse(localText) as RawSessionJson;
      const { merged } = mergeDesktopSessionJson(localJson, remoteJson, activeTeamLabel);
      mergedUpdatedAt = merged.updated_at || mergedUpdatedAt;
      localText = JSON.stringify(merged, null, 2);
      await invoke('write_session_text_file', {
        rootPath: watchFolder,
        folderName: ls.folder_name,
        fileName: 'session.json',
        content: localText,
      });
    } catch (err) {
      if (err instanceof SyncCancelledError || err instanceof AuthRequiredError) throw err;
      // Fallback to local text if remote parse fails
    }
  }

  const uploadedJson = await uploadMultipartWithMeta(
    token,
    {
      name: 'session.json',
      mimeType: 'application/json',
      bytes: new TextEncoder().encode(localText),
      folderId: remoteFolderId,
      existingFileId: existingRemoteJson?.id,
    },
    signal
  );
  if (uploadedJson.modifiedTime) {
    mtimeCache[`${noteSyncRootId}:${remoteFolderId}`] = {
      mtime: uploadedJson.modifiedTime,
      updatedAt: mergedUpdatedAt,
      sessionId: ls.session_id,
    };
  }
  return remoteFolderId;
}

export interface DesktopSyncOptions {
  signal?: AbortSignal;
  interactiveAuth?: boolean;
  skipPull?: boolean;
  dirtySessionIds?: string[];
  dirtyMediaKeys?: string[];
  activeSessionId?: string | null;
  onSessionPushed?: (sessionId: string) => void;
}

export async function syncDesktopWithGoogleDrive(
  watchFolder: string,
  localSessions: SessionSummary[],
  onProgress?: (msg: string) => void,
  options?: DesktopSyncOptions
): Promise<{ pulled: number; pushed: number; durationMs: number; updatedImagePaths: string[] }> {
  const startedAt = Date.now();
  const signal = options?.signal;
  const token = await authorizeDesktopDrive(options?.interactiveAuth ?? true, signal);
  if (!getDesktopAccountEmail()) {
    void fetchAndCacheDesktopEmail(token, signal);
  }

  const runWithRoot = async (
    forceRootRefresh: boolean
  ): Promise<{ pulled: number; pushed: number; durationMs: number; updatedImagePaths: string[] }> => {
    const batchAbort = new AbortController();
    const onExternalAbort = () => batchAbort.abort();
    if (signal?.aborted) throw new SyncCancelledError();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const batchSignal = batchAbort.signal;
      onProgress?.('Locating Google Drive sync folder...');
      const forceMigrationCheck = Boolean(options?.interactiveAuth);
      const teamSetting = getDesktopTeamFolderSetting();
      const hasTeamSetting = Boolean(teamSetting && teamSetting.toLowerCase() !== 'notesync');
      const [primaryRootId, personalRootId] = hasTeamSetting
        ? await Promise.all([
            resolveDesktopSyncRootFolder(
              token,
              batchSignal,
              forceRootRefresh,
              onProgress,
              forceMigrationCheck
            ),
            resolveDesktopPersonalRootFolder(token, batchSignal, forceRootRefresh),
          ])
        : [
            await resolveDesktopSyncRootFolder(
              token,
              batchSignal,
              forceRootRefresh,
              onProgress,
              forceMigrationCheck
            ),
            '',
          ];
      const activeTeamLabel = hasTeamSetting ? getDesktopTeamDisplayName() || 'Team' : undefined;
      const hasDualRoots = Boolean(
        activeTeamLabel && personalRootId && personalRootId !== primaryRootId
      );

      const mtimeCache = loadDesktopMtimeCache();
      const remoteFolderMap = loadRemoteFolderMap();
      const dedupedSessions = dedupeLocalSessionsById(localSessions);
      const allLocalById = new Map(dedupedSessions.map((s) => [s.session_id, s]));

      let pulled = 0;
      let pushed = 0;
      const pushedIds = new Set<string>();
      const updatedImagePaths: string[] = [];
      const dirtySet = new Set(options?.dirtySessionIds || []);
      const dirtyMediaSet = new Set(options?.dirtyMediaKeys || []);

      const sortPushPriority = (list: SessionSummary[]) => {
        return [...list].sort((a, b) => {
          if (options?.activeSessionId) {
            const aActive = a.session_id === options.activeSessionId;
            const bActive = b.session_id === options.activeSessionId;
            if (aActive !== bActive) return aActive ? -1 : 1;
          }
          return parseIsoEpoch(b.updated_at) - parseIsoEpoch(a.updated_at);
        });
      };

      const pushDirtyBatch = async (
        targets: SessionSummary[],
        rootId: string,
        passTeamLabel?: string,
        remoteByFolder?: Map<string, string>
      ) => {
        if (targets.length === 0) return;
        const sorted = sortPushPriority(targets);
        const [first, ...rest] = sorted;
        const pushOne = async (ls: SessionSummary) => {
          await pushLocalSessionToDrive({
            token,
            watchFolder,
            noteSyncRootId: rootId,
            ls,
            remoteFolderId:
              remoteFolderMap[`${rootId}:${ls.session_id}`] ||
              remoteByFolder?.get(ls.folder_name),
            activeTeamLabel: passTeamLabel,
            dirtyMediaSet,
            mtimeCache,
            remoteFolderMap,
            signal: batchSignal,
            onProgress,
          });
          pushed++;
          pushedIds.add(ls.session_id);
          options?.onSessionPushed?.(ls.session_id);
        };

        await pushOne(first);
        try {
          await runWithConcurrency(rest, 3, pushOne);
        } catch (err) {
          batchAbort.abort();
          throw err;
        }
      };

      // Fast push-only path (used immediately after local edits when skipPull=true)
      if (options?.skipPull && dirtySet.size > 0) {
        const allDirty = dedupedSessions.filter((s) => dirtySet.has(s.session_id));
        if (hasDualRoots) {
          await pushDirtyBatch(
            allDirty.filter((s) => Boolean(s.shared_team)),
            primaryRootId,
            activeTeamLabel
          );
          await pushDirtyBatch(
            allDirty.filter((s) => !s.shared_team),
            personalRootId,
            undefined
          );
        } else {
          await pushDirtyBatch(
            allDirty.filter((s) => !activeTeamLabel || Boolean(s.shared_team)),
            primaryRootId,
            activeTeamLabel
          );
        }
        saveDesktopMtimeCache(mtimeCache);
        saveRemoteFolderMap(remoteFolderMap);
        return { pulled, pushed, durationMs: Date.now() - startedAt, updatedImagePaths };
      }

      const syncRootPass = async (pass: {
        rootId: string;
        remoteFolders: Array<{ id: string; name: string; modifiedTime?: string }>;
        remoteJsonFiles: Array<{ id: string; parents?: string[]; modifiedTime?: string }>;
        localSubset: SessionSummary[];
        passTeamLabel?: string;
        skipTeamTaggedRemotes: boolean;
      }) => {
        const {
          rootId,
          remoteFolders,
          remoteJsonFiles,
          localSubset,
          passTeamLabel,
          skipTeamTaggedRemotes,
        } = pass;

        const folderById = new Map<string, { id: string; name: string; modifiedTime?: string }>();
        const remoteByFolder = new Map<string, string>();
        for (const rf of remoteFolders) {
          if (!rf.name.startsWith('_')) {
            folderById.set(rf.id, rf);
            remoteByFolder.set(rf.name, rf.id);
          }
        }

        // Phase 1: Push explicitly dirty local sessions FIRST (active note first, rest concurrency = 3)
        if (dirtySet.size > 0) {
          const dirtyTargets = localSubset.filter((s) => dirtySet.has(s.session_id));
          await pushDirtyBatch(dirtyTargets, rootId, passTeamLabel, remoteByFolder);
        }

        // Phase 2: Fast incremental pull (mtime cache skip + concurrency = 3)
        const matchedRemotes: Array<{
          folder: { id: string; name: string; modifiedTime?: string };
          jsonFile: { id: string; modifiedTime?: string };
        }> = [];
        const seenFolderIds = new Set<string>();
        for (const jf of remoteJsonFiles) {
          const parentId = jf.parents?.find((p) => folderById.has(p));
          if (!parentId || seenFolderIds.has(parentId)) continue;
          seenFolderIds.add(parentId);
          matchedRemotes.push({
            folder: folderById.get(parentId)!,
            jsonFile: { id: jf.id, modifiedTime: jf.modifiedTime },
          });
        }

        const subsetByFolder = new Map(localSubset.map((s) => [s.folder_name, s]));
        const subsetById = new Map(localSubset.map((s) => [s.session_id, s]));
        const remoteUpdatedMap = new Map<string, string>();
        const remoteFolderById = new Map<string, { id: string; folderName: string }>();

        try {
          await runWithConcurrency(matchedRemotes, 3, async ({ folder: rf, jsonFile }) => {
            if (batchSignal.aborted) throw new SyncCancelledError();
            const cacheKey = `${rootId}:${rf.id}`;
            const cached = mtimeCache[cacheKey];
            const localCandidate =
              (cached ? subsetById.get(cached.sessionId) : undefined) ||
              subsetByFolder.get(rf.name) ||
              (cached ? allLocalById.get(cached.sessionId) : undefined);

            if (skipTeamTaggedRemotes && localCandidate && Boolean(localCandidate.shared_team)) {
              return;
            }

            if (localCandidate && pushedIds.has(localCandidate.session_id)) {
              remoteUpdatedMap.set(localCandidate.session_id, localCandidate.updated_at || '');
              remoteFolderById.set(localCandidate.session_id, { id: rf.id, folderName: rf.name });
              remoteFolderMap[`${rootId}:${localCandidate.session_id}`] = rf.id;
              return;
            }

            const bypassCacheForActive =
              Boolean(options?.interactiveAuth) &&
              Boolean(options?.activeSessionId) &&
              localCandidate?.session_id === options?.activeSessionId;

            if (
              !bypassCacheForActive &&
              cached &&
              jsonFile.modifiedTime &&
              cached.mtime === jsonFile.modifiedTime &&
              localCandidate
            ) {
              try {
                const [localText, localFilesList] = await Promise.all([
                  invoke<string>('read_text_file', {
                    filePath: `${localCandidate.session_path}/session.json`,
                  }),
                  invoke<string[]>('list_folder_files', {
                    folderPath: localCandidate.session_path,
                  }),
                ]);
                const localParsed = JSON.parse(localText) as RawSessionJson;
                const localFileSet = new Set(localFilesList);
                const allMediaPresent = (localParsed.entries || []).every((e) => {
                  if (e.type === 'image_note' && e.image_file) return localFileSet.has(e.image_file);
                  if (e.type === 'video_note' && e.video_file) return localFileSet.has(e.video_file);
                  return true;
                });
                if (allMediaPresent) {
                  const prevRemoteUpdated = remoteUpdatedMap.get(localCandidate.session_id) || '';
                  if (
                    !prevRemoteUpdated ||
                    parseIsoEpoch(prevRemoteUpdated) < parseIsoEpoch(cached.updatedAt)
                  ) {
                    remoteUpdatedMap.set(localCandidate.session_id, cached.updatedAt);
                    remoteFolderById.set(localCandidate.session_id, {
                      id: rf.id,
                      folderName: rf.name,
                    });
                  }
                  remoteFolderMap[`${rootId}:${localCandidate.session_id}`] = rf.id;
                  return;
                }
              } catch {
                // Fall through to full check if local file read fails
              }
            }

            onProgress?.(`Checking ${rf.name}...`);
            const remoteJsonBytes = await downloadFileBytes(token, jsonFile.id, batchSignal);
            const remoteText = new TextDecoder().decode(remoteJsonBytes);
            const remoteJson = JSON.parse(remoteText) as RawSessionJson;
            const remoteId = remoteJson.session_id || rf.name;
            const remoteUpdated = remoteJson.updated_at || '';

            if (
              skipTeamTaggedRemotes &&
              (Boolean(remoteJson.shared_team) || Boolean(allLocalById.get(remoteId)?.shared_team))
            ) {
              return;
            }

            const prevRemoteUpdated = remoteUpdatedMap.get(remoteId) || '';
            if (
              prevRemoteUpdated &&
              parseIsoEpoch(prevRemoteUpdated) >= parseIsoEpoch(remoteUpdated)
            ) {
              return;
            }
            remoteUpdatedMap.set(remoteId, remoteUpdated);
            remoteFolderById.set(remoteId, { id: rf.id, folderName: rf.name });
            remoteFolderMap[`${rootId}:${remoteId}`] = rf.id;

            const localMatch =
              subsetById.get(remoteId) ||
              subsetByFolder.get(rf.name) ||
              allLocalById.get(remoteId);
            const targetFolderName = localMatch?.folder_name || rf.name;

            if (!localMatch) {
              const deletedSet = new Set(remoteJson.deleted_ids || []);
              const cleanedRemote: RawSessionJson = {
                ...remoteJson,
                ...(passTeamLabel
                  ? { shared_team: remoteJson.shared_team || passTeamLabel }
                  : {}),
                entries: (remoteJson.entries || []).filter((e) => !deletedSet.has(e.id)),
              };
              const outText = JSON.stringify(cleanedRemote, null, 2);
              await invoke('write_session_text_file', {
                rootPath: watchFolder,
                folderName: targetFolderName,
                fileName: 'session.json',
                content: outText,
              });
              pulled++;

              const hasMedia = cleanedRemote.entries.some(
                (e) =>
                  (e.type === 'image_note' && Boolean(e.image_file)) ||
                  (e.type === 'video_note' && Boolean(e.video_file))
              );
              if (hasMedia) {
                const remoteFiles = await listFilesInFolder(token, rf.id, batchSignal);
                const mediaFiles = remoteFiles.filter((f) => {
                  const lower = f.name.toLowerCase();
                  return (
                    lower.endsWith('.png') ||
                    lower.endsWith('.jpg') ||
                    lower.endsWith('.jpeg') ||
                    lower.endsWith('.webp') ||
                    lower.endsWith('.mp4') ||
                    lower.endsWith('.mov') ||
                    lower.endsWith('.webm') ||
                    lower.endsWith('.m4v')
                  );
                });
                await runWithConcurrency(mediaFiles, 3, async (f) => {
                  const imgBytes = await downloadFileBytes(token, f.id, batchSignal);
                  await invoke('write_session_file_base64', {
                    rootPath: watchFolder,
                    folderName: targetFolderName,
                    fileName: f.name,
                    contentBase64: uint8ArrayToBase64(imgBytes),
                  });
                });
              }

              if (jsonFile.modifiedTime) {
                mtimeCache[cacheKey] = {
                  mtime: jsonFile.modifiedTime,
                  updatedAt: remoteUpdated,
                  sessionId: remoteId,
                };
              }
            } else {
              const localFilesList = await invoke<string[]>('list_folder_files', {
                folderPath: localMatch.session_path,
              });
              const localFileSet = new Set(localFilesList);
              const localText = await invoke<string>('read_text_file', {
                filePath: `${localMatch.session_path}/session.json`,
              });
              const localJson = JSON.parse(localText) as RawSessionJson;

              const remoteDiffers =
                remoteUpdated !== (localJson.updated_at || '') ||
                remoteJson.entries.length !== localJson.entries.length ||
                (remoteJson.deleted_ids?.length || 0) !== (localJson.deleted_ids?.length || 0) ||
                desktopEntriesSignature(remoteJson.entries) !==
                  desktopEntriesSignature(localJson.entries) ||
                remoteJson.title !== localJson.title ||
                (remoteJson.topic || '') !== (localJson.topic || '') ||
                Boolean(remoteJson.pinned) !== Boolean(localJson.pinned) ||
                JSON.stringify(remoteJson.tags || []) !== JSON.stringify(localJson.tags || []);

              let entriesForMediaCheck = localJson.entries || [];
              const mediaToRefresh = new Set<string>();
              if (remoteDiffers) {
                const { merged, updatedMediaFiles } = mergeDesktopSessionJson(
                  localJson,
                  remoteJson,
                  passTeamLabel
                );
                entriesForMediaCheck = merged.entries;
                for (const mf of updatedMediaFiles) {
                  mediaToRefresh.add(mf);
                }
                await invoke('write_session_text_file', {
                  rootPath: watchFolder,
                  folderName: targetFolderName,
                  fileName: 'session.json',
                  content: JSON.stringify(merged, null, 2),
                });
                pulled++;
              }

              for (const e of entriesForMediaCheck) {
                if (e.type === 'image_note' && e.image_file && !localFileSet.has(e.image_file)) {
                  mediaToRefresh.add(e.image_file);
                }
                if (e.type === 'video_note' && e.video_file && !localFileSet.has(e.video_file)) {
                  mediaToRefresh.add(e.video_file);
                }
              }
              if (mediaToRefresh.size > 0) {
                const remoteFiles = await listFilesInFolder(token, rf.id, batchSignal);
                const toDownload = remoteFiles.filter((f) => mediaToRefresh.has(f.name));
                await runWithConcurrency(toDownload, 3, async (f) => {
                  const imgBytes = await downloadFileBytes(token, f.id, batchSignal);
                  await invoke('write_session_file_base64', {
                    rootPath: watchFolder,
                    folderName: targetFolderName,
                    fileName: f.name,
                    contentBase64: uint8ArrayToBase64(imgBytes),
                  });
                  updatedImagePaths.push(`${localMatch.session_path}/${f.name}`);
                  pulled++;
                });
              }

              if (
                jsonFile.modifiedTime &&
                parseIsoEpoch(remoteUpdated) >= parseIsoEpoch(localMatch.updated_at)
              ) {
                mtimeCache[cacheKey] = {
                  mtime: jsonFile.modifiedTime,
                  updatedAt: remoteUpdated,
                  sessionId: remoteId,
                };
              }
            }
          });
        } catch (err) {
          batchAbort.abort();
          throw err;
        }

        // Push any remaining local sessions in this subset that are newer than remote
        const remainingToPush = localSubset.filter((ls) => {
          if (pushedIds.has(ls.session_id)) return false;
          const remoteUpdated = remoteUpdatedMap.get(ls.session_id) || '';
          return !remoteUpdated || parseIsoEpoch(remoteUpdated) < parseIsoEpoch(ls.updated_at);
        });

        if (remainingToPush.length > 0) {
          try {
            await runWithConcurrency(remainingToPush, 3, async (ls) => {
              await pushLocalSessionToDrive({
                token,
                watchFolder,
                noteSyncRootId: rootId,
                ls,
                remoteFolderId:
                  remoteFolderById.get(ls.session_id)?.id ||
                  remoteFolderMap[`${rootId}:${ls.session_id}`] ||
                  remoteByFolder.get(ls.folder_name),
                activeTeamLabel: passTeamLabel,
                dirtyMediaSet,
                mtimeCache,
                remoteFolderMap,
                signal: batchSignal,
                onProgress,
              });
              pushed++;
              pushedIds.add(ls.session_id);
              options?.onSessionPushed?.(ls.session_id);
            });
          } catch (err) {
            batchAbort.abort();
            throw err;
          }
        }
      };

      // Full 2-way burst sync: fetch folder & session.json index once in parallel
      const noteSyncRootId = primaryRootId;
      let remoteFolders: Array<{ id: string; name: string; modifiedTime?: string }>;
      if (hasDualRoots) {
        const [teamFolders, personalFolders, remoteJsonFiles] = await Promise.all([
          listChildFolders(token, primaryRootId, batchSignal),
          listChildFolders(token, personalRootId, batchSignal),
          listRemoteSessionJsonFiles(token, batchSignal),
        ]);
        remoteFolders = teamFolders;

        await syncRootPass({
          rootId: primaryRootId,
          remoteFolders: teamFolders,
          remoteJsonFiles,
          localSubset: dedupedSessions.filter((s) => Boolean(s.shared_team)),
          passTeamLabel: activeTeamLabel,
          skipTeamTaggedRemotes: false,
        });
        await syncRootPass({
          rootId: personalRootId,
          remoteFolders: personalFolders,
          remoteJsonFiles,
          localSubset: dedupedSessions.filter((s) => !s.shared_team),
          passTeamLabel: undefined,
          skipTeamTaggedRemotes: true,
        });
      } else {
        const [folders, remoteJsonFiles] = await Promise.all([
          listChildFolders(token, primaryRootId, batchSignal),
          listRemoteSessionJsonFiles(token, batchSignal),
        ]);
        remoteFolders = folders;

        await syncRootPass({
          rootId: primaryRootId,
          remoteFolders: folders,
          remoteJsonFiles,
          localSubset: dedupedSessions,
          passTeamLabel: activeTeamLabel,
          skipTeamTaggedRemotes: false,
        });
      }

      saveDesktopMtimeCache(mtimeCache);
      saveRemoteFolderMap(remoteFolderMap);

      // Phase 3: Sync _reports/ files 2-way with Drive
      try {
        const reportsFolderId =
          remoteFolders.find((f) => f.name === '_reports')?.id ||
          (await ensureFolder(token, '_reports', noteSyncRootId, batchSignal));
        const reportFiles = await listFilesInFolder(token, reportsFolderId, batchSignal);

        const syncReportJsonFile = async (fileName: string) => {
          const remoteFile = reportFiles.find((f) => f.name === fileName);
          let localObj: { updatedAt?: string } | null = null;
          let localText: string | null = null;
          try {
            localText = await invoke<string>('read_text_file', {
              filePath: `${watchFolder}/_reports/${fileName}`,
            });
            localObj = JSON.parse(localText) as { updatedAt?: string };
          } catch {
            // Local file does not exist yet
          }

          let remoteObj: { updatedAt?: string } | null = null;
          let remoteText: string | null = null;
          if (remoteFile) {
            const remoteBytes = await downloadFileBytes(token, remoteFile.id, batchSignal);
            remoteText = new TextDecoder().decode(remoteBytes);
            remoteObj = JSON.parse(remoteText) as { updatedAt?: string };
          }

          const localTs = localObj?.updatedAt || '';
          const remoteTs = remoteObj?.updatedAt || '';

          if (remoteText !== null && (!localObj || remoteTs > localTs)) {
            await invoke('write_session_text_file', {
              rootPath: watchFolder,
              folderName: '_reports',
              fileName,
              content: remoteText,
            });
            pulled++;
          } else if (localText !== null && (!remoteObj || localTs > remoteTs)) {
            await uploadMultipart(
              token,
              {
                name: fileName,
                mimeType: 'application/json',
                bytes: new TextEncoder().encode(localText),
                folderId: reportsFolderId,
                existingFileId: remoteFile?.id,
              },
              batchSignal
            );
            pushed++;
          }
        };

        await syncReportJsonFile('current.deck.json');
        await syncReportJsonFile('templates.json');
        await syncReportJsonFile('panel-guides.json');

        const syncMergedReportFile = async <T extends { updatedAt: string }>(
          fileName: string,
          lsKey: string,
          parseFn: (raw: unknown) => T | null,
          mergeFn: (local: T, remote: T) => T
        ) => {
          const remoteFile = reportFiles.find((f) => f.name === fileName);
          let localObj: T | null = null;
          let localText: string | null = null;
          try {
            localText = await invoke<string>('read_text_file', {
              filePath: `${watchFolder}/_reports/${fileName}`,
            });
            localObj = parseFn(JSON.parse(localText));
          } catch {
            // Try localStorage fallback
            try {
              const lsRaw = localStorage.getItem(lsKey);
              if (lsRaw) {
                localObj = parseFn(JSON.parse(lsRaw));
                localText = lsRaw;
              }
            } catch {
              // ignore
            }
          }

          let remoteObj: T | null = null;
          let remoteText: string | null = null;
          if (remoteFile) {
            const remoteBytes = await downloadFileBytes(token, remoteFile.id, batchSignal);
            remoteText = new TextDecoder().decode(remoteBytes);
            remoteObj = parseFn(JSON.parse(remoteText));
          }

          if (localObj && remoteObj) {
            const merged = mergeFn(localObj, remoteObj);
            const mergedText = JSON.stringify(merged, null, 2);
            if (mergedText !== localText) {
              await invoke('write_session_text_file', {
                rootPath: watchFolder,
                folderName: '_reports',
                fileName,
                content: mergedText,
              });
              try {
                localStorage.setItem(lsKey, mergedText);
              } catch {
                // ignore
              }
              pulled++;
            }
            if (mergedText !== remoteText) {
              await uploadMultipart(
                token,
                {
                  name: fileName,
                  mimeType: 'application/json',
                  bytes: new TextEncoder().encode(mergedText),
                  folderId: reportsFolderId,
                  existingFileId: remoteFile?.id,
                },
                batchSignal
              );
              pushed++;
            }
          } else if (remoteObj && remoteText) {
            await invoke('write_session_text_file', {
              rootPath: watchFolder,
              folderName: '_reports',
              fileName,
              content: remoteText,
            });
            try {
              localStorage.setItem(lsKey, remoteText);
            } catch {
              // ignore
            }
            pulled++;
          } else if (localObj && localText) {
            await uploadMultipart(
              token,
              {
                name: fileName,
                mimeType: 'application/json',
                bytes: new TextEncoder().encode(localText),
                folderId: reportsFolderId,
                existingFileId: remoteFile?.id,
              },
              batchSignal
            );
            pushed++;
          }
        };

        await syncMergedReportFile(
          'topic-notebooks.json',
          'notesync_topic_notebooks_v1',
          (raw) => {
            const res = TopicNotebooksStoreSchema.safeParse(raw);
            return res.success ? res.data : null;
          },
          mergeTopicNotebooksStores
        );
        await syncMergedReportFile(
          'deep-analyses.json',
          'notesync_deep_analyses_v1',
          (raw) => {
            const res = DeepAnalysesStoreSchema.safeParse(raw);
            return res.success ? res.data : null;
          },
          mergeDeepAnalysesStores
        );
      } catch (err) {
        if (err instanceof SyncCancelledError || err instanceof AuthRequiredError) throw err;
        // Non-fatal if _reports sync fails
      }

      return { pulled, pushed, durationMs: Date.now() - startedAt, updatedImagePaths };
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  try {
    return await runWithRoot(false);
  } catch (err) {
    if (err instanceof Error && err.message.includes('Drive API 404')) {
      clearCachedDesktopRootFolder();
      return await runWithRoot(true);
    }
    throw err;
  }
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
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
    DRIVE_UPLOAD_TIMEOUT_MS
  );
  const data = (await res.json()) as { id: string; webViewLink?: string };
  const webViewLink = data.webViewLink || `https://docs.google.com/document/d/${data.id}/edit`;
  if (openInExternalBrowser) {
    await invoke('open_external_url', { url: webViewLink });
  }
  return { id: data.id, webViewLink };
}

async function upsertGoogleWorkspaceImportFile(opts: {
  existingFileId?: string;
  title: string;
  sourceMimeType: string;
  targetWorkspaceMimeType: string;
  fallbackUrlPrefix: string;
  content: string;
  openInExternalBrowser?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  const token = await authorizeDesktopDrive();
  const noteSyncRootId = await resolveDesktopSyncRootFolder(token);
  const notebookFolderId = await ensureFolder(token, '_NotebookLM', noteSyncRootId);
  const cleanTitle = opts.title.trim() || 'NoteSync Living Document';

  const doRequest = async (existingFileId?: string): Promise<{ id: string; webViewLink: string }> => {
    const boundary = `-------notesync_living_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const meta: Record<string, unknown> = existingFileId
      ? { name: cleanTitle }
      : {
          name: cleanTitle,
          mimeType: opts.targetWorkspaceMimeType,
          parents: [notebookFolderId],
        };

    const preamble =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${opts.sourceMimeType}\r\n\r\n`;
    const epilogue = `\r\n--${boundary}--`;
    const body = new Blob([preamble, opts.content, epilogue], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const url = existingFileId
      ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`
      : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`;

    const res = await driveFetch(
      url,
      token,
      {
        method: existingFileId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
      DRIVE_UPLOAD_TIMEOUT_MS
    );
    const data = (await res.json()) as { id: string; webViewLink?: string };
    return {
      id: data.id,
      webViewLink: data.webViewLink || `${opts.fallbackUrlPrefix}${data.id}/edit`,
    };
  };

  let result: { id: string; webViewLink: string };
  try {
    result = await doRequest(opts.existingFileId);
  } catch (err) {
    if (opts.existingFileId && err instanceof Error && err.message.includes('Drive API 404')) {
      result = await doRequest(undefined);
    } else {
      throw err;
    }
  }

  if (opts.openInExternalBrowser) {
    await invoke('open_external_url', { url: result.webViewLink });
  }
  return result;
}

export async function upsertLivingGoogleDoc(opts: {
  existingFileId?: string;
  title: string;
  htmlContent: string;
  openInExternalBrowser?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  return upsertGoogleWorkspaceImportFile({
    existingFileId: opts.existingFileId,
    title: opts.title,
    sourceMimeType: 'text/html; charset=UTF-8',
    targetWorkspaceMimeType: 'application/vnd.google-apps.document',
    fallbackUrlPrefix: 'https://docs.google.com/document/d/',
    content: opts.htmlContent,
    openInExternalBrowser: opts.openInExternalBrowser,
  });
}

export async function upsertLivingGoogleSheet(opts: {
  existingFileId?: string;
  title: string;
  csvContent: string;
  openInExternalBrowser?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  return upsertGoogleWorkspaceImportFile({
    existingFileId: opts.existingFileId,
    title: opts.title,
    sourceMimeType: 'text/csv; charset=UTF-8',
    targetWorkspaceMimeType: 'application/vnd.google-apps.spreadsheet',
    fallbackUrlPrefix: 'https://docs.google.com/spreadsheets/d/',
    content: opts.csvContent,
    openInExternalBrowser: opts.openInExternalBrowser,
  });
}

export async function upsertLivingMarkdownFile(opts: {
  existingFileId?: string;
  title: string;
  markdownContent: string;
  openInExternalBrowser?: boolean;
}): Promise<{ id: string; webViewLink: string }> {
  return upsertGoogleWorkspaceImportFile({
    existingFileId: opts.existingFileId,
    title: opts.title,
    sourceMimeType: 'text/markdown; charset=UTF-8',
    targetWorkspaceMimeType: 'text/markdown',
    fallbackUrlPrefix: 'https://drive.google.com/file/d/',
    content: opts.markdownContent,
    openInExternalBrowser: opts.openInExternalBrowser,
  });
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
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
    DRIVE_UPLOAD_TIMEOUT_MS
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
  const personalRootId = await resolveDesktopPersonalRootFolder(token);
  const id =
    cleanName.toLowerCase() === 'notesync'
      ? personalRootId
      : await ensureFolder(token, cleanName, personalRootId);
  if (id !== personalRootId) {
    await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, id);
  }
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
  if (!raw || raw.toLowerCase() === 'notesync') {
    return resolveDesktopPersonalRootFolder(token);
  }
  const direct = extractDriveFolderId(raw);
  if (direct) return direct;
  const existingInRoot = await findFolder(token, raw, undefined);
  if (existingInRoot) return existingInRoot;
  const personalRootId = await resolveDesktopPersonalRootFolder(token);
  return ensureFolder(token, raw, personalRootId);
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
