import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  ExternalLink,
  Folder,
  FolderPlus,
  GripVertical,
  ImagePlus,
  MessageSquarePlus,
  Mic,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Share2,
  Table2,
  Tag,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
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
import type { GlobalSyncState, LocalSession, SessionEntry } from './types';
import { AnnotatorModal } from './components/AnnotatorModal';
import { NewSessionDialog } from './components/NewSessionDialog';
import { SettingsModal } from './components/SettingsModal';
import { SharedNoteViewer } from './components/SharedNoteViewer';
import { ShareNoteModal } from './components/ShareNoteModal';
import { TableNoteModal } from './components/TableNoteModal';
import { VideoNoteModal } from './components/VideoNoteModal';
import { VoiceInputButton } from './components/VoiceInputButton';
import { AutoGrowCell } from './components/AutoGrowCell';
import { dictateSpeech, getSavedVoiceLang } from './services/voiceInput';
import {
  hasStoredGoogleAuth,
  hasValidAccessToken,
  OfflineError,
  requestGoogleAccessToken,
  SyncCancelledError,
  syncSessionToDrive,
} from './services/driveSync';

const ACTIVE_SESSION_KEY = 'linelog_active_session_id';
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];

export function App() {
  const [sessions, setSessions] = useState<LocalSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});

  // Online & Sync states
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSignedIn, setIsSignedIn] = useState<boolean>(hasValidAccessToken());
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Note management & editing states
  const [pendingPhotos, setPendingPhotos] = useState<File[]>([]);
  const [pendingPhotoIndex, setPendingPhotoIndex] = useState(0);
  const [showTextComposer, setShowTextComposer] = useState(false);
  const [showTableModal, setShowTableModal] = useState(false);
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
  const [showShareModal, setShowShareModal] = useState(false);
  const [showNewSessionDialog, setShowNewSessionDialog] = useState(false);
  const [showVideoModal, setShowVideoModal] = useState(false);
  const [replacingEntryId, setReplacingEntryId] = useState<string | null>(null);
  const [draggedEntryId, setDraggedEntryId] = useState<string | null>(null);
  const [dragOverEntryId, setDragOverEntryId] = useState<string | null>(null);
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
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('linelog_theme');
    return saved ? saved === 'dark' : false;
  });

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const replaceImageInputRef = useRef<HTMLInputElement | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef<number>(0);
  const isSyncingRef = useRef<boolean>(false);
  const pendingAutoSyncRef = useRef<boolean>(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('linelog_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const runSyncRef = useRef<(session: LocalSession, interactiveAuth: boolean) => Promise<void>>(
    async () => {}
  );

  const scheduleRetry = useCallback(() => {
    if (!hasStoredGoogleAuth()) return;
    clearRetryTimer();
    const delay =
      RETRY_DELAYS_MS[Math.min(retryAttemptRef.current, RETRY_DELAYS_MS.length - 1)];
    retryAttemptRef.current += 1;
    retryTimerRef.current = window.setTimeout(async () => {
      retryTimerRef.current = null;
      const all = await db.sessions.toArray();
      const pendingSession = all.find(
        (s) => !s.drive_json_file_id || s.entries.some((e) => e.sync_status !== 'synced')
      );
      if (pendingSession) {
        void runSyncRef.current(pendingSession, false);
      }
    }, delay);
  }, [clearRetryTimer]);

  const triggerAutoSync = useCallback(async (preferredSessionId?: string) => {
    if (!navigator.onLine || !hasStoredGoogleAuth()) return;
    if (isSyncingRef.current) {
      pendingAutoSyncRef.current = true;
      return;
    }
    const all = await db.sessions.toArray();
    if (all.length === 0) return;
    const target =
      (preferredSessionId && all.find((s) => s.session_id === preferredSessionId)) ||
      all.find((s) => !s.drive_json_file_id || s.entries.some((e) => e.sync_status !== 'synced')) ||
      all[0];
    if (target) {
      void runSyncRef.current(target, false);
    }
  }, []);

  useEffect(() => {
    const onOnline = async () => {
      setIsOnline(true);
      setSyncError(null);
      retryAttemptRef.current = 0;
      clearRetryTimer();
      void triggerAutoSync();
    };
    const onOffline = () => setIsOnline(false);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void triggerAutoSync();
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      clearRetryTimer();
    };
  }, [clearRetryTimer, triggerAutoSync]);

  const loadSessions = useCallback(async () => {
    if (!hasStoredGoogleAuth() && !isSignedIn) {
      return;
    }
    const [all, tags] = await Promise.all([
      db.sessions.orderBy('updated_at').reverse().toArray(),
      getAllTags(),
    ]);
    setGlobalTags(tags);
    if (all.length === 0) {
      const initial = await createNewSession('Quick Note 1', ['Work']);
      setSessions([initial]);
      setActiveSessionId(initial.session_id);
      setTitleDraft(initial.title);
      localStorage.setItem(ACTIVE_SESSION_KEY, initial.session_id);
      return;
    }

    // Sort pinned notes first, then by updated_at desc
    const sorted = [...all].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return b.updated_at.localeCompare(a.updated_at);
    });

    setSessions(sorted);
    const savedId = localStorage.getItem(ACTIVE_SESSION_KEY);
    const chosen =
      sorted.find((s) => s.session_id === (activeSessionId || savedId)) || sorted[0];
    setActiveSessionId(chosen.session_id);
    setTitleDraft(chosen.title);
    localStorage.setItem(ACTIVE_SESSION_KEY, chosen.session_id);
  }, [activeSessionId, isSignedIn]);

  // Clear local cached notes whenever user is not authenticated
  useEffect(() => {
    if (isSignedIn || hasStoredGoogleAuth()) return;
    setSessions([]);
    setActiveSessionId('');
    setTitleDraft('');
    localStorage.removeItem(ACTIVE_SESSION_KEY);
    void db.sessions.clear();
    void db.images.clear();
  }, [isSignedIn]);

  useEffect(() => {
    void loadSessions().then(() => {
      void triggerAutoSync();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.session_id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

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
      .map(([topic, items]) => ({ key: topic, label: topic, items }));

    if (uncategorized.length > 0) {
      result.push({
        key: '__uncategorized__',
        label: 'Uncategorized',
        items: uncategorized,
      });
    }
    return result;
  }, [filteredSessions]);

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

  const pendingCount = useMemo(() => {
    if (!activeSession) return 0;
    return activeSession.entries.filter((e) => e.sync_status !== 'synced').length;
  }, [activeSession]);

  const syncState: GlobalSyncState = useMemo(() => {
    if (!isOnline) return 'offline';
    if (isSyncing) return 'syncing';
    if (syncError) return 'error';
    if (pendingCount > 0) return 'pending';
    return 'synced';
  }, [isOnline, isSyncing, syncError, pendingCount]);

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

  const resizeImageFileToPngBlob = async (file: File, maxWidth: number): Promise<Blob> => {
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
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to export PNG blob'))),
          'image/png'
        );
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handlePhotoSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) {
      setPendingPhotos(files);
      setPendingPhotoIndex(0);
    }
    e.target.value = '';
  };

  const handleSaveAnnotation = async (blob: Blob, caption: string) => {
    if (!activeSession) return;
    await addImageNote(activeSession.session_id, blob, caption);
    if (pendingPhotoIndex + 1 < pendingPhotos.length) {
      setPendingPhotoIndex((i) => i + 1);
    } else {
      setPendingPhotos([]);
      setPendingPhotoIndex(0);
    }
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleSaveAllAnnotations = async (
    firstBlob: Blob,
    firstCaption: string,
    maxWidth: number
  ) => {
    if (!activeSession) return;
    await addImageNote(activeSession.session_id, firstBlob, firstCaption);
    for (const file of pendingPhotos.slice(pendingPhotoIndex + 1)) {
      const blob = await resizeImageFileToPngBlob(file, maxWidth);
      await addImageNote(activeSession.session_id, blob, '');
    }
    setPendingPhotos([]);
    setPendingPhotoIndex(0);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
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

  const handleDeleteEntry = async (entryId: string) => {
    if (!activeSession) return;
    await deleteSessionEntry(activeSession.session_id, entryId);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleGoogleSignIn = async () => {
    setSyncError(null);
    try {
      await requestGoogleAccessToken(true);
      setIsSignedIn(true);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Google Sign-In failed');
    }
  };

  const runSync = useCallback(
    async (targetSession: LocalSession, interactiveAuth: boolean) => {
      if (isSyncingRef.current || isSyncing) return;
      isSyncingRef.current = true;
      clearRetryTimer();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      setSyncError(null);
      setIsSyncing(true);
      try {
        await syncSessionToDrive(
          targetSession,
          (msg) => setSyncMessage(msg),
          controller.signal,
          { interactiveAuth }
        );
        retryAttemptRef.current = 0;
        setIsOnline(true);
        setIsSignedIn(true);
        setSyncMessage(null);
        await loadSessions();
      } catch (err) {
        setSyncMessage(null);
        if (err instanceof SyncCancelledError) {
          setSyncError(null);
        } else if (err instanceof OfflineError) {
          if (!navigator.onLine) {
            setIsOnline(false);
          }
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
          pendingAutoSyncRef.current = false;
          window.setTimeout(() => {
            void triggerAutoSync();
          }, 150);
        }
      }
    },
    [clearRetryTimer, isSyncing, loadSessions, scheduleRetry, triggerAutoSync]
  );

  useEffect(() => {
    runSyncRef.current = runSync;
  }, [runSync]);

  const handleSyncNow = async () => {
    if (!activeSession || isSyncing) return;
    await runSync(activeSession, true);
  };

  const handleCancelSync = () => {
    syncAbortRef.current?.abort();
  };

  const handleReplaceImageFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeSession || !replacingEntryId) {
      setReplacingEntryId(null);
      return;
    }
    const targetId = replacingEntryId;
    setReplacingEntryId(null);
    try {
      const savedMax = Number(localStorage.getItem('linelog_annotator_max_width') || '1600');
      const maxWidth = Number.isFinite(savedMax) && savedMax >= 0 ? savedMax : 1600;
      const resizedBlob = await new Promise<Blob>((resolve) => {
        if (maxWidth === 0) {
          resolve(file);
          return;
        }
        const img = new Image();
        const url = URL.createObjectURL(file);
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
            resolve(file);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob((b) => resolve(b || file), 'image/png');
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          resolve(file);
        };
        img.src = url;
      });
      await replaceImageNote(activeSession.session_id, targetId, resizedBlob);
      await loadSessions();
      void triggerAutoSync(activeSession.session_id);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Failed to replace image');
    }
  };

  const handleMoveEntry = async (entryId: string, delta: -1 | 1) => {
    if (!activeSession) return;
    const ids = activeSession.entries.map((e) => e.id);
    const idx = ids.indexOf(entryId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(idx, 1);
    next.splice(nextIdx, 0, moved);
    await reorderSessionEntries(activeSession.session_id, next);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleDropEntry = async (targetEntryId: string) => {
    if (!activeSession || !draggedEntryId || draggedEntryId === targetEntryId) {
      setDraggedEntryId(null);
      setDragOverEntryId(null);
      return;
    }
    const ids = activeSession.entries.map((e) => e.id);
    const fromIdx = ids.indexOf(draggedEntryId);
    const toIdx = ids.indexOf(targetEntryId);
    setDraggedEntryId(null);
    setDragOverEntryId(null);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...ids];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    await reorderSessionEntries(activeSession.session_id, next);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const handleSaveVideoNote = async (opts: {
    blob?: Blob;
    fileExt?: string;
    mimeType?: string;
    videoUrl?: string;
    caption: string;
  }) => {
    if (!activeSession) return;
    await addVideoNote(activeSession.session_id, opts);
    await loadSessions();
    void triggerAutoSync(activeSession.session_id);
  };

  const renderNotesSidebarBody = (showCloseButton: boolean) => (
    <>
      <div className="mb-2 flex shrink-0 items-center justify-between">
        <h2 className="text-sm font-bold sm:text-base">All Notes ({sessions.length})</h2>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowNewSessionDialog(true)}
            className="flex items-center gap-1 rounded-xl bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New
          </button>
          {showCloseButton && (
            <button
              type="button"
              onClick={() => setShowSessionList(false)}
              className="rounded-xl bg-slate-100 p-1.5 dark:bg-slate-800"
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
                    {group.items.map((s) => {
                      const pending = s.entries.filter((e) => e.sync_status !== 'synced').length;
                      const isActive = s.session_id === activeSession?.session_id;
                      return (
                        <div
                          key={s.session_id}
                          onClick={() => handleSelectSession(s)}
                          className={`cursor-pointer rounded-2xl border p-2.5 transition ${
                            isActive
                              ? 'border-amber-500 bg-amber-500/10'
                              : 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex min-w-0 items-center gap-1">
                              {s.pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                              <span className="truncate text-xs font-bold">{s.title}</span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="text-[11px] text-slate-500">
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

  if (!isSignedIn && !hasStoredGoogleAuth()) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <div className="w-full max-w-sm rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400">
            <BookOpen className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold">NoteSync</h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Sign in with your Google Account to access and sync your notes across devices.
          </p>

          {syncError && (
            <div className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
              {syncError}
            </div>
          )}

          <button
            type="button"
            onClick={async () => {
              setSyncError(null);
              try {
                await requestGoogleAccessToken(true);
                setIsSignedIn(true);
                await loadSessions();
                void triggerAutoSync();
              } catch (err) {
                setSyncError(err instanceof Error ? err.message : 'Google Sign-In failed');
              }
            }}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-sm transition hover:bg-amber-400 active:scale-95"
          >
            <Cloud className="h-4 w-4" />
            Sign In with Google
          </button>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
          >
            <Settings className="h-3.5 w-3.5" />
            OAuth &amp; App Settings
          </button>
        </div>

        {showSettings && (
          <SettingsModal
            darkMode={darkMode}
            isSignedIn={isSignedIn}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onAuthChanged={(signedIn) => {
              setIsSignedIn(signedIn);
              if (signedIn) {
                setSyncError(null);
                void loadSessions().then(() => triggerAutoSync());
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
          {/* Row 1: Notes Drawer (portrait only < 640px), Title input, Pin, Tags, Settings */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowSessionList(true)}
              className="flex shrink-0 items-center gap-1.5 rounded-xl bg-slate-200 px-2.5 py-2 text-xs font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200 sm:hidden"
              title="All Notes"
            >
              <BookOpen className="h-4 w-4 text-amber-500" />
              <span>Notes ({sessions.length})</span>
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
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-bold text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-50"
            />

            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="shrink-0 rounded-xl bg-slate-200 p-2 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
              title="Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>

          {/* Topic + Quick Actions + Tag Pills Row */}
          {activeSession && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleTogglePin}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                  activeSession?.pinned
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}
                title={activeSession?.pinned ? 'Unpin note' : 'Pin note'}
              >
                <Pin className="h-3 w-3" />
                {activeSession?.pinned ? 'Pinned' : 'Pin'}
              </button>

              <button
                type="button"
                onClick={() => setShowTagPicker((v) => !v)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                  showTagPicker
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}
                title="Manage Tags"
              >
                <Tag className="h-3 w-3" />
                Tags
              </button>

              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-bold text-white shadow-xs hover:bg-blue-700 active:scale-95"
                title="Share Read-Only Link"
              >
                <Share2 className="h-3 w-3" />
                Share
              </button>

              {/* Topic selector pill */}
              <div className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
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

              {activeSession.shared_team ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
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
                        void triggerAutoSync(updated.session_id);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/10 dark:text-sky-300"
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
                  className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-600 dark:text-amber-400"
                  title="Tap to remove tag"
                >
                  #{tag}
                  <X className="h-3 w-3" />
                </button>
              ))}

              {showTagPicker && (
                <>
                  {sortedAvailableTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-300 pl-2 pr-1 py-0.5 text-[11px] font-medium text-slate-600 hover:border-amber-500 dark:border-slate-700 dark:text-slate-400"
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
                      className="w-24 rounded-full border border-slate-300 bg-transparent px-2.5 py-0.5 text-[11px] focus:border-amber-500 focus:outline-none dark:border-slate-700"
                    />
                    <button
                      type="submit"
                      className="rounded-full bg-slate-200 p-1 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </form>
                </>
              )}
            </div>
          )}

          {/* Row 2: Sync Status Badge + Google Sign-In + Sync Now */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {syncState === 'offline' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  <CloudOff className="h-3.5 w-3.5" />
                  Offline
                </span>
              )}
              {syncState === 'pending' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-2.5 py-1 text-xs font-bold text-amber-600 dark:text-amber-400">
                  <Cloud className="h-3.5 w-3.5" />
                  Pending ({pendingCount})
                </span>
              )}
              {syncState === 'syncing' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/20 px-2.5 py-1 text-xs font-bold text-sky-600 dark:text-sky-400">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  {syncMessage || 'Syncing...'}
                </span>
              )}
              {syncState === 'synced' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-1 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Synced
                </span>
              )}
              {syncState === 'error' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/20 px-2.5 py-1 text-xs font-bold text-rose-500">
                  Sync Error
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {!isSignedIn && (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  Google Sign-In
                </button>
              )}
              {isSyncing ? (
                <button
                  type="button"
                  onClick={handleCancelSync}
                  className="flex items-center gap-1.5 rounded-xl bg-rose-500 px-3 py-1.5 text-xs font-bold text-white shadow-sm active:scale-95"
                >
                  <X className="h-3.5 w-3.5" />
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSyncNow}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 shadow-sm active:scale-95"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync Now
                </button>
              )}
            </div>
          </div>

          {syncError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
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
                  onClick={() => void handleSyncNow()}
                  className="rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-rose-700"
                >
                  Retry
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
      <main className="mx-auto min-h-0 w-full max-w-2xl flex-1 overflow-y-auto px-3 py-4">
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
              return (
                <article
                  key={entry.id}
                  draggable
                  onDragStart={() => setDraggedEntryId(entry.id)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverEntryId(entry.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverEntryId === entry.id) setDragOverEntryId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleDropEntry(entry.id);
                  }}
                  onDragEnd={() => {
                    setDraggedEntryId(null);
                    setDragOverEntryId(null);
                  }}
                  className={`overflow-hidden rounded-2xl border bg-white shadow-sm transition dark:bg-slate-900 ${
                    dragOverEntryId === entry.id
                      ? 'border-amber-500 ring-2 ring-amber-400/40'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 dark:border-slate-800/80">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-slate-300 dark:text-slate-600" />
                      <span className="font-mono text-xs font-bold text-amber-600 dark:text-amber-400">
                        {entry.timestamp}
                      </span>
                      <span className="truncate rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                        {entry.id}
                      </span>
                      {entry.author && (
                        <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                          {entry.author}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <span
                        className={`mr-1 text-[11px] font-semibold ${
                          entry.sync_status === 'synced'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {entry.sync_status === 'synced' ? 'Synced' : 'Pending'}
                      </span>
                      {activeSession.entries.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={entryIdx === 0}
                            onClick={() => void handleMoveEntry(entry.id, -1)}
                            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-25 dark:hover:bg-slate-800"
                            title="Move up"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={entryIdx === activeSession.entries.length - 1}
                            onClick={() => void handleMoveEntry(entry.id, 1)}
                            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-25 dark:hover:bg-slate-800"
                            title="Move down"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {entry.type === 'image_note' && (
                        <button
                          type="button"
                          onClick={() => {
                            setReplacingEntryId(entry.id);
                            replaceImageInputRef.current?.click();
                          }}
                          className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800"
                          title="Replace image (keep position)"
                        >
                          <ImagePlus className="h-3.5 w-3.5" />
                        </button>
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
                        /\.(mp4|mov|webm|m4v)(\?|$)/i.test(entry.video_url) ? (
                          <video
                            src={entry.video_url}
                            controls
                            playsInline
                            preload="metadata"
                            className="max-h-80 w-full bg-slate-100 object-contain dark:bg-slate-950"
                          />
                        ) : (
                          <div className="flex items-center justify-between gap-2 bg-purple-50/70 px-3.5 py-3 dark:bg-purple-500/10">
                            <div className="flex min-w-0 items-center gap-2">
                              <Video className="h-4 w-4 shrink-0 text-purple-600 dark:text-purple-400" />
                              <span className="truncate text-xs font-medium text-purple-900 dark:text-purple-200">
                                {entry.video_url}
                              </span>
                            </div>
                            <a
                              href={entry.video_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-purple-600 px-2.5 py-1.5 text-[11px] font-bold text-white"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open
                            </a>
                          </div>
                        )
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
                    <div>
                      {imageUrls[entry.image_file] ? (
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(imageUrls[entry.image_file])}
                          className="block w-full bg-slate-100 dark:bg-slate-950"
                        >
                          <img
                            src={imageUrls[entry.image_file]}
                            alt={entry.caption || entry.image_file}
                            className="max-h-72 w-full object-contain"
                          />
                        </button>
                      ) : (
                        <div className="flex h-36 items-center justify-center bg-slate-100 text-xs text-slate-500 dark:bg-slate-950">
                          Loading {entry.image_file}...
                        </div>
                      )}
                      {entry.caption && (
                        <p className="px-3.5 py-2.5 text-sm font-medium leading-relaxed">
                          {entry.caption}
                        </p>
                      )}
                    </div>
                  ) : entry.type === 'table_note' ? (
                    <div className="p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold">{entry.title}</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={async () => {
                              const cols = entry.rows[0]?.length || 2;
                              await updateTableNoteEntry(
                                activeSession.session_id,
                                entry.id,
                                entry.title,
                                [...entry.rows, Array(cols).fill('')]
                              );
                              await loadSessions();
                            }}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            +Row
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await updateTableNoteEntry(
                                activeSession.session_id,
                                entry.id,
                                entry.title,
                                entry.rows.map((r, i) => [
                                  ...r,
                                  i === 0 ? `Col ${r.length + 1}` : '',
                                ])
                              );
                              await loadSessions();
                            }}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            +Col
                          </button>
                        </div>
                      </div>
                      <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                        <table className="w-full border-collapse text-xs">
                          <tbody>
                            {entry.rows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className={
                                  rIdx === 0 ? 'bg-amber-50 font-bold dark:bg-amber-500/15' : ''
                                }
                              >
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="min-w-[110px] max-w-[260px] border border-slate-200 p-0 align-top dark:border-slate-700"
                                  >
                                    <AutoGrowCell
                                      value={cell}
                                      onBlurCommit={async (nextVal) => {
                                        const nextRows = entry.rows.map((r, ri) =>
                                          ri === rIdx
                                            ? r.map((c, ci) => (ci === cIdx ? nextVal : c))
                                            : r
                                        );
                                        await updateTableNoteEntry(
                                          activeSession.session_id,
                                          entry.id,
                                          entry.title,
                                          nextRows
                                        );
                                        await loadSessions();
                                      }}
                                    />
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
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
            <input
              ref={replaceImageInputRef}
              type="file"
              accept="image/*"
              onChange={handleReplaceImageFileSelected}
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
              onClick={() => setShowVideoModal(true)}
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
          onSave={async (title, rows) => {
            await addTableNote(activeSession.session_id, title, rows);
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
          onClose={() => setShowVideoModal(false)}
          onSave={handleSaveVideoNote}
        />
      )}

      {/* Settings Modal */}
      {showSettings && (
        <SettingsModal
          darkMode={darkMode}
          isSignedIn={isSignedIn}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          onAuthChanged={(signedIn) => {
            setIsSignedIn(signedIn);
            if (signedIn) {
              setSyncError(null);
              void loadSessions().then(() => triggerAutoSync());
            } else {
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

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute right-4 top-4 rounded-full bg-white/95 p-2 text-slate-800 shadow-lg hover:bg-white"
            title="Close preview"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="Annotated preview"
            className="max-h-full max-w-full rounded-xl bg-white object-contain p-1 shadow-2xl"
          />
        </div>
      )}
      </div>
    </div>
  );
}

export default App;
