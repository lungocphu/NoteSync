import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  PanelLeftClose,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  checkDesktopUpdate,
  DESKTOP_FALLBACK_VERSION,
  getDesktopAppVersion,
  installDesktopUpdate,
  type DesktopUpdateInfo,
} from '../services/otaUpdaterDesktop';
import { useAppStore } from '../store/useAppStore';
import { SyncStatusPill } from './SyncStatusPill';
import {
  createDesktopTeamFolder,
  type DriveTeamMember,
  getDesktopAuthorName,
  getDesktopOAuthConfig,
  getDesktopTeamDisplayName,
  getDesktopTeamFolderSetting,
  hasStoredDesktopRefreshToken,
  inviteDesktopTeamMember,
  listDesktopSharedTeamFolders,
  listDesktopTeamMembers,
  removeDesktopTeamMember,
  setDesktopAuthorName,
  setDesktopOAuthConfig,
  setDesktopTeamFolderSetting,
  type SharedTeamFolder,
} from '../services/driveSyncDesktop';

interface SessionsSidebarProps {
  width: number;
  onHide?: () => void;
}

type NoteSortMode = 'date_desc' | 'date_asc' | 'updated_desc' | 'custom';

const NOTE_SORT_MODE_KEY = 'notesync_note_sort_mode';
const NOTE_CUSTOM_ORDER_KEY = 'notesync_custom_note_order';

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

