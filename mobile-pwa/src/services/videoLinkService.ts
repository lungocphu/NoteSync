import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  hasStoredGoogleAuth,
  hasValidAccessToken,
  requestGoogleAccessToken,
} from './driveSync';

export type VideoSourceKind =
  | 'google_drive'
  | 'google_photos'
  | 'youtube'
  | 'direct_video'
  | 'generic';

export interface ParsedVideoLink {
  kind: VideoSourceKind;
  rawUrl: string;
  driveFileId?: string;
  youtubeId?: string;
  label: string;
}

export interface ResolvedVideoMetadata {
  kind: VideoSourceKind;
  finalUrl: string;
  title?: string;
  thumbnailUrl?: string;
  streamUrls: string[];
  driveFileId?: string;
  sizeBytes?: number;
  mimeType?: string;
}

interface NativeVideoResolverPlugin {
  resolve(opts: { url: string }): Promise<{
    kind?: string;
    finalUrl?: string;
    title?: string;
    thumbnailUrl?: string;
    streamUrls?: string[];
  }>;
}

const VideoResolver = registerPlugin<NativeVideoResolverPlugin>('VideoResolver');
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const resolutionCache = new Map<string, ResolvedVideoMetadata>();

export function extractDriveFileId(url: string): string | null {
  const trimmed = (url || '').trim();
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{12,})/,
    /\/d\/([a-zA-Z0-9_-]{12,})/,
    /[?&]id=([a-zA-Z0-9_-]{12,})/,
  ];
  for (const re of patterns) {
    const m = re.exec(trimmed);
    if (m) return m[1];
  }
  return null;
}

export function extractYouTubeId(url: string): string | null {
  const trimmed = (url || '').trim();
  const patterns = [
    /youtu\.be\/([a-zA-Z0-9_-]{6,})/,
    /[?&]v=([a-zA-Z0-9_-]{6,})/,
    /youtube\.com\/(?:embed|shorts)\/([a-zA-Z0-9_-]{6,})/,
  ];
  for (const re of patterns) {
    const m = re.exec(trimmed);
    if (m) return m[1];
  }
  return null;
}

export function isGooglePhotosUrl(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  return (
    lower.includes('photos.app.goo.gl') ||
    lower.includes('photos.google.com') ||
    lower.startsWith('https://lh3.googleusercontent.com/')
  );
}

/**
 * Returns true if the URL is a private Google Photos library URL from the browser
 * address bar (e.g. https://photos.google.com/photo/AF1Qip... or /u/0/photo/...)
 * rather than a shared link (photos.app.goo.gl/... or photos.google.com/share/...).
 */
export function isPrivateGooglePhotosUrl(url: string): boolean {
  const lower = (url || '').trim().toLowerCase();
  if (!lower.includes('photos.google.com')) return false;
  if (lower.includes('/share/') || lower.includes('?key=')) return false;
  return /photos\.google\.com\/(?:u\/\d+\/)?(?:photo|lr\/photo|album|search)\//i.test(lower);
}

export function isLikelyVideoLink(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  const kind = parseVideoLink(trimmed).kind;
  return kind !== 'generic';
}

function cleanTrailingUrlPunctuation(raw: string): string {
  return raw.replace(/[),.;!?'"<>\]}]+$/g, '');
}

/**
 * Extracts the best video/Google Photos/Drive URL from arbitrary copied or shared text.
 * Google Photos app often shares text like: "Check out this video https://photos.app.goo.gl/abc123"
 */
export function extractVideoUrlFromText(text: string): string | null {
  const raw = (text || '').trim();
  if (!raw) return null;

  const matches = raw.match(/https?:\/\/[^\s"'<>]+/gi);
  if (!matches || matches.length === 0) return null;

  const cleaned = matches
    .map((m) => cleanTrailingUrlPunctuation(m.trim()))
    .filter((m) => /^https?:\/\/[^/\s]+/i.test(m));

  if (cleaned.length === 0) return null;

  // Prefer Google Photos > Google Drive > YouTube > direct video > first URL
  const photosMatch = cleaned.find((u) => isGooglePhotosUrl(u));
  if (photosMatch) return photosMatch;

  const knownVideoMatch = cleaned.find((u) => isLikelyVideoLink(u));
  if (knownVideoMatch) return knownVideoMatch;

  return cleaned[0];
}

export function normalizeVideoLinkInput(input: string): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return cleanTrailingUrlPunctuation(trimmed);
  }
  return extractVideoUrlFromText(trimmed) || trimmed;
}

export function parseVideoLink(url: string): ParsedVideoLink {
  const rawUrl = normalizeVideoLinkInput(url);
  const lower = rawUrl.toLowerCase();

  if (lower.includes('drive.google.com') || lower.includes('docs.google.com')) {
    const driveFileId = extractDriveFileId(rawUrl) || undefined;
    return {
      kind: 'google_drive',
      rawUrl,
      driveFileId,
      label: 'Google Drive',
    };
  }

  if (
    lower.includes('photos.app.goo.gl') ||
    lower.includes('photos.google.com') ||
    lower.startsWith('https://lh3.googleusercontent.com/')
  ) {
    return {
      kind: 'google_photos',
      rawUrl,
      label: 'Google Photos',
    };
  }

  if (lower.includes('youtube.com') || lower.includes('youtu.be')) {
    const youtubeId = extractYouTubeId(rawUrl) || undefined;
    return {
      kind: 'youtube',
      rawUrl,
      youtubeId,
      label: 'YouTube',
    };
  }

  if (/\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(rawUrl)) {
    return {
      kind: 'direct_video',
      rawUrl,
      label: 'Direct Video',
    };
  }

  return {
    kind: 'generic',
    rawUrl,
    label: 'Video Link',
  };
}

export function getDrivePreviewIframeUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
}

