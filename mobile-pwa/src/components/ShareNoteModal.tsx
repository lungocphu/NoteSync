import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { Check, Cloud, Copy, Download, ExternalLink, Link2, Scissors, Share2, X } from 'lucide-react';
import type { LocalSession } from '../types';
import { db } from '../db';
import {
  blobToDataUrl,
  compressAndEncodeSharePayload,
  compressImageBlobForShare,
  extractGistId,
  PUBLIC_WEB_SHARE_BASE,
  shortenShareUrl,
  uploadSharePayloadToCloud,
  type SharedNoteEntry,
  type SharedNotePayload,
} from '../utils/shareNoteCodec';

interface ShareNoteModalProps {
  session: LocalSession;
  onClose: () => void;
}

export const ShareNoteModal: React.FC<ShareNoteModalProps> = ({ session, onClose }) => {
  const [includeImages, setIncludeImages] = useState(true);
  const [shareUrl, setShareUrl] = useState('');
  const [building, setBuilding] = useState(true);
  const [copied, setCopied] = useState<'url' | 'short' | 'gist' | 'cloud' | null>(null);
  const [shortUrl, setShortUrl] = useState('');
  const [shortening, setShortening] = useState(false);
  const [shortenError, setShortenError] = useState<string | null>(null);
  const [cloudUrl, setCloudUrl] = useState('');
  const [cloudUploading, setCloudUploading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [gistInput, setGistInput] = useState('');

  const buildPayload = async (
    withFullImages: boolean,
    forceImages = false
  ): Promise<SharedNotePayload> => {
    const shouldIncludeImages = withFullImages || forceImages || includeImages;
    const entries: SharedNoteEntry[] = [];
    for (const e of session.entries) {
      if (e.type === 'image_note') {
        let imageDataUrl: string | undefined;
        if (shouldIncludeImages && e.image_file) {
          try {
            const img = await db.images.get(`${session.session_id}::${e.image_file}`);
            if (img?.blob) {
              imageDataUrl = withFullImages
                ? await blobToDataUrl(img.blob)
                : await compressImageBlobForShare(img.blob, 560, 0.58);
            }
          } catch {
            // Skip unreadable image rather than failing the whole share link
          }
        }
        if (!shouldIncludeImages && !(e.caption || '').trim()) {
          continue; // Omit empty photo-only cards when sharing text-only link
        }
        entries.push({
          id: e.id,
          timestamp: e.timestamp,
          type: 'image_note',
          caption: e.caption,
          imageDataUrl,
        });
      } else if (e.type === 'table_note') {
        entries.push({
          id: e.id,
          timestamp: e.timestamp,
          type: 'table_note',
          title: e.title,
          rows: e.rows,
        });
      } else if (e.type === 'video_note') {
        const parts = [e.caption, e.video_url ? `Video: ${e.video_url}` : e.video_file ? `[Video: ${e.video_file}]` : ''].filter(Boolean);
        entries.push({
          id: e.id,
          timestamp: e.timestamp,
          type: 'text_note',
          content: parts.join('\n') || '[Video]',
        });
      } else {
        entries.push({
          id: e.id,
          timestamp: e.timestamp,
          type: 'text_note',
          content: e.content,
        });
      }
    }
    return {
      v: 1,
      title: session.title,
      created_at: session.created_at,
      tags: session.tags || [],
      entries,
    };
  };

  useEffect(() => {
    let cancelled = false;
    setBuilding(true);
    setShortUrl('');
    setShortenError(null);
    const run = async () => {
      try {
        const payload = await buildPayload(false);
        const encoded = await compressAndEncodeSharePayload(payload);
        if (!cancelled) {
          setShareUrl(`${PUBLIC_WEB_SHARE_BASE}#share=${encoded}`);
        }
      } finally {
        if (!cancelled) setBuilding(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, includeImages]);

  const handleCopy = async (text: string, kind: 'url' | 'short' | 'gist' | 'cloud') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopied(kind);
    setTimeout(() => setCopied(null), 2000);
  };

  const handlePublishCloudLink = async () => {
    if (cloudUploading) return;
    setCloudUploading(true);
    setCloudError(null);
    try {
      const payload = await buildPayload(false, true);
      const url = await uploadSharePayloadToCloud(payload);
      setCloudUrl(url);
    } catch (err) {
      setCloudError(
        err instanceof Error ? err.message : 'Không tải lên được cloud. Thử Export .html hoặc GitHub Gist.'
      );
    } finally {
      setCloudUploading(false);
    }
  };

  const handlePreviewInBrowser = async (url: string) => {
    if (!url) return;
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleNativeShare = async (url: string) => {
    if (!url || typeof navigator.share !== 'function') return;
    try {
      await navigator.share({
        title: session.title || 'NoteSync Note',
        url,
      });
    } catch {
      // User cancelled native share sheet
    }
  };

  const handleShorten = async (targetUrl: string) => {
    if (!targetUrl || shortening) return;
    if (targetUrl.length > 3500) {
      setShortenError(
        `Link quá dài (${(targetUrl.length / 1024).toFixed(1)} KB > 3.5 KB) nên dịch vụ rút gọn sẽ cắt mất nội dung. Hãy bỏ chọn "Include compressed photos" hoặc dùng GitHub Gist bên dưới.`
      );
      return;
    }
    setShortening(true);
    setShortenError(null);
    try {
      const result = await shortenShareUrl(targetUrl);
      setShortUrl(result);
    } catch {
      setShortenError(
        'Không rút gọn được (link quá dài do có ảnh hoặc mất mạng). Thử bỏ chọn "Include compressed photos" hoặc dùng GitHub Gist bên dưới.'
      );
    } finally {
      setShortening(false);
    }
  };

  const handleDownloadJson = async () => {
    const payload = await buildPayload(true);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(session.title || 'notesync-share').replace(/[^a-zA-Z0-9_-]+/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const gistId = extractGistId(gistInput);
  const shortGistUrl = gistId ? `${PUBLIC_WEB_SHARE_BASE}?gist=${gistId}` : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <Share2 className="h-4 w-4 text-blue-600" />
            <h3 className="text-sm font-bold">Share Read-Only View Link</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4 text-xs">
          {/* Cloud Short Link */}
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-bold text-sky-900">
                <Cloud className="h-3.5 w-3.5 text-sky-600" />
                1. Short Cloud Link (Khuyên dùng khi có ảnh)
              </span>
              <button
                type="button"
                disabled={cloudUploading}
                onClick={() => void handlePublishCloudLink()}
                className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {cloudUploading ? 'Uploading...' : cloudUrl ? 'Regenerate' : 'Create Short Link'}
              </button>
            </div>
            <p className="mb-2 text-[11px] text-sky-800/80">
              Tạo link ngắn (~85 ký tự) giữ đầy đủ ảnh &amp; bảng, không bị cắt link khi gửi Zalo/Messenger.
            </p>
            {cloudUrl && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={cloudUrl}
                  className="min-w-0 flex-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 font-mono text-[11px] font-semibold text-sky-900"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy(cloudUrl, 'cloud')}
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 font-bold text-white hover:bg-sky-700"
                >
                  {copied === 'cloud' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied === 'cloud' ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
            {cloudError && <p className="mt-1.5 text-[11px] text-rose-700">{cloudError}</p>}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-bold text-slate-800">
                2. Direct Link (Offline)
                {shareUrl && (
                  <span
                    className={`ml-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      shareUrl.length > 3500
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {(shareUrl.length / 1024).toFixed(1)} KB
                  </span>
                )}
              </span>
              <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={includeImages}
                  onChange={(e) => setIncludeImages(e.target.checked)}
                />
                Include compressed photos
              </label>
            </div>
            <p className="mb-2 text-[11px] text-slate-500">
              Người nhận chỉ cần bấm link là xem được ngay trên trình duyệt (không cần đăng nhập).
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={building ? 'Generating link...' : shareUrl}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
              />
              <button
                type="button"
                disabled={building || !shareUrl || shortening}
                onClick={() => void handleShorten(shareUrl)}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                title="Rút gọn link (clck.ru)"
              >
                <Scissors className="h-3.5 w-3.5" />
                {shortening ? 'Shortening...' : 'Shorten'}
              </button>
              <button
                type="button"
                disabled={building || !shareUrl}
                onClick={() => void handleCopy(shareUrl, 'url')}
                className="flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {copied === 'url' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied === 'url' ? 'Copied' : 'Copy'}
              </button>
            </div>
            {shortUrl && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shortUrl}
                  className="min-w-0 flex-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-emerald-800"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy(shortUrl, 'short')}
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
                >
                  {copied === 'short' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied === 'short' ? 'Copied' : 'Copy Short'}
                </button>
              </div>
            )}
            {shortenError && (
              <p className="mt-1.5 text-[11px] text-amber-700">{shortenError}</p>
            )}
            {shareUrl && (
              <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
                <span>Link size: {(shareUrl.length / 1024).toFixed(1)} KB</span>
                <div className="flex items-center gap-3">
                  {typeof navigator.share === 'function' && (
                    <button
                      type="button"
                      onClick={() => void handleNativeShare(shortUrl || shareUrl)}
                      className="inline-flex items-center gap-1 font-semibold text-emerald-600 hover:underline"
                    >
                      <Share2 className="h-3 w-3" />
                      Share via App
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handlePreviewInBrowser(shortUrl || shareUrl)}
                    className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline"
                  >
                    Preview <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-bold text-slate-800">2. Short Link via GitHub Gist (HD Photos)</span>
              <button
                type="button"
                onClick={() => void handleDownloadJson()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Download className="h-3 w-3" />
                Download .json
              </button>
            </div>
            <p className="mb-2 text-[11px] text-slate-500">
              Nếu Note có nhiều ảnh HD: tải file <code>.json</code> → dán vào{' '}
              <a
                href="https://gist.github.com/"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-blue-600 underline"
              >
                gist.github.com
              </a>{' '}
              (Public) → dán link Gist vào đây để lấy link ngắn:
            </p>
            <div className="relative">
              <Link2 className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={gistInput}
                onChange={(e) => setGistInput(e.target.value)}
                placeholder="https://gist.github.com/..."
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs text-slate-800 focus:border-blue-500 focus:outline-none"
              />
            </div>
            {shortGistUrl && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shortGistUrl}
                  className="min-w-0 flex-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 font-mono text-[11px] text-emerald-800"
                />
                <button
                  type="button"
                  disabled={shortening}
                  onClick={() => void handleShorten(shortGistUrl)}
                  className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  title="Rút gọn link Gist"
                >
                  <Scissors className="h-3.5 w-3.5" />
                  Shorten
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy(shortGistUrl, 'gist')}
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
                >
                  {copied === 'gist' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied === 'gist' ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