export const SessionsSidebar: React.FC<SessionsSidebarProps> = ({ width, onHide }) => {
  const {
    watchFolder,
    sessions,
    categories,
    searchQuery,
    filterMode,
    selectedTag,
    selectedSessionPath,
    lastUpdatedAt,
    isDriveSyncing,
    dirtySessionIds,
    autoSyncEnabled,
    connectivityState,
    syncPhase,
    syncProgress,
    syncError,
    lastSyncedAt,
    desktopAccountEmail,
    isGoogleLinked,
    setAutoSyncEnabled,
    triggerDesktopSync,
    cancelDesktopSync,
    disconnectDesktopGoogle,
    clearSyncError,
    addCategory,
    removeCategory,
    setSearchQuery,
    setFilterMode,
    setSelectedTag,
    pickWatchFolder,
    refreshSessions,
    selectSession,
    createNoteSession,
    updateNoteMeta,
    deleteNoteSession,
  } = useAppStore();

  const [showTeamConfig, setShowTeamConfig] = useState(false);
  const [showDesktopOAuthConfig, setShowDesktopOAuthConfig] = useState(false);
  const [oauthClientIdInput, setOauthClientIdInput] = useState(
    () => getDesktopOAuthConfig().clientId
  );
  const [oauthClientSecretInput, setOauthClientSecretInput] = useState(
    () => getDesktopOAuthConfig().clientSecret
  );
  const [showOAuthSecret, setShowOAuthSecret] = useState(false);
  const [oauthConfigSavedMsg, setOauthConfigSavedMsg] = useState<string | null>(null);
  const [authorInput, setAuthorInput] = useState(() => getDesktopAuthorName());
  const [teamFolderInput, setTeamFolderInput] = useState(() => getDesktopTeamFolderSetting());
  const [newTeamName, setNewTeamName] = useState('');
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamShareUrl, setTeamShareUrl] = useState<string | null>(null);
  const [teamCopied, setTeamCopied] = useState(false);
  const [teamMembers, setTeamMembers] = useState<DriveTeamMember[]>([]);
  const [sharedTeams, setSharedTeams] = useState<SharedTeamFolder[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'writer' | 'reader'>('writer');
  const [teamMsg, setTeamMsg] = useState<string | null>(null);
  const [showNewNoteModal, setShowNewNoteModal] = useState(false);
  const [desktopVersion, setDesktopVersion] = useState(DESKTOP_FALLBACK_VERSION);
  const [otaChecking, setOtaChecking] = useState(false);
  const [otaInstalling, setOtaInstalling] = useState(false);
  const [otaPercent, setOtaPercent] = useState<number | undefined>(undefined);
  const [otaStatusText, setOtaStatusText] = useState<string | null>(null);
  const [otaAvailable, setOtaAvailable] = useState<DesktopUpdateInfo | null>(null);

  useEffect(() => {
    void getDesktopAppVersion().then(setDesktopVersion);
  }, []);

  useEffect(() => {
    if (!showTeamConfig) return;
    const cfg = getDesktopOAuthConfig();
    setOauthClientIdInput(cfg.clientId);
    setOauthClientSecretInput(cfg.clientSecret);
    setOauthConfigSavedMsg(null);
  }, [showTeamConfig]);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteTopic, setNewNoteTopic] = useState('');
  const [newNoteShareToTeam, setNewNoteShareToTeam] = useState(true);
  const [selectedTopic, setSelectedTopic] = useState<string>('all');
  const [collapsedTopics, setCollapsedTopics] = useState<Record<string, boolean>>({});
  const [showFilters, setShowFilters] = useState(true);
  const [showNewTopicInput, setShowNewTopicInput] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState('');
  const [draggedNotePath, setDraggedNotePath] = useState<string | null>(null);
  const [dragOverCat, setDragOverCat] = useState<string | null>(null);
  const [dragOverNoteId, setDragOverNoteId] = useState<string | null>(null);
  const [dragOverNotePos, setDragOverNotePos] = useState<'before' | 'after'>('before');
  const [sortMode, setSortMode] = useState<NoteSortMode>(() => {
    const saved = localStorage.getItem(NOTE_SORT_MODE_KEY);
    return saved === 'date_asc' || saved === 'updated_desc' || saved === 'custom'
      ? saved
      : 'date_desc';
  });
  const [customNoteOrder, setCustomNoteOrder] = useState<string[]>(() => loadCustomNoteOrder());

  const updateSortMode = (mode: NoteSortMode) => {
    setSortMode(mode);
    localStorage.setItem(NOTE_SORT_MODE_KEY, mode);
  };

  const saveCustomNoteOrder = (order: string[]) => {
    setCustomNoteOrder(order);
    localStorage.setItem(NOTE_CUSTOM_ORDER_KEY, JSON.stringify(order));
  };

  const handleDriveSync = () => {
    if (!watchFolder || isDriveSyncing) return;
    void triggerDesktopSync({ interactive: true, skipPull: false });
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      for (const t of s.tags || []) set.add(t);
    }
    return Array.from(set).sort();
  }, [sessions]);

  const allTopics = useMemo(() => {
    const set = new Set<string>(categories);
    for (const s of sessions) {
      const t = s.topic?.trim();
      if (t) set.add(t);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [categories, sessions]);

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCategoryInput.trim()) return;
    addCategory(newCategoryInput);
    setNewCategoryInput('');
    setShowNewTopicInput(false);
  };

  const handleDropOnCategory = async (e: React.DragEvent, targetCat: string | null) => {
    e.preventDefault();
    const path = e.dataTransfer.getData('text/plain') || draggedNotePath;
    setDraggedNotePath(null);
    setDragOverCat(null);
    setDragOverNoteId(null);
    if (!path) return;
    const target = sessions.find((s) => s.session_path === path);
    if (!target) return;
    await updateNoteMeta(target.session_path, target.title, target.tags, target.pinned, targetCat);
  };

  const handleDropOnNote = async (
    e: React.DragEvent,
    targetSession: (typeof sessions)[number],
    pos: 'before' | 'after'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const path = e.dataTransfer.getData('text/plain') || draggedNotePath;
    setDraggedNotePath(null);
    setDragOverCat(null);
    setDragOverNoteId(null);
    if (!path) return;
    const dragged = sessions.find((s) => s.session_path === path);
    if (!dragged || dragged.session_id === targetSession.session_id) return;

    const targetTopic = targetSession.topic?.trim() || null;
    const draggedTopic = dragged.topic?.trim() || null;
    if (draggedTopic !== targetTopic) {
      await updateNoteMeta(
        dragged.session_path,
        dragged.title,
        dragged.tags,
        dragged.pinned,
        targetTopic
      );
    }

    const currentVisibleIds = grouped.flatMap((g) => g.items.map((x) => x.session_id));
    const seed = Array.from(new Set([...customNoteOrder, ...currentVisibleIds, ...sessions.map((s) => s.session_id)]));
    const filteredSeed = seed.filter((id) => id !== dragged.session_id);
    const targetIdx = filteredSeed.indexOf(targetSession.session_id);
    if (targetIdx >= 0) {
      const insertIdx = pos === 'after' ? targetIdx + 1 : targetIdx;
      filteredSeed.splice(insertIdx, 0, dragged.session_id);
    } else {
      filteredSeed.unshift(dragged.session_id);
    }
    saveCustomNoteOrder(filteredSeed);
    updateSortMode('custom');
  };

  const handleNudgeCustomNote = (
    groupItems: (typeof sessions)[number][],
    sessionId: string,
    delta: -1 | 1
  ) => {
    const idx = groupItems.findIndex((x) => x.session_id === sessionId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= groupItems.length) return;
    const targetId = groupItems[nextIdx].session_id;
    const currentVisibleIds = grouped.flatMap((g) => g.items.map((x) => x.session_id));
    const seed = Array.from(new Set([...customNoteOrder, ...currentVisibleIds, ...sessions.map((s) => s.session_id)]));
    const nextOrder = seed.filter((id) => id !== sessionId);
    const tIdx = nextOrder.indexOf(targetId);
    if (tIdx >= 0) {
      nextOrder.splice(delta > 0 ? tIdx + 1 : tIdx, 0, sessionId);
      saveCustomNoteOrder(nextOrder);
      updateSortMode('custom');
    }
  };

  const filtered = sessions.filter((s) => {
    if (filterMode === 'pinned' && !s.pinned) return false;
    if (selectedTag && !(s.tags || []).includes(selectedTag)) return false;
    const topicVal = s.topic?.trim() || '';
    if (selectedTopic === '__uncategorized__' && topicVal !== '') return false;
    if (
      selectedTopic !== 'all' &&
      selectedTopic !== '__uncategorized__' &&
      topicVal !== selectedTopic
    ) {
      return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      topicVal.toLowerCase().includes(q) ||
      s.folder_name.toLowerCase().includes(q) ||
      (s.tags || []).some((t) => t.toLowerCase().includes(q)) ||
      s.created_at.toLowerCase().includes(q)
    );
  });

  const hasActiveFilter =
    Boolean(searchQuery.trim()) ||
    filterMode === 'pinned' ||
    selectedTopic !== 'all' ||
    Boolean(selectedTag);

  const grouped = useMemo(() => {
    const orderIndex = new Map<string, number>();
    customNoteOrder.forEach((id, idx) => orderIndex.set(id, idx));

    const sortList = (items: typeof filtered) =>
      [...items].sort((a, b) => {
        if (sortMode === 'custom') {
          const ia = orderIndex.get(a.session_id);
          const ib = orderIndex.get(b.session_id);
          if (ia !== undefined && ib !== undefined) return ia - ib;
          if (ia !== undefined) return 1;
          if (ib !== undefined) return -1;
          return b.created_at.localeCompare(a.created_at);
        }
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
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

    const map = new Map<string, typeof filtered>();
    const uncategorized: typeof filtered = [];
    for (const s of filtered) {
      const t = s.topic?.trim();
      if (!t) {
        uncategorized.push(s);
      } else {
        const list = map.get(t) || [];
        list.push(s);
        map.set(t, list);
      }
    }
    const result = Array.from(map.entries())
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
  }, [filtered, sortMode, customNoteOrder]);

  const handleNewNote = () => {
    const num = sessions.length + 1;
    const targetTopic =
      selectedTopic !== 'all' && selectedTopic !== '__uncategorized__' ? selectedTopic : null;
    const activeTeam = getDesktopTeamDisplayName();
    if (activeTeam) {
      setNewNoteTitle(`Note ${num}`);
      setNewNoteTopic(targetTopic || '');
      setNewNoteShareToTeam(true);
      setShowNewNoteModal(true);
      return;
    }
    void createNoteSession(`Note ${num}`, selectedTag ? [selectedTag] : [], targetTopic, false);
  };

  const handleConfirmNewNote = (e: React.FormEvent) => {
    e.preventDefault();
    const num = sessions.length + 1;
    const finalTitle = newNoteTitle.trim() || `Note ${num}`;
    const finalTopic = newNoteTopic.trim() || null;
    setShowNewNoteModal(false);
    void createNoteSession(
      finalTitle,
      selectedTag ? [selectedTag] : [],
      finalTopic,
      newNoteShareToTeam
    );
  };

  return (
    <aside
      style={{ width }}
      className="flex shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-slate-50 text-slate-800"
    >
      {/* Watch Folder & New Note Header */}
      <div className="min-w-0 border-b border-slate-200 bg-white p-3">
        <div className="mb-2.5 flex min-w-0 items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-600">
              <BookOpen className="h-3.5 w-3.5" />
            </span>
            <span className="truncate text-xs font-extrabold tracking-tight text-slate-900">
              NoteSync
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleNewNote}
              disabled={!watchFolder}
              className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 shadow-2xs transition hover:bg-amber-400 active:scale-95 disabled:opacity-40"
              title="Create new note"
            >
              <Plus className="h-3 w-3" />
              New
            </button>
            <button
              type="button"
              onClick={() => refreshSessions()}
              disabled={!watchFolder}
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
              title="Refresh notes"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            {onHide && (
              <button
                type="button"
                onClick={onHide}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                title="Hide Notebooks sidebar"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => pickWatchFolder()}
          className="flex w-full min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 transition hover:border-amber-500 hover:bg-white"
        >
          <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
          <span className="min-w-0 flex-1 truncate">
            {watchFolder ? watchFolder.split('/').slice(-2).join('/') : 'Select Notes Folder'}
          </span>
        </button>

        {/* Unified Sync Control Card */}
        <div className="mt-2 min-w-0 space-y-1.5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/80 p-2">
          <div className="flex min-w-0 items-center justify-between gap-1.5">
            <div className="min-w-0 flex-1 overflow-hidden">
              <SyncStatusPill
                connectivityState={connectivityState}
                syncPhase={syncPhase}
                isGoogleLinked={isGoogleLinked}
                pendingCount={
                  sessions.length > 0
                    ? dirtySessionIds.filter((id) => sessions.some((s) => s.session_id === id)).length
                    : dirtySessionIds.length
                }
                syncProgress={syncProgress}
                lastSyncedAt={lastSyncedAt}
                onSyncNow={handleDriveSync}
                onCancelSync={cancelDesktopSync}
                onReconnect={handleDriveSync}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {isDriveSyncing ? (
                <button
                  type="button"
                  onClick={cancelDesktopSync}
                  className="rounded-lg bg-rose-500 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-600"
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDriveSync}
                  disabled={!watchFolder}
                  className="rounded-lg bg-blue-600 px-2 py-1 text-[10px] font-bold text-white shadow-2xs transition hover:bg-blue-700 disabled:opacity-40"
                  title="Sync 2-way with Google Drive"
                >
                  Sync
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTeamConfig(true)}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                title="Google Account, Author & Team Settings"
              >
                <Users className="h-3 w-3 text-amber-500" />
                Team
              </button>
            </div>
          </div>

          <div className="flex min-w-0 items-center justify-between gap-1 text-[10px] text-slate-500">
            <span className="min-w-0 flex-1 truncate">
              {desktopAccountEmail
                ? desktopAccountEmail
                : watchFolder
                  ? `Local${lastUpdatedAt ? ` · ${lastUpdatedAt}` : ''}`
                  : 'No folder selected'}
            </span>
            {teamFolderInput ? (
              <span className="max-w-[55%] shrink-0 truncate rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-700">
                Team: {getDesktopTeamDisplayName() || 'Shared'}
              </span>
            ) : (
              <span className="shrink-0 text-[9px] font-medium text-slate-400">
                {autoSyncEnabled ? 'Auto-sync ON' : 'Manual'}
              </span>
            )}
          </div>

          {syncError && (
            <div className="flex items-center justify-between gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-700">
              <span className="min-w-0 flex-1 truncate" title={syncError}>
                {syncError}
              </span>
              <button
                type="button"
                onClick={clearSyncError}
                className="shrink-0 text-rose-400 hover:text-rose-600"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Unified Collapsible Filters & Topics */}
      <div className="border-b border-slate-200 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setShowFilters((v) => !v)}
          className="flex w-full items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500 hover:text-slate-800"
        >
          <span className="flex items-center gap-1">
            {showFilters ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
            Filters &amp; Topics
          </span>
          {hasActiveFilter ? (
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold normal-case tracking-normal text-amber-800">
              {filtered.length}/{sessions.length}
            </span>
          ) : (
            <span className="text-[9px] font-medium normal-case tracking-normal text-slate-400">
              {categories.length} topics
            </span>
          )}
        </button>

        {showFilters && (
          <div className="mt-1.5 space-y-1.5">
            {/* Row 1: Search + Pinned toggle */}
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search notes or tags..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-1 pl-7 pr-6 text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-1.5 top-1.5 text-slate-400 hover:text-slate-600"
                    title="Clear search"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setFilterMode(filterMode === 'pinned' ? 'all' : 'pinned')}
                className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                  filterMode === 'pinned'
                    ? 'border-amber-500 bg-amber-500 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-amber-400 hover:text-slate-800'
                }`}
              >
                <Pin className="h-3 w-3" />
                Pinned
              </button>
            </div>

            {/* Row 2: Compact Sort selector */}
            <div className="flex items-center justify-between gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1">
              <span className="flex shrink-0 items-center gap-1 text-[10px] font-semibold text-slate-500">
                <ArrowUpDown className="h-3 w-3 text-amber-500" />
                Sắp xếp:
              </span>
              <select
                value={sortMode}
                onChange={(e) => updateSortMode(e.target.value as NoteSortMode)}
                aria-label="Sắp xếp note"
                className="min-w-0 flex-1 bg-transparent text-right text-[11px] font-semibold text-slate-700 focus:outline-none"
              >
                <option value="date_desc">Ngày: Mới → Cũ</option>
                <option value="date_asc">Ngày: Cũ → Mới</option>
                <option value="updated_desc">Vừa chỉnh sửa</option>
                <option value="custom">Tùy chỉnh (kéo thả)</option>
              </select>
            </div>

            {/* Row 3: Topic pills + inline + Topic toggle */}
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setSelectedTopic('all')}
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                  selectedTopic === 'all'
                    ? 'bg-amber-500 font-bold text-white'
                    : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                }`}
              >
                All ({sessions.length})
              </button>
              {allTopics.map((cat) => {
                const isSelected = selectedTopic === cat;
                const isSaved = categories.includes(cat);
                const isDropTarget = dragOverCat === cat;
                return (
                  <span
                    key={cat}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverCat(cat);
                    }}
                    onDragLeave={() => {
                      if (dragOverCat === cat) setDragOverCat(null);
                    }}
                    onDrop={(e) => void handleDropOnCategory(e, cat)}
                    className={`inline-flex items-center gap-1 rounded-full border py-0.5 pl-2 text-[10px] font-semibold transition ${
                      isSaved ? 'pr-1' : 'pr-2'
                    } ${
                      isDropTarget
                        ? 'scale-105 border-amber-500 bg-amber-100 text-amber-900 ring-2 ring-amber-400'
                        : isSelected
                          ? 'border-amber-500 bg-amber-500 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-amber-400'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedTopic(isSelected ? 'all' : cat)}
                      className="inline-flex items-center gap-1"
                      title={`Filter by "${cat}"`}
                    >
                      <Folder className={`h-2.5 w-2.5 ${isSelected ? 'text-white' : 'text-amber-500'}`} />
                      {cat}
                    </button>
                    {isSaved && (
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedTopic === cat) setSelectedTopic('all');
                          removeCategory(cat);
                        }}
                        className={`rounded-full p-0.5 ${
                          isSelected
                            ? 'text-white/80 hover:bg-amber-600 hover:text-white'
                            : 'text-slate-400 hover:bg-rose-50 hover:text-rose-600'
                        }`}
                        title={`Remove category "${cat}"`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </span>
                );
              })}
              {sessions.some((s) => !s.topic?.trim()) && (
                <button
                  type="button"
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverCat('__uncategorized__');
                  }}
                  onDragLeave={() => {
                    if (dragOverCat === '__uncategorized__') setDragOverCat(null);
                  }}
                  onDrop={(e) => void handleDropOnCategory(e, null)}
                  onClick={() =>
                    setSelectedTopic(
                      selectedTopic === '__uncategorized__' ? 'all' : '__uncategorized__'
                    )
                  }
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                    dragOverCat === '__uncategorized__'
                      ? 'border border-amber-500 bg-amber-100 text-amber-900 ring-2 ring-amber-400'
                      : selectedTopic === '__uncategorized__'
                        ? 'bg-amber-500 font-bold text-white'
                        : 'border border-slate-200 bg-white text-slate-500 hover:border-slate-400'
                  }`}
                >
                  Uncategorized
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowNewTopicInput((v) => !v)}
                className={`inline-flex items-center gap-0.5 rounded-full border border-dashed px-2 py-0.5 text-[10px] font-semibold transition ${
                  showNewTopicInput
                    ? 'border-amber-500 bg-amber-50 text-amber-700'
                    : 'border-slate-300 bg-white text-slate-500 hover:border-amber-400 hover:text-amber-700'
                }`}
                title="Add new topic"
              >
                <Plus className="h-2.5 w-2.5" />
                Topic
              </button>
            </div>

            {showNewTopicInput && (
              <form onSubmit={handleAddCategory} className="flex items-center gap-1">
                <input
                  type="text"
                  autoFocus
                  value={newCategoryInput}
                  onChange={(e) => setNewCategoryInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setShowNewTopicInput(false);
                      setNewCategoryInput('');
                    }
                  }}
                  placeholder="New topic..."
                  className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!newCategoryInput.trim()}
                  className="rounded-md bg-amber-500 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-600 disabled:opacity-40"
                  title="Add Topic"
                >
                  <Plus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowNewTopicInput(false);
                    setNewCategoryInput('');
                  }}
                  className="rounded-md border border-slate-200 bg-white p-1 text-slate-400 hover:text-slate-600"
                  title="Cancel"
                >
                  <X className="h-3 w-3" />
                </button>
              </form>
            )}

            {allTags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                      selectedTag === tag
                        ? 'bg-amber-500 text-white'
                        : 'border border-slate-200 bg-white text-slate-600 hover:border-amber-400'
                    }`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Notes List Grouped by Category / Folder */}
      <div className="flex-1 space-y-2 overflow-y-auto p-2">
        {!watchFolder ? (
          <p className="p-3 text-center text-xs text-slate-500">
            Select your <code className="text-slate-700">~/NoteSync</code> folder to manage notes.
          </p>
        ) : grouped.length === 0 ? (
          <p className="p-3 text-center text-xs text-slate-500">No notes found.</p>
        ) : (
          grouped.map((group) => {
            const isCollapsed = Boolean(collapsedTopics[group.key]);
            const isGroupDrop = dragOverCat === `group::${group.key}`;
            const targetCat = group.key === '__uncategorized__' ? null : group.key;
            return (
              <div
                key={group.key}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCat(`group::${group.key}`);
                }}
                onDragLeave={() => {
                  if (dragOverCat === `group::${group.key}`) setDragOverCat(null);
                }}
                onDrop={(e) => void handleDropOnCategory(e, targetCat)}
                className={`space-y-1 rounded-lg transition ${
                  isGroupDrop ? 'bg-amber-50/80 ring-2 ring-amber-400' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedTopics((prev) => ({
                      ...prev,
                      [group.key]: !prev[group.key],
                    }))
                  }
                  className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500 hover:bg-slate-200/70"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {isCollapsed ? (
                      <ChevronRight className="h-3 w-3 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0" />
                    )}
                    <Folder className="h-3 w-3 shrink-0 text-amber-500" />
                    <span className="truncate">{group.label}</span>
                  </span>
                  <span className="ml-1 shrink-0 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[9px] text-slate-600">
                    {group.items.length}
                  </span>
                </button>

                {!isCollapsed &&
                  group.items.map((s, sIdx) => {
                    const active = s.session_path === selectedSessionPath;
                    const dateSource =
                      sortMode === 'updated_desc' ? s.updated_at : s.created_at;
                    const dateLabel = dateSource.slice(0, 16).replace('T', ' ');
                    const isNoteDropTarget =
                      dragOverNoteId === s.session_id && draggedNotePath !== s.session_path;
                    return (
                      <div
                        key={s.session_path}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('application/x-notesync-note', s.session_path);
                          e.dataTransfer.setData('text/plain', s.session_path);
                          e.dataTransfer.effectAllowed = 'move';
                          setDraggedNotePath(s.session_path);
                        }}
                        onDragOver={(e) => {
                          if (!draggedNotePath) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                          setDragOverCat(null);
                          setDragOverNoteId(s.session_id);
                          setDragOverNotePos(pos);
                        }}
                        onDragLeave={() => {
                          if (dragOverNoteId === s.session_id) setDragOverNoteId(null);
                        }}
                        onDrop={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                          void handleDropOnNote(e, s, pos);
                        }}
                        onDragEnd={() => {
                          setDraggedNotePath(null);
                          setDragOverCat(null);
                          setDragOverNoteId(null);
                        }}
                        onClick={() => selectSession(s.session_path)}
                        className={`group cursor-grab rounded-xl px-2.5 py-2 text-left transition active:cursor-grabbing ${
                          active
                            ? 'bg-amber-50 text-amber-950 ring-1 ring-amber-400'
                            : 'text-slate-700 hover:bg-white'
                        } ${draggedNotePath === s.session_path ? 'opacity-50' : ''} ${
                          isNoteDropTarget && dragOverNotePos === 'before'
                            ? 'border-t-2 border-t-amber-500'
                            : isNoteDropTarget && dragOverNotePos === 'after'
                            ? 'border-b-2 border-b-amber-500'
                            : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {isGoogleLinked && (
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  dirtySessionIds.includes(s.session_id)
                                    ? 'bg-amber-500'
                                    : 'bg-emerald-500'
                                }`}
                                title={
                                  dirtySessionIds.includes(s.session_id)
                                    ? 'Pending sync to Drive'
                                    : 'Synced'
                                }
                              />
                            )}
                            {s.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-500" />}
                            <span className="truncate text-xs font-bold">{s.title}</span>
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            {sortMode === 'custom' && group.items.length > 1 && (
                              <>
                                <button
                                  type="button"
                                  disabled={sIdx === 0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleNudgeCustomNote(group.items, s.session_id, -1);
                                  }}
                                  className="hidden rounded p-0.5 text-slate-400 hover:text-amber-600 disabled:opacity-25 group-hover:block"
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
                                  className="hidden rounded p-0.5 text-slate-400 hover:text-amber-600 disabled:opacity-25 group-hover:block"
                                  title="Đưa xuống"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void deleteNoteSession(s.session_path);
                              }}
                              className="hidden rounded p-0.5 text-slate-400 hover:text-rose-500 group-hover:block"
                              title="Delete note"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {s.tags && s.tags.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {s.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-amber-100/80 px-1.5 py-0.5 text-[9px] font-semibold text-amber-800"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                          <div className="flex items-center gap-1.5 truncate">
                            <span>{dateLabel}</span>
                            {s.shared_team && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-sky-100 px-1 py-0.5 text-[9px] font-bold text-sky-700">
                                <Users className="h-2.5 w-2.5" />
                                Team
                              </span>
                            )}
                          </div>
                          <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-slate-700">
                            {s.entry_count}
                          </span>
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>

      {showTeamConfig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs">
          <div className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-amber-500" />
                <h3 className="text-sm font-bold">Author &amp; Team Sync</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowTeamConfig(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              {/* Google Drive Account & Auto-Sync Card */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                        isGoogleLinked && syncPhase !== 'reauth'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {isGoogleLinked && syncPhase !== 'reauth' ? (
                        <CheckCircle2 className="h-4 w-4" />
                      ) : (
                        <Cloud className="h-4 w-4" />
                      )}
                    </span>
                    <div>
                      <div className="font-bold text-slate-800">Google Drive Account</div>
                      <div className="text-[11px] text-slate-500">
                        {syncPhase === 'reauth'
                          ? `Session expired${desktopAccountEmail ? ` (${desktopAccountEmail})` : ''}`
                          : isGoogleLinked
                            ? desktopAccountEmail || 'Connected'
                            : 'Not connected yet'}
                      </div>
                      <div className="mt-0.5 text-[10px] font-medium">
                        {hasStoredDesktopRefreshToken() ? (
                          <span className="text-emerald-700">Persistent auto-refresh active</span>
                        ) : (
                          <span className="text-amber-700">
                            1h browser session — add Desktop OAuth below to stay signed in
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isGoogleLinked && (
                      <button
                        type="button"
                        onClick={disconnectDesktopGoogle}
                        className="rounded-lg border border-rose-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50"
                        title="Disconnect Google account"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void triggerDesktopSync({ interactive: true, skipPull: false })}
                      className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
                    >
                      {isGoogleLinked ? 'Reconnect' : 'Sign In'}
                    </button>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between border-t border-slate-200 pt-2">
                  <span className="font-semibold text-slate-700">
                    Auto-sync on startup, edits &amp; reconnect
                  </span>
                  <input
                    type="checkbox"
                    checked={autoSyncEnabled}
                    onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                </label>

                <div className="border-t border-slate-200 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowDesktopOAuthConfig((v) => !v)}
                    className="flex w-full items-center justify-between text-[11px] font-semibold text-slate-700 hover:text-slate-900"
                  >
                    <span className="flex items-center gap-1.5">
                      <KeyRound className="h-3.5 w-3.5 text-amber-500" />
                      Persistent Login (Desktop OAuth)
                    </span>
                    {showDesktopOAuthConfig ? (
                      <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    )}
                  </button>
                  {showDesktopOAuthConfig && (
                    <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white p-2.5">
                      <p className="text-[10px] leading-relaxed text-slate-500">
                        Paste a Google Cloud OAuth &ldquo;Desktop app&rdquo; Client ID &amp; Secret
                        to save a refresh token and stay signed in across app restarts.
                      </p>
                      <label className="block">
                        <span className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                          Desktop Client ID
                        </span>
                        <input
                          type="text"
                          value={oauthClientIdInput}
                          onChange={(e) => {
                            setOauthClientIdInput(e.target.value);
                            setOauthConfigSavedMsg(null);
                          }}
                          placeholder="xxxx.apps.googleusercontent.com"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 focus:border-amber-500 focus:outline-none"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block text-[10px] font-semibold text-slate-600">
                          Desktop Client Secret
                        </span>
                        <div className="relative flex items-center">
                          <input
                            type={showOAuthSecret ? 'text' : 'password'}
                            value={oauthClientSecretInput}
                            onChange={(e) => {
                              setOauthClientSecretInput(e.target.value);
                              setOauthConfigSavedMsg(null);
                            }}
                            placeholder="GOCSPX-..."
                            className="w-full rounded-lg border border-slate-300 bg-white py-1 pl-2 pr-8 text-[11px] text-slate-900 focus:border-amber-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowOAuthSecret((v) => !v)}
                            className="absolute right-2 text-slate-400 hover:text-slate-700"
                            title={showOAuthSecret ? 'Hide secret' : 'Show secret'}
                          >
                            {showOAuthSecret ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </label>
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[10px] font-medium text-emerald-700">
                          {oauthConfigSavedMsg || ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setDesktopOAuthConfig(oauthClientIdInput, oauthClientSecretInput);
                            setOauthConfigSavedMsg('Saved — click Reconnect once to activate');
                          }}
                          className="rounded-lg bg-slate-800 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-slate-700"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <label className="block">
                  <span className="mb-1 block font-semibold text-slate-700">
                    Author / Lab Member Name
                  </span>
                  <input
                    type="text"
                    value={authorInput}
                    onChange={(e) => {
                      setAuthorInput(e.target.value);
                      setDesktopAuthorName(e.target.value);
                    }}
                    placeholder="e.g. Phu, Lan, Minh..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block font-semibold text-slate-700">
                    Team / Sync Folder (Name, ID, or Drive URL)
                  </span>
                  <input
                    type="text"
                    value={teamFolderInput}
                    onChange={(e) => {
                      setTeamFolderInput(e.target.value);
                      setDesktopTeamFolderSetting(e.target.value);
                    }}
                    placeholder="NoteSync (default) or paste shared Drive folder URL"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                  <span className="mt-1 block text-[11px] text-slate-500">
                    All NoteSync sessions &amp; reports are grouped inside a single &quot;NoteSync&quot; subfolder.
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={newTeamName}
                    onChange={(e) => setNewTeamName(e.target.value)}
                    placeholder="New team folder name (e.g. Lab-R&D)"
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={teamBusy}
                    onClick={async () => {
                      setTeamMsg(null);
                      setTeamBusy(true);
                      try {
                        const res = await createDesktopTeamFolder(newTeamName || 'NoteSync-Team');
                        setTeamFolderInput(res.shareUrl);
                        setTeamShareUrl(res.shareUrl);
                        setNewTeamName('');
                        const loaded = await listDesktopTeamMembers(res.shareUrl);
                        setTeamMembers(loaded.members);
                        setTeamMsg(`Created "${res.name}"`);
                      } catch (err) {
                        setTeamMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setTeamBusy(false);
                      }
                    }}
                    className="flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    Create Team
                  </button>
                  {(teamShareUrl || teamFolderInput.includes('drive.google.com')) && (
                    <button
                      type="button"
                      onClick={async () => {
                        const link = teamShareUrl || teamFolderInput;
                        await navigator.clipboard.writeText(link).catch(() => {});
                        setTeamCopied(true);
                        setTimeout(() => setTeamCopied(false), 2000);
                      }}
                      className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      <Copy className="h-3.5 w-3.5 text-sky-600" />
                      {teamCopied ? 'Copied!' : 'Copy Link'}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
                  <button
                    type="button"
                    disabled={teamBusy}
                    onClick={async () => {
                      setTeamMsg(null);
                      setTeamBusy(true);
                      try {
                        const list = await listDesktopSharedTeamFolders();
                        setSharedTeams(list);
                        if (list.length === 0) {
                          setTeamMsg('No shared folders found in "Shared with me"');
                        }
                      } catch (err) {
                        setTeamMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setTeamBusy(false);
                      }
                    }}
                    className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Users className="h-3.5 w-3.5 text-sky-600" />
                    Find Shared Teams
                  </button>
                  {teamFolderInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setTeamFolderInput('');
                        setDesktopTeamFolderSetting('');
                        setTeamShareUrl(null);
                        setTeamMembers([]);
                        setTeamMsg('Switched back to Personal (/NoteSync)');
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                    >
                      Back to Personal
                    </button>
                  )}
                </div>

                {sharedTeams.length > 0 && (
                  <div className="space-y-1 rounded-lg border border-sky-200 bg-sky-50/70 p-2">
                    <div className="text-[11px] font-bold text-sky-800">
                      Shared with me (click to join):
                    </div>
                    {sharedTeams.map((sf) => (
                      <div
                        key={sf.id}
                        className="flex items-center justify-between gap-2 rounded border border-sky-200 bg-white px-2 py-1 text-[11px]"
                      >
                        <div className="min-w-0 flex-1 truncate">
                          <span className="font-semibold text-slate-800">{sf.name}</span>
                          {sf.ownerName && (
                            <span className="ml-1 text-slate-400">by {sf.ownerName}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setTeamFolderInput(sf.shareUrl);
                            setDesktopTeamFolderSetting(sf.shareUrl, sf.name);
                            setTeamShareUrl(sf.shareUrl);
                            setTeamMsg(`Switched to Team "${sf.name}" — click Sync Google Drive`);
                          }}
                          className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-sky-500"
                        >
                          Use Team
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Members */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Team Members (Google Drive)</span>
                  <button
                    type="button"
                    disabled={teamBusy}
                    onClick={async () => {
                      setTeamMsg(null);
                      setTeamBusy(true);
                      try {
                        const res = await listDesktopTeamMembers(teamFolderInput);
                        setTeamMembers(res.members);
                        setTeamShareUrl(res.shareUrl);
                      } catch (err) {
                        setTeamMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setTeamBusy(false);
                      }
                    }}
                    className="flex items-center gap-1 font-semibold text-sky-600 hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${teamBusy ? 'animate-spin' : ''}`} />
                    {teamMembers.length > 0 ? 'Refresh' : 'Load Members'}
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="teammate@gmail.com"
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as 'writer' | 'reader')}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    <option value="writer">Editor</option>
                    <option value="reader">Viewer</option>
                  </select>
                  <button
                    type="button"
                    disabled={teamBusy || !inviteEmail.trim()}
                    onClick={async () => {
                      setTeamMsg(null);
                      setTeamBusy(true);
                      try {
                        await inviteDesktopTeamMember(inviteEmail, inviteRole, teamFolderInput);
                        setInviteEmail('');
                        const res = await listDesktopTeamMembers(teamFolderInput);
                        setTeamMembers(res.members);
                        setTeamShareUrl(res.shareUrl);
                        setTeamMsg('Member added & notified via email');
                      } catch (err) {
                        setTeamMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setTeamBusy(false);
                      }
                    }}
                    className="flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>

                {teamMsg && (
                  <div className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-700">
                    {teamMsg}
                  </div>
                )}

                {teamMembers.length > 0 && (
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {teamMembers.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px]"
                      >
                        <div className="min-w-0 flex-1 truncate">
                          <span className="font-semibold text-slate-800">
                            {m.displayName || m.emailAddress}
                          </span>
                          {m.displayName && m.emailAddress && (
                            <span className="ml-1 text-slate-400">({m.emailAddress})</span>
                          )}
                        </div>
                        <div className="ml-2 flex items-center gap-2">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold capitalize text-slate-600">
                            {m.role === 'writer' ? 'Editor' : m.role === 'reader' ? 'Viewer' : m.role}
                          </span>
                          {m.role !== 'owner' && (
                            <button
                              type="button"
                              disabled={teamBusy}
                              onClick={async () => {
                                setTeamBusy(true);
                                try {
                                  await removeDesktopTeamMember(m.id, teamFolderInput);
                                  setTeamMembers((prev) => prev.filter((x) => x.id !== m.id));
                                } catch (err) {
                                  setTeamMsg(err instanceof Error ? err.message : String(err));
                                } finally {
                                  setTeamBusy(false);
                                }
                              }}
                              className="text-rose-500 hover:text-rose-700 disabled:opacity-40"
                              title="Remove member"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* OTA App Update */}
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-800">Cập nhật ứng dụng (OTA)</div>
                    <div className="text-[11px] text-slate-500">
                      Phiên bản hiện tại: <strong>v{desktopVersion}</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={otaChecking || otaInstalling}
                    onClick={async () => {
                      setOtaChecking(true);
                      setOtaStatusText(null);
                      const res = await checkDesktopUpdate({ silent: false });
                      setDesktopVersion(res.currentVersion);
                      if (res.status === 'available' && res.update) {
                        setOtaAvailable(res.update);
                        setOtaStatusText(`Có bản mới v${res.update.version}`);
                      } else {
                        setOtaAvailable(null);
                        setOtaStatusText(res.message || `Đang dùng bản mới nhất (v${res.currentVersion}).`);
                      }
                      setOtaChecking(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${otaChecking ? 'animate-spin' : ''}`} />
                    {otaChecking ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}
                  </button>
                </div>
                {otaStatusText && (
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-700">
                    {otaStatusText}
                  </div>
                )}
                {otaAvailable && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-2">
                    <span className="text-[11px] font-semibold text-blue-800">
                      {otaInstalling
                        ? `Đang tải v${otaAvailable.version}${otaPercent !== undefined ? ` (${otaPercent}%)` : '...'}`
                        : `Sẵn sàng nâng cấp lên v${otaAvailable.version}`}
                    </span>
                    <button
                      type="button"
                      disabled={otaInstalling}
                      onClick={async () => {
                        setOtaInstalling(true);
                        setOtaPercent(0);
                        try {
                          await installDesktopUpdate(otaAvailable, (p) => setOtaPercent(p.percent));
                        } catch (err) {
                          setOtaStatusText(
                            err instanceof Error ? err.message : 'Cập nhật thất bại.'
                          );
                          setOtaInstalling(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {otaInstalling ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      {otaInstalling ? 'Đang cài...' : 'Cập nhật ngay'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showNewNoteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderPlus className="h-4 w-4 text-amber-500" />
                <h3 className="text-sm font-bold">New Note</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowNewNoteModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmNewNote} className="space-y-3 text-xs">
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-700">Note Title</span>
                <input
                  type="text"
                  value={newNoteTitle}
                  onChange={(e) => setNewNoteTitle(e.target.value)}
                  autoFocus
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="mb-1 block font-semibold text-slate-700">Topic</span>
                <select
                  value={newNoteTopic}
                  onChange={(e) => setNewNoteTopic(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                >
                  <option value="">Uncategorized</option>
                  {allTopics.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <div>
                <span className="mb-1 block font-semibold text-slate-700">Sharing</span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewNoteShareToTeam(false)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                      !newNoteShareToTeam
                        ? 'border-amber-500 bg-amber-50 text-amber-800'
                        : 'border-slate-200 bg-slate-50 text-slate-600'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Personal
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewNoteShareToTeam(true)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                      newNoteShareToTeam
                        ? 'border-sky-500 bg-sky-50 text-sky-800'
                        : 'border-slate-200 bg-slate-50 text-slate-600'
                    }`}
                  >
                    <Users className="h-3.5 w-3.5" />
                    <span className="truncate">
                      Team: {getDesktopTeamDisplayName() || 'Shared'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowNewNoteModal(false)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-amber-400"
                >
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </aside>
  );
};
