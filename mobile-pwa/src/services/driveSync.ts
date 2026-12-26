import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { App as CapApp } from '@capacitor/app';
import { buildSessionJson, db } from '../db';
import type { LocalSession, SessionJson, SyncResultStats } from '../types';
import {
  loadDeepAnalysesStoreLocal,
  loadTopicNotebooksStoreLocal,
  mergeDeepAnalysesStores,
  mergeTopicNotebooksStores,
  saveDeepAnalysesStoreLocal,
  saveTopicNotebooksStoreLocal,
  type TopicNotebookRecord,
  upsertTopicNotebookLocal,
} from './aiNotebookStore';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const TEAM_FOLDER_STORAGE_KEY = 'notesync_team_folder';
const TEAM_FOLDER_NAME_STORAGE_KEY = 'notesync_team_folder_name';
const NOTESYNC_ROOT_FOLDER_NAME = 'NoteSync';
const CACHED_ROOT_FOLDER_KEY = 'notesync_cached_root_folder_v2';
const LEGACY_CACHED_ROOT_FOLDER_KEY = 'notesync_cached_root_folder_v1';
const CACHED_PERSONAL_ROOT_FOLDER_KEY = 'notesync_cached_personal_root_folder_v1';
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
const CLIENT_ID_STORAGE_KEY = 'linelog_google_client_id';
const ANDROID_CLIENT_ID_STORAGE_KEY = 'linelog_google_android_client_id';
const IOS_CLIENT_ID_STORAGE_KEY = 'linelog_google_ios_client_id';
const REFRESH_TOKEN_KEY = 'linelog_google_refresh_token';
const ACCESS_TOKEN_KEY = 'linelog_google_access_token';
const ACCESS_TOKEN_EXP_KEY = 'linelog_google_access_token_exp';
const ACCOUNT_EMAIL_KEY = 'linelog_google_account_email';
const AUTH_LINKED_KEY = 'linelog_google_auth_linked';
const ANDROID_REDIRECT_URI = 'com.notesync.mobile:/oauth2redirect';
const NOTESYNC_AUTH_BACKUP_DB = 'notesync_auth_backup_v1';
const NOTESYNC_AUTH_BACKUP_STORE = 'kv';
const NOTESYNC_AUTH_BACKUP_KEY = 'google_auth';

interface MobileAuthBackup {
  accessToken?: string;
  accessTokenExp?: number;
  refreshToken?: string;
  email?: string;
  authLinked?: boolean;
  updatedAt: number;
}

const PROBE_TIMEOUT_MS = 4_000;
const TOKEN_REFRESH_TIMEOUT_MS = 8_000;
const DRIVE_JSON_TIMEOUT_MS = 12_000;
const DRIVE_UPLOAD_TIMEOUT_MS = 45_000;
const DRIVE_RESUMABLE_UPLOAD_TIMEOUT_MS = 120_000;
const RESUMABLE_THRESHOLD_BYTES = 4 * 1024 * 1024;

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

