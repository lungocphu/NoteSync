import Dexie, { type EntityTable } from 'dexie';
import type {
  ImageNoteEntry,
  LocalImageBlob,
  LocalSession,
  SessionEntry,
  SessionJson,
  TableNoteEntry,
  TextNoteEntry,
} from './types';

class LineLogDatabase extends Dexie {
  sessions!: EntityTable<LocalSession, 'session_id'>;
  images!: EntityTable<LocalImageBlob, 'key'>;

  constructor() {
    super('LineLogDB');
    this.version(1).stores({
      sessions: 'session_id, updated_at, created_at',
      images: 'key, session_id, sync_status',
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
  topic?: string
): Promise<LocalSession> {
  const now = new Date();
  const session_id = formatSessionId(now);
  const iso = formatLocalIsoWithOffset(now);
  const normalizedTopic = topic?.trim() || undefined;
  const session: LocalSession = {
    session_id,
    title,
    created_at: iso,
    updated_at: iso,
    tags,
    ...(normalizedTopic ? { topic: normalizedTopic } : {}),
    pinned: false,
    folder_name: formatFolderName(now, title),
    entries: [],
  };
  await db.sessions.put(session);
  return session;
}

export async function togglePinSession(sessionId: string): Promise<void> {
  const session = await db.sessions.get(sessionId);
  if (!session) return;
  await db.sessions.update(sessionId, {
    pinned: !session.pinned,
    updated_at: formatLocalIsoWithOffset(new Date()),
  });
}

export async function updateSessionTags(sessionId: string, tags: string[]): Promise<void> {
  const session = await db.sessions.get(sessionId);
  if (!session) return;
  const cleaned = Array.from(new Set(tags.map((t) => t.trim()).filter(Boolean)));
  await db.sessions.update(sessionId, {
    tags: cleaned,
    updated_at: formatLocalIsoWithOffset(new Date()),
  });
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
  const session = await db.sessions.get(sessionId);
  if (!session) return;
  const updatedEntries = session.entries.map((e) => {
    if (e.id !== entryId) return e;
    if (e.type === 'text_note') {
      return { ...e, content: newText.trim(), sync_status: 'pending' as const };
    }
    return { ...e, caption: newText.trim(), sync_status: 'pending' as const };
  });
  await db.sessions.update(sessionId, {
    entries: updatedEntries,
    updated_at: formatLocalIsoWithOffset(new Date()),
  });
}

export async function updateSessionTitle(sessionId: string, newTitle: string): Promise<LocalSession | undefined> {
  const session = await db.sessions.get(sessionId);
  if (!session) return undefined;
  const trimmed = newTitle.trim() || 'Untitled Session';
  const updated: LocalSession = {
    ...session,
    title: trimmed,
    updated_at: formatLocalIsoWithOffset(new Date()),
  };
  await db.sessions.put(updated);
  return updated;
}

function nextEntryNumber(entries: SessionEntry[]): string {
  const maxIdx = entries.reduce((max, entry) => {
    const match = /^entry_(\d+)$/.exec(entry.id);
    if (!match) return max;
    return Math.max(max, Number(match[1]));
  }, 0);
  return pad2(maxIdx + 1);
}

export async function addImageNote(
  sessionId: string,
  blob: Blob,
  caption: string
): Promise<ImageNoteEntry> {
  const session = await db.sessions.get(sessionId);
  if (!session) throw new Error('Session not found');

  const num = nextEntryNumber(session.entries);
  const id = `entry_${num}`;
  const image_file = `${id}_annot.png`;
  const now = new Date();

  const entry: ImageNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'image_note',
    image_file,
    caption: caption.trim(),
    sync_status: 'pending',
  };

  const imageRecord: LocalImageBlob = {
    key: `${sessionId}::${image_file}`,
    session_id: sessionId,
    image_file,
    blob,
    sync_status: 'pending',
  };

  await db.transaction('rw', db.sessions, db.images, async () => {
    await db.images.put(imageRecord);
    await db.sessions.update(sessionId, {
      entries: [...session.entries, entry],
      updated_at: formatLocalIsoWithOffset(now),
    });
  });

  return entry;
}

export async function addTextNote(sessionId: string, content: string): Promise<TextNoteEntry> {
  const session = await db.sessions.get(sessionId);
  if (!session) throw new Error('Session not found');

  const num = nextEntryNumber(session.entries);
  const id = `entry_${num}`;
  const now = new Date();

  const entry: TextNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'text_note',
    content: content.trim(),
    sync_status: 'pending',
  };

  await db.sessions.update(sessionId, {
    entries: [...session.entries, entry],
    updated_at: formatLocalIsoWithOffset(now),
  });

  return entry;
}

export async function addTableNote(
  sessionId: string,
  title: string,
  rows: string[][]
): Promise<TableNoteEntry> {
  const session = await db.sessions.get(sessionId);
  if (!session) throw new Error('Session not found');

  const num = nextEntryNumber(session.entries);
  const id = `entry_${num}`;
  const now = new Date();

  const entry: TableNoteEntry = {
    id,
    timestamp: formatTimeHMS(now),
    type: 'table_note',
    title: title.trim() || 'Standard Table',
    rows,
    sync_status: 'pending',
  };

  await db.sessions.update(sessionId, {
    entries: [...session.entries, entry],
    updated_at: formatLocalIsoWithOffset(now),
  });

  return entry;
}

export async function updateTableNoteEntry(
  sessionId: string,
  entryId: string,
  title: string,
  rows: string[][]
): Promise<void> {
  const session = await db.sessions.get(sessionId);
  if (!session) return;
  const updatedEntries = session.entries.map((e) => {
    if (e.id !== entryId || e.type !== 'table_note') return e;
    return {
      ...e,
      title: title.trim() || 'Standard Table',
      rows,
      sync_status: 'pending' as const,
    };
  });
  await db.sessions.update(sessionId, {
    entries: updatedEntries,
    updated_at: formatLocalIsoWithOffset(new Date()),
  });
}

export async function deleteSessionEntry(sessionId: string, entryId: string): Promise<void> {
  const session = await db.sessions.get(sessionId);
  if (!session) return;
  const target = session.entries.find((e) => e.id === entryId);
  const remaining = session.entries.filter((e) => e.id !== entryId);

  await db.transaction('rw', db.sessions, db.images, async () => {
    if (target?.type === 'image_note') {
      await db.images.delete(`${sessionId}::${target.image_file}`);
    }
    await db.sessions.update(sessionId, {
      entries: remaining,
      updated_at: formatLocalIsoWithOffset(new Date()),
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
    entries: session.entries,
  };
}
