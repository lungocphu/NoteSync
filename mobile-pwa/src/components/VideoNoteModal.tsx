import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  CloudUpload,
  ExternalLink,
  Film,
  Link2,
  Loader2,
  Sparkles,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { LocalSession } from '../types';
import { hasStoredGoogleAuth, uploadSharedVideoToDrive } from '../services/driveSync';
import {
  openGooglePhotosMobile,
  readClipboardTextMobile,
} from '../services/shareIntentMobile';
import {
  extractVideoUrlFromText,
  formatBytesCompact,
  isLikelyVideoLink,
  isPrivateGooglePhotosUrl,
  normalizeVideoLinkInput,
} from '../services/videoLinkService';
import { EmbeddedVideoPlayer } from './EmbeddedVideoPlayer';
import { VoiceInputButton } from './VoiceInputButton';

interface VideoNoteModalProps {
  initialMode?: 'file' | 'link';
  initialUrl?: string;
  initialCaption?: string;
  initialFile?: File | null;
  sourceBanner?: string | null;
  sessions?: LocalSession[];
  selectedSessionId?: string;
  onSelectSession?: (sessionId: string) => void;
  onClose: () => void;
  onSave: (opts: {
    blob?: Blob;
    fileExt?: string;
    mimeType?: string;
    videoUrl?: string;
    caption: string;
    targetSessionId?: string;
  }) => Promise<void>;
}

const MAX_VIDEO_MB = 50;
const MODE_STORAGE_KEY = 'notesync_video_modal_last_mode';

function getDefaultMode(
  initialMode?: 'file' | 'link',
  initialUrl?: string,
  initialFile?: File | null
): 'file' | 'link' {
  if (initialMode) return initialMode;
  if (initialUrl?.trim()) return 'link';
  if (initialFile) return 'file';
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'file' || saved === 'link') return saved;
  } catch {
    // ignore
  }
  return 'link';
}