export class AuthRequiredError extends Error {
  constructor(message = 'Google session expired — tap Reconnect to sync pending notes.') {
    super(message);
    this.name = 'AuthRequiredError';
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
      throw new OfflineError('Sync timed out — will retry automatically');
    }
    if (err instanceof TypeError) {
      throw new OfflineError('Network unreachable — saved locally, will sync when online');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function probeNetworkConnectivity(
  signal?: AbortSignal,
  _strictWeakCheck = true,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<void> {
  if (!navigator.onLine && !Capacitor.isNativePlatform()) {
    throw new OfflineError();
  }
  try {
    // Lightweight probe to Google Drive API; any HTTP response (even 401) proves connectivity
    await fetchWithTimeout(
      `${DRIVE_API}/about?fields=user`,
      { method: 'GET', cache: 'no-store' },
      timeoutMs,
      signal
    );
  } catch (err) {
    if (err instanceof SyncCancelledError) {
      throw err;
    }
    throw new OfflineError('Weak or unreachable internet — pending sync');
  }
}

export async function isInternetReachable(
  signal?: AbortSignal,
  timeoutMs = 2_500
): Promise<boolean> {
  try {
    await probeNetworkConnectivity(signal, true, timeoutMs);
    return true;
  } catch (err) {
    if (err instanceof SyncCancelledError) throw err;
    return false;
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
            hint?: string;
            callback: (resp: TokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => TokenClient;
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
}

let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;
let inFlightRefreshPromise: Promise<string | null> | null = null;
let inFlightBackupHydratePromise: Promise<boolean> | null = null;

function openAuthBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(NOTESYNC_AUTH_BACKUP_DB, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(NOTESYNC_AUTH_BACKUP_STORE)) {
        idb.createObjectStore(NOTESYNC_AUTH_BACKUP_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open auth backup DB'));
  });
}

async function persistMobileAuthBackup(): Promise<void> {
  try {
    const expRaw = Number(localStorage.getItem(ACCESS_TOKEN_EXP_KEY) || '0');
    const record: MobileAuthBackup = {
      accessToken: localStorage.getItem(ACCESS_TOKEN_KEY) || undefined,
      accessTokenExp: Number.isFinite(expRaw) && expRaw > 0 ? expRaw : undefined,
      refreshToken: localStorage.getItem(REFRESH_TOKEN_KEY) || undefined,
      email: localStorage.getItem(ACCOUNT_EMAIL_KEY) || undefined,
      authLinked: localStorage.getItem(AUTH_LINKED_KEY) === '1',
      updatedAt: Date.now(),
    };
    const idb = await openAuthBackupDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(NOTESYNC_AUTH_BACKUP_STORE, 'readwrite');
      tx.objectStore(NOTESYNC_AUTH_BACKUP_STORE).put(record, NOTESYNC_AUTH_BACKUP_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to write auth backup'));
    });
    idb.close();
  } catch {
    // Ignore backup errors (e.g. private browsing or restricted WebView)
  }
}

async function clearMobileAuthBackup(): Promise<void> {
  try {
    const idb = await openAuthBackupDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(NOTESYNC_AUTH_BACKUP_STORE, 'readwrite');
      tx.objectStore(NOTESYNC_AUTH_BACKUP_STORE).delete(NOTESYNC_AUTH_BACKUP_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete auth backup'));
    });
    idb.close();
  } catch {
    // Ignore backup clear errors
  }
}

export async function hydrateMobileAuthFromBackup(): Promise<boolean> {
  if (inFlightBackupHydratePromise) {
    return inFlightBackupHydratePromise;
  }
  inFlightBackupHydratePromise = (async () => {
    try {
      const idb = await openAuthBackupDb();
      const data = await new Promise<MobileAuthBackup | undefined>((resolve, reject) => {
        const tx = idb.transaction(NOTESYNC_AUTH_BACKUP_STORE, 'readonly');
        const req = tx.objectStore(NOTESYNC_AUTH_BACKUP_STORE).get(NOTESYNC_AUTH_BACKUP_KEY);
        req.onsuccess = () => resolve(req.result as MobileAuthBackup | undefined);
        req.onerror = () => reject(req.error || new Error('Failed to read auth backup'));
      });
      idb.close();
      if (!data || typeof data !== 'object') return false;

      let changed = false;
      if (data.refreshToken && !localStorage.getItem(REFRESH_TOKEN_KEY)) {
        localStorage.setItem(REFRESH_TOKEN_KEY, data.refreshToken);
        changed = true;
      }
      const localExp = Number(localStorage.getItem(ACCESS_TOKEN_EXP_KEY) || '0');
      const backupExp = Number(data.accessTokenExp || 0);
      if (data.accessToken && Number.isFinite(backupExp) && backupExp > Date.now() + 30_000) {
        if (!localStorage.getItem(ACCESS_TOKEN_KEY) || backupExp > localExp) {
          localStorage.setItem(ACCESS_TOKEN_KEY, data.accessToken);
          localStorage.setItem(ACCESS_TOKEN_EXP_KEY, String(backupExp));
          cachedAccessToken = data.accessToken;
          tokenExpiresAt = backupExp;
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
    return await inFlightBackupHydratePromise;
  } finally {
    inFlightBackupHydratePromise = null;
  }
}

try {
  const storedToken = localStorage.getItem(ACCESS_TOKEN_KEY);
  const storedExp = Number(localStorage.getItem(ACCESS_TOKEN_EXP_KEY) || '0');
  if (storedToken && Number.isFinite(storedExp) && Date.now() < storedExp - 30_000) {
    cachedAccessToken = storedToken;
    tokenExpiresAt = storedExp;
  }
} catch {
  // Ignore storage read error
}

const DEFAULT_WEB_CLIENT_ID =
  '681528401198-9cg693hs9ojgn8m1i0daj54j5pgmu0bu.apps.googleusercontent.com';
const DEFAULT_ANDROID_CLIENT_ID =
  '681528401198-ts6k9kjseru4ev2fsej594o043g53bf4.apps.googleusercontent.com';
const DEFAULT_IOS_CLIENT_ID =
  '681528401198-ehrh5roct897hq90ui4uehri9a4c65bp.apps.googleusercontent.com';

function persistAccessToken(token: string, expiresInSec?: number): void {
  const expiresAt = Date.now() + (expiresInSec ?? 3600) * 1000;
  cachedAccessToken = token;
  tokenExpiresAt = expiresAt;
  try {
    localStorage.setItem(ACCESS_TOKEN_KEY, token);
    localStorage.setItem(ACCESS_TOKEN_EXP_KEY, String(expiresAt));
    localStorage.setItem(AUTH_LINKED_KEY, '1');
  } catch {
    // Ignore storage quota errors
  }
  void persistMobileAuthBackup();
}

function clearAccessToken(): void {
  cachedAccessToken = null;
  tokenExpiresAt = 0;
  try {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(ACCESS_TOKEN_EXP_KEY);
  } catch {
    // Ignore storage errors
  }
}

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
    return DEFAULT_IOS_CLIENT_ID;
  }
  const stored = localStorage.getItem(ANDROID_CLIENT_ID_STORAGE_KEY)?.trim();
  if (stored) return stored;
  return (
    (import.meta.env.VITE_GOOGLE_ANDROID_CLIENT_ID as string | undefined)?.trim() ||
    DEFAULT_ANDROID_CLIENT_ID
  );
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

export function shouldRefreshMobileTokenSoon(leadTimeMs = 10 * 60 * 1000): boolean {
  if (Capacitor.isNativePlatform()) {
    const hasRefresh = Boolean(localStorage.getItem(REFRESH_TOKEN_KEY));
    if (!hasRefresh) return false;
    return !cachedAccessToken || Date.now() >= tokenExpiresAt - leadTimeMs;
  }
  if (!hasEverLinkedGoogleAuth()) return false;
  return !cachedAccessToken || Date.now() >= tokenExpiresAt - leadTimeMs;
}

export function hasStoredGoogleAuth(): boolean {
  return hasValidAccessToken() || Boolean(localStorage.getItem(REFRESH_TOKEN_KEY));
}

export function hasEverLinkedGoogleAuth(): boolean {
  return hasStoredGoogleAuth() || localStorage.getItem(AUTH_LINKED_KEY) === '1';
}

export function getStoredGoogleEmail(): string {
  return (localStorage.getItem(ACCOUNT_EMAIL_KEY) || '').trim();
}

async function fetchAndCacheGoogleUserEmail(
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
    if (!res.ok) return getStoredGoogleEmail();
    const data = (await res.json()) as {
      user?: { emailAddress?: string; displayName?: string };
    };
    const email = data.user?.emailAddress?.trim() || '';
    if (email) {
      localStorage.setItem(ACCOUNT_EMAIL_KEY, email);
      void persistMobileAuthBackup();
    }
    return email || getStoredGoogleEmail();
  } catch {
    return getStoredGoogleEmail();
  }
}

export function signOutGoogle(): void {
  if (cachedAccessToken && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(cachedAccessToken, () => {});
  }
  clearAccessToken();
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(ACCOUNT_EMAIL_KEY);
  localStorage.removeItem(AUTH_LINKED_KEY);
  clearCachedRootFolder();
  void clearMobileAuthBackup();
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
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }
  const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;

  inFlightRefreshPromise = (async () => {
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
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      if (
        res.status === 400 &&
        (errData.error === 'invalid_grant' || errData.error === 'unauthorized_client')
      ) {
        localStorage.removeItem(REFRESH_TOKEN_KEY);
        clearAccessToken();
        return null;
      }
      throw new OfflineError('Unable to refresh Google session right now — will retry');
    }
    const data = (await res.json()) as TokenResponse;
    if (!data.access_token) return null;
    persistAccessToken(data.access_token, data.expires_in);
    if (data.refresh_token) {
      localStorage.setItem(REFRESH_TOKEN_KEY, data.refresh_token);
      void persistMobileAuthBackup();
    }
    return data.access_token;
  })();

  try {
    return await inFlightRefreshPromise;
  } finally {
    inFlightRefreshPromise = null;
  }
}

function matchesNativeRedirectUri(eventUrl: string, expectedRedirectUri: string): boolean {
  if (eventUrl.startsWith(expectedRedirectUri)) return true;
  try {
    const actual = new URL(eventUrl);
    const expected = new URL(expectedRedirectUri);
    return (
      actual.protocol === expected.protocol &&
      actual.pathname.includes('oauth2redirect')
    );
  } catch {
    return false;
  }
}

async function requestNativeAndroidAccessToken(
  interactive: boolean,
  signal?: AbortSignal
): Promise<string> {
  const androidClientId = getGoogleAndroidClientId();
  if (!androidClientId) {
    throw new Error(
      'Missing Android OAuth Client ID. Open Settings to paste your Google Android Client ID.'
    );
  }

  const refreshed = await refreshNativeAccessToken(androidClientId, signal);
  if (refreshed) return refreshed;

  if (!interactive) {
    throw new AuthRequiredError('Google session expired — tap Reconnect to sync pending notes.');
  }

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
    let urlHandle: { remove: () => Promise<void> } | null = null;
    let browserFinishHandle: { remove: () => Promise<void> } | null = null;
    let cancelGraceTimer: number | null = null;

    const cleanup = () => {
      if (cancelGraceTimer !== null) {
        window.clearTimeout(cancelGraceTimer);
        cancelGraceTimer = null;
      }
      void Browser.close().catch(() => {});
      void urlHandle?.remove().catch(() => {});
      void browserFinishHandle?.remove().catch(() => {});
    };

    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Google Sign-In timed out.'));
      }
    }, 120_000);

    const setupAndOpen = async () => {
      urlHandle = await CapApp.addListener('appUrlOpen', (event) => {
        if (!matchesNativeRedirectUri(event.url, redirectUri)) return;
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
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

      browserFinishHandle = await Browser.addListener('browserFinished', () => {
        if (settled || cancelGraceTimer !== null) return;
        // Android Chrome Custom Tabs can emit browserFinished slightly before appUrlOpen arrives
        cancelGraceTimer = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            cleanup();
            reject(new Error('Google Sign-In was cancelled.'));
          }
        }, 1500);
      });

      await Browser.open({ url: authUrl.toString() });
    };

    void setupAndOpen().catch((err) => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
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

  persistAccessToken(tokenData.access_token, tokenData.expires_in);
  if (tokenData.refresh_token) {
    localStorage.setItem(REFRESH_TOKEN_KEY, tokenData.refresh_token);
  }
  localStorage.setItem(AUTH_LINKED_KEY, '1');
  void persistMobileAuthBackup();
  void fetchAndCacheGoogleUserEmail(tokenData.access_token);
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
    return requestNativeAndroidAccessToken(interactive, signal);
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

  const hint = getStoredGoogleEmail() || undefined;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutMs = interactive ? 120_000 : 15_000;
    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => finishError(new SyncCancelledError());
    const timer = window.setTimeout(() => {
      finishError(
        interactive
          ? new Error('Google Sign-In timed out.')
          : new AuthRequiredError('Google session expired — tap Reconnect to sync pending notes.')
      );
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      hint,
      callback: (resp: TokenResponse) => {
        if (settled) return;
        if (resp.error || !resp.access_token) {
          finishError(
            interactive
              ? new Error(resp.error_description || resp.error || 'OAuth sign-in failed')
              : new AuthRequiredError(
                  'Google session expired — tap Reconnect to sync pending notes.'
                )
          );
          return;
        }
        settled = true;
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        persistAccessToken(resp.access_token, resp.expires_in);
        void fetchAndCacheGoogleUserEmail(resp.access_token);
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        finishError(
          interactive
            ? new Error(err?.message || err?.type || 'OAuth sign-in failed')
            : new AuthRequiredError(
                'Google session expired — tap Reconnect to sync pending notes.'
              )
        );
      },
    });
    try {
      client.requestAccessToken({ prompt: interactive ? 'consent' : '' });
    } catch (err) {
      finishError(
        interactive
          ? err instanceof Error
            ? err
            : new Error('OAuth sign-in failed')
          : new AuthRequiredError('Google session expired — tap Reconnect to sync pending notes.')
      );
    }
  });
}

async function waitForGoogleGis(timeoutMs = 5_000, signal?: AbortSignal): Promise<boolean> {
  if (window.google?.accounts?.oauth2) return true;
  if (signal?.aborted) return false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return false;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
    if (window.google?.accounts?.oauth2) return true;
  }
  return Boolean(window.google?.accounts?.oauth2);
}

export async function refreshMobileSessionSilently(
  signal?: AbortSignal
): Promise<string | null> {
  if (hasValidAccessToken() && !shouldRefreshMobileTokenSoon()) {
    return cachedAccessToken;
  }
  if (Capacitor.isNativePlatform()) {
    try {
      return await refreshNativeAccessToken(getGoogleAndroidClientId(), signal);
    } catch (err) {
      if (err instanceof SyncCancelledError) throw err;
      return null;
    }
  }
  if (!hasEverLinkedGoogleAuth()) {
    return null;
  }
  const gisReady = await waitForGoogleGis(5_000, signal);
  if (signal?.aborted) {
    throw new SyncCancelledError();
  }
  if (!gisReady) {
    return null;
  }
  try {
    return await requestGoogleAccessToken(false, signal);
  } catch (err) {
    if (err instanceof SyncCancelledError) throw err;
    return null;
  }
}

