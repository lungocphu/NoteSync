import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  Film,
  Link2,
  MessageCircle,
  Sparkles,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  activateZaloApp,
  loadZaloVideoAsFile,
  type ZaloMediaItem,
} from '../services/imageImportDesktop';
import {
  extractVideoUrlFromText,
  formatBytesCompact,
  isLikelyVideoLink,
  isPrivateGooglePhotosUrl,
  normalizeVideoLinkInput,
} from '../services/videoLinkService';
import { EmbeddedVideoPlayer } from './EmbeddedVideoPlayer';
import { ZaloMediaPickerPanel } from './ZaloMediaPickerPanel';

interface VideoNoteModalProps {
  initialMode?: 'file' | 'link' | 'zalo';
  initialUrl?: string;
  initialVideoFile?: File;
  initialCaption?: string;
  sourceBanner?: string | null;
  onClose: () => void;
  onSave: (opts: {
    videoFile?: File;
    videoUrl?: string;
    caption: string;
  }) => Promise<void>;
}

const MAX_VIDEO_MB = 50;
const MODE_STORAGE_KEY = 'notesync_desktop_video_modal_last_mode';

function getDefaultMode(
  initialMode?: 'file' | 'link' | 'zalo',
  initialUrl?: string,
  initialVideoFile?: File
): 'file' | 'link' | 'zalo' {
  if (initialMode) return initialMode;
  if (initialVideoFile) return 'file';
  if (initialUrl?.trim()) return 'link';
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'file' || saved === 'link' || saved === 'zalo') return saved;
  } catch {
    // ignore
  }
  return 'link';
}

export async function readDesktopClipboardText(): Promise<string> {
  try {
    const nativeText = await invoke<string>('read_clipboard_text');
    if (nativeText && nativeText.trim()) return nativeText.trim();
  } catch {
    // Fallback to Web Clipboard API
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    try {
      return (await navigator.clipboard.readText()).trim();
    } catch {
      return '';
    }
  }
  return '';
}

