import React, { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import {
  ArrowRight,
  Camera,
  Check,
  ClipboardPaste,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import {
  extractImageFromDropMobile,
  extractImageFromPasteEventMobile,
  fetchRemoteImageAsBlobMobile,
  isImageFileLikeMobile,
  readClipboardImageMobile,
} from '../services/imageImportMobile';

interface ReplaceImageModalProps {
  currentImageSrc?: string;
  initialCaption: string;
  onCancel: () => void;
  onConfirm: (blob: Blob, caption: string) => Promise<void>;
}

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export const ReplaceImageModal: React.FC<ReplaceImageModalProps> = ({
  currentImageSrc,
  initialCaption,
  onCancel,
  onConfirm,
}) => {
  const [replacementBlob, setReplacementBlob] = useState<Blob | null>(null);
  const [replacementPreview, setReplacementPreview] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState('');
  const [caption, setCaption] = useState(initialCaption);
  const [urlInput, setUrlInput] = useState('');
  const [loadingSource, setLoadingSource] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const captionInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!replacementBlob) {
      setReplacementPreview(null);
      return;
    }
    const url = URL.createObjectURL(replacementBlob);
    setReplacementPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [replacementBlob]);

  const handleLoadUrl = async (rawUrl?: string) => {
    const target = (rawUrl ?? urlInput).trim();
    if (!target) {
      setError('Vui lòng nhập hoặc dán link Google Photos / URL ảnh.');
      return;
    }
    setLoadingSource(true);
    setError(null);
    try {
      const res = await fetchRemoteImageAsBlobMobile(target);
      setReplacementBlob(res.blob);
      setSourceLabel(res.sourceLabel);
    } catch (err) {
      setError(formatErr(err, 'Không tải được ảnh từ đường dẫn này.'));
    } finally {
      setLoadingSource(false);
    }
  };

  const handleClipboardButton = async () => {
    setLoadingSource(true);
    setError(null);
    try {
      const res = await readClipboardImageMobile();
      if (!res) {
        setError(
          'Clipboard chưa có hình ảnh hoặc link ảnh. Bạn có thể copy ảnh / link rồi dán vào ô bên dưới hoặc kéo thả ảnh.'
        );
        return;
      }
      setReplacementBlob(res.blob);
      setSourceLabel(res.sourceLabel);
    } catch (err) {
      setError(formatErr(err, 'Không đọc được Clipboard. Hãy thử dán trực tiếp vào ô bên dưới.'));
    } finally {
      setLoadingSource(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onCancel();
    };
    const onWindowPaste = async (e: ClipboardEvent) => {
      if (e.defaultPrevented || saving) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const isCaptionFocused = activeEl === captionInputRef.current;
      const isUrlFocused = activeEl === urlInputRef.current;
      const dt = e.clipboardData;

      if (isCaptionFocused && dt) {
        const hasImage =
          Array.from(dt.items || []).some((it) => it.type.startsWith('image/')) ||
          Array.from(dt.files || []).some((f) => isImageFileLikeMobile(f));
        const plain = (dt.getData('text/plain') || '').trim();
        if (!hasImage && plain && !plain.startsWith('http://') && !plain.startsWith('https://')) {
          return;
        }
      }

      if (isUrlFocused && dt) {
        const hasImage =
          Array.from(dt.items || []).some((it) => it.type.startsWith('image/')) ||
          Array.from(dt.files || []).some((f) => isImageFileLikeMobile(f));
        const plain = (dt.getData('text/plain') || '').trim();
        if (!hasImage && (plain.startsWith('https://') || plain.startsWith('http://'))) {
          setTimeout(() => void handleLoadUrl(plain), 0);
          return;
        }
      }

      e.preventDefault();
      setLoadingSource(true);
      setError(null);
      try {
        const res = await extractImageFromPasteEventMobile(e, true);
        if (!res) {
          setError('Clipboard hiện không có hình ảnh hoặc link ảnh hợp lệ.');
          return;
        }
        setReplacementBlob(res.blob);
        setSourceLabel(res.sourceLabel);
      } catch (err) {
        setError(formatErr(err, 'Không dán được ảnh từ Clipboard.'));
      } finally {
        setLoadingSource(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onWindowPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onWindowPaste);
    };
  }, [onCancel, saving]);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    setLoadingSource(true);
    setError(null);
    try {
      const res = await extractImageFromDropMobile(e.dataTransfer);
      if (res) {
        setReplacementBlob(res.blob);
        setSourceLabel(res.sourceLabel);
      } else {
        setError('Không nhận diện được hình ảnh được kéo thả.');
      }
    } catch (err) {
      setError(formatErr(err, 'Không tải được ảnh được kéo thả.'));
    } finally {
      setLoadingSource(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, label: string) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setReplacementBlob(file);
    setSourceLabel(label);
  };

  const handleOpenGooglePhotos = async () => {
    const url = 'https://photos.google.com';
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replacementBlob || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm(replacementBlob, caption);
    } catch (err) {
      setError(formatErr(err, 'Không thể lưu ảnh thay thế.'));
      setSaving(false);
    }
  };

  return (
    <div
      onClick={() => {
        if (!saving) onCancel();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-3 backdrop-blur-xs"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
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
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <ImagePlus className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Thay thế hình ảnh</h3>
              <p className="text-[11px] text-slate-500">Giữ nguyên vị trí &amp; timestamp</p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => handleFileChange(e, 'Thư viện / Tệp')}
            className="hidden"
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => handleFileChange(e, 'Camera')}
            className="hidden"
          />

          {/* Dropzone & Preview */}
          <div
            className={`rounded-xl border-2 border-dashed p-3 transition ${
              isDraggingOver ? 'border-blue-500 bg-blue-50' : 'border-slate-300 bg-slate-50'
            }`}
          >
            {loadingSource ? (
              <div className="flex h-32 flex-col items-center justify-center gap-2 text-xs font-semibold text-blue-700">
                <Loader2 className="h-6 w-6 animate-spin" />
                <span>Đang nạp hình ảnh...</span>
              </div>
            ) : replacementPreview ? (
              <div className="space-y-2.5">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <div className="flex flex-col items-center gap-1 rounded-lg border border-slate-200 bg-white p-1.5">
                    <span className="text-[10px] font-semibold uppercase text-slate-400">
                      Ảnh cũ
                    </span>
                    {currentImageSrc ? (
                      <img
                        src={currentImageSrc}
                        alt="Ảnh cũ"
                        className="h-24 w-full rounded bg-slate-100 object-contain"
                      />
                    ) : (
                      <div className="flex h-24 w-full items-center justify-center rounded bg-slate-100 text-[10px] text-slate-400">
                        Không có preview
                      </div>
                    )}
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-amber-500" />
                  <div className="flex flex-col items-center gap-1 rounded-lg border border-blue-200 bg-white p-1.5">
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-bold uppercase text-blue-700">
                        Ảnh mới
                      </span>
                      {sourceLabel && (
                        <span className="rounded bg-blue-50 px-1 py-0.5 text-[9px] font-bold text-blue-700">
                          {sourceLabel}
                        </span>
                      )}
                    </div>
                    <img
                      src={replacementPreview}
                      alt="Ảnh mới"
                      className="h-24 w-full rounded bg-slate-100 object-contain"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    Kéo thả hoặc dán ảnh khác nếu muốn đổi
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setReplacementBlob(null);
                      setSourceLabel('');
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                  >
                    Chọn lại
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 py-1 text-center">
                <p className="text-xs font-semibold text-slate-700">
                  {isDraggingOver
                    ? 'Thả ảnh vào đây để thay thế ngay!'
                    : 'Dán từ Clipboard, kéo thả từ ứng dụng khác (iPad Split View), hoặc chọn ảnh'}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleClipboardButton()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white shadow-2xs active:scale-[0.98]"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    Dán Clipboard
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 active:scale-[0.98]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Thư viện / File
                  </button>
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 active:scale-[0.98]"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Chụp ảnh mới
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenGooglePhotos()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 active:scale-[0.98]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Google Photos
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Google Photos / Drive / URL input */}
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
              <Link2 className="h-3.5 w-3.5 text-blue-600" />
              Dán ảnh trực tiếp hoặc link Google Photos / Drive / URL
            </label>
            <div className="flex items-center gap-1.5">
              <input
                ref={urlInputRef}
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleLoadUrl();
                  }
                }}
                placeholder="https://photos.app.goo.gl/... hoặc nhấn giữ để Paste ảnh"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={loadingSource || !urlInput.trim()}
                onClick={() => void handleLoadUrl()}
                className="shrink-0 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 disabled:opacity-40"
              >
                Tải ảnh
              </button>
            </div>
          </div>

          <input
            ref={captionInputRef}
            type="text"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Caption / ghi chú cho ảnh..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
          />

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-700">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className="rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-700"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!replacementBlob || saving || loadingSource}
              className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-40"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {saving ? 'Đang lưu...' : 'Lưu thay thế'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
