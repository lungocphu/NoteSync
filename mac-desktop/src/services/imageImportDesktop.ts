import { invoke } from '@tauri-apps/api/core';
import { uint8ArrayToBase64 } from '../utils/base64';
import { getStoredDesktopToken } from './driveSyncDesktop';

interface ClipboardImageResult {
  kind: 'image' | 'url' | 'empty';
  data_url?: string | null;
  url?: string | null;
}

export interface ImportedImageResult {
  blob: Blob;
  sourceLabel: string;
}

export interface ClipboardImageSnapshot {
  fingerprint: string;
  raw: ClipboardImageResult;
}

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|heif|tiff?|bmp|avif|jp2|jxl)$/i;
const NON_IMAGE_DOC_EXT_RE =
  /\.(txt|md|pdf|docx?|xlsx?|pptx?|csv|json|mp4|mov|webm|mkv|avi|zip|webloc|url|html?)$/i;

export function isExternalImageDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  if (
    types.includes('application/x-notesync-note') ||
    types.includes('application/x-notesync-entry')
  ) {
    return false;
  }
  return (
    types.includes('Files') ||
    types.includes('text/html') ||
    types.includes('text/uri-list') ||
    types.some((t) => t.startsWith('image/'))
  );
}

export function isImageFileLike(file: { name?: string; type?: string }): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  if (file.name && IMAGE_FILE_EXT_RE.test(file.name)) return true;
  return false;
}

export function isImagePathLike(filePath: string): boolean {
  const clean = (filePath || '').split('?')[0].split('#')[0];
  return IMAGE_FILE_EXT_RE.test(clean);
}

export function isGooglePhotosUrl(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  return (
    lower.includes('photos.app.goo.gl') ||
    lower.includes('photos.google.com') ||
    lower.startsWith('https://lh3.googleusercontent.com/') ||
    lower.startsWith('http://lh3.googleusercontent.com/')
  );
}

export function isGoogleDriveUrl(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  return lower.includes('drive.google.com') || lower.includes('docs.google.com');
}

export function isZaloUrl(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  return (
    lower.includes('zadn.vn') ||
    lower.includes('zdn.vn') ||
    lower.includes('zalo.me') ||
    lower.includes('mdchat.me')
  );
}

export interface ZaloMediaItem {
  id: string;
  path: string;
  source: 'cache' | 'downloads' | 'received' | string;
  kind: 'image' | 'video' | string;
  ext: string;
  mime_type: string;
  size_bytes: number;
  modified_ms: number;
  display_name: string;
  thumb_data_url?: string | null;
}

export interface ZaloMediaListResult {
  zalo_detected: boolean;
  items: ZaloMediaItem[];
  scanned_dirs: string[];
}

