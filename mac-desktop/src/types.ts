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

export type SlideLayout = 'title' | 'content' | 'two_column' | 'media_caption' | 'table';
export type SlideAspect = '16:9' | '4:3';

export interface SlideElementImage {
  id: string;
  src: string;
  caption?: string;
}

export interface SlideTableData {
  title?: string;
  rows: string[][];
}

export interface SlideItem {
  id: string;
  layout: SlideLayout;
  title: string;
  subtitle?: string;
  body: string;
  rightBody?: string;
  images: SlideElementImage[];
  table?: SlideTableData | null;
  bgColor?: string;
  accentColor?: string;
  notes?: string;
}

export interface SlideDeck {
  title: string;
  aspect: SlideAspect;
  fontSizePt: number;
  slides: SlideItem[];
  updatedAt: string;
}
