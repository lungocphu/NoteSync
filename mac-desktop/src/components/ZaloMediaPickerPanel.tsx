import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  Film,
  Loader2,
  MessageCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  listZaloRecentMedia,
  type ZaloMediaItem,
  type ZaloMediaScope,
} from '../services/imageImportDesktop';
import { formatBytesCompact } from '../services/videoLinkService';

interface ZaloMediaPickerPanelProps {
  kind: 'image' | 'video';
  multiSelect?: boolean;
  onSelectImages?: (items: ZaloMediaItem[]) => Promise<void>;
  onSelectVideo?: (item: ZaloMediaItem) => Promise<void>;
  onOpenZaloAndWatch?: () => void;
  onClose?: () => void;
}

function formatRelativeTime(ms: number): string {
  if (!ms) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Vừa xong';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}p trước`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}g trước`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}n trước`;
  const d = new Date(ms);
  return `${d.getDate()}/${d.getMonth() + 1}`;
}

export const ZaloMediaPickerPanel: React.FC<ZaloMediaPickerPanelProps> = ({
  kind,
  multiSelect = true,
  onSelectImages,
  onSelectVideo,
  onOpenZaloAndWatch,
  onClose,
}) => {
  const [items, setItems] = useState<ZaloMediaItem[]>([]);
  const [scope, setScope] = useState<ZaloMediaScope>('current_view');
  const [zaloDetected, setZaloDetected] = useState(true);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const limit =
        scope === 'current_view'
          ? kind === 'video'
            ? 12
            : 24
          : kind === 'video'
            ? 24
            : 48;
      const res = await listZaloRecentMedia(kind, limit, scope);
      setZaloDetected(res.zalo_detected);
      setItems(res.items);
      setSelectedIds((prev) => prev.filter((id) => res.items.some((it) => it.id === id)));
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Không quét được dữ liệu media từ Zalo.'
      );
    } finally {
      setLoading(false);
    }
  }, [kind, scope]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleConfirmImages = async () => {
    if (!onSelectImages || selectedIds.length === 0 || importing) return;
    const chosen = items.filter((it) => selectedIds.includes(it.id));
    if (chosen.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      await onSelectImages(chosen);
      setSelectedIds([]);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Không nạp được ảnh đã chọn từ Zalo.'
      );
    } finally {
      setImporting(false);
    }
  };

  const handlePickSingleImage = async (item: ZaloMediaItem) => {
    if (!onSelectImages || importing) return;
    setImporting(true);
    setImportingId(item.id);
    setError(null);
    try {
      await onSelectImages([item]);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Không nạp được ảnh này từ Zalo.'
      );
    } finally {
      setImporting(false);
      setImportingId(null);
    }
  };

  const handlePickVideo = async (item: ZaloMediaItem) => {
    if (!onSelectVideo || importing) return;
    setImporting(true);
    setImportingId(item.id);
    setError(null);
    try {
      await onSelectVideo(item);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Không nạp được video này từ Zalo.'
      );
    } finally {
      setImporting(false);
      setImportingId(null);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-blue-200 bg-blue-50/45 p-2.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-600 text-white shadow-2xs">
            <MessageCircle className="h-3.5 w-3.5" />
          </span>
          <span className="text-xs font-bold text-slate-900">
            {kind === 'video' ? 'Video gần đây từ Zalo' : 'Ảnh gần đây từ Zalo'}
          </span>
          {!loading && (
            <span className="rounded-md bg-white px-1.5 py-0.5 text-[10px] font-bold text-blue-700 border border-blue-200">
              {items.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {onOpenZaloAndWatch && (
            <button
              type="button"
              onClick={onOpenZaloAndWatch}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
              title="Chuyển sang ứng dụng Zalo để mở xem hoặc Copy ảnh"
            >
              <ExternalLink className="h-3 w-3" />
              Mở Zalo
            </button>
          )}
          <button
            type="button"
            disabled={loading || importing}
            onClick={() => void loadItems()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            title="Quét lại bộ nhớ đệm Zalo"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Làm mới
          </button>
          {onClose && (
            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              className="rounded-lg p-1 text-slate-500 hover:bg-white hover:text-slate-800 disabled:opacity-40"
              title="Đóng danh sách Zalo"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scope Switcher */}
      <div className="space-y-1.5">
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-blue-200/80 bg-white p-0.5">
          {(
            [
              { id: 'current_view', label: 'Khung chat hiện tại' },
              { id: 'today', label: 'Hôm nay' },
              { id: 'all', label: 'Tất cả' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={loading || importing}
              onClick={() => setScope(opt.id)}
              className={`rounded-md px-2 py-1 text-[10.5px] font-bold transition disabled:opacity-50 ${
                scope === opt.id
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-blue-50 hover:text-blue-800'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {scope === 'current_view' && (
          <p className="text-[10px] leading-snug text-blue-800/80">
            Hiển thị {kind === 'video' ? 'video' : 'ảnh'} trong khung chat hoặc mục Media bạn vừa mở trên Zalo. Đổi chat trên Zalo → bấm <strong>Làm mới</strong>.
          </p>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
          {error}
        </div>
      )}

      {/* Body */}
      {loading ? (
        <div className="flex h-36 flex-col items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-blue-700">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>
            Đang quét {kind === 'video' ? 'video' : 'ảnh'} từ tin nhắn Zalo...
          </span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-5 text-center text-[11px] leading-relaxed text-slate-600">
          {!zaloDetected ? (
            <p>
              Chưa phát hiện thư mục dữ liệu <strong>Zalo Desktop</strong> trên máy này. Bạn vẫn
              có thể chuột phải ảnh trong Zalo → <strong>Sao chép hình ảnh</strong> rồi dán trực
              tiếp vào NoteSync.
            </p>
          ) : (
            <p>
              Chưa tìm thấy {kind === 'video' ? 'video ngắn (≤ 50 MB)' : 'ảnh'} gần đây trong bộ
              nhớ đệm Zalo. Hãy bấm mở {kind === 'video' ? 'xem video' : 'lớn ảnh'} trong tin nhắn
              Zalo rồi nhấn <strong>Làm mới</strong>, hoặc chuột phải →{' '}
              <strong>Sao chép hình ảnh</strong> / kéo thả trực tiếp vào đây.
            </p>
          )}
        </div>
      ) : kind === 'image' ? (
        <div className="space-y-2">
          <div className="grid max-h-60 grid-cols-4 gap-2 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
            {items.map((item) => {
              const isSelected = selectedIds.includes(item.id);
              const isBusy = importing && importingId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={importing}
                  onClick={() => {
                    if (multiSelect) {
                      toggleSelect(item.id);
                    } else {
                      void handlePickSingleImage(item);
                    }
                  }}
                  title={`${item.display_name} • ${formatBytesCompact(item.size_bytes)} • ${formatRelativeTime(item.modified_ms)}`}
                  className={`group relative aspect-square overflow-hidden rounded-lg border-2 bg-slate-100 text-left transition disabled:opacity-60 ${
                    isSelected
                      ? 'border-blue-600 ring-2 ring-blue-200'
                      : 'border-slate-200 hover:border-blue-400'
                  }`}
                >
                  {item.thumb_data_url ? (
                    <img
                      src={item.thumb_data_url}
                      alt={item.display_name}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[10px] font-semibold uppercase text-slate-500">
                      {item.ext}
                    </div>
                  )}

                  {/* Multi-select checkbox */}
                  {multiSelect && (
                    <span
                      className={`absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded border text-[10px] shadow-2xs transition ${
                        isSelected
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'border-slate-300 bg-white/90 text-transparent group-hover:border-blue-500'
                      }`}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  )}

                  {isBusy && (
                    <div className="absolute inset-0 flex items-center justify-center bg-white/75">
                      <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                    </div>
                  )}

                  {/* Light subtle metadata pill */}
                  <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1 rounded bg-white/90 px-1 py-0.5 text-[9px] font-semibold text-slate-700 shadow-2xs backdrop-blur-xs">
                    <span className="truncate">{formatRelativeTime(item.modified_ms)}</span>
                    <span className="shrink-0 text-slate-500">
                      {formatBytesCompact(item.size_bytes)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {multiSelect && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-600">
                {selectedIds.length > 0
                  ? `Đã chọn ${selectedIds.length} ảnh`
                  : 'Chạm chọn 1 hoặc nhiều ảnh từ tin nhắn Zalo'}
              </span>
              <div className="flex items-center gap-1.5">
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => setSelectedIds([])}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Bỏ chọn
                  </button>
                )}
                <button
                  type="button"
                  disabled={selectedIds.length === 0 || importing}
                  onClick={() => void handleConfirmImages()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1 text-[11px] font-bold text-white shadow-2xs transition hover:bg-blue-700 disabled:opacity-40"
                >
                  {importing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {importing
                    ? 'Đang nạp...'
                    : `Thêm ${selectedIds.length || ''} ảnh từ Zalo`.replace(/\s+/g, ' ')}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5">
          {items.map((item) => {
            const isBusy = importing && importingId === item.id;
            return (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 transition hover:border-blue-300 hover:bg-blue-50/40"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
                  <Film className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] font-bold text-slate-800">
                    {item.display_name}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] text-slate-500">
                    <span className="rounded bg-white px-1 py-0.5 font-bold uppercase text-blue-700 border border-blue-200">
                      {item.ext}
                    </span>
                    <span>{formatBytesCompact(item.size_bytes)}</span>
                    <span>•</span>
                    <span>{formatRelativeTime(item.modified_ms)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => void handlePickVideo(item)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                  {isBusy ? 'Đang nạp' : 'Chọn'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