async function driveFetch(
  url: string,
  token: string,
  init: RequestInit = {},
  timeoutMs = DRIVE_JSON_TIMEOUT_MS,
  signal?: AbortSignal,
  allow401Retry = true
): Promise<Response> {
  const activeToken = cachedAccessToken && hasValidAccessToken() ? cachedAccessToken : token;
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${activeToken}`);
  const res = await fetchWithTimeout(url, { ...init, headers }, timeoutMs, signal);

  if (res.status === 401) {
    clearAccessToken();
    if (allow401Retry && Capacitor.isNativePlatform()) {
      const refreshed = await refreshNativeAccessToken(getGoogleAndroidClientId(), signal);
      if (refreshed) {
        return driveFetch(url, refreshed, init, timeoutMs, signal, false);
      }
      throw new AuthRequiredError('Google session expired — tap Reconnect to continue syncing.');
    }
    if (allow401Retry) {
      throw new AuthRequiredError('Google session expired — tap Reconnect to continue syncing.');
    }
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
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&orderBy=createdTime&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
  const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  return data.files?.[0]?.id ?? null;
}

async function ensureFolderWithStatus(
  token: string,
  name: string,
  parentId?: string,
  signal?: AbortSignal
): Promise<{ id: string; isNew: boolean }> {
  const existing = await findFolder(token, name, parentId, signal);
  if (existing) return { id: existing, isNew: false };

  const metadata: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const res = await driveFetch(
    `${DRIVE_API}/files?fields=id&supportsAllDrives=true`,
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
  return { id: created.id, isNew: true };
}

async function ensureFolder(
  token: string,
  name: string,
  parentId?: string,
  signal?: AbortSignal
): Promise<string> {
  const { id } = await ensureFolderWithStatus(token, name, parentId, signal);
  return id;
}

async function listChildFolders(
  token: string,
  parentId: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; name: string; modifiedTime?: string }>> {
  const q = `'${escapeDriveQuery(
    parentId
  )}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const results: Array<{ id: string; name: string; modifiedTime?: string }> = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime),nextPageToken&orderBy=modifiedTime%20desc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${tokenParam}`;
    const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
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
  const q = `'${escapeDriveQuery(folderId)}' in parents and trashed = false`;
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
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
  // Fetch up to 3 pages (600 notes) ordered newest modified first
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

async function downloadFileBlob(
  token: string,
  fileId: string,
  signal?: AbortSignal
): Promise<Blob> {
  const res = await driveFetch(
    `${DRIVE_API}/files/${fileId}?alt=media&supportsAllDrives=true`,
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
  const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await driveFetch(url, token, {}, DRIVE_JSON_TIMEOUT_MS, signal);
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function uploadResumableFile(
  token: string,
  opts: {
    name: string;
    mimeType: string;
    blob: Blob;
    folderId: string;
    existingFileId?: string | null;
  },
  signal?: AbortSignal
): Promise<{ id: string; modifiedTime?: string }> {
  const metadata: Record<string, unknown> = {
    name: opts.name,
    mimeType: opts.mimeType,
  };
  if (!opts.existingFileId) {
    metadata.parents = [opts.folderId];
  }

  const initUrl = opts.existingFileId
    ? `${DRIVE_UPLOAD_API}/files/${opts.existingFileId}?uploadType=resumable&supportsAllDrives=true&fields=id,modifiedTime`
    : `${DRIVE_UPLOAD_API}/files?uploadType=resumable&supportsAllDrives=true&fields=id,modifiedTime`;

  const initRes = await driveFetch(
    initUrl,
    token,
    {
      method: opts.existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': opts.mimeType,
        'X-Upload-Content-Length': String(opts.blob.size),
      },
      body: JSON.stringify(metadata),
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
      headers: {
        'Content-Type': opts.mimeType,
      },
      body: opts.blob,
    },
    DRIVE_RESUMABLE_UPLOAD_TIMEOUT_MS,
    signal
  );

  if (!putRes.ok) {
    const body = await putRes.text().catch(() => '');
    throw new Error(`Drive API ${putRes.status}: ${body || putRes.statusText}`);
  }
  const data = (await putRes.json()) as { id: string; modifiedTime?: string };
  return { id: data.id, modifiedTime: data.modifiedTime };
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
): Promise<{ id: string; modifiedTime?: string }> {
  const doUpload = async (existingFileId?: string | null) => {
    const effectiveOpts = { ...opts, existingFileId };
    if (effectiveOpts.blob.size > RESUMABLE_THRESHOLD_BYTES) {
      return uploadResumableFile(token, effectiveOpts, signal);
    }

    const boundary = `-------linelog_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const metadata: Record<string, unknown> = {
      name: effectiveOpts.name,
      mimeType: effectiveOpts.mimeType,
    };
    if (!effectiveOpts.existingFileId) {
      metadata.parents = [effectiveOpts.folderId];
    }

    const preamble =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${effectiveOpts.mimeType}\r\n\r\n`;
    const epilogue = `\r\n--${boundary}--`;

    const multipartBody = new Blob([preamble, effectiveOpts.blob, epilogue], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const url = effectiveOpts.existingFileId
      ? `${DRIVE_UPLOAD_API}/files/${effectiveOpts.existingFileId}?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime`
      : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime`;

    const res = await driveFetch(
      url,
      token,
      {
        method: effectiveOpts.existingFileId ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      },
      DRIVE_UPLOAD_TIMEOUT_MS,
      signal
    );
    const data = (await res.json()) as { id: string; modifiedTime?: string };
    return { id: data.id, modifiedTime: data.modifiedTime };
  };

  try {
    return await doUpload(opts.existingFileId);
  } catch (err) {
    if (opts.existingFileId && err instanceof Error && err.message.includes('Drive API 404')) {
      return doUpload(null);
    }
    throw err;
  }
}

function parseIsoEpoch(ts?: string | null): number {
  if (!ts) return 0;
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : 0;
}

function entriesSignature(entries: SessionJson['entries']): string {
  return entries
    .map((e) => {
      const media =
        e.type === 'image_note'
          ? `${e.image_file || ''}:${e.image_url || ''}`
          : e.type === 'video_note'
            ? e.video_file || ''
            : '';
      return `${e.id}:${e.updated_at || ''}:${media}`;
    })
    .join('|');
}

