import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Crosshair,
  ImagePlus,
  Loader2,
  Monitor,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ResolvedEntry } from '../../types';
import type { ControlPanelGuide, NormalizedCropBox, PanelReadingRegion } from '../../types/report';
import { detectControlPanelRegions } from '../../services/aiReportService';
import {
  removeControlPanelGuide,
  upsertControlPanelGuide,
} from '../../services/reportStorage';
import { clampCropBox } from '../../utils/imageCropRenderer';
import {
  compressImageDataUrlForStorage,
  getRegionColor,
} from '../../utils/panelGuideRenderer';

interface ControlPanelGuideModalProps {
  watchFolder: string | null;
  guides: ControlPanelGuide[];
  activeGuideId: string | null;
  sessionImages: ResolvedEntry[];
  imageCache: Record<string, string>;
  getImageBase64: (path: string) => Promise<string | null>;
  onChangeGuides: (guides: ControlPanelGuide[]) => void;
  onSelectGuide: (guideId: string | null) => void;
  onClose: () => void;
}

function createEmptyGuide(): ControlPanelGuide {
  const now = new Date().toISOString();
  return {
    id: `hmi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: 'Mẫu Bảng Điều Khiển Mới',
    machineOrLine: '',
    description: '',
    globalInstructions:
      'Đọc đúng giá trị số hiển thị tại từng ô đã đánh dấu. Bỏ qua ký tự nhiễu phản quang.',
    referenceImageDataUrl: '',
    regions: [],
    createdAt: now,
    updatedAt: now,
  };
}

function renumberRegions(regions: PanelReadingRegion[]): PanelReadingRegion[] {
  return regions.map((r, idx) => ({ ...r, index: idx + 1 }));
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Không đọc được file ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export const ControlPanelGuideModal: React.FC<ControlPanelGuideModalProps> = ({
  watchFolder,
  guides,
  activeGuideId,
  sessionImages,
  imageCache,
  getImageBase64,
  onChangeGuides,
  onSelectGuide,
  onClose,
}) => {
  const [draft, setDraft] = useState<ControlPanelGuide>(() => {
    const found = guides.find((g) => g.id === activeGuideId) || guides[0];
    return found ? (JSON.parse(JSON.stringify(found)) as ControlPanelGuide) : createEmptyGuide();
  });
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(
    () => draft.regions[0]?.id || null
  );
  const [showSessionPicker, setShowSessionPicker] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Drawing / dragging state in normalized 0..1000 coordinates
  const imageBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
  const [drawBox, setDrawBox] = useState<NormalizedCropBox | null>(null);
  const [dragMoveState, setDragMoveState] = useState<{
    regionId: string;
    mode: 'move' | 'resize';
    startPt: { x: number; y: number };
    origBox: NormalizedCropBox;
  } | null>(null);

  // Preload session thumbnails if picker opened
  useEffect(() => {
    if (!showSessionPicker) return;
    for (const entry of sessionImages) {
      if (entry.image_path && !imageCache[entry.image_path]) {
        void getImageBase64(entry.image_path);
      }
    }
  }, [showSessionPicker, sessionImages, imageCache, getImageBase64]);

  const toNormalizedPoint = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = imageBoxRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1000, ((clientX - rect.left) / rect.width) * 1000));
    const ny = Math.max(0, Math.min(1000, ((clientY - rect.top) / rect.height) * 1000));
    return { x: Math.round(nx), y: Math.round(ny) };
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!draft.referenceImageDataUrl) return;
    const pt = toNormalizedPoint(e.clientX, e.clientY);
    setDrawStart(pt);
    setDrawBox({ x: pt.x, y: pt.y, width: 10, height: 10 });
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const pt = toNormalizedPoint(e.clientX, e.clientY);
    if (dragMoveState) {
      const dx = pt.x - dragMoveState.startPt.x;
      const dy = pt.y - dragMoveState.startPt.y;
      const orig = dragMoveState.origBox;
      let nextBox: NormalizedCropBox;
      if (dragMoveState.mode === 'move') {
        const nx = Math.max(0, Math.min(1000 - orig.width, orig.x + dx));
        const ny = Math.max(0, Math.min(1000 - orig.height, orig.y + dy));
        nextBox = { ...orig, x: nx, y: ny };
      } else {
        const nw = Math.max(25, Math.min(1000 - orig.x, orig.width + dx));
        const nh = Math.max(25, Math.min(1000 - orig.y, orig.height + dy));
        nextBox = { ...orig, width: nw, height: nh };
      }
      setDraft((prev) => ({
        ...prev,
        regions: prev.regions.map((r) =>
          r.id === dragMoveState.regionId ? { ...r, box: nextBox } : r
        ),
      }));
      return;
    }

    if (!drawStart) return;
    const x = Math.min(drawStart.x, pt.x);
    const y = Math.min(drawStart.y, pt.y);
    const width = Math.abs(pt.x - drawStart.x);
    const height = Math.abs(pt.y - drawStart.y);
    setDrawBox({ x, y, width, height });
  };

  const handleCanvasMouseUp = () => {
    if (dragMoveState) {
      setDragMoveState(null);
      return;
    }
    if (drawStart && drawBox && drawBox.width >= 20 && drawBox.height >= 20) {
      const nextIdx = draft.regions.length + 1;
      const newRegion: PanelReadingRegion = {
        id: `reg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        index: nextIdx,
        parameterName: `Thông số #${nextIdx}`,
        unit: '',
        target: '',
        group: 'HMI Panel',
        readingHint: '',
        box: clampCropBox(drawBox),
      };
      setDraft((prev) => ({
        ...prev,
        regions: [...prev.regions, newRegion],
      }));
      setSelectedRegionId(newRegion.id);
    }
    setDrawStart(null);
    setDrawBox(null);
  };

  const handleLoadImageFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const rawUrl = await fileToDataUrl(file);
      const compressed = await compressImageDataUrlForStorage(rawUrl, 1200, 0.82);
      setDraft((prev) => ({
        ...prev,
        referenceImageDataUrl: compressed,
      }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectSessionPhoto = async (entry: ResolvedEntry) => {
    if (!entry.image_path) return;
    setErrorMsg(null);
    const raw = imageCache[entry.image_path] || (await getImageBase64(entry.image_path));
    if (!raw) {
      setErrorMsg('Không đọc được ảnh từ phiên này.');
      return;
    }
    const compressed = await compressImageDataUrlForStorage(raw, 1200, 0.82);
    setDraft((prev) => ({
      ...prev,
      referenceImageDataUrl: compressed,
    }));
    setShowSessionPicker(false);
  };

  const handleAiDetectRegions = async () => {
    if (!draft.referenceImageDataUrl || detecting) return;
    setDetecting(true);
    setErrorMsg(null);
    try {
      const detected = await detectControlPanelRegions(
        draft.referenceImageDataUrl,
        `${draft.name} ${draft.machineOrLine}`
      );
      if (detected.length === 0) {
        setErrorMsg('AI không tìm thấy ô số rõ nét nào. Bạn có thể tự kéo khung trực tiếp trên hình.');
      } else {
        setDraft((prev) => ({
          ...prev,
          regions: detected,
        }));
        setSelectedRegionId(detected[0].id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDetecting(false);
    }
  };

  const handleMoveRegion = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= draft.regions.length) return;
    const next = [...draft.regions];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setDraft((prev) => ({ ...prev, regions: renumberRegions(next) }));
  };

  const handleDeleteRegion = (id: string) => {
    const next = renumberRegions(draft.regions.filter((r) => r.id !== id));
    setDraft((prev) => ({ ...prev, regions: next }));
    if (selectedRegionId === id) {
      setSelectedRegionId(next[0]?.id || null);
    }
  };

  const handleSave = async (useImmediately: boolean) => {
    if (!draft.name.trim()) {
      setErrorMsg('Vui lòng nhập tên mẫu bảng điều khiển.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const cleanGuide: ControlPanelGuide = {
        ...draft,
        name: draft.name.trim(),
        regions: renumberRegions(draft.regions),
        updatedAt: new Date().toISOString(),
      };
      const updatedList = await upsertControlPanelGuide(watchFolder, cleanGuide);
      onChangeGuides(updatedList);
      if (useImmediately) {
        onSelectGuide(cleanGuide.id);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async (guideId: string) => {
    const updatedList = await removeControlPanelGuide(watchFolder, guideId);
    onChangeGuides(updatedList);
    if (activeGuideId === guideId) {
      onSelectGuide(null);
    }
    if (draft.id === guideId) {
      const fallback = updatedList[0];
      setDraft(
        fallback
          ? (JSON.parse(JSON.stringify(fallback)) as ControlPanelGuide)
          : createEmptyGuide()
      );
    }
  };

  const handleDuplicateProfile = (g: ControlPanelGuide) => {
    const now = new Date().toISOString();
    const cloned: ControlPanelGuide = {
      ...(JSON.parse(JSON.stringify(g)) as ControlPanelGuide),
      id: `hmi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${g.name} (Copy)`,
      createdAt: now,
      updatedAt: now,
    };
    setDraft(cloned);
    setSelectedRegionId(cloned.regions[0]?.id || null);
  };

  const isExistingSaved = useMemo(
    () => guides.some((g) => g.id === draft.id),
    [guides, draft.id]
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
      <div className="flex h-[90vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <Monitor className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Hướng dẫn Đọc Dữ liệu Bảng Điều Khiển / HMI (Visual Reading Guide)
              </h3>
              <p className="text-[11px] text-slate-500">
                Đánh dấu 1 lần vị trí các ô số trên ảnh mẫu HMI → các báo cáo sau tự động đọc và
                trích xuất đúng chuẩn format & thứ tự này
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Column Body */}
        <div className="flex min-h-0 flex-1">
          {/* Left: Saved Profiles */}
          <aside className="flex w-[220px] shrink-0 flex-col border-r border-slate-200 bg-slate-50">
            <div className="border-b border-slate-200 p-2.5">
              <button
                type="button"
                onClick={() => {
                  const fresh = createEmptyGuide();
                  setDraft(fresh);
                  setSelectedRegionId(null);
                  setErrorMsg(null);
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" /> Tạo mẫu HMI mới
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
              {guides.length === 0 ? (
                <p className="p-3 text-center text-[11px] text-slate-400">
                  Chưa có mẫu HMI nào được lưu.
                </p>
              ) : (
                guides.map((g) => {
                  const isEditing = draft.id === g.id;
                  const isActive = activeGuideId === g.id;
                  return (
                    <div
                      key={g.id}
                      onClick={() => {
                        setDraft(JSON.parse(JSON.stringify(g)) as ControlPanelGuide);
                        setSelectedRegionId(g.regions[0]?.id || null);
                        setErrorMsg(null);
                      }}
                      className={`cursor-pointer rounded-lg border p-2 transition ${
                        isEditing
                          ? 'border-blue-500 bg-white ring-1 ring-blue-500'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1">
                        <span className="line-clamp-2 text-xs font-bold text-slate-900">
                          {g.name}
                        </span>
                        {isActive && (
                          <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">
                            Đang dùng
                          </span>
                        )}
                      </div>
                      <div className="tabular-nums mt-1 text-[10px] text-slate-500">
                        {g.regions.length} ô thông số{g.machineOrLine ? ` · ${g.machineOrLine}` : ''}
                      </div>
                      <div className="mt-1.5 flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDuplicateProfile(g);
                          }}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          title="Nhân bản"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteProfile(g.id);
                          }}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="Xóa mẫu HMI"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Center: Interactive Annotated Canvas */}
          <div className="flex min-w-0 flex-1 flex-col bg-slate-100">
            {/* Canvas Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleLoadImageFile(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Upload className="h-3.5 w-3.5 text-blue-600" /> Upload ảnh HMI mẫu
                </button>

                {sessionImages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSessionPicker((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <ImagePlus className="h-3.5 w-3.5 text-amber-600" /> Chọn từ ảnh Session (
                    {sessionImages.length})
                  </button>
                )}

                {draft.referenceImageDataUrl && (
                  <button
                    type="button"
                    disabled={detecting}
                    onClick={() => void handleAiDetectRegions()}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50"
                  >
                    {detecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {detecting ? 'Đang quét ảnh...' : 'AI Tự phát hiện các ô số'}
                  </button>
                )}
              </div>

              {draft.regions.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setDraft((prev) => ({ ...prev, regions: [] }));
                    setSelectedRegionId(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="h-3 w-3" /> Xóa tất cả vùng
                </button>
              )}
            </div>

            {showSessionPicker && (
              <div className="border-b border-slate-200 bg-amber-50/50 p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold text-slate-700">
                  <span>Chọn 1 ảnh bảng điều khiển từ phiên hiện tại để làm ảnh mẫu:</span>
                  <button
                    type="button"
                    onClick={() => setShowSessionPicker(false)}
                    className="text-slate-500 hover:text-slate-800"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {sessionImages.map((entry) => {
                    const thumb = entry.image_path ? imageCache[entry.image_path] : undefined;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => void handleSelectSessionPhoto(entry)}
                        className="flex w-28 shrink-0 flex-col rounded-lg border border-slate-200 bg-white p-1 text-left hover:border-blue-500"
                      >
                        <div className="flex h-16 w-full items-center justify-center overflow-hidden rounded bg-slate-50">
                          {thumb ? (
                            <img src={thumb} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <span className="text-[9.5px] text-slate-400">{entry.image_file}</span>
                          )}
                        </div>
                        <span className="mt-1 truncate text-[9.5px] font-medium text-slate-700">
                          {entry.caption || entry.timestamp}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Canvas Stage */}
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-4">
              {draft.referenceImageDataUrl ? (
                <div className="flex flex-col items-center">
                  <div className="mb-2 flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[11px] font-medium text-slate-600 shadow-sm">
                    <Crosshair className="h-3.5 w-3.5 text-blue-600" />
                    Kéo chuột trực tiếp trên ảnh để khoanh vị trí dữ liệu (#1, #2, #3...)
                  </div>
                  <div
                    ref={imageBoxRef}
                    onMouseDown={handleCanvasMouseDown}
                    onMouseMove={handleCanvasMouseMove}
                    onMouseUp={handleCanvasMouseUp}
                    onMouseLeave={handleCanvasMouseUp}
                    className="relative inline-block max-h-[60vh] select-none overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm cursor-crosshair"
                  >
                    <img
                      src={draft.referenceImageDataUrl}
                      alt="HMI Reference"
                      draggable={false}
                      className="block max-h-[60vh] max-w-full object-contain"
                    />

                    {/* Existing Numbered Boxes */}
                    {draft.regions.map((reg) => {
                      const color = getRegionColor(reg.index);
                      const isSel = selectedRegionId === reg.id;
                      return (
                        <div
                          key={reg.id}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setSelectedRegionId(reg.id);
                            const pt = toNormalizedPoint(e.clientX, e.clientY);
                            setDragMoveState({
                              regionId: reg.id,
                              mode: 'move',
                              startPt: pt,
                              origBox: { ...reg.box },
                            });
                          }}
                          style={{
                            left: `${reg.box.x / 10}%`,
                            top: `${reg.box.y / 10}%`,
                            width: `${reg.box.width / 10}%`,
                            height: `${reg.box.height / 10}%`,
                            borderColor: color,
                            backgroundColor: isSel ? `${color}26` : `${color}14`,
                          }}
                          className={`absolute cursor-move border-2 transition-shadow ${
                            isSel ? 'ring-2 ring-white shadow-md' : ''
                          }`}
                        >
                          <span
                            style={{ backgroundColor: color }}
                            className="tabular-nums absolute -top-5 left-0 inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-bold text-white shadow-sm"
                          >
                            #{reg.index} {reg.parameterName}
                          </span>
                          {/* Bottom-right resize handle */}
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              setSelectedRegionId(reg.id);
                              const pt = toNormalizedPoint(e.clientX, e.clientY);
                              setDragMoveState({
                                regionId: reg.id,
                                mode: 'resize',
                                startPt: pt,
                                origBox: { ...reg.box },
                              });
                            }}
                            style={{ backgroundColor: color }}
                            className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-sm border border-white"
                            title="Kéo để đổi kích thước khung"
                          />
                        </div>
                      );
                    })}

                    {/* Active Draw Box Preview */}
                    {drawBox && (
                      <div
                        style={{
                          left: `${drawBox.x / 10}%`,
                          top: `${drawBox.y / 10}%`,
                          width: `${drawBox.width / 10}%`,
                          height: `${drawBox.height / 10}%`,
                        }}
                        className="pointer-events-none absolute border-2 border-dashed border-blue-600 bg-blue-500/15"
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className="max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
                  <Monitor className="mx-auto mb-2.5 h-10 w-10 text-amber-500" />
                  <h4 className="text-sm font-bold text-slate-900">
                    Chưa có ảnh mẫu bảng điều khiển
                  </h4>
                  <p className="mt-1 text-xs text-slate-600">
                    Upload một ảnh chụp màn hình HMI / tủ điều khiển tiêu chuẩn (hoặc chọn từ ảnh
                    trong phiên test) rồi khoanh vùng hoặc để AI tự phát hiện vị trí các thông số.
                  </p>
                  <div className="mt-4 flex justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Upload className="h-3.5 w-3.5" /> Upload ảnh HMI
                    </button>
                    {sessionImages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowSessionPicker(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <ImagePlus className="h-3.5 w-3.5" /> Chọn ảnh Session
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right: Field Mapping & Format Specification */}
          <aside className="flex w-[370px] shrink-0 flex-col border-l border-slate-200 bg-white">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              {errorMsg && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] font-bold text-slate-700">
                    Tên mẫu bảng điều khiển (Format Name)
                  </label>
                  <input
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="VD: HMI Line 2 — Cooker & Vacuum"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-blue-500"
                  />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] font-bold text-slate-700">
                    Line / Thiết bị áp dụng
                  </label>
                  <input
                    value={draft.machineOrLine}
                    onChange={(e) => setDraft({ ...draft, machineOrLine: e.target.value })}
                    placeholder="VD: Line 2 / Siemens Simatic HMI"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs outline-none focus:border-blue-500"
                  />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] font-bold text-slate-700">
                    Chỉ dẫn đọc chung cho AI (Global Reading Rules)
                  </label>
                  <textarea
                    rows={2}
                    value={draft.globalInstructions}
                    onChange={(e) => setDraft({ ...draft, globalInstructions: e.target.value })}
                    placeholder="VD: Luôn đọc theo thứ tự từ trên xuống dưới, giữ đúng 2 chữ số thập phân..."
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="border-t border-slate-100 pt-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">
                    Danh sách ô dữ liệu ({draft.regions.length})
                  </span>
                  <span className="text-[10.5px] text-slate-500">
                    Báo cáo sẽ xuất đúng thứ tự #1 → #{draft.regions.length || 'N'}
                  </span>
                </div>

                {draft.regions.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-[11px] text-slate-400">
                    Khoanh chuột trên ảnh HMI bên trái hoặc bấm "AI Tự phát hiện các ô số".
                  </p>
                ) : (
                  <div className="space-y-2">
                    {draft.regions.map((reg, idx) => {
                      const color = getRegionColor(reg.index);
                      const isSel = selectedRegionId === reg.id;
                      return (
                        <div
                          key={reg.id}
                          onClick={() => setSelectedRegionId(reg.id)}
                          className={`rounded-lg border p-2 transition ${
                            isSel
                              ? 'border-blue-500 bg-blue-50/40'
                              : 'border-slate-200 bg-slate-50 hover:border-slate-300'
                          }`}
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-1">
                            <span
                              style={{ backgroundColor: color }}
                              className="tabular-nums rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                            >
                              #{reg.index}
                            </span>
                            <span className="tabular-nums text-[9.5px] text-slate-500">
                              x:{reg.box.x} y:{reg.box.y} ({reg.box.width}×{reg.box.height})
                            </span>
                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveRegion(idx, -1);
                                }}
                                className="rounded p-0.5 text-slate-500 hover:bg-white"
                                title="Đưa lên"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveRegion(idx, 1);
                                }}
                                className="rounded p-0.5 text-slate-500 hover:bg-white"
                                title="Đưa xuống"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteRegion(reg.id);
                                }}
                                className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="Xóa vùng"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-12 gap-1.5">
                            <input
                              value={reg.parameterName}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  regions: prev.regions.map((r) =>
                                    r.id === reg.id ? { ...r, parameterName: e.target.value } : r
                                  ),
                                }))
                              }
                              placeholder="Tên thông số"
                              className="col-span-6 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold outline-none focus:border-blue-500"
                            />
                            <input
                              value={reg.unit}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  regions: prev.regions.map((r) =>
                                    r.id === reg.id ? { ...r, unit: e.target.value } : r
                                  ),
                                }))
                              }
                              placeholder="ĐVT"
                              className="col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none focus:border-blue-500"
                            />
                            <input
                              value={reg.target}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  regions: prev.regions.map((r) =>
                                    r.id === reg.id ? { ...r, target: e.target.value } : r
                                  ),
                                }))
                              }
                              placeholder="Mục tiêu"
                              className="col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none focus:border-blue-500"
                            />
                            <input
                              value={reg.readingHint}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  regions: prev.regions.map((r) =>
                                    r.id === reg.id ? { ...r, readingHint: e.target.value } : r
                                  ),
                                }))
                              }
                              placeholder="Chỉ dẫn cách đọc / nhãn bên cạnh ô số..."
                              className="col-span-12 rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px] text-slate-700 outline-none focus:border-blue-500"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(false)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                {isExistingSaved ? 'Cập nhật mẫu' : 'Lưu mẫu HMI'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Check className="h-3.5 w-3.5" /> Lưu & Áp dụng ngay
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
