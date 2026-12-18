import type { LocalSession } from '../types';
import {
  getMobileGeminiApiKey,
  getMobileGeminiModel,
  type RAGCitation,
} from './aiNotebookStore';

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const INTERACTIONS_API_REVISION = '2026-05-20';

function buildFallbackTopicContext(sessions: LocalSession[], maxChars = 24_000): string {
  const sorted = [...sessions].sort((a, b) =>
    (a.created_at || '').localeCompare(b.created_at || '')
  );
  const chunks: string[] = [];
  let total = 0;
  for (const s of sorted) {
    const header = `\n### ${s.title} (${(s.created_at || '').slice(0, 16).replace('T', ' ')})`;
    chunks.push(header);
    total += header.length;
    for (const e of s.entries || []) {
      let line = '';
      if (e.type === 'text_note') {
        line = `\n- [${e.timestamp.slice(0, 16)}] ${e.content}`;
      } else if (e.type === 'table_note') {
        const previewRows = e.rows
          .slice(0, 12)
          .map((r) => r.join(' | '))
          .join('\n  ');
        line = `\n- Bảng "${e.title}":\n  ${previewRows}`;
      } else if (e.type === 'image_note' && e.caption) {
        line = `\n- Ảnh (${e.image_file || e.image_url || 'image'}): ${e.caption}`;
      }
      if (line) {
        if (total + line.length > maxChars) break;
        chunks.push(line);
        total += line.length;
      }
    }
    if (total >= maxChars) break;
  }
  return chunks.join('');
}

interface MobileInteractionResp {
  id?: string;
  output_text?: string;
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
      annotations?: Array<{
        type?: string;
        file_name?: string;
        source?: string;
        media_id?: string;
        url?: string;
        title?: string;
      }>;
    }>;
  }>;
  error?: { message?: string };
}

export async function askMobileGeminiRag(opts: {
  topicLabel: string;
  prompt: string;
  fileSearchStoreName?: string;
  previousInteractionId?: string;
  fallbackSessions: LocalSession[];
}): Promise<{
  interactionId?: string;
  text: string;
  citations: RAGCitation[];
  usedFileSearch: boolean;
}> {
  const apiKey = getMobileGeminiApiKey();
  if (!apiKey) {
    throw new Error('Vui lòng nhập Gemini API Key trong Settings → Gemini AI trước khi hỏi đáp.');
  }
  const model = getMobileGeminiModel();
  const hasStore = Boolean(opts.fileSearchStoreName);

  let input = opts.prompt;
  if (!opts.previousInteractionId) {
    if (hasStore) {
      input = `[Trợ lý phân tích dữ liệu hiện trường cho "${opts.topicLabel}"]\nTrả lời ngắn gọn, rõ ràng bằng tiếng Việt kỹ thuật và trích dẫn rõ nguồn/ngày đo từ FileSearchStore.\n\nCâu hỏi: ${opts.prompt}`;
    } else {
      const ctx = buildFallbackTopicContext(opts.fallbackSessions);
      input = `[Trợ lý phân tích dữ liệu cho "${opts.topicLabel}" — Dữ liệu từ ghi chú trên điện thoại]\nTrả lời bằng tiếng Việt kỹ thuật dựa trên dữ liệu sau:\n${ctx}\n\nCâu hỏi: ${opts.prompt}`;
    }
  }

  const body: Record<string, unknown> = {
    model,
    input,
    ...(opts.previousInteractionId ? { previous_interaction_id: opts.previousInteractionId } : {}),
    ...(hasStore && opts.fileSearchStoreName
      ? {
          tools: [
            {
              type: 'file_search',
              file_search_store_names: [opts.fileSearchStoreName],
            },
          ],
        }
      : {}),
  };

  const res = await fetch(GEMINI_INTERACTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Api-Revision': INTERACTIONS_API_REVISION,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API ${res.status}: ${errText || res.statusText}`);
  }

  const raw = (await res.json()) as MobileInteractionResp;
  const textParts: string[] = [];
  const citationMap = new Map<string, RAGCitation>();

  for (const step of raw.steps || []) {
    if (step.type !== 'model_output') continue;
    for (const block of step.content || []) {
      if (block.type === 'text' && block.text) textParts.push(block.text);
      for (const ann of block.annotations || []) {
        if (ann.type === 'file_citation') {
          const title = ann.file_name || ann.source || 'Tài liệu';
          const key = `file:${title}:${ann.media_id || ''}`;
          if (!citationMap.has(key)) {
            citationMap.set(key, {
              title,
              fileName: ann.file_name,
              source: ann.source,
              mediaId: ann.media_id,
            });
          }
        }
      }
    }
  }

  const text = textParts.join('').trim() || (raw.output_text || '').trim();
  return {
    interactionId: raw.id,
    text: text || 'Không nhận được phản hồi từ Gemini.',
    citations: Array.from(citationMap.values()),
    usedFileSearch: hasStore,
  };
}
