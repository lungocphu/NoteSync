import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Cropper from 'cropperjs';
import 'cropperjs/dist/cropper.css';
import {
  Check,
  Crop,
  Image as ImageIcon,
  Loader2,
  Move,
  RotateCcw,
  RotateCw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ResolvedEntry } from '../../types';
import type {
  CropAspectPreset,
  NormalizedCropBox,
  ReportImageCropMeta,
  ReportVisualItem,
} from '../../types/report';
import { runSingleImageAiCrop } from '../../services/aiReportService';
import { clampCropBox, DEFAULT_FULL_CROP_BOX } from '../../utils/imageCropRenderer';

interface ImageCropModalProps {
  visualItem: ReportVisualItem;
  sessionImages: ResolvedEntry[];
  sessionPathFallback: string;
  reportContextHint: string;
  imageCache: Record<string, string>;
  getImageBase64: (path: string) => Promise<string | null>;
  onCancel: () => void;
  onApply: (updated: ReportVisualItem) => void;
}

const ASPECT_OPTIONS: Array<{ id: CropAspectPreset; label: string; ratio: number }> = [
  { id: 'free', label: 'Free', ratio: NaN },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '1:1', label: '1:1', ratio: 1 },
];

function aspectToNumber(aspect: CropAspectPreset): number {
  const found = ASPECT_OPTIONS.find((a) => a.id === aspect);
  return found ? found.ratio : NaN;
}

