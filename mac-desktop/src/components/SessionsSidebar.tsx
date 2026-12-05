import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  Lock,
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
import { useAppStore } from '../store/useAppStore';
import {
  createDesktopTeamFolder,
  type DriveTeamMember,
  getDesktopAuthorName,
  getDesktopTeamDisplayName,
  getDesktopTeamFolderSetting,
  inviteDesktopTeamMember,
  listDesktopSharedTeamFolders,
  listDesktopTeamMembers,
  removeDesktopTeamMember,
  setDesktopAuthorName,
  setDesktopTeamFolderSetting,
  type SharedTeamFolder,
  syncDesktopWithGoogleDrive,
} from '../services/driveSyncDesktop';

interface SessionsSidebarProps {
  width: number;
  onHide?: () => void;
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

  const [driveSyncing, setDriveSyncing] = useState(false);
  const [driveStatus, setDriveStatus] = useState<string | null>(null);
  const [showTeamConfig, setShowTeamConfig] = useState(false);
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
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteTopic, setNewNoteTopic] = useState('');
  const [newNoteShareToTeam, setNewNoteShareToTeam] = useState(true);
  const [selectedTopic, setSelectedTopic] = useState<string>('all');
  const [collapsedTopics, setCollapsedTopics] = useState<Record<string, boolean>>({});
  const [showFilters, setShowFilters] = useState(true);
  const [showCategoryManager, setShowCategoryManager] = useState(true);
  const [newCategoryInput, setNewCategoryInput] = useState('');
  const [draggedNotePath, setDraggedNotePath] = useState<string | null>(null);
  const [dragOverCat, setDragOverCat] = useState<string | null>(null);

  const handleDriveSync = async () => {
    if (!watchFolder || driveSyncing) return;
    setDriveSyncing(true);
    setDriveStatus('Syncing...');
    try {
      const res = await syncDesktopWithGoogleDrive(watchFolder, sessions, (msg) =>
        setDriveStatus(msg)
      );
      await refreshSessions();
      setDriveStatus(`Synced (${res.pulled}↓ / ${res.pushed}↑)`);
      setTimeout(() => setDriveStatus(null), 4000);
    } catch (err) {
      setDriveStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setDriveSyncing(false);
    }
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
  };

  const handleDropOnCategory = async (e: React.DragEvent, targetCat: string | null) => {
    e.preventDefault();
    const path = e.dataTransfer.getData('text/plain') || draggedNotePath;
    setDraggedNotePath(null);
    setDragOverCat(null);
    if (!path) return;
    const target = sessions.find((s) => s.session_path === path);
    if (!target) return;
    await updateNoteMeta(target.session_path, target.title, target.tags, target.pinned, targetCat);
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

  const grouped = useMemo(() => {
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
      .map(([topic, items]) => ({ key: topic, label: topic, items }));
    if (uncategorized.length > 0) {
      result.push({
        key: '__uncategorized__',
        label: 'Uncategorized',
        items: uncategorized,
      });
    }
    return result;
  }, [filtered]);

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
      className="flex shrink-0 flex-col border-r border-slate-200 bg-slate-50 text-slate-800"
    >
      {/* Watch Folder & New Note Header */}
      <div className="border-b border-slate-200 bg-white p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Notebooks
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleNewNote}
              disabled={!watchFolder}
              className="flex items-center gap-1 rounded-md bg-amber-500 px-2 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-amber-600 disabled:opacity-40"
              title="Create new note"
            >
              <Plus className="h-3 w-3" />
              New
            </button>
            <button
              type="button"
              onClick={() => refreshSessions()}
              disabled={!watchFolder}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
              title="Refresh notes"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            {onHide && (
              <button
                type="button"
                onClick={onHide}
                className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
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
          className="flex w-full items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:border-amber-500 hover:bg-white"
        >
          <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
          <span className="truncate">
            {watchFolder ? watchFolder.split('/').slice(-2).join('/') : 'Select Notes Folder'}
          </span>
        </button>

        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleDriveSync}
            disabled={!watchFolder || driveSyncing}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-bold text-sky-700 hover:bg-sky-100 disabled:opacity-40"
            title="Sync 2-way with Google Drive"
          >
            <Cloud className={`h-3.5 w-3.5 ${driveSyncing ? 'animate-pulse' : ''}`} />
            {driveSyncing ? 'Syncing...' : 'Sync Google Drive'}
          </button>
          <button
            type="button"
            onClick={() => setShowTeamConfig(true)}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
            title="Author & Team Folder Settings"
          >
            <Users className="h-3.5 w-3.5 text-amber-500" />
            Team
          </button>
        </div>

        {driveStatus ? (
          <div className="mt-1.5 truncate text-[10px] font-medium text-sky-600" title={driveStatus}>
            {driveStatus}
          </div>
        ) : (
          watchFolder && (
            <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px] text-emerald-600">
              <div className="flex items-center gap-1.5 truncate">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span>Local{lastUpdatedAt ? ` · ${lastUpdatedAt}` : ''}</span>
              </div>
              {teamFolderInput ? (
                <span className="truncate rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-700">
                  Team: {getDesktopTeamDisplayName() || 'Shared'}
                </span>
              ) : (
                <span className="text-[9px] text-slate-400">Personal</span>
              )}
            </div>
          )
        )}
      </div>

      {/* Collapsible Search & Filter */}
      <div className="border-b border-slate-200 px-2.5 py-2">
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
            Search & Filters
          </span>
        </button>

        {showFilters && (
          <div className="mt-2 space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes or tags..."
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`flex-1 rounded-md py-1 text-[11px] font-semibold ${
                  filterMode === 'all'
                    ? 'bg-white text-amber-700 shadow-2xs ring-1 ring-slate-200'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                All ({sessions.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('pinned')}
                className={`flex flex-1 items-center justify-center gap-1 rounded-md py-1 text-[11px] font-semibold ${
                  filterMode === 'pinned'
                    ? 'bg-white text-amber-700 shadow-2xs ring-1 ring-slate-200'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Pin className="h-3 w-3" />
                Pinned
              </button>
            </div>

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

      {/* Unified Collapsible Category Filter & Manager */}
      <div className="border-b border-slate-200 px-2.5 py-2">
        <button
          type="button"
          onClick={() => setShowCategoryManager((v) => !v)}
          className="flex w-full items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500 hover:text-slate-800"
        >
          <span className="flex items-center gap-1">
            {showCategoryManager ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
            Categories ({categories.length})
          </span>
        </button>

        {showCategoryManager && (
          <div className="mt-2 space-y-1.5">
            <form onSubmit={handleAddCategory} className="flex items-center gap-1">
              <input
                type="text"
                value={newCategoryInput}
                onChange={(e) => setNewCategoryInput(e.target.value)}
                placeholder="New category..."
                className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!newCategoryInput.trim()}
                className="rounded-md bg-amber-500 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-600 disabled:opacity-40"
                title="Add Category"
              >
                <Plus className="h-3 w-3" />
              </button>
            </form>

            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setSelectedTopic('all')}
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                  selectedTopic === 'all'
                    ? 'bg-slate-800 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                }`}
              >
                All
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
                        ? 'bg-slate-700 text-white'
                        : 'border border-slate-200 bg-white text-slate-500 hover:border-slate-400'
                  }`}
                >
                  Uncategorized
                </button>
              )}
            </div>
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
                  group.items.map((s) => {
                    const active = s.session_path === selectedSessionPath;
                    const dateLabel = s.created_at.slice(0, 16).replace('T', ' ');
                    return (
                      <div
                        key={s.session_path}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', s.session_path);
                          e.dataTransfer.effectAllowed = 'move';
                          setDraggedNotePath(s.session_path);
                        }}
                        onDragEnd={() => {
                          setDraggedNotePath(null);
                          setDragOverCat(null);
                        }}
                        onClick={() => selectSession(s.session_path)}
                        className={`group cursor-grab rounded-xl px-2.5 py-2 text-left transition active:cursor-grabbing ${
                          active
                            ? 'bg-amber-50 text-amber-950 ring-1 ring-amber-400'
                            : 'text-slate-700 hover:bg-white'
                        } ${draggedNotePath === s.session_path ? 'opacity-50' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1">
                            {s.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-500" />}
                            <span className="truncate text-xs font-bold">{s.title}</span>
                          </div>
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
                <span className="mb-1 block font-semibold text-slate-700">Category</span>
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
