import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import type { SessionDetail, SessionSummary } from '../types';
import {
  AuthRequiredError,
  canAutoAuthDesktopDrive,
  clearDesktopAuth,
  getDesktopAccountEmail,
  getDesktopAuthorName,
  getDesktopTeamDisplayName,
  hasEverLinkedDesktopAuth,
  OfflineError,
  SyncCancelledError,
  syncDesktopWithGoogleDrive,
} from '../services/driveSyncDesktop';
import {
  probeDesktopConnectivity,
  type DesktopConnectivityState,
} from '../services/networkMonitorDesktop';
import { uint8ArrayToBase64 } from '../utils/base64';

const MAX_IMAGE_CACHE_ENTRIES = 80;
const DIRTY_SESSIONS_KEY = 'notesync_desktop_dirty_sessions_v1';
const DIRTY_MEDIA_KEY = 'notesync_desktop_dirty_media_v1';
const AUTO_SYNC_KEY = 'notesync_desktop_autosync';
const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 25_000, 45_000];

let refreshInFlight = false;
let refreshQueued = false;
let refreshQueuedForceDetail = false;
let selectRequestSeq = 0;
const inFlightImageLoads = new Map<string, Promise<string | null>>();

let activeSyncAbortController: AbortController | null = null;
let editSyncDebounceTimer: number | null = null;
let retryTimer: number | null = null;
let toastTimer: number | null = null;
let retryAttempt = 0;
let queuedFollowUpSync: {
  interactive?: boolean;
  skipPull?: boolean;
  preferredSessionId?: string;
} | null = null;

