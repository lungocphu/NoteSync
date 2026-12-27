import { invoke } from '@tauri-apps/api/core';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type { SessionDetail, SessionSummary } from '../types';
import type {
  AIProviderType,
  AnalystChatMessage,
  LocalSopDocument,
  RAGCitation,
  ReportLanguage,
} from '../types/report';
import {
  type AIInputPart,
  callChatAI,
  downscaleDataUrlForAI,
} from './aiClient';
import { callLocalOllamaChat, ensureOllamaRunning, pickBestLocalModel } from './localOllamaService';
import { formatSessionDetailAsMarkdown } from './notebookLmBridge';
import { loadLocalSops } from './reportStorage';

function tokenizeVietnameseAndEnglish(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^a-z0-9\p{L}_-]+/u)
    .filter((w) => w.length >= 2);
}

function scoreTextRelevance(text: string, queryTokens: string[], recencyBoost: number): number {
  if (queryTokens.length === 0) return recencyBoost;
  const lower = text.toLowerCase();
  let hits = 0;
  for (const tok of queryTokens) {
    if (lower.includes(tok)) hits += 1;
  }
  return hits * 3 + recencyBoost;
}

export async function extractTextFromLocalSopFile(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  if (
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.csv') ||
    lower.endsWith('.json')
  ) {
    return (await file.text()).trim();
  }

  if (lower.endsWith('.docx')) {
    const ab = await file.arrayBuffer();
    const res = await mammoth.extractRawText({ arrayBuffer: ab });
    return (res.value || '').trim();
  }

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const ab = await file.arrayBuffer();
    const wb = XLSX.read(ab, { type: 'array' });
    const sheets: string[] = [];
    for (const name of wb.SheetNames.slice(0, 6)) {
      const ws = wb.Sheets[name];
      const csv = XLSX.utils.sheet_to_csv(ws);
      if (csv.trim()) {
        sheets.push(`### Sheet: ${name}\n${csv.trim()}`);
      }
    }
    return sheets.join('\n\n');
  }

  if (lower.endsWith('.pdf')) {
    // Best-effort lightweight ASCII/UTF-8 text extraction for local PDFs without external binary
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = new TextDecoder('latin1').decode(bytes);
    const printableRuns = decoded.match(/[A-Za-z0-9\s.,:;/%()+\-_=<>]{20,}/g) || [];
    const cleaned = printableRuns
      .filter((r) => !/^(obj|endobj|stream|endstream|xref|trailer)/i.test(r.trim()))
      .slice(0, 120)
      .join('\n')
      .trim();
    if (cleaned.length >= 120) {
      return cleaned.slice(0, 18000);
    }
    return `[Tài liệu PDF scan hoặc nén phức tạp: "${file.name}". Nếu cần AI đọc toàn văn PDF & hình ảnh trong PDF này, hãy bấm "Đẩy chủ đề lên Gemini Cloud".]`;
  }

  return `[Tài liệu đính kèm "${file.name}" (${file.type || 'unknown'}).]`;
}

