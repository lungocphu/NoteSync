import { Capacitor, registerPlugin } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { extractVideoUrlFromText } from './videoLinkService';

export interface IncomingSharePayload {
  kind: 'link' | 'video' | 'text' | 'error';
  url?: string;
  text?: string;
  subject?: string;
  filePath?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  sourceApp?: string;
  error?: string;
  receivedAt?: number;
}

interface NativeShareIntentPlugin {
  consumePendingShare(): Promise<{ payload: IncomingSharePayload | null }>;
  openGooglePhotos(): Promise<{ launchedApp: boolean }>;
  readClipboardText(): Promise<{ text: string }>;
  cleanupSharedCache(opts?: { filePath?: string }): Promise<void>;
  addListener(
    eventName: 'shareReceived',
    listenerFunc: (payload: IncomingSharePayload) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const ShareIntent = registerPlugin<NativeShareIntentPlugin>('ShareIntent');

function consumeWebShareTargetParams(): IncomingSharePayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const shareUrl = (params.get('share_url') || '').trim();
    const shareText = (params.get('share_text') || '').trim();
    const shareTitle = (params.get('share_title') || '').trim();
    if (!shareUrl && !shareText && !shareTitle) return null;

    // Strip share query params cleanly so reload does not re-trigger
    params.delete('share_url');
    params.delete('share_text');
    params.delete('share_title');
    const cleanQuery = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);

    const combinedText = [shareUrl, shareText].filter(Boolean).join(' ');
    const extracted = extractVideoUrlFromText(combinedText);
    return {
      kind: extracted ? 'link' : 'text',
      url: extracted || undefined,
      text: shareText || shareUrl || undefined,
      subject: shareTitle || undefined,
      receivedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

export async function consumePendingShareMobile(): Promise<IncomingSharePayload | null> {
  const webShare = consumeWebShareTargetParams();
  if (webShare) return webShare;

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      const res = await ShareIntent.consumePendingShare();
      return res?.payload || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function subscribeToIncomingSharesMobile(
  onShare: (payload: IncomingSharePayload) => void
): () => void {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
    return () => {};
  }
  let active = true;
  let removeFn: (() => Promise<void>) | null = null;
  void ShareIntent.addListener('shareReceived', (payload) => {
    if (!active || !payload) return;
    // Consume the native pending slot so a subsequent poll won't duplicate it
    void ShareIntent.consumePendingShare().catch(() => {});
    onShare(payload);
  })
    .then((handle) => {
      if (!active) {
        void handle.remove();
      } else {
        removeFn = handle.remove;
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    if (removeFn) {
      void removeFn().catch(() => {});
    }
  };
}

export async function openGooglePhotosMobile(): Promise<{ launchedApp: boolean }> {
  const webUrl = 'https://photos.google.com';
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      return await ShareIntent.openGooglePhotos();
    } catch {
      await Browser.open({ url: webUrl });
      return { launchedApp: false };
    }
  }
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: webUrl });
    return { launchedApp: false };
  }
  window.open(webUrl, '_blank', 'noopener,noreferrer');
  return { launchedApp: false };
}

export async function readClipboardTextMobile(opts?: { silent?: boolean }): Promise<string> {
  const silent = Boolean(opts?.silent);

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      const res = await ShareIntent.readClipboardText();
      return (res?.text || '').trim();
    } catch {
      // Fall through to Web Clipboard API
    }
  }

  if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
    return '';
  }

  if (silent) {
    try {
      const perms = navigator.permissions;
      if (perms?.query) {
        const status = await perms.query({ name: 'clipboard-read' as PermissionName });
        if (status.state !== 'granted') {
          return '';
        }
      } else {
        // Avoid unexpected permission prompt in silent mode on browsers without permissions API
        return '';
      }
    } catch {
      return '';
    }
  }

  try {
    return (await navigator.clipboard.readText()).trim();
  } catch {
    return '';
  }
}

export async function loadSharedVideoAsFileMobile(payload: IncomingSharePayload): Promise<File> {
  if (!payload.filePath) {
    throw new Error('Không tìm thấy file video được chia sẻ.');
  }
  const webSrc = Capacitor.convertFileSrc(payload.filePath);
  const res = await fetch(webSrc);
  if (!res.ok) {
    throw new Error(`Không đọc được dữ liệu video (${res.status}).`);
  }
  const blob = await res.blob();
  const mime = payload.mimeType || blob.type || 'video/mp4';
  const name = payload.fileName || 'shared_video.mp4';
  return new File([blob], name, { type: mime });
}

export async function cleanupSharedVideoCacheMobile(filePath?: string): Promise<void> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
  try {
    await ShareIntent.cleanupSharedCache(filePath ? { filePath } : undefined);
  } catch {
    // Ignore cleanup errors
  }
}