function mergeSessionJson(
  local: LocalSession,
  remote: SessionJson
): {
  merged: LocalSession;
  hasRemoteAdditions: boolean;
  updatedMediaFiles: Set<string>;
  deletedSet: Set<string>;
} {
  const deletedIds = Array.from(
    new Set([...(local.deleted_ids || []), ...(remote.deleted_ids || [])])
  );
  const deletedSet = new Set(deletedIds);

  const remoteById = new Map(remote.entries.map((e) => [e.id, e]));
  const localById = new Map(local.entries.map((e) => [e.id, e]));
  const remoteIsNewer = parseIsoEpoch(remote.updated_at) > parseIsoEpoch(local.updated_at);

  const mergedEntries: LocalSession['entries'] = [];
  const updatedMediaFiles = new Set<string>();
  let hasRemoteAdditions = false;

  const recordRemoteMediaIfChanged = (
    re: SessionJson['entries'][number],
    le?: LocalSession['entries'][number]
  ) => {
    const reMedia =
      re.type === 'image_note'
        ? re.image_file
        : re.type === 'video_note'
          ? re.video_file
          : undefined;
    if (!reMedia) return;
    if (!le) {
      updatedMediaFiles.add(reMedia);
      return;
    }
    const leMedia =
      le.type === 'image_note'
        ? le.image_file
        : le.type === 'video_note'
          ? le.video_file
          : undefined;
    if ((re.updated_at || '') !== (le.updated_at || '') || reMedia !== (leMedia || '')) {
      updatedMediaFiles.add(reMedia);
    }
  };

  if (remoteIsNewer) {
    // Preserve remote entry order when remote session timestamp is newer (e.g. reordered on Mac)
    for (const re of remote.entries) {
      if (deletedSet.has(re.id)) continue;
      const le = localById.get(re.id);
      if (le) {
        let pickRemote = true;
        if (le.updated_at && re.updated_at) {
          const reEp = parseIsoEpoch(re.updated_at);
          const leEp = parseIsoEpoch(le.updated_at);
          pickRemote = le.sync_status === 'pending' ? reEp > leEp : reEp >= leEp;
        } else if (le.sync_status === 'pending' && re.sync_status === 'synced') {
          pickRemote = false;
        }
        if (pickRemote) {
          mergedEntries.push({ ...re, sync_status: 'synced' as const });
          recordRemoteMediaIfChanged(re, le);
          hasRemoteAdditions = true;
        } else {
          mergedEntries.push(le);
        }
      } else {
        mergedEntries.push({ ...re, sync_status: 'synced' as const });
        recordRemoteMediaIfChanged(re);
        hasRemoteAdditions = true;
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
          mergedEntries.push({ ...re, sync_status: 'synced' as const });
          recordRemoteMediaIfChanged(re, le);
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
      recordRemoteMediaIfChanged(re);
      hasRemoteAdditions = true;
    }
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

  return { merged, hasRemoteAdditions, updatedMediaFiles, deletedSet };
}

export function sessionNeedsUpload(session: LocalSession): boolean {
  return (
    !session.drive_json_file_id ||
    Boolean(session.local_dirty) ||
    session.entries.some((e) => e.sync_status !== 'synced')
  );
}

export function countPendingWork(sessions: LocalSession[]): {
  pendingSessions: number;
  pendingEntries: number;
} {
  let pendingSessions = 0;
  let pendingEntries = 0;
  for (const s of sessions) {
    const unsyncedEntries = s.entries.filter((e) => e.sync_status !== 'synced').length;
    if (unsyncedEntries > 0 || !s.drive_json_file_id || Boolean(s.local_dirty)) {
      pendingSessions++;
      pendingEntries += Math.max(unsyncedEntries, s.local_dirty || !s.drive_json_file_id ? 1 : 0);
    }
  }
  return { pendingSessions, pendingEntries };
}

async function cleanupDeletedImages(
  sessionId: string,
  entries: LocalSession['entries'],
  deletedSet: Set<string>
): Promise<void> {
  if (deletedSet.size === 0) return;
  const localImgs = await db.images.where('session_id').equals(sessionId).toArray();
  const activeMediaFiles = new Set<string>();
  for (const e of entries) {
    if (e.type === 'image_note' && e.image_file) activeMediaFiles.add(e.image_file);
    else if (e.type === 'video_note' && e.video_file) activeMediaFiles.add(e.video_file);
  }
  for (const img of localImgs) {
    if (!activeMediaFiles.has(img.image_file)) {
      const entryIdFromFile = img.image_file
        .replace(/_annot\.(png|jpe?g|webp)$/i, '')
        .replace(/_video\.[a-z0-9]+$/i, '');
      if (deletedSet.has(entryIdFromFile)) {
        await db.images.delete(img.key);
      }
    }
  }
}

function inferImageMime(fileName: string, blob?: Blob): string {
  if (blob?.type) return blob.type;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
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

/**
 * Merges a freshly uploaded/synced session snapshot back into whatever is currently
 * stored in IndexedDB so concurrent local edits (e.g. a 2nd image added while the 1st
 * image was mid-upload) are NEVER overwritten or lost.
 */
function reconcileSyncedWithCurrentDb(
  currentInDb: LocalSession,
  syncedSnapshot: LocalSession,
  uploadedEntryVersions: Map<string, string | undefined>
): LocalSession {
  const deletedIds = Array.from(
    new Set([...(syncedSnapshot.deleted_ids || []), ...(currentInDb.deleted_ids || [])])
  );
  const deletedSet = new Set(deletedIds);

  const seenIds = new Set<string>();
  const finalEntries: LocalSession['entries'] = [];
  let hasRemainingLocalChanges = false;

  // Start from syncedSnapshot order, upgrading any entry that was modified concurrently in DB
  for (const se of syncedSnapshot.entries) {
    if (deletedSet.has(se.id)) continue;
    seenIds.add(se.id);
    const ce = currentInDb.entries.find((e) => e.id === se.id);
    if (ce && ce.sync_status !== 'synced') {
      const uploadedVersion = uploadedEntryVersions.get(ce.id);
      const changedSinceUpload =
        !uploadedEntryVersions.has(ce.id) || (ce.updated_at || '') !== (uploadedVersion || '');
      if (changedSinceUpload) {
        finalEntries.push(ce);
        hasRemainingLocalChanges = true;
        continue;
      }
    }
    finalEntries.push({ ...se, sync_status: 'synced' as const });
  }

  // Append any brand-new entries added locally to currentInDb while upload was in flight
  for (const ce of currentInDb.entries) {
    if (deletedSet.has(ce.id) || seenIds.has(ce.id)) continue;
    seenIds.add(ce.id);
    finalEntries.push(ce);
    if (ce.sync_status !== 'synced') {
      hasRemainingLocalChanges = true;
    }
  }

  const localHasNewerDeletions = (currentInDb.deleted_ids || []).some(
    (id) => !(syncedSnapshot.deleted_ids || []).includes(id)
  );
  const localMetaNewer = (currentInDb.updated_at || '') > (syncedSnapshot.updated_at || '');
  const syncedCommonOrder = syncedSnapshot.entries
    .filter((e) => !deletedSet.has(e.id) && currentInDb.entries.some((ce) => ce.id === e.id))
    .map((e) => e.id)
    .join('|');
  const localCommonOrder = currentInDb.entries
    .filter((e) => !deletedSet.has(e.id) && syncedSnapshot.entries.some((se) => se.id === e.id))
    .map((e) => e.id)
    .join('|');
  const localReordered =
    syncedCommonOrder !== localCommonOrder &&
    (Boolean(currentInDb.local_dirty) || localMetaNewer);

  if (localReordered) {
    const syncedById = new Map(syncedSnapshot.entries.map((e) => [e.id, e]));
    const reorderedEntries: LocalSession['entries'] = [];
    for (const ce of currentInDb.entries) {
      if (deletedSet.has(ce.id)) continue;
      const se = syncedById.get(ce.id);
      if (!se) {
        reorderedEntries.push(ce);
        if (ce.sync_status !== 'synced') hasRemainingLocalChanges = true;
        continue;
      }
      if (ce.sync_status !== 'synced') {
        const uploadedVersion = uploadedEntryVersions.get(ce.id);
        const changedSinceUpload =
          !uploadedEntryVersions.has(ce.id) || (ce.updated_at || '') !== (uploadedVersion || '');
        if (changedSinceUpload) {
          reorderedEntries.push(ce);
          hasRemainingLocalChanges = true;
          continue;
        }
      }
      reorderedEntries.push({ ...se, sync_status: 'synced' as const });
    }
    finalEntries.length = 0;
    finalEntries.push(...reorderedEntries);
    hasRemainingLocalChanges = true;
  }

  if (localMetaNewer || localHasNewerDeletions) {
    hasRemainingLocalChanges = true;
  }

  const metaSource = localMetaNewer ? currentInDb : syncedSnapshot;
  return {
    ...syncedSnapshot,
    title: metaSource.title,
    tags: metaSource.tags,
    topic: metaSource.topic,
    pinned: metaSource.pinned,
    shared_team: metaSource.shared_team,
    updated_at: localMetaNewer ? currentInDb.updated_at : syncedSnapshot.updated_at,
    ...(deletedIds.length > 0 ? { deleted_ids: deletedIds } : { deleted_ids: undefined }),
    entries: finalEntries,
    local_dirty: hasRemainingLocalChanges,
  };
}

async function uploadSessionPending(
  token: string,
  noteSyncRootId: string,
  session: LocalSession,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
): Promise<{ session: LocalSession; uploaded: boolean }> {
  if (signal?.aborted) throw new SyncCancelledError();
  // Always start from the freshest DB state so rapid saves aren't missed
  let workingSession = (await db.sessions.get(session.session_id)) || session;
  if (!sessionNeedsUpload(workingSession)) {
    return { session: workingSession, uploaded: false };
  }

  let sessionFolderId = workingSession.drive_folder_id || '';
  let isNewFolder = false;
  if (!sessionFolderId) {
    const ensured = await ensureFolderWithStatus(
      token,
      workingSession.folder_name,
      noteSyncRootId,
      signal
    );
    sessionFolderId = ensured.id;
    isNewFolder = ensured.isNew;
  }

  // Pre-fetch folder listing ONCE if needed (skip completely for brand-new offline folders)
  let remoteFileByName = new Map<string, string>();
  let listedRemoteFolder = isNewFolder;
  const needsRemoteLookup =
    !isNewFolder &&
    (!workingSession.drive_json_file_id ||
      workingSession.entries.some(
        (e) => e.sync_status !== 'synced' && (e.type === 'image_note' || e.type === 'video_note')
      ));

  if (needsRemoteLookup) {
    const files = await listFilesInFolder(token, sessionFolderId, signal);
    remoteFileByName = new Map(files.map((f) => [f.name, f.id]));
    listedRemoteFolder = true;
  }

  const initialExistingJsonId = isNewFolder
    ? null
    : workingSession.drive_json_file_id || remoteFileByName.get('session.json') || null;
  // Download existing remote session.json in parallel with media uploads
  const parallelRemoteJsonPromise = initialExistingJsonId
    ? downloadFileBlob(token, initialExistingJsonId, signal)
        .then((b) => b.text())
        .catch((err) => {
          if (err instanceof SyncCancelledError) throw err;
          return null;
        })
    : null;

  // Upload any unsynced media blobs in parallel (concurrency = 3).
  // Re-read DB after each pass so if the user added another photo mid-upload, we pick it up too!
  const uploadedEntryVersions = new Map<string, string | undefined>();
  for (let pass = 0; pass < 5; pass++) {
    const fresh = await db.sessions.get(workingSession.session_id);
    if (!fresh) {
      return { session: workingSession, uploaded: false };
    }
    workingSession = fresh;

    const entriesToProcess = workingSession.entries.filter((entry) => {
      const prevUploadedVersion = uploadedEntryVersions.get(entry.id);
      const alreadyUploadedThisVersion =
        uploadedEntryVersions.has(entry.id) &&
        (prevUploadedVersion || '') === (entry.updated_at || '');
      return entry.sync_status !== 'synced' && !alreadyUploadedThisVersion;
    });

    if (entriesToProcess.length === 0) break;

    const mediaTasks: Array<{
      entryId: string;
      updatedAt: string | undefined;
      key: string;
      fileName: string;
      mimeType: string;
      blob: Blob;
      existingId?: string | null;
    }> = [];

    for (const entry of entriesToProcess) {
      if (signal?.aborted) throw new SyncCancelledError();
      if (entry.type === 'image_note' && entry.image_file) {
        const imgKey = `${workingSession.session_id}::${entry.image_file}`;
        const imgRecord = await db.images.get(imgKey);
        if (imgRecord) {
          const existingId =
            imgRecord.drive_file_id ||
            remoteFileByName.get(entry.image_file) ||
            (isNewFolder || listedRemoteFolder
              ? null
              : await findFileInFolder(token, entry.image_file, sessionFolderId, signal));
          mediaTasks.push({
            entryId: entry.id,
            updatedAt: entry.updated_at,
            key: imgKey,
            fileName: entry.image_file,
            mimeType: inferImageMime(entry.image_file, imgRecord.blob),
            blob: imgRecord.blob,
            existingId,
          });
        } else {
          uploadedEntryVersions.set(entry.id, entry.updated_at);
        }
      } else if (entry.type === 'video_note' && entry.video_file) {
        const vidKey = `${workingSession.session_id}::${entry.video_file}`;
        const vidRecord = await db.images.get(vidKey);
        if (vidRecord) {
          const existingId =
            vidRecord.drive_file_id ||
            remoteFileByName.get(entry.video_file) ||
            (isNewFolder || listedRemoteFolder
              ? null
              : await findFileInFolder(token, entry.video_file, sessionFolderId, signal));
          mediaTasks.push({
            entryId: entry.id,
            updatedAt: entry.updated_at,
            key: vidKey,
            fileName: entry.video_file,
            mimeType: entry.mime_type || vidRecord.blob.type || 'video/mp4',
            blob: vidRecord.blob,
            existingId,
          });
        } else {
          uploadedEntryVersions.set(entry.id, entry.updated_at);
        }
      } else {
        uploadedEntryVersions.set(entry.id, entry.updated_at);
      }
    }

    if (mediaTasks.length > 0) {
      onProgress?.(`Uploading ${mediaTasks.length} media file(s)...`);
      await runWithConcurrency(mediaTasks, 3, async (task) => {
        if (signal?.aborted) throw new SyncCancelledError();
        onProgress?.(`Uploading ${task.fileName}...`);
        const uploaded = await uploadMultipartFile(
          token,
          {
            name: task.fileName,
            mimeType: task.mimeType,
            blob: task.blob,
            folderId: sessionFolderId,
            existingFileId: task.existingId,
          },
          signal
        );
        await db.images.update(task.key, {
          sync_status: 'synced',
          drive_file_id: uploaded.id,
          updated_at: task.updatedAt,
          ...(uploaded.modifiedTime ? { drive_modified_time: uploaded.modifiedTime } : {}),
        });
        uploadedEntryVersions.set(task.entryId, task.updatedAt);
      });
    }
  }

  // Re-read once more right before building session.json
  const latestBeforeJson = (await db.sessions.get(workingSession.session_id)) || workingSession;
  const updatedEntries = latestBeforeJson.entries.map((entry) => {
    if (entry.sync_status === 'synced') return entry;
    if (
      uploadedEntryVersions.has(entry.id) &&
      (uploadedEntryVersions.get(entry.id) || '') === (entry.updated_at || '')
    ) {
      return { ...entry, sync_status: 'synced' as const };
    }
    return entry;
  });

  let syncedSession: LocalSession = {
    ...latestBeforeJson,
    drive_folder_id: sessionFolderId,
    entries: updatedEntries,
  };

  onProgress?.(`Uploading ${syncedSession.title}...`);
  const existingJsonId =
    initialExistingJsonId ||
    syncedSession.drive_json_file_id ||
    remoteFileByName.get('session.json') ||
    (isNewFolder || listedRemoteFolder
      ? null
      : await findFileInFolder(token, 'session.json', sessionFolderId, signal));

  // Merge with remote session.json before overwriting so concurrent offline edits aren't lost
  if (existingJsonId) {
    try {
      const remoteText = parallelRemoteJsonPromise
        ? await parallelRemoteJsonPromise
        : await (await downloadFileBlob(token, existingJsonId, signal)).text();
      if (remoteText) {
        const remoteJson = JSON.parse(remoteText) as SessionJson;
        const { merged, hasRemoteAdditions, updatedMediaFiles, deletedSet } = mergeSessionJson(
          syncedSession,
          remoteJson
        );
        syncedSession = merged;
        await cleanupDeletedImages(syncedSession.session_id, syncedSession.entries, deletedSet);

        if (hasRemoteAdditions || updatedMediaFiles.size > 0) {
          const remoteFiles = listedRemoteFolder
            ? Array.from(remoteFileByName.entries()).map(([name, id]) => ({ name, id }))
            : await listFilesInFolder(token, sessionFolderId, signal);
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
              if (!existingImg || updatedMediaFiles.has(mediaFile)) {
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
                    updated_at: entry.updated_at,
                  });
                }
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
  const uploadedJson = await uploadMultipartFile(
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

  syncedSession.drive_json_file_id = uploadedJson.id;
  if (uploadedJson.modifiedTime) {
    syncedSession.drive_json_modified_time = uploadedJson.modifiedTime;
  }

  // Atomically commit back to IndexedDB without clobbering any edits made during the upload
  let committedSession = syncedSession;
  await db.transaction('rw', db.sessions, async () => {
    const currentInDb = await db.sessions.get(syncedSession.session_id);
    if (!currentInDb) return; // Session was deleted locally while uploading
    committedSession = reconcileSyncedWithCurrentDb(
      currentInDb,
      syncedSession,
      uploadedEntryVersions
    );
    await db.sessions.put(committedSession);
  });

  return { session: committedSession, uploaded: true };
}

async function hasAllLocalMedia(session: LocalSession): Promise<boolean> {
  for (const entry of session.entries) {
    const mediaFile =
      entry.type === 'image_note'
        ? entry.image_file
        : entry.type === 'video_note'
          ? entry.video_file
          : undefined;
    if (mediaFile) {
      const existing = await db.images.get(`${session.session_id}::${mediaFile}`);
      if (!existing) return false;
    }
  }
  return true;
}

async function pullUpdatesFromDrive(
  token: string,
  noteSyncRootId: string,
  teamLabel?: string,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  opts?: {
    justUploadedFolderIds?: Set<string>;
    activeFolderName?: string;
    forceActiveCheck?: boolean;
    prefetchedRemoteJsonFiles?: Array<{ id: string; parents?: string[]; modifiedTime?: string }>;
    skipTeamTaggedRemotes?: boolean;
  }
): Promise<number> {
  onProgress?.('Checking latest updates from Drive...');
  const [remoteFolders, remoteJsonFiles] = await Promise.all([
    listChildFolders(token, noteSyncRootId, signal),
    opts?.prefetchedRemoteJsonFiles
      ? Promise.resolve(opts.prefetchedRemoteJsonFiles)
      : listRemoteSessionJsonFiles(token, signal),
  ]);

  const folderById = new Map<string, { id: string; name: string; modifiedTime?: string }>();
  for (const rf of remoteFolders) {
    if (!rf.name.startsWith('_')) {
      folderById.set(rf.id, rf);
    }
  }

  // Pair each session.json with its parent folder inside our sync root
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

  // Prioritize active session first, then newest modified on Drive first
  matchedRemotes.sort((a, b) => {
    if (opts?.activeFolderName) {
      const aActive = a.folder.name === opts.activeFolderName;
      const bActive = b.folder.name === opts.activeFolderName;
      if (aActive !== bActive) return aActive ? -1 : 1;
    }
    const mtDiff = (b.jsonFile.modifiedTime || '').localeCompare(a.jsonFile.modifiedTime || '');
    if (mtDiff !== 0) return mtDiff;
    return b.folder.name.localeCompare(a.folder.name);
  });

  const initialSessions = await db.sessions.toArray();
  const localIdByFolderId = new Map<string, string>();
  const localIdByFolderName = new Map<string, string>();
  const localIdByJsonId = new Map<string, string>();
  for (const s of initialSessions) {
    if (s.drive_folder_id) localIdByFolderId.set(s.drive_folder_id, s.session_id);
    if (s.folder_name) localIdByFolderName.set(s.folder_name, s.session_id);
    if (s.drive_json_file_id) localIdByJsonId.set(s.drive_json_file_id, s.session_id);
  }

  let pulledCount = 0;

  await runWithConcurrency(matchedRemotes, 3, async ({ folder: rf, jsonFile: remoteJsonFile }) => {
    if (signal?.aborted) throw new SyncCancelledError();
    // Skip folders we literally just merged & uploaded in Step 1/2 of this sync
    if (opts?.justUploadedFolderIds?.has(rf.id)) return;

    // Fast path: skip unchanged old notes without downloading session.json or listing files
    const matchedSessionId =
      localIdByJsonId.get(remoteJsonFile.id) ||
      localIdByFolderId.get(rf.id) ||
      localIdByFolderName.get(rf.name);
    const isActiveFolder = Boolean(opts?.activeFolderName && rf.name === opts.activeFolderName);
    const currentLocal = matchedSessionId ? await db.sessions.get(matchedSessionId) : undefined;
    if (opts?.skipTeamTaggedRemotes && currentLocal && Boolean(currentLocal.shared_team)) {
      return;
    }
    if (matchedSessionId && !(opts?.forceActiveCheck && isActiveFolder)) {
      if (
        currentLocal &&
        currentLocal.drive_json_modified_time &&
        remoteJsonFile.modifiedTime &&
        currentLocal.drive_json_modified_time === remoteJsonFile.modifiedTime &&
        (await hasAllLocalMedia(currentLocal))
      ) {
        return;
      }
    }

    const jsonText = await (await downloadFileBlob(token, remoteJsonFile.id, signal)).text();
    const remoteJson = JSON.parse(jsonText) as SessionJson;
    const localMatch =
      (await db.sessions.get(remoteJson.session_id)) ||
      currentLocal;

    if (
      opts?.skipTeamTaggedRemotes &&
      (Boolean(remoteJson.shared_team) || Boolean(localMatch?.shared_team))
    ) {
      return;
    }

    if (!localMatch) {
      onProgress?.(`Downloading ${remoteJson.title}...`);
      const deletedSet = new Set(remoteJson.deleted_ids || []);
      const normalizedEntries = remoteJson.entries
        .filter((e) => !deletedSet.has(e.id))
        .map((e) => ({
          ...e,
          sync_status: 'synced' as const,
        }));

      const hasMediaEntries = normalizedEntries.some(
        (e) => e.type === 'image_note' || (e.type === 'video_note' && Boolean(e.video_file))
      );
      const files = hasMediaEntries ? await listFilesInFolder(token, rf.id, signal) : [];
      const mediaDownloadTasks: Array<{
        mediaFile: string;
        remoteImgId: string;
        remoteModifiedTime?: string;
        entryUpdatedAt?: string;
      }> = [];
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
            mediaDownloadTasks.push({
              mediaFile,
              remoteImgId: remoteImg.id,
              remoteModifiedTime: remoteImg.modifiedTime,
              entryUpdatedAt: entry.updated_at,
            });
          }
        }
      }

      await runWithConcurrency(mediaDownloadTasks, 3, async (task) => {
        const blob = await downloadFileBlob(token, task.remoteImgId, signal);
        await db.images.put({
          key: `${remoteJson.session_id}::${task.mediaFile}`,
          session_id: remoteJson.session_id,
          image_file: task.mediaFile,
          blob,
          sync_status: 'synced',
          drive_file_id: task.remoteImgId,
          updated_at: task.entryUpdatedAt,
          drive_modified_time: task.remoteModifiedTime,
        });
      });

      await db.sessions.put({
        ...remoteJson,
        ...(teamLabel ? { shared_team: remoteJson.shared_team || teamLabel } : {}),
        entries: normalizedEntries,
        folder_name: rf.name,
        drive_folder_id: rf.id,
        drive_json_file_id: remoteJsonFile.id,
        ...(remoteJsonFile.modifiedTime
          ? { drive_json_modified_time: remoteJsonFile.modifiedTime }
          : {}),
        local_dirty: false,
      });
      pulledCount++;
      return;
    }

    const remoteDiffers =
      (remoteJson.updated_at || '') !== (localMatch.updated_at || '') ||
      remoteJson.entries.length !== localMatch.entries.length ||
      (remoteJson.deleted_ids?.length || 0) !== (localMatch.deleted_ids?.length || 0) ||
      entriesSignature(remoteJson.entries) !== entriesSignature(localMatch.entries) ||
      remoteJson.title !== localMatch.title ||
      (remoteJson.topic || '') !== (localMatch.topic || '') ||
      Boolean(remoteJson.pinned) !== Boolean(localMatch.pinned) ||
      JSON.stringify(remoteJson.tags || []) !== JSON.stringify(localMatch.tags || []);

    const { merged: previewMerged, updatedMediaFiles, deletedSet } = mergeSessionJson(
      localMatch,
      remoteJson
    );

    if (remoteDiffers) {
      onProgress?.(`Merging ${remoteJson.title}...`);
      await cleanupDeletedImages(localMatch.session_id, previewMerged.entries, deletedSet);
    }

    // Determine which media files are missing OR updated on remote (e.g. replaced/cropped on Mac)
    const mediaToDownload = new Set<string>(updatedMediaFiles);
    const localMediaByFile = new Map<
      string,
      { updated_at?: string; drive_modified_time?: string; sync_status: string }
    >();
    const entryUpdatedMap = new Map<string, string | undefined>();
    for (const entry of previewMerged.entries) {
      const mediaFile =
        entry.type === 'image_note'
          ? entry.image_file
          : entry.type === 'video_note'
            ? entry.video_file
            : undefined;
      if (mediaFile) {
        entryUpdatedMap.set(mediaFile, entry.updated_at);
        const existingImg = await db.images.get(`${localMatch.session_id}::${mediaFile}`);
        if (!existingImg) {
          mediaToDownload.add(mediaFile);
        } else {
          localMediaByFile.set(mediaFile, {
            updated_at: existingImg.updated_at,
            drive_modified_time: existingImg.drive_modified_time,
            sync_status: existingImg.sync_status,
          });
          if (existingImg.sync_status !== 'pending' && entry.updated_at) {
            if (
              (existingImg.updated_at &&
                parseIsoEpoch(entry.updated_at) > parseIsoEpoch(existingImg.updated_at)) ||
              (!existingImg.updated_at && remoteDiffers)
            ) {
              mediaToDownload.add(mediaFile);
            }
          }
        }
      }
    }

    let downloadedMediaCount = 0;
    const shouldCheckRemoteFiles =
      mediaToDownload.size > 0 || (Boolean(opts?.forceActiveCheck) && isActiveFolder);
    if (shouldCheckRemoteFiles) {
      const files = await listFilesInFolder(token, rf.id, signal);
      for (const f of files) {
        const localMeta = localMediaByFile.get(f.name);
        if (
          localMeta &&
          localMeta.sync_status !== 'pending' &&
          f.modifiedTime &&
          localMeta.drive_modified_time &&
          parseIsoEpoch(f.modifiedTime) > parseIsoEpoch(localMeta.drive_modified_time)
        ) {
          mediaToDownload.add(f.name);
        }
      }

      const mediaDownloadTasks = Array.from(mediaToDownload).flatMap((mediaFile) => {
        const remoteImg = files.find((f) => f.name === mediaFile);
        if (!remoteImg) return [];
        return [
          {
            mediaFile,
            remoteImgId: remoteImg.id,
            remoteModifiedTime: remoteImg.modifiedTime,
            entryUpdatedAt: entryUpdatedMap.get(mediaFile),
          },
        ];
      });

      await runWithConcurrency(mediaDownloadTasks, 3, async (task) => {
        const blob = await downloadFileBlob(token, task.remoteImgId, signal);
        await db.images.put({
          key: `${localMatch.session_id}::${task.mediaFile}`,
          session_id: localMatch.session_id,
          image_file: task.mediaFile,
          blob,
          sync_status: 'synced',
          drive_file_id: task.remoteImgId,
          updated_at: task.entryUpdatedAt,
          drive_modified_time: task.remoteModifiedTime,
        });
        downloadedMediaCount++;
      });
    }

    if (!remoteDiffers && downloadedMediaCount === 0) {
      if (
        remoteJsonFile.modifiedTime &&
        localMatch.drive_json_modified_time !== remoteJsonFile.modifiedTime
      ) {
        await db.sessions.update(localMatch.session_id, {
          drive_folder_id: rf.id,
          drive_json_file_id: remoteJsonFile.id,
          drive_json_modified_time: remoteJsonFile.modifiedTime,
        });
      }
      return;
    }

    // Re-merge against freshest DB record inside a transaction so concurrent edits aren't lost
    await db.transaction('rw', db.sessions, async () => {
      const freshest = await db.sessions.get(localMatch.session_id);
      if (!freshest) return;
      const { merged: finalMerged } = mergeSessionJson(freshest, remoteJson);
      await db.sessions.put({
        ...finalMerged,
        ...(teamLabel
          ? { shared_team: finalMerged.shared_team || remoteJson.shared_team || teamLabel }
          : {}),
        folder_name: freshest.folder_name || rf.name,
        drive_folder_id: rf.id,
        drive_json_file_id: remoteJsonFile.id,
        ...(remoteJsonFile.modifiedTime
          ? { drive_json_modified_time: remoteJsonFile.modifiedTime }
          : {}),
        local_dirty:
          Boolean(freshest.local_dirty) ||
          finalMerged.entries.some((e) => e.sync_status !== 'synced'),
      });
    });
    pulledCount++;
  });

  return pulledCount;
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

let cachedRootFolder: {
  setting: string;
  id: string;
  parentId?: string;
  label: string;
  teamLabel?: string;
} | null = null;
let cachedPersonalRootFolder: string | null = null;

function clearCachedRootFolder(): void {
  cachedRootFolder = null;
  cachedPersonalRootFolder = null;
  migratedParentIds.clear();
  localStorage.removeItem(CACHED_ROOT_FOLDER_KEY);
  localStorage.removeItem(LEGACY_CACHED_ROOT_FOLDER_KEY);
  localStorage.removeItem(CACHED_PERSONAL_ROOT_FOLDER_KEY);
}

async function resolvePersonalRootFolder(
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

  const id = await ensureFolder(token, 'NoteSync', undefined, signal);
  cachedPersonalRootFolder = id;
  try {
    localStorage.setItem(CACHED_PERSONAL_ROOT_FOLDER_KEY, id);
  } catch {
    // Ignore storage error
  }
  return id;
}

export function setTeamFolderSetting(value: string, displayName?: string): void {
  clearCachedRootFolder();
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
  signal?: AbortSignal,
  forceRefresh = false,
  onProgress?: (msg: string) => void,
  forceMigrationCheck = false
): Promise<{ id: string; label: string; teamLabel?: string }> {
  const setting = getTeamFolderSetting();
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
      return {
        id: cachedRootFolder.id,
        label: cachedRootFolder.label,
        teamLabel: cachedRootFolder.teamLabel,
      };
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
          return { id: parsed.id, label: parsed.label, teamLabel: parsed.teamLabel };
        }
      }
    } catch {
      // Ignore malformed cache
    }
  }

  let resolved: { id: string; parentId?: string; label: string; teamLabel?: string };
  if (!setting || setting.trim().toLowerCase() === 'notesync') {
    const id = await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, undefined, signal);
    resolved = { id, label: '/NoteSync' };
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
      const display = effectiveMeta?.name?.trim() || getTeamFolderDisplayName() || 'Team';
      if ((effectiveMeta?.name || '').trim().toLowerCase() === 'notesync') {
        resolved = { id: effectiveDirectId, label: display, teamLabel: display };
      } else {
        const id = await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, effectiveDirectId, signal);
        await migrateLegacyNoteSyncFolders(token, effectiveDirectId, id, signal, onProgress);
        resolved = {
          id,
          parentId: effectiveDirectId,
          label: `${display}/NoteSync`,
          teamLabel: display,
        };
      }
    } else {
      const existingInRoot = await findFolder(token, setting, undefined, signal);
      if (existingInRoot) {
        const id = await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, existingInRoot, signal);
        await migrateLegacyNoteSyncFolders(token, existingInRoot, id, signal, onProgress);
        resolved = {
          id,
          parentId: existingInRoot,
          label: `/${setting}/NoteSync`,
          teamLabel: setting,
        };
      } else {
        const personalRootId = await resolvePersonalRootFolder(token, signal, forceRefresh);
        const teamContainerId = await ensureFolder(token, setting, personalRootId, signal);
        const id = await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, teamContainerId, signal);
        resolved = {
          id,
          parentId: teamContainerId,
          label: `/NoteSync/${setting}/NoteSync`,
          teamLabel: setting,
        };
      }
    }
  }

  cachedRootFolder = { setting, ...resolved };
  try {
    localStorage.setItem(CACHED_ROOT_FOLDER_KEY, JSON.stringify(cachedRootFolder));
  } catch {
    // Ignore storage error
  }
  return { id: resolved.id, label: resolved.label, teamLabel: resolved.teamLabel };
}

