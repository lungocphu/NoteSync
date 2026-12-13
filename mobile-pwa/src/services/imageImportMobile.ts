import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import {
  hasStoredGoogleAuth,
  hasValidAccessToken,
  requestGoogleAccessToken,
} from './driveSync';
import { extractDriveFileId } from './videoLinkService';

interface NativeVideoResolverImagePlugin {
  fetchImage(opts: { url: string; bearerToken?: string | null }): Promise<{
    dataUrl: string;
  }>;
}

const VideoResolver = registerPlugin<NativeVideoResolverImagePlugin>('VideoResolver');

export interface MobileImportedImageResult {
  blob: Blob;
  sourceLabel: string;
}

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|heif|tiff?|bmp|avif|jp2)$/i;

export function isImageFileLikeMobile(file: { name?: string; type?: string }): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  if (file.name && IMAGE_FILE_EXT_RE.test(file.name)) return true;
  return false;
}

export function isGooglePhotosUrlMobile(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  return (
    lower.includes('photos.app.goo.gl') ||
    lower.includes('photos.google.com') ||
    lower.startsWith('https://lh3.googleusercontent.com/') ||
    lower.startsWith('http://lh3.googleusercontent.com/')
  );
}

export function isGoogleDriveUrlMobile(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  return lower.includes('drive.google.com') || lower.includes('docs.google.com');
}

export function dataUrlToBlobMobile(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Data URL ảnh không hợp lệ.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;]+);/i.exec(header);
  const mimeType = mimeMatch?.[1] || 'image/png';
  if (!/;base64/i.test(header)) {
    return new Blob([decodeURIComponent(body)], { type: mimeType });
  }
  const bin = atob(body.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function base64ToBlobMobile(base64Str: string, mimeType: string): Blob {
  const trimmed = base64Str.trim();
  if (trimmed.startsWith('data:')) {
    return dataUrlToBlobMobile(trimmed);
  }
  const bin = atob(trimmed);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'image/jpeg' });
}

function stripLh3SizeSuffix(url: string): string {
  const noQuery = url.split('?')[0];
  const lastSlash = noQuery.lastIndexOf('/');
  if (lastSlash >= 0) {
    const eqIdx = noQuery.indexOf('=', lastSlash);
    if (eqIdx >= 0) return noQuery.slice(0, eqIdx);
  }
  return noQuery;
}

function unescapeHtmlUrl(raw: string): string {
  return raw
    .replace(/\\u003d/gi, '=')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractMetaImageFromHtml(html: string, prop: string): string | null {
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`,
    'i'
  );
  const m1 = re1.exec(html);
  if (m1?.[1]) return unescapeHtmlUrl(m1[1].trim());

  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`,
    'i'
  );
  const m2 = re2.exec(html);
  if (m2?.[1]) return unescapeHtmlUrl(m2[1].trim());
  return null;
}

