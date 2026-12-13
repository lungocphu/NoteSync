import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';

export interface TopicIndexedSessionMeta {
  updatedAt: string;
  documentName?: string;
  imageDocNames?: string[];
}

export interface TopicUploadedSop {
  id: string;
  displayName: string;
  documentName: string;
  mimeType: string;
  sizeBytes?: number;
  uploadedAt: string;
}

export interface TopicNotebookRecord {
  topicKey: string;
  topicLabel: string;
  notebookLmUrl?: string;
  livingDocId?: string;
  livingDocUrl?: string;
  livingDocName?: string;
  livingSheetId?: string;
  livingSheetUrl?: string;
  livingSheetName?: string;
  lastLivingExportAt?: string;
  lastLivingSessionCount?: number;
  fileSearchStoreName?: string;
  fileSearchStoreDisplayName?: string;
  indexedSessions: Record<string, TopicIndexedSessionMeta>;
  uploadedSops: TopicUploadedSop[];
  lastIndexedAt?: string;
  updatedAt: string;
}

export interface TopicNotebooksStore {
  updatedAt: string;
  items: Record<string, TopicNotebookRecord>;
}

export interface RAGCitation {
  title: string;
  fileName?: string;
  source?: string;
  mediaId?: string;
}

export interface SavedDeepAnalysis {
  id: string;
  topicKey: string;
  topicLabel: string;
  mode: 'rag_chat' | 'deep_research';
  agentOrModel: string;
  title: string;
  prompt: string;
  markdown: string;
  citations: RAGCitation[];
  interactionId?: string;
  status: 'completed' | 'in_progress' | 'failed' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export interface DeepAnalysesStore {
  updatedAt: string;
  items: SavedDeepAnalysis[];
}

export const LS_TOPIC_NOTEBOOKS = 'notesync_topic_notebooks_v1';
export const LS_DEEP_ANALYSES = 'notesync_deep_analyses_v1';
const LS_MOBILE_GEMINI_KEY = 'notesync_mobile_gemini_api_key_v1';
const LS_MOBILE_GEMINI_MODEL = 'notesync_mobile_gemini_model_v1';

export const MOBILE_GEMINI_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Fast & Multimodal)' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon (Efficient)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (High Intelligence)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
] as const;

export function normalizeTopicKey(topic?: string | null): string {
  const trimmed = (topic || '').trim();
  return trimmed || '__all__';
}

export function getTopicLabel(topicKey: string): string {
  return topicKey === '__all__' ? 'All Notes (Tất cả)' : topicKey;
}

export function createEmptyTopicNotebookRecord(
  topicKey: string,
  topicLabel: string
): TopicNotebookRecord {
  return {
    topicKey,
    topicLabel,
    indexedSessions: {},
    uploadedSops: [],
    updatedAt: new Date(0).toISOString(),
  };
}

export function loadTopicNotebooksStoreLocal(): TopicNotebooksStore {
  try {
    const raw = localStorage.getItem(LS_TOPIC_NOTEBOOKS);
    if (!raw) return { updatedAt: '', items: {} };
    const parsed = JSON.parse(raw) as Partial<TopicNotebooksStore>;
    return {
      updatedAt: parsed.updatedAt || '',
      items: parsed.items || {},
    };
  } catch {
    return { updatedAt: '', items: {} };
  }
}

