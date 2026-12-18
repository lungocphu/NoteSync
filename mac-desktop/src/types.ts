export interface SessionSummary {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  topic?: string | null;
  pinned: boolean;
  shared_team?: string | null;
  entry_count: number;
  folder_name: string;
  session_path: string;
}

export interface ResolvedEntry {
  id: string;
  timestamp: string;
  type: 'image_note' | 'text_note' | 'table_note' | 'video_note' | string;
  image_file?: string | null;
  image_path?: string | null;
  image_url?: string | null;
  video_file?: string | null;
  video_path?: string | null;
  video_url?: string | null;
  mime_type?: string | null;
  caption?: string | null;
  content?: string | null;
  title?: string | null;
  rows?: string[][] | null;
  formulas?: Record<string, string> | null;
  sync_status?: string | null;
  author?: string | null;
  updated_at?: string | null;
}

export interface SessionDetail {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  topic?: string | null;
  pinned: boolean;
  shared_team?: string | null;
  session_path: string;
  deleted_ids?: string[];
  entries: ResolvedEntry[];
}

export type SlideLayout = 'title' | 'content' | 'two_column' | 'media_caption' | 'table' | 'blank';
export type SlideAspect = '16:9' | '4:3';
export type SlideElementKind = 'text' | 'image' | 'table';

export interface SlideElement {
  id: string;
  kind: SlideElementKind;
  // Percentage coordinates (0..100) relative to slide canvas -> 1:1 with PPTX
  x: number;
  y: number;
  w: number;
  h: number;
  // Text properties
  text?: string;
  fontSize?: number; // pt
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  color?: string;
  fillColor?: string;
  borderColor?: string;
  // Image properties
  src?: string;
  // Table properties
  rows?: string[][];
}

export interface SlideItem {
  id: string;
  layout?: SlideLayout;
  elements: SlideElement[];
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
