import { invoke } from '@tauri-apps/api/core';
import type { SessionDetail, SessionSummary } from '../types';
import type { LocalSopDocument, SavedDeepAnalysis, TopicNotebookRecord } from '../types/report';
import { downscaleDataUrlForAI } from './aiClient';
import {
  upsertLivingGoogleDoc,
  upsertLivingGoogleSheet,
  upsertLivingMarkdownFile,
} from './driveSyncDesktop';
import { loadLocalSops, loadTopicNotebooksStore, upsertTopicNotebook } from './reportStorage';

export function normalizeTopicKey(topic?: string | null): string {
  const trimmed = (topic || '').trim();
  return trimmed || '__all__';
}

export function getTopicLabel(topicKey: string): string {
  return topicKey === '__all__' ? 'Tất cả ghi chú (All Topics)' : topicKey;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeCsvCell(val: string): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatSessionDetailAsMarkdown(detail: SessionDetail): string {
  const lines: string[] = [];
  const createdStr = detail.created_at ? detail.created_at.slice(0, 16).replace('T', ' ') : '';
  lines.push(`# ${detail.title || detail.session_id}`);
  lines.push(`- Session ID: ${detail.session_id}`);
  lines.push(`- Created: ${createdStr}`);
  lines.push(`- Updated: ${detail.updated_at ? detail.updated_at.slice(0, 16).replace('T', ' ') : ''}`);
  if (detail.topic) lines.push(`- Topic: ${detail.topic}`);
  if (detail.tags?.length) lines.push(`- Tags: ${detail.tags.map((t) => `#${t}`).join(', ')}`);
  lines.push('');

  const sortedEntries = [...(detail.entries || [])].sort((a, b) =>
    (a.timestamp || '').localeCompare(b.timestamp || '')
  );

  for (const entry of sortedEntries) {
    const ts = entry.timestamp ? entry.timestamp.slice(0, 19).replace('T', ' ') : '';
    const author = entry.author ? ` · ${entry.author}` : '';
    if (entry.type === 'text_note') {
      lines.push(`## [${ts}${author}] Ghi chú`);
      lines.push((entry.content || '').trim());
      lines.push('');
    } else if (entry.type === 'table_note') {
      lines.push(`## [${ts}${author}] Bảng dữ liệu: ${entry.title || 'Bảng thông số'}`);
      const rows = entry.rows || [];
      if (rows.length > 0) {
        const colCount = Math.max(...rows.map((r) => r.length), 1);
        const padRow = (r: string[]) =>
          Array.from({ length: colCount }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '));
        lines.push(`| ${padRow(rows[0]).join(' | ')} |`);
        lines.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);
        for (const r of rows.slice(1)) {
          lines.push(`| ${padRow(r).join(' | ')} |`);
        }
      }
      lines.push('');
    } else if (entry.type === 'image_note') {
      lines.push(`## [${ts}${author}] Hình ảnh hiện trường: ${entry.image_file || 'image'}`);
      if (entry.caption?.trim()) {
        lines.push(`Chú thích ảnh: ${entry.caption.trim()}`);
      }
      lines.push('');
    } else if (entry.type === 'video_note') {
      lines.push(`## [${ts}${author}] Video: ${entry.video_file || entry.video_url || 'video'}`);
      if (entry.caption?.trim()) {
        lines.push(`Mô tả video: ${entry.caption.trim()}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

export async function compileTopicLivingHtml(opts: {
  topicLabel: string;
  details: SessionDetail[];
  includeThumbnails?: boolean;
  getImageBase64?: (path: string) => Promise<string | null>;
}): Promise<{ html: string; tableCount: number; imageCount: number; textCount: number }> {
  const sorted = [...opts.details].sort((a, b) =>
    (a.created_at || '').localeCompare(b.created_at || '')
  );

  let tableCount = 0;
  let imageCount = 0;
  let textCount = 0;
  for (const d of sorted) {
    for (const e of d.entries || []) {
      if (e.type === 'table_note') tableCount++;
      else if (e.type === 'image_note') imageCount++;
      else if (e.type === 'text_note') textCount++;
    }
  }

  const dates = sorted
    .map((d) => (d.created_at || '').slice(0, 10))
    .filter(Boolean)
    .sort();
  const dateRange =
    dates.length > 1
      ? `${dates[0]} → ${dates[dates.length - 1]}`
      : dates[0] || new Date().toISOString().slice(0, 10);

  const chunks: string[] = [];
  chunks.push(`<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<title>NoteSync Living Doc — ${escapeHtml(opts.topicLabel)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; line-height: 1.55; max-width: 900px; margin: 0 auto; padding: 24px; }
  h1 { color: #0f172a; border-bottom: 2px solid #f59e0b; padding-bottom: 8px; }
  h2 { color: #1e293b; margin-top: 28px; border-left: 4px solid #2563eb; padding-left: 10px; }
  h3 { color: #334155; margin-top: 16px; }
  .meta { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px 16px; margin-bottom: 20px; font-size: 13px; color: #334155; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0 16px; font-size: 13px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: bold; }
  .note-block { background: #ffffff; border: 1px solid #e2e8f0; padding: 10px 14px; margin: 8px 0; border-radius: 6px; white-space: pre-wrap; }
  .img-caption { background: #fffbeb; border: 1px solid #fde68a; padding: 8px 12px; margin: 8px 0; border-radius: 6px; font-size: 13px; }
  img { max-width: 520px; height: auto; margin-top: 6px; border: 1px solid #e2e8f0; border-radius: 4px; }
</style>
</head>
<body>
<h1>NoteSync Master Living Document: ${escapeHtml(opts.topicLabel)}</h1>
<div class="meta">
  <p><strong>Chủ đề / Dự án:</strong> ${escapeHtml(opts.topicLabel)}</p>
  <p><strong>Khoảng thời gian:</strong> ${escapeHtml(dateRange)} &nbsp;|&nbsp; <strong>Số phiên ghi chú:</strong> ${sorted.length}</p>
  <p><strong>Tổng hợp dữ liệu:</strong> ${textCount} ghi chú văn bản · ${tableCount} bảng thông số · ${imageCount} hình ảnh hiện trường</p>
  <p><strong>Cập nhật lúc:</strong> ${escapeHtml(new Date().toISOString().replace('T', ' ').slice(0, 19))} UTC</p>
</div>
`);

  let embeddedImageBytes = 0;
  const MAX_EMBEDDED_IMAGE_BYTES = 2_200_000;

  for (let i = 0; i < sorted.length; i++) {
    const d = sorted[i];
    const dateStr = (d.created_at || '').slice(0, 16).replace('T', ' ');
    chunks.push(`<h2>${i + 1}. ${escapeHtml(d.title || d.session_id)} (${escapeHtml(dateStr)})</h2>`);
    chunks.push(
      `<p><em>Session ID:</em> ${escapeHtml(d.session_id)}` +
        (d.topic ? ` &nbsp;|&nbsp; <em>Topic:</em> ${escapeHtml(d.topic)}` : '') +
        (d.tags?.length ? ` &nbsp;|&nbsp; <em>Tags:</em> ${escapeHtml(d.tags.map((t) => `#${t}`).join(' '))}` : '') +
        `</p>`
    );

    const entries = [...(d.entries || [])].sort((a, b) =>
      (a.timestamp || '').localeCompare(b.timestamp || '')
    );

    for (const e of entries) {
      const ts = (e.timestamp || '').slice(0, 19).replace('T', ' ');
      const author = e.author ? ` — ${escapeHtml(e.author)}` : '';
      if (e.type === 'text_note') {
        chunks.push(`<h3>Ghi chú [${escapeHtml(ts)}${author}]</h3>`);
        chunks.push(`<div class="note-block">${escapeHtml((e.content || '').trim())}</div>`);
      } else if (e.type === 'table_note') {
        chunks.push(
          `<h3>Bảng: ${escapeHtml(e.title || 'Bảng thông số')} [${escapeHtml(ts)}${author}]</h3>`
        );
        const rows = e.rows || [];
        if (rows.length > 0) {
          chunks.push('<table>');
          rows.forEach((row, rIdx) => {
            chunks.push('<tr>');
            const tag = rIdx === 0 ? 'th' : 'td';
            row.forEach((cell) => {
              chunks.push(`<${tag}>${escapeHtml(cell || '')}</${tag}>`);
            });
            chunks.push('</tr>');
          });
          chunks.push('</table>');
        }
      } else if (e.type === 'image_note') {
        chunks.push(
          `<div class="img-caption"><strong>Ảnh [${escapeHtml(ts)}${author}]:</strong> ${escapeHtml(e.image_file || 'image')}` +
            (e.caption?.trim() ? `<br/><em>Chú thích:</em> ${escapeHtml(e.caption.trim())}` : '')
        );
        if (
          opts.includeThumbnails &&
          opts.getImageBase64 &&
          e.image_path &&
          embeddedImageBytes < MAX_EMBEDDED_IMAGE_BYTES
        ) {
          try {
            const rawDataUrl = await opts.getImageBase64(e.image_path);
            if (!rawDataUrl) continue;
            const thumb = await downscaleDataUrlForAI(rawDataUrl, 640, 0.72);
            if (thumb.base64.length + embeddedImageBytes < MAX_EMBEDDED_IMAGE_BYTES) {
              embeddedImageBytes += thumb.base64.length;
              chunks.push(`<br/><img src="data:${thumb.mimeType};base64,${thumb.base64}" alt="${escapeHtml(e.caption || e.image_file || 'photo')}" />`);
            }
          } catch {
            // Skip thumbnail if local image read fails
          }
        }
        chunks.push('</div>');
      }
    }
  }

  chunks.push('</body></html>');
  return {
    html: chunks.join('\n'),
    tableCount,
    imageCount,
    textCount,
  };
}

export function compileTopicTablesCsv(details: SessionDetail[]): {
  csv: string;
  rowCount: number;
  tableCount: number;
} {
  const sorted = [...details].sort((a, b) =>
    (a.created_at || '').localeCompare(b.created_at || '')
  );

  let maxCols = 0;
  let tableCount = 0;
  const collected: Array<{
    sessionDate: string;
    sessionTitle: string;
    tableTimestamp: string;
    tableTitle: string;
    rowIndex: number;
    cells: string[];
  }> = [];

  for (const d of sorted) {
    const sessionDate = (d.created_at || '').slice(0, 16).replace('T', ' ');
    for (const e of d.entries || []) {
      if (e.type !== 'table_note' || !e.rows?.length) continue;
      tableCount++;
      const ts = (e.timestamp || '').slice(0, 19).replace('T', ' ');
      const title = e.title || 'Bảng thông số';
      e.rows.forEach((row, idx) => {
        if (row.length > maxCols) maxCols = row.length;
        collected.push({
          sessionDate,
          sessionTitle: d.title || d.session_id,
          tableTimestamp: ts,
          tableTitle: title,
          rowIndex: idx + 1,
          cells: row,
        });
      });
    }
  }

  const colHeaders = Array.from({ length: maxCols }, (_, i) => `Col_${i + 1}`);
  const header = ['Session Date', 'Session Title', 'Table Timestamp', 'Table Title', 'Row #', ...colHeaders];
  const lines = [header.map(escapeCsvCell).join(',')];

  for (const item of collected) {
    const padded = Array.from({ length: maxCols }, (_, i) => item.cells[i] ?? '');
    lines.push(
      [
        item.sessionDate,
        item.sessionTitle,
        item.tableTimestamp,
        item.tableTitle,
        String(item.rowIndex),
        ...padded,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return {
    csv: `\uFEFF${lines.join('\r\n')}`,
    rowCount: collected.length,
    tableCount,
  };
}

export function compileTopicFullMarkdown(opts: {
  topicLabel: string;
  details: SessionDetail[];
  localSops?: LocalSopDocument[];
}): string {
  const sorted = [...opts.details].sort((a, b) =>
    (a.created_at || '').localeCompare(b.created_at || '')
  );
  const parts: string[] = [];
  parts.push(`# NoteSync Context: ${opts.topicLabel}`);
  parts.push(`- Cập nhật lúc: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`);
  parts.push(`- Số phiên ghi chú: ${sorted.length}`);
  if (opts.localSops?.length) {
    parts.push(`- Tài liệu SOP nội bộ: ${opts.localSops.length}`);
  }
  parts.push('');

  if (opts.localSops?.length) {
    parts.push('## Tài liệu SOP / Tiêu chuẩn tham chiếu');
    for (const sop of opts.localSops) {
      if (!sop.textContent.trim()) continue;
      parts.push(`### SOP: ${sop.fileName}`);
      parts.push(sop.textContent.trim().slice(0, 8000));
      parts.push('');
    }
  }

  for (const d of sorted) {
    parts.push('---');
    parts.push(formatSessionDetailAsMarkdown(d));
  }
  return parts.join('\n');
}

export async function prepareExternalAiContextBundle(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  revealInFinder?: boolean;
}): Promise<{
  mdPath: string;
  csvPath?: string;
  folderPath: string;
  clipboardText: string;
  sessionCount: number;
  tableCount: number;
  truncatedForClipboard: boolean;
}> {
  const details: SessionDetail[] = [];
  const sortedSummaries = [...opts.sessions].sort((a, b) =>
    (b.updated_at || '').localeCompare(a.updated_at || '')
  );
  for (const s of sortedSummaries) {
    try {
      const d = await invoke<SessionDetail>('load_session_detail', {
        sessionPath: s.session_path,
      });
      details.push(d);
    } catch {
      // Skip unreadable session
    }
  }
  if (details.length === 0) {
    throw new Error('Không có ghi chú nào trong chủ đề này để xuất dữ liệu.');
  }

  const localSops = await loadLocalSops(opts.watchFolder, opts.topicKey);
  const markdownContent = compileTopicFullMarkdown({
    topicLabel: opts.topicLabel,
    details,
    localSops,
  });
  const { csv, tableCount } = compileTopicTablesCsv(details);

  const exported = await invoke<{
    md_path: string;
    csv_path?: string | null;
    folder_path: string;
  }>('export_ai_context_bundle', {
    watchFolder: opts.watchFolder,
    topicLabel: opts.topicLabel,
    markdownContent,
    csvContent: tableCount > 0 ? csv : null,
    revealInFinder: Boolean(opts.revealInFinder),
  });

  const CLIPBOARD_MAX = 36_000;
  const truncatedForClipboard = markdownContent.length > CLIPBOARD_MAX;
  const bodyForClipboard = truncatedForClipboard
    ? `${markdownContent.slice(0, CLIPBOARD_MAX)}\n\n...(Đã cắt bớt để vừa Clipboard. Toàn bộ nội dung đầy đủ nằm ở file: ${exported.md_path})...`
    : markdownContent;

  const clipboardText = [
    `Hãy đóng vai Kỹ sư Phân tích Dữ liệu R&D và phân tích toàn bộ dữ liệu NoteSync dưới đây cho chủ đề "${opts.topicLabel}".`,
    'Yêu cầu đầu ra:',
    '1. Tóm tắt diễn biến chính & điểm bất thường/NG/WARN.',
    '2. So sánh thông số theo từng ngày (kèm bảng Markdown).',
    '3. Đối chiếu với SOP (nếu có) và đề xuất nguyên nhân + bước hành động tiếp theo.',
    '',
    '=== DỮ LIỆU NOTESYNC ===',
    bodyForClipboard,
  ].join('\n');

  return {
    mdPath: exported.md_path,
    csvPath: exported.csv_path || undefined,
    folderPath: exported.folder_path,
    clipboardText,
    sessionCount: details.length,
    tableCount,
    truncatedForClipboard,
  };
}

export async function syncTopicToNotebookLmBridge(opts: {
  watchFolder: string | null;
  topicKey: string;
  topicLabel: string;
  sessions: SessionSummary[];
  includeThumbnails?: boolean;
  openDoc?: boolean;
  getImageBase64?: (path: string) => Promise<string | null>;
  onProgress?: (msg: string) => void;
}): Promise<{
  record: TopicNotebookRecord;
  docUrl: string;
  sheetUrl?: string;
  markdownUrl?: string;
  sessionCount: number;
  tableCount: number;
}> {
  const { watchFolder, topicKey, topicLabel, sessions, onProgress } = opts;
  if (sessions.length === 0) {
    throw new Error('Không có ghi chú nào trong chủ đề này để xuất Living Doc.');
  }

  onProgress?.(`Đang đọc ${sessions.length} ghi chú trong "${topicLabel}"...`);
  const details: SessionDetail[] = [];
  for (const s of sessions) {
    try {
      const d = await invoke<SessionDetail>('load_session_detail', {
        sessionPath: s.session_path,
      });
      details.push(d);
    } catch {
      // Skip unreadable session folder
    }
  }
  if (details.length === 0) {
    throw new Error('Không thể tải nội dung ghi chú từ thư mục làm việc.');
  }

  const store = await loadTopicNotebooksStore(watchFolder);
  const existing = store.items[topicKey];

  onProgress?.('Đang tổng hợp Master Living Document...');
  const { html, tableCount } = await compileTopicLivingHtml({
    topicLabel,
    details,
    includeThumbnails: opts.includeThumbnails,
    getImageBase64: opts.getImageBase64,
  });

  const safeSlug = topicLabel.replace(/[\\/:*?"<>|]/g, '-').trim() || 'All-Topics';
  const docTitle = `NoteSync Living Doc - ${safeSlug}`;
  onProgress?.(
    existing?.livingDocId
      ? 'Đang cập nhật trực tiếp Google Doc hiện có (giữ nguyên ID cho NotebookLM)...'
      : 'Đang tạo Master Living Google Doc trên Google Drive...'
  );
  const docRes = await upsertLivingGoogleDoc({
    existingFileId: existing?.livingDocId,
    title: docTitle,
    htmlContent: html,
    openInExternalBrowser: opts.openDoc,
  });

  let sheetRes: { id: string; webViewLink: string } | undefined;
  const sheetTitle = `NoteSync Data Sheet - ${safeSlug}`;
  if (tableCount > 0) {
    onProgress?.(`Đang tổng hợp ${tableCount} bảng thông số sang Google Sheets...`);
    const { csv } = compileTopicTablesCsv(details);
    sheetRes = await upsertLivingGoogleSheet({
      existingFileId: existing?.livingSheetId,
      title: sheetTitle,
      csvContent: csv,
      openInExternalBrowser: false,
    });
  }

  let mdRes: { id: string; webViewLink: string } | undefined;
  try {
    onProgress?.('Đang cập nhật file Markdown cho ChatGPT / Claude Project...');
    const localSops = await loadLocalSops(watchFolder, topicKey);
    const mdContent = compileTopicFullMarkdown({
      topicLabel,
      details,
      localSops,
    });
    mdRes = await upsertLivingMarkdownFile({
      existingFileId: existing?.livingMarkdownId,
      title: `NoteSync Context - ${safeSlug}.md`,
      markdownContent: mdContent,
      openInExternalBrowser: false,
    });
  } catch {
    // Non-fatal: keep Doc & Sheet success even if Markdown upload fails
  }

  const now = new Date().toISOString();
  const record = await upsertTopicNotebook(watchFolder, topicKey, topicLabel, (prev) => ({
    ...prev,
    livingDocId: docRes.id,
    livingDocUrl: docRes.webViewLink,
    livingDocName: docTitle,
    ...(sheetRes
      ? {
          livingSheetId: sheetRes.id,
          livingSheetUrl: sheetRes.webViewLink,
          livingSheetName: sheetTitle,
        }
      : {}),
    ...(mdRes
      ? {
          livingMarkdownId: mdRes.id,
          livingMarkdownUrl: mdRes.webViewLink,
        }
      : {}),
    lastLivingExportAt: now,
    lastLivingSessionCount: details.length,
  }));

  return {
    record,
    docUrl: docRes.webViewLink,
    sheetUrl: sheetRes?.webViewLink,
    markdownUrl: mdRes?.webViewLink,
    sessionCount: details.length,
    tableCount,
  };
}

function markdownToSimpleHtml(md: string): string {
  const lines = (md || '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      closeList();
      continue;
    }
    const h = /^(#{1,4})\s+(.+)$/.exec(t);
    if (h) {
      closeList();
      const lvl = Math.min(h[1].length + 1, 4);
      out.push(`<h${lvl}>${escapeHtml(h[2])}</h${lvl}>`);
      continue;
    }
    if (/^[-*+]\s+/.test(t)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${escapeHtml(t.replace(/^[-*+]\s+/, ''))}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${escapeHtml(line)}</p>`);
  }
  closeList();
  return out.join('\n');
}

export async function exportAnalysisToGoogleDoc(
  analysis: SavedDeepAnalysis
): Promise<{ id: string; webViewLink: string }> {
  const engineLabel =
    analysis.engine === 'local_ollama'
      ? 'AI Nội bộ (Ollama Offline)'
      : analysis.engine === 'chatgpt'
        ? 'ChatGPT (OpenAI)'
        : analysis.engine === 'meta_muse'
          ? 'Meta Muse AI'
          : analysis.engine === 'claude'
            ? 'Claude (Anthropic)'
            : analysis.engine === 'openai_compatible'
              ? 'OpenAI-Compatible'
              : 'Google Gemini Cloud';
  const citationsHtml =
    analysis.citations.length > 0
      ? `<h3>Nguồn tham chiếu</h3><ul>${analysis.citations
          .map((c) => `<li>${escapeHtml(c.title)}${c.source ? ` (${escapeHtml(c.source)})` : ''}</li>`)
          .join('')}</ul>`
      : '';

  const htmlContent = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="UTF-8" /><title>${escapeHtml(analysis.title)}</title></head>
<body>
<h1>${escapeHtml(analysis.title)}</h1>
<p><strong>Chủ đề:</strong> ${escapeHtml(analysis.topicLabel)} | <strong>Động cơ AI:</strong> ${escapeHtml(engineLabel)} (${escapeHtml(analysis.agentOrModel)}) | <strong>Ngày tạo:</strong> ${escapeHtml(analysis.createdAt.slice(0, 16).replace('T', ' '))}</p>
<p><strong>Câu hỏi / Yêu cầu:</strong> ${escapeHtml(analysis.prompt)}</p>
<hr/>
${markdownToSimpleHtml(analysis.markdown)}
${citationsHtml}
</body>
</html>`;

  return upsertLivingGoogleDoc({
    title: `NoteSync Analysis - ${analysis.title}`.slice(0, 110),
    htmlContent,
    openInExternalBrowser: true,
  });
}
