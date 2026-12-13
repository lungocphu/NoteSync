import { invoke } from '@tauri-apps/api/core';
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

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|heif|tiff?|bmp|avif|jp2)$/i;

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

export function extractImageUrlFromHtml(html: string): string | null {
  if (!html) return null;
  const match = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
  if (!match?.[1]) return null;
  return match[1].replace(/&amp;/g, '&').trim() || null;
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
      .find((l) => l && !l.startsWith('#'));
    if (firstLine && (firstLine.startsWith('http://') || firstLine.startsWith('https://') || firstLine.startsWith('data:image/'))) {
      return firstLine;
    }
  }

  const plain = (dt.getData('text/plain') || '').trim();
  if (
    plain &&
    (plain.startsWith('https://') || plain.startsWith('http://') || plain.startsWith('data:image/'))
  ) {
    return plain;
  }

  return null;
}

function labelForRemoteUrl(url: string): string {
  if (isGooglePhotosUrl(url)) return 'Google Photos';
  if (isGoogleDriveUrl(url)) return 'Google Drive';
  return 'URL ảnh';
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
  return {
    blob: dataUrlToBlob(dataUrl),
    sourceLabel: 'Kéo thả từ ứng dụng',
  };
}

export async function normalizeBrowserFileToBlob(file: File): Promise<Blob> {
  if (file.type && /^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) {
    return file;
  }
  // HEIC/TIFF dropped from Safari/Photos.app may arrive as File without browser-decodable mime
  const anyFile = file as File & { path?: string };
  if (anyFile.path) {
    const res = await readLocalImageAsBlob(anyFile.path);
    return res.blob;
  }
  return file;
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
      if (htmlImgUrl.startsWith('https://') || htmlImgUrl.startsWith('http://')) {
        return await fetchRemoteImageAsBlob(htmlImgUrl);
      }
    }

    if (allowUrlText) {
      const plain = (dt.getData('text/plain') || '').trim();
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
    const res = await fetchRemoteImageAsBlob(url);
    return { blobs: [res.blob], sourceLabel: res.sourceLabel };
  }

  return { blobs: [], sourceLabel: '' };
}