export interface ZaloVideoPayload {
  base64: string;
  ext: string;
  mime_type: string;
  filename: string;
  size_bytes: number;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Data URL ảnh không hợp lệ.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;]+);/i.exec(header);
  const mimeType = mimeMatch?.[1] || 'image/png';
  const isBase64 = /;base64/i.test(header);

  if (!isBase64) {
    return new Blob([decodeURIComponent(body)], { type: mimeType });
  }

  const bin = atob(body.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function decodeHtmlUrl(raw: string): string | null {
  const cleaned = raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
  if (!cleaned || cleaned.startsWith('blob:')) return null;
  return cleaned;
}

function isUsableImageUrl(u: string): boolean {
  const lower = u.toLowerCase();
  if (
    !lower.startsWith('http://') &&
    !lower.startsWith('https://') &&
    !lower.startsWith('data:image/') &&
    !lower.startsWith('file://')
  ) {
    return false;
  }
  return !lower.includes('/ogw/') && !lower.includes('/a/') && !lower.includes('favicon');
}

export function extractImageUrlFromHtml(html: string): string | null {
  if (!html) return null;

  const imgSrcMatches = Array.from(html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi));
  for (const m of imgSrcMatches) {
    const resolved = decodeHtmlUrl(m[1] || '');
    if (resolved && isUsableImageUrl(resolved)) return resolved;
  }

  const imgDataSrcMatches = Array.from(html.matchAll(/<img[^>]+data-src=["']([^"']+)["']/gi));
  for (const m of imgDataSrcMatches) {
    const resolved = decodeHtmlUrl(m[1] || '');
    if (resolved && isUsableImageUrl(resolved)) return resolved;
  }

  const srcsetMatch = /<(?:img|source)[^>]+srcset=["']([^"']+)["']/i.exec(html);
  if (srcsetMatch?.[1]) {
    const firstCandidate = srcsetMatch[1].split(',')[0]?.trim().split(/\s+/)[0] || '';
    const resolved = decodeHtmlUrl(firstCandidate);
    if (resolved && isUsableImageUrl(resolved)) return resolved;
  }

  // Google Photos grid tiles often use CSS background-image: url(...)
  const bgMatches = Array.from(
    html.matchAll(/background-image\s*:\s*url\((?:&quot;|&#39;|["'])?([^"')&]+)(?:&quot;|&#39;|["'])?\)/gi)
  );
  for (const m of bgMatches) {
    const resolved = decodeHtmlUrl(m[1] || '');
    if (resolved && isUsableImageUrl(resolved)) return resolved;
  }

  // Any direct lh3.googleusercontent.com URL inside dragged HTML snippet
  const lh3Matches = Array.from(
    html.matchAll(/https:\/\/lh3\.googleusercontent\.com\/[^\s"'<>)]+/gi)
  ).map((m) => decodeHtmlUrl(m[0] || '')).filter((u): u is string => Boolean(u && isUsableImageUrl(u)));
  const pwLh3 = lh3Matches.find((u) => u.includes('/pw/'));
  if (pwLh3) return pwLh3;
  if (lh3Matches[0]) return lh3Matches[0];

  const hrefMatch = /<a[^>]+href=["']([^"']+)["']/i.exec(html);
  if (hrefMatch?.[1]) {
    const resolved = decodeHtmlUrl(hrefMatch[1]);
    if (
      resolved &&
      (isGooglePhotosUrl(resolved) ||
        isGoogleDriveUrl(resolved) ||
        isImagePathLike(resolved))
    ) {
      return resolved;
    }
  }
  return null;
}

export function extractShareableLinkFromDataTransfer(dt: DataTransfer): string | null {
  const html = dt.getData('text/html') || '';
  if (html) {
    const hrefMatches = Array.from(html.matchAll(/<a[^>]+href=["']([^"']+)["']/gi))
      .map((m) => decodeHtmlUrl(m[1] || ''))
      .filter((u): u is string => Boolean(u && (u.startsWith('http://') || u.startsWith('https://'))));
    const preferredHref = hrefMatches.find(
      (u) => isGooglePhotosUrl(u) || isGoogleDriveUrl(u)
    );
    if (preferredHref) return preferredHref;
    if (hrefMatches[0]) return hrefMatches[0];
  }

  const uriList = dt.getData('text/uri-list') || '';
  if (uriList) {
    const firstLine = uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(
        (l) =>
          l &&
          !l.startsWith('#') &&
          !l.startsWith('blob:') &&
          (l.startsWith('http://') || l.startsWith('https://'))
      );
    if (firstLine) return firstLine;
  }

  const plain = (dt.getData('text/plain') || '').trim();
  if (plain && !plain.startsWith('blob:')) {
    const urlMatch = /https?:\/\/[^\s<>"']+/i.exec(plain);
    if (urlMatch?.[0]) return urlMatch[0].replace(/[),.;]+$/, '');
  }

  return null;
}

export function extractUrlFromDataTransfer(dt: DataTransfer): string | null {
  const html = dt.getData('text/html');
  const htmlImg = extractImageUrlFromHtml(html);
  if (htmlImg) return htmlImg;

  const uriList = dt.getData('text/uri-list');
  if (uriList) {
    const firstLine = uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(
        (l) =>
          l &&
          !l.startsWith('#') &&
          !l.startsWith('blob:') &&
          (l.startsWith('http://') ||
            l.startsWith('https://') ||
            l.startsWith('data:image/') ||
            l.startsWith('file://'))
      );
    if (firstLine) {
      return firstLine;
    }
  }

  const plain = (dt.getData('text/plain') || '').trim();
  if (
    plain &&
    !plain.startsWith('blob:') &&
    (plain.startsWith('https://') ||
      plain.startsWith('http://') ||
      plain.startsWith('data:image/') ||
      plain.startsWith('file://'))
  ) {
    return plain;
  }

  return null;
}

function labelForRemoteUrl(url: string): string {
  if (isZaloUrl(url) || url.toLowerCase().includes('zalo')) return 'Zalo';
  if (isGooglePhotosUrl(url)) return 'Google Photos';
  if (isGoogleDriveUrl(url)) return 'Google Drive';
  return 'URL ảnh';
}

export function labelForImageUrl(url: string): string {
  return labelForRemoteUrl(url);
}

export async function fetchRemoteImageAsBlob(url: string): Promise<ImportedImageResult> {
  const trimmed = (url || '').trim();
  if (!trimmed) {
    throw new Error('Vui lòng nhập hoặc dán link ảnh.');
  }
  if (trimmed.startsWith('data:image/')) {
    return { blob: dataUrlToBlob(trimmed), sourceLabel: 'Clipboard' };
  }

  const bearerToken = isGoogleDriveUrl(trimmed) ? getStoredDesktopToken() : null;
  const dataUrl = await invoke<string>('fetch_remote_image', {
    url: trimmed,
    bearerToken: bearerToken || null,
  });
  return {
    blob: dataUrlToBlob(dataUrl),
    sourceLabel: labelForRemoteUrl(trimmed),
  };
}

export async function readLocalImageAsBlob(filePath: string): Promise<ImportedImageResult> {
  const dataUrl = await invoke<string>('read_local_image_data_url', { filePath });
  const isZalo = filePath.toLowerCase().includes('zalo');
  return {
    blob: dataUrlToBlob(dataUrl),
    sourceLabel: isZalo ? 'Zalo' : 'Kéo thả từ ứng dụng',
  };
}

export type ZaloMediaScope = 'current_view' | 'today' | 'all';

export async function listZaloRecentMedia(
  kind: 'image' | 'video' | 'all',
  limit?: number,
  scope: ZaloMediaScope = 'current_view'
): Promise<ZaloMediaListResult> {
  return await invoke<ZaloMediaListResult>('list_zalo_recent_media', {
    kind,
    limit: limit ?? null,
    scope,
  });
}

export async function loadZaloImageAsBlob(
  item: Pick<ZaloMediaItem, 'path' | 'source'>
): Promise<ImportedImageResult> {
  const dataUrl = await invoke<string>('read_zalo_media_image_data_url', {
    path: item.path,
    source: item.source,
  });
  return {
    blob: dataUrlToBlob(dataUrl),
    sourceLabel: 'Zalo',
  };
}

export async function loadZaloVideoAsFile(
  item: Pick<ZaloMediaItem, 'path' | 'source' | 'display_name'>
): Promise<File> {
  const payload = await invoke<ZaloVideoPayload>('read_zalo_media_video_base64', {
    path: item.path,
    source: item.source,
  });
  const bin = atob(payload.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const filename = payload.filename || item.display_name || `zalo_video.${payload.ext || 'mp4'}`;
  return new File([bytes], filename, { type: payload.mime_type || 'video/mp4' });
}

export async function activateZaloApp(): Promise<void> {
  await invoke('activate_zalo_app');
}

export async function normalizeBrowserFileToBlob(file: File): Promise<Blob> {
  if (file.type && /^image\/(png|jpe?g|webp|gif)$/i.test(file.type) && file.size > 0) {
    return file;
  }
  // HEIC/TIFF dropped from Safari/Photos.app may arrive as File without browser-decodable mime
  const anyFile = file as File & { path?: string };
  if (anyFile.path) {
    const res = await readLocalImageAsBlob(anyFile.path);
    return res.blob;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) {
    throw new Error('File ảnh được kéo thả bị rỗng.');
  }
  const nameExt = file.name?.includes('.') ? file.name.split('.').pop()?.trim() : undefined;
  const mimeSub = file.type?.startsWith('image/') ? file.type.slice('image/'.length).split(';')[0] : undefined;
  const hintExt = nameExt || mimeSub || null;
  const dataUrl = await invoke<string>('normalize_image_bytes_base64', {
    imageBase64: uint8ArrayToBase64(bytes),
    hintExt,
  });
  return dataUrlToBlob(dataUrl);
}

export async function readClipboardImageSnapshot(): Promise<ClipboardImageSnapshot> {
  let raw: ClipboardImageResult = { kind: 'empty' };
  try {
    raw = await invoke<ClipboardImageResult>('read_clipboard_image');
  } catch {
    raw = { kind: 'empty' };
  }
  let fingerprint = 'empty';
  if (raw.kind === 'image' && raw.data_url) {
    fingerprint = `image:${raw.data_url.length}:${raw.data_url.slice(0, 64)}:${raw.data_url.slice(-32)}`;
  } else if (raw.kind === 'url' && raw.url) {
    fingerprint = `url:${raw.url.trim()}`;
  }
  return { fingerprint, raw };
}

export async function resolveClipboardSnapshotToImage(
  snapshot: ClipboardImageSnapshot
): Promise<ImportedImageResult | null> {
  const { raw } = snapshot;
  if (raw.kind === 'image' && raw.data_url) {
    return {
      blob: dataUrlToBlob(raw.data_url),
      sourceLabel: 'Google Photos / Clipboard',
    };
  }
  if (raw.kind === 'url' && raw.url) {
    return await fetchRemoteImageAsBlob(raw.url);
  }
  return null;
}

export async function readClipboardImageAsBlob(): Promise<ImportedImageResult | null> {
  const res = await invoke<ClipboardImageResult>('read_clipboard_image');
  if (res.kind === 'image' && res.data_url) {
    return {
      blob: dataUrlToBlob(res.data_url),
      sourceLabel: 'Clipboard',
    };
  }
  if (res.kind === 'url' && res.url) {
    return await fetchRemoteImageAsBlob(res.url);
  }

  // Fallback to Web Clipboard API if available
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    if (typeof navigator.clipboard.read === 'function') {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            return { blob, sourceLabel: 'Clipboard' };
          }
        }
      } catch {
        // Ignore browser permission rejection
      }
    }
    if (typeof navigator.clipboard.readText === 'function') {
      try {
        const txt = (await navigator.clipboard.readText()).trim();
        if (txt.startsWith('https://') || txt.startsWith('http://') || txt.startsWith('data:image/')) {
          return await fetchRemoteImageAsBlob(txt);
        }
      } catch {
        // Ignore
      }
    }
  }

  return null;
}

export async function extractImageFromPasteEvent(
  e: ClipboardEvent | { clipboardData: DataTransfer | null },
  allowUrlText = false
): Promise<ImportedImageResult | null> {
  const dt = e.clipboardData;
  if (dt) {
    const items = Array.from(dt.items || []);
    const itemFile = items
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .find((f): f is File => f !== null);
    if (itemFile) {
      return { blob: await normalizeBrowserFileToBlob(itemFile), sourceLabel: 'Clipboard' };
    }

    const droppedFile = Array.from(dt.files || []).find((f) => isImageFileLike(f));
    if (droppedFile) {
      return { blob: await normalizeBrowserFileToBlob(droppedFile), sourceLabel: 'Clipboard' };
    }

    const html = dt.getData('text/html');
    const htmlImgUrl = extractImageUrlFromHtml(html);
    if (htmlImgUrl) {
      if (htmlImgUrl.startsWith('data:image/')) {
        return { blob: dataUrlToBlob(htmlImgUrl), sourceLabel: 'Clipboard' };
      }
      if (htmlImgUrl.startsWith('file://')) {
        return await readLocalImageAsBlob(htmlImgUrl);
      }
      if (htmlImgUrl.startsWith('https://') || htmlImgUrl.startsWith('http://')) {
        return await fetchRemoteImageAsBlob(htmlImgUrl);
      }
    }

    if (allowUrlText) {
      const plain = (dt.getData('text/plain') || '').trim();
      if (plain.startsWith('file://')) {
        return await readLocalImageAsBlob(plain);
      }
      if (
        plain.startsWith('https://') ||
        plain.startsWith('http://') ||
        plain.startsWith('data:image/')
      ) {
        return await fetchRemoteImageAsBlob(plain);
      }
    }
  }

  // Native macOS NSPasteboard fallback (handles Finder Cmd+C file-url, Photos.app TIFF/HEIC, etc.)
  return await readClipboardImageAsBlob();
}

export async function extractImagesFromHtmlDrop(
  dt: DataTransfer
): Promise<{ blobs: Blob[]; sourceLabel: string }> {
  const fileList = Array.from(dt.files || []).filter((f) => isImageFileLike(f));
  if (fileList.length > 0) {
    const blobs = await Promise.all(fileList.map((f) => normalizeBrowserFileToBlob(f)));
    return { blobs, sourceLabel: 'Kéo thả từ ứng dụng' };
  }

  const itemFiles = Array.from(dt.items || [])
    .filter((it) => it.kind === 'file')
    .map((it) => it.getAsFile())
    .filter((f): f is File => f !== null && isImageFileLike(f));
  if (itemFiles.length > 0) {
    const blobs = await Promise.all(itemFiles.map((f) => normalizeBrowserFileToBlob(f)));
    return { blobs, sourceLabel: 'Kéo thả từ ứng dụng' };
  }

  const url = extractUrlFromDataTransfer(dt);
  if (url) {
    if (url.startsWith('file://')) {
      const res = await readLocalImageAsBlob(url);
      return { blobs: [res.blob], sourceLabel: res.sourceLabel };
    }
    const res = await fetchRemoteImageAsBlob(url);
    return { blobs: [res.blob], sourceLabel: res.sourceLabel };
  }

  // Fallback for extensionless/empty-MIME macOS image drops (e.g. Preview, chat apps)
  const rawCandidates: File[] = [];
  const seenKeys = new Set<string>();
  const addCandidate = (f: File | null) => {
    if (!f) return;
    if (f.size <= 0 || f.size > 40 * 1024 * 1024) return;
    if (f.name && NON_IMAGE_DOC_EXT_RE.test(f.name)) return;
    if (f.type && (f.type.startsWith('video/') || f.type.startsWith('text/') || f.type === 'application/pdf')) {
      return;
    }
    const key = `${f.name}:${f.size}:${f.type}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    rawCandidates.push(f);
  };
  for (const f of Array.from(dt.files || [])) addCandidate(f);
  for (const it of Array.from(dt.items || [])) {
    if (it.kind === 'file') addCandidate(it.getAsFile());
  }
  if (rawCandidates.length > 0) {
    const decoded: Blob[] = [];
    for (const f of rawCandidates) {
      try {
        decoded.push(await normalizeBrowserFileToBlob(f));
      } catch {
        // Ignore non-image files
      }
    }
    if (decoded.length > 0) {
      return { blobs: decoded, sourceLabel: 'Kéo thả từ ứng dụng' };
    }
  }

  return { blobs: [], sourceLabel: '' };
}

export async function extractDropImageOrLink(
  dt: DataTransfer
): Promise<{ blobs: Blob[]; linkUrl?: string; sourceLabel: string }> {
  let lastError: unknown = null;
  try {
    const res = await extractImagesFromHtmlDrop(dt);
    if (res.blobs.length > 0) {
      const linkUrl = extractShareableLinkFromDataTransfer(dt) || undefined;
      return {
        blobs: res.blobs,
        ...(linkUrl ? { linkUrl } : {}),
        sourceLabel: res.sourceLabel || 'Kéo thả từ ứng dụng',
      };
    }
  } catch (err) {
    lastError = err;
  }

  const linkUrl = extractShareableLinkFromDataTransfer(dt);
  if (linkUrl) {
    return {
      blobs: [],
      linkUrl,
      sourceLabel: labelForRemoteUrl(linkUrl),
    };
  }

  if (lastError) {
    throw lastError;
  }
  return { blobs: [], sourceLabel: '' };
}