export function formatBytesCompact(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function resolveExternalVideoLink(
  url: string,
  forceRefresh = false
): Promise<ResolvedVideoMetadata> {
  const cleanUrl = (url || '').trim();
  const cached = !forceRefresh ? resolutionCache.get(cleanUrl) : undefined;
  if (cached) return cached;

  const parsed = parseVideoLink(cleanUrl);

  if (parsed.kind === 'direct_video') {
    const out: ResolvedVideoMetadata = {
      kind: 'direct_video',
      finalUrl: cleanUrl,
      streamUrls: [cleanUrl],
    };
    resolutionCache.set(cleanUrl, out);
    return out;
  }

  if (parsed.kind === 'youtube') {
    const out: ResolvedVideoMetadata = {
      kind: 'youtube',
      finalUrl: cleanUrl,
      thumbnailUrl: parsed.youtubeId
        ? `https://img.youtube.com/vi/${parsed.youtubeId}/hqdefault.jpg`
        : undefined,
      streamUrls: [],
    };
    resolutionCache.set(cleanUrl, out);
    return out;
  }

  if (parsed.kind === 'google_drive' && parsed.driveFileId) {
    const fileId = parsed.driveFileId;
    let meta: ResolvedVideoMetadata = {
      kind: 'google_drive',
      finalUrl: cleanUrl,
      driveFileId: fileId,
      thumbnailUrl: `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w960`,
      streamUrls: [],
    };

    if (hasValidAccessToken() || hasStoredGoogleAuth()) {
      try {
        const token = await requestGoogleAccessToken(false);
        const res = await fetch(
          `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,thumbnailLink&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (res.ok) {
          const data = (await res.json()) as {
            name?: string;
            mimeType?: string;
            size?: string;
            thumbnailLink?: string;
          };
          meta = {
            ...meta,
            title: data.name || meta.title,
            mimeType: data.mimeType || meta.mimeType,
            sizeBytes: data.size ? Number(data.size) : undefined,
            thumbnailUrl: data.thumbnailLink || meta.thumbnailUrl,
          };
        }
      } catch {
        // Keep public thumbnail fallback
      }
    }
    resolutionCache.set(cleanUrl, meta);
    return meta;
  }

  if (parsed.rawUrl.toLowerCase().startsWith('https://lh3.googleusercontent.com/')) {
    const base = cleanUrl.split('=')[0];
    const out: ResolvedVideoMetadata = {
      kind: 'google_photos',
      finalUrl: cleanUrl,
      title: 'Google Photos Video',
      thumbnailUrl: `${base}=w960-h540`,
      streamUrls: [`${base}=m37`, `${base}=m22`, `${base}=m18`, `${base}=dv`],
    };
    resolutionCache.set(cleanUrl, out);
    return out;
  }

  if (Capacitor.isNativePlatform()) {
    try {
      const res = await VideoResolver.resolve({ url: cleanUrl });
      const out: ResolvedVideoMetadata = {
        kind: (res.kind as VideoSourceKind) || parsed.kind,
        finalUrl: res.finalUrl || cleanUrl,
        title: res.title,
        thumbnailUrl: res.thumbnailUrl,
        streamUrls: Array.isArray(res.streamUrls) ? res.streamUrls : [],
      };
      if (out.streamUrls.length > 0 || (out.kind !== 'google_photos' && out.kind !== 'generic')) {
        resolutionCache.set(cleanUrl, out);
      }
      return out;
    } catch {
      // Fallback below
    }
  }

  return {
    kind: parsed.kind,
    finalUrl: cleanUrl,
    streamUrls: [],
    driveFileId: parsed.driveFileId,
  };
}

export async function fetchDriveVideoBlobUrl(
  fileId: string,
  onProgress?: (loadedBytes: number, totalBytes?: number) => void,
  signal?: AbortSignal
): Promise<string> {
  const token = await requestGoogleAccessToken(false, signal);
  const res = await fetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }
  );
  if (!res.ok) {
    throw new Error(`Không stream được video từ Drive (${res.status})`);
  }

  const totalHeader = res.headers.get('Content-Length');
  const totalBytes = totalHeader ? Number(totalHeader) : undefined;
  const contentType = res.headers.get('Content-Type') || 'video/mp4';

  if (!res.body) {
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, totalBytes);
    }
  }

  const blob = new Blob(chunks as BlobPart[], { type: contentType });
  return URL.createObjectURL(blob);
}
