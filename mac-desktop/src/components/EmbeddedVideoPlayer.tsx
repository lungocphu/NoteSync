import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  ExternalLink,
  Film,
  Loader2,
  Play,
  RefreshCw,
  Video,
} from 'lucide-react';
import {
  fetchDriveVideoBlobUrl,
  formatBytesCompact,
  getDrivePreviewIframeUrl,
  isPrivateGooglePhotosUrl,
  parseVideoLink,
  type ResolvedVideoMetadata,
  resolveExternalVideoLink,
} from '../services/videoLinkService';
import { hasStoredDesktopToken } from '../services/driveSyncDesktop';

interface EmbeddedVideoPlayerProps {
  url: string;
  compact?: boolean;
}

const STREAM_DIRECT_THRESHOLD_BYTES = 60 * 1024 * 1024;

export const EmbeddedVideoPlayer: React.FC<EmbeddedVideoPlayerProps> = ({
  url,
  compact = false,
}) => {
  const parsed = useMemo(() => parseVideoLink(url), [url]);
  const [meta, setMeta] = useState<ResolvedVideoMetadata | null>(null);
  const [resolving, setResolving] = useState(false);

  // Playback state — stays false until user clicks Play (zero bandwidth on scroll)
  const [active, setActive] = useState(false);
  const [drivePlayMode, setDrivePlayMode] = useState<'stream' | 'iframe'>(() =>
    hasStoredDesktopToken() ? 'stream' : 'iframe'
  );
  const [driveBlobUrl, setDriveBlobUrl] = useState<string | null>(null);
  const [streamProgress, setStreamProgress] = useState<{
    loaded: number;
    total?: number;
  } | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [candidateIndex, setCandidateIndex] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  const revokeCurrentBlob = () => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setDriveBlobUrl(null);
  };

  useEffect(() => {
    abortRef.current?.abort();
    revokeCurrentBlob();
    setActive(false);
    setStreamProgress(null);
    setStreamError(null);
    setCandidateIndex(0);
    setMeta(null);

    if (!url.trim().startsWith('http')) return;

    let cancelled = false;
    setResolving(true);
    resolveExternalVideoLink(url)
      .then((resolved) => {
        if (cancelled) return;
        setMeta(resolved);
        if (
          resolved.kind === 'google_drive' &&
          resolved.sizeBytes &&
          resolved.sizeBytes > STREAM_DIRECT_THRESHOLD_BYTES
        ) {
          setDrivePlayMode('iframe');
        }
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokeCurrentBlob();
    };
  }, []);

  const startDriveDirectStream = async (fileId: string) => {
    abortRef.current?.abort();
    revokeCurrentBlob();
    setStreamError(null);
    setStreamProgress({ loaded: 0, total: meta?.sizeBytes });

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const objUrl = await fetchDriveVideoBlobUrl(
        fileId,
        (loaded, total) => setStreamProgress({ loaded, total: total ?? meta?.sizeBytes }),
        ac.signal
      );
      blobUrlRef.current = objUrl;
      setDriveBlobUrl(objUrl);
      setStreamProgress(null);
    } catch (err) {
      if (ac.signal.aborted) return;
      setStreamProgress(null);
      setStreamError(
        err instanceof Error ? err.message : 'Không stream trực tiếp được — thử Drive Player.'
      );
    }
  };

  const handleActivatePlay = async (forceRefresh = false) => {
    setActive(true);
    setStreamError(null);
    const kind = meta?.kind || parsed.kind;
    const driveId = meta?.driveFileId || parsed.driveFileId;

    if (kind === 'google_drive' && driveId) {
      if (drivePlayMode === 'stream' && hasStoredDesktopToken()) {
        await startDriveDirectStream(driveId);
      }
      return;
    }

    if (
      (kind === 'google_photos' || kind === 'generic') &&
      (forceRefresh || !meta || meta.streamUrls.length === 0)
    ) {
      setResolving(true);
      const fresh = await resolveExternalVideoLink(url, true);
      setMeta(fresh);
      setResolving(false);
      if (fresh.streamUrls.length === 0) {
        setStreamError(
          isPrivateGooglePhotosUrl(parsed.rawUrl)
            ? 'Link Google Photos riêng tư (từ thanh địa chỉ). Hãy dùng Chia sẻ → Tạo đường liên kết (photos.app.goo.gl) để phát trực tiếp trong app, hoặc bấm Mở link ngoài.'
            : 'Không trích xuất được luồng MP4 trực tiếp (link có thể ở chế độ riêng tư). Bạn có thể mở thử ngoài trình duyệt.'
        );
      }
    }
  };

  const handleSwitchDriveMode = (nextMode: 'stream' | 'iframe') => {
    const driveId = meta?.driveFileId || parsed.driveFileId;
    setDrivePlayMode(nextMode);
    setStreamError(null);
    if (nextMode === 'iframe') {
      abortRef.current?.abort();
      setStreamProgress(null);
    } else if (nextMode === 'stream' && driveId && active && !driveBlobUrl) {
      void startDriveDirectStream(driveId);
    }
  };

  const effectiveKind = meta?.kind || parsed.kind;
  const driveId = meta?.driveFileId || parsed.driveFileId;
  const activeStreamUrl =
    effectiveKind === 'direct_video'
      ? parsed.rawUrl
      : meta?.streamUrls?.[candidateIndex] || null;

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
      {/* Compact Header Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
            <Video className="h-2.5 w-2.5" />
            {parsed.label}
          </span>
          <span className="truncate text-[11px] font-medium text-slate-700">
            {meta?.title || parsed.rawUrl}
          </span>
          {meta?.sizeBytes && (
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 tabular-nums">
              {formatBytesCompact(meta.sizeBytes)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {effectiveKind === 'google_drive' && driveId && (
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[10px] font-semibold">
              <button
                type="button"
                onClick={() => handleSwitchDriveMode('stream')}
                className={`rounded px-1.5 py-0.5 ${
                  drivePlayMode === 'stream'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600'
                }`}
                title="Stream qua OAuth Google Drive API (phát được file riêng tư)"
              >
                Stream
              </button>
              <button
                type="button"
                onClick={() => handleSwitchDriveMode('iframe')}
                className={`rounded px-1.5 py-0.5 ${
                  drivePlayMode === 'iframe'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600'
                }`}
                title="Drive Preview Player (phát nhanh video lớn / chia sẻ)"
              >
                Drive Player
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void invoke('open_external_url', { url: parsed.rawUrl })}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title="Mở link gốc nếu cần"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 16:9 Embedded Video Frame */}
      <div
        className={`relative w-full bg-slate-100 ${
          compact ? 'aspect-video max-h-40' : 'aspect-video max-h-72'
        }`}
      >
        {!active ? (
          <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
            {meta?.thumbnailUrl && (
              <img
                src={meta.thumbnailUrl}
                alt={meta.title || parsed.label}
                className="h-full w-full object-cover"
              />
            )}
            <div
              className={`absolute inset-0 flex flex-col items-center justify-center gap-2 ${
                meta?.thumbnailUrl ? 'bg-slate-900/20' : 'bg-slate-100'
              }`}
            >
              <button
                type="button"
                onClick={() => void handleActivatePlay()}
                className="inline-flex items-center gap-2 rounded-full bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg transition hover:bg-amber-400 active:scale-95"
              >
                {resolving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4 fill-slate-950" />
                )}
                Phát video ngay
              </button>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                  meta?.thumbnailUrl
                    ? 'bg-white/90 text-slate-800 shadow-2xs'
                    : 'text-slate-500'
                }`}
              >
                Stream khi bấm · Không tự tải nền
              </span>
            </div>
          </div>
        ) : effectiveKind === 'google_drive' && driveId ? (
          drivePlayMode === 'iframe' ? (
            <iframe
              src={getDrivePreviewIframeUrl(driveId)}
              allow="autoplay; fullscreen"
              allowFullScreen
              className="h-full w-full border-0 bg-white"
              title={meta?.title || 'Google Drive Video'}
            />
          ) : driveBlobUrl ? (
            <video
              src={driveBlobUrl}
              controls
              autoPlay
              playsInline
              className="h-full w-full bg-slate-100 object-contain"
            />
          ) : streamProgress ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
              <div className="text-xs font-semibold text-slate-700 tabular-nums">
                Đang stream từ Google Drive... {formatBytesCompact(streamProgress.loaded)}
                {streamProgress.total ? ` / ${formatBytesCompact(streamProgress.total)}` : ''}
              </div>
              <button
                type="button"
                onClick={() => handleSwitchDriveMode('iframe')}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                Chuyển sang Drive Player (tức thì)
              </button>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
              <AlertCircle className="h-5 w-5 text-amber-600" />
              <p className="text-xs text-slate-700">
                {streamError || 'Chưa kết nối Drive OAuth để stream trực tiếp.'}
              </p>
              <button
                type="button"
                onClick={() => handleSwitchDriveMode('iframe')}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Mở bằng Drive Player nhúng
              </button>
            </div>
          )
        ) : effectiveKind === 'youtube' && parsed.youtubeId ? (
          <iframe
            src={`https://www.youtube.com/embed/${encodeURIComponent(parsed.youtubeId)}?autoplay=1`}
            allow="autoplay; encrypted-media; fullscreen"
            allowFullScreen
            className="h-full w-full border-0"
            title="YouTube Video"
          />
        ) : !streamError && activeStreamUrl ? (
          <video
            key={activeStreamUrl}
            src={activeStreamUrl}
            poster={meta?.thumbnailUrl}
            controls
            autoPlay
            playsInline
            onError={() => {
              if (meta?.streamUrls && candidateIndex + 1 < meta.streamUrls.length) {
                setCandidateIndex((i) => i + 1);
              } else {
                setStreamError(
                  'Không phát được luồng video trực tiếp (có thể link Google Photos yêu cầu quyền riêng tư hoặc hết hạn).'
                );
              }
            }}
            className="h-full w-full bg-slate-100 object-contain"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            {resolving ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                <span className="text-xs text-slate-600">Đang giải mã link stream...</span>
              </>
            ) : (
              <>
                <Film className="h-5 w-5 text-slate-400" />
                <p className="max-w-xs text-xs text-slate-600">
                  {streamError ||
                    'Nguồn video này chưa hỗ trợ phát trực tiếp trong app.'}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCandidateIndex(0);
                      void handleActivatePlay(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Thử lại
                  </button>
                  <button
                    type="button"
                    onClick={() => void invoke('open_external_url', { url: parsed.rawUrl })}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Mở link ngoài
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
