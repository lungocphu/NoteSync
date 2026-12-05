import { invoke } from '@tauri-apps/api/core';

export const PUBLIC_WEB_SHARE_BASE = 'https://lungocphu.github.io/NoteSync/';

export interface SharedNoteEntry {
  id: string;
  timestamp: string;
  type: 'text_note' | 'image_note' | 'table_note';
  content?: string;
  title?: string;
  rows?: string[][];
  caption?: string;
  imageDataUrl?: string;
}

export interface SharedNotePayload {
  v: 1;
  title: string;
  created_at: string;
  tags: string[];
  entries: SharedNoteEntry[];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function runStreamTransform(
  stream: TransformStream<Uint8Array, Uint8Array>,
  input: Uint8Array,
  timeoutMs = 4500
): Promise<Uint8Array> {
  const work = (async () => {
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const writePromise = (async () => {
      await writer.write(input);
      await writer.close();
    })();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  })();

  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      reject(new Error('Compression timed out'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

export async function compressAndEncodeSharePayload(
  payload: SharedNotePayload
): Promise<string> {
  const json = JSON.stringify(payload);
  const rawBytes = new TextEncoder().encode(json);

  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw') as unknown as TransformStream<
        Uint8Array,
        Uint8Array
      >;
      const compressed = await runStreamTransform(cs, rawBytes);
      return `z:${bytesToBase64Url(compressed)}`;
    } catch {
      // Fallback to raw base64url if deflate-raw is unsupported or fails
    }
  }

  return `r:${bytesToBase64Url(rawBytes)}`;
}

async function fitPayloadForCloud(payload: SharedNotePayload): Promise<SharedNotePayload> {
  const MAX_BYTES = 280_000;
  let current = payload;
  if (JSON.stringify(current).length <= MAX_BYTES) return current;

  const passes: Array<[number, number]> = [
    [420, 0.48],
    [320, 0.38],
    [240, 0.30],
    [180, 0.25],
  ];
  for (const [maxW, q] of passes) {
    const entries = await Promise.all(
      current.entries.map(async (e) => {
        if (e.type !== 'image_note' || !e.imageDataUrl) return e;
        return {
          ...e,
          imageDataUrl: await compressImageDataUrlForShare(e.imageDataUrl, maxW, q),
        };
      })
    );
    current = { ...current, entries };
    if (JSON.stringify(current).length <= MAX_BYTES) return current;
  }
  return current;
}

export async function uploadSharePayloadToCloud(payload: SharedNotePayload): Promise<string> {
  const fitted = await fitPayloadForCloud(payload);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20_000);
  try {
    const body = new URLSearchParams({
      syntax: 'json',
      expiry_days: '30',
      content: JSON.stringify(fitted),
    }).toString();

    const res = await fetch('https://dpaste.com/api/v2/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Không tải lên được cloud (${res.status}).`);
    }
    const pasteUrl = (await res.text()).trim();
    if (!pasteUrl.startsWith('https://dpaste.com/')) {
      throw new Error('Không lấy được URL dữ liệu từ cloud.');
    }
    const rawUrl = pasteUrl.endsWith('.txt') ? pasteUrl : `${pasteUrl}.txt`;
    return `${PUBLIC_WEB_SHARE_BASE}?src=${encodeURIComponent(rawUrl)}`;
  } finally {
    window.clearTimeout(timer);
  }
}

export function extractGistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-f0-9]{16,64}$/i.test(trimmed)) return trimmed;
  const match = trimmed.match(/gist\.github\.com\/(?:[^/]+\/)?([a-f0-9]{16,64})/i);
  return match ? match[1] : null;
}

export async function compressImageDataUrlForShare(
  dataUrl: string,
  maxWidth = 640,
  quality = 0.62
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

export async function shortenShareUrl(longUrl: string): Promise<string> {
  const trimmed = longUrl.trim();
  if (!trimmed) throw new Error('Empty URL');

  try {
    const shortened = await invoke<string>('shorten_url', { url: trimmed });
    if (shortened && (shortened.startsWith('https://') || shortened.startsWith('http://'))) {
      return shortened;
    }
  } catch {
    // Fallback to browser fetch (CORS-enabled clck.ru) if Tauri command fails
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://clck.ru/--', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ url: trimmed }).toString(),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = (await res.text()).trim();
    if (!text.startsWith('https://') && !text.startsWith('http://')) {
      throw new Error('Invalid shortener response');
    }
    return text;
  } finally {
    window.clearTimeout(timer);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildStandaloneShareHtml(payload: SharedNotePayload): string {
  const tagsHtml = (payload.tags || [])
    .map((t) => `<span class="tag">#${escapeHtml(t)}</span>`)
    .join('');

  const entriesHtml = payload.entries
    .map((e) => {
      let body = '';
      if (e.type === 'text_note') {
        body = `<div class="text">${escapeHtml(e.content || '')}</div>`;
      } else if (e.type === 'image_note') {
        const img = e.imageDataUrl ? `<img src="${e.imageDataUrl}" alt="${escapeHtml(e.caption || '')}" />` : '';
        const cap = e.caption ? `<div class="caption">${escapeHtml(e.caption)}</div>` : '';
        body = `${img}${cap}`;
      } else if (e.type === 'table_note' && e.rows) {
        const rows = e.rows
          .map(
            (r, idx) =>
              `<tr>${r
                .map((c) => (idx === 0 ? `<th>${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`))
                .join('')}</tr>`
          )
          .join('');
        const title = e.title ? `<div class="table-title">${escapeHtml(e.title)}</div>` : '';
        body = `${title}<div class="table-wrap"><table>${rows}</table></div>`;
      }
      return `<section class="card"><div class="ts">${escapeHtml(e.timestamp)}</div>${body}</section>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(payload.title || 'Shared Note')} — NoteSync</title>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; }
  .wrap { max-width: 820px; margin: 24px auto; padding: 0 16px; }
  .header { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 20px; margin-bottom: 16px; }
  .header h1 { margin: 0 0 8px; font-size: 22px; }
  .meta { font-size: 12px; color: #64748b; }
  .tags { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; }
  .tag { background: #fef3c7; color: #92400e; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; margin-bottom: 12px; }
  .ts { background: #f8fafc; border-bottom: 1px solid #f1f5f9; padding: 6px 14px; font-size: 11px; font-weight: 600; color: #64748b; }
  .text { padding: 14px; font-size: 14px; line-height: 1.6; white-space: pre-wrap; }
  .card img { display: block; max-width: 100%; height: auto; margin: 0 auto; background: #f1f5f9; }
  .caption { padding: 10px 14px; font-size: 13px; color: #334155; }
  .table-title { padding: 10px 14px 4px; font-size: 13px; font-weight: 700; }
  .table-wrap { overflow-x: auto; padding: 8px 14px 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: 700; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>${escapeHtml(payload.title || 'Shared Note')}</h1>
      <div class="meta">${escapeHtml(payload.created_at || '')} • ${payload.entries.length} items</div>
      ${tagsHtml ? `<div class="tags">${tagsHtml}</div>` : ''}
    </div>
    ${entriesHtml}
  </div>
</body>
</html>`;
}
