import { GoogleGenAI } from '@google/genai';
import { invoke } from '@tauri-apps/api/core';
import type { SessionDetail, SessionSummary } from '../types';
import type {
  AIProviderConfig,
  RAGCitation,
  ReportLanguage,
  TopicNotebookRecord,
  TopicUploadedSop,
} from '../types/report';
import {
  downscaleDataUrlForAI,
  getGeminiCredentials,
  loadAIConfig,
  type GeminiCredentials,
} from './aiClient';
import { formatSessionDetailAsMarkdown } from './notebookLmBridge';
import { loadTopicNotebooksStore, upsertTopicNotebook } from './reportStorage';

const GEMINI_BASE_V1BETA = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_UPLOAD_V1BETA = 'https://generativelanguage.googleapis.com/upload/v1beta';
const INTERACTIONS_API_REVISION = '2026-05-20';

export type DeepResearchAgentId =
  | 'deep-research-preview-04-2026'
  | 'deep-research-max-preview-04-2026';

function buildOAuthHeaders(
  creds: Extract<GeminiCredentials, { mode: 'oauth' }>,
  extra: Record<string, string> = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${creds.accessToken}`,
    ...extra,
  };
  if (creds.projectId) {
    headers['x-goog-user-project'] = creds.projectId;
  }
  return headers;
}

async function geminiRestFetch(
  url: string,
  creds: Extract<GeminiCredentials, { mode: 'oauth' }>,
  init: RequestInit = {},
  includeRevision = false
): Promise<Response> {
  const extra: Record<string, string> = {};
  if (includeRevision) {
    extra['Api-Revision'] = INTERACTIONS_API_REVISION;
  }
  const mergedHeaders = {
    ...buildOAuthHeaders(creds, extra),
    ...((init.headers as Record<string, string>) || {}),
  };
  const res = await fetch(url, { ...init, headers: mergedHeaders });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Gemini API ${res.status}: ${body || res.statusText}`);
  }
  return res;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function createSdkClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
}

export async function ensureTopicFileSearchStore(
  watchFolder: string | null,
  topicKey: string,
  topicLabel: string,
  cfg: AIProviderConfig = loadAIConfig()
): Promise<TopicNotebookRecord> {
  const creds = getGeminiCredentials(cfg);
  const store = await loadTopicNotebooksStore(watchFolder);
  const existing = store.items[topicKey];

  if (existing?.fileSearchStoreName) {
    try {
      if (creds.mode === 'api_key') {
        const ai = createSdkClient(creds.apiKey);
        await ai.fileSearchStores.get({ name: existing.fileSearchStoreName });
      } else {
        await geminiRestFetch(
          `${GEMINI_BASE_V1BETA}/${existing.fileSearchStoreName}`,
          creds
        );
      }
      return existing;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('404') && !msg.includes('NOT_FOUND')) {
        throw err;
      }
      // Store was deleted remotely; recreate below
    }
  }

  const displayName = `NoteSync - ${topicLabel}`.slice(0, 120);
  let createdName = '';
  if (creds.mode === 'api_key') {
    const ai = createSdkClient(creds.apiKey);
    const created = await ai.fileSearchStores.create({
      config: {
        displayName,
        embeddingModel: 'models/gemini-embedding-2',
      },
    });
    createdName = created.name || '';
  } else {
    const res = await geminiRestFetch(`${GEMINI_BASE_V1BETA}/fileSearchStores`, creds, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        display_name: displayName,
        embedding_model: 'models/gemini-embedding-2',
      }),
    });
    const data = (await res.json()) as { name?: string };
    createdName = data.name || '';
  }

  if (!createdName) {
    throw new Error('Không tạo được Gemini FileSearchStore.');
  }

  return upsertTopicNotebook(watchFolder, topicKey, topicLabel, (prev) => ({
    ...prev,
    fileSearchStoreName: createdName,
    fileSearchStoreDisplayName: displayName,
    indexedSessions: existing?.fileSearchStoreName === createdName ? prev.indexedSessions : {},
    uploadedSops: existing?.fileSearchStoreName === createdName ? prev.uploadedSops : [],
  }));
}