export function saveTopicNotebooksStoreLocal(store: TopicNotebooksStore): void {
  try {
    localStorage.setItem(
      LS_TOPIC_NOTEBOOKS,
      JSON.stringify(
        {
          updatedAt: store.updatedAt || new Date().toISOString(),
          items: store.items || {},
        },
        null,
        2
      )
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function upsertTopicNotebookLocal(
  topicKey: string,
  topicLabel: string,
  updater: (prev: TopicNotebookRecord) => TopicNotebookRecord
): TopicNotebookRecord {
  const store = loadTopicNotebooksStoreLocal();
  const existing = store.items[topicKey] || createEmptyTopicNotebookRecord(topicKey, topicLabel);
  const now = new Date().toISOString();
  const nextRecord: TopicNotebookRecord = {
    ...updater(existing),
    topicKey,
    topicLabel: topicLabel || existing.topicLabel,
    updatedAt: now,
  };
  saveTopicNotebooksStoreLocal({
    updatedAt: now,
    items: {
      ...store.items,
      [topicKey]: nextRecord,
    },
  });
  return nextRecord;
}

export function mergeTopicNotebooksStores(
  local: TopicNotebooksStore,
  remote: TopicNotebooksStore
): TopicNotebooksStore {
  const keys = new Set([...Object.keys(local.items || {}), ...Object.keys(remote.items || {})]);
  const items: Record<string, TopicNotebookRecord> = {};
  for (const key of keys) {
    const l = local.items?.[key];
    const r = remote.items?.[key];
    if (l && !r) items[key] = l;
    else if (r && !l) items[key] = r;
    else if (l && r) {
      const primary = (r.updatedAt || '') > (l.updatedAt || '') ? r : l;
      const secondary = primary === r ? l : r;
      const sopMap = new Map((secondary.uploadedSops || []).map((s) => [s.id, s]));
      for (const s of primary.uploadedSops || []) sopMap.set(s.id, s);
      items[key] = {
        ...secondary,
        ...primary,
        notebookLmUrl: primary.notebookLmUrl || secondary.notebookLmUrl,
        livingDocId: primary.livingDocId || secondary.livingDocId,
        livingDocUrl: primary.livingDocUrl || secondary.livingDocUrl,
        livingDocName: primary.livingDocName || secondary.livingDocName,
        livingSheetId: primary.livingSheetId || secondary.livingSheetId,
        livingSheetUrl: primary.livingSheetUrl || secondary.livingSheetUrl,
        livingSheetName: primary.livingSheetName || secondary.livingSheetName,
        fileSearchStoreName: primary.fileSearchStoreName || secondary.fileSearchStoreName,
        fileSearchStoreDisplayName:
          primary.fileSearchStoreDisplayName || secondary.fileSearchStoreDisplayName,
        indexedSessions: {
          ...(secondary.indexedSessions || {}),
          ...(primary.indexedSessions || {}),
        },
        uploadedSops: Array.from(sopMap.values()),
      };
    }
  }
  const latestTs =
    (remote.updatedAt || '') > (local.updatedAt || '') ? remote.updatedAt : local.updatedAt;
  return {
    updatedAt: latestTs || new Date().toISOString(),
    items,
  };
}

export function loadDeepAnalysesStoreLocal(): DeepAnalysesStore {
  try {
    const raw = localStorage.getItem(LS_DEEP_ANALYSES);
    if (!raw) return { updatedAt: '', items: [] };
    const parsed = JSON.parse(raw) as Partial<DeepAnalysesStore>;
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    return {
      updatedAt: parsed.updatedAt || '',
      items: [...items].sort((a, b) =>
        (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
      ),
    };
  } catch {
    return { updatedAt: '', items: [] };
  }
}

export function saveDeepAnalysesStoreLocal(store: DeepAnalysesStore): void {
  try {
    const sorted = [...(store.items || [])]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, 40);
    localStorage.setItem(
      LS_DEEP_ANALYSES,
      JSON.stringify(
        {
          updatedAt: store.updatedAt || new Date().toISOString(),
          items: sorted,
        },
        null,
        2
      )
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function upsertDeepAnalysisLocal(analysis: SavedDeepAnalysis): DeepAnalysesStore {
  const store = loadDeepAnalysesStoreLocal();
  const now = new Date().toISOString();
  const next: DeepAnalysesStore = {
    updatedAt: now,
    items: [{ ...analysis, updatedAt: now }, ...store.items.filter((i) => i.id !== analysis.id)].slice(
      0,
      40
    ),
  };
  saveDeepAnalysesStoreLocal(next);
  return next;
}

export function mergeDeepAnalysesStores(
  local: DeepAnalysesStore,
  remote: DeepAnalysesStore
): DeepAnalysesStore {
  const map = new Map<string, SavedDeepAnalysis>();
  for (const item of [...(local.items || []), ...(remote.items || [])]) {
    const prev = map.get(item.id);
    if (!prev || (item.updatedAt || '') > (prev.updatedAt || '')) {
      map.set(item.id, item);
    }
  }
  const items = Array.from(map.values())
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
    .slice(0, 40);
  const latestTs =
    (remote.updatedAt || '') > (local.updatedAt || '') ? remote.updatedAt : local.updatedAt;
  return {
    updatedAt: latestTs || new Date().toISOString(),
    items,
  };
}

export function getMobileGeminiApiKey(): string {
  return (localStorage.getItem(LS_MOBILE_GEMINI_KEY) || '').trim();
}

export function setMobileGeminiApiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) {
    localStorage.setItem(LS_MOBILE_GEMINI_KEY, trimmed);
  } else {
    localStorage.removeItem(LS_MOBILE_GEMINI_KEY);
  }
}

export function getMobileGeminiModel(): string {
  return (localStorage.getItem(LS_MOBILE_GEMINI_MODEL) || '').trim() || 'gemini-4-hydrogen';
}

export function setMobileGeminiModel(model: string): void {
  const trimmed = model.trim();
  if (trimmed) {
    localStorage.setItem(LS_MOBILE_GEMINI_MODEL, trimmed);
  } else {
    localStorage.removeItem(LS_MOBILE_GEMINI_MODEL);
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  const clean = url.trim();
  if (!clean) return;
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: clean });
  } else {
    window.open(clean, '_blank', 'noopener,noreferrer');
  }
}
