import Dexie, { type EntityTable } from 'dexie';
import type {
  ImageNoteEntry,
  LocalImageBlob,
  LocalSession,
  LocalTag,
  SessionJson,
  TableNoteEntry,
  TextNoteEntry,
  VideoNoteEntry,
} from './types';

export const DEFAULT_PRESET_TAGS = ['Work', 'Field', 'Idea', 'Urgent'];
const TAGS_SEEDED_KEY = 'linelog_tags_seeded';
const AUTHOR_STORAGE_KEY = 'notesync_author_name';

export function getAuthorName(): string {
  return (localStorage.getItem(AUTHOR_STORAGE_KEY) || '').trim();
}

export function setAuthorName(name: string): void {
  const trimmed = name.trim();
  if (trimmed) {
    localStorage.setItem(AUTHOR_STORAGE_KEY, trimmed);
  } else {
    localStorage.removeItem(AUTHOR_STORAGE_KEY);
  }
}

export function getActiveTeamLabel(): string {
  const folder = (localStorage.getItem('notesync_team_folder') || '').trim();
  if (!folder) return '';
  const name = (localStorage.getItem('notesync_team_folder_name') || '').trim();
  if (name) return name;
  if (folder.includes('drive.google.com') || /^[a-zA-Z0-9_-]{18,}$/.test(folder)) {
    return 'Team';
  }
  return folder;
}

class LineLogDatabase extends Dexie {
  sessions!: EntityTable<LocalSession, 'session_id'>;
  images!: EntityTable<LocalImageBlob, 'key'>;
  tags!: EntityTable<LocalTag, 'name'>;

  constructor() {
    super('LineLogDB');
    this.version(1).stores({
      sessions: 'session_id, updated_at, created_at',
      images: 'key, session_id, sync_status',
    });
    this.version(2)
      .stores({
        sessions: 'session_id, updated_at, created_at, topic',
        images: 'key, session_id, sync_status',
        tags: 'name, created_at',
      })
      .upgrade(async (tx) => {
        const nowIso = formatLocalIsoWithOffset(new Date());
        const seenLower = new Set<string>();
        const toPut: LocalTag[] = [];

        const addUnique = (raw: string) => {
          const trimmed = raw.trim();
          if (!trimmed) return;
          const lower = trimmed.toLowerCase();
          if (seenLower.has(lower)) return;
          seenLower.add(lower);
          toPut.push({ name: trimmed, created_at: nowIso });
        };

        for (const preset of DEFAULT_PRESET_TAGS) addUnique(preset);
        const existingSessions = (await tx.table('sessions').toArray()) as LocalSession[];
        for (const s of existingSessions) {
          for (const t of s.tags || []) addUnique(t);
        }

        if (toPut.length > 0) {
          await tx.table('tags').bulkPut(toPut);
        }
        localStorage.setItem(TAGS_SEEDED_KEY, '1');
      });
  }
}

export const db = new LineLogDatabase();