export async function buildLocalTopicContext(opts: {
  watchFolder: string | null;
  topicKey: string;
  sessions: SessionSummary[];
  question: string;
  maxChars?: number;
}): Promise<{
  contextText: string;
  citations: RAGCitation[];
  totalSessions: number;
  sopCount: number;
}> {
  const maxChars = opts.maxChars ?? 26_000;
  const queryTokens = tokenizeVietnameseAndEnglish(opts.question);
  const sorted = [...opts.sessions].sort((a, b) =>
    (b.updated_at || '').localeCompare(a.updated_at || '')
  );

  const loadedSessions: Array<{
    summary: SessionSummary;
    markdown: string;
    score: number;
  }> = [];

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    try {
      const detail = await invoke<SessionDetail>('load_session_detail', {
        sessionPath: s.session_path,
      });
      const md = formatSessionDetailAsMarkdown(detail);
      const recencyBoost = Math.max(0, 1 - i / Math.max(sorted.length, 1));
      loadedSessions.push({
        summary: s,
        markdown: md,
        score: scoreTextRelevance(md, queryTokens, recencyBoost),
      });
    } catch {
      // Skip unreadable session
    }
  }

  loadedSessions.sort((a, b) => b.score - a.score);

  const localSops: LocalSopDocument[] = await loadLocalSops(opts.watchFolder, opts.topicKey);
  const scoredSops = localSops
    .map((sop) => ({
      sop,
      score: scoreTextRelevance(sop.textContent, queryTokens, 1.5),
    }))
    .sort((a, b) => b.score - a.score);

  const parts: string[] = [];
  const citations: RAGCitation[] = [];
  let remaining = maxChars;

  // Include SOP excerpts first (up to 35% of budget)
  const sopBudget = Math.floor(maxChars * 0.35);
  let usedSopBudget = 0;
  for (const { sop } of scoredSops) {
    if (!sop.textContent.trim() || usedSopBudget >= sopBudget) continue;
    const excerpt = sop.textContent.slice(0, Math.min(4000, sopBudget - usedSopBudget));
    const block = `\n[TÀI LIỆU SOP NỘI BỘ: ${sop.fileName}]\n${excerpt}\n`;
    parts.push(block);
    usedSopBudget += block.length;
    remaining -= block.length;
    citations.push({ title: `[SOP] ${sop.fileName}`, source: 'Local SOP' });
  }

  // Pack highest-scoring sessions into remaining budget
  for (const item of loadedSessions) {
    if (remaining <= 400) break;
    const snippet =
      item.markdown.length <= remaining
        ? item.markdown
        : `${item.markdown.slice(0, remaining - 40)}\n...(cắt bớt)...`;
    const dateTag = (item.summary.created_at || '').slice(0, 10);
    const block = `\n---\n[PHIÊN GHI CHÚ: ${item.summary.title} · ${dateTag}]\n${snippet}\n`;
    parts.push(block);
    remaining -= block.length;
    citations.push({
      title: `${item.summary.title} (${dateTag || 'local'})`,
      source: item.summary.folder_name,
    });
  }

  return {
    contextText: parts.join('\n'),
    citations,
    totalSessions: loadedSessions.length,
    sopCount: localSops.length,
  };
}

function getLocalLanguageRule(lang: ReportLanguage): string {
  if (lang === 'en') return 'Respond clearly in technical English with Markdown tables where helpful.';
  if (lang === 'bilingual') return 'Trả lời song ngữ Việt/Anh kỹ thuật rõ ràng, có bảng Markdown khi so sánh.';
  return 'Trả lời bằng tiếng Việt kỹ thuật rõ ràng, súc tích, có bảng Markdown khi so sánh thông số.';
}

export async function askLocalOllamaAnalyst(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  prompt: string;
  history: AnalystChatMessage[];
  baseUrl?: string;
  model?: string;
  language?: ReportLanguage;
}): Promise<{ text: string; citations: RAGCitation[]; modelUsed: string }> {
  const health = await ensureOllamaRunning(opts.baseUrl);
  const modelUsed = opts.model?.trim() || pickBestLocalModel(health.models);

  const ctx = await buildLocalTopicContext({
    watchFolder: opts.watchFolder,
    topicKey: opts.topicKey,
    sessions: opts.sessions,
    question: opts.prompt,
  });

  if (ctx.totalSessions === 0 && ctx.sopCount === 0) {
    throw new Error('Không có ghi chú hoặc tài liệu SOP cục bộ nào trong chủ đề này.');
  }

  const lang = opts.language || 'vi';
  const systemPrompt = [
    `Bạn là Kỹ sư Phân tích Dữ liệu Nội bộ chạy 100% offline trên máy Mac cho dự án "${opts.topicLabel}".`,
    getLocalLanguageRule(lang),
    'Chỉ dựa trên dữ liệu thực tế từ các phiên ghi chú, bảng thông số và SOP nội bộ được cung cấp.',
    'Luôn trích dẫn tên phiên ghi chú, ngày đo, giá trị đo cụ thể hoặc tên tài liệu SOP. Nếu thiếu dữ liệu, nêu rõ điểm chưa có dữ liệu.',
  ].join('\n');

  const recentHistory = opts.history.slice(-6).map((m) => ({
    role: m.role,
    content: m.text,
  }));

  const userMessage = `DỮ LIỆU NỘI BỘ CHỦ ĐỀ "${opts.topicLabel}" (${ctx.totalSessions} phiên, ${ctx.sopCount} SOP):\n${ctx.contextText}\n\n---\nCÂU HỎI: ${opts.prompt}`;

  const res = await callLocalOllamaChat({
    baseUrl: opts.baseUrl,
    model: modelUsed,
    temperature: 0.25,
    messages: [
      { role: 'system', content: systemPrompt },
      ...recentHistory,
      { role: 'user', content: userMessage },
    ],
  });

  return {
    text: res.content,
    citations: ctx.citations,
    modelUsed,
  };
}