async function uploadBlobToFileSearchStore(
  storeName: string,
  blob: Blob,
  displayName: string,
  mimeType: string,
  creds: GeminiCredentials,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (signal?.aborted) throw new Error('Đã hủy đồng bộ tri thức.');

  if (creds.mode === 'api_key') {
    const ai = createSdkClient(creds.apiKey);
    let op = await ai.fileSearchStores.uploadToFileSearchStore({
      fileSearchStoreName: storeName,
      file: blob,
      config: {
        displayName,
        mimeType: mimeType || blob.type || 'application/octet-stream',
      },
    });
    const deadline = Date.now() + 120_000;
    while (!op.done && Date.now() < deadline) {
      if (signal?.aborted) throw new Error('Đã hủy đồng bộ tri thức.');
      await new Promise((r) => window.setTimeout(r, 2000));
      op = await ai.operations.get({ operation: op });
    }
    const resp = op.response as { documentName?: string; name?: string } | undefined;
    return resp?.documentName || resp?.name;
  }

  // OAuth REST multipart upload to FileSearchStore
  const boundary = `-------notesync_fs_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const effectiveMime = mimeType || blob.type || 'application/octet-stream';
  const metaJson = JSON.stringify({
    displayName,
    mimeType: effectiveMime,
  });
  const preamble =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metaJson}\r\n--${boundary}\r\nContent-Type: ${effectiveMime}\r\n\r\n`;
  const epilogue = `\r\n--${boundary}--`;
  const body = new Blob([preamble, blob, epilogue], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const startRes = await geminiRestFetch(
    `${GEMINI_UPLOAD_V1BETA}/${storeName}:uploadToFileSearchStore?uploadType=multipart`,
    creds,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
      signal,
    }
  );
  let op = (await startRes.json()) as {
    name?: string;
    done?: boolean;
    response?: { documentName?: string; name?: string };
    error?: { message?: string };
  };
  const deadline = Date.now() + 120_000;
  while (!op.done && op.name && Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Đã hủy đồng bộ tri thức.');
    await new Promise((r) => window.setTimeout(r, 2000));
    const pollRes = await geminiRestFetch(
      `${GEMINI_BASE_V1BETA}/${op.name}`,
      creds,
      { signal }
    );
    op = (await pollRes.json()) as typeof op;
  }
  if (op.error?.message) {
    throw new Error(op.error.message);
  }
  return op.response?.documentName || op.response?.name;
}

async function deleteFileSearchDocument(
  documentName: string | undefined,
  creds: GeminiCredentials
): Promise<void> {
  if (!documentName) return;
  try {
    if (creds.mode === 'api_key') {
      const ai = createSdkClient(creds.apiKey);
      await ai.fileSearchStores.documents.delete({
        name: documentName,
        config: { force: true },
      });
    } else {
      await geminiRestFetch(`${GEMINI_BASE_V1BETA}/${documentName}?force=true`, creds, {
        method: 'DELETE',
      });
    }
  } catch {
    // Ignore 404 or already-deleted document
  }
}