export const ImageCropModal: React.FC<ImageCropModalProps> = ({
  visualItem,
  sessionImages,
  sessionPathFallback,
  reportContextHint,
  imageCache,
  getImageBase64,
  onCancel,
  onApply,
}) => {
  const [selectedEntryId, setSelectedEntryId] = useState(visualItem.entryId);
  const [selectedImageFile, setSelectedImageFile] = useState(visualItem.imageFile);
  const [selectedSessionPath, setSelectedSessionPath] = useState(
    visualItem.sessionPath || sessionPathFallback
  );
  const [caption, setCaption] = useState(visualItem.caption);
  const [aspectRatio, setAspectRatio] = useState<CropAspectPreset>(
    visualItem.crop.aspectRatio || '4:3'
  );
  const [dragMode, setDragMode] = useState<'crop' | 'move'>('crop');
  const [baseRotation, setBaseRotation] = useState<number>(() => {
    const rot = visualItem.crop.rotation || 0;
    return Math.round(rot / 90) * 90;
  });
  const [fineRotation, setFineRotation] = useState<number>(() => {
    const rot = visualItem.crop.rotation || 0;
    const base = Math.round(rot / 90) * 90;
    return Math.max(-45, Math.min(45, rot - base));
  });
  const [zoomLevel, setZoomLevel] = useState<number>(visualItem.crop.zoom || 1);
  const [cropSource, setCropSource] = useState<'ai' | 'manual'>(visualItem.crop.source);
  const [aiSuggestedBox, setAiSuggestedBox] = useState<NormalizedCropBox | undefined>(
    visualItem.crop.aiSuggestedCropBox
  );
  const [aiSubjectLabel, setAiSubjectLabel] = useState<string | undefined>(
    visualItem.crop.aiSubjectLabel
  );

  const [sourceDataUrl, setSourceDataUrl] = useState<string>('');
  const [loadingImg, setLoadingImg] = useState<boolean>(true);
  const [aiBusy, setAiBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const imgElRef = useRef<HTMLImageElement | null>(null);
  const cropperRef = useRef<Cropper | null>(null);
  const pendingInitBoxRef = useRef<NormalizedCropBox>(
    clampCropBox(visualItem.crop.cropBox)
  );
  const pendingInitRotRef = useRef<number>(visualItem.crop.rotation || 0);

  const totalRotation = baseRotation + fineRotation;

  const activeImagePath = useMemo(() => {
    const base = (selectedSessionPath || sessionPathFallback).replace(/\/+$/, '');
    return base && selectedImageFile ? `${base}/${selectedImageFile}` : '';
  }, [selectedSessionPath, sessionPathFallback, selectedImageFile]);

  // Load full-resolution original image from cache or Tauri disk
  useEffect(() => {
    let cancelled = false;
    setLoadingImg(true);
    setErrorMsg(null);
    (async () => {
      if (!activeImagePath) {
        setLoadingImg(false);
        setErrorMsg('Không tìm thấy đường dẫn ảnh gốc.');
        return;
      }
      const dataUrl = imageCache[activeImagePath] || (await getImageBase64(activeImagePath));
      if (!cancelled) {
        if (dataUrl) {
          setSourceDataUrl(dataUrl);
        } else {
          setErrorMsg('Không đọc được dữ liệu ảnh gốc.');
        }
        setLoadingImg(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeImagePath, imageCache, getImageBase64]);

  // Preload thumbnails for session photo library switcher
  useEffect(() => {
    for (const entry of sessionImages) {
      if (entry.image_path && !imageCache[entry.image_path]) {
        void getImageBase64(entry.image_path);
      }
    }
  }, [sessionImages, imageCache, getImageBase64]);

  const applyNormalizedBoxToCropper = useCallback((box: NormalizedCropBox, rotDeg: number) => {
    const c = cropperRef.current;
    if (!c) return;
    c.rotateTo(rotDeg);
    const canvasData = c.getCanvasData();
    const natW = canvasData.naturalWidth || 1000;
    const natH = canvasData.naturalHeight || 1000;
    c.setData({
      x: (box.x / 1000) * natW,
      y: (box.y / 1000) * natH,
      width: (box.width / 1000) * natW,
      height: (box.height / 1000) * natH,
      rotate: rotDeg,
    });
  }, []);

  // Initialize Cropper.js instance whenever sourceDataUrl changes
  useEffect(() => {
    if (!sourceDataUrl || !imgElRef.current) return;
    cropperRef.current?.destroy();
    cropperRef.current = null;

    const cropper = new Cropper(imgElRef.current, {
      viewMode: 1,
      dragMode,
      aspectRatio: aspectToNumber(aspectRatio),
      autoCropArea: 0.9,
      responsive: true,
      restore: false,
      guides: true,
      center: true,
      highlight: false,
      background: false,
      cropBoxMovable: true,
      cropBoxResizable: true,
      toggleDragModeOnDblclick: true,
      ready() {
        applyNormalizedBoxToCropper(
          pendingInitBoxRef.current,
          pendingInitRotRef.current
        );
      },
      cropend() {
        setCropSource('manual');
      },
    });
    cropperRef.current = cropper;

    return () => {
      cropper.destroy();
      cropperRef.current = null;
    };
    // Only re-init when sourceDataUrl changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceDataUrl]);

  // Sync aspect ratio changes without destroying Cropper
  const handleChangeAspect = (next: CropAspectPreset) => {
    setAspectRatio(next);
    setCropSource('manual');
    cropperRef.current?.setAspectRatio(aspectToNumber(next));
  };

  // Sync dragMode
  const handleChangeDragMode = (mode: 'crop' | 'move') => {
    setDragMode(mode);
    cropperRef.current?.setDragMode(mode);
  };

  // Sync rotation changes
  useEffect(() => {
    if (!cropperRef.current) return;
    cropperRef.current.rotateTo(totalRotation);
  }, [totalRotation]);

  const handleZoomStep = (delta: number) => {
    const c = cropperRef.current;
    if (!c) return;
    c.zoom(delta);
    setZoomLevel((prev) => Number(Math.max(0.3, Math.min(4, prev + delta)).toFixed(2)));
    setCropSource('manual');
  };

  const handleResetToAiCrop = () => {
    if (!aiSuggestedBox) return;
    setBaseRotation(0);
    setFineRotation(0);
    setZoomLevel(1);
    setCropSource('ai');
    cropperRef.current?.reset();
    applyNormalizedBoxToCropper(aiSuggestedBox, 0);
  };

  const handleResetToOriginal = () => {
    setAspectRatio('free');
    setBaseRotation(0);
    setFineRotation(0);
    setZoomLevel(1);
    setCropSource('manual');
    cropperRef.current?.setAspectRatio(NaN);
    cropperRef.current?.reset();
    applyNormalizedBoxToCropper(DEFAULT_FULL_CROP_BOX, 0);
  };

  const handleRunAiOnCurrentPhoto = async () => {
    if (!sourceDataUrl || aiBusy) return;
    setAiBusy(true);
    setErrorMsg(null);
    try {
      const res = await runSingleImageAiCrop(sourceDataUrl, reportContextHint, caption);
      setAiSuggestedBox(res.cropBox);
      setAiSubjectLabel(res.subjectLabel);
      setAspectRatio(res.aspectRatio);
      setBaseRotation(0);
      setFineRotation(0);
      setCropSource('ai');
      if (res.suggestedCaption) {
        setCaption(res.suggestedCaption);
      }
      cropperRef.current?.setAspectRatio(aspectToNumber(res.aspectRatio));
      applyNormalizedBoxToCropper(res.cropBox, 0);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(false);
    }
  };

  const handleSelectReplacementPhoto = (entry: ResolvedEntry) => {
    setSelectedEntryId(entry.id);
    setSelectedImageFile(entry.image_file || '');
    setSelectedSessionPath(sessionPathFallback);
    if (entry.caption) setCaption(entry.caption);
    pendingInitBoxRef.current = { ...DEFAULT_FULL_CROP_BOX };
    pendingInitRotRef.current = 0;
    setBaseRotation(0);
    setFineRotation(0);
    setAiSuggestedBox(undefined);
    setAiSubjectLabel(undefined);
    setCropSource('manual');
  };

  const handleApply = () => {
    const c = cropperRef.current;
    let finalBox = clampCropBox(pendingInitBoxRef.current);
    if (c) {
      const data = c.getData(true);
      const canvasData = c.getCanvasData();
      const natW = canvasData.naturalWidth || 1000;
      const natH = canvasData.naturalHeight || 1000;
      finalBox = clampCropBox({
        x: Math.round((data.x / natW) * 1000),
        y: Math.round((data.y / natH) * 1000),
        width: Math.round((data.width / natW) * 1000),
        height: Math.round((data.height / natH) * 1000),
      });
    }

    const nextCrop: ReportImageCropMeta = {
      source: cropSource,
      aspectRatio,
      rotation: totalRotation,
      zoom: zoomLevel,
      cropBox: finalBox,
      aiSuggestedCropBox: aiSuggestedBox,
      aiSubjectLabel,
      updatedAt: new Date().toISOString(),
    };

    onApply({
      ...visualItem,
      sessionPath: selectedSessionPath,
      entryId: selectedEntryId,
      imageFile: selectedImageFile,
      caption: caption.trim() || visualItem.caption,
      crop: nextCrop,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
      <div className="flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
              <Crop className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Smart Image Crop & Caption Editor (Non-Destructive)
              </h3>
              <p className="text-[11px] text-slate-500">
                Chỉ lưu tọa độ crop vào báo cáo · Không làm thay đổi ảnh gốc trong session
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Main Body */}
        <div className="flex min-h-0 flex-1">
          {/* Left: Light Cropper Canvas & Controls */}
          <div className="flex min-w-0 flex-1 flex-col bg-slate-100">
            {/* Crop Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2">
              {/* Aspect Ratio Presets */}
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
                {ASPECT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleChangeAspect(opt.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                      aspectRatio === opt.id
                        ? 'bg-white text-blue-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Pan vs Crop Mode */}
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
                <button
                  type="button"
                  onClick={() => handleChangeDragMode('crop')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                    dragMode === 'crop' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Crop className="h-3.5 w-3.5" /> Crop
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeDragMode('move')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                    dragMode === 'move' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Move className="h-3.5 w-3.5" /> Pan
                </button>
              </div>

              {/* Zoom & Rotate */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleZoomStep(-0.15)}
                  className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-slate-50"
                  title="Zoom Out"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomStep(0.15)}
                  className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-slate-50"
                  title="Zoom In"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>

                <div className="mx-1 h-4 w-px bg-slate-200" />

                <button
                  type="button"
                  onClick={() => {
                    setBaseRotation((r) => r - 90);
                    setCropSource('manual');
                  }}
                  className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                  title="Xoay trái 90°"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> -90°
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBaseRotation((r) => r + 90);
                    setCropSource('manual');
                  }}
                  className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                  title="Xoay phải 90°"
                >
                  <RotateCw className="h-3.5 w-3.5" /> +90°
                </button>

                <div className="flex items-center gap-1.5 pl-1">
                  <input
                    type="range"
                    min={-45}
                    max={45}
                    step={1}
                    value={fineRotation}
                    onChange={(e) => {
                      setFineRotation(Number(e.target.value));
                      setCropSource('manual');
                    }}
                    className="w-20 accent-blue-600"
                    title="Tinh chỉnh góc xoay"
                  />
                  <span className="tabular-nums w-10 text-right text-[11px] font-medium text-slate-600">
                    {totalRotation}°
                  </span>
                </div>
              </div>
            </div>

            {/* Canvas Viewport (Light Neutral Surface) */}
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-slate-100 p-4">
              {loadingImg ? (
                <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Đang tải ảnh độ phân giải gốc...
                </div>
              ) : sourceDataUrl ? (
                <div className="h-full w-full overflow-hidden rounded-lg border border-slate-200 bg-white">
                  <img
                    ref={imgElRef}
                    src={sourceDataUrl}
                    alt={caption}
                    className="block max-h-full max-w-full"
                  />
                </div>
              ) : (
                <div className="text-xs text-rose-600">{errorMsg || 'Không có ảnh'}</div>
              )}
            </div>
          </div>

          {/* Right: Inspector & Photo Switcher */}
          <aside className="flex w-[320px] shrink-0 flex-col border-l border-slate-200 bg-white">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              {/* Status & Quick Reset Buttons */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                      cropSource === 'ai'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-blue-100 text-blue-800'
                    }`}
                  >
                    {cropSource === 'ai' ? (
                      <>
                        <Sparkles className="h-3 w-3" /> AI Auto-Crop
                      </>
                    ) : (
                      <>
                        <Crop className="h-3 w-3" /> Manual Override
                      </>
                    )}
                  </span>
                  {aiSubjectLabel && (
                    <span className="max-w-[140px] truncate text-[10.5px] font-medium text-slate-600">
                      {aiSubjectLabel}
                    </span>
                  )}
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={!aiSuggestedBox}
                    onClick={handleResetToAiCrop}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Sparkles className="h-3 w-3" /> Reset to AI Crop
                  </button>
                  <button
                    type="button"
                    onClick={handleResetToOriginal}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <RotateCcw className="h-3 w-3" /> Reset to Original
                  </button>
                </div>

                <button
                  type="button"
                  disabled={aiBusy || !sourceDataUrl}
                  onClick={() => void handleRunAiOnCurrentPhoto()}
                  className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-900/10 disabled:opacity-50"
                >
                  {aiBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                  )}
                  {aiBusy ? 'AI đang tìm vùng trọng tâm...' : 'Chạy AI Auto-Crop cho ảnh này'}
                </button>
              </div>

              {errorMsg && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">
                  {errorMsg}
                </div>
              )}

              {/* Caption Editor */}
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-800">
                  Chú thích kỹ thuật (Caption)
                </label>
                <textarea
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  rows={3}
                  className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs text-slate-900 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                  placeholder="Nhập mô tả kỹ thuật cho ảnh..."
                />
              </div>

              {/* Replace Photo from Session Library */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-800">
                    <ImageIcon className="h-3.5 w-3.5 text-slate-500" />
                    Thay ảnh từ Session ({sessionImages.length})
                  </span>
                </div>
                {sessionImages.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-[11px] text-slate-400">
                    Không có ảnh khác trong phiên này.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {sessionImages.map((entry) => {
                      const isCurrent = entry.id === selectedEntryId;
                      const thumb = entry.image_path ? imageCache[entry.image_path] : undefined;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => handleSelectReplacementPhoto(entry)}
                          className={`flex flex-col overflow-hidden rounded-lg border p-1 text-left transition ${
                            isCurrent
                              ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500'
                              : 'border-slate-200 bg-slate-50 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex h-16 w-full items-center justify-center overflow-hidden rounded bg-white">
                            {thumb ? (
                              <img
                                src={thumb}
                                alt={entry.caption || ''}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="text-[9.5px] text-slate-400">
                                {entry.image_file}
                              </span>
                            )}
                          </div>
                          <span className="mt-1 line-clamp-1 text-[9.5px] font-medium text-slate-700">
                            {entry.timestamp} · {entry.caption || entry.image_file}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Footer Actions */}
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <button
                type="button"
                onClick={onCancel}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleApply}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Check className="h-3.5 w-3.5" /> Áp dụng vào Báo cáo
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