export async function runLocalDeepSynthesis(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  prompt: string;
  baseUrl?: string;
  model?: string;
  language?: ReportLanguage;
  onProgress?: (msg: string) => void;
}): Promise<{ markdown: string; citations: RAGCitation[]; modelUsed: string }> {
  const health = await ensureOllamaRunning(opts.baseUrl);
  const modelUsed = opts.model?.trim() || pickBestLocalModel(health.models);
  const lang = opts.language || 'vi';

  opts.onProgress?.('Bước 1/2 · Đang quét toàn bộ ghi chú, bảng thông số & SOP cục bộ...');
  const ctx = await buildLocalTopicContext({
    watchFolder: opts.watchFolder,
    topicKey: opts.topicKey,
    sessions: opts.sessions,
    question: opts.prompt,
    maxChars: 30_000,
  });

  if (ctx.totalSessions === 0 && ctx.sopCount === 0) {
    throw new Error('Không có ghi chú hoặc tài liệu SOP cục bộ nào để tổng hợp.');
  }

  const stage1Res = await callLocalOllamaChat({
    baseUrl: opts.baseUrl,
    model: modelUsed,
    temperature: 0.15,
    messages: [
      {
        role: 'system',
        content: `Bạn là hệ thống trích xuất dữ liệu kỹ thuật. ${getLocalLanguageRule(lang)}`,
      },
      {
        role: 'user',
        content: `Hãy đọc dữ liệu dưới đây và trích xuất có hệ thống theo mốc thời gian: (a) các bảng/thông số quan trọng và biến thiên qua từng ngày, (b) mọi lỗi NG/WARN hoặc bất thường quan sát được, (c) điểm đối chiếu với SOP nội bộ.\n\nYÊU CẦU NGHIÊN CỨU: ${opts.prompt}\n\nDỮ LIỆU:\n${ctx.contextText}`,
      },
    ],
  });

  opts.onProgress?.(`Bước 2/2 · ${modelUsed} đang tổng hợp báo cáo chuyên sâu nội bộ...`);
  const stage2Res = await callLocalOllamaChat({
    baseUrl: opts.baseUrl,
    model: modelUsed,
    temperature: 0.25,
    messages: [
      {
        role: 'system',
        content: `Bạn là Chuyên gia R&D phân tích dữ liệu thử nghiệm chạy cục bộ 100% trên máy Mac. ${getLocalLanguageRule(lang)} Trình bày báo cáo Markdown chuyên nghiệp gồm 4 phần: ## 1. Tóm tắt điều hành, ## 2. Xu hướng thông số & Bảng so sánh đa ngày, ## 3. Truy nguyên nguyên nhân & Đối chiếu SOP, ## 4. Khuyến nghị hành động tiếp theo.`,
      },
      {
        role: 'user',
        content: `Chủ đề: "${opts.topicLabel}"\nCâu hỏi nghiên cứu: ${opts.prompt}\n\nBẢN TRÍCH XUẤT BƯỚC 1:\n${stage1Res.content}\n\nHãy viết báo cáo tổng hợp chuyên sâu hoàn chỉnh với số liệu và trích dẫn ngày/phiên rõ ràng.`,
      },
    ],
  });

  return {
    markdown: stage2Res.content,
    citations: ctx.citations,
    modelUsed,
  };
}

