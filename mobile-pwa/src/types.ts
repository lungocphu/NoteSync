export type SyncStatus = 'pending' | 'synced';

export interface ImageNoteEntry {
  id: string;
  timestamp: string;
  type: 'image_note';
  image_file?: string;
  image_url?: string;
  caption: string;
  sync_status: SyncStatus;
  author?: string;
  updated_at?: string;
}

export interface TextNoteEntry {
  id: string;
  timestamp: string;
  type: 'text_note';
  content: string;
  sync_status: SyncStatus;
  author?: string;
  updated_at?: string;
}

export interface TableNoteEntry {
  id: string;
  timestamp: string;
  type: 'table_note';
  title: string;
  rows: string[][];
  formulas?: Record<string, string>;
  sync_status: SyncStatus;
  author?: string;
  updated_at?: string;
}

export interface VideoNoteEntry {
  id: string;
  timestamp: string;
  type: 'video_note';
  video_file?: string;
  video_url?: string;
  mime_type?: string;
  caption: string;
  sync_status: SyncStatus;
  author?: string;
  updated_at?: string;
}

export type SessionEntry = ImageNoteEntry | TextNoteEntry | TableNoteEntry | VideoNoteEntry;

export interface SessionJson {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  tags?: string[];
  topic?: string;
  pinned?: boolean;
  shared_team?: string;
  deleted_ids?: string[];
  entries: SessionEntry[];
}

export interface LocalSession extends SessionJson {
  folder_name: string;
  drive_folder_id?: string;
  drive_json_file_id?: string;
  drive_json_modified_time?: string;
  local_dirty?: boolean;
}

export interface LocalImageBlob {
  key: string; // `${session_id}::${image_file}`
  session_id: string;
  image_file: string;
  blob: Blob;
  sync_status: SyncStatus;
  drive_file_id?: string;
  updated_at?: string;
  drive_modified_time?: string;
}

export interface LocalTag {
  name: string;
  created_at: string;
}

export type ConnectivityState = 'online' | 'reconnecting' | 'offline';

export type GlobalSyncState =
  | 'offline'
  | 'reconnecting'
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'reauth'
  | 'local'
  | 'error';

export interface SyncResultStats {
  session: LocalSession;
  pushedSessions: number;
  pulledSessions: number;
  durationMs: number;
}
