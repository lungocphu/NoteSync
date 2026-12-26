import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Crop,
  Download,
  ExternalLink,
  Folder,
  FolderPlus,
  FunctionSquare,
  GripVertical,
  HardDrive,
  Image as ImageIcon,
  ImagePlus,
  Link2,
  MessageSquarePlus,
  MessageSquareText,
  Mic,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Share2,
  Sigma,
  Sparkles,
  Table2,
  Tag,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { NotebookHubModal } from './components/NotebookHubModal';
import {
  addCustomTag,
  addImageNote,
  addTableNote,
  addTextNote,
  addVideoNote,
  createNewSession,
  db,
  deleteSession,
  deleteSessionEntry,
  getActiveTeamLabel,
  getAllTags,
  removeCustomTag,
  reorderSessionEntries,
  replaceImageNote,
  setSessionSharedTeam,
  togglePinSession,
  updateEntryContent,
  updateSessionTags,
  updateSessionTitle,
  updateSessionTopic,
  updateTableNoteEntry,
} from './db';
import type {
  ConnectivityState,
  GlobalSyncState,
  LocalSession,
  SessionEntry,
} from './types';
import { AnnotatorModal } from './components/AnnotatorModal';
import { NewSessionDialog } from './components/NewSessionDialog';
import { SettingsModal } from './components/SettingsModal';
import { SharedNoteViewer } from './components/SharedNoteViewer';
import { ShareNoteModal } from './components/ShareNoteModal';
import { SyncStatusPill } from './components/SyncStatusPill';
import { TableNoteModal } from './components/TableNoteModal';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { VideoNoteModal } from './components/VideoNoteModal';
import { ReplaceImageModal } from './components/ReplaceImageModal';
import { EmbeddedVideoPlayer } from './components/EmbeddedVideoPlayer';
import { extractImageFromDropMobile } from './services/imageImportMobile';
import {
  cleanupSharedVideoCacheMobile,
  consumePendingShareMobile,
  type IncomingSharePayload,
  loadSharedVideoAsFileMobile,
  readClipboardTextMobile,
  subscribeToIncomingSharesMobile,
} from './services/shareIntentMobile';
import {
  extractVideoUrlFromText,
  isGooglePhotosUrl,
  isLikelyVideoLink,
  parseVideoLink,
} from './services/videoLinkService';
import {
  checkMobileOtaUpdate,
  downloadAndApplyMobileOta,
  type MobileOtaManifest,
} from './services/otaUpdaterMobile';
import { VoiceInputButton } from './components/VoiceInputButton';
import { SpreadsheetTable } from './components/SpreadsheetTable';
import {
  appendTotalColumn,
  appendTotalRow,
  commitTableCell,
  exportTableToXlsxMobile,
  recalculateTable,
} from './utils/formulaTable';
import { dictateSpeech, getSavedVoiceLang } from './services/voiceInput';
import {
  AuthRequiredError,
  countPendingWork,
  getStoredGoogleEmail,
  hasEverLinkedGoogleAuth,
  hasStoredGoogleAuth,
  hydrateMobileAuthFromBackup,
  isInternetReachable,
  OfflineError,
  refreshMobileSessionSilently,
  requestGoogleAccessToken,
  sessionNeedsUpload,
  shouldRefreshMobileTokenSoon,
  SyncCancelledError,
  syncSessionToDrive,
} from './services/driveSync';
import { getNetworkStatus, subscribeNetworkAndResume } from './services/networkMonitor';

const ACTIVE_SESSION_KEY = 'linelog_active_session_id';
const LOCAL_MODE_KEY = 'notesync_local_mode';
const NOTE_SORT_MODE_KEY = 'notesync_note_sort_mode';
const NOTE_CUSTOM_ORDER_KEY = 'notesync_custom_note_order';
const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 25_000, 45_000, 90_000];

type NoteSortMode = 'date_desc' | 'date_asc' | 'updated_desc' | 'custom';

