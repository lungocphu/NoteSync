export interface SessionSummary {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  topic?: string | null;
  pinned: boolean;
  entry_count: number;
  folder_name: string;
  session_path: string;
}

export interface ResolvedEntry {
  id: string;
  timestamp: string;
  type: 'image_note' | 'text_note' | 'table_note' | string;
  image_file?: string | null;
  image_path?: string | null;
  caption?: string | null;
  content?: string | null;
  title?: string | null;
  rows?: string[][] | null;
  sync_status?: string | null;
}

export interface SessionDetail {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  topic?: string | null;
  pinned: boolean;
  session_path: string;
  entries: ResolvedEntry[];
}
