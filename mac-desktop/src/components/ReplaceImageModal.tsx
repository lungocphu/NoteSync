import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  MessageCircle,
  Upload,
  X,
} from 'lucide-react';
import {
  activateZaloApp,
  extractDropImageOrLink,
  extractImageFromPasteEvent,
  fetchRemoteImageAsBlob,
  isExternalImageDrag,
  isImageFileLike,
  labelForImageUrl,
  loadZaloImageAsBlob,
  normalizeBrowserFileToBlob,
  readClipboardImageAsBlob,
  readClipboardImageSnapshot,
  resolveClipboardSnapshotToImage,
  type ZaloMediaItem,
} from '../services/imageImportDesktop';
import { ZaloMediaPickerPanel } from './ZaloMediaPickerPanel';

const IMAGE_SIZES = [
  { label: 'Original', value: 0 },
  { label: '1600px', value: 1600 },
  { label: '1024px', value: 1024 },
  { label: '640px', value: 640 },
] as const;

interface ReplaceImageModalProps {
  currentImageSrc?: string;
  initialCaption: string;
  initialMaxWidth: number;
  onCancel: () => void;
  onConfirm: (payload: {
    blob?: Blob;
    imageUrl?: string;
    caption: string;
    maxWidth: number;
  }) => Promise<void>;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export const ReplaceImageModal: React.FC<ReplaceImageModalProps> = ({
  currentImageSrc,
  initialCaption,
  initialMaxWidth,
  onCancel,
  onConfirm,
}) => {
  const [replacementBlob, setReplacementBlob] = useState<Blob | null>(null);
  const [replacementUrl, setReplacementUrl] = useState<string | null>(null);
  const [replacementPreview, setReplacementPreview] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [caption, setCaption] = useState(initialCaption);
  const [maxWidth, setMaxWidth] = useState(initialMaxWidth);
  const [urlInput, setUrlInput] = useState('');
  const [loadingSource, setLoadingSource] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoNotice, setAutoNotice] = useState<string | null>(null);
  const [waitingGooglePhotos, setWaitingGooglePhotos] = useState(false);
  const [waitingZalo, setWaitingZalo] = useState(false);
  const [showZaloPicker, setShowZaloPicker] = useState(false);
  const [isHtmlDraggingOver, setIsHtmlDraggingOver] = useState(false);

  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);
  const pasteKey = isMac ? '⌘V' : 'Ctrl+V';
  const copyKey = isMac ? '⌘C' : 'Ctrl+C';

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const captionInputRef = useRef<HTMLInputElement | null>(null);
  const waitingGooglePhotosRef = useRef(false);
  const waitingZaloRef = useRef(false);
  const clipboardBaselineRef = useRef<string>('empty');
  const loadingSourceRef = useRef(false);
  loadingSourceRef.current = loadingSource;
  const savingRef = useRef(false);
  savingRef.current = saving;

  useEffect(() => {
    if (!replacementBlob) {
      setReplacementPreview(null);
      return;
    }
    const url = URL.createObjectURL(replacementBlob);
    setReplacementPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [replacementBlob]);

  const handleOpenGooglePhotos = async () => {
    setError(null);
    setAutoNotice(null);
    const snap = await readClipboardImageSnapshot();
    clipboardBaselineRef.current = snap.fingerprint;
    waitingZaloRef.current = false;
    setWaitingZalo(false);
    waitingGooglePhotosRef.current = true;
    setWaitingGooglePhotos(true);
    void invoke('open_external_url', { url: 'https://photos.google.com' });
  };

  const handleOpenZaloAndWatch = async () => {
    setError(null);
    setAutoNotice(null);
    const snap = await readClipboardImageSnapshot();
    clipboardBaselineRef.current = snap.fingerprint;
    waitingGooglePhotosRef.current = false;
    setWaitingGooglePhotos(false);
    waitingZaloRef.current = true;
    setWaitingZalo(true);
    try {
      await activateZaloApp();
    } catch (err) {
      waitingZaloRef.current = false;
      setWaitingZalo(false);
      setError(formatErrorMessage(err, 'Không mở được ứng dụng Zalo.'));
    }
  };

  const handleSelectZaloImage = async (selected: ZaloMediaItem[]) => {
    const first = selected[0];
    if (!first) return;
    setError(null);
    const res = await loadZaloImageAsBlob(first);
    setReplacementBlob(res.blob);
    setReplacementUrl(null);
    setSourceLabel(res.sourceLabel);
    setShowZaloPicker(false);
    setAutoNotice('Đã nạp ảnh từ Zalo — sẵn sàng thay thế');
  };

  useEffect(() => {
    const onFocus = async () => {
      const fromZalo = waitingZaloRef.current;
      const fromPhotos = waitingGooglePhotosRef.current;
      if ((!fromPhotos && !fromZalo) || savingRef.current || loadingSourceRef.current) {
        return;
      }
      const snap = await readClipboardImageSnapshot();
      if (snap.fingerprint === 'empty' || snap.fingerprint === clipboardBaselineRef.current) {
        return;
      }
      setLoadingSource(true);
      setError(null);
      try {
        const res = await resolveClipboardSnapshotToImage(snap);
        clipboardBaselineRef.current = snap.fingerprint;
        if (res) {
          waitingGooglePhotosRef.current = false;
          setWaitingGooglePhotos(false);
          waitingZaloRef.current = false;
          setWaitingZalo(false);
          setReplacementBlob(res.blob);
          setReplacementUrl(null);
          setSourceLabel(fromZalo ? 'Zalo / Clipboard' : res.sourceLabel);
          setAutoNotice(
            fromZalo
              ? 'Đã tự động nhận ảnh từ Zalo / Clipboard'
              : 'Đã tự động nhận ảnh từ Google Photos / Clipboard'
          );
        }
      } catch (err) {
        clipboardBaselineRef.current = snap.fingerprint;
        const fallbackUrl = snap.raw.kind === 'url' ? snap.raw.url?.trim() : '';
        if (fallbackUrl && (fallbackUrl.startsWith('https://') || fallbackUrl.startsWith('http://'))) {
          waitingGooglePhotosRef.current = false;
          setWaitingGooglePhotos(false);
          waitingZaloRef.current = false;
          setWaitingZalo(false);
          setReplacementBlob(null);
          setReplacementUrl(fallbackUrl);
          setSourceLabel(`${labelForImageUrl(fallbackUrl)} (Link chia sẻ)`);
          setAutoNotice('Đã nhận link ảnh chia sẻ — sẵn sàng thay thế');
        } else {
          setError(
            formatErrorMessage(
              err,
              fromZalo
                ? 'Không tải được ảnh từ Zalo.'
                : 'Không tải được ảnh từ Google Photos.'
            )
          );
        }
      } finally {
        setLoadingSource(false);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const handleLoadUrl = async (rawUrl?: string) => {
    const target = (rawUrl ?? urlInput).trim();
    if (!target) {
      setError('Vui lòng nhập hoặc dán link Google Photos / URL ảnh.');
      return;
    }
    setLoadingSource(true);
    setError(null);
    try {
      const res = await fetchRemoteImageAsBlob(target);
      setReplacementBlob(res.blob);
      setReplacementUrl(null);
      setSourceLabel(res.sourceLabel);
    } catch (err) {
      if (target.startsWith('https://') || target.startsWith('http://')) {
        setReplacementBlob(null);
        setReplacementUrl(target);
        setSourceLabel(`${labelForImageUrl(target)} (Link chia sẻ)`);
        setAutoNotice('Ảnh riêng tư/chưa tải trực tiếp được — đã chuyển sang lưu dạng link chia sẻ');
      } else {
        setError(formatErrorMessage(err, 'Không tải được ảnh từ đường dẫn này.'));
      }
    } finally {
      setLoadingSource(false);
    }
  };

  const handlePasteFromClipboardButton = async () => {
    setLoadingSource(true);
    setError(null);
    try {
      const res = await readClipboardImageAsBlob();
      if (!res) {
        setError(
          `Clipboard chưa có hình ảnh hoặc link ảnh. Hãy copy ảnh (${copyKey} / Copy Image) từ Photos, Chrome, ${isMac ? 'Finder hoặc Preview' : 'File Explorer hoặc Snipping Tool'} rồi thử lại.`
        );
        return;
      }
      setReplacementBlob(res.blob);
      setReplacementUrl(null);
      setSourceLabel(res.sourceLabel);
    } catch (err) {
      setError(formatErrorMessage(err, 'Không đọc được ảnh từ Clipboard.'));
    } finally {
      setLoadingSource(false);
    }
  };

  // Global keydown & paste handler while Replace modal is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onCancel();
      }
    };

    const onWindowPaste = async (e: ClipboardEvent) => {
      if (e.defaultPrevented || saving) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const isCaptionFocused = activeEl === captionInputRef.current;
      const isUrlFocused = activeEl === urlInputRef.current;
      const dt = e.clipboardData;

      // If user is typing in caption and clipboard only has non-URL plain text, let normal text paste work
      if (isCaptionFocused && dt) {
        const hasImage =
          Array.from(dt.items || []).some((it) => it.type.startsWith('image/')) ||
          Array.from(dt.files || []).some((f) => isImageFileLike(f));
        const plain = (dt.getData('text/plain') || '').trim();
        if (!hasImage && plain && !plain.startsWith('http://') && !plain.startsWith('https://')) {
          return;
        }
      }

      // If user is pasting a URL into the URL input (and no direct image), let it paste and auto-fetch
      if (isUrlFocused && dt) {
        const hasImage =
          Array.from(dt.items || []).some((it) => it.type.startsWith('image/')) ||
          Array.from(dt.files || []).some((f) => isImageFileLike(f));
        const plain = (dt.getData('text/plain') || '').trim();
        if (!hasImage && (plain.startsWith('https://') || plain.startsWith('http://'))) {
          setTimeout(() => {
            void handleLoadUrl(plain);
          }, 0);
          return;
        }
      }

      e.preventDefault();
      setLoadingSource(true);
      setError(null);
      try {
        const res = await extractImageFromPasteEvent(e, true);
        if (!res) {
          setError('Clipboard hiện không có hình ảnh hoặc link ảnh hợp lệ.');
          return;
        }
        setReplacementBlob(res.blob);
        setReplacementUrl(null);
        setSourceLabel(res.sourceLabel);
      } catch (err) {
        setError(formatErrorMessage(err, 'Không dán được ảnh từ Clipboard.'));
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

  const handleHtmlDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHtmlDraggingOver(false);
    setLoadingSource(true);
    setError(null);
    try {
      const res = await extractDropImageOrLink(e.dataTransfer);
      if (res.blobs.length > 0) {
        setReplacementBlob(res.blobs[0]);
        setReplacementUrl(null);
        setSourceLabel(res.sourceLabel || 'Kéo thả từ ứng dụng');
      } else if (res.linkUrl) {
        setReplacementBlob(null);
        setReplacementUrl(res.linkUrl);
        setSourceLabel(`${res.sourceLabel || 'Ảnh'} (Link chia sẻ)`);
        setAutoNotice('Đã nhận link ảnh chia sẻ — sẵn sàng thay thế');
      } else {
        setError('Không nhận diện được hình ảnh hoặc link được kéo thả.');
      }
    } catch (err) {
      setError(formatErrorMessage(err, 'Không tải được ảnh được kéo thả.'));
    } finally {
      setLoadingSource(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLoadingSource(true);
    setError(null);
    try {
      const blob = await normalizeBrowserFileToBlob(file);
      setReplacementBlob(blob);
      setReplacementUrl(null);
      setSourceLabel('File trên máy');
    } catch (err) {
      setError(formatErrorMessage(err, 'Không đọc được file ảnh đã chọn.'));
    } finally {
      setLoadingSource(false);
    }
  };

  const handleConfirmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!replacementBlob && !replacementUrl) || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm({
        blob: replacementBlob || undefined,
        imageUrl: replacementUrl || undefined,
        caption,
        maxWidth,
      });
    } catch (err) {
      setError(formatErrorMessage(err, 'Không thể lưu ảnh thay thế.'));
      setSaving(false);
    }
  };

  const isDragHighlight = isHtmlDraggingOver;

  return (
    <div
      onClick={() => {
        if (!saving) onCancel();
      }}
      onDragOver={(e) => {
        if (!isExternalImageDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        setIsHtmlDraggingOver(true);
      }}
      onDragLeave={(e) => {
        e.stopPropagation();
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsHtmlDraggingOver(false);
        }
      }}
      onDrop={handleHtmlDrop}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleConfirmSubmit}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <ImagePlus className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Thay thế hình ảnh (Replace)</h3>
              <p className="text-[11px] text-slate-500">
                Giữ nguyên vị trí &amp; timestamp của ghi chú
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-4">
          {/* Hidden local file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.heic,.heif,.tif,.tiff"
            onChange={handleFileSelected}
            className="hidden"
          />

          {waitingGooglePhotos && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900">
              Đang chờ ảnh từ Google Photos: chuột phải ảnh → <strong>Copy Image</strong> (hoặc{' '}
              <strong>Share → Create link</strong>) rồi quay lại NoteSync — ảnh sẽ tự động nạp.
            </div>
          )}

          {autoNotice && !error && (
            <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span className="truncate">{autoNotice}</span>
            </div>
          )}

          {/* Dropzone & Preview */}
          <div
            className={`rounded-xl border-2 border-dashed p-3 transition ${
              isDragHighlight
                ? 'border-blue-500 bg-blue-50'
                : 'border-slate-300 bg-slate-50'
            }`}
          >
            {loadingSource ? (
              <div className="flex h-36 flex-col items-center justify-center gap-2 text-xs font-semibold text-blue-700">
                <Loader2 className="h-6 w-6 animate-spin" />
                <span>Đang nạp hình ảnh...</span>
              </div>
            ) : replacementPreview || replacementUrl ? (
              <div className="space-y-2.5">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <div className="flex flex-col items-center gap-1 rounded-lg border border-slate-200 bg-white p-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Ảnh cũ
                    </span>
                    {currentImageSrc ? (
                      <img
                        src={currentImageSrc}
                        alt="Ảnh hiện tại"
                        className="h-28 w-full rounded bg-slate-100 object-contain"
                      />
                    ) : (
                      <div className="flex h-28 w-full items-center justify-center rounded bg-slate-100 text-[11px] text-slate-400">
                        Không có preview
                      </div>
                    )}
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-amber-500" />
                  <div className="flex flex-col items-center gap-1 rounded-lg border border-blue-200 bg-white p-2">
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-blue-700">
                        Ảnh mới
                      </span>
                      {sourceLabel && (
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[9px] font-bold text-blue-700">
                          {sourceLabel}
                        </span>
                      )}
                    </div>
                    {replacementPreview ? (
                      <img
                        src={replacementPreview}
                        alt="Ảnh thay thế"
                        className="h-28 w-full rounded bg-slate-100 object-contain"
                      />
                    ) : (
                      <div className="flex h-28 w-full flex-col items-center justify-center gap-1 rounded bg-amber-50 px-2 text-center">
                        <Link2 className="h-4 w-4 text-amber-700" />
                        <span className="line-clamp-2 break-all font-mono text-[10px] text-slate-700">
                          {replacementUrl}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    Kéo thả ảnh khác vào đây hoặc nhấn {pasteKey} để đổi lại
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setReplacementBlob(null);
                      setReplacementUrl(null);
                      setSourceLabel('');
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Chọn ảnh khác
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 py-1 text-center">
                {currentImageSrc && (
                  <div className="mx-auto flex w-fit items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <img
                      src={currentImageSrc}
                      alt="Ảnh hiện tại"
                      className="h-10 w-10 rounded bg-slate-100 object-cover"
                    />
                    <span className="text-[11px] font-medium text-slate-600">
                      Ảnh hiện tại sẽ được thay thế
                    </span>
                  </div>
                )}
                <p className="text-xs font-semibold text-slate-700">
                  {isDragHighlight
                    ? 'Thả ảnh vào đây để thay thế ngay!'
                    : `Kéo thả ảnh từ ${isMac ? 'Photos, Google Photos, Chrome, Finder, Preview' : 'Google Photos, Chrome, Edge, Explorer, Snipping Tool'}... vào đây hoặc nhấn ${pasteKey}`}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePasteFromClipboardButton()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white shadow-2xs transition hover:bg-blue-700"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    Dán từ Clipboard ({pasteKey})
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Chọn file từ máy
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowZaloPicker((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-100"
                    title="Chọn ảnh gần đây từ tin nhắn Zalo"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    Lấy từ Zalo
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenGooglePhotos()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                    title="Mở Google Photos trên trình duyệt để kéo thả hoặc Copy Image / lấy link Share"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Mở Google Photos
                  </button>
                </div>
              </div>
            )}
          </div>

          {waitingZalo && (
            <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] font-medium text-blue-900">
              Đang chờ ảnh từ Zalo: chuột phải ảnh trong tin nhắn Zalo →{' '}
              <strong>Sao chép hình ảnh</strong> rồi quay lại NoteSync — ảnh sẽ tự động nạp.
            </div>
          )}

          {showZaloPicker && (
            <ZaloMediaPickerPanel
              kind="image"
              multiSelect={false}
              onSelectImages={handleSelectZaloImage}
              onOpenZaloAndWatch={() => void handleOpenZaloAndWatch()}
              onClose={() => setShowZaloPicker(false)}
            />
          )}

          {/* Google Photos / Drive / Image URL Input */}
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
              <Link2 className="h-3.5 w-3.5 text-blue-600" />
              Hoặc tải từ Google Photos / Google Drive / URL ảnh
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
                placeholder="https://photos.app.goo.gl/... hoặc https://drive.google.com/file/d/..."
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={loadingSource || !urlInput.trim()}
                onClick={() => void handleLoadUrl()}
                className="shrink-0 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-40"
              >
                Tải ảnh
              </button>
            </div>
            <p className="text-[10px] leading-snug text-slate-500">
              Mẹo Google Photos: Chuột phải ảnh → <strong>Copy Image</strong> rồi nhấn{' '}
              <strong>{pasteKey}</strong>, kéo thả trực tiếp từ trình duyệt, hoặc dán link{' '}
              <strong>Share → Create link</strong>.
            </p>
          </div>

          {/* Image Size + Caption */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-600">Kích thước ảnh:</span>
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {IMAGE_SIZES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => setMaxWidth(s.value)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                    maxWidth === s.value
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {s.label}
                </button>
              ))}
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

          {/* Footer Actions */}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className="rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-40"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={(!replacementBlob && !replacementUrl) || saving || loadingSource}
              className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-950 shadow-2xs transition hover:bg-amber-400 disabled:opacity-40"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {saving ? 'Đang lưu...' : 'Lưu thay thế'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