async function clearStaleDriveIdsForPending(): Promise<void> {
  const allSessions = await db.sessions.toArray();
  for (const s of allSessions) {
    if (sessionNeedsUpload(s)) {
      await db.sessions.update(s.session_id, {
        drive_folder_id: undefined,
        drive_json_file_id: undefined,
        drive_json_modified_time: undefined,
      });
      const imgs = await db.images.where('session_id').equals(s.session_id).toArray();
      for (const img of imgs) {
        if (img.drive_file_id) {
          await db.images.update(img.key, { drive_file_id: undefined });
        }
      }
    }
  }
}

export async function syncSessionToDrive(
  session: LocalSession,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  options?: {
    skipPull?: boolean;
    interactiveAuth?: boolean;
    onAuthenticated?: () => void;
    onActiveSynced?: () => void;
    onSessionSynced?: () => void;
  }
): Promise<SyncResultStats> {
  if (!navigator.onLine) {
    // Note: Android WebView's navigator.onLine can lag behind native connectivity,
    // so only treat explicit offline as fast-fail when running on non-native web.
    if (!Capacitor.isNativePlatform()) {
      throw new OfflineError();
    }
  }

  const startedAt = Date.now();
  const token = await requestGoogleAccessToken(options?.interactiveAuth ?? true, signal);
  options?.onAuthenticated?.();
  if (!getStoredGoogleEmail()) {
    void fetchAndCacheGoogleUserEmail(token, signal);
  }

  const runSyncWithRoot = async (forceRootRefresh: boolean): Promise<SyncResultStats> => {
    const batchAbort = new AbortController();
    const onExternalAbort = () => batchAbort.abort();
    if (signal?.aborted) {
      throw new SyncCancelledError();
    }
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const batchSignal = batchAbort.signal;
      const activeTarget = (await db.sessions.get(session.session_id)) || session;
      onProgress?.('Locating Google Drive sync folder...');
      const forceMigrationCheck = Boolean(options?.interactiveAuth);
      const [{ id: primaryRootId, teamLabel }, personalRootId] = getTeamFolderSetting()
        ? await Promise.all([
            resolveSyncRootFolder(
              token,
              batchSignal,
              forceRootRefresh,
              onProgress,
              forceMigrationCheck
            ),
            resolvePersonalRootFolder(token, batchSignal, forceRootRefresh),
          ])
        : [
            await resolveSyncRootFolder(
              token,
              batchSignal,
              forceRootRefresh,
              onProgress,
              forceMigrationCheck
            ),
            '',
          ];
      const hasDualRoots = Boolean(teamLabel && personalRootId && personalRootId !== primaryRootId);
      const targetRootForSession = (s: LocalSession) =>
        hasDualRoots && !s.shared_team ? personalRootId : primaryRootId;

      const justUploadedFolderIds = new Set<string>();
      let pushedSessions = 0;

      // Step 1: Always prioritize uploading the active/newly edited session FIRST
      const res = await uploadSessionPending(
        token,
        targetRootForSession(activeTarget),
        activeTarget,
        onProgress,
        batchSignal
      );
      let syncedSession = res.session;
      if (res.uploaded) {
        pushedSessions++;
        if (syncedSession.drive_folder_id) {
          justUploadedFolderIds.add(syncedSession.drive_folder_id);
        }
        options?.onActiveSynced?.();
        options?.onSessionSynced?.();
      }

      // Step 2: Parallel burst upload for any other dirty sessions (concurrency = 3, newest first)
      const allSessions = await db.sessions.orderBy('updated_at').reverse().toArray();
      const dirtyOthers = allSessions.filter(
        (other) =>
          other.session_id !== syncedSession.session_id && sessionNeedsUpload(other)
      );

      if (dirtyOthers.length > 0) {
        let doneCount = 0;
        const totalOthers = dirtyOthers.length;
        try {
          await runWithConcurrency(dirtyOthers, 3, async (other) => {
            if (batchSignal.aborted) throw new SyncCancelledError();
            const res = await uploadSessionPending(
              token,
              targetRootForSession(other),
              other,
              (msg) => {
                onProgress?.(
                  totalOthers > 1 ? `Syncing ${doneCount + 1}/${totalOthers} notes...` : msg
                );
              },
              batchSignal
            );
            doneCount++;
            if (res.uploaded) {
              pushedSessions++;
              if (res.session.drive_folder_id) {
                justUploadedFolderIds.add(res.session.drive_folder_id);
              }
              options?.onSessionSynced?.();
            }
          });
        } catch (err) {
          batchAbort.abort();
          if (err instanceof SyncCancelledError && !signal?.aborted) {
            throw new OfflineError('Network interrupted during sync — will retry');
          }
          throw err;
        }
      }

      // Step 3: Fast incremental pull from Drive (concurrency = 3, skipping unchanged cached notes)
      let pulledSessions = 0;
      if (!options?.skipPull) {
        if (hasDualRoots) {
          const remoteJsonFiles = await listRemoteSessionJsonFiles(token, batchSignal);
          const teamPulled = await pullUpdatesFromDrive(
            token,
            primaryRootId,
            teamLabel,
            onProgress,
            batchSignal,
            {
              justUploadedFolderIds,
              activeFolderName: syncedSession.folder_name,
              forceActiveCheck: Boolean(options?.interactiveAuth),
              prefetchedRemoteJsonFiles: remoteJsonFiles,
              skipTeamTaggedRemotes: false,
            }
          );
          const personalPulled = await pullUpdatesFromDrive(
            token,
            personalRootId,
            undefined,
            onProgress,
            batchSignal,
            {
              justUploadedFolderIds,
              activeFolderName: syncedSession.folder_name,
              forceActiveCheck: Boolean(options?.interactiveAuth),
              prefetchedRemoteJsonFiles: remoteJsonFiles,
              skipTeamTaggedRemotes: true,
            }
          );
          pulledSessions = teamPulled + personalPulled;
        } else {
          pulledSessions = await pullUpdatesFromDrive(
            token,
            primaryRootId,
            teamLabel,
            onProgress,
            batchSignal,
            {
              justUploadedFolderIds,
              activeFolderName: syncedSession.folder_name,
              forceActiveCheck: Boolean(options?.interactiveAuth),
            }
          );
        }
      }

      // Step 4: 2-way smart-merge sync for _reports/topic-notebooks.json & deep-analyses.json
      try {
        await syncReportsMetadataWithDrive(token, primaryRootId, batchSignal);
      } catch (err) {
        if (err instanceof SyncCancelledError || err instanceof AuthRequiredError) {
          throw err;
        }
        // Non-fatal metadata sync
      }

      const finalSession = (await db.sessions.get(syncedSession.session_id)) || syncedSession;
      return {
        session: finalSession,
        pushedSessions,
        pulledSessions,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  try {
    return await runSyncWithRoot(false);
  } catch (err) {
    if (err instanceof Error && err.message.includes('Drive API 404')) {
      clearCachedRootFolder();
      await clearStaleDriveIdsForPending();
      return await runSyncWithRoot(true);
    }
    throw err;
  }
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
  const personalRootId = await resolvePersonalRootFolder(token);
  const id =
    cleanName.toLowerCase() === 'notesync'
      ? personalRootId
      : await ensureFolder(token, cleanName, personalRootId);
  if (id !== personalRootId) {
    await ensureFolder(token, NOTESYNC_ROOT_FOLDER_NAME, id);
  }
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
  if (!raw || raw.toLowerCase() === 'notesync') {
    return resolvePersonalRootFolder(token);
  }
  const direct = extractDriveFolderId(raw);
  if (direct) return direct;
  const existingInRoot = await findFolder(token, raw, undefined);
  if (existingInRoot) return existingInRoot;
  const personalRootId = await resolvePersonalRootFolder(token);
  return ensureFolder(token, raw, personalRootId);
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

async function syncReportsMetadataWithDrive(
  token: string,
  noteSyncRootId: string,
  signal?: AbortSignal
): Promise<void> {
  const reportsFolderId = await ensureFolder(token, '_reports', noteSyncRootId, signal);
  const reportFiles = await listFilesInFolder(token, reportsFolderId, signal);

  const syncMergedFile = async <T extends { updatedAt: string }>(
    fileName: string,
    loadLocal: () => T,
    saveLocal: (val: T) => void,
    mergeFn: (l: T, r: T) => T
  ) => {
    const localVal = loadLocal();
    const remoteMeta = reportFiles.find((f) => f.name === fileName);
    let remoteVal: T | null = null;
    let remoteRaw: string | null = null;
    if (remoteMeta) {
      const blob = await downloadFileBlob(token, remoteMeta.id, signal);
      remoteRaw = await blob.text();
      try {
        remoteVal = JSON.parse(remoteRaw) as T;
      } catch {
        remoteVal = null;
      }
    }

    const hasLocalData = Boolean(localVal.updatedAt);
    if (hasLocalData && remoteVal) {
      const merged = mergeFn(localVal, remoteVal);
      const mergedText = JSON.stringify(merged, null, 2);
      if (mergedText !== JSON.stringify(localVal, null, 2)) {
        saveLocal(merged);
      }
      if (mergedText !== remoteRaw) {
        await uploadMultipartFile(
          token,
          {
            name: fileName,
            mimeType: 'application/json',
            blob: new Blob([mergedText], { type: 'application/json' }),
            folderId: reportsFolderId,
            existingFileId: remoteMeta?.id,
          },
          signal
        );
      }
    } else if (remoteVal) {
      saveLocal(remoteVal);
    } else if (hasLocalData) {
      const text = JSON.stringify(localVal, null, 2);
      await uploadMultipartFile(
        token,
        {
          name: fileName,
          mimeType: 'application/json',
          blob: new Blob([text], { type: 'application/json' }),
          folderId: reportsFolderId,
          existingFileId: remoteMeta?.id,
        },
        signal
      );
    }
  };

  await syncMergedFile(
    'topic-notebooks.json',
    loadTopicNotebooksStoreLocal,
    saveTopicNotebooksStoreLocal,
    mergeTopicNotebooksStores
  );
  await syncMergedFile(
    'deep-analyses.json',
    loadDeepAnalysesStoreLocal,
    saveDeepAnalysesStoreLocal,
    mergeDeepAnalysesStores
  );
}

export async function pushReportsMetadataToDrive(): Promise<void> {
  const token = await requestGoogleAccessToken(false);
  const { id: rootId } = await resolveSyncRootFolder(token);
  await syncReportsMetadataWithDrive(token, rootId);
}

function escapeHtmlMobile(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeCsvMobile(val: string): string {
  const s = String(val ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function upsertMobileWorkspaceFile(opts: {
  token: string;
  notebookFolderId: string;
  existingFileId?: string;
  title: string;
  sourceMimeType: string;
  targetWorkspaceMimeType: string;
  fallbackUrlPrefix: string;
  content: string;
}): Promise<{ id: string; webViewLink: string }> {
  const doUpload = async (existingFileId?: string) => {
    const boundary = `-------notesync_m_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const meta: Record<string, unknown> = existingFileId
      ? { name: opts.title }
      : {
          name: opts.title,
          mimeType: opts.targetWorkspaceMimeType,
          parents: [opts.notebookFolderId],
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
      opts.token,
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

  try {
    return await doUpload(opts.existingFileId);
  } catch (err) {
    if (opts.existingFileId && err instanceof Error && err.message.includes('Drive API 404')) {
      return doUpload(undefined);
    }
    throw err;
  }
}

export async function upsertMobileLivingGoogleDoc(opts: {
  topicKey: string;
  topicLabel: string;
  sessions: LocalSession[];
  onProgress?: (msg: string) => void;
}): Promise<{ record: TopicNotebookRecord; docUrl: string; sheetUrl?: string }> {
  const token = await requestGoogleAccessToken(true);
  const { id: rootId } = await resolveSyncRootFolder(token);
  const notebookFolderId = await ensureFolder(token, '_NotebookLM', rootId);

  const sorted = [...opts.sessions].sort((a, b) =>
    (a.created_at || '').localeCompare(b.created_at || '')
  );
  const chunks: string[] = [
    `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8" /><title>NoteSync Living Doc - ${escapeHtmlMobile(opts.topicLabel)}</title></head><body>`,
    `<h1>NoteSync Master Living Document: ${escapeHtmlMobile(opts.topicLabel)}</h1>`,
    `<p><strong>Số phiên:</strong> ${sorted.length} · <strong>Cập nhật từ Mobile lúc:</strong> ${escapeHtmlMobile(new Date().toISOString().replace('T', ' ').slice(0, 19))} UTC</p>`,
  ];

  let tableCount = 0;
  let maxCols = 0;
  const csvRows: Array<{
    sessionDate: string;
    sessionTitle: string;
    ts: string;
    title: string;
    rowIndex: number;
    cells: string[];
  }> = [];

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const dateStr = (s.created_at || '').slice(0, 16).replace('T', ' ');
    chunks.push(`<h2>${i + 1}. ${escapeHtmlMobile(s.title)} (${escapeHtmlMobile(dateStr)})</h2>`);
    const entries = [...(s.entries || [])].sort((a, b) =>
      (a.timestamp || '').localeCompare(b.timestamp || '')
    );
    for (const e of entries) {
      const ts = (e.timestamp || '').slice(0, 19).replace('T', ' ');
      if (e.type === 'text_note') {
        chunks.push(`<p><strong>[${escapeHtmlMobile(ts)}]</strong> ${escapeHtmlMobile(e.content)}</p>`);
      } else if (e.type === 'table_note') {
        tableCount++;
        chunks.push(`<h3>Bảng: ${escapeHtmlMobile(e.title)} [${escapeHtmlMobile(ts)}]</h3><table border="1" cellspacing="0" cellpadding="6">`);
        e.rows.forEach((row, rIdx) => {
          if (row.length > maxCols) maxCols = row.length;
          csvRows.push({
            sessionDate: dateStr,
            sessionTitle: s.title,
            ts,
            title: e.title,
            rowIndex: rIdx + 1,
            cells: row,
          });
          chunks.push('<tr>');
          const tag = rIdx === 0 ? 'th' : 'td';
          row.forEach((cell) => chunks.push(`<${tag}>${escapeHtmlMobile(cell)}</${tag}>`));
          chunks.push('</tr>');
        });
        chunks.push('</table>');
      } else if (e.type === 'image_note') {
        const label = e.image_file || e.image_url || 'image';
        chunks.push(
          `<p><strong>Ảnh [${escapeHtmlMobile(ts)}]:</strong> ${escapeHtmlMobile(label)}${e.caption ? ` — ${escapeHtmlMobile(e.caption)}` : ''}</p>`
        );
      }
    }
  }
  chunks.push('</body></html>');

  const store = loadTopicNotebooksStoreLocal();
  const existing = store.items[opts.topicKey];
  const safeSlug = opts.topicLabel.replace(/[\\/:*?"<>|]/g, '-').trim() || 'All-Topics';
  const docTitle = `NoteSync Living Doc - ${safeSlug}`;

  opts.onProgress?.('Đang cập nhật Google Doc trên Drive...');
  const docRes = await upsertMobileWorkspaceFile({
    token,
    notebookFolderId,
    existingFileId: existing?.livingDocId,
    title: docTitle,
    sourceMimeType: 'text/html; charset=UTF-8',
    targetWorkspaceMimeType: 'application/vnd.google-apps.document',
    fallbackUrlPrefix: 'https://docs.google.com/document/d/',
    content: chunks.join('\n'),
  });

  let sheetRes: { id: string; webViewLink: string } | undefined;
  const sheetTitle = `NoteSync Data Sheet - ${safeSlug}`;
  if (tableCount > 0) {
    opts.onProgress?.('Đang cập nhật bảng thông số Google Sheet...');
    const colHeaders = Array.from({ length: maxCols }, (_, i) => `Col_${i + 1}`);
    const header = ['Session Date', 'Session Title', 'Table Timestamp', 'Table Title', 'Row #', ...colHeaders];
    const lines = [header.map(escapeCsvMobile).join(',')];
    for (const r of csvRows) {
      const padded = Array.from({ length: maxCols }, (_, i) => r.cells[i] ?? '');
      lines.push(
        [r.sessionDate, r.sessionTitle, r.ts, r.title, String(r.rowIndex), ...padded]
          .map(escapeCsvMobile)
          .join(',')
      );
    }
    sheetRes = await upsertMobileWorkspaceFile({
      token,
      notebookFolderId,
      existingFileId: existing?.livingSheetId,
      title: sheetTitle,
      sourceMimeType: 'text/csv; charset=UTF-8',
      targetWorkspaceMimeType: 'application/vnd.google-apps.spreadsheet',
      fallbackUrlPrefix: 'https://docs.google.com/spreadsheets/d/',
      content: `\uFEFF${lines.join('\r\n')}`,
    });
  }

  const record = upsertTopicNotebookLocal(opts.topicKey, opts.topicLabel, (prev) => ({
    ...prev,
    livingDocId: docRes.id,
    livingDocUrl: docRes.webViewLink,
    livingDocName: docTitle,
    ...(sheetRes
      ? {
          livingSheetId: sheetRes.id,
          livingSheetUrl: sheetRes.webViewLink,
          livingSheetName: sheetTitle,
        }
      : {}),
    lastLivingExportAt: new Date().toISOString(),
    lastLivingSessionCount: sorted.length,
  }));

  await syncReportsMetadataWithDrive(token, rootId);
  return {
    record,
    docUrl: docRes.webViewLink,
    sheetUrl: sheetRes?.webViewLink,
  };
}

/**
 * Uploads a shared video (e.g. from the Google Photos Android app) directly into
 * `<NoteSyncRoot>/_SharedVideos/` on Google Drive and returns a clean Drive link
 * so the note stays lightweight while streaming natively in NoteSync.
 */
export async function uploadSharedVideoToDrive(
  blob: Blob,
  fileName: string,
  mimeType = 'video/mp4',
  signal?: AbortSignal
): Promise<{ fileId: string; viewUrl: string }> {
  const token = await requestGoogleAccessToken(true, signal);
  const root = await resolveSyncRootFolder(token, signal);
  const videosFolderId = await ensureFolder(token, '_SharedVideos', root.id, signal);
  const safeBase = (fileName || 'shared_video.mp4')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'shared_video.mp4';
  const stampedName = `${Date.now()}_${safeBase}`;
  const uploaded = await uploadMultipartFile(
    token,
    {
      name: stampedName,
      mimeType: mimeType || blob.type || 'video/mp4',
      blob,
      folderId: videosFolderId,
    },
    signal
  );
  return {
    fileId: uploaded.id,
    viewUrl: `https://drive.google.com/file/d/${uploaded.id}/view`,
  };
}
