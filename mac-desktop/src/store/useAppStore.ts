import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import type { SessionDetail, SessionSummary } from '../types';
import {
  getDesktopAuthorName,
  getDesktopTeamDisplayName,
} from '../services/driveSyncDesktop';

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

async function convertBlobToPngBytes(blob: Blob, maxWidth = 1600): Promise<Uint8Array> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image file'));
      el.src = url;
    });
    const scale = maxWidth > 0 && img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
    const width = Math.round(img.naturalWidth * scale);
    const height = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, 0, 0, width, height);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png');
    });
    return new Uint8Array(await pngBlob.arrayBuffer());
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
  lastUpdatedAt: string | null;
  error: string | null;

  addCategory: (name: string) => void;
  removeCategory: (name: string) => void;
  setSearchQuery: (q: string) => void;
  setFilterMode: (mode: 'all' | 'pinned') => void;
  setSelectedTag: (tag: string | null) => void;
  initWatchFolder: () => Promise<void>;
  pickWatchFolder: () => Promise<void>;
  refreshSessions: () => Promise<void>;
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
  addTableNote: (sessionPath: string, title: string, rows: string[][]) => Promise<void>;
  updateTableNote: (
    sessionPath: string,
    entryId: string,
    title: string,
    rows: string[][]
  ) => Promise<void>;
  addImageNote: (
    sessionPath: string,
    imageBlob: Blob,
    caption: string,
    maxWidth?: number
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

export const useAppStore = create<AppState>((set, get) => ({
  watchFolder: null,
  sessions: [],
  categories: loadSavedCategories(),
  searchQuery: '',
  filterMode: 'all',
  selectedTag: null,
  selectedSessionPath: null,
  activeSession: null,
  imageCache: {},
  lastUpdatedAt: null,
  error: null,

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

  refreshSessions: async () => {
    const { watchFolder, selectedSessionPath } = get();
    if (!watchFolder) return;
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

      const targetPath =
        selectedSessionPath && list.some((s) => s.session_path === selectedSessionPath)
          ? selectedSessionPath
          : list[0]?.session_path ?? null;

      if (targetPath) {
        await get().selectSession(targetPath);
      } else {
        set({ selectedSessionPath: null, activeSession: null });
      }
    } catch (err) {
      set({ error: String(err) });
    }
  },

  selectSession: async (sessionPath) => {
    try {
      const detail = await invoke<SessionDetail>('load_session_detail', {
        sessionPath,
      });
      set({
        selectedSessionPath: sessionPath,
        activeSession: detail,
        error: null,
      });

      for (const entry of detail.entries) {
        if (entry.type === 'image_note' && entry.image_path) {
          void get().getImageBase64(entry.image_path);
        }
      }
    } catch (err) {
      set({ error: String(err) });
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
  },

  setSessionSharedTeam: async (sessionPath, sharedTeam) => {
    await invoke('set_session_shared_team', {
      sessionPath,
      sharedTeam: sharedTeam?.trim() || null,
      isoNow: formatLocalIso(new Date()),
    });
    await get().refreshSessions();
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
  },

  addTableNote: async (sessionPath, title, rows) => {
    const now = new Date();
    const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    await invoke('add_table_entry_desktop', {
      sessionPath,
      title: title.trim() || 'Standard Table',
      rows,
      timestampHms: hms,
      isoNow: formatLocalIso(now),
      author: getDesktopAuthorName() || null,
    });
    await get().refreshSessions();
  },

  updateTableNote: async (sessionPath, entryId, title, rows) => {
    await invoke('update_table_entry_desktop', {
      sessionPath,
      entryId,
      title: title.trim() || 'Standard Table',
      rows,
      isoNow: formatLocalIso(new Date()),
      author: getDesktopAuthorName() || null,
    });
    await get().refreshSessions();
  },

  addImageNote: async (sessionPath, imageBlob, caption, maxWidth = 1600) => {
    const pngBytes = await convertBlobToPngBytes(imageBlob, maxWidth);
    const now = new Date();
    const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    const imagePath = await invoke<string>('add_image_entry_desktop', {
      sessionPath,
      imageBytes: Array.from(pngBytes),
      caption: caption.trim(),
      timestampHms: hms,
      isoNow: formatLocalIso(now),
      author: getDesktopAuthorName() || null,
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
  },

  overwriteImageNote: async (sessionPath, entryId, imagePath, pngBytes, caption) => {
    await invoke('overwrite_image_entry_desktop', {
      sessionPath,
      entryId,
      imageBytes: Array.from(pngBytes),
      caption: caption.trim(),
      isoNow: formatLocalIso(new Date()),
      author: getDesktopAuthorName() || null,
    });
    if (imagePath) {
      set((state) => {
        const nextCache = { ...state.imageCache };
        delete nextCache[imagePath];
        return { imageCache: nextCache };
      });
    }
    await get().refreshSessions();
  },

  replaceImageNote: async (
    sessionPath,
    entryId,
    imagePath,
    imageBlob,
    caption,
    maxWidth = 1600
  ) => {
    const pngBytes = await convertBlobToPngBytes(imageBlob, maxWidth);
    await get().overwriteImageNote(sessionPath, entryId, imagePath, pngBytes, caption);
  },

  addVideoNote: async (sessionPath, opts) => {
    const now = new Date();
    const hms = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    let videoBytes: number[] | null = null;
    let fileExt: string | null = null;
    let mimeType: string | null = null;
    if (opts.videoFile) {
      const buf = await opts.videoFile.arrayBuffer();
      videoBytes = Array.from(new Uint8Array(buf));
      const dotIdx = opts.videoFile.name.lastIndexOf('.');
      fileExt = dotIdx >= 0 ? opts.videoFile.name.slice(dotIdx + 1) : 'mp4';
      mimeType = opts.videoFile.type || 'video/mp4';
    }
    await invoke('add_video_entry_desktop', {
      sessionPath,
      videoBytes,
      fileExt,
      videoUrl: opts.videoUrl?.trim() || null,
      mimeType,
      caption: opts.caption.trim(),
      timestampHms: hms,
      isoNow: formatLocalIso(now),
      author: getDesktopAuthorName() || null,
    });
    await get().refreshSessions();
  },

  reorderEntries: async (sessionPath, orderedIds) => {
    await invoke('reorder_entries_desktop', {
      sessionPath,
      entryIds: orderedIds,
      isoNow: formatLocalIso(new Date()),
    });
    await get().refreshSessions();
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
  },

  deleteNoteSession: async (sessionPath) => {
    await invoke('delete_note_session', { sessionPath });
    if (get().selectedSessionPath === sessionPath) {
      set({ selectedSessionPath: null, activeSession: null });
    }
    await get().refreshSessions();
  },

  getImageBase64: async (imagePath) => {
    const cached = get().imageCache[imagePath];
    if (cached) return cached;
    try {
      const dataUrl = await invoke<string>('read_image_base64', { imagePath });
      set((state) => ({
        imageCache: { ...state.imageCache, [imagePath]: dataUrl },
      }));
      return dataUrl;
    } catch {
      return null;
    }
  },
}));