async function collectRecentTopicImageParts(opts: {
  sessions: SessionSummary[];
  getImageBase64?: (path: string) => Promise<string | null>;
  maxImages?: number;
}): Promise<AIInputPart[]> {
  if (!opts.getImageBase64) return [];
  const limit = opts.maxImages ?? 6;
  const sorted = [...opts.sessions].sort((a, b) =>
    (b.updated_at || '').localeCompare(a.updated_at || '')
  );

  const imageParts: AIInputPart[] = [];
  for (const s of sorted) {
    if (imageParts.length >= limit) break;
    try {
      const detail = await invoke<SessionDetail>('load_session_detail', {
        sessionPath: s.session_path,
      });
      const imgEntries = (detail.entries || []).filter(
        (e) => e.type === 'image_note' && Boolean(e.image_path)
      );
      for (const e of imgEntries.reverse()) {
        if (imageParts.length >= limit) break;
        const raw = await opts.getImageBase64(e.image_path!);
        if (!raw) continue;
        const scaled = await downscaleDataUrlForAI(raw, 1024, 0.78);
        const cap = e.caption?.trim() ? ` — Chú thích: ${e.caption.trim()}` : '';
        imageParts.push({
          type: 'text',
          text: `[Ảnh hiện trường từ "${s.title}" (${(e.timestamp || '').slice(0, 16)})${cap}]`,
        });
        imageParts.push({
          type: 'image',
          base64: scaled.base64,
          mimeType: scaled.mimeType,
        });
      }
    } catch {
      // Skip unreadable session/image
    }
  }
  return imageParts;
}

export type ExternalAnalystProvider = 'openai' | 'meta_muse' | 'claude' | 'openai_compatible';

function externalProviderLabel(p: ExternalAnalystProvider): string {
  switch (p) {
    case 'openai':
      return 'ChatGPT (OpenAI)';
    case 'meta_muse':
      return 'Meta Muse AI';
    case 'claude':
      return 'Claude (Anthropic)';
    default:
      return 'OpenAI-Compatible';
  }
}

export async function askExternalProviderAnalyst(opts: {
  provider: ExternalAnalystProvider;
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  prompt: string;
  history: AnalystChatMessage[];
  includeImages?: boolean;
  getImageBase64?: (path: string) => Promise<string | null>;
  language?: ReportLanguage;
}): Promise<{
  text: string;
  citations: RAGCitation[];
  modelUsed: string;
  providerUsed: AIProviderType;
}> {
  const ctx = await buildLocalTopicContext({
    watchFolder: opts.watchFolder,
    topicKey: opts.topicKey,
    sessions: opts.sessions,
    question: opts.prompt,
    maxChars: 60_000,
  });

  if (ctx.totalSessions === 0 && ctx.sopCount === 0) {
    throw new Error('Không có ghi chú hoặc tài liệu SOP cục bộ nào trong chủ đề này.');
  }

  const imageParts = opts.includeImages
    ? await collectRecentTopicImageParts({
        sessions: opts.sessions,
        getImageBase64: opts.getImageBase64,
        maxImages: 6,
      })
    : [];

  const lang = opts.language || 'vi';
  const systemPrompt = [
    `Bạn là Kỹ sư Phân tích Dữ liệu R&D sử dụng ${externalProviderLabel(opts.provider)}, đang truy cập trực tiếp dữ liệu NoteSync cho chủ đề "${opts.topicLabel}".`,
    getLocalLanguageRule(lang),
    'Chỉ dựa trên dữ liệu thực tế từ các phiên ghi chú, bảng thông số, ảnh hiện trường (nếu có) và SOP được cung cấp.',
    'Luôn trích dẫn tên phiên ghi chú, ngày đo, giá trị đo cụ thể hoặc tên tài liệu SOP. Nếu thiếu dữ liệu, nêu rõ điểm chưa có dữ liệu.',
  ].join('\n');

  const recentHistory = opts.history.slice(-8).map((m) => ({
    role: m.role,
    content: m.text,
  }));

  const userParts: AIInputPart[] = [
    {
      type: 'text',
      text: `DỮ LIỆU NOTESYNC CHỦ ĐỀ "${opts.topicLabel}" (${ctx.totalSessions} phiên, ${ctx.sopCount} SOP):\n${ctx.contextText}\n\n---\nCÂU HỎI: ${opts.prompt}`,
    },
    ...imageParts,
  ];

  const res = await callChatAI({
    providerOverride: opts.provider,
    systemPrompt,
    temperature: 0.25,
    maxTokens: 4096,
    messages: [
      ...recentHistory,
      {
        role: 'user',
        content: imageParts.length > 0 ? userParts : userParts[0].type === 'text' ? userParts[0].text : opts.prompt,
      },
    ],
  });

  return {
    text: res.text,
    citations: ctx.citations,
    modelUsed: res.modelUsed,
    providerUsed: res.providerUsed,
  };
}