export const VideoNoteModal: React.FC<VideoNoteModalProps> = ({
  initialMode,
  initialUrl,
  initialCaption,
  initialFile,
  sourceBanner,
  sessions,
  selectedSessionId,
  onSelectSession,
  onClose,
  onSave,
}) => {
  const [mode, setMode] = useState<'file' | 'link'>(() =>
    getDefaultMode(initialMode, initialUrl, initialFile)
  );
  const [selectedFile, setSelectedFile] = useState<File | null>(initialFile || null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState(() =>
    initialUrl ? normalizeVideoLinkInput(initialUrl) : ''
  );
  const [caption, setCaption] = useState(initialCaption || '');
  const [targetSessionId, setTargetSessionId] = useState(selectedSessionId || '');
  const [captionFocused, setCaptionFocused] = useState(false);
  const [autoDetectedNote, setAutoDetectedNote] = useState<string | null>(
    sourceBanner || null
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingToDrive, setUploadingToDrive] = useState(false);

  const waitingGooglePhotosRef = useRef(false);
  const lastAutoFilledUrlRef = useRef(initialUrl ? normalizeVideoLinkInput(initialUrl) : '');
  const videoUrlRef = useRef(videoUrl);
  videoUrlRef.current = videoUrl;

  useEffect(() => {
    if (selectedSessionId) setTargetSessionId(selectedSessionId);
  }, [selectedSessionId]);

  useEffect(() => {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  }, [mode]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const applyClipboardVideoLink = useCallback(async (silent: boolean) => {
    const raw = await readClipboardTextMobile({ silent });
    if (!raw) {
      if (!silent) {
        setError('Clipboard đang trống hoặc trình duyệt chưa cấp quyền đọc Clipboard — hãy nhấn giữ vào ô link để Dán.');
      }
      return false;
    }
    const extracted = extractVideoUrlFromText(raw);
    if (!extracted) {
      if (!silent) {
        setError('Không tìm thấy đường dẫn video hợp lệ trong Clipboard.');
      }
      return false;
    }

    if (silent) {
      if (!isLikelyVideoLink(extracted)) return false;
      const forceAfterPhotos = waitingGooglePhotosRef.current;
      if (!forceAfterPhotos && videoUrlRef.current.trim()) return false;
      if (extracted === lastAutoFilledUrlRef.current && videoUrlRef.current.trim() === extracted) {
        return false;
      }
      waitingGooglePhotosRef.current = false;
      lastAutoFilledUrlRef.current = extracted;
      setMode('link');
      setVideoUrl(extracted);
      setError(null);
      setAutoDetectedNote('Đã tự động nhận link video từ Clipboard');
      return true;
    }

    lastAutoFilledUrlRef.current = extracted;
    setMode('link');
    setVideoUrl(extracted);
    setError(null);
    setAutoDetectedNote('Đã dán link video từ Clipboard');
    return true;
  }, []);

  // Auto-detect clipboard video link when opening modal (if no initial file/url)
  useEffect(() => {
    if (initialUrl || initialFile) return;
    void applyClipboardVideoLink(true);
  }, [initialUrl, initialFile, applyClipboardVideoLink]);

  // Auto-detect clipboard when user switches back from Google Photos app / browser
  useEffect(() => {
    const handleReturn = () => {
      void applyClipboardVideoLink(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleReturn();
      }
    };
    window.addEventListener('focus', handleReturn);
    document.addEventListener('visibilitychange', onVisibility);

    let capRemove: (() => Promise<void>) | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          window.setTimeout(handleReturn, 220);
        }
      })
        .then((h) => {
          capRemove = h.remove;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('focus', handleReturn);
      document.removeEventListener('visibilitychange', onVisibility);
      if (capRemove) void capRemove().catch(() => {});
    };
  }, [applyClipboardVideoLink]);

  // Global paste inside modal: automatically extracts URL even if input isn't focused
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.tagName === 'TEXTAREA') return;
      const text = e.clipboardData?.getData('text/plain') || '';
      const extracted = extractVideoUrlFromText(text);
      if (extracted) {
        e.preventDefault();
        setMode('link');
        setVideoUrl(extracted);
        setError(null);
        setAutoDetectedNote('Đã dán & trích xuất link video');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const handleOpenGooglePhotos = async () => {
    setError(null);
    waitingGooglePhotosRef.current = true;
    await openGooglePhotosMobile();
  };

  const handleUrlInputChange = (raw: string) => {
    setError(null);
    // If user pasted Google Photos share message with surrounding text, extract URL immediately
    if (raw.includes('http://') || raw.includes('https://')) {
      const cleaned = normalizeVideoLinkInput(raw);
      if (cleaned !== raw.trim()) {
        setVideoUrl(cleaned);
        setAutoDetectedNote('Đã tự động lọc link từ nội dung dán');
        return;
      }
    }
    setVideoUrl(raw);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
  };

  const isOversizedFile = Boolean(
    selectedFile && selectedFile.size > MAX_VIDEO_MB * 1024 * 1024
  );
  const canUploadToDrive = hasStoredGoogleAuth();

  const handleUploadSelectedFileToDrive = async () => {
    if (!selectedFile || uploadingToDrive || saving) return;
    setError(null);
    setUploadingToDrive(true);
    try {
      const uploaded = await uploadSharedVideoToDrive(
        selectedFile,
        selectedFile.name || 'shared_video.mp4',
        selectedFile.type || 'video/mp4'
      );
      await onSave({
        videoUrl: uploaded.viewUrl,
        caption,
        targetSessionId: targetSessionId || undefined,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Không tải được video lên Google Drive. Hãy kiểm tra kết nối Google Drive trong Cài đặt.'
      );
    } finally {
      setUploadingToDrive(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'file') {
      if (!selectedFile) {
        setError('Hãy chọn 1 video ngắn từ Gallery.');
        return;
      }
      if (selectedFile.size > MAX_VIDEO_MB * 1024 * 1024) {
        setError(
          `Video lớn hơn ${MAX_VIDEO_MB} MB (${formatBytesCompact(selectedFile.size)}). Hãy bấm "Tải lên Drive & chèn link" hoặc dùng link Google Photos.`
        );
        return;
      }
    }
    const cleanUrl = normalizeVideoLinkInput(videoUrl);
    if (mode === 'link' && !cleanUrl) {
      setError('Hãy dán link Google Photos hoặc link video.');
      return;
    }
    setSaving(true);
    try {
      if (mode === 'file' && selectedFile) {
        const dotIdx = selectedFile.name.lastIndexOf('.');
        const ext = dotIdx >= 0 ? selectedFile.name.slice(dotIdx + 1) : 'mp4';
        await onSave({
          blob: selectedFile,
          fileExt: ext,
          mimeType: selectedFile.type || 'video/mp4',
          caption,
          targetSessionId: targetSessionId || undefined,
        });
      } else {
        await onSave({
          videoUrl: cleanUrl,
          caption,
          targetSessionId: targetSessionId || undefined,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save video note');
    } finally {
      setSaving(false);
    }
  };

  const cleanPreviewUrl = normalizeVideoLinkInput(videoUrl);
  const showPrivatePhotosHint =
    mode === 'link' && cleanPreviewUrl.startsWith('http') && isPrivateGooglePhotosUrl(cleanPreviewUrl);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/35 p-3 pt-[max(1rem,env(safe-area-inset-top))] backdrop-blur-xs sm:items-center sm:p-4"
      onClick={() => {
        if (!saving && !uploadingToDrive) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-3 rounded-3xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl sm:p-5"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <Video className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-base font-bold text-slate-900">Chèn Video / Google Photos</h3>
              <p className="text-[11px] text-slate-500">Hỗ trợ Chia sẻ trực tiếp &amp; tự bắt link</p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving || uploadingToDrive}
            onClick={onClose}
            className="rounded-xl bg-slate-100 p-1.5 text-slate-600 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Target Session Picker (shown when arriving from Share Intent with multiple sessions) */}
        {sessions && sessions.length > 1 && (
          <label className="block">
            <span className="mb-1 block text-[11px] font-semibold text-slate-600">
              Chèn vào Ghi chú:
            </span>
            <select
              value={targetSessionId}
              onChange={(e) => {
                setTargetSessionId(e.target.value);
                onSelectSession?.(e.target.value);
              }}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 focus:border-amber-500 focus:bg-white focus:outline-none"
            >
              {sessions.map((s) => (
                <option key={s.session_id} value={s.session_id}>
                  {s.title} ({(s.created_at || '').slice(0, 10)})
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setMode('link');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
              mode === 'link'
                ? 'border-blue-500 bg-blue-50 text-blue-800'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            Google Photos / Link
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('file');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
              mode === 'file'
                ? 'border-purple-500 bg-purple-50 text-purple-800'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            Video từ máy
          </button>
        </div>

        {autoDetectedNote && (
          <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="truncate">{autoDetectedNote}</span>
          </div>
        )}

        {mode === 'link' ? (
          <div className="space-y-2.5">
            {/* Fast Actions: Open Google Photos App + 1-Tap Paste */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleOpenGooglePhotos()}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 active:scale-[0.98]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Mở Google Photos
              </button>
              <button
                type="button"
                onClick={() => void applyClipboardVideoLink(false)}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white shadow-2xs active:scale-[0.98]"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                Dán link nhanh
              </button>
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] font-semibold text-slate-600">
                Link Google Photos / Google Drive / YouTube
              </span>
              <div className="relative flex items-center">
                <input
                  type="text"
                  inputMode="url"
                  value={videoUrl}
                  onChange={(e) => handleUrlInputChange(e.target.value)}
                  placeholder="https://photos.app.goo.gl/... hoặc link Drive"
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-3 pr-8 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
                {videoUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setVideoUrl('');
                      setAutoDetectedNote(null);
                    }}
                    className="absolute right-2 rounded-md p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                    title="Xóa link"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <p className="flex items-start gap-1 text-[10px] leading-snug text-slate-500">
                <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
                <span>
                  Trong app Google Photos: bấm <strong>Chia sẻ → NoteSync</strong> (hoặc{' '}
                  <strong>Tạo đường liên kết</strong> rồi quay lại đây — tự động điền link).
                </span>
              </p>
            </div>

            {showPrivatePhotosHint && (
              <div className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-snug text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  Đây là link riêng tư trên thanh địa chỉ Google Photos. Để xem trực tiếp trong app,
                  hãy chọn <strong>Chia sẻ → Tạo đường liên kết</strong> (<code>photos.app.goo.gl</code>). Bạn vẫn có thể lưu link này để mở nhanh.
                </span>
              </div>
            )}

            {cleanPreviewUrl.startsWith('http') && !captionFocused && (
              <EmbeddedVideoPlayer url={cleanPreviewUrl} compact />
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-center transition hover:border-purple-400">
              <Film className="h-5 w-5 shrink-0 text-purple-600" />
              <span className="truncate text-xs font-semibold text-slate-700">
                {selectedFile
                  ? `${selectedFile.name} (${formatBytesCompact(selectedFile.size)})`
                  : `Chọn video ngắn từ máy (≤ ${MAX_VIDEO_MB} MB)`}
              </span>
              <input
                type="file"
                accept="video/*"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>

            {selectedFile && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-700">
                {isOversizedFile ? (
                  <p className="mb-2 font-semibold text-amber-800">
                    Video lớn hơn {MAX_VIDEO_MB} MB ({formatBytesCompact(selectedFile.size)}). Hãy tải lên Google Drive để chèn link nhẹ, phát mượt trên cả điện thoại và máy tính:
                  </p>
                ) : (
                  <p className="mb-2 text-slate-600">
                    Muốn ghi chú nhẹ hơn? Có thể tải video này lên Google Drive và chèn dưới dạng link:
                  </p>
                )}
                <button
                  type="button"
                  disabled={!canUploadToDrive || uploadingToDrive || saving}
                  onClick={() => void handleUploadSelectedFileToDrive()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                >
                  {uploadingToDrive ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Đang tải video lên Google Drive...
                    </>
                  ) : (
                    <>
                      <CloudUpload className="h-3.5 w-3.5" />
                      {canUploadToDrive
                        ? 'Tải lên Google Drive & chèn link'
                        : 'Kết nối Google Drive để tải video lớn'}
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}

        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-600">
            Caption / Ghi chú
          </span>
          <textarea
            rows={2}
            value={caption}
            onFocus={(e) => {
              setCaptionFocused(true);
              window.setTimeout(() => {
                e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }, 120);
            }}
            onBlur={() => setCaptionFocused(false)}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Mô tả ngắn cho video (tuỳ chọn)..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
          />
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <VoiceInputButton
            showLangToggle
            label="Nói"
            onTranscript={(spoken) =>
              setCaption((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken))
            }
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving || uploadingToDrive}
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-700"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={
                saving ||
                uploadingToDrive ||
                (mode === 'file' ? !selectedFile || isOversizedFile : !cleanPreviewUrl)
              }
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-2xs disabled:opacity-40"
            >
              {saving ? 'Đang lưu...' : 'Chèn Video'}
            </button>
          </div>
        </div>

        {mode === 'file' && previewUrl && !captionFocused && (
          <video
            src={previewUrl}
            controls
            playsInline
            className="max-h-36 w-full rounded-xl bg-slate-100 object-contain"
          />
        )}
      </form>
    </div>
  );
};
