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

function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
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
      reject(new Error('Giải nén dữ liệu quá thời gian (link có thể bị cắt bớt).'));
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

export async function decodeAndDecompressSharePayload(
  encoded: string
): Promise<SharedNotePayload> {
  const trimmed = decodeURIComponent(encoded.trim());
  const isCompressed = trimmed.startsWith('z:');
  const body = trimmed.startsWith('z:') || trimmed.startsWith('r:') ? trimmed.slice(2) : trimmed;
  if (!body) {
    throw new Error('Link chia sẻ trống hoặc không hợp lệ.');
  }
  const bytes = base64UrlToBytes(body);

  let jsonText: string;
  if (isCompressed) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Trình duyệt hiện tại không hỗ trợ giải nén dữ liệu chia sẻ.');
    }
    const ds = new DecompressionStream('deflate-raw') as unknown as TransformStream<
      Uint8Array,
      Uint8Array
    >;
    const decompressed = await runStreamTransform(ds, bytes);
    jsonText = new TextDecoder().decode(decompressed);
  } else {
    jsonText = new TextDecoder().decode(bytes);
  }

  const parsed = JSON.parse(jsonText) as SharedNotePayload;
  if (!parsed || !Array.isArray(parsed.entries)) {
    throw new Error('Dữ liệu chia sẻ không hợp lệ.');
  }
  return parsed;
}

export function extractGistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-f0-9]{16,64}$/i.test(trimmed)) return trimmed;
  const match = trimmed.match(/gist\.github\.com\/(?:[^/]+\/)?([a-f0-9]{16,64})/i);
  return match ? match[1] : null;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchSharedPayloadFromSource(opts: {
  gist?: string | null;
  src?: string | null;
}): Promise<SharedNotePayload> {
  if (opts.gist) {
    const res = await fetchWithTimeout(
      `https://api.github.com/gists/${encodeURIComponent(opts.gist)}`
    );
    if (!res.ok) throw new Error(`Không tải được Gist (${res.status}).`);
    const data = (await res.json()) as {
      files?: Record<string, { content?: string; raw_url?: string }>;
    };
    const files = Object.values(data.files || {});
    const target = files.find((f) => f.content) || files[0];
    if (!target) throw new Error('Gist không có file dữ liệu.');
    const rawText =
      target.content || (target.raw_url ? await (await fetchWithTimeout(target.raw_url)).text() : '');
    const parsed = JSON.parse(rawText) as SharedNotePayload;
    if (!parsed || !Array.isArray(parsed.entries)) {
      throw new Error('File JSON trong Gist không đúng định dạng NoteSync.');
    }
    return parsed;
  }

  if (opts.src) {
    const res = await fetchWithTimeout(opts.src);
    if (!res.ok) throw new Error(`Không tải được dữ liệu (${res.status}).`);
    const parsed = (await res.json()) as SharedNotePayload;
    if (!parsed || !Array.isArray(parsed.entries)) {
      throw new Error('File JSON không đúng định dạng NoteSync.');
    }
    return parsed;
  }

  throw new Error('Thiếu nguồn dữ liệu chia sẻ.');
}

function compressDataUrl(dataUrl: string, maxWidth: number, quality: number): Promise<string> {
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
        return { ...e, imageDataUrl: await compressDataUrl(e.imageDataUrl, maxW, q) };
      })
    );
    current = { ...current, entries };
    if (JSON.stringify(current).length <= MAX_BYTES) return current;
  }
  return current;
}

export async function uploadSharePayloadToCloud(payload: SharedNotePayload): Promise<string> {
  const fitted = await fitPayloadForCloud(payload);
  const body = new URLSearchParams({
    syntax: 'json',
    expiry_days: '30',
    content: JSON.stringify(fitted),
  }).toString();

  const res = await fetchWithTimeout(
    'https://dpaste.com/api/v2/',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    },
    20_000
  );
  if (!res.ok) {
    throw new Error(`Không tải lên được cloud (${res.status}).`);
  }
  const pasteUrl = (await res.text()).trim();
  if (!pasteUrl.startsWith('https://dpaste.com/')) {
    throw new Error('Không lấy được URL dữ liệu từ cloud.');
  }
  const rawUrl = pasteUrl.endsWith('.txt') ? pasteUrl : `${pasteUrl}.txt`;
  return `${PUBLIC_WEB_SHARE_BASE}?src=${encodeURIComponent(rawUrl)}`;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(blob);
  });
}

export async function compressImageBlobForShare(
  blob: Blob,
  maxWidth = 640,
  quality = 0.62
): Promise<string> {
  const dataUrl = await blobToDataUrl(blob);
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