function findGooglePhotosImageInHtml(html: string): string | null {
  const og = extractMetaImageFromHtml(html, 'og:image');
  const isValid = (u: string) =>
    !u.includes('/ogw/') && !u.includes('/a/') && !u.includes('favicon');
  if (og && isValid(og) && og.includes('googleusercontent.com/')) {
    return og;
  }
  const lh3Matches = html.match(/https:\/\/lh3\.googleusercontent\.com\/[^"'<>\s)]+/g) || [];
  for (const raw of lh3Matches) {
    const clean = unescapeHtmlUrl(raw).replace(/\\+$/, '');
    if (clean.includes('/pw/') && isValid(clean)) {
      return clean;
    }
  }
  if (og && isValid(og)) return og;
  return null;
}

function headerValue(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return '';
}

async function fetchImageIosCapacitorHttp(
  url: string,
  bearerToken?: string | null
): Promise<Blob> {
  const tryDownloadBlob = async (targetUrl: string, token?: string | null): Promise<Blob | null> => {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await CapacitorHttp.get({
      url: targetUrl,
      headers,
      responseType: 'blob',
      connectTimeout: 15000,
      readTimeout: 20000,
    });
    if (res.status < 200 || res.status >= 300 || typeof res.data !== 'string' || !res.data) {
      return null;
    }
    const ctype = headerValue(res.headers, 'content-type').toLowerCase();
    if (ctype.includes('text/html') || ctype.includes('application/json')) {
      return null;
    }
    const mime = ctype.startsWith('image/') ? ctype.split(';')[0].trim() : 'image/jpeg';
    return base64ToBlobMobile(res.data, mime);
  };

  const lower = url.toLowerCase();

  if (lower.includes('drive.google.com') || lower.includes('docs.google.com')) {
    const fileId = extractDriveFileId(url);
    if (fileId) {
      if (bearerToken) {
        const b = await tryDownloadBlob(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
          bearerToken
        );
        if (b) return b;
      }
      for (const cand of [
        `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`,
        `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w2048`,
      ]) {
        const b = await tryDownloadBlob(cand);
        if (b) return b;
      }
      throw new Error('Không tải được ảnh từ link Google Drive này.');
    }
  }

  if (
    lower.startsWith('https://lh3.googleusercontent.com/') ||
    lower.startsWith('http://lh3.googleusercontent.com/')
  ) {
    const base = stripLh3SizeSuffix(url);
    for (const cand of [`${base}=w2048`, url]) {
      const b = await tryDownloadBlob(cand);
      if (b) return b;
    }
    throw new Error('Không tải được ảnh từ Google Photos CDN.');
  }

  if (lower.includes('photos.app.goo.gl') || lower.includes('photos.google.com')) {
    const pageRes = await CapacitorHttp.get({
      url,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; WhatsApp/2.0)',
        'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
      },
      responseType: 'text',
      connectTimeout: 15000,
      readTimeout: 20000,
    });
    const html = typeof pageRes.data === 'string' ? pageRes.data : '';
    const photoUrl = findGooglePhotosImageInHtml(html);
    if (!photoUrl) {
      throw new Error(
        'Ảnh Google Photos này đang ở chế độ riêng tư hoặc không đọc được trực tiếp. Hãy chọn Share → Create link hoặc Copy Image rồi dán.'
      );
    }
    const base = stripLh3SizeSuffix(photoUrl);
    for (const cand of [`${base}=w2048`, `${base}=s0`, photoUrl]) {
      const b = await tryDownloadBlob(cand);
      if (b) return b;
    }
    throw new Error('Không tải được ảnh từ link Google Photos này.');
  }

  const direct = await tryDownloadBlob(url);
  if (direct) return direct;

  const pageRes = await CapacitorHttp.get({
    url,
    responseType: 'text',
    connectTimeout: 15000,
    readTimeout: 20000,
  });
  if (typeof pageRes.data === 'string' && pageRes.data.includes('<meta')) {
    const metaImg =
      extractMetaImageFromHtml(pageRes.data, 'og:image') ||
      extractMetaImageFromHtml(pageRes.data, 'twitter:image');
    if (metaImg) {
      const resolved = new URL(metaImg, pageRes.url || url).toString();
      const b = await tryDownloadBlob(resolved);
      if (b) return b;
    }
  }

  throw new Error('Không tải được ảnh từ đường dẫn này.');
}

function labelForUrl(url: string): string {
  if (isGooglePhotosUrlMobile(url)) return 'Google Photos';
  if (isGoogleDriveUrlMobile(url)) return 'Google Drive';
  return 'URL ảnh';
}