export function slugifyTitle(title: string): string {
  const cleaned = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'untitled-session';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalIsoWithOffset(date: Date): string {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());
  const tzOffsetMin = -date.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(tzOffsetMin);
  const offH = pad2(Math.floor(absMin / 60));
  const offM = pad2(absMin % 60);
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${offH}:${offM}`;
}

function nextMonotonicLocalIso(prevIso?: string): string {
  const nowMs = Date.now();
  const prevMs = prevIso ? Date.parse(prevIso) : NaN;
  const targetMs =
    Number.isFinite(prevMs) && Math.floor(nowMs / 1000) <= Math.floor(prevMs / 1000)
      ? Math.floor(prevMs / 1000) * 1000 + 1000
      : nowMs;
  return formatLocalIsoWithOffset(new Date(targetMs));
}

export function formatTimeHMS(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatSessionId(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}_${pad2(
    date.getHours()
  )}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

export function formatFolderName(date: Date, title: string): string {
  const datePart = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  const timePart = `${pad2(date.getHours())}${pad2(date.getMinutes())}`;
  return `${datePart}_${timePart}_${slugifyTitle(title)}`;
}

export async function createNewSession(
  title = 'Quick Note',
  tags: string[] = [],
  topic?: string,
  shareToTeam = true
): Promise<LocalSession> {
  const now = new Date();
  const session_id = formatSessionId(now);
  const iso = formatLocalIsoWithOffset(now);
  const normalizedTopic = topic?.trim() || undefined;
  const activeTeam = shareToTeam ? getActiveTeamLabel() || undefined : undefined;
  const session: LocalSession = {
    session_id,
    title,
    created_at: iso,
    updated_at: iso,
    tags,
    ...(normalizedTopic ? { topic: normalizedTopic } : {}),
    pinned: false,
    ...(activeTeam ? { shared_team: activeTeam } : {}),
    folder_name: formatFolderName(now, title),
    local_dirty: true,
    entries: [],
  };
  await db.sessions.put(session);
  return session;
}

export async function setSessionSharedTeam(
  sessionId: string,
  sharedTeam?: string
): Promise<LocalSession | undefined> {
  return db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return undefined;
    const updated: LocalSession = {
      ...session,
      updated_at: formatLocalIsoWithOffset(new Date()),
      local_dirty: true,
    };
    if (sharedTeam?.trim()) {
      updated.shared_team = sharedTeam.trim();
    } else {
      delete updated.shared_team;
    }
    await db.sessions.put(updated);
    return updated;
  });
}

export async function togglePinSession(sessionId: string): Promise<void> {
  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    await db.sessions.update(sessionId, {
      pinned: !session.pinned,
      updated_at: formatLocalIsoWithOffset(new Date()),
      local_dirty: true,
    });
  });
}

export async function updateSessionTags(sessionId: string, tags: string[]): Promise<void> {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    cleaned.push(trimmed);
  }
  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    await db.sessions.update(sessionId, {
      tags: cleaned,
      updated_at: formatLocalIsoWithOffset(new Date()),
      local_dirty: true,
    });
  });
}

export async function getAllTags(): Promise<string[]> {
  if (!localStorage.getItem(TAGS_SEEDED_KEY)) {
    const existing = await db.tags.toArray();
    if (existing.length === 0) {
      const nowIso = formatLocalIsoWithOffset(new Date());
      await db.tags.bulkPut(
        DEFAULT_PRESET_TAGS.map((name) => ({ name, created_at: nowIso }))
      );
    }
    localStorage.setItem(TAGS_SEEDED_KEY, '1');
  }
  const all = await db.tags.toArray();
  return all.map((t) => t.name).sort((a, b) => a.localeCompare(b));
}

export async function addCustomTag(rawName: string): Promise<string | null> {
  const trimmed = rawName.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const existing = await db.tags.toArray();
  const match = existing.find((t) => t.name.toLowerCase() === lower);
  if (match) return match.name;

  await db.tags.put({
    name: trimmed,
    created_at: formatLocalIsoWithOffset(new Date()),
  });
  return trimmed;
}

export async function removeCustomTag(name: string): Promise<void> {
  const lower = name.trim().toLowerCase();
  const existing = await db.tags.toArray();
  const matches = existing.filter((t) => t.name.toLowerCase() === lower).map((t) => t.name);
  if (matches.length > 0) {
    await db.tags.bulkDelete(matches);
  }
}

export async function deleteSession(sessionId: string): Promise<void> {
  await db.transaction('rw', db.sessions, db.images, async () => {
    await db.images.where('session_id').equals(sessionId).delete();
    await db.sessions.delete(sessionId);
  });
}

export async function updateEntryContent(
  sessionId: string,
  entryId: string,
  newText: string
): Promise<void> {
  const isoNow = formatLocalIsoWithOffset(new Date());
  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    const updatedEntries = session.entries.map((e) => {
      if (e.id !== entryId) return e;
      if (e.type === 'text_note') {
        return { ...e, content: newText.trim(), sync_status: 'pending' as const, updated_at: isoNow };
      }
      return { ...e, caption: newText.trim(), sync_status: 'pending' as const, updated_at: isoNow };
    });
    await db.sessions.update(sessionId, {
      entries: updatedEntries,
      updated_at: isoNow,
      local_dirty: true,
    });
  });
}

export async function updateSessionTitle(sessionId: string, newTitle: string): Promise<LocalSession | undefined> {
  return db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return undefined;
    const trimmed = newTitle.trim() || 'Untitled Session';
    const updated: LocalSession = {
      ...session,
      title: trimmed,
      updated_at: formatLocalIsoWithOffset(new Date()),
      local_dirty: true,
    };
    await db.sessions.put(updated);
    return updated;
  });
}

export async function updateSessionTopic(sessionId: string, topic?: string): Promise<void> {
  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    const normalized = topic?.trim() || undefined;
    const updated: LocalSession = { ...session, local_dirty: true };
    if (normalized) {
      updated.topic = normalized;
    } else {
      delete updated.topic;
    }
    updated.updated_at = formatLocalIsoWithOffset(new Date());
    await db.sessions.put(updated);
  });
}

function generateEntryId(): string {
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `entry_${Date.now()}_${rand}`;
}

function imageExtFromBlob(blob: Blob): string {
  const t = (blob.type || '').toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg';
  if (t.includes('webp')) return 'webp';
  return 'png';
}

export async function addImageNote(
  sessionId: string,
  blob: Blob,
  caption: string
): Promise<ImageNoteEntry> {
  const id = generateEntryId();
  const image_file = `${id}_annot.${imageExtFromBlob(blob)}`;
  const now = new Date();
  const isoNow = formatLocalIsoWithOffset(now);
  const author = getAuthorName();

  const entry: ImageNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'image_note',
    image_file,
    caption: caption.trim(),
    sync_status: 'pending',
    ...(author ? { author } : {}),
    updated_at: isoNow,
  };

  const imageRecord: LocalImageBlob = {
    key: `${sessionId}::${image_file}`,
    session_id: sessionId,
    image_file,
    blob,
    sync_status: 'pending',
    updated_at: isoNow,
  };

  await db.transaction('rw', db.sessions, db.images, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) throw new Error('Session not found');
    await db.images.put(imageRecord);
    await db.sessions.update(sessionId, {
      entries: [...session.entries, entry],
      updated_at: isoNow,
      local_dirty: true,
    });
  });

  return entry;
}

export async function addTextNote(sessionId: string, content: string): Promise<TextNoteEntry> {
  const id = generateEntryId();
  const now = new Date();
  const isoNow = formatLocalIsoWithOffset(now);
  const author = getAuthorName();

  const entry: TextNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'text_note',
    content: content.trim(),
    sync_status: 'pending',
    ...(author ? { author } : {}),
    updated_at: isoNow,
  };

  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) throw new Error('Session not found');
    await db.sessions.update(sessionId, {
      entries: [...session.entries, entry],
      updated_at: isoNow,
      local_dirty: true,
    });
  });

  return entry;
}

export async function addTableNote(
  sessionId: string,
  title: string,
  rows: string[][],
  formulas?: Record<string, string> | null
): Promise<TableNoteEntry> {
  const id = generateEntryId();
  const now = new Date();
  const isoNow = formatLocalIsoWithOffset(now);
  const author = getAuthorName();
  const cleanFormulas =
    formulas && Object.keys(formulas).length > 0 ? { ...formulas } : undefined;

  const entry: TableNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'table_note',
    title: title.trim() || 'Standard Table',
    rows,
    ...(cleanFormulas ? { formulas: cleanFormulas } : {}),
    sync_status: 'pending',
    ...(author ? { author } : {}),
    updated_at: isoNow,
  };

  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) throw new Error('Session not found');
    await db.sessions.update(sessionId, {
      entries: [...session.entries, entry],
      updated_at: isoNow,
      local_dirty: true,
    });
  });

  return entry;
}

export async function updateTableNoteEntry(
  sessionId: string,
  entryId: string,
  title: string,
  rows: string[][],
  formulas?: Record<string, string> | null
): Promise<void> {
  const isoNow = formatLocalIsoWithOffset(new Date());
  const author = getAuthorName();
  const cleanFormulas =
    formulas && Object.keys(formulas).length > 0 ? { ...formulas } : undefined;

  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    const updatedEntries = session.entries.map((e) => {
      if (e.id !== entryId || e.type !== 'table_note') return e;
      const nextEntry: TableNoteEntry = {
        ...e,
        title: title.trim() || 'Standard Table',
        rows,
        sync_status: 'pending' as const,
        ...(author ? { author } : {}),
        updated_at: isoNow,
      };
      if (cleanFormulas) {
        nextEntry.formulas = cleanFormulas;
      } else {
        delete nextEntry.formulas;
      }
      return nextEntry;
    });
    await db.sessions.update(sessionId, {
      entries: updatedEntries,
      updated_at: isoNow,
      local_dirty: true,
    });
  });
}

export async function replaceImageNote(
  sessionId: string,
  entryId: string,
  blob: Blob,
  caption?: string
): Promise<void> {
  const isoNow = formatLocalIsoWithOffset(new Date());
  const author = getAuthorName();

  await db.transaction('rw', db.sessions, db.images, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) throw new Error('Session not found');
    const target = session.entries.find((e) => e.id === entryId && e.type === 'image_note');
    if (!target || target.type !== 'image_note') throw new Error('Image entry not found');

    const oldImgKey = target.image_file ? `${sessionId}::${target.image_file}` : null;
    const nextImageFile = `${entryId}_annot.${imageExtFromBlob(blob)}`;
    const nextImgKey = `${sessionId}::${nextImageFile}`;
    const sameFileName = Boolean(target.image_file && target.image_file === nextImageFile);
    const existingImg = sameFileName && oldImgKey ? await db.images.get(oldImgKey) : undefined;

    if (!sameFileName && oldImgKey) {
      await db.images.delete(oldImgKey);
    }

    const imageRecord: LocalImageBlob = {
      key: nextImgKey,
      session_id: sessionId,
      image_file: nextImageFile,
      blob,
      sync_status: 'pending',
      drive_file_id: existingImg?.drive_file_id,
      updated_at: isoNow,
    };

    const updatedEntries = session.entries.map((e) => {
      if (e.id !== entryId || e.type !== 'image_note') return e;
      return {
        ...e,
        image_file: nextImageFile,
        image_url: undefined,
        caption: caption !== undefined ? caption.trim() : e.caption,
        sync_status: 'pending' as const,
        ...(author ? { author } : {}),
        updated_at: isoNow,
      };
    });

    await db.images.put(imageRecord);
    await db.sessions.update(sessionId, {
      entries: updatedEntries,
      updated_at: isoNow,
      local_dirty: true,
    });
  });
}

export async function addVideoNote(
  sessionId: string,
  opts: {
    blob?: Blob;
    fileExt?: string;
    mimeType?: string;
    videoUrl?: string;
    caption: string;
  }
): Promise<VideoNoteEntry> {
  const id = generateEntryId();
  const now = new Date();
  const isoNow = formatLocalIsoWithOffset(now);
  const author = getAuthorName();

  let video_file: string | undefined;
  let mime_type = opts.mimeType;
  if (opts.blob) {
    const ext = (opts.fileExt || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
    video_file = `${id}_video.${ext}`;
    if (!mime_type) {
      mime_type = opts.blob.type || (ext === 'mov' ? 'video/quicktime' : 'video/mp4');
    }
  }
  const cleanUrl = opts.videoUrl?.trim() || undefined;
  if (!video_file && !cleanUrl) {
    throw new Error('Please choose a video file or enter a video/Photos link');
  }

  const entry: VideoNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'video_note',
    ...(video_file ? { video_file } : {}),
    ...(cleanUrl ? { video_url: cleanUrl } : {}),
    ...(mime_type ? { mime_type } : {}),
    caption: opts.caption.trim(),
    sync_status: 'pending',
    ...(author ? { author } : {}),
    updated_at: isoNow,
  };

  await db.transaction('rw', db.sessions, db.images, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) throw new Error('Session not found');
    if (opts.blob && video_file) {
      await db.images.put({
        key: `${sessionId}::${video_file}`,
        session_id: sessionId,
        image_file: video_file,
        blob: opts.blob,
        sync_status: 'pending',
      });
    }
    await db.sessions.update(sessionId, {
      entries: [...session.entries, entry],
      updated_at: isoNow,
      local_dirty: true,
    });
  });

  return entry;
}

export async function reorderSessionEntries(
  sessionId: string,
  orderedIds: string[]
): Promise<void> {
  await db.transaction('rw', db.sessions, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    const byId = new Map(session.entries.map((e) => [e.id, e]));
    const reordered = orderedIds
      .map((id) => byId.get(id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
    for (const e of session.entries) {
      if (!orderedIds.includes(e.id)) reordered.push(e);
    }
    await db.sessions.update(sessionId, {
      entries: reordered,
      updated_at: nextMonotonicLocalIso(session.updated_at),
      local_dirty: true,
    });
  });
}

export async function deleteSessionEntry(sessionId: string, entryId: string): Promise<void> {
  await db.transaction('rw', db.sessions, db.images, async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) return;
    const target = session.entries.find((e) => e.id === entryId);
    const remaining = session.entries.filter((e) => e.id !== entryId);
    const deletedIds = Array.from(new Set([...(session.deleted_ids || []), entryId]));

    if (target?.type === 'image_note' && target.image_file) {
      await db.images.delete(`${sessionId}::${target.image_file}`);
    } else if (target?.type === 'video_note' && target.video_file) {
      await db.images.delete(`${sessionId}::${target.video_file}`);
    }
    await db.sessions.update(sessionId, {
      entries: remaining,
      deleted_ids: deletedIds,
      updated_at: formatLocalIsoWithOffset(new Date()),
      local_dirty: true,
    });
  });
}

export function buildSessionJson(session: LocalSession): SessionJson {
  return {
    session_id: session.session_id,
    title: session.title,
    created_at: session.created_at,
    updated_at: session.updated_at,
    ...(session.tags && session.tags.length > 0 ? { tags: session.tags } : {}),
    ...(session.topic ? { topic: session.topic } : {}),
    ...(session.pinned ? { pinned: true } : {}),
    ...(session.shared_team ? { shared_team: session.shared_team } : {}),
    ...(session.deleted_ids && session.deleted_ids.length > 0
      ? { deleted_ids: session.deleted_ids }
      : {}),
    entries: session.entries,
  };
}
