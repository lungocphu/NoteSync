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

export async function compressAndEncodeSharePayload(
  payload: SharedNotePayload
): Promise<string> {
  const json = JSON.stringify(payload);
  const rawBytes = new TextEncoder().encode(json);

  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const compressedStream = new Blob([rawBytes]).stream().pipeThrough(cs);
      const compressed = new Uint8Array(await new Response(compressedStream).arrayBuffer());
      return `z:${bytesToBase64Url(compressed)}`;
    } catch {
      // Fallback to raw base64url if deflate-raw is unsupported or fails
    }
  }

  return `r:${bytesToBase64Url(rawBytes)}`;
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