export async function runExternalProviderDeepSynthesis(opts: {
  provider: ExternalAnalystProvider;
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  prompt: string;
  includeImages?: boolean;
  getImageBase64?: (path: string) => Promise<string | null>;
  language?: ReportLanguage;
  onProgress?: (msg: string) => void;
}): Promise<{
  markdown: string;
  citations: RAGCitation[];
  modelUsed: string;
  providerUsed: AIProviderType;
}> {
  const label = externalProviderLabel(opts.provider);
  const lang = opts.language || 'vi';
  opts.onProgress?.('Đang đọc ghi chú, bảng thông số & SOP cục bộ...');

  const ctx = await buildLocalTopicContext({
    watchFolder: opts.watchFolder,
    topicKey: opts.topicKey,
    sessions: opts.sessions,
    question: opts.prompt,
    maxChars: 60_000,
  });

  if (ctx.totalSessions === 0 && ctx.sopCount === 0) {
    throw new Error('Không có ghi chú hoặc tài liệu SOP cục bộ nào để tổng hợp.');
  }

  const imageParts = opts.includeImages
    ? await collectRecentTopicImageParts({
        sessions: opts.sessions,
        getImageBase64: opts.getImageBase64,
        maxImages: 6,
      })
    : [];

  opts.onProgress?.(
    `${label} đang phân tích ${ctx.totalSessions} phiên ghi chú${
      imageParts.length > 0 ? ` + ${Math.floor(imageParts.length / 2)} ảnh hiện trường` : ''
    }...`
  );

  const systemPrompt = [
    `Bạn là Chuyên gia R&D phân tích dữ liệu thử nghiệm sử dụng ${label}.`,
    getLocalLanguageRule(lang),
    'Trình bày báo cáo Markdown chuyên nghiệp gồm 4 phần rõ ràng: ## 1. Tóm tắt điều hành, ## 2. Xu hướng thông số & Bảng so sánh đa ngày, ## 3. Truy nguyên nguyên nhân & Đối chiếu SOP (kết hợp quan sát từ ảnh nếu có), ## 4. Khuyến nghị hành động tiếp theo.',
    'Luôn trích dẫn tên phiên ghi chú, ngày đo, giá trị cụ thể và tài liệu SOP.',
  ].join('\n');

  const userParts: AIInputPart[] = [
    {
      type: 'text',
      text: `Chủ đề: "${opts.topicLabel}" (${ctx.totalSessions} phiên, ${ctx.sopCount} SOP)\nYÊU CẦU NGHIÊN CỨU: ${opts.prompt}\n\nDỮ LIỆU NOTESYNC:\n${ctx.contextText}`,
    },
    ...imageParts,
  ];

  const res = await callChatAI({
    providerOverride: opts.provider,
    systemPrompt,
    temperature: 0.25,
    maxTokens: 6144,
    messages: [{ role: 'user', content: userParts }],
  });

  return {
    markdown: res.text,
    citations: ctx.citations,
    modelUsed: res.modelUsed,
    providerUsed: res.providerUsed,
  };
}