export async function fetchRemoteImageAsBlobMobile(
  url: string
): Promise<MobileImportedImageResult> {
  const trimmed = (url || '').trim();
  if (!trimmed) {
    throw new Error('Vui lòng nhập hoặc dán link ảnh.');
  }
  if (trimmed.startsWith('data:image/')) {
    return { blob: dataUrlToBlobMobile(trimmed), sourceLabel: 'Clipboard' };
  }
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    throw new Error('Đường dẫn ảnh phải bắt đầu bằng https:// hoặc http://');
  }

  let bearerToken: string | null = null;
  if (isGoogleDriveUrlMobile(trimmed) && (hasValidAccessToken() || hasStoredGoogleAuth())) {
    try {
      bearerToken = await requestGoogleAccessToken(false);
    } catch {
      bearerToken = null;
    }
  }

  const platform = Capacitor.getPlatform();
  if (platform === 'android') {
    const res = await VideoResolver.fetchImage({ url: trimmed, bearerToken });
    return {
      blob: dataUrlToBlobMobile(res.dataUrl),
      sourceLabel: labelForUrl(trimmed),
    };
  }

  if (platform === 'ios') {
    const blob = await fetchImageIosCapacitorHttp(trimmed, bearerToken);
    return {
      blob,
      sourceLabel: labelForUrl(trimmed),
    };
  }

  // Web PWA fallback
  if (isGoogleDriveUrlMobile(trimmed) && bearerToken) {
    const fileId = extractDriveFileId(trimmed);
    if (fileId) {
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${bearerToken}` } }
      );
      if (res.ok) {
        const blob = await res.blob();
        if (blob.type.startsWith('image/')) {
          return { blob, sourceLabel: 'Google Drive' };
        }
      }
    }
  }

  try {
    const res = await fetch(trimmed);
    if (res.ok) {
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype.startsWith('image/')) {
        return { blob: await res.blob(), sourceLabel: labelForUrl(trimmed) };
      }
    }
  } catch {
    // CORS blocked on web browser
  }

  throw new Error(
    'Trình duyệt web chặn tải trực tiếp link này (CORS). Hãy nhấn Copy Image vào Clipboard rồi dán, hoặc mở trên app Android / iPadOS.'
  );
}

export function extractImageUrlFromHtmlMobile(html: string): string | null {
  if (!html) return null;
  const m = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
  if (!m?.[1]) return null;
  return m[1].replace(/&amp;/g, '&').trim() || null;
}

export function extractUrlFromDataTransferMobile(dt: DataTransfer): string | null {
  const htmlImg = extractImageUrlFromHtmlMobile(dt.getData('text/html'));
  if (htmlImg) return htmlImg;

  const uriList = dt.getData('text/uri-list');
  if (uriList) {
    const first = uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (first && (first.startsWith('https://') || first.startsWith('http://') || first.startsWith('data:image/'))) {
      return first;
    }
  }

  const plain = (dt.getData('text/plain') || '').trim();
  if (plain.startsWith('https://') || plain.startsWith('http://') || plain.startsWith('data:image/')) {
    return plain;
  }
  return null;
}

export async function readClipboardImageMobile(): Promise<MobileImportedImageResult | null> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    throw new Error('Thiết bị hoặc trình duyệt không hỗ trợ đọc Clipboard tự động. Bạn có thể chạm vào ô dán link hoặc kéo thả ảnh.');
  }

  if (typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          return { blob, sourceLabel: 'Clipboard' };
        }
        if (item.types.includes('text/html')) {
          const htmlBlob = await item.getType('text/html');
          const html = await htmlBlob.text();
          const imgUrl = extractImageUrlFromHtmlMobile(html);
          if (imgUrl) {
            return await fetchRemoteImageAsBlobMobile(imgUrl);
          }
        }
      }
    } catch {
      // Fall through to readText
    }
  }

  if (typeof navigator.clipboard.readText === 'function') {
    const txt = (await navigator.clipboard.readText()).trim();
    if (txt.startsWith('https://') || txt.startsWith('http://') || txt.startsWith('data:image/')) {
      return await fetchRemoteImageAsBlobMobile(txt);
    }
  }

  return null;
}

export async function extractImageFromPasteEventMobile(
  e: ClipboardEvent | { clipboardData: DataTransfer | null },
  allowUrlText = false
): Promise<MobileImportedImageResult | null> {
  const dt = e.clipboardData;
  if (dt) {
    const itemFile = Array.from(dt.items || [])
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .find((f): f is File => f !== null);
    if (itemFile) {
      return { blob: itemFile, sourceLabel: 'Clipboard' };
    }

    const file = Array.from(dt.files || []).find((f) => isImageFileLikeMobile(f));
    if (file) {
      return { blob: file, sourceLabel: 'Clipboard' };
    }

    const htmlImg = extractImageUrlFromHtmlMobile(dt.getData('text/html'));
    if (htmlImg) {
      return await fetchRemoteImageAsBlobMobile(htmlImg);
    }

    if (allowUrlText) {
      const plain = (dt.getData('text/plain') || '').trim();
      if (plain.startsWith('https://') || plain.startsWith('http://') || plain.startsWith('data:image/')) {
        return await fetchRemoteImageAsBlobMobile(plain);
      }
    }
  }
  return null;
}

export async function extractImageFromDropMobile(
  dt: DataTransfer
): Promise<MobileImportedImageResult | null> {
  const file = Array.from(dt.files || []).find((f) => isImageFileLikeMobile(f));
  if (file) {
    return { blob: file, sourceLabel: 'Kéo thả từ ứng dụng' };
  }

  const itemFile = Array.from(dt.items || [])
    .filter((it) => it.kind === 'file')
    .map((it) => it.getAsFile())
    .find((f): f is File => f !== null && isImageFileLikeMobile(f));
  if (itemFile) {
    return { blob: itemFile, sourceLabel: 'Kéo thả từ ứng dụng' };
  }

  const url = extractUrlFromDataTransferMobile(dt);
  if (url) {
    return await fetchRemoteImageAsBlobMobile(url);
  }
  return null;
}