function loadDirtySessionIds(): string[] {
  try {
    const raw = localStorage.getItem(DIRTY_SESSIONS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveDirtySessionIds(ids: string[]): string[] {
  const unique = Array.from(new Set(ids));
  try {
    localStorage.setItem(DIRTY_SESSIONS_KEY, JSON.stringify(unique));
  } catch {
    // Ignore storage error
  }
  return unique;
}

function loadDirtyMediaKeys(): string[] {
  try {
    const raw = localStorage.getItem(DIRTY_MEDIA_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveDirtyMediaKeys(keys: string[]): string[] {
  const unique = Array.from(new Set(keys));
  try {
    localStorage.setItem(DIRTY_MEDIA_KEY, JSON.stringify(unique));
  } catch {
    // Ignore storage error
  }
  return unique;
}

function addDirtyMediaKey(sessionId: string, entryId = '*'): void {
  if (!sessionId) return;
  const current = loadDirtyMediaKeys();
  saveDirtyMediaKeys([...current, `${sessionId}::${entryId}`]);
}

function clearDirtyMediaForSession(sessionId: string): void {
  if (!sessionId) return;
  const prefix = `${sessionId}::`;
  const current = loadDirtyMediaKeys();
  saveDirtyMediaKeys(current.filter((k) => !k.startsWith(prefix)));
}

function countSyncableDirty(dirtyIds: string[], sessions: SessionSummary[]): number {
  if (sessions.length === 0) return dirtyIds.length;
  const byId = new Set(sessions.map((s) => s.session_id));
  return dirtyIds.filter((id) => byId.has(id)).length;
}

function loadAutoSyncEnabled(): boolean {
  const raw = localStorage.getItem(AUTO_SYNC_KEY);
  return raw === null ? true : raw === '1';
}

function sameTags(a: string[] = [], b: string[] = []): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}${sign}${pad2(Math.floor(abs / 60))}:${pad2(
    abs % 60
  )}`;
}

function nextMonotonicLocalIso(prevIso?: string | null): string {
  const nowMs = Date.now();
  const prevMs = prevIso ? Date.parse(prevIso) : NaN;
  const targetMs =
    Number.isFinite(prevMs) && Math.floor(nowMs / 1000) <= Math.floor(prevMs / 1000)
      ? Math.floor(prevMs / 1000) * 1000 + 1000
      : nowMs;
  return formatLocalIso(new Date(targetMs));
}

function slugify(title: string): string {
  return (
    title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'quick-note'
  );
}

async function convertBlobToOptimizedBytes(blob: Blob, maxWidth = 1600): Promise<Uint8Array> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image file'));
      el.src = url;
    });
    const scale = maxWidth > 0 && img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    const preferPng =
      blob.type === 'image/png' || blob.type === 'image/webp' || blob.type === 'image/gif';

    if (preferPng) {
      ctx.drawImage(img, 0, 0, width, height);
      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))),
          'image/png'
        );
      });
      if (pngBlob.size <= 1.5 * 1024 * 1024) {
        return new Uint8Array(await pngBlob.arrayBuffer());
      }
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('JPEG encode failed'))),
        'image/jpeg',
        0.88
      );
    });
    return new Uint8Array(await jpegBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

const CATEGORIES_KEY = 'notesync_categories_v1';

function loadSavedCategories(): string[] {
  try {
    const raw = localStorage.getItem(CATEGORIES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

function saveCategories(list: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of list) {
    const t = item.trim();
    if (!t) continue;
    const lower = t.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    cleaned.push(t);
  }
  cleaned.sort((a, b) => a.localeCompare(b));
  localStorage.setItem(CATEGORIES_KEY, JSON.stringify(cleaned));
  return cleaned;
}

export type DesktopSyncPhase =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'pending'
  | 'reauth'
  | 'error';

interface AppState {
  watchFolder: string | null;
  sessions: SessionSummary[];
  categories: string[];
  searchQuery: string;
  filterMode: 'all' | 'pinned';
  selectedTag: string | null;
  selectedSessionPath: string | null;
  activeSession: SessionDetail | null;
  imageCache: Record<string, string>;
  isLoadingSessions: boolean;
  isLoadingSessionDetail: boolean;
  isDriveSyncing: boolean;
  lastUpdatedAt: string | null;
  error: string | null;

  // Connectivity & Auto-sync state
  dirtySessionIds: string[];
  autoSyncEnabled: boolean;
  connectivityState: DesktopConnectivityState;
  syncPhase: DesktopSyncPhase;
  syncProgress: string | null;
  syncToast: string | null;
  syncError: string | null;
  lastSyncedAt: string | null;
  lastSyncCompletedEpoch: number;
  desktopAccountEmail: string;
  isGoogleLinked: boolean;

  setDriveSyncing: (val: boolean) => void;
  setConnectivityState: (state: DesktopConnectivityState) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  markSessionDirty: (sessionId: string) => void;
  clearSessionDirty: (sessionId: string) => void;
  clearSyncToast: () => void;
  clearSyncError: () => void;
  triggerDesktopSync: (opts?: {
    interactive?: boolean;
    skipPull?: boolean;
    preferredSessionId?: string;
  }) => Promise<void>;
  cancelDesktopSync: () => void;
  disconnectDesktopGoogle: () => void;

  addCategory: (name: string) => void;
  removeCategory: (name: string) => void;
  setSearchQuery: (q: string) => void;
  setFilterMode: (mode: 'all' | 'pinned') => void;
  setSelectedTag: (tag: string | null) => void;
  initWatchFolder: () => Promise<void>;
  pickWatchFolder: () => Promise<void>;
  refreshSessions: (opts?: { forceReloadDetail?: boolean }) => Promise<void>;
  selectSession: (sessionPath: string) => Promise<void>;
  createNoteSession: (
    title: string,
    tags?: string[],
    topic?: string | null,
    shareToTeam?: boolean
  ) => Promise<void>;
  updateNoteMeta: (
    sessionPath: string,
    title: string,
    tags: string[],
    pinned: boolean,
    topic?: string | null
  ) => Promise<void>;
  setSessionSharedTeam: (sessionPath: string, sharedTeam: string | null) => Promise<void>;
  addTextNote: (sessionPath: string, content: string) => Promise<void>;
  updateEntryText: (
    sessionPath: string,
    entryId: string,
    text: string,
    timestampHms?: string | null
  ) => Promise<void>;
  addTableNote: (
    sessionPath: string,
    title: string,
    rows: string[][],
    formulas?: Record<string, string> | null
  ) => Promise<void>;
  updateTableNote: (
    sessionPath: string,
    entryId: string,
    title: string,
    rows: string[][],
    formulas?: Record<string, string> | null
  ) => Promise<void>;
  addImageNote: (
    sessionPath: string,
    imageBlob: Blob,
    caption: string,
    maxWidth?: number
  ) => Promise<void>;
  addImageLinkNote: (
    sessionPath: string,
    imageUrl: string,
    caption: string
  ) => Promise<void>;
  overwriteImageNote: (
    sessionPath: string,
    entryId: string,
    imagePath: string | null | undefined,
    pngBytes: Uint8Array,
    caption: string
  ) => Promise<void>;
  replaceImageNote: (
    sessionPath: string,
    entryId: string,
    imagePath: string | null | undefined,
    imageBlob: Blob,
    caption: string,
    maxWidth?: number
  ) => Promise<void>;
  replaceImageLinkNote: (
    sessionPath: string,
    entryId: string,
    imagePath: string | null | undefined,
    imageUrl: string,
    caption: string
  ) => Promise<void>;
  addVideoNote: (
    sessionPath: string,
    opts: {
      videoFile?: File;
      videoUrl?: string;
      caption: string;
    }
  ) => Promise<void>;
  reorderEntries: (sessionPath: string, orderedIds: string[]) => Promise<void>;
  deleteEntry: (sessionPath: string, entryId: string) => Promise<void>;
  deleteNoteSession: (sessionPath: string) => Promise<void>;
  getImageBase64: (imagePath: string) => Promise<string | null>;
}

const initialDirty = loadDirtySessionIds();

export const useAppStore = create<AppState>((set, get) => {
  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = () => {
    if (!get().autoSyncEnabled || !canAutoAuthDesktopDrive()) return;
    clearRetryTimer();
    const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = window.setTimeout(async () => {
      retryTimer = null;
      const reachable = await probeDesktopConnectivity(undefined, 2500);
      if (!reachable) {
        set({ connectivityState: 'offline' });
        scheduleRetry();
        return;
      }
      set({ connectivityState: 'online' });
      void get().triggerDesktopSync({ interactive: false, skipPull: false });
    }, delay);
  };

  const queueAutoPush = (sessionPath: string, explicitSessionId?: string) => {
    const state = get();
    const sessionId =
      explicitSessionId ||
      (state.activeSession?.session_path === sessionPath
        ? state.activeSession.session_id
        : state.sessions.find((s) => s.session_path === sessionPath)?.session_id);

    if (sessionId) {
      state.markSessionDirty(sessionId);
    }

    if (!state.autoSyncEnabled) return;
    if (!canAutoAuthDesktopDrive() && !hasEverLinkedDesktopAuth()) return;

    if (editSyncDebounceTimer !== null) {
      window.clearTimeout(editSyncDebounceTimer);
    }
    editSyncDebounceTimer = window.setTimeout(() => {
      editSyncDebounceTimer = null;
      void get().triggerDesktopSync({
        interactive: false,
        skipPull: true,
        preferredSessionId: sessionId,
      });
    }, 1500);
  };

  const showToast = (msg: string) => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    set({ syncToast: msg });
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      set({ syncToast: null });
    }, 3500);
  };

  return {
    watchFolder: null,
    sessions: [],
    categories: loadSavedCategories(),
    searchQuery: '',
    filterMode: 'all',
    selectedTag: null,
    selectedSessionPath: null,
    activeSession: null,
    imageCache: {},
    isLoadingSessions: false,
    isLoadingSessionDetail: false,
    isDriveSyncing: false,
    lastUpdatedAt: null,
    error: null,

    dirtySessionIds: initialDirty,
    autoSyncEnabled: loadAutoSyncEnabled(),
    connectivityState: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online',
    syncPhase: initialDirty.length > 0 ? 'pending' : 'idle',
    syncProgress: null,
    syncToast: null,
    syncError: null,
    lastSyncedAt: null,
    lastSyncCompletedEpoch: 0,
    desktopAccountEmail: getDesktopAccountEmail(),
    isGoogleLinked: hasEverLinkedDesktopAuth(),

    setDriveSyncing: (isDriveSyncing) => set({ isDriveSyncing }),
    setConnectivityState: (connectivityState) => set({ connectivityState }),
    setAutoSyncEnabled: (autoSyncEnabled) => {
      localStorage.setItem(AUTO_SYNC_KEY, autoSyncEnabled ? '1' : '0');
      set({ autoSyncEnabled });
    },
    markSessionDirty: (sessionId) => {
      const next = saveDirtySessionIds([...get().dirtySessionIds, sessionId]);
      set((state) => ({
        dirtySessionIds: next,
        syncPhase: state.isDriveSyncing
          ? state.syncPhase
          : countSyncableDirty(next, state.sessions) > 0
            ? 'pending'
            : state.syncPhase,
      }));
    },
    clearSessionDirty: (sessionId) => {
      clearDirtyMediaForSession(sessionId);
      const next = saveDirtySessionIds(get().dirtySessionIds.filter((id) => id !== sessionId));
      set((state) => ({
        dirtySessionIds: next,
        syncPhase:
          state.isDriveSyncing || state.syncPhase === 'reauth'
            ? state.syncPhase
            : countSyncableDirty(next, state.sessions) > 0
              ? 'pending'
              : 'synced',
      }));
    },
    clearSyncToast: () => set({ syncToast: null }),
    clearSyncError: () => set({ syncError: null }),

    cancelDesktopSync: () => {
      activeSyncAbortController?.abort();
    },

    disconnectDesktopGoogle: () => {
      activeSyncAbortController?.abort();
      clearRetryTimer();
      clearDesktopAuth(true);
      set({
        desktopAccountEmail: '',
        isGoogleLinked: false,
        syncError: null,
        syncProgress: null,
        syncPhase: get().dirtySessionIds.length > 0 ? 'pending' : 'idle',
      });
    },

    triggerDesktopSync: async (opts) => {
      const { watchFolder, isDriveSyncing, connectivityState } = get();
      if (!watchFolder) return;

      if (!opts?.interactive && connectivityState === 'offline') {
        set((state) => ({
          syncPhase: state.dirtySessionIds.length > 0 ? 'pending' : 'idle',
        }));
        return;
      }

      if (isDriveSyncing) {
        queuedFollowUpSync = {
          interactive: Boolean(queuedFollowUpSync?.interactive || opts?.interactive),
          skipPull: Boolean(
            (queuedFollowUpSync ? queuedFollowUpSync.skipPull : true) && opts?.skipPull
          ),
          preferredSessionId:
            opts?.preferredSessionId || queuedFollowUpSync?.preferredSessionId,
        };
        return;
      }

      clearRetryTimer();
      const controller = new AbortController();
      activeSyncAbortController = controller;

      set({
        isDriveSyncing: true,
        syncPhase: 'syncing',
        syncProgress: 'Connecting to Drive...',
        syncError: null,
      });

      try {
        const latestSessions = await invoke<SessionSummary[]>('list_sessions', {
          rootPath: watchFolder,
        });
        const validIds = new Set(latestSessions.map((s) => s.session_id));
        const currentDirty = get().dirtySessionIds;
        const prunedDirty = currentDirty.filter((id) => validIds.has(id));
        if (prunedDirty.length !== currentDirty.length) {
          for (const staleId of currentDirty) {
            if (!validIds.has(staleId)) {
              clearDirtyMediaForSession(staleId);
            }
          }
          saveDirtySessionIds(prunedDirty);
        }
        set({ sessions: latestSessions, dirtySessionIds: prunedDirty });
        const res = await syncDesktopWithGoogleDrive(
          watchFolder,
          latestSessions,
          (msg) => set({ syncProgress: msg }),
          {
            signal: controller.signal,
            interactiveAuth: opts?.interactive ?? false,
            skipPull: opts?.skipPull,
            dirtySessionIds: prunedDirty,
            dirtyMediaKeys: loadDirtyMediaKeys(),
            activeSessionId: opts?.preferredSessionId || get().activeSession?.session_id,
            onSessionPushed: (sid) => get().clearSessionDirty(sid),
          }
        );

        retryAttempt = 0;
        if (res.updatedImagePaths.length > 0) {
          set((state) => {
            const nextCache = { ...state.imageCache };
            for (const p of res.updatedImagePaths) {
              delete nextCache[p];
            }
            return { imageCache: nextCache };
          });
        }
        set((state) => ({
          isDriveSyncing: false,
          connectivityState: 'online',
          desktopAccountEmail: getDesktopAccountEmail(),
          isGoogleLinked: hasEverLinkedDesktopAuth(),
          lastSyncedAt: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }),
          lastSyncCompletedEpoch: Date.now(),
          syncProgress: null,
          syncError: null,
          syncPhase:
            countSyncableDirty(state.dirtySessionIds, latestSessions) > 0 ? 'pending' : 'synced',
        }));

        await get().refreshSessions({ forceReloadDetail: true });

        if (res.pushed > 0 || res.pulled > 0) {
          const parts: string[] = [];
          if (res.pushed > 0) parts.push(`${res.pushed}↑`);
          if (res.pulled > 0) parts.push(`${res.pulled}↓`);
          const sec = (res.durationMs / 1000).toFixed(1);
          showToast(`Synced ${parts.join(' · ')} in ${sec}s`);
        }
      } catch (err) {
        set({ isDriveSyncing: false, syncProgress: null });
        if (err instanceof SyncCancelledError) {
          set((state) => ({
            syncError: null,
            syncPhase: state.dirtySessionIds.length > 0 ? 'pending' : 'idle',
          }));
        } else if (err instanceof AuthRequiredError) {
          set({
            syncPhase: 'reauth',
            syncError: err.message,
            isGoogleLinked: hasEverLinkedDesktopAuth(),
          });
        } else if (err instanceof OfflineError) {
          const reachable = await probeDesktopConnectivity(undefined, 2000);
          set({
            connectivityState: reachable ? 'online' : 'offline',
            syncPhase: get().dirtySessionIds.length > 0 ? 'pending' : 'idle',
            syncError: opts?.interactive ? err.message : null,
          });
          scheduleRetry();
        } else {
          set({
            syncPhase: 'error',
            syncError: err instanceof Error ? err.message : String(err),
          });
          if (!opts?.interactive) {
            scheduleRetry();
          }
        }
      } finally {
        if (activeSyncAbortController === controller) {
          activeSyncAbortController = null;
        }
        if (queuedFollowUpSync) {
          const next = queuedFollowUpSync;
          queuedFollowUpSync = null;
          window.setTimeout(() => {
            void get().triggerDesktopSync(next);
          }, 150);
        }
      }
    },

    addCategory: (name) => {
      const next = saveCategories([...get().categories, name]);
      set({ categories: next });
    },
    removeCategory: (name) => {
      const lower = name.trim().toLowerCase();
      const next = saveCategories(get().categories.filter((c) => c.toLowerCase() !== lower));
      set({ categories: next });
    },
    setSearchQuery: (q) => set({ searchQuery: q }),
    setFilterMode: (filterMode) => set({ filterMode }),
    setSelectedTag: (selectedTag) => set({ selectedTag }),

    initWatchFolder: async () => {
      try {
        const folder = await invoke<string | null>('get_watch_folder');
        set({ watchFolder: folder, error: null });
        if (folder) {
          await get().refreshSessions();
        }
      } catch (err) {
        set({ error: String(err) });
      }
    },

    pickWatchFolder: async () => {
      try {
        const folder = await invoke<string | null>('select_watch_folder');
        if (folder) {
          set({ watchFolder: folder, error: null });
          await get().refreshSessions();
        }
      } catch (err) {
        set({ error: String(err) });
      }
    },

    refreshSessions: async (opts) => {
      const { watchFolder } = get();
      if (!watchFolder) return;
      if (refreshInFlight) {
        refreshQueued = true;
        if (opts?.forceReloadDetail) {
          refreshQueuedForceDetail = true;
        }
        return;
      }

      refreshInFlight = true;
      set({ isLoadingSessions: true });
      try {
        const list = await invoke<SessionSummary[]>('list_sessions', {
          rootPath: watchFolder,
        });
        if (localStorage.getItem(CATEGORIES_KEY) === null) {
          const discovered = list
            .map((s) => s.topic?.trim())
            .filter(Boolean) as string[];
          if (discovered.length > 0) {
            set({ categories: saveCategories(discovered) });
          }
        }
        set({
          sessions: list,
          lastUpdatedAt: new Date().toLocaleTimeString(),
          error: null,
        });

        const { selectedSessionPath, activeSession } = get();
        const targetSummary =
          (selectedSessionPath && list.find((s) => s.session_path === selectedSessionPath)) ||
          list[0] ||
          null;

        if (targetSummary) {
          const isUnchangedActive =
            !opts?.forceReloadDetail &&
            activeSession &&
            activeSession.session_path === targetSummary.session_path &&
            activeSession.updated_at === targetSummary.updated_at &&
            activeSession.entries.length === targetSummary.entry_count &&
            activeSession.title === targetSummary.title &&
            Boolean(activeSession.pinned) === Boolean(targetSummary.pinned) &&
            (activeSession.topic || null) === (targetSummary.topic || null) &&
            (activeSession.shared_team || null) === (targetSummary.shared_team || null) &&
            sameTags(activeSession.tags, targetSummary.tags);

          if (!isUnchangedActive) {
            await get().selectSession(targetSummary.session_path);
          }
        } else {
          set({ selectedSessionPath: null, activeSession: null });
        }
      } catch (err) {
        set({ error: String(err) });
      } finally {
        refreshInFlight = false;
        set({ isLoadingSessions: false });
        if (refreshQueued) {
          const queuedForce = refreshQueuedForceDetail;
          refreshQueued = false;
          refreshQueuedForceDetail = false;
          void get().refreshSessions({ forceReloadDetail: queuedForce });
        }
      }
    },

    selectSession: async (sessionPath) => {
      const seq = ++selectRequestSeq;
      set({ isLoadingSessionDetail: true });
      try {
        const detail = await invoke<SessionDetail>('load_session_detail', {
          sessionPath,
        });
        if (seq !== selectRequestSeq) return;

        set({
          selectedSessionPath: sessionPath,
          activeSession: detail,
          error: null,
        });

        const imagePaths = detail.entries
          .filter((e) => e.type === 'image_note' && Boolean(e.image_path))
          .map((e) => e.image_path as string);

        if (imagePaths.length > 0) {
          const CONCURRENCY = 3;
          let idx = 0;
          const worker = async () => {
            while (idx < imagePaths.length && seq === selectRequestSeq) {
              const nextPath = imagePaths[idx++];
              await get().getImageBase64(nextPath);
            }
          };
          const workers = Array.from(
            { length: Math.min(CONCURRENCY, imagePaths.length) },
            () => worker()
          );
          void Promise.all(workers);
        }
      } catch (err) {
        if (seq === selectRequestSeq) {
          set({ error: String(err) });
        }
      } finally {
        if (seq === selectRequestSeq) {
          set({ isLoadingSessionDetail: false });
        }
      }
    },

    createNoteSession: async (title, tags = [], topic = null, shareToTeam = true) => {
      const { watchFolder } = get();
      if (!watchFolder) return;
      const now = new Date();
      const sessionId = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(
        now.getDate()
      )}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
      const folderName = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(
        now.getDate()
      )}_${pad2(now.getHours())}${pad2(now.getMinutes())}_${slugify(title)}`;

      const activeTeam = shareToTeam ? getDesktopTeamDisplayName() || null : null;
      const createdPath = await invoke<string>('create_note_session', {
        rootPath: watchFolder,
        sessionId,
        folderName,
        title: title.trim() || 'Untitled Note',
        isoNow: formatLocalIso(now),
        tags,
        topic: topic?.trim() || null,
        sharedTeam: activeTeam,
      });
      set({ selectedSessionPath: createdPath });
      await get().refreshSessions();
      queueAutoPush(createdPath, sessionId);
    },

    setSessionSharedTeam: async (sessionPath, sharedTeam) => {
      await invoke('set_session_shared_team', {
        sessionPath,
        sharedTeam: sharedTeam?.trim() || null,
        isoNow: formatLocalIso(new Date()),
      });
      await get().refreshSessions();
      queueAutoPush(sessionPath);
    },

    updateNoteMeta: async (sessionPath, title, tags, pinned, topic) => {
      await invoke('update_note_meta', {
        sessionPath,
        title: title.trim() || 'Untitled Note',
        tags,
        pinned,
        isoNow: formatLocalIso(new Date()),
        topic: topic?.trim() || null,
      });
      await get().refreshSessions();
      queueAutoPush(sessionPath);
    },

    addTextNote: async (sessionPath, content) => {
      const now = new Date();
      const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      await invoke('add_text_entry_desktop', {
        sessionPath,
        content: content.trim(),
        timestampHms: hms,
        isoNow: formatLocalIso(now),
        author: getDesktopAuthorName() || null,
      });
      await get().refreshSessions();
      queueAutoPush(sessionPath);
    },

    updateEntryText: async (sessionPath, entryId, text, timestampHms) => {
      const currentActive = get().activeSession;
      const prevUpdatedAt =
        currentActive?.session_path === sessionPath
          ? currentActive.updated_at
          : get().sessions.find((s) => s.session_path === sessionPath)?.updated_at;
      const isoNow = nextMonotonicLocalIso(prevUpdatedAt);
      const trimmedText = text.trim();
      const trimmedTs = timestampHms?.trim() || null;

      if (currentActive && currentActive.session_path === sessionPath) {
        const nextEntries = currentActive.entries.map((entry) => {
          if (entry.id !== entryId) return entry;
          const next = { ...entry, updated_at: isoNow };
          if (trimmedTs) next.timestamp = trimmedTs;
          if (entry.type === 'text_note') {
            next.content = trimmedText;
          } else if (entry.type === 'image_note' || entry.type === 'video_note') {
            next.caption = trimmedText || null;
          } else if (entry.type === 'table_note') {
            next.title = trimmedText || 'Standard Table';
          } else if (entry.content !== undefined) {
            next.content = trimmedText;
          } else {
            next.caption = trimmedText || null;
          }
          return next;
        });
        set({
          activeSession: {
            ...currentActive,
            entries: nextEntries,
            updated_at: isoNow,
          },
        });
      }

      await invoke('update_entry_text_desktop', {
        sessionPath,
        entryId,
        text: trimmedText,
        timestampHms: trimmedTs,
        isoNow,
        author: getDesktopAuthorName() || null,
      });
      await get().refreshSessions({ forceReloadDetail: true });
      queueAutoPush(sessionPath);
    },

    addTableNote: async (sessionPath, title, rows, formulas) => {
      const now = new Date();
      const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      const cleanFormulas = formulas && Object.keys(formulas).length > 0 ? formulas : null;
      await invoke('add_table_entry_desktop', {
        sessionPath,
        title: title.trim() || 'Standard Table',
        rows,
        formulas: cleanFormulas,
        timestampHms: hms,
        isoNow: formatLocalIso(now),
        author: getDesktopAuthorName() || null,
      });
      await get().refreshSessions();
      queueAutoPush(sessionPath);
    },

    updateTableNote: async (sessionPath, entryId, title, rows, formulas) => {
      const cleanFormulas = formulas && Object.keys(formulas).length > 0 ? formulas : null;
      await invoke('update_table_entry_desktop', {
        sessionPath,
        entryId,
        title: title.trim() || 'Standard Table',
        rows,
        formulas: cleanFormulas,
        isoNow: formatLocalIso(new Date()),
        author: getDesktopAuthorName() || null,
      });
      await get().refreshSessions();
      queueAutoPush(sessionPath);
    },

    addImageNote: async (sessionPath, imageBlob, caption, maxWidth = 1600) => {
      const imgBytes = await convertBlobToOptimizedBytes(imageBlob, maxWidth);
      const now = new Date();
      const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      const imagePath = await invoke<string | null>('add_image_entry_desktop', {
        sessionPath,
        imageBase64: uint8ArrayToBase64(imgBytes),
        imageUrl: null,
        caption: caption.trim(),
        timestampHms: hms,
        isoNow: formatLocalIso(now),
        author: getDesktopAuthorName() || null,
      });
      const sid =
        get().activeSession?.session_path === sessionPath
          ? get().activeSession?.session_id
          : get().sessions.find((s) => s.session_path === sessionPath)?.session_id;
      if (sid) addDirtyMediaKey(sid, '*');
      if (imagePath) {
        set((state) => {
          if (!(imagePath in state.imageCache)) return state;
          const nextCache = { ...state.imageCache };
          delete nextCache[imagePath];
          return { imageCache: nextCache };
        });
      }
      await get().refreshSessions();
      queueAutoPush(sessionPath, sid);
    },

    addImageLinkNote: async (sessionPath, imageUrl, caption) => {
      const cleanUrl = imageUrl.trim();
      if (!cleanUrl) return;
      const now = new Date();
      const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      await invoke<string | null>('add_image_entry_desktop', {
        sessionPath,
        imageBase64: null,
        imageUrl: cleanUrl,
        caption: caption.trim(),
        timestampHms: hms,
        isoNow: formatLocalIso(now),
        author: getDesktopAuthorName() || null,
      });
      const sid =
        get().activeSession?.session_path === sessionPath
          ? get().activeSession?.session_id
          : get().sessions.find((s) => s.session_path === sessionPath)?.session_id;
      await get().refreshSessions();
      queueAutoPush(sessionPath, sid);
    },

    overwriteImageNote: async (sessionPath, entryId, imagePath, pngBytes, caption) => {
      await invoke('overwrite_image_entry_desktop', {
        sessionPath,
        entryId,
        imageBase64: uint8ArrayToBase64(pngBytes),
        imageUrl: null,
        caption: caption.trim(),
        isoNow: formatLocalIso(new Date()),
        author: getDesktopAuthorName() || null,
      });
      const sid =
        get().activeSession?.session_path === sessionPath
          ? get().activeSession?.session_id
          : get().sessions.find((s) => s.session_path === sessionPath)?.session_id;
      if (sid) addDirtyMediaKey(sid, entryId);
      if (imagePath) {
        set((state) => {
          const nextCache = { ...state.imageCache };
          delete nextCache[imagePath];
          return { imageCache: nextCache };
        });
      }
      await get().refreshSessions();
      queueAutoPush(sessionPath, sid);
    },

    replaceImageNote: async (
      sessionPath,
      entryId,
      imagePath,
      imageBlob,
      caption,
      maxWidth = 1600
    ) => {
      const imgBytes = await convertBlobToOptimizedBytes(imageBlob, maxWidth);
      await get().overwriteImageNote(sessionPath, entryId, imagePath, imgBytes, caption);
    },

    replaceImageLinkNote: async (sessionPath, entryId, imagePath, imageUrl, caption) => {
      const cleanUrl = imageUrl.trim();
      if (!cleanUrl) return;
      await invoke('overwrite_image_entry_desktop', {
        sessionPath,
        entryId,
        imageBase64: null,
        imageUrl: cleanUrl,
        caption: caption.trim(),
        isoNow: formatLocalIso(new Date()),
        author: getDesktopAuthorName() || null,
      });
      const sid =
        get().activeSession?.session_path === sessionPath
          ? get().activeSession?.session_id
          : get().sessions.find((s) => s.session_path === sessionPath)?.session_id;
      if (imagePath) {
        set((state) => {
          if (!(imagePath in state.imageCache)) return state;
          const nextCache = { ...state.imageCache };
          delete nextCache[imagePath];
          return { imageCache: nextCache };
        });
      }
      await get().refreshSessions();
      queueAutoPush(sessionPath, sid);
    },

    addVideoNote: async (sessionPath, opts) => {
      const now = new Date();
      const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      let videoBase64: string | null = null;
      let fileExt: string | null = null;
      let mimeType: string | null = null;
      if (opts.videoFile) {
        const buf = await opts.videoFile.arrayBuffer();
        videoBase64 = uint8ArrayToBase64(new Uint8Array(buf));
        const dotIdx = opts.videoFile.name.lastIndexOf('.');
        fileExt = dotIdx >= 0 ? opts.videoFile.name.slice(dotIdx + 1) : 'mp4';
        mimeType = opts.videoFile.type || 'video/mp4';
      }
      await invoke('add_video_entry_desktop', {
        sessionPath,
        videoBase64,
        fileExt,
        videoUrl: opts.videoUrl?.trim() || null,
        mimeType,
        caption: opts.caption.trim(),
        timestampHms: hms,
        isoNow: formatLocalIso(now),
        author: getDesktopAuthorName() || null,
      });
      const sid =
        get().activeSession?.session_path === sessionPath
          ? get().activeSession?.session_id
          : get().sessions.find((s) => s.session_path === sessionPath)?.session_id;
      if (sid && opts.videoFile) addDirtyMediaKey(sid, '*');
      await get().refreshSessions();
      queueAutoPush(sessionPath, sid);
    },

    reorderEntries: async (sessionPath, orderedIds) => {
      const currentActive = get().activeSession;
      const prevUpdatedAt =
        currentActive?.session_path === sessionPath
          ? currentActive.updated_at
          : get().sessions.find((s) => s.session_path === sessionPath)?.updated_at;
      const isoNow = nextMonotonicLocalIso(prevUpdatedAt);

      if (currentActive && currentActive.session_path === sessionPath) {
        const byId = new Map(currentActive.entries.map((e) => [e.id, e]));
        const nextEntries = orderedIds
          .map((id) => byId.get(id))
          .filter((e): e is NonNullable<typeof e> => Boolean(e));
        for (const e of currentActive.entries) {
          if (!orderedIds.includes(e.id)) nextEntries.push(e);
        }
        set({
          activeSession: {
            ...currentActive,
            entries: nextEntries,
            updated_at: isoNow,
          },
        });
      }

      await invoke('reorder_entries_desktop', {
        sessionPath,
        entryIds: orderedIds,
        isoNow,
      });
      await get().refreshSessions({ forceReloadDetail: true });
      queueAutoPush(sessionPath);
    },

    deleteEntry: async (sessionPath, entryId) => {
      const targetEntry =
        get().activeSession?.session_path === sessionPath
          ? get().activeSession?.entries.find((e) => e.id === entryId)
          : undefined;
      const imagePath = targetEntry?.image_path;

      await invoke('delete_entry_desktop', {
        sessionPath,
        entryId,
        isoNow: formatLocalIso(new Date()),
      });
      if (imagePath) {
        set((state) => {
          if (!(imagePath in state.imageCache)) return state;
          const nextCache = { ...state.imageCache };
          delete nextCache[imagePath];
          return { imageCache: nextCache };
        });
      }
      await get().refreshSessions();
      queueAutoPush(sessionPath);
    },

    deleteNoteSession: async (sessionPath) => {
      const match = get().sessions.find((s) => s.session_path === sessionPath);
      await invoke('delete_note_session', { sessionPath });
      if (match) {
        get().clearSessionDirty(match.session_id);
      }
      if (get().selectedSessionPath === sessionPath) {
        set({ selectedSessionPath: null, activeSession: null });
      }
      await get().refreshSessions();
    },

    getImageBase64: async (imagePath) => {
      const cached = get().imageCache[imagePath];
      if (cached) return cached;

      const existingPromise = inFlightImageLoads.get(imagePath);
      if (existingPromise) return existingPromise;

      const promise = (async () => {
        try {
          const dataUrl = await invoke<string>('read_image_base64', { imagePath });
          set((state) => {
            const nextCache: Record<string, string> = {
              ...state.imageCache,
              [imagePath]: dataUrl,
            };
            const keys = Object.keys(nextCache);
            if (keys.length > MAX_IMAGE_CACHE_ENTRIES) {
              const activePaths = new Set(
                (state.activeSession?.entries || [])
                  .map((e) => e.image_path)
                  .filter((p): p is string => Boolean(p))
              );
              let toRemove = keys.length - MAX_IMAGE_CACHE_ENTRIES;
              for (const k of keys) {
                if (toRemove <= 0) break;
                if (k === imagePath || activePaths.has(k)) continue;
                delete nextCache[k];
                toRemove--;
              }
            }
            return { imageCache: nextCache };
          });
          return dataUrl;
        } catch {
          return null;
        } finally {
          inFlightImageLoads.delete(imagePath);
        }
      })();

      inFlightImageLoads.set(imagePath, promise);
      return promise;
    },
  };
});
