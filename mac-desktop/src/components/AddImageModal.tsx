import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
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

interface QueuedImageItem {
  id: string;
  blob?: Blob;
  previewUrl?: string;
  imageUrl?: string;
  sourceLabel: string;
  caption: string;
}

export interface AddImageInitialItem {
  blob?: Blob;
  imageUrl?: string;
  sourceLabel?: string;
}

export interface AddImageSaveItem {
  blob?: Blob;
  imageUrl?: string;
  caption: string;
}

interface AddImageModalProps {
  initialImages?: AddImageInitialItem[];
  initialMaxWidth: number;
  onCancel: () => void;
  onSaveOne: (item: AddImageSaveItem, maxWidth: number) => Promise<void>;
  onSaveMany: (items: AddImageSaveItem[], maxWidth: number) => Promise<void>;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

function makeItemId(): string {
  return `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export const AddImageModal: React.FC<AddImageModalProps> = ({
  initialImages,
  initialMaxWidth,
  onCancel,
  onSaveOne,
  onSaveMany,
}) => {
  const [items, setItems] = useState<QueuedImageItem[]>(() =>
    (initialImages || [])
      .filter((img) => Boolean(img.blob || img.imageUrl))
      .map((img) => ({
        id: makeItemId(),
        ...(img.blob ? { blob: img.blob, previewUrl: URL.createObjectURL(img.blob) } : {}),
        ...(img.imageUrl ? { imageUrl: img.imageUrl } : {}),
        sourceLabel: img.sourceLabel || (img.imageUrl ? 'Link chia sẻ' : 'Ảnh đã chọn'),
        caption: '',
      }))
  );
  const [activeIndex, setActiveIndex] = useState(0);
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
  const itemsRef = useRef<QueuedImageItem[]>(items);
  itemsRef.current = items;

  const waitingGooglePhotosRef = useRef(false);
  const waitingZaloRef = useRef(false);
  const clipboardBaselineRef = useRef<string>('empty');
  const loadingSourceRef = useRef(false);
  loadingSourceRef.current = loadingSource;
  const savingRef = useRef(false);
  savingRef.current = saving;

  // Revoke all remaining object URLs on unmount only
  useEffect(() => {
    return () => {
      for (const it of itemsRef.current) {
        if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
      }
    };
  }, []);

  const appendEntries = useCallback(
    (entries: Array<{ blob?: Blob; imageUrl?: string; sourceLabel: string }>) => {
      const valid = entries.filter((e) => Boolean(e.blob || e.imageUrl));
      if (valid.length === 0) return;
      const created: QueuedImageItem[] = valid.map((e) => ({
        id: makeItemId(),
        ...(e.blob ? { blob: e.blob, previewUrl: URL.createObjectURL(e.blob) } : {}),
        ...(e.imageUrl ? { imageUrl: e.imageUrl } : {}),
        sourceLabel: e.sourceLabel,
        caption: '',
      }));
      setItems((prev) => {
        const next = [...prev, ...created];
        setActiveIndex(next.length - created.length);
        return next;
      });
    },
    []
  );

  const removeItemAt = useCallback((indexToRemove: number) => {
    setItems((prev) => {
      const target = prev[indexToRemove];
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      const next = prev.filter((_, idx) => idx !== indexToRemove);
      setActiveIndex((cur) => {
        if (next.length === 0) return 0;
        if (cur > indexToRemove) return cur - 1;
        return Math.min(cur, next.length - 1);
      });
      return next;
    });
  }, []);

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

  const handleSelectZaloImages = useCallback(
    async (selected: ZaloMediaItem[]) => {
      if (selected.length === 0) return;
      setError(null);
      const loaded: Array<{ blob: Blob; sourceLabel: string }> = [];
      for (const item of selected) {
        const res = await loadZaloImageAsBlob(item);
        loaded.push({ blob: res.blob, sourceLabel: res.sourceLabel });
      }
      appendEntries(loaded);
      setShowZaloPicker(false);
      setAutoNotice(
        loaded.length > 1
          ? `Đã nạp ${loaded.length} ảnh từ Zalo`
          : 'Đã nạp 1 ảnh từ Zalo'
      );
    },
    [appendEntries]
  );

  // Auto-detect newly copied image or share link when returning from Google Photos or Zalo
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
          const sourceLabel = fromZalo ? 'Zalo / Clipboard' : res.sourceLabel;
          appendEntries([{ blob: res.blob, sourceLabel }]);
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
          appendEntries([
            {
              imageUrl: fallbackUrl,
              sourceLabel: `${labelForImageUrl(fallbackUrl)} (Link chia sẻ)`,
            },
          ]);
          setAutoNotice('Đã nhận link ảnh chia sẻ — sẵn sàng lưu');
        } else {
          // Keep waiting ref active so user can switch back and Copy Image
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
  }, [appendEntries]);

  const handleLoadUrl = useCallback(
    async (rawUrl?: string) => {
      const target = (rawUrl ?? urlInput).trim();
      if (!target) {
        setError('Vui lòng nhập hoặc dán link Google Photos / URL ảnh.');
        return;
      }
      setLoadingSource(true);
      setError(null);
      try {
        const res = await fetchRemoteImageAsBlob(target);
        appendEntries([{ blob: res.blob, sourceLabel: res.sourceLabel }]);
        setUrlInput('');
        setAutoNotice(`Đã nạp ảnh từ ${res.sourceLabel}`);
      } catch (err) {
        if (target.startsWith('https://') || target.startsWith('http://')) {
          appendEntries([
            {
              imageUrl: target,
              sourceLabel: `${labelForImageUrl(target)} (Link chia sẻ)`,
            },
          ]);
          setUrlInput('');
          setAutoNotice('Ảnh riêng tư/chưa tải trực tiếp được — đã chuyển sang lưu dạng link chia sẻ');
        } else {
          setError(formatErrorMessage(err, 'Không tải được ảnh từ đường dẫn này.'));
        }
      } finally {
        setLoadingSource(false);
      }
    },
    [urlInput, appendEntries]
  );

  const handlePasteFromClipboardButton = async () => {
    setLoadingSource(true);
    setError(null);
    try {
      const res = await readClipboardImageAsBlob();
      if (!res) {
        setError(
          `Clipboard chưa có hình ảnh hoặc link ảnh. Hãy copy ảnh (${copyKey} / Copy Image) từ Google Photos, Chrome, ${isMac ? 'Finder hoặc Preview' : 'File Explorer hoặc Snipping Tool'} rồi thử lại.`
        );
        return;
      }
      appendEntries([{ blob: res.blob, sourceLabel: res.sourceLabel }]);
      setAutoNotice(`Đã dán ảnh từ ${res.sourceLabel}`);
    } catch (err) {
      setError(formatErrorMessage(err, 'Không đọc được ảnh từ Clipboard.'));
    } finally {
      setLoadingSource(false);
    }
  };

  // Global Escape & Cmd+V / Ctrl+V handler while AddImageModal is open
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

      if (isCaptionFocused && dt) {
        const hasImage =
          Array.from(dt.items || []).some((it) => it.type.startsWith('image/')) ||
          Array.from(dt.files || []).some((f) => isImageFileLike(f));
        const plain = (dt.getData('text/plain') || '').trim();
        if (!hasImage && plain && !plain.startsWith('http://') && !plain.startsWith('https://')) {
          return;
        }
      }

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
        appendEntries([{ blob: res.blob, sourceLabel: res.sourceLabel }]);
        setAutoNotice(`Đã dán ảnh từ ${res.sourceLabel}`);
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
  }, [onCancel, saving, appendEntries, handleLoadUrl]);

  const handleHtmlDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHtmlDraggingOver(false);
    setLoadingSource(true);
    setError(null);
    try {
      const res = await extractDropImageOrLink(e.dataTransfer);
      if (res.blobs.length > 0) {
        appendEntries(
          res.blobs.map((b) => ({
            blob: b,
            sourceLabel: res.sourceLabel || 'Kéo thả từ ứng dụng',
          }))
        );
        setAutoNotice(
          res.blobs.length > 1
            ? `Đã nhận ${res.blobs.length} ảnh kéo thả`
            : `Đã nhận ảnh từ ${res.sourceLabel || 'kéo thả'}`
        );
      } else if (res.linkUrl) {
        appendEntries([
          {
            imageUrl: res.linkUrl,
            sourceLabel: `${res.sourceLabel || 'Ảnh'} (Link chia sẻ)`,
          },
        ]);
        setAutoNotice('Đã nhận link ảnh chia sẻ — sẵn sàng lưu vào ghi chú');
      } else {
        setError('Không nhận diện được hình ảnh hoặc link được kéo thả.');
      }
    } catch (err) {
      setError(formatErrorMessage(err, 'Không tải được ảnh được kéo thả.'));
    } finally {
      setLoadingSource(false);
    }
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) => isImageFileLike(f));
    e.target.value = '';
    if (files.length === 0) return;
    setLoadingSource(true);
    setError(null);
    try {
      const normalized = await Promise.all(files.map((f) => normalizeBrowserFileToBlob(f)));
      appendEntries(normalized.map((blob) => ({ blob, sourceLabel: 'File trên máy' })));
      setAutoNotice(
        normalized.length > 1
          ? `Đã thêm ${normalized.length} ảnh từ máy tính`
          : 'Đã chọn ảnh từ máy tính'
      );
    } catch (err) {
      setError(formatErrorMessage(err, 'Không đọc được file ảnh đã chọn.'));
    } finally {
      setLoadingSource(false);
    }
  };

  const currentItem = items[activeIndex] ?? null;

  const handleSaveCurrent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentItem || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSaveOne(
        {
          blob: currentItem.blob,
          imageUrl: currentItem.imageUrl,
          caption: currentItem.caption,
        },
        maxWidth
      );
      if (items.length <= 1) {
        onCancel();
        return;
      }
      removeItemAt(activeIndex);
      setSaving(false);
    } catch (err) {
      setError(formatErrorMessage(err, 'Không thể lưu ảnh vào ghi chú.'));
      setSaving(false);
    }
  };

  const handleSaveAll = async () => {
    if (items.length === 0 || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSaveMany(
        items.map((it) => ({
          blob: it.blob,
          imageUrl: it.imageUrl,
          caption: it.caption,
        })),
        maxWidth
      );
      onCancel();
    } catch (err) {
      setError(formatErrorMessage(err, 'Không thể lưu tất cả ảnh.'));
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
        onSubmit={handleSaveCurrent}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <ImagePlus className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">Thêm hình ảnh (Add Picture)</h3>
                {items.length > 1 && (
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                    {activeIndex + 1} / {items.length}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Lấy từ Zalo, Google Photos, dán {pasteKey}, kéo thả hoặc chọn file trên máy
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
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.heic,.heif,.tif,.tiff"
            multiple
            onChange={handleFilesSelected}
            className="hidden"
          />

          {waitingGooglePhotos && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900">
              <span>
                Đang chờ ảnh từ Google Photos: chuột phải ảnh → <strong>Copy Image</strong> (hoặc{' '}
                <strong>Share → Create link</strong>) rồi quay lại NoteSync — ảnh sẽ tự động nạp.
              </span>
            </div>
          )}

          {waitingZalo && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] font-medium text-blue-900">
              <span>
                Đang chờ ảnh từ Zalo: chuột phải ảnh trong tin nhắn Zalo →{' '}
                <strong>Sao chép hình ảnh</strong> rồi quay lại NoteSync — ảnh sẽ tự động nạp.
              </span>
            </div>
          )}

          {showZaloPicker && (
            <ZaloMediaPickerPanel
              kind="image"
              multiSelect
              onSelectImages={handleSelectZaloImages}
              onOpenZaloAndWatch={() => void handleOpenZaloAndWatch()}
              onClose={() => setShowZaloPicker(false)}
            />
          )}

          {autoNotice && !error && (
            <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span className="truncate">{autoNotice}</span>
            </div>
          )}

          {/* Dropzone / Preview */}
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
            ) : currentItem ? (
              <div className="space-y-2.5">
                <div className="relative flex flex-col items-center rounded-lg border border-slate-200 bg-slate-100 p-2">
                  <div className="mb-1.5 flex w-full items-center justify-between gap-2">
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                      {currentItem.sourceLabel}
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => removeItemAt(activeIndex)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                      title="Xóa ảnh này khỏi danh sách chờ"
                    >
                      <X className="h-3 w-3" />
                      Bỏ ảnh
                    </button>
                  </div>
                  {currentItem.previewUrl ? (
                    <img
                      src={currentItem.previewUrl}
                      alt="Preview"
                      className="max-h-56 w-full rounded bg-white object-contain"
                    />
                  ) : (
                    <div className="w-full space-y-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-left">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900">
                          <Link2 className="h-3.5 w-3.5 text-amber-700" />
                          Link ảnh chia sẻ
                        </span>
                        {currentItem.imageUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              void invoke('open_external_url', { url: currentItem.imageUrl })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Mở kiểm tra
                          </button>
                        )}
                      </div>
                      <div className="truncate rounded border border-amber-200/80 bg-white px-2 py-1 font-mono text-[11px] text-slate-600">
                        {currentItem.imageUrl}
                      </div>
                      <p className="text-[10px] leading-snug text-amber-800">
                        Lưu dạng link chia sẻ để mở nhanh trên Google Photos (hoặc{' '}
                        <strong>Copy Image → {pasteKey}</strong> để lưu file ảnh offline).
                      </p>
                    </div>
                  )}
                </div>

                {items.length > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                    {items.map((it, idx) => (
                      <div
                        key={it.id}
                        className={`relative shrink-0 rounded-lg border-2 p-0.5 transition ${
                          idx === activeIndex
                            ? 'border-amber-500 bg-amber-50'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveIndex(idx)}
                          className="block"
                          title={`Ảnh #${idx + 1}`}
                        >
                          {it.previewUrl ? (
                            <img
                              src={it.previewUrl}
                              alt={`Thumb ${idx + 1}`}
                              className="h-11 w-11 rounded object-cover"
                            />
                          ) : (
                            <div className="flex h-11 w-11 items-center justify-center rounded bg-amber-50 text-amber-700">
                              <Link2 className="h-4 w-4" />
                            </div>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => removeItemAt(idx)}
                          className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 shadow-xs hover:text-rose-600"
                          title="Xóa ảnh này"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Compact add-more strip */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-200/80 pt-2">
                  <span className="text-[11px] text-slate-500">Thêm ảnh khác:</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowZaloPicker((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-800 hover:bg-blue-100"
                    >
                      <MessageCircle className="h-3 w-3" />
                      + Zalo
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenGooglePhotos()}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      <ExternalLink className="h-3 w-3" />
                      + Google Photos
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePasteFromClipboardButton()}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      + Dán ({pasteKey})
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      <Upload className="h-3 w-3" />
                      + Chọn file
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3 py-2 text-center">
                <p className="text-xs font-semibold text-slate-700">
                  {isDragHighlight
                    ? 'Thả ảnh vào đây để thêm ngay!'
                    : `Kéo thả ảnh từ ${isMac ? 'Zalo, Google Photos, Photos, Chrome, Finder, Preview' : 'Zalo, Google Photos, Chrome, Edge, Explorer'}... vào đây hoặc nhấn ${pasteKey}`}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowZaloPicker((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800 shadow-2xs transition hover:bg-blue-100"
                    title="Duyệt và chọn nhanh ảnh gần đây từ tin nhắn Zalo"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    Lấy từ Zalo
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenGooglePhotos()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 shadow-2xs transition hover:bg-amber-100"
                    title="Mở Google Photos trên trình duyệt để Copy Image, kéo thả hoặc lấy link Share"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Mở Google Photos
                  </button>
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
                </div>
              </div>
            )}
          </div>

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
              Mẹo Google Photos: Chuột phải ảnh → <strong>Copy Image</strong> rồi quay lại app (hoặc
              nhấn <strong>{pasteKey}</strong>), kéo thả trực tiếp từ trình duyệt, hoặc dán link{' '}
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
            autoFocus={Boolean(currentItem)}
            disabled={!currentItem}
            value={currentItem?.caption || ''}
            onChange={(e) => {
              const val = e.target.value;
              setItems((prev) =>
                prev.map((it, idx) => (idx === activeIndex ? { ...it, caption: val } : it))
              );
            }}
            placeholder="Nhập caption / ghi chú cho ảnh..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none disabled:opacity-50"
          />

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-700">
              {error}
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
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
              disabled={!currentItem || saving || loadingSource}
              className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-950 shadow-2xs transition hover:bg-amber-400 disabled:opacity-40"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {saving
                ? 'Đang lưu...'
                : items.length > 1
                  ? `Lưu & Tiếp (${activeIndex + 1}/${items.length})`
                  : currentItem?.imageUrl && !currentItem?.blob
                    ? 'Lưu link ảnh'
                    : 'Lưu ảnh'}
            </button>
            {items.length > 1 && (
              <button
                type="button"
                disabled={saving || loadingSource}
                onClick={() => void handleSaveAll()}
                className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-40"
              >
                Lưu tất cả ({items.length})
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};