function loadCustomNoteOrder(): string[] {
  try {
    const raw = localStorage.getItem(NOTE_CUSTOM_ORDER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function App() {
  const [sessions, setSessions] = useState<LocalSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});

  // Online & Sync states
  const [localMode, setLocalMode] = useState<boolean>(
    () => localStorage.getItem(LOCAL_MODE_KEY) === '1'
  );
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [connectivityState, setConnectivityState] = useState<ConnectivityState>(() =>
    navigator.onLine ? 'online' : 'offline'
  );
  const [isSignedIn, setIsSignedIn] = useState<boolean>(() => hasStoredGoogleAuth());
  const [needsReauth, setNeedsReauth] = useState<boolean>(false);
  const [accountEmail, setAccountEmail] = useState<string>(() => getStoredGoogleEmail());
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  // Note management & editing states
  const [pendingPhotos, setPendingPhotos] = useState<File[]>([]);
  const [pendingPhotoIndex, setPendingPhotoIndex] = useState(0);
  const [showTextComposer, setShowTextComposer] = useState(false);
  const [showTableModal, setShowTableModal] = useState(false);
  const [gridCoordsMap, setGridCoordsMap] = useState<Record<string, boolean>>({});
  const [textNoteInput, setTextNoteInput] = useState('');
  const [voiceListening, setVoiceListening] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingEntryText, setEditingEntryText] = useState('');

  const [showSessionList, setShowSessionList] = useState(false);
  const [noteSearch, setNoteSearch] = useState('');
  const [noteFilter, setNoteFilter] = useState<'all' | 'pinned'>('all');
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [customTagInput, setCustomTagInput] = useState('');
  const [globalTags, setGlobalTags] = useState<string[]>([]);
  const [selectedTopicFilter, setSelectedTopicFilter] = useState<string>('all');
  const [collapsedTopics, setCollapsedTopics] = useState<Record<string, boolean>>({});
  const [addingHeaderTopic, setAddingHeaderTopic] = useState(false);
  const [headerTopicInput, setHeaderTopicInput] = useState('');

  const [showSettings, setShowSettings] = useState(false);
  const [showNotebookHub, setShowNotebookHub] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showNewSessionDialog, setShowNewSessionDialog] = useState(false);
  const [showVideoModal, setShowVideoModal] = useState(false);
  const [videoModalPreset, setVideoModalPreset] = useState<{
    mode?: 'file' | 'link';
    url?: string;
    caption?: string;
    file?: File | null;
    sourceBanner?: string | null;
    sharedCachePath?: string;
  } | null>(null);
  const [clipboardVideoSuggestion, setClipboardVideoSuggestion] = useState<{
    url: string;
    label: string;
  } | null>(null);
  const dismissedClipboardUrlRef = useRef<string>('');
  const showVideoModalRef = useRef<boolean>(false);
  showVideoModalRef.current = showVideoModal;
  const [replacingEntry, setReplacingEntry] = useState<{
    id: string;
    imageUrl?: string;
    caption: string;
  } | null>(null);
  const [replaceDropTargetId, setReplaceDropTargetId] = useState<string | null>(null);
  const [replacingCardId, setReplacingCardId] = useState<string | null>(null);
  const [otaUpdateManifest, setOtaUpdateManifest] = useState<MobileOtaManifest | null>(null);
  const [otaApplying, setOtaApplying] = useState(false);
  const [otaPercent, setOtaPercent] = useState<number>(0);
  const [otaBannerError, setOtaBannerError] = useState<string | null>(null);
  const [dragOverEntryId, setDragOverEntryId] = useState<string | null>(null);
  const [dragOverPosition, setDragOverPosition] = useState<'before' | 'after'>('before');
  const [pointerDragEntry, setPointerDragEntry] = useState<{
    entryId: string;
    entryIndex: number;
    startY: number;
    clientX: number;
    clientY: number;
    active: boolean;
  } | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const [sortMode, setSortMode] = useState<NoteSortMode>(() => {
    const saved = localStorage.getItem(NOTE_SORT_MODE_KEY);
    return saved === 'date_asc' || saved === 'updated_desc' || saved === 'custom'
      ? saved
      : 'date_desc';
  });
  const [customNoteOrder, setCustomNoteOrder] = useState<string[]>(() => loadCustomNoteOrder());
  const [draggedNoteId, setDraggedNoteId] = useState<string | null>(null);
  const [dragOverNoteId, setDragOverNoteId] = useState<string | null>(null);
  const [dragOverNotePos, setDragOverNotePos] = useState<'before' | 'after'>('before');

  const updateSortMode = (mode: NoteSortMode) => {
    setSortMode(mode);
    localStorage.setItem(NOTE_SORT_MODE_KEY, mode);
  };

  const saveCustomNoteOrder = (order: string[]) => {
    setCustomNoteOrder(order);
    localStorage.setItem(NOTE_CUSTOM_ORDER_KEY, JSON.stringify(order));
  };
  const [shareRoute, setShareRoute] = useState<{
    shareHash: string | null;
    gistId: string | null;
    srcUrl: string | null;
  }>(() => {
    const hash = window.location.hash;
    const params = new URLSearchParams(window.location.search);
    return {
      shareHash: hash.startsWith('#share=') ? hash.slice(7) : null,
      gistId: params.get('gist'),
      srcUrl: params.get('src'),
    };
  });

  useEffect(() => {
    const onHashOrPop = () => {
      const hash = window.location.hash;
      const params = new URLSearchParams(window.location.search);
      setShareRoute({
        shareHash: hash.startsWith('#share=') ? hash.slice(7) : null,
        gistId: params.get('gist'),
        srcUrl: params.get('src'),
      });
    };
    window.addEventListener('hashchange', onHashOrPop);
    window.addEventListener('popstate', onHashOrPop);
    return () => {
      window.removeEventListener('hashchange', onHashOrPop);
      window.removeEventListener('popstate', onHashOrPop);
    };
  }, []);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxEntryId, setLightboxEntryId] = useState<string | null>(null);
  const [editingImageEntry, setEditingImageEntry] = useState<{
    id: string;
    blob: Blob;
    caption: string;
    startInCropMode?: boolean;
  } | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('linelog_theme');
    return saved ? saved === 'dark' : false;
  });

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef<number>(0);
  const isSyncingRef = useRef<boolean>(false);
  const isOnlineRef = useRef<boolean>(navigator.onLine);
  const needsFullSyncOnReconnectRef = useRef<boolean>(false);
  const pendingAutoSyncRef = useRef<boolean>(false);
  const pendingAutoSyncSessionIdRef = useRef<string | undefined>(undefined);
  const pendingAutoSyncForceFullRef = useRef<boolean>(false);
  const reconnectSettleTimerRef = useRef<number | null>(null);
  const syncToastTimerRef = useRef<number | null>(null);
  const editSyncDebounceRef = useRef<number | null>(null);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!navigator.onLine) return;
      void checkMobileOtaUpdate({ silent: true }).then((res) => {
        if (!cancelled && res.status === 'available' && res.manifest) {
          setOtaUpdateManifest(res.manifest);
        }
      });
    }, 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('linelog_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  // Restore persisted Google auth from IndexedDB backup on mount and silently refresh if needed
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const restored = await hydrateMobileAuthFromBackup();
      if (cancelled) return;
      if (restored || hasStoredGoogleAuth() || hasEverLinkedGoogleAuth()) {
        setIsSignedIn(hasStoredGoogleAuth());
        setAccountEmail(getStoredGoogleEmail());
      }
      if (navigator.onLine && shouldRefreshMobileTokenSoon()) {
        const token = await refreshMobileSessionSilently();
        if (cancelled) return;
        if (token) {
          setIsSignedIn(true);
          setNeedsReauth(false);
          setAccountEmail(getStoredGoogleEmail());
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Proactive keep-alive: silently refresh access token before expiry while app is visible
  useEffect(() => {
    const keepAliveTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!isOnlineRef.current || !shouldRefreshMobileTokenSoon()) return;
      void refreshMobileSessionSilently().then((token) => {
        if (!token) return;
        setIsSignedIn(true);
        setNeedsReauth(false);
        setAccountEmail(getStoredGoogleEmail());
      });
    }, 4 * 60 * 1000);
    return () => window.clearInterval(keepAliveTimer);
  }, []);

  const showToast = useCallback((msg: string) => {
    setSyncToast(msg);
    if (syncToastTimerRef.current !== null) {
      window.clearTimeout(syncToastTimerRef.current);
    }
    syncToastTimerRef.current = window.setTimeout(() => {
      syncToastTimerRef.current = null;
      setSyncToast(null);
    }, 3500);
  }, []);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const runSyncRef = useRef<
    (
      session: LocalSession,
      interactiveAuth: boolean,
      opts?: { skipPull?: boolean }
    ) => Promise<void>
  >(async () => {});

  const scheduleRetry = useCallback(() => {
    if (!hasStoredGoogleAuth()) return;
    clearRetryTimer();
    const delay =
      RETRY_DELAYS_MS[Math.min(retryAttemptRef.current, RETRY_DELAYS_MS.length - 1)];
    retryAttemptRef.current += 1;
    retryTimerRef.current = window.setTimeout(async () => {
      retryTimerRef.current = null;
      const net = await getNetworkStatus();
      if (!net.connected) {
        isOnlineRef.current = false;
        setIsOnline(false);
        setConnectivityState('offline');
        needsFullSyncOnReconnectRef.current = true;
        scheduleRetry();
        return;
      }
      if (!net.validated) {
        setConnectivityState('reconnecting');
        const reachable = await isInternetReachable(undefined, 2_500);
        if (!reachable) {
          isOnlineRef.current = false;
          setIsOnline(false);
          setConnectivityState('offline');
          needsFullSyncOnReconnectRef.current = true;
          scheduleRetry();
          return;
        }
      }
      isOnlineRef.current = true;
      setIsOnline(true);
      setConnectivityState('online');
      const all = await db.sessions.orderBy('updated_at').reverse().toArray();
      if (all.length === 0) return;
      const pendingSession = all.find((s) => sessionNeedsUpload(s));
      if (pendingSession) {
        void runSyncRef.current(pendingSession, false, {
          skipPull: !needsFullSyncOnReconnectRef.current,
        });
      } else if (needsFullSyncOnReconnectRef.current) {
        const target =
          all.find((s) => s.session_id === activeSessionIdRef.current) || all[0];
        void runSyncRef.current(target, false, { skipPull: false });
      }
    }, delay);
  }, [clearRetryTimer]);

  const triggerAutoSync = useCallback(
    async (
      preferredSessionId?: string,
      opts?: { forceFullSync?: boolean; skipNavigatorCheck?: boolean }
    ) => {
      if (!hasStoredGoogleAuth()) return;
      if (!opts?.skipNavigatorCheck) {
        const net = await getNetworkStatus();
        if (!net.connected) {
          isOnlineRef.current = false;
          setIsOnline(false);
          setConnectivityState('offline');
          needsFullSyncOnReconnectRef.current = true;
          return;
        }
        isOnlineRef.current = true;
        setIsOnline(true);
        setConnectivityState('online');
      }
      if (isSyncingRef.current) {
        pendingAutoSyncRef.current = true;
        if (preferredSessionId) {
          pendingAutoSyncSessionIdRef.current = preferredSessionId;
        }
        if (opts?.forceFullSync) {
          pendingAutoSyncForceFullRef.current = true;
        }
        return;
      }
      const all = await db.sessions.orderBy('updated_at').reverse().toArray();
      if (all.length === 0) return;
      const target =
        (preferredSessionId && all.find((s) => s.session_id === preferredSessionId)) ||
        all.find((s) => sessionNeedsUpload(s)) ||
        all.find((s) => s.session_id === activeSessionIdRef.current) ||
        all[0];
      if (target) {
        // After a local edit on a specific note, prioritize pushing that note immediately
        // without scanning all old folders on Drive (unless reconnect full sync is pending).
        const skipPull =
          !opts?.forceFullSync &&
          !needsFullSyncOnReconnectRef.current &&
          Boolean(preferredSessionId);
        void runSyncRef.current(target, false, { skipPull });
      }
    },
    []
  );

  const scheduleDebouncedEditSync = useCallback(
    (sessionId: string) => {
      if (editSyncDebounceRef.current !== null) {
        window.clearTimeout(editSyncDebounceRef.current);
      }
      editSyncDebounceRef.current = window.setTimeout(() => {
        editSyncDebounceRef.current = null;
        void triggerAutoSync(sessionId);
      }, 800);
    },
    [triggerAutoSync]
  );

  useEffect(() => {
    const unsubscribe = subscribeNetworkAndResume({
      onReconnecting: () => {
        setConnectivityState('reconnecting');
      },
      onOnline: (validated) => {
        setSyncError(null);
        retryAttemptRef.current = 0;
        clearRetryTimer();
        needsFullSyncOnReconnectRef.current = true;
        if (reconnectSettleTimerRef.current !== null) {
          window.clearTimeout(reconnectSettleTimerRef.current);
        }

        if (validated) {
          isOnlineRef.current = true;
          setIsOnline(true);
          setConnectivityState('online');
          reconnectSettleTimerRef.current = window.setTimeout(async () => {
            reconnectSettleTimerRef.current = null;
            if (shouldRefreshMobileTokenSoon()) {
              const token = await refreshMobileSessionSilently();
              if (token) {
                setIsSignedIn(true);
                setNeedsReauth(false);
                setAccountEmail(getStoredGoogleEmail());
              }
            }
            void triggerAutoSync(undefined, {
              forceFullSync: true,
              skipNavigatorCheck: true,
            });
          }, 150);
          return;
        }

        setConnectivityState('reconnecting');
        reconnectSettleTimerRef.current = window.setTimeout(async () => {
          reconnectSettleTimerRef.current = null;
          const reachable = await isInternetReachable(undefined, 2_500);
          if (reachable) {
            isOnlineRef.current = true;
            setIsOnline(true);
            setConnectivityState('online');
            if (shouldRefreshMobileTokenSoon()) {
              const token = await refreshMobileSessionSilently();
              if (token) {
                setIsSignedIn(true);
                setNeedsReauth(false);
                setAccountEmail(getStoredGoogleEmail());
              }
            }
            void triggerAutoSync(undefined, {
              forceFullSync: true,
              skipNavigatorCheck: true,
            });
          } else {
            isOnlineRef.current = false;
            setIsOnline(false);
            setConnectivityState('offline');
            scheduleRetry();
          }
        }, 250);
      },
      onOffline: () => {
        syncAbortRef.current?.abort();
        isOnlineRef.current = false;
        setIsOnline(false);
        setConnectivityState('offline');
        setSyncError(null);
        needsFullSyncOnReconnectRef.current = true;
        if (reconnectSettleTimerRef.current !== null) {
          window.clearTimeout(reconnectSettleTimerRef.current);
          reconnectSettleTimerRef.current = null;
        }
      },
      onAppResume: () => {
        void getNetworkStatus().then(async (net) => {
          if (!net.connected) {
            isOnlineRef.current = false;
            setIsOnline(false);
            setConnectivityState('offline');
            needsFullSyncOnReconnectRef.current = true;
            return;
          }
          if (!net.validated) {
            setConnectivityState('reconnecting');
            const reachable = await isInternetReachable(undefined, 2_500);
            if (!reachable) {
              isOnlineRef.current = false;
              setIsOnline(false);
              setConnectivityState('offline');
              needsFullSyncOnReconnectRef.current = true;
              return;
            }
          }
          isOnlineRef.current = true;
          setIsOnline(true);
          setConnectivityState('online');
          retryAttemptRef.current = 0;
          clearRetryTimer();
          if (shouldRefreshMobileTokenSoon()) {
            const token = await refreshMobileSessionSilently();
            if (token) {
              setIsSignedIn(true);
              setNeedsReauth(false);
              setAccountEmail(getStoredGoogleEmail());
            }
          }
          void triggerAutoSync(undefined, {
            forceFullSync: needsFullSyncOnReconnectRef.current,
            skipNavigatorCheck: true,
          });
        });
      },
    });

    // Foreground safety net: recover from missed WebView/Android network transition events
    const safetyInterval = window.setInterval(async () => {
      if (
        document.visibilityState !== 'visible' ||
        !hasStoredGoogleAuth() ||
        isSyncingRef.current
      ) {
        return;
      }
      const all = await db.sessions.toArray();
      const hasPending = all.some((s) => sessionNeedsUpload(s));
      if (!hasPending && isOnlineRef.current && !needsFullSyncOnReconnectRef.current) {
        return;
      }
      const net = await getNetworkStatus();
      if (net.connected) {
        if (!net.validated) {
          const reachable = await isInternetReachable(undefined, 2_500);
          if (!reachable) return;
        }
        isOnlineRef.current = true;
        setIsOnline(true);
        setConnectivityState('online');
        void triggerAutoSync(undefined, {
          forceFullSync: needsFullSyncOnReconnectRef.current,
          skipNavigatorCheck: true,
        });
      }
    }, 15_000);

    return () => {
      unsubscribe();
      window.clearInterval(safetyInterval);
      if (reconnectSettleTimerRef.current !== null) {
        window.clearTimeout(reconnectSettleTimerRef.current);
        reconnectSettleTimerRef.current = null;
      }
      if (syncToastTimerRef.current !== null) {
        window.clearTimeout(syncToastTimerRef.current);
        syncToastTimerRef.current = null;
      }
      if (editSyncDebounceRef.current !== null) {
        window.clearTimeout(editSyncDebounceRef.current);
        editSyncDebounceRef.current = null;
      }
      clearRetryTimer();
    };
  }, [clearRetryTimer, scheduleRetry, triggerAutoSync]);

  const loadSessions = useCallback(async (forceCreateIfEmpty = false) => {
    const [all, tags] = await Promise.all([
      db.sessions.orderBy('updated_at').reverse().toArray(),
      getAllTags(),
    ]);
    setGlobalTags(tags);
    const canCreateInitial =
      forceCreateIfEmpty ||
      localMode ||
      isSignedIn ||
      hasStoredGoogleAuth() ||
      hasEverLinkedGoogleAuth();

    if (all.length === 0) {
      if (!canCreateInitial) {
        setSessions([]);
        setActiveSessionId(null);
        setTitleDraft('');
        return;
      }
      const initial = await createNewSession('Quick Note 1', ['Work']);
      setSessions([initial]);
      setActiveSessionId(initial.session_id);
      setTitleDraft(initial.title);
      localStorage.setItem(ACTIVE_SESSION_KEY, initial.session_id);
      return;
    }

    // Sort pinned notes first, then by created_at desc (fallback updated_at desc)
    const sorted = [...all].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return (
        b.created_at.localeCompare(a.created_at) ||
        b.updated_at.localeCompare(a.updated_at)
      );
    });

    setSessions(sorted);
    const savedId = localStorage.getItem(ACTIVE_SESSION_KEY);
    const chosen =
      sorted.find((s) => s.session_id === (activeSessionIdRef.current || savedId)) || sorted[0];
    setActiveSessionId(chosen.session_id);
    setTitleDraft(chosen.title);
    localStorage.setItem(ACTIVE_SESSION_KEY, chosen.session_id);
  }, [isSignedIn, localMode]);

  useEffect(() => {
    void getNetworkStatus().then((net) => {
      isOnlineRef.current = net.connected;
      setIsOnline(net.connected);
      setConnectivityState(net.connected ? (net.validated ? 'online' : 'reconnecting') : 'offline');
    });
    void loadSessions().then(() => {
      void triggerAutoSync(undefined, { forceFullSync: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.session_id === activeSessionId) || null,
    [sessions, activeSessionId]
  );
  const activeSessionRef = useRef<LocalSession | null>(activeSession);
  activeSessionRef.current = activeSession;

  // Filtered notes in Drawer
  const filteredSessions = useMemo(() => {
    const q = noteSearch.trim().toLowerCase();
    return sessions.filter((s) => {
      if (noteFilter === 'pinned' && !s.pinned) return false;
      const sessionTopic = s.topic?.trim() || '';
      if (selectedTopicFilter === '__uncategorized__' && sessionTopic !== '') return false;
      if (
        selectedTopicFilter !== 'all' &&
        selectedTopicFilter !== '__uncategorized__' &&
        sessionTopic !== selectedTopicFilter
      ) {
        return false;
      }
      if (!q) return true;
      const inTitle = s.title.toLowerCase().includes(q);
      const inTopic = sessionTopic.toLowerCase().includes(q);
      const inTags = (s.tags || []).some((t) => t.toLowerCase().includes(q));
      const inEntries = s.entries.some((e) =>
        e.type === 'text_note'
          ? e.content.toLowerCase().includes(q)
          : e.type === 'table_note'
            ? e.title.toLowerCase().includes(q) ||
              e.rows.some((r) => r.some((c) => c.toLowerCase().includes(q)))
            : e.caption.toLowerCase().includes(q)
      );
      return inTitle || inTopic || inTags || inEntries;
    });
  }, [sessions, noteSearch, noteFilter, selectedTopicFilter]);

  const groupedSessions = useMemo(() => {
    const orderIndex = new Map<string, number>();
    customNoteOrder.forEach((id, idx) => orderIndex.set(id, idx));

    const sortList = (items: LocalSession[]) =>
      [...items].sort((a, b) => {
        if (sortMode === 'custom') {
          const ia = orderIndex.get(a.session_id);
          const ib = orderIndex.get(b.session_id);
          if (ia !== undefined && ib !== undefined) return ia - ib;
          if (ia !== undefined) return 1;
          if (ib !== undefined) return -1;
          return b.created_at.localeCompare(a.created_at);
        }
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        if (sortMode === 'date_asc') {
          return (
            a.created_at.localeCompare(b.created_at) ||
            a.updated_at.localeCompare(b.updated_at)
          );
        }
        if (sortMode === 'updated_desc') {
          return (
            b.updated_at.localeCompare(a.updated_at) ||
            b.created_at.localeCompare(a.created_at)
          );
        }
        return (
          b.created_at.localeCompare(a.created_at) ||
          b.updated_at.localeCompare(a.updated_at)
        );
      });

    const groups = new Map<string, LocalSession[]>();
    const uncategorized: LocalSession[] = [];
    for (const s of filteredSessions) {
      const t = s.topic?.trim();
      if (!t) {
        uncategorized.push(s);
      } else {
        const list = groups.get(t) || [];
        list.push(s);
        groups.set(t, list);
      }
    }
    const result: Array<{ key: string; label: string; items: LocalSession[] }> = Array.from(
      groups.entries()
    )
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([topic, items]) => ({ key: topic, label: topic, items: sortList(items) }));

    if (uncategorized.length > 0) {
      result.push({
        key: '__uncategorized__',
        label: 'Uncategorized',
        items: sortList(uncategorized),
      });
    }
    return result;
  }, [filteredSessions, sortMode, customNoteOrder]);

  const handleNudgeCustomNote = (
    groupItems: LocalSession[],
    sessionId: string,
    delta: -1 | 1
  ) => {
    const idx = groupItems.findIndex((x) => x.session_id === sessionId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= groupItems.length) return;
    const targetId = groupItems[nextIdx].session_id;
    const visibleIds = groupedSessions.flatMap((g) => g.items.map((x) => x.session_id));
    const seed = Array.from(new Set([...customNoteOrder, ...visibleIds, ...sessions.map((s) => s.session_id)]));
    const nextOrder = seed.filter((id) => id !== sessionId);
    const tIdx = nextOrder.indexOf(targetId);
    if (tIdx >= 0) {
      nextOrder.splice(delta > 0 ? tIdx + 1 : tIdx, 0, sessionId);
      saveCustomNoteOrder(nextOrder);
      updateSortMode('custom');
    }
  };

  const handleDropCustomNote = (
    fromId: string,
    targetId: string,
    pos: 'before' | 'after'
  ) => {
    setDraggedNoteId(null);
    setDragOverNoteId(null);
    if (!fromId || fromId === targetId) return;
    const visibleIds = groupedSessions.flatMap((g) => g.items.map((x) => x.session_id));
    const seed = Array.from(new Set([...customNoteOrder, ...visibleIds, ...sessions.map((s) => s.session_id)]));
    const nextOrder = seed.filter((id) => id !== fromId);
    const tIdx = nextOrder.indexOf(targetId);
    if (tIdx >= 0) {
      nextOrder.splice(pos === 'after' ? tIdx + 1 : tIdx, 0, fromId);
      saveCustomNoteOrder(nextOrder);
      updateSortMode('custom');
    }
  };

  const toggleTopicCollapsed = (key: string) => {
    setCollapsedTopics((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  useEffect(() => {
    let revoked = false;
    const createdUrls: string[] = [];

    async function loadImages() {
      if (!activeSession) {
        setImageUrls({});
        return;
      }
      const imgs = await db.images
        .where('session_id')
        .equals(activeSession.session_id)
        .toArray();
      if (revoked) return;
      const map: Record<string, string> = {};
      for (const img of imgs) {
        const url = URL.createObjectURL(img.blob);
        createdUrls.push(url);
        map[img.image_file] = url;
      }
      setImageUrls(map);
    }

    loadImages();
    return () => {
      revoked = true;
      createdUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [activeSession]);

  const globalPending = useMemo(() => countPendingWork(sessions), [sessions]);
  const isGoogleLinked =
    isSignedIn || hasStoredGoogleAuth() || hasEverLinkedGoogleAuth();

  const syncState: GlobalSyncState = useMemo(() => {
    if (isSyncing) return 'syncing';
    if (connectivityState === 'reconnecting') return 'reconnecting';
    if (!isGoogleLinked) return 'local';
    if (needsReauth) return 'reauth';
    if (connectivityState === 'offline' || !isOnline) return 'offline';
    if (syncError) return 'error';
    if (globalPending.pendingSessions > 0) return 'pending';
    return 'synced';
  }, [
    isSyncing,
    connectivityState,
    isGoogleLinked,
    needsReauth,
    isOnline,
    syncError,
    globalPending.pendingSessions,
  ]);

  const handleTitleBlur = async () => {
    if (!activeSession) return;
    if (titleDraft.trim() !== activeSession.title) {
      await updateSessionTitle(activeSession.session_id, titleDraft);
      await loadSessions();
      void triggerAutoSync(activeSession.session_id);
    }
  };

  const existingTopics = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      const t = s.topic?.trim();
      if (t) set.add(t);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [sessions]);

  const handleCreateSession = async (title: string, topic?: string, shareToTeam = true) => {
    const created = await createNewSession(title, [], topic, shareToTeam);
    localStorage.setItem(ACTIVE_SESSION_KEY, created.session_id);
    setActiveSessionId(created.session_id);
    setTitleDraft(created.title);
    setShowNewSessionDialog(false);
    setShowSessionList(false);
    await loadSessions();
    void triggerAutoSync(created.session_id);
  };

  const handleSelectSession = (session: LocalSession) => {
    localStorage.setItem(ACTIVE_SESSION_KEY, session.session_id);
    setActiveSessionId(session.session_id);
    setTitleDraft(session.title);
    setEditingEntryId(null);
    setShowSessionList(false);
  };

  const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteSession(sessionId);
    if (activeSessionId === sessionId) {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      setActiveSessionId(null);
    }
    await loadSessions();
  };

  const handleTogglePin = async () => {
    if (!activeSession) return;
    await togglePinSession(activeSession.session_id);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleChangeActiveTopic = async (topic?: string) => {
    if (!activeSession) return;
    await updateSessionTopic(activeSession.session_id, topic);
    setAddingHeaderTopic(false);
    setHeaderTopicInput('');
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleToggleTag = async (tag: string) => {
    if (!activeSession) return;
    const current = activeSession.tags || [];
    const next = current.includes(tag) ? current.filter((t) => t !== tag) : [...current, tag];
    await updateSessionTags(activeSession.session_id, next);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleAddCustomTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !customTagInput.trim()) return;
    const canonical = await addCustomTag(customTagInput);
    if (!canonical) return;
    const current = activeSession.tags || [];
    const alreadyOnSession = current.some(
      (t) => t.toLowerCase() === canonical.toLowerCase()
    );
    if (!alreadyOnSession) {
      await updateSessionTags(activeSession.session_id, [...current, canonical]);
    }
    setCustomTagInput('');
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleRemoveGlobalTag = async (tag: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await removeCustomTag(tag);
    await loadSessions();
  };

  const sortedAvailableTags = useMemo(() => {
    const activeLower = new Set((activeSession?.tags || []).map((t) => t.toLowerCase()));
    const usageCounts = new Map<string, number>();
    for (const s of sessions) {
      for (const t of s.tags || []) {
        const lower = t.toLowerCase();
        usageCounts.set(lower, (usageCounts.get(lower) || 0) + 1);
      }
    }
    return globalTags
      .filter((t) => !activeLower.has(t.toLowerCase()))
      .sort((a, b) => {
        const diff =
          (usageCounts.get(b.toLowerCase()) || 0) - (usageCounts.get(a.toLowerCase()) || 0);
        return diff !== 0 ? diff : a.localeCompare(b);
      });
  }, [globalTags, activeSession, sessions]);

  const resizeImageFileToJpegBlob = async (file: File, maxWidth: number): Promise<Blob> => {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Failed to load image'));
        image.src = url;
      });
      const targetWidth = maxWidth > 0 ? Math.min(maxWidth, img.naturalWidth) : img.naturalWidth;
      const ratio = targetWidth / img.naturalWidth;
      const targetHeight = Math.round(img.naturalHeight * ratio);
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not initialize canvas');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to export JPEG blob'))),
          'image/jpeg',
          0.85
        );
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handlePhotoSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter(
      (f) => !f.type || f.type.startsWith('image/')
    );
    if (files.length > 0) {
      setPendingPhotos(files);
      setPendingPhotoIndex(0);
    }
    e.target.value = '';
  };

  const handleSaveAnnotation = async (blob: Blob, caption: string) => {
    if (!activeSession) return;
    const sessionId = activeSession.session_id;
    await addImageNote(sessionId, blob, caption);
    const hasMorePhotos = pendingPhotoIndex + 1 < pendingPhotos.length;
    if (hasMorePhotos) {
      setPendingPhotoIndex((i) => i + 1);
    } else {
      setPendingPhotos([]);
      setPendingPhotoIndex(0);
    }
    await loadSessions();
    // Wait until the last photo in the batch is saved before kicking off auto-sync
    if (!hasMorePhotos) {
      void triggerAutoSync(sessionId);
    }
  };

  const handleSaveAllAnnotations = async (
    firstBlob: Blob,
    firstCaption: string,
    maxWidth: number
  ) => {
    if (!activeSession) return;
    const sessionId = activeSession.session_id;
    await addImageNote(sessionId, firstBlob, firstCaption);
    for (const file of pendingPhotos.slice(pendingPhotoIndex + 1)) {
      let blob: Blob = file;
      try {
        blob = await resizeImageFileToJpegBlob(file, maxWidth);
      } catch {
        blob = file;
      }
      await addImageNote(sessionId, blob, '');
    }
    setPendingPhotos([]);
    setPendingPhotoIndex(0);
    await loadSessions();
    void triggerAutoSync(sessionId);
  };

  const handleAddTextNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !textNoteInput.trim()) return;
    await addTextNote(activeSession.session_id, textNoteInput);
    setTextNoteInput('');
    setShowTextComposer(false);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleStartVoiceNote = async () => {
    if (voiceListening) return;
    setVoiceListening(true);
    try {
      const spoken = await dictateSpeech(getSavedVoiceLang());
      if (spoken) {
        setTextNoteInput((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
      }
      setShowTextComposer(true);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Voice input failed');
    } finally {
      setVoiceListening(false);
    }
  };

  const startEditEntry = (entry: SessionEntry) => {
    if (entry.type === 'table_note') return;
    setEditingEntryId(entry.id);
    setEditingEntryText(entry.type === 'text_note' ? entry.content : entry.caption);
  };

  const saveEditEntry = async () => {
    if (!activeSession || !editingEntryId) return;
    await updateEntryContent(activeSession.session_id, editingEntryId, editingEntryText);
    setEditingEntryId(null);
    setEditingEntryText('');
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleOpenImageEditor = async (entryId: string, startInCropMode = false) => {
    if (!activeSession) return;
    const entry = activeSession.entries.find(
      (e) => e.id === entryId && e.type === 'image_note'
    );
    if (!entry || entry.type !== 'image_note' || !entry.image_file) return;
    const rec = await db.images.get(`${activeSession.session_id}::${entry.image_file}`);
    if (!rec?.blob) {
      setSyncError('Chưa tải xong file ảnh này để chỉnh sửa.');
      return;
    }
    setEditingImageEntry({
      id: entry.id,
      blob: rec.blob,
      caption: entry.caption || '',
      startInCropMode,
    });
  };

  const handleDeleteEntry = async (entryId: string) => {
    if (!activeSession) return;
    await deleteSessionEntry(activeSession.session_id, entryId);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleStartOffline = async () => {
    localStorage.setItem(LOCAL_MODE_KEY, '1');
    setLocalMode(true);
    setSyncError(null);
    await loadSessions(true);
  };

  const handleGoogleSignIn = async () => {
    setSyncError(null);
    try {
      await requestGoogleAccessToken(true);
      localStorage.removeItem(LOCAL_MODE_KEY);
      setLocalMode(false);
      setIsSignedIn(true);
      setNeedsReauth(false);
      setAccountEmail(getStoredGoogleEmail());
      await loadSessions(true);
      void triggerAutoSync(activeSessionIdRef.current || undefined, { forceFullSync: true });
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Google Sign-In failed');
    }
  };

  const runSync = useCallback(
    async (
      targetSession: LocalSession,
      interactiveAuth: boolean,
      opts?: { skipPull?: boolean }
    ) => {
      if (isSyncingRef.current) return;
      isSyncingRef.current = true;
      clearRetryTimer();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      setSyncError(null);
      setIsSyncing(true);
      try {
        const freshTarget =
          (await db.sessions.get(targetSession.session_id)) || targetSession;
        const stats = await syncSessionToDrive(
          freshTarget,
          (msg) => setSyncMessage(msg),
          controller.signal,
          {
            interactiveAuth,
            skipPull: opts?.skipPull,
            onAuthenticated: () => {
              setIsSignedIn(true);
              setNeedsReauth(false);
              setAccountEmail(getStoredGoogleEmail());
            },
            onSessionSynced: () => {
              void loadSessions();
            },
          }
        );
        retryAttemptRef.current = 0;
        isOnlineRef.current = true;
        setIsOnline(true);
        setConnectivityState('online');
        setIsSignedIn(true);
        setNeedsReauth(false);
        setAccountEmail(getStoredGoogleEmail());
        setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        if (!opts?.skipPull) {
          needsFullSyncOnReconnectRef.current = false;
        }
        setSyncMessage(null);
        await loadSessions();
        if (stats.pushedSessions > 0 || stats.pulledSessions > 0) {
          const parts: string[] = [];
          if (stats.pushedSessions > 0) parts.push(`${stats.pushedSessions}↑`);
          if (stats.pulledSessions > 0) parts.push(`${stats.pulledSessions}↓`);
          const sec = (stats.durationMs / 1000).toFixed(1);
          showToast(`Synced ${parts.join(' · ')} in ${sec}s`);
        }
      } catch (err) {
        setSyncMessage(null);
        if (err instanceof SyncCancelledError) {
          setSyncError(null);
        } else if (err instanceof AuthRequiredError) {
          setNeedsReauth(true);
          setSyncError(err.message);
        } else if (err instanceof OfflineError) {
          const net = await getNetworkStatus();
          if (!net.connected) {
            isOnlineRef.current = false;
            setIsOnline(false);
            setConnectivityState('offline');
          }
          needsFullSyncOnReconnectRef.current = true;
          // When internet is absent or very weak, stay Pending quietly and retry automatically
          setSyncError(interactiveAuth ? err.message : null);
          scheduleRetry();
        } else {
          setSyncError(err instanceof Error ? err.message : 'Sync failed');
          scheduleRetry();
        }
      } finally {
        if (syncAbortRef.current === controller) {
          syncAbortRef.current = null;
        }
        isSyncingRef.current = false;
        setIsSyncing(false);
        if (pendingAutoSyncRef.current) {
          const nextPreferredId = pendingAutoSyncSessionIdRef.current;
          const nextForceFull = pendingAutoSyncForceFullRef.current;
          pendingAutoSyncRef.current = false;
          pendingAutoSyncSessionIdRef.current = undefined;
          pendingAutoSyncForceFullRef.current = false;
          window.setTimeout(() => {
            void triggerAutoSync(nextPreferredId, { forceFullSync: nextForceFull });
          }, 150);
        }
      }
    },
    [clearRetryTimer, loadSessions, scheduleRetry, showToast, triggerAutoSync]
  );

  useEffect(() => {
    runSyncRef.current = runSync;
  }, [runSync]);

  const handleSyncNow = async () => {
    if (!activeSession || isSyncing) return;
    const fresh = (await db.sessions.get(activeSession.session_id)) || activeSession;
    await runSync(fresh, true, { skipPull: false });
  };

  const handleCancelSync = () => {
    syncAbortRef.current?.abort();
  };

  const replaceEntryWithBlob = async (entryId: string, rawBlob: Blob, caption?: string) => {
    if (!activeSession) return;
    const savedMax = Number(
      localStorage.getItem('linelog_annotator_max_width') ??
        localStorage.getItem('notesync_image_max_width') ??
        '1600'
    );
    const maxWidth = Number.isFinite(savedMax) && savedMax >= 0 ? savedMax : 1600;
    const resizedBlob = await new Promise<Blob>((resolve) => {
      if (maxWidth === 0) {
        resolve(rawBlob);
        return;
      }
      const img = new Image();
      const url = URL.createObjectURL(rawBlob);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawBlob);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((b) => resolve(b || rawBlob), 'image/jpeg', 0.85);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(rawBlob);
      };
      img.src = url;
    });
    await replaceImageNote(activeSession.session_id, entryId, resizedBlob, caption);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const applyOptimisticEntryOrder = useCallback((sessionId: string, nextIds: string[]) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.session_id !== sessionId) return s;
        const byId = new Map(s.entries.map((e) => [e.id, e]));
        const nextEntries = nextIds
          .map((id) => byId.get(id))
          .filter((e): e is SessionEntry => Boolean(e));
        for (const e of s.entries) {
          if (!nextIds.includes(e.id)) nextEntries.push(e);
        }
        return { ...s, entries: nextEntries, local_dirty: true };
      })
    );
  }, []);

  const commitEntryOrder = useCallback(
    async (sessionId: string, nextIds: string[]) => {
      applyOptimisticEntryOrder(sessionId, nextIds);
      await reorderSessionEntries(sessionId, nextIds);
      await loadSessions();
      void triggerAutoSync(sessionId);
    },
    [applyOptimisticEntryOrder, loadSessions, triggerAutoSync]
  );

  const handleMoveEntry = async (entryId: string, delta: -1 | 1) => {
    if (!activeSession) return;
    const ids = activeSession.entries.map((e) => e.id);
    const idx = ids.indexOf(entryId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(idx, 1);
    next.splice(nextIdx, 0, moved);
    await commitEntryOrder(activeSession.session_id, next);
  };

  const handleMoveEntryToIndex = async (entryId: string, targetIdx: number) => {
    if (!activeSession) return;
    const ids = activeSession.entries.map((e) => e.id);
    const idx = ids.indexOf(entryId);
    const clamped = Math.max(0, Math.min(ids.length - 1, targetIdx));
    if (idx < 0 || clamped === idx) return;
    const next = [...ids];
    const [moved] = next.splice(idx, 1);
    next.splice(clamped, 0, moved);
    await commitEntryOrder(activeSession.session_id, next);
  };

  const handleDropEntry = useCallback(
    async (
      targetEntryId: string,
      position: 'before' | 'after' = dragOverPosition,
      explicitFromId?: string
    ) => {
      const fromId = explicitFromId;
      setDragOverEntryId(null);
      const current = activeSessionRef.current;
      if (!current || !fromId || fromId === targetEntryId) {
        return;
      }
      const ids = current.entries.map((e) => e.id);
      const fromIdx = ids.indexOf(fromId);
      if (fromIdx < 0 || !ids.includes(targetEntryId)) return;
      const next = [...ids];
      const [moved] = next.splice(fromIdx, 1);
      const targetIdx = next.indexOf(targetEntryId);
      const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
      next.splice(insertIdx, 0, moved);
      await commitEntryOrder(current.session_id, next);
    },
    [commitEntryOrder, dragOverPosition]
  );

  const pointerDragEntryRef = useRef(pointerDragEntry);
  pointerDragEntryRef.current = pointerDragEntry;
  const mobileDragOverRef = useRef<{ id: string | null; pos: 'before' | 'after' }>({
    id: dragOverEntryId,
    pos: dragOverPosition,
  });
  mobileDragOverRef.current = { id: dragOverEntryId, pos: dragOverPosition };
  const handleDropEntryRef = useRef(handleDropEntry);
  handleDropEntryRef.current = handleDropEntry;

  useEffect(() => {
    if (!pointerDragEntry) return;
    let rafId = 0;

    const updateHoverTarget = (clientY: number) => {
      const container = mainScrollRef.current;
      if (!container) return;
      const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-entry-id]'));
      let nextId: string | null = null;
      let nextPos: 'before' | 'after' = 'before';
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          nextId = card.dataset.entryId || null;
          nextPos = clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          break;
        }
      }
      if (!nextId && cards.length > 0) {
        const firstRect = cards[0].getBoundingClientRect();
        const lastRect = cards[cards.length - 1].getBoundingClientRect();
        if (clientY < firstRect.top) {
          nextId = cards[0].dataset.entryId || null;
          nextPos = 'before';
        } else if (clientY > lastRect.bottom) {
          nextId = cards[cards.length - 1].dataset.entryId || null;
          nextPos = 'after';
        }
      }
      mobileDragOverRef.current = { id: nextId, pos: nextPos };
      setDragOverEntryId(nextId);
      setDragOverPosition(nextPos);
    };

    const tickScroll = () => {
      const current = pointerDragEntryRef.current;
      const container = mainScrollRef.current;
      if (!current?.active || !container) {
        rafId = 0;
        return;
      }
      const rect = container.getBoundingClientRect();
      const edge = 60;
      let delta = 0;
      if (current.clientY < rect.top + edge) {
        delta = -Math.max(4, Math.round(((rect.top + edge - current.clientY) / edge) * 14));
      } else if (current.clientY > rect.bottom - edge) {
        delta = Math.max(4, Math.round(((current.clientY - (rect.bottom - edge)) / edge) * 14));
      }
      if (delta !== 0) {
        container.scrollTop += delta;
        updateHoverTarget(current.clientY);
      }
      rafId = window.requestAnimationFrame(tickScroll);
    };

    const onPointerMove = (e: PointerEvent) => {
      const current = pointerDragEntryRef.current;
      if (!current) return;
      const becameActive = current.active || Math.abs(e.clientY - current.startY) > 4;
      if (becameActive && !current.active) {
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
        if (!rafId) rafId = window.requestAnimationFrame(tickScroll);
      }
      const nextDrag = {
        ...current,
        clientX: e.clientX,
        clientY: e.clientY,
        active: becameActive,
      };
      pointerDragEntryRef.current = nextDrag;
      setPointerDragEntry(nextDrag);
      if (becameActive) {
        updateHoverTarget(e.clientY);
      }
    };

    const finishDrag = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      const current = pointerDragEntryRef.current;
      const hover = mobileDragOverRef.current;
      pointerDragEntryRef.current = null;
      setPointerDragEntry(null);
      setDragOverEntryId(null);
      if (current?.active && hover.id && hover.id !== current.entryId) {
        void handleDropEntryRef.current(hover.id, hover.pos, current.entryId);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [Boolean(pointerDragEntry)]);

  const handleSaveVideoNote = async (opts: {
    blob?: Blob;
    fileExt?: string;
    mimeType?: string;
    videoUrl?: string;
    caption: string;
    targetSessionId?: string;
  }) => {
    const targetId = opts.targetSessionId || activeSession?.session_id;
    if (!targetId) return;
    await addVideoNote(targetId, opts);
    if (opts.videoUrl) {
      dismissedClipboardUrlRef.current = opts.videoUrl.trim();
      setClipboardVideoSuggestion(null);
    }
    if (targetId !== activeSession?.session_id) {
      setActiveSessionId(targetId);
      localStorage.setItem(ACTIVE_SESSION_KEY, targetId);
    }
    await loadSessions();
    void triggerAutoSync(targetId);
  };

  const closeVideoModal = useCallback(() => {
    const cachePath = videoModalPreset?.sharedCachePath;
    setShowVideoModal(false);
    setVideoModalPreset(null);
    if (cachePath) {
      void cleanupSharedVideoCacheMobile(cachePath);
    }
  }, [videoModalPreset]);

  const handleIncomingShare = useCallback(
    async (payload: IncomingSharePayload) => {
      if (!payload) return;
      if (payload.kind === 'error') {
        showToast(payload.error || 'Không đọc được nội dung chia sẻ.');
        return;
      }

      const rawText = [payload.url, payload.text].filter(Boolean).join(' ');
      const extractedUrl = extractVideoUrlFromText(rawText);

      if (extractedUrl) {
        dismissedClipboardUrlRef.current = extractedUrl;
        setClipboardVideoSuggestion(null);
        setVideoModalPreset({
          mode: 'link',
          url: extractedUrl,
          caption: payload.subject || '',
          sourceBanner: isGooglePhotosUrl(extractedUrl)
            ? 'Nhận link trực tiếp từ Google Photos'
            : `Nhận link ${parseVideoLink(extractedUrl).label} từ Chia sẻ`,
        });
        setShowVideoModal(true);
        return;
      }

      if (payload.kind === 'video' && payload.filePath) {
        try {
          const sharedFile = await loadSharedVideoAsFileMobile(payload);
          setVideoModalPreset({
            mode: 'file',
            file: sharedFile,
            caption: payload.subject || '',
            sourceBanner: payload.sourceApp
              ? `Nhận video trực tiếp từ ${payload.sourceApp}`
              : 'Nhận video từ Chia sẻ',
            sharedCachePath: payload.filePath,
          });
          setShowVideoModal(true);
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : 'Không đọc được video được chia sẻ.'
          );
          void cleanupSharedVideoCacheMobile(payload.filePath);
        }
        return;
      }

      if (payload.text?.trim()) {
        setTextNoteInput(payload.text.trim());
        setShowTextComposer(true);
      }
    },
    [showToast]
  );

  // Listen for Android Share Sheet / PWA Web Share Target payloads
  useEffect(() => {
    void consumePendingShareMobile().then((pending) => {
      if (pending) {
        void handleIncomingShare(pending);
      }
    });
    return subscribeToIncomingSharesMobile((payload) => {
      void handleIncomingShare(payload);
    });
  }, [handleIncomingShare]);

  // Silently detect newly copied Google Photos / Drive / video links when returning to NoteSync
  useEffect(() => {
    const checkClipboard = async () => {
      if (showVideoModalRef.current || !activeSessionIdRef.current) return;
      const text = await readClipboardTextMobile({ silent: true });
      if (!text) return;
      const extracted = extractVideoUrlFromText(text);
      if (!extracted || !isLikelyVideoLink(extracted)) return;
      if (extracted === dismissedClipboardUrlRef.current) return;
      const alreadyInSession = activeSessionRef.current?.entries.some(
        (entry) => entry.type === 'video_note' && entry.video_url?.trim() === extracted
      );
      if (alreadyInSession) {
        dismissedClipboardUrlRef.current = extracted;
        return;
      }
      setClipboardVideoSuggestion({
        url: extracted,
        label: parseVideoLink(extracted).label,
      });
    };

    const onFocus = () => {
      void checkClipboard();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkClipboard();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    let capRemove: (() => Promise<void>) | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          window.setTimeout(() => void checkClipboard(), 260);
        }
      })
        .then((h) => {
          capRemove = h.remove;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      if (capRemove) void capRemove().catch(() => {});
    };
  }, []);

  const renderNotesSidebarBody = (showCloseButton: boolean) => (
    <>
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <img src="/icon.svg" alt="" className="h-5 w-5 rounded-md" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 sm:text-base">
              Notes ({sessions.length})
            </h2>
          </div>
          {globalPending.pendingSessions > 0 && (
            <p className="mt-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
              {globalPending.pendingSessions} note(s) waiting to sync
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowNewSessionDialog(true)}
            className="flex items-center gap-1 rounded-xl bg-amber-500 px-2.5 py-1.5 text-xs font-bold text-slate-950 shadow-2xs transition hover:bg-amber-400 active:scale-95"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New
          </button>
          {showCloseButton && (
            <button
              type="button"
              onClick={() => setShowSessionList(false)}
              className="rounded-xl bg-slate-100 p-1.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Search & Filter */}
      <div className="mb-2 flex shrink-0 items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={noteSearch}
            onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
            onChange={(e) => setNoteSearch(e.target.value)}
            placeholder="Search notes, tags..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
        <button
          type="button"
          onClick={() => setNoteFilter((f) => (f === 'all' ? 'pinned' : 'all'))}
          className={`flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold ${
            noteFilter === 'pinned'
              ? 'bg-amber-500 text-slate-950'
              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
          }`}
        >
          <Pin className="h-3.5 w-3.5" />
          Pin
        </button>
      </div>

      {/* Sort Selector */}
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950">
        <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-slate-500">
          <ArrowUpDown className="h-3.5 w-3.5 text-amber-500" />
          Sắp xếp:
        </span>
        <select
          value={sortMode}
          onChange={(e) => updateSortMode(e.target.value as NoteSortMode)}
          aria-label="Sắp xếp note"
          className="min-w-0 flex-1 bg-transparent text-right text-xs font-semibold text-slate-800 focus:outline-none dark:text-slate-100"
        >
          <option value="date_desc">Ngày: Mới → Cũ</option>
          <option value="date_asc">Ngày: Cũ → Mới</option>
          <option value="updated_desc">Vừa chỉnh sửa</option>
          <option value="custom">Tùy chỉnh</option>
        </select>
      </div>

      {/* Topic Filter Pills */}
      <div className="mb-2 flex shrink-0 items-center gap-1 overflow-x-auto pb-0.5">
        <button
          type="button"
          onClick={() => setSelectedTopicFilter('all')}
          className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
            selectedTopicFilter === 'all'
              ? 'bg-amber-500 text-slate-950'
              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
          }`}
        >
          All ({sessions.length})
        </button>
        {existingTopics.map((topic) => (
          <button
            key={topic}
            type="button"
            onClick={() => setSelectedTopicFilter(topic)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
              selectedTopicFilter === topic
                ? 'bg-amber-500 text-slate-950'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <Folder className="h-2.5 w-2.5" />
            {topic}
          </button>
        ))}
        {sessions.some((s) => !s.topic?.trim()) && (
          <button
            type="button"
            onClick={() => setSelectedTopicFilter('__uncategorized__')}
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
              selectedTopicFilter === '__uncategorized__'
                ? 'bg-amber-500 text-slate-950'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            Uncategorized
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        {groupedSessions.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-500">No matching notes.</p>
        ) : (
          groupedSessions.map((group) => {
            const isCollapsed = Boolean(collapsedTopics[group.key]);
            return (
              <div key={group.key} className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => toggleTopicCollapsed(group.key)}
                  className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <Folder className="h-3 w-3 shrink-0 text-amber-500" />
                    <span className="truncate">{group.label}</span>
                  </span>
                  <span className="ml-2 shrink-0 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {group.items.length}
                  </span>
                </button>

                {!isCollapsed && (
                  <div className="space-y-1.5 pl-1">
                    {group.items.map((s, sIdx) => {
                      const pending = s.entries.filter((e) => e.sync_status !== 'synced').length;
                      const needsSync = sessionNeedsUpload(s);
                      const isActive = s.session_id === activeSession?.session_id;
                      const dateSource =
                        sortMode === 'updated_desc' ? s.updated_at : s.created_at;
                      const timeLabel = dateSource.slice(0, 16).replace('T', ' ');
                      const isNoteDropTarget =
                        dragOverNoteId === s.session_id && draggedNoteId !== s.session_id;
                      return (
                        <div
                          key={s.session_id}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', s.session_id);
                            e.dataTransfer.effectAllowed = 'move';
                            setDraggedNoteId(s.session_id);
                          }}
                          onDragOver={(e) => {
                            if (!draggedNoteId) return;
                            e.preventDefault();
                            const rect = e.currentTarget.getBoundingClientRect();
                            const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                            setDragOverNoteId(s.session_id);
                            setDragOverNotePos(pos);
                          }}
                          onDragLeave={() => {
                            if (dragOverNoteId === s.session_id) setDragOverNoteId(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const fromId =
                              draggedNoteId || e.dataTransfer.getData('text/plain');
                            const rect = e.currentTarget.getBoundingClientRect();
                            const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                            handleDropCustomNote(fromId, s.session_id, pos);
                          }}
                          onDragEnd={() => {
                            setDraggedNoteId(null);
                            setDragOverNoteId(null);
                          }}
                          onClick={() => handleSelectSession(s)}
                          className={`cursor-pointer rounded-2xl border p-2.5 transition ${
                            isActive
                              ? 'border-amber-400 bg-amber-50/90 ring-1 ring-amber-400/60 dark:border-amber-500 dark:bg-amber-500/15'
                              : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950'
                          } ${draggedNoteId === s.session_id ? 'opacity-50' : ''} ${
                            isNoteDropTarget && dragOverNotePos === 'before'
                              ? 'border-t-4 border-t-amber-500'
                              : isNoteDropTarget && dragOverNotePos === 'after'
                              ? 'border-b-4 border-b-amber-500'
                              : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex min-w-0 items-center gap-1.5">
                              {isGoogleLinked && (
                                <span
                                  className={`h-2 w-2 shrink-0 rounded-full ${
                                    needsSync ? 'bg-amber-500' : 'bg-emerald-500'
                                  }`}
                                  title={needsSync ? 'Pending sync' : 'Synced'}
                                />
                              )}
                              {s.pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                              <span className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">
                                {s.title}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {sortMode === 'custom' && group.items.length > 1 && (
                                <>
                                  <button
                                    type="button"
                                    disabled={sIdx === 0}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleNudgeCustomNote(group.items, s.session_id, -1);
                                    }}
                                    className="rounded-md p-1 text-slate-400 hover:text-amber-600 disabled:opacity-25"
                                    title="Đưa lên"
                                  >
                                    <ArrowUp className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={sIdx === group.items.length - 1}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleNudgeCustomNote(group.items, s.session_id, 1);
                                    }}
                                    className="rounded-md p-1 text-slate-400 hover:text-amber-600 disabled:opacity-25"
                                    title="Đưa xuống"
                                  >
                                    <ArrowDown className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                              <span className="tabular-nums rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {s.entries.length}
                                {pending > 0 ? ` · ${pending}p` : ''}
                              </span>
                              {sessions.length > 1 && (
                                <button
                                  type="button"
                                  onClick={(e) => handleDeleteSession(s.session_id, e)}
                                  className="rounded-lg p-1 text-slate-400 hover:text-rose-500"
                                  title="Delete note"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                            <span className="truncate tabular-nums">{timeLabel}</span>
                            {s.shared_team && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                                <Users className="h-2.5 w-2.5" />
                                Team
                              </span>
                            )}
                          </div>
                          {s.tags && s.tags.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {s.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400"
                                >
                                  #{tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </>
  );

  if (shareRoute.shareHash || shareRoute.gistId || shareRoute.srcUrl) {
    return (
      <SharedNoteViewer
        shareHash={shareRoute.shareHash}
        gistId={shareRoute.gistId}
        srcUrl={shareRoute.srcUrl}
        onExitSharedMode={() => {
          window.history.replaceState(null, '', window.location.pathname);
          setShareRoute({ shareHash: null, gistId: null, srcUrl: null });
        }}
      />
    );
  }

  if (!localMode && !isSignedIn && !hasStoredGoogleAuth() && !hasEverLinkedGoogleAuth() && sessions.length === 0) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <div className="w-full max-w-sm rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <img
            src="/icon.svg"
            alt="NoteSync"
            className="mx-auto mb-3 h-16 w-16 rounded-2xl border border-slate-200 bg-white p-1 shadow-xs"
          />
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            NoteSync
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Capture field notes, annotated photos, tables &amp; voice offline — sync automatically with Google Drive when online.
          </p>

          {!isOnline && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
              You are currently offline. Start offline right now and connect Google Drive later!
            </div>
          )}

          {syncError && (
            <div className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
              {syncError}
            </div>
          )}

          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-sm transition hover:bg-amber-400 active:scale-95"
            >
              <Cloud className="h-4 w-4" />
              Sign In with Google Drive
            </button>

            <button
              type="button"
              onClick={() => void handleStartOffline()}
              className={`flex w-full items-center justify-center gap-2 rounded-2xl border px-4 py-2.5 text-xs font-bold transition active:scale-95 ${
                !isOnline
                  ? 'border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-300'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              <HardDrive className="h-4 w-4" />
              Start Offline Now (Local Mode)
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
          >
            <Settings className="h-3.5 w-3.5" />
            OAuth &amp; App Settings
          </button>
        </div>

        {showSettings && (
          <SettingsModal
            darkMode={darkMode}
            isSignedIn={isSignedIn}
            needsReauth={needsReauth}
            accountEmail={accountEmail}
            connectivityState={connectivityState}
            pendingCount={globalPending.pendingSessions}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onAuthChanged={(signedIn) => {
              setIsSignedIn(signedIn);
              if (signedIn) {
                localStorage.removeItem(LOCAL_MODE_KEY);
                setLocalMode(false);
                setNeedsReauth(false);
                setAccountEmail(getStoredGoogleEmail());
                setSyncError(null);
                void loadSessions(true).then(() =>
                  triggerAutoSync(undefined, { forceFullSync: true })
                );
              }
            }}
            onClose={() => setShowSettings(false)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full overflow-hidden bg-slate-50 pt-[env(safe-area-inset-top)] text-slate-900 dark:bg-slate-950 dark:text-slate-50">
      {/* Persistent Left Sidebar when screen width >= 640px (Landscape phone / Tablet) */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900 sm:flex lg:w-72">
        {renderNotesSidebarBody(false)}
      </aside>

      {/* Main Note Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {/* Top Header (non-sticky flex child so Android keyboard never overlaps or hides title) */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-3 py-2 shadow-2xs dark:border-slate-800 dark:bg-slate-900 sm:py-1.5">
        <div className="mx-auto flex max-w-2xl flex-col gap-1.5">
          {/* Row 1: Notes Drawer (portrait), Title input, SyncStatusPill, Settings */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowSessionList(true)}
              className="relative flex shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 sm:hidden"
              title="All Notes"
            >
              <BookOpen className="h-4 w-4 text-amber-500" />
              <span className="tabular-nums">{sessions.length}</span>
              {globalPending.pendingSessions > 0 && (
                <span className="h-2 w-2 rounded-full bg-amber-500" />
              )}
            </button>

            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleTitleBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              placeholder="Note Title..."
              className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-bold text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-50"
            />

            <SyncStatusPill
              state={syncState}
              pendingCount={globalPending.pendingSessions}
              syncMessage={syncMessage}
              lastSyncedAt={lastSyncedAt}
              onSyncNow={() => void handleSyncNow()}
              onCancelSync={handleCancelSync}
              onReconnect={() => void handleGoogleSignIn()}
              onConnectDrive={() => void handleGoogleSignIn()}
            />

            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="shrink-0 rounded-xl border border-slate-200 bg-slate-100 p-1.5 text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              title="Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>

          {/* Row 2: Compact single-line scrollable pills (Pin, Topic, Tags, Team, Share, #tags) */}
          {activeSession && (
            <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={handleTogglePin}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                  activeSession?.pinned
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                }`}
                title={activeSession?.pinned ? 'Unpin note' : 'Pin note'}
              >
                <Pin className="h-3 w-3" />
                {activeSession?.pinned ? 'Pinned' : 'Pin'}
              </button>

              {/* Topic selector pill */}
              <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                <Folder className="h-3 w-3 text-amber-500" />
                {addingHeaderTopic ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleChangeActiveTopic(headerTopicInput);
                    }}
                    className="inline-flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={headerTopicInput}
                      onChange={(e) => setHeaderTopicInput(e.target.value)}
                      placeholder="Topic name..."
                      autoFocus
                      className="w-24 bg-transparent text-[11px] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="text-amber-600 hover:text-amber-500"
                      title="Save topic"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingHeaderTopic(false);
                        setHeaderTopicInput('');
                      }}
                      className="text-slate-400 hover:text-slate-600"
                      title="Cancel"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </form>
                ) : (
                  <select
                    value={activeSession.topic || ''}
                    onChange={(e) => {
                      if (e.target.value === '__new_topic__') {
                        setAddingHeaderTopic(true);
                        setHeaderTopicInput('');
                      } else {
                        void handleChangeActiveTopic(e.target.value || undefined);
                      }
                    }}
                    aria-label="Note Topic"
                    className="bg-transparent text-[11px] font-semibold focus:outline-none"
                  >
                    <option value="">Uncategorized</option>
                    {existingTopics.map((topic) => (
                      <option key={topic} value={topic}>
                        {topic}
                      </option>
                    ))}
                    <option value="__new_topic__">+ New topic...</option>
                  </select>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowTagPicker((v) => !v)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                  showTagPicker
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                }`}
                title="Manage Tags"
              >
                <Tag className="h-3 w-3" />
                Tags
              </button>

              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-bold text-white shadow-2xs hover:bg-blue-700 active:scale-95"
                title="Share Read-Only Link"
              >
                <Share2 className="h-3 w-3" />
                Share
              </button>

              <button
                type="button"
                onClick={() => setShowNotebookHub(true)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 shadow-2xs hover:bg-indigo-100 active:scale-95"
                title="AI & NotebookLM Hub"
              >
                <Sparkles className="h-3 w-3 text-indigo-600" />
                AI &amp; Notebook
              </button>

              {activeSession.shared_team ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                  <Users className="h-3 w-3" />
                  Team: {activeSession.shared_team}
                  <button
                    type="button"
                    onClick={async () => {
                      const updated = await setSessionSharedTeam(activeSession.session_id, undefined);
                      if (updated) {
                        setSessions((prev) =>
                          prev.map((s) => (s.session_id === updated.session_id ? updated : s))
                        );
                        scheduleDebouncedEditSync(updated.session_id);
                      }
                    }}
                    className="ml-0.5 rounded-full p-0.5 hover:bg-sky-200 dark:hover:bg-sky-500/30"
                    title="Make Personal (stop sharing)"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ) : (
                getActiveTeamLabel() && (
                  <button
                    type="button"
                    onClick={async () => {
                      const label = getActiveTeamLabel();
                      if (!label) return;
                      const updated = await setSessionSharedTeam(activeSession.session_id, label);
                      if (updated) {
                        setSessions((prev) =>
                          prev.map((s) => (s.session_id === updated.session_id ? updated : s))
                        );
                        scheduleDebouncedEditSync(updated.session_id);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/10 dark:text-sky-300"
                  >
                    <Users className="h-3 w-3" />
                    Share to {getActiveTeamLabel()}
                  </button>
                )
              )}

              {(activeSession.tags || []).map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleToggleTag(tag)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-400"
                  title="Tap to remove tag"
                >
                  #{tag}
                  <X className="h-3 w-3" />
                </button>
              ))}
            </div>
          )}

          {/* Expandable Tag Picker Tray */}
          {activeSession && showTagPicker && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2 dark:border-slate-800 dark:bg-slate-950">
              {sortedAvailableTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white pl-2 pr-1 py-0.5 text-[11px] font-medium text-slate-600 hover:border-amber-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  <button
                    type="button"
                    onClick={() => handleToggleTag(tag)}
                    className="hover:text-amber-600 dark:hover:text-amber-400"
                  >
                    + {tag}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleRemoveGlobalTag(tag, e)}
                    className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-rose-500 dark:hover:bg-slate-700"
                    title={`Remove "${tag}" from tag list`}
                    aria-label={`Remove ${tag} from tag list`}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              <form onSubmit={handleAddCustomTag} className="inline-flex items-center gap-1">
                <input
                  type="text"
                  value={customTagInput}
                  onChange={(e) => setCustomTagInput(e.target.value)}
                  placeholder="Custom tag..."
                  className="w-24 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                />
                <button
                  type="submit"
                  className="rounded-full bg-amber-500 p-1 text-slate-950"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </form>
            </div>
          )}

          {syncToast && !syncError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {syncToast}
              </span>
              <button
                type="button"
                onClick={() => setSyncToast(null)}
                className="text-emerald-500 hover:text-emerald-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {syncError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
              <span className="min-w-0 flex-1 break-words">{syncError}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  className="rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-rose-700 shadow-2xs ring-1 ring-rose-200 hover:bg-rose-100 dark:bg-slate-800 dark:text-rose-200 dark:ring-rose-500/30"
                >
                  Settings
                </button>
                <button
                  type="button"
                  onClick={() => void (needsReauth ? handleGoogleSignIn() : handleSyncNow())}
                  className="rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-rose-700"
                >
                  {needsReauth ? 'Reconnect' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={() => setSyncError(null)}
                  className="p-0.5 text-rose-400 hover:text-rose-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Main Chronological Timeline */}
      <main
        ref={mainScrollRef}
        className="mx-auto min-h-0 w-full max-w-2xl flex-1 overflow-y-auto px-3 py-4"
      >
        {activeSession && (
          <div className="mb-3 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="truncate font-mono">{activeSession.folder_name}</span>
            <span className="shrink-0">{activeSession.entries.length} items</span>
          </div>
        )}

        {!activeSession || activeSession.entries.length === 0 ? (
          <div className="mt-8 rounded-3xl border border-dashed border-slate-300 bg-white p-6 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900/60">
            <p className="text-base font-bold text-slate-900 dark:text-slate-100">Empty Note</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Capture photos, add multiple images, dictate voice notes, or sync from Google Drive.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="flex items-center justify-center gap-1.5 rounded-2xl bg-amber-500 px-3 py-2.5 text-xs font-extrabold text-slate-950 shadow-xs active:scale-95"
              >
                <Camera className="h-4 w-4" />
                Camera
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex items-center justify-center gap-1.5 rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-800 active:scale-95 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
              >
                <ImagePlus className="h-4 w-4" />
                Add Images
              </button>
              <button
                type="button"
                onClick={() => setShowTextComposer(true)}
                className="flex items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-700 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <MessageSquarePlus className="h-4 w-4" />
                Text Note
              </button>
              <button
                type="button"
                onClick={() => void handleSyncNow()}
                className="flex items-center justify-center gap-1.5 rounded-2xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs font-bold text-blue-700 active:scale-95 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-300"
              >
                <RefreshCw className="h-4 w-4" />
                Sync Drive
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {activeSession.entries.map((entry, entryIdx) => {
              const isDraggingThis = Boolean(
                pointerDragEntry?.active && pointerDragEntry.entryId === entry.id
              );
              const isDropTarget = Boolean(
                pointerDragEntry?.active &&
                  dragOverEntryId === entry.id &&
                  pointerDragEntry.entryId !== entry.id
              );
              return (
                <article
                  key={entry.id}
                  data-entry-id={entry.id}
                  onDragOver={(e) => {
                    const isExternalImageDrag =
                      entry.type === 'image_note' &&
                      (e.dataTransfer.types.includes('Files') ||
                        e.dataTransfer.types.includes('text/uri-list') ||
                        e.dataTransfer.types.includes('text/html'));
                    if (isExternalImageDrag) {
                      e.preventDefault();
                      e.stopPropagation();
                      setReplaceDropTargetId(entry.id);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (
                      replaceDropTargetId === entry.id &&
                      !e.currentTarget.contains(e.relatedTarget as Node | null)
                    ) {
                      setReplaceDropTargetId(null);
                    }
                  }}
                  onDrop={(e) => {
                    if (
                      replaceDropTargetId === entry.id ||
                      (entry.type === 'image_note' &&
                        (e.dataTransfer.files.length > 0 ||
                          e.dataTransfer.types.includes('text/uri-list') ||
                          e.dataTransfer.types.includes('text/html')))
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setReplaceDropTargetId(null);
                      void (async () => {
                        setReplacingCardId(entry.id);
                        try {
                          const res = await extractImageFromDropMobile(e.dataTransfer);
                          if (res) {
                            await replaceEntryWithBlob(entry.id, res.blob);
                          }
                        } catch (err) {
                          setSyncError(err instanceof Error ? err.message : 'Không thể thay thế ảnh.');
                        } finally {
                          setReplacingCardId(null);
                        }
                      })();
                    }
                  }}
                  className={`overflow-hidden rounded-2xl border bg-white shadow-sm transition dark:bg-slate-900 ${
                    isDraggingThis
                      ? 'opacity-50 border-amber-400 ring-2 ring-amber-300/60'
                      : replaceDropTargetId === entry.id
                      ? 'border-blue-500 ring-2 ring-blue-400/50'
                      : isDropTarget && dragOverPosition === 'before'
                      ? 'border-slate-200 border-t-4 border-t-amber-500 ring-1 ring-amber-400/30 dark:border-slate-800'
                      : isDropTarget && dragOverPosition === 'after'
                      ? 'border-slate-200 border-b-4 border-b-amber-500 ring-1 ring-amber-400/30 dark:border-slate-800'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-2 dark:border-slate-800/80 dark:bg-slate-900">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={activeSession.entries.length <= 1}
                        onPointerDown={(e) => {
                          if (e.pointerType === 'mouse' && e.button !== 0) return;
                          if (activeSession.entries.length <= 1) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setPointerDragEntry({
                            entryId: entry.id,
                            entryIndex: entryIdx,
                            startY: e.clientY,
                            clientX: e.clientX,
                            clientY: e.clientY,
                            active: false,
                          });
                        }}
                        title="Kéo để sắp xếp lại vị trí sự kiện"
                        className="inline-flex shrink-0 touch-none cursor-grab items-center rounded p-1 text-slate-500 hover:bg-amber-50 hover:text-amber-700 active:cursor-grabbing active:text-amber-600 disabled:cursor-default disabled:opacity-35"
                      >
                        <GripVertical className="h-4 w-4" />
                      </button>
                      <select
                        value={entryIdx + 1}
                        disabled={activeSession.entries.length <= 1}
                        onChange={(e) =>
                          void handleMoveEntryToIndex(entry.id, Number(e.target.value) - 1)
                        }
                        aria-label={`Thứ tự sự kiện ${entryIdx + 1}`}
                        title="Chọn vị trí thứ tự cho sự kiện này"
                        className="shrink-0 rounded-md border border-amber-200 bg-amber-50 px-1 py-0.5 font-mono text-[11px] font-bold text-amber-800 hover:bg-amber-100 focus:border-amber-500 focus:outline-none disabled:opacity-60 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
                      >
                        {activeSession.entries.map((_, i) => (
                          <option key={i + 1} value={i + 1}>
                            #{i + 1}
                          </option>
                        ))}
                      </select>
                      {entry.type === 'image_note' ? (
                        <ImageIcon className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      ) : entry.type === 'video_note' ? (
                        <Video className="h-3.5 w-3.5 shrink-0 text-purple-600" />
                      ) : entry.type === 'table_note' ? (
                        <Table2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      ) : (
                        <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                      )}
                      <span
                        title={entry.id}
                        className="tabular-nums font-mono text-xs font-bold text-slate-700 dark:text-slate-200"
                      >
                        {entry.timestamp}
                      </span>
                      {entry.author && (
                        <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                          {entry.author}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <span
                        className={`mr-1 inline-flex items-center gap-1 text-[11px] font-semibold ${
                          entry.sync_status === 'synced'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            entry.sync_status === 'synced' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                        />
                        {entry.sync_status === 'synced' ? 'Synced' : 'Pending'}
                      </span>
                      {activeSession.entries.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={entryIdx === 0}
                            onClick={() => void handleMoveEntry(entry.id, -1)}
                            className="rounded-lg p-1 text-slate-600 hover:bg-amber-50 hover:text-amber-700 disabled:opacity-25 dark:text-slate-300 dark:hover:bg-slate-800"
                            title="Đưa lên trên"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={entryIdx === activeSession.entries.length - 1}
                            onClick={() => void handleMoveEntry(entry.id, 1)}
                            className="rounded-lg p-1 text-slate-600 hover:bg-amber-50 hover:text-amber-700 disabled:opacity-25 dark:text-slate-300 dark:hover:bg-slate-800"
                            title="Đưa xuống dưới"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {entry.type === 'image_note' && (
                        <>
                          {entry.image_file && (
                            <button
                              type="button"
                              onClick={() => void handleOpenImageEditor(entry.id, true)}
                              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-amber-600 dark:hover:bg-slate-800"
                              title="Cắt / Xoay / Vẽ chỉnh sửa ảnh"
                            >
                              <Crop className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setReplacingEntry({
                                id: entry.id,
                                imageUrl: entry.image_file ? imageUrls[entry.image_file] : undefined,
                                caption: entry.caption || '',
                              });
                            }}
                            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800"
                            title="Thay thế ảnh (Clipboard, Google Photos, kéo thả hoặc file)"
                          >
                            <ImagePlus className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {entry.type !== 'table_note' && entry.type !== 'video_note' && (
                        <button
                          type="button"
                          onClick={() => startEditEntry(entry)}
                          className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-amber-500 dark:hover:bg-slate-800"
                          title="Edit note"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteEntry(entry.id)}
                        className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-500 dark:hover:bg-slate-800"
                        title="Delete entry"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {entry.type === 'video_note' ? (
                    <div>
                      {entry.video_file && imageUrls[entry.video_file] ? (
                        <video
                          src={imageUrls[entry.video_file]}
                          controls
                          playsInline
                          preload="metadata"
                          className="max-h-80 w-full bg-slate-100 object-contain dark:bg-slate-950"
                        />
                      ) : entry.video_url ? (
                        <EmbeddedVideoPlayer url={entry.video_url} />
                      ) : (
                        <div className="flex h-28 items-center justify-center bg-slate-100 text-xs text-slate-500 dark:bg-slate-950">
                          Loading {entry.video_file || 'video'}...
                        </div>
                      )}
                      {entry.caption && (
                        <p className="whitespace-pre-wrap px-3.5 py-2.5 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                          {entry.caption}
                        </p>
                      )}
                    </div>
                  ) : entry.type === 'image_note' ? (
                    <div className="relative">
                      {entry.image_file && imageUrls[entry.image_file] ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (!entry.image_file) return;
                            setLightboxUrl(imageUrls[entry.image_file]);
                            setLightboxEntryId(entry.id);
                          }}
                          className="block w-full bg-slate-100 dark:bg-slate-950"
                        >
                          <img
                            src={imageUrls[entry.image_file]}
                            alt={entry.caption || entry.image_file}
                            className="max-h-72 w-full object-contain"
                          />
                        </button>
                      ) : entry.image_url ? (
                        <div className="border-t border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                              <Link2 className="h-3 w-3" />
                              Link ảnh chia sẻ
                            </span>
                            <a
                              href={entry.image_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950 shadow-2xs hover:bg-amber-400"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              Mở ảnh
                            </a>
                          </div>
                          <p className="mt-1.5 truncate font-mono text-[11px] text-slate-500">
                            {entry.image_url}
                          </p>
                        </div>
                      ) : (
                        <div className="flex h-36 items-center justify-center bg-slate-100 text-xs text-slate-500 dark:bg-slate-950">
                          Loading {entry.image_file}...
                        </div>
                      )}
                      {replaceDropTargetId === entry.id && (
                        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 border-2 border-dashed border-blue-500 bg-blue-50/90 text-blue-700">
                          <ImagePlus className="h-6 w-6" />
                          <span className="text-xs font-bold">Thả ảnh để thay thế</span>
                        </div>
                      )}
                      {replacingCardId === entry.id && (
                        <div className="absolute inset-0 flex items-center justify-center bg-white/85 text-xs font-bold text-blue-700">
                          Đang thay thế ảnh...
                        </div>
                      )}
                      {entry.caption && (
                        <p className="px-3.5 py-2.5 text-sm font-medium leading-relaxed">
                          {entry.caption}
                        </p>
                      )}
                    </div>
                  ) : entry.type === 'table_note' ? (
                    (() => {
                      const hasFormulas = Boolean(
                        entry.formulas && Object.keys(entry.formulas).length > 0
                      );
                      const showGridCoords = gridCoordsMap[entry.id] ?? hasFormulas;
                      return (
                        <div className="p-3">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-bold text-slate-900">{entry.title}</span>
                              {hasFormulas && (
                                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                  fx
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  const cols = entry.rows[0]?.length || 2;
                                  const next = recalculateTable(
                                    [...entry.rows, Array(cols).fill('')],
                                    entry.formulas
                                  );
                                  await updateTableNoteEntry(
                                    activeSession.session_id,
                                    entry.id,
                                    entry.title,
                                    next.rows,
                                    next.formulas
                                  );
                                  await loadSessions();
                                  scheduleDebouncedEditSync(activeSession.session_id);
                                }}
                                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                              >
                                +Row
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const next = recalculateTable(
                                    entry.rows.map((r, i) => [
                                      ...r,
                                      i === 0 ? `Col ${r.length + 1}` : '',
                                    ]),
                                    entry.formulas
                                  );
                                  await updateTableNoteEntry(
                                    activeSession.session_id,
                                    entry.id,
                                    entry.title,
                                    next.rows,
                                    next.formulas
                                  );
                                  await loadSessions();
                                  scheduleDebouncedEditSync(activeSession.session_id);
                                }}
                                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                              >
                                +Col
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const next = appendTotalColumn(entry.rows, entry.formulas, 'SUM');
                                  setGridCoordsMap((prev) => ({ ...prev, [entry.id]: true }));
                                  await updateTableNoteEntry(
                                    activeSession.session_id,
                                    entry.id,
                                    entry.title,
                                    next.rows,
                                    next.formulas
                                  );
                                  await loadSessions();
                                  scheduleDebouncedEditSync(activeSession.session_id);
                                }}
                                className="inline-flex items-center gap-0.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700"
                              >
                                <Sigma className="h-3 w-3" /> Col
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const next = appendTotalRow(entry.rows, entry.formulas, 'SUM');
                                  setGridCoordsMap((prev) => ({ ...prev, [entry.id]: true }));
                                  await updateTableNoteEntry(
                                    activeSession.session_id,
                                    entry.id,
                                    entry.title,
                                    next.rows,
                                    next.formulas
                                  );
                                  await loadSessions();
                                  scheduleDebouncedEditSync(activeSession.session_id);
                                }}
                                className="inline-flex items-center gap-0.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700"
                              >
                                <Sigma className="h-3 w-3" /> Row
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setGridCoordsMap((prev) => ({
                                    ...prev,
                                    [entry.id]: !showGridCoords,
                                  }))
                                }
                                className={`inline-flex items-center gap-0.5 rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                                  showGridCoords
                                    ? 'border-amber-300 bg-amber-50 text-amber-800'
                                    : 'border-slate-200 bg-slate-50 text-slate-600'
                                }`}
                              >
                                <FunctionSquare className="h-3 w-3" /> fx
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  exportTableToXlsxMobile(entry.title, entry.rows, entry.formulas)
                                }
                                className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                              >
                                <Download className="h-3 w-3" /> .xlsx
                              </button>
                            </div>
                          </div>
                          <SpreadsheetTable
                            rows={entry.rows}
                            formulas={entry.formulas}
                            showGridCoords={showGridCoords}
                            onCommitCell={async (rIdx, cIdx, rawInput) => {
                              const next = commitTableCell(
                                entry.rows,
                                entry.formulas,
                                rIdx,
                                cIdx,
                                rawInput
                              );
                              await updateTableNoteEntry(
                                activeSession.session_id,
                                entry.id,
                                entry.title,
                                next.rows,
                                next.formulas
                              );
                              await loadSessions();
                              scheduleDebouncedEditSync(activeSession.session_id);
                            }}
                          />
                        </div>
                      );
                    })()
                  ) : (
                    <p className="whitespace-pre-wrap px-3.5 py-3 text-sm leading-relaxed">
                      {entry.content}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* Bottom Thumb-Friendly Action Bar */}
      <footer className="shrink-0 border-t border-slate-200 bg-white px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900 sm:py-1.5">
        <div className="mx-auto max-w-2xl">
          <div className="grid grid-cols-6 gap-1">
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handlePhotoSelected}
              className="hidden"
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handlePhotoSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-amber-500 py-2.5 text-[10px] font-extrabold text-slate-950 shadow-md shadow-amber-500/20 active:scale-[0.98]"
            >
              <Camera className="h-4 w-4" />
              Camera
            </button>

            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-amber-500/40 bg-amber-500/15 py-2.5 text-[10px] font-bold text-amber-700 active:scale-[0.98] dark:text-amber-400"
            >
              <ImagePlus className="h-4 w-4" />
              Image
            </button>

            <button
              type="button"
              onClick={() => {
                setVideoModalPreset(null);
                setShowVideoModal(true);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-purple-500/40 bg-purple-500/15 py-2.5 text-[10px] font-bold text-purple-700 active:scale-[0.98] dark:text-purple-300"
            >
              <Video className="h-4 w-4" />
              Video
            </button>

            <button
              type="button"
              onClick={() => setShowTableModal(true)}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-emerald-500/40 bg-emerald-500/15 py-2.5 text-[10px] font-bold text-emerald-700 active:scale-[0.98] dark:text-emerald-400"
            >
              <Table2 className="h-4 w-4" />
              Table
            </button>

            <button
              type="button"
              onClick={handleStartVoiceNote}
              disabled={voiceListening}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-blue-600 py-2.5 text-[10px] font-extrabold text-white shadow-md shadow-blue-600/20 active:scale-[0.98] disabled:opacity-60"
            >
              <Mic className={`h-4 w-4 ${voiceListening ? 'animate-pulse' : ''}`} />
              {voiceListening ? 'Listening' : 'Voice'}
            </button>

            <button
              type="button"
              onClick={() => setShowTextComposer(true)}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-slate-300 bg-slate-100 py-2.5 text-[10px] font-bold text-slate-800 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <MessageSquarePlus className="h-4 w-4" />
              Text
            </button>
          </div>
        </div>
      </footer>

      {/* Elevated Quick Text / Voice Note Modal (anchored high at top so keyboard never covers text) */}
      {showTextComposer && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-3 pt-4 backdrop-blur-xs sm:items-center sm:pt-4">
          <form
            onSubmit={handleAddTextNote}
            className="w-full max-w-lg space-y-2.5 rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">New Text / Voice Note</h3>
              <button
                type="button"
                onClick={() => setShowTextComposer(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              rows={4}
              autoFocus
              value={textNoteInput}
              onChange={(e) => setTextNoteInput(e.target.value)}
              placeholder="Nhập hoặc bấm Micro để nói ghi chú..."
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="flex items-center justify-between gap-2">
              <VoiceInputButton
                showLangToggle
                label="Nói thêm"
                onTranscript={(spoken) =>
                  setTextNoteInput((prev) =>
                    prev.trim() ? `${prev.trim()} ${spoken}` : spoken
                  )
                }
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowTextComposer(false)}
                  className="rounded-xl bg-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!textNoteInput.trim()}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  Save Note
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Elevated Edit Entry Modal (anchored high at top so keyboard never covers text) */}
      {editingEntryId && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-3 pt-4 backdrop-blur-xs sm:items-center sm:pt-4">
          <div className="w-full max-w-lg space-y-2.5 rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Edit Note</h3>
              <button
                type="button"
                onClick={() => setEditingEntryId(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              rows={4}
              autoFocus
              value={editingEntryText}
              onChange={(e) => setEditingEntryText(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="flex items-center justify-between gap-2">
              <VoiceInputButton
                showLangToggle
                label="Nói thêm"
                onTranscript={(spoken) =>
                  setEditingEntryText((prev) =>
                    prev.trim() ? `${prev.trim()} ${spoken}` : spoken
                  )
                }
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingEntryId(null)}
                  className="rounded-xl bg-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveEditEntry}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950"
                >
                  <Check className="h-3.5 w-3.5" />
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Image Caption & Optional Annotator Modal */}
      {pendingPhotos[pendingPhotoIndex] && (
        <AnnotatorModal
          imageFile={pendingPhotos[pendingPhotoIndex]}
          currentIndex={pendingPhotoIndex}
          totalCount={pendingPhotos.length}
          onCancel={() => {
            setPendingPhotos([]);
            setPendingPhotoIndex(0);
          }}
          onSave={handleSaveAnnotation}
          onSaveAll={handleSaveAllAnnotations}
        />
      )}

      {/* Edit / Crop Existing Image Modal */}
      {editingImageEntry && activeSession && (
        <AnnotatorModal
          imageFile={editingImageEntry.blob}
          initialCaption={editingImageEntry.caption}
          initialCropMode={editingImageEntry.startInCropMode}
          saveButtonLabel="Lưu ảnh đã sửa"
          onCancel={() => setEditingImageEntry(null)}
          onSave={async (annotatedBlob, caption) => {
            await replaceImageNote(
              activeSession.session_id,
              editingImageEntry.id,
              annotatedBlob,
              caption
            );
            await loadSessions();
            void triggerAutoSync(activeSession.session_id);
            setEditingImageEntry(null);
          }}
        />
      )}

      {/* Notes Manager Drawer (portrait / narrow screens < 640px only — immune to keyboard height shrink) */}
      {showSessionList && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-2 pt-4 backdrop-blur-xs sm:hidden">
          <div className="flex max-h-full w-full max-w-md flex-col rounded-3xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            {renderNotesSidebarBody(true)}
          </div>
        </div>
      )}

      {/* Excel / Standard Table Modal */}
      {showTableModal && activeSession && (
        <TableNoteModal
          onCancel={() => setShowTableModal(false)}
          onSave={async (title, rows, formulas) => {
            await addTableNote(activeSession.session_id, title, rows, formulas);
            setShowTableModal(false);
            await loadSessions();
            void triggerAutoSync(activeSession.session_id);
          }}
        />
      )}

      {/* Share Note Modal */}
      {showShareModal && activeSession && (
        <ShareNoteModal
          session={activeSession}
          onClose={() => setShowShareModal(false)}
        />
      )}

      {/* AI & NotebookLM Intelligence Hub Modal */}
      {showNotebookHub && (
        <NotebookHubModal
          sessions={sessions}
          activeSession={activeSession}
          isGoogleLinked={isSignedIn || hasStoredGoogleAuth()}
          onClose={() => setShowNotebookHub(false)}
        />
      )}

      {/* New Note Dialog */}
      <NewSessionDialog
        isOpen={showNewSessionDialog}
        defaultTitle={`Note ${sessions.length + 1}`}
        existingTopics={existingTopics}
        defaultTopic={
          selectedTopicFilter !== 'all' && selectedTopicFilter !== '__uncategorized__'
            ? selectedTopicFilter
            : ''
        }
        activeTeamName={getActiveTeamLabel()}
        onClose={() => setShowNewSessionDialog(false)}
        onCreate={handleCreateSession}
      />

      {/* Video Note Modal */}
      {showVideoModal && (
        <VideoNoteModal
          initialMode={videoModalPreset?.mode}
          initialUrl={videoModalPreset?.url}
          initialCaption={videoModalPreset?.caption}
          initialFile={videoModalPreset?.file}
          sourceBanner={videoModalPreset?.sourceBanner}
          sessions={videoModalPreset ? sessions : undefined}
          selectedSessionId={activeSession?.session_id}
          onClose={closeVideoModal}
          onSave={handleSaveVideoNote}
        />
      )}

      {/* Floating 1-Tap Clipboard Video Link Suggestion Banner */}
      {clipboardVideoSuggestion && activeSession && !showVideoModal && (
        <div className="fixed bottom-24 left-3 right-3 z-40 mx-auto max-w-md rounded-2xl border border-blue-200 bg-white p-2.5 text-slate-900 shadow-xl">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <Video className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-bold text-slate-900">
                Phát hiện link {clipboardVideoSuggestion.label} vừa copy
              </div>
              <div className="truncate text-[10px] text-slate-500">
                {clipboardVideoSuggestion.url}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                dismissedClipboardUrlRef.current = clipboardVideoSuggestion.url;
                setClipboardVideoSuggestion(null);
              }}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="Đóng"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                const url = clipboardVideoSuggestion.url;
                dismissedClipboardUrlRef.current = url;
                setClipboardVideoSuggestion(null);
                setVideoModalPreset({
                  mode: 'link',
                  url,
                  sourceBanner: `Đã nhận link ${clipboardVideoSuggestion.label} từ Clipboard`,
                });
                setShowVideoModal(true);
              }}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700"
            >
              Thêm ghi chú...
            </button>
            <button
              type="button"
              onClick={async () => {
                const url = clipboardVideoSuggestion.url;
                const label = clipboardVideoSuggestion.label;
                dismissedClipboardUrlRef.current = url;
                setClipboardVideoSuggestion(null);
                await handleSaveVideoNote({ videoUrl: url, caption: '' });
                showToast(`Đã chèn link ${label} vào ghi chú!`);
              }}
              className="rounded-xl bg-amber-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 shadow-2xs active:scale-[0.98]"
            >
              Chèn ngay
            </button>
          </div>
        </div>
      )}

      {/* Replace Image Modal */}
      {replacingEntry && activeSession && (
        <ReplaceImageModal
          currentImageSrc={replacingEntry.imageUrl}
          initialCaption={replacingEntry.caption}
          onCancel={() => setReplacingEntry(null)}
          onConfirm={async (blob, caption) => {
            await replaceEntryWithBlob(replacingEntry.id, blob, caption);
            setReplacingEntry(null);
          }}
        />
      )}

      {/* Settings Modal */}
      {showSettings && (
        <SettingsModal
          darkMode={darkMode}
          isSignedIn={isSignedIn}
          needsReauth={needsReauth}
          accountEmail={accountEmail}
          connectivityState={connectivityState}
          pendingCount={globalPending.pendingSessions}
          onSyncNow={() => void handleSyncNow()}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          onAuthChanged={(signedIn) => {
            setIsSignedIn(signedIn);
            if (signedIn) {
              localStorage.removeItem(LOCAL_MODE_KEY);
              setLocalMode(false);
              setNeedsReauth(false);
              setAccountEmail(getStoredGoogleEmail());
              setSyncError(null);
              void loadSessions(true).then(() =>
                triggerAutoSync(undefined, { forceFullSync: true })
              );
            } else {
              setNeedsReauth(false);
              setAccountEmail('');
              localStorage.removeItem(LOCAL_MODE_KEY);
              setLocalMode(false);
              setSessions([]);
              setActiveSessionId('');
              localStorage.removeItem(ACTIVE_SESSION_KEY);
              void db.sessions.clear();
              void db.images.clear();
            }
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {/* OTA Update Banner */}
      {otaUpdateManifest && (
        <div className="fixed bottom-20 left-3 right-3 z-50 mx-auto max-w-md rounded-2xl border border-blue-200 bg-white p-3 text-xs text-slate-900 shadow-xl">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                <Download className="h-4 w-4" />
              </div>
              <div>
                <div className="font-bold text-slate-900">
                  Có bản cập nhật OTA ({otaUpdateManifest.buildNumber || otaUpdateManifest.version})
                </div>
                <div className="text-[11px] text-slate-500">
                  Tải về tự động &amp; dùng offline ngay
                </div>
              </div>
            </div>
            {!otaApplying && (
              <button
                type="button"
                onClick={() => setOtaUpdateManifest(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {otaApplying && (
            <div className="mt-2 space-y-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full bg-blue-600 transition-all"
                  style={{ width: `${Math.max(10, otaPercent)}%` }}
                />
              </div>
              <div className="text-[10px] font-semibold text-blue-700">
                Đang tải &amp; cài đặt OTA ({otaPercent}%)...
              </div>
            </div>
          )}
          {otaBannerError && (
            <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
              {otaBannerError}
            </div>
          )}
          <div className="mt-2.5 flex justify-end gap-2">
            {!otaApplying && (
              <button
                type="button"
                onClick={() => setOtaUpdateManifest(null)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600"
              >
                Để sau
              </button>
            )}
            <button
              type="button"
              disabled={otaApplying}
              onClick={async () => {
                setOtaApplying(true);
                setOtaBannerError(null);
                setOtaPercent(0);
                try {
                  await downloadAndApplyMobileOta(otaUpdateManifest, (p) => setOtaPercent(p));
                } catch (err) {
                  setOtaBannerError(
                    err instanceof Error ? err.message : 'Cập nhật OTA thất bại.'
                  );
                  setOtaApplying(false);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {otaApplying ? 'Đang cập nhật...' : 'Cập nhật OTA'}
            </button>
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => {
            setLightboxUrl(null);
            setLightboxEntryId(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
        >
          <div className="absolute right-4 top-4 flex items-center gap-2">
            {lightboxEntryId && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const targetId = lightboxEntryId;
                  setLightboxUrl(null);
                  setLightboxEntryId(null);
                  void handleOpenImageEditor(targetId, true);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-lg hover:bg-amber-400"
                title="Cắt / Chỉnh sửa ảnh này"
              >
                <Crop className="h-4 w-4" />
                Cắt / Sửa ảnh
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setLightboxUrl(null);
                setLightboxEntryId(null);
              }}
              className="rounded-full bg-white/95 p-2 text-slate-800 shadow-lg hover:bg-white"
              title="Close preview"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <img
            src={lightboxUrl}
            alt="Annotated preview"
            className="max-h-full max-w-full rounded-xl bg-white object-contain p-1 shadow-2xl"
          />
        </div>
      )}
      {pointerDragEntry?.active && (
        <div
          style={{ left: pointerDragEntry.clientX + 12, top: pointerDragEntry.clientY + 12 }}
          className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-amber-800 shadow-lg"
        >
          <GripVertical className="h-3.5 w-3.5 text-amber-600" />
          Di chuyển sự kiện #{pointerDragEntry.entryIndex + 1}
        </div>
      )}
      </div>
    </div>
  );
}

export default App;