export async function syncTopicToFileSearchStore(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  includeImages?: boolean;
  maxImagesPerSession?: number;
  forceReindex?: boolean;
  getImageBase64?: (path: string) => Promise<string | null>;
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<{
  record: TopicNotebookRecord;
  syncedSessions: number;
  skippedSessions: number;
  uploadedImages: number;
}> {
  const cfg = loadAIConfig();
  const creds = getGeminiCredentials(cfg);
  let record = await ensureTopicFileSearchStore(opts.watchFolder, opts.topicKey, opts.topicLabel, cfg);
  const storeName = record.fileSearchStoreName!;

  const maxImages = opts.maxImagesPerSession ?? 4;
  let syncedSessions = 0;
  let skippedSessions = 0;
  let uploadedImages = 0;

  for (let i = 0; i < opts.sessions.length; i++) {
    if (opts.signal?.aborted) throw new Error('Đã hủy đồng bộ tri thức.');
    const s = opts.sessions[i];
    const prevMeta = record.indexedSessions[s.session_id];
    if (!opts.forceReindex && prevMeta && prevMeta.updatedAt === s.updated_at && prevMeta.documentName) {
      skippedSessions++;
      continue;
    }

    opts.onProgress?.(`Đang đồng bộ (${i + 1}/${opts.sessions.length}): ${s.title}...`);

    // Delete old documents for this session if updating
    if (prevMeta?.documentName) {
      await deleteFileSearchDocument(prevMeta.documentName, creds);
    }
    if (prevMeta?.imageDocNames?.length) {
      for (const imgDoc of prevMeta.imageDocNames) {
        await deleteFileSearchDocument(imgDoc, creds);
      }
    }

    let detail: SessionDetail;
    try {
      detail = await invoke<SessionDetail>('load_session_detail', {
        sessionPath: s.session_path,
      });
    } catch {
      continue;
    }

    const md = formatSessionDetailAsMarkdown(detail);
    const mdBlob = new Blob([md], { type: 'text/markdown' });
    const datePrefix = (detail.created_at || '').slice(0, 10) || 'note';
    const docName = await uploadBlobToFileSearchStore(
      storeName,
      mdBlob,
      `[Note] ${datePrefix} - ${detail.title || detail.session_id}`.slice(0, 120),
      'text/markdown',
      creds,
      opts.signal
    );

    const imageDocNames: string[] = [];
    if (opts.includeImages && opts.getImageBase64) {
      const imageEntries = (detail.entries || [])
        .filter((e) => e.type === 'image_note' && e.image_path)
        .slice(0, maxImages);
      for (const imgEntry of imageEntries) {
        if (!imgEntry.image_path) continue;
        try {
          const dataUrl = await opts.getImageBase64(imgEntry.image_path);
          if (!dataUrl) continue;
          const scaled = await downscaleDataUrlForAI(dataUrl, 1600, 0.85);
          const imgBlob = base64ToBlob(scaled.base64, scaled.mimeType);
          const imgDisplay = `[Photo] ${datePrefix} - ${detail.title} - ${
            imgEntry.caption?.trim() || imgEntry.image_file || imgEntry.id
          }`.slice(0, 120);
          const uploadedImgName = await uploadBlobToFileSearchStore(
            storeName,
            imgBlob,
            imgDisplay,
            scaled.mimeType,
            creds,
            opts.signal
          );
          if (uploadedImgName) imageDocNames.push(uploadedImgName);
          uploadedImages++;
        } catch {
          // Skip unreadable image
        }
      }
    }

    syncedSessions++;
    const now = new Date().toISOString();
    record = await upsertTopicNotebook(opts.watchFolder, opts.topicKey, opts.topicLabel, (prev) => ({
      ...prev,
      lastIndexedAt: now,
      indexedSessions: {
        ...prev.indexedSessions,
        [s.session_id]: {
          updatedAt: s.updated_at,
          documentName: docName || `uploaded:${s.session_id}`,
          imageDocNames,
        },
      },
    }));
  }

  return { record, syncedSessions, skippedSessions, uploadedImages };
}

export async function uploadSopToTopicStore(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  file: File;
  onProgress?: (msg: string) => void;
}): Promise<TopicNotebookRecord> {
  const cfg = loadAIConfig();
  const creds = getGeminiCredentials(cfg);
  const record = await ensureTopicFileSearchStore(opts.watchFolder, opts.topicKey, opts.topicLabel, cfg);
  const storeName = record.fileSearchStoreName!;

  opts.onProgress?.(`Đang tải "${opts.file.name}" lên Gemini File Search...`);
  const mime = opts.file.type || inferMimeFromFilename(opts.file.name);
  const docName = await uploadBlobToFileSearchStore(
    storeName,
    opts.file,
    `[SOP] ${opts.file.name}`.slice(0, 120),
    mime,
    creds
  );

  const sop: TopicUploadedSop = {
    id: `sop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    displayName: opts.file.name,
    documentName: docName || '',
    mimeType: mime,
    sizeBytes: opts.file.size,
    uploadedAt: new Date().toISOString(),
  };

  return upsertTopicNotebook(opts.watchFolder, opts.topicKey, opts.topicLabel, (prev) => ({
    ...prev,
    lastIndexedAt: sop.uploadedAt,
    uploadedSops: [sop, ...(prev.uploadedSops || [])],
  }));
}

export async function removeSopFromTopicStore(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sopId: string;
}): Promise<TopicNotebookRecord> {
  const store = await loadTopicNotebooksStore(opts.watchFolder);
  const rec = store.items[opts.topicKey];
  const target = rec?.uploadedSops.find((s) => s.id === opts.sopId);
  if (target?.documentName) {
    try {
      const creds = getGeminiCredentials();
      await deleteFileSearchDocument(target.documentName, creds);
    } catch {
      // Proceed to remove local metadata even if offline
    }
  }
  return upsertTopicNotebook(opts.watchFolder, opts.topicKey, opts.topicLabel, (prev) => ({
    ...prev,
    uploadedSops: (prev.uploadedSops || []).filter((s) => s.id !== opts.sopId),
  }));
}

function inferMimeFromFilename(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}

interface RawInteractionAnnotation {
  type?: string;
  file_name?: string;
  source?: string;
  media_id?: string;
  url?: string;
  title?: string;
}

interface RawInteractionStep {
  type?: string;
  content?: Array<{
    type?: string;
    text?: string;
    annotations?: RawInteractionAnnotation[];
  }>;
}

export interface RawInteractionResponse {
  id?: string;
  status?: string;
  output_text?: string;
  steps?: RawInteractionStep[];
  errors?: Array<{ message?: string }>;
  error?: { message?: string };
}

export function extractTextAndCitationsFromInteraction(raw: RawInteractionResponse): {
  text: string;
  thoughts: string[];
  citations: RAGCitation[];
} {
  const textParts: string[] = [];
  const thoughts: string[] = [];
  const citationMap = new Map<string, RAGCitation>();

  for (const step of raw.steps || []) {
    if (step.type === 'thought') {
      for (const block of step.content || []) {
        if (block.text?.trim()) thoughts.push(block.text.trim());
      }
      continue;
    }
    if (step.type === 'model_output') {
      for (const block of step.content || []) {
        if (block.type === 'thought' && block.text?.trim()) {
          thoughts.push(block.text.trim());
        } else if (block.type === 'text' && block.text) {
          textParts.push(block.text);
        }
        for (const ann of block.annotations || []) {
          if (ann.type === 'file_citation') {
            const title = ann.file_name || ann.source || 'Tài liệu nội bộ';
            const key = `file:${title}:${ann.media_id || ann.source || ''}`;
            if (!citationMap.has(key)) {
              citationMap.set(key, {
                title,
                fileName: ann.file_name,
                source: ann.source,
                mediaId: ann.media_id,
              });
            }
          } else if (ann.type === 'url_citation' && ann.url) {
            const title = ann.title || ann.url;
            const key = `url:${ann.url}`;
            if (!citationMap.has(key)) {
              citationMap.set(key, {
                title,
                source: ann.url,
              });
            }
          }
        }
      }
    }
  }

  const text = textParts.join('').trim() || (raw.output_text || '').trim();
  return {
    text,
    thoughts,
    citations: Array.from(citationMap.values()),
  };
}

function languageInstruction(lang: ReportLanguage): string {
  if (lang === 'en') return 'Respond in clear technical English.';
  if (lang === 'bilingual') return 'Respond bilingually (Vietnamese primary with English engineering terms).';
  return 'Trả lời bằng tiếng Việt kỹ thuật rõ ràng, mạch lạc, có bảng Markdown khi so sánh thông số.';
}

export async function askTopicKnowledgeBase(opts: {
  storeName: string;
  prompt: string;
  previousInteractionId?: string;
  topicLabel: string;
  model?: string;
  language?: ReportLanguage;
}): Promise<{
  interactionId?: string;
  text: string;
  citations: RAGCitation[];
}> {
  const cfg = loadAIConfig();
  const creds = getGeminiCredentials(cfg);
  const lang = opts.language || cfg.reportLanguage || 'vi';
  const model = opts.model || cfg.geminiModel || 'gemini-4-hydrogen';

  const input = opts.previousInteractionId
    ? opts.prompt
    : `[Vai trò: Kỹ sư phân tích dữ liệu hiện trường & R&D cho dự án "${opts.topicLabel}"]\n${languageInstruction(lang)}\nHãy đối chiếu trực tiếp dữ liệu thực tế trong File Search Store (ghi chú, bảng thông số, ảnh, tài liệu SOP). Trích dẫn rõ tên phiên ghi chú, ngày đo, giá trị thông số cụ thể và tài liệu SOP liên quan. Nếu không có dữ liệu trong nguồn, nêu rõ khoảng trống dữ liệu.\n\nCâu hỏi: ${opts.prompt}`;

  const payload = {
    model,
    input,
    ...(opts.previousInteractionId ? { previous_interaction_id: opts.previousInteractionId } : {}),
    tools: [
      {
        type: 'file_search',
        file_search_store_names: [opts.storeName],
      },
    ],
  };

  let raw: RawInteractionResponse;
  if (creds.mode === 'api_key') {
    const ai = createSdkClient(creds.apiKey);
    raw = (await ai.interactions.create(
      payload as Parameters<typeof ai.interactions.create>[0]
    )) as unknown as RawInteractionResponse;
  } else {
    const res = await geminiRestFetch(
      `${GEMINI_BASE_V1BETA}/interactions`,
      creds,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      true
    );
    raw = (await res.json()) as RawInteractionResponse;
  }

  const parsed = extractTextAndCitationsFromInteraction(raw);
  return {
    interactionId: raw.id,
    text: parsed.text || 'Không nhận được nội dung phản hồi từ Gemini.',
    citations: parsed.citations,
  };
}

export async function startDeepResearch(opts: {
  storeName?: string;
  prompt: string;
  topicLabel: string;
  agent?: DeepResearchAgentId;
  collaborativePlanning?: boolean;
  language?: ReportLanguage;
  previousInteractionId?: string;
}): Promise<{ interactionId: string; status: string }> {
  const cfg = loadAIConfig();
  const creds = getGeminiCredentials(cfg);
  const lang = opts.language || cfg.reportLanguage || 'vi';
  const agent = opts.agent || 'deep-research-preview-04-2026';

  const input = opts.previousInteractionId
    ? opts.prompt
    : `Chủ đề/Dự án: "${opts.topicLabel}".\n${languageInstruction(lang)}\nYêu cầu nghiên cứu chuyên sâu dựa trên toàn bộ dữ liệu thực nghiệm trong File Search Store (nếu có) kết hợp kiến thức kỹ thuật & đối chiếu tiêu chuẩn:\n\n${opts.prompt}\n\nĐầu ra yêu cầu cấu trúc rõ ràng: (1) Tóm tắt điều hành, (2) Phân tích dữ liệu & xu hướng theo thời gian (kèm bảng so sánh), (3) Truy nguyên nguyên nhân & đối chiếu SOP/ngưỡng chuẩn, (4) Khuyến nghị hành động cụ thể.`;

  const body: Record<string, unknown> = {
    input,
    agent,
    background: true,
    agent_config: {
      type: 'deep-research',
      thinking_summaries: 'auto',
      ...(opts.collaborativePlanning ? { collaborative_planning: true } : {}),
    },
    ...(opts.previousInteractionId ? { previous_interaction_id: opts.previousInteractionId } : {}),
    ...(opts.storeName
      ? {
          tools: [
            {
              type: 'file_search',
              file_search_store_names: [opts.storeName],
            },
          ],
        }
      : {}),
  };

  let raw: RawInteractionResponse;
  if (creds.mode === 'api_key') {
    const ai = createSdkClient(creds.apiKey);
    raw = (await ai.interactions.create(
      body as Parameters<typeof ai.interactions.create>[0]
    )) as unknown as RawInteractionResponse;
  } else {
    const res = await geminiRestFetch(
      `${GEMINI_BASE_V1BETA}/interactions`,
      creds,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      true
    );
    raw = (await res.json()) as RawInteractionResponse;
  }

  if (!raw.id) {
    throw new Error('Không khởi tạo được tác vụ Deep Research.');
  }
  return {
    interactionId: raw.id,
    status: raw.status || 'in_progress',
  };
}

export async function pollDeepResearchInteraction(interactionId: string): Promise<{
  status: string;
  text: string;
  thoughts: string[];
  citations: RAGCitation[];
  errorMessage?: string;
}> {
  const cfg = loadAIConfig();
  const creds = getGeminiCredentials(cfg);

  let raw: RawInteractionResponse;
  if (creds.mode === 'api_key') {
    const ai = createSdkClient(creds.apiKey);
    raw = (await ai.interactions.get(interactionId)) as unknown as RawInteractionResponse;
  } else {
    const res = await geminiRestFetch(
      `${GEMINI_BASE_V1BETA}/interactions/${encodeURIComponent(interactionId)}`,
      creds,
      {},
      true
    );
    raw = (await res.json()) as RawInteractionResponse;
  }

  const parsed = extractTextAndCitationsFromInteraction(raw);
  const errMsg =
    raw.error?.message ||
    raw.errors?.map((e) => e.message).filter(Boolean).join('; ') ||
    undefined;

  return {
    status: raw.status || 'in_progress',
    text: parsed.text,
    thoughts: parsed.thoughts,
    citations: parsed.citations,
    errorMessage: errMsg,
  };
}

export async function cancelDeepResearchInteraction(interactionId: string): Promise<void> {
  const cfg = loadAIConfig();
  const creds = getGeminiCredentials(cfg);
  try {
    if (creds.mode === 'api_key') {
      const ai = createSdkClient(creds.apiKey);
      await ai.interactions.cancel(interactionId);
    } else {
      await geminiRestFetch(
        `${GEMINI_BASE_V1BETA}/interactions/${encodeURIComponent(interactionId)}/cancel`,
        creds,
        { method: 'POST' },
        true
      );
    }
  } catch {
    // Best-effort cancellation
  }
}