export const VideoNoteModal: React.FC<VideoNoteModalProps> = ({
  initialMode,
  initialUrl,
  initialVideoFile,
  initialCaption,
  sourceBanner,
  onClose,
  onSave,
}) => {
  const [mode, setMode] = useState<'file' | 'link' | 'zalo'>(() =>
    getDefaultMode(initialMode, initialUrl, initialVideoFile)
  );
  const [videoFile, setVideoFile] = useState<File | null>(() => initialVideoFile || null);
  const [videoLinkInput, setVideoLinkInput] = useState(() =>
    initialUrl ? normalizeVideoLinkInput(initialUrl) : ''
  );
  const [caption, setCaption] = useState(initialCaption || '');
  const [autoDetectedNote, setAutoDetectedNote] = useState<string | null>(
    sourceBanner || null
  );
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const waitingGooglePhotosRef = useRef(false);
  const lastAutoFilledUrlRef = useRef(initialUrl ? normalizeVideoLinkInput(initialUrl) : '');
  const videoLinkRef = useRef(videoLinkInput);
  videoLinkRef.current = videoLinkInput;

  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || '');
  const pasteKey = isMac ? '⌘V' : 'Ctrl+V';

  useEffect(() => {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  }, [mode]);

  const applyClipboardVideoLink = useCallback(async (silent: boolean) => {
    const raw = await readDesktopClipboardText();
    if (!raw) {
      if (!silent) {
        setError(`Clipboard đang trống — hãy copy link trong Google Photos rồi nhấn ${pasteKey}.`);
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
      if (!forceAfterPhotos && videoLinkRef.current.trim()) return false;
      if (extracted === lastAutoFilledUrlRef.current && videoLinkRef.current.trim() === extracted) {
        return false;
      }
      waitingGooglePhotosRef.current = false;
      lastAutoFilledUrlRef.current = extracted;
      setMode('link');
      setVideoLinkInput(extracted);
      setError(null);
      setAutoDetectedNote('Đã tự động nhận link video từ Clipboard');
      return true;
    }

    lastAutoFilledUrlRef.current = extracted;
    setMode('link');
    setVideoLinkInput(extracted);
    setError(null);
    setAutoDetectedNote('Đã dán link video từ Clipboard');
    return true;
  }, [pasteKey]);

  // Auto-detect clipboard video link when modal opens (if no initial URL)
  useEffect(() => {
    if (initialUrl) return;
    void applyClipboardVideoLink(true);
  }, [initialUrl, applyClipboardVideoLink]);

  // Auto-detect clipboard when user switches back from Chrome/Safari/Google Photos
  useEffect(() => {
    const onFocus = () => {
      void applyClipboardVideoLink(true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [applyClipboardVideoLink]);

  // Global Cmd+V / Ctrl+V and Escape inside modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.tagName === 'TEXTAREA') return;
      const text = e.clipboardData?.getData('text/plain') || '';
      const extracted = extractVideoUrlFromText(text);
      if (extracted) {
        e.preventDefault();
        setMode('link');
        setVideoLinkInput(extracted);
        setError(null);
        setAutoDetectedNote('Đã dán & trích xuất link video');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [onClose, saving]);

  const handleOpenGooglePhotos = () => {
    setError(null);
    waitingGooglePhotosRef.current = true;
    void invoke('open_external_url', { url: 'https://photos.google.com' });
  };

  const handleUrlInputChange = (raw: string) => {
    setError(null);
    if (raw.includes('http://') || raw.includes('https://')) {
      const cleaned = normalizeVideoLinkInput(raw);
      if (cleaned !== raw.trim()) {
        setVideoLinkInput(cleaned);
        setAutoDetectedNote('Đã tự động lọc link từ nội dung dán');
        return;
      }
    }
    setVideoLinkInput(raw);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    setError(null);

    const droppedFiles = Array.from(e.dataTransfer.files || []).filter((f) =>
      f.type.startsWith('video/')
    );
    if (droppedFiles.length > 0) {
      const f = droppedFiles[0];
      if (f.size > MAX_VIDEO_MB * 1024 * 1024) {
        setError(
          `Video quá lớn (${formatBytesCompact(f.size)} > ${MAX_VIDEO_MB} MB). Hãy dùng link Google Photos hoặc Google Drive.`
        );
        return;
      }
      setMode('file');
      setVideoFile(f);
      setAutoDetectedNote(`Đã nhận video kéo thả: ${f.name}`);
      return;
    }

    const uriList = e.dataTransfer.getData('text/uri-list') || '';
    const plain = e.dataTransfer.getData('text/plain') || '';
    const html = e.dataTransfer.getData('text/html') || '';
    const hrefMatch = /href=["'](https?:\/\/[^"']+)["']/i.exec(html);
    const extracted =
      extractVideoUrlFromText(uriList) ||
      extractVideoUrlFromText(plain) ||
      (hrefMatch ? extractVideoUrlFromText(hrefMatch[1]) : null);

    if (extracted) {
      setMode('link');
      setVideoLinkInput(extracted);
      setAutoDetectedNote('Đã nhận link video được kéo thả');
    } else {
      setError('Không nhận diện được link hoặc file video được kéo thả.');
    }
  };

  const handleSelectZaloVideo = async (item: ZaloMediaItem) => {
    setError(null);
    const file = await loadZaloVideoAsFile(item);
    setVideoFile(file);
    setMode('file');
    setAutoDetectedNote(`Đã nạp video từ Zalo: ${file.name} (${formatBytesCompact(file.size)})`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'zalo') {
      if (!videoFile) {
        setError('Hãy chọn 1 video ngắn từ danh sách Zalo.');
        return;
      }
    }
    if (mode === 'file' && !videoFile) {
      setError('Hãy chọn 1 file video ngắn.');
      return;
    }
    const cleanUrl = normalizeVideoLinkInput(videoLinkInput);
    if (mode === 'link' && !cleanUrl) {
      setError('Hãy dán link Google Photos hoặc link video.');
      return;
    }
    setSaving(true);
    try {
      await onSave({
        videoFile: mode !== 'link' ? videoFile || undefined : undefined,
        videoUrl: mode === 'link' ? cleanUrl : undefined,
        caption,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const cleanPreviewUrl = normalizeVideoLinkInput(videoLinkInput);
  const showPrivatePhotosHint =
    mode === 'link' &&
    cleanPreviewUrl.startsWith('http') &&
    isPrivateGooglePhotosUrl(cleanPreviewUrl);

  return (
    <div
      onClick={() => {
        if (!saving) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingOver(true);
        }}
        onDragLeave={(e) => {
          e.stopPropagation();
          setIsDraggingOver(false);
        }}
        onDrop={handleDrop}
        onSubmit={handleSubmit}
        className={`w-full max-w-lg space-y-3 rounded-2xl border bg-white p-4 text-xs text-slate-900 shadow-2xl transition ${
          isDraggingOver ? 'border-blue-500 ring-2 ring-blue-200' : 'border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <Video className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Chèn Video / Google Photos</h3>
              <p className="text-[11px] text-slate-500">
                Kéo thả link, nhấn {pasteKey} hoặc tự bắt link từ Google Photos
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => {
              setMode('link');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition ${
              mode === 'link'
                ? 'border-blue-500 bg-blue-50 text-blue-800'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            <Link2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Photos / Link</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('zalo');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition ${
              mode === 'zalo'
                ? 'border-blue-600 bg-blue-50 text-blue-800'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            <MessageCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Từ Zalo</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('file');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition ${
              mode === 'file'
                ? 'border-purple-500 bg-purple-50 text-purple-800'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            <Upload className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Từ máy tính</span>
          </button>
        </div>

        {autoDetectedNote && (
          <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="truncate">{autoDetectedNote}</span>
          </div>
        )}

        {mode === 'link' ? (
          <div className="space-y-2.5">
            {/* Fast Actions: Open Google Photos + 1-Click Paste */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleOpenGooglePhotos}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Mở Google Photos
              </button>
              <button
                type="button"
                onClick={() => void applyClipboardVideoLink(false)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white shadow-2xs hover:bg-blue-700"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                Dán link ({pasteKey})
              </button>
            </div>

            <div className="space-y-1">
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={videoLinkInput}
                  onChange={(e) => handleUrlInputChange(e.target.value)}
                  placeholder="https://photos.app.goo.gl/... hoặc https://drive.google.com/file/d/..."
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 py-1.5 pl-2.5 pr-8 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
                {videoLinkInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setVideoLinkInput('');
                      setAutoDetectedNote(null);
                    }}
                    className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                    title="Xóa link"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <p className="flex items-start gap-1 text-[10px] leading-snug text-slate-500">
                <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
                <span>
                  Mẹo: Trong Google Photos chọn <strong>Chia sẻ → Tạo đường liên kết</strong> rồi
                  quay lại NoteSync — app sẽ tự nhận link ngay. Hoặc kéo thả link từ trình duyệt vào
                  đây.
                </span>
              </p>
            </div>

            {showPrivatePhotosHint && (
              <div className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-snug text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  Đây là link riêng tư trên thanh địa chỉ Google Photos. Để xem trực tiếp trong
                  NoteSync, hãy dùng <strong>Chia sẻ → Tạo đường liên kết</strong> (
                  <code>photos.app.goo.gl</code>). Bạn vẫn có thể lưu link này để mở nhanh.
                </span>
              </div>
            )}

            {cleanPreviewUrl.startsWith('http') && (
              <EmbeddedVideoPlayer url={cleanPreviewUrl} compact />
            )}
          </div>
        ) : mode === 'zalo' ? (
          <ZaloMediaPickerPanel
            kind="video"
            onSelectVideo={handleSelectZaloVideo}
            onOpenZaloAndWatch={() => {
              void activateZaloApp().catch((err) =>
                setError(err instanceof Error ? err.message : String(err))
              );
            }}
          />
        ) : (
          <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-4 text-center hover:border-purple-400">
            <Film className="h-5 w-5 text-purple-600" />
            <span className="font-semibold text-slate-700">
              {videoFile
                ? `${videoFile.name} (${formatBytesCompact(videoFile.size)})`
                : `Chọn hoặc kéo thả video ngắn (≤ ${MAX_VIDEO_MB} MB)`}
            </span>
            <input
              type="file"
              accept="video/*"
              onChange={(e) => {
                setError(null);
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > MAX_VIDEO_MB * 1024 * 1024) {
                  setError(
                    'Video quá lớn (> 50 MB). Hãy chọn video ngắn hơn hoặc dùng link Google Photos.'
                  );
                  return;
                }
                setVideoFile(f);
              }}
              className="hidden"
            />
          </label>
        )}

        <textarea
          rows={2}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Caption / ghi chú cho video..."
          className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
        />

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
          >
            Hủy
          </button>
          <button
            type="submit"
            disabled={saving || (mode === 'link' ? !cleanPreviewUrl : !videoFile)}
            className="rounded-lg bg-amber-500 px-3.5 py-1.5 font-bold text-slate-950 shadow-2xs hover:bg-amber-400 disabled:opacity-40"
          >
            {saving ? 'Đang lưu...' : 'Chèn Video'}
          </button>
        </div>
      </form>
    </div>
  );
};
