import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Crop,
  Pen,
  RotateCw,
  RotateCcw,
  Square,
  Type,
  X,
} from 'lucide-react';

type EditTool = 'crop' | 'pen' | 'arrow' | 'rect' | 'text';
type CropAspect = 'free' | '3:2' | '3:4' | '4:3' | '16:9' | '1:1';

const CROP_ASPECTS: Array<{ id: CropAspect; label: string; ratio: number | null }> = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '3:4', label: '3:4', ratio: 3 / 4 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '1:1', label: '1:1', ratio: 1 },
];

const COLORS = ['#EF4444', '#2563EB', '#F59E0B', '#16A34A', '#0F172A'] as const;
const IMAGE_SIZES = [
  { label: 'Original', value: 0 },
  { label: '1600px', value: 1600 },
  { label: '1024px', value: 1024 },
  { label: '640px', value: 640 },
] as const;

interface Point {
  x: number;
  y: number;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Shape =
  | { kind: 'pen'; color: string; size: number; points: Point[] }
  | { kind: 'arrow'; color: string; size: number; start: Point; end: Point }
  | { kind: 'rect'; color: string; size: number; start: Point; end: Point }
  | { kind: 'text'; color: string; size: number; pos: Point; text: string };

interface ImageCropEditModalProps {
  imageSrc: string;
  initialCaption?: string;
  onCancel: () => void;
  onInsertToReport: (dataUrl: string, caption: string) => void;
  onSaveToNote?: (pngBytes: Uint8Array, caption: string) => Promise<void> | void;
  onOverwriteOriginal?: (pngBytes: Uint8Array, caption: string) => Promise<void> | void;
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, scale = 1) {
  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = shape.size * scale;

  if (shape.kind === 'pen') {
    if (shape.points.length === 1) {
      ctx.beginPath();
      ctx.arc(shape.points[0].x, shape.points[0].y, (shape.size * scale) / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (shape.points.length > 1) {
      ctx.beginPath();
      ctx.moveTo(shape.points[0].x, shape.points[0].y);
      for (let i = 1; i < shape.points.length; i++) {
        ctx.lineTo(shape.points[i].x, shape.points[i].y);
      }
      ctx.stroke();
    }
  } else if (shape.kind === 'arrow') {
    const { start, end } = shape;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = Math.max(14 * scale, shape.size * scale * 3);
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - headLen * Math.cos(angle - Math.PI / 6),
      end.y - headLen * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      end.x - headLen * Math.cos(angle + Math.PI / 6),
      end.y - headLen * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
  } else if (shape.kind === 'rect') {
    const x = Math.min(shape.start.x, shape.end.x);
    const y = Math.min(shape.start.y, shape.end.y);
    const w = Math.abs(shape.end.x - shape.start.x);
    const h = Math.abs(shape.end.y - shape.start.y);
    ctx.strokeRect(x, y, w, h);
  } else if (shape.kind === 'text') {
    const fontSize = Math.max(18, shape.size * 4) * scale;
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.lineWidth = Math.max(3, fontSize * 0.14);
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeText(shape.text, shape.pos.x, shape.pos.y);
    ctx.fillStyle = shape.color;
    ctx.fillText(shape.text, shape.pos.x, shape.pos.y);
  }
  ctx.restore();
}

export const ImageCropEditModal: React.FC<ImageCropEditModalProps> = ({
  imageSrc,
  initialCaption = '',
  onCancel,
  onInsertToReport,
  onSaveToNote,
  onOverwriteOriginal,
}) => {
  const [tool, setTool] = useState<EditTool>('crop');
  const [color, setColor] = useState<string>(COLORS[0]);
  const [strokeSize, setStrokeSize] = useState<number>(4);
  const [rotationDeg, setRotationDeg] = useState<number>(0);
  const [maxWidth, setMaxWidth] = useState<number>(1600);
  const [caption, setCaption] = useState<string>(initialCaption);

  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [cropAspect, setCropAspect] = useState<CropAspect>('free');
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [draftShape, setDraftShape] = useState<Shape | null>(null);
  const [pendingTextPos, setPendingTextPos] = useState<Point | null>(null);
  const [textInput, setTextInput] = useState('');
  const [busy, setBusy] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragStartRef = useRef<Point | null>(null);

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.src = imageSrc;
  }, [imageSrc]);

  const rotatedDims = imgSize
    ? rotationDeg % 180 === 0
      ? { w: imgSize.w, h: imgSize.h }
      : { w: imgSize.h, h: imgSize.w }
    : null;

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !rotatedDims) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    const drawW = rotationDeg % 180 === 0 ? canvas.width : canvas.height;
    const drawH = rotationDeg % 180 === 0 ? canvas.height : canvas.width;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    const scale = canvas.width / 900;
    for (const s of shapes) drawShape(ctx, s, scale);
    if (draftShape) drawShape(ctx, draftShape, scale);

    if (cropRect && cropRect.w > 4 && cropRect.h > 4) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      // Dim outside crop region
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, canvas.height);
      ctx.rect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
      ctx.fill('evenodd');

      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = Math.max(2, scale * 2.5);
      ctx.setLineDash([8 * scale, 5 * scale]);
      ctx.strokeRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
      ctx.restore();
    }
  }, [rotatedDims, rotationDeg, shapes, draftShape, cropRect]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  const toCanvasPoint = (e: React.MouseEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = toCanvasPoint(e);
    if (tool === 'text') {
      setPendingTextPos(pt);
      setTextInput('');
      return;
    }
    dragStartRef.current = pt;
    if (tool === 'crop') {
      setCropRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
    } else if (tool === 'pen') {
      setDraftShape({ kind: 'pen', color, size: strokeSize, points: [pt] });
    } else if (tool === 'arrow') {
      setDraftShape({ kind: 'arrow', color, size: strokeSize, start: pt, end: pt });
    } else if (tool === 'rect') {
      setDraftShape({ kind: 'rect', color, size: strokeSize, start: pt, end: pt });
    }
  };

  const applyCenteredAspectCrop = (aspect: CropAspect) => {
    setCropAspect(aspect);
    setTool('crop');
    const entry = CROP_ASPECTS.find((a) => a.id === aspect);
    const canvas = canvasRef.current;
    if (!entry || entry.ratio === null || !canvas) return;
    const ratio = entry.ratio;
    const maxW = canvas.width * 0.85;
    const maxH = canvas.height * 0.85;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
      h = maxH;
      w = h * ratio;
    }
    setCropRect({
      x: (canvas.width - w) / 2,
      y: (canvas.height - h) / 2,
      w,
      h,
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dragStartRef.current) return;
    const pt = toCanvasPoint(e);
    if (tool === 'crop') {
      const start = dragStartRef.current;
      const canvas = canvasRef.current;
      const ratio = CROP_ASPECTS.find((a) => a.id === cropAspect)?.ratio ?? null;
      if (ratio === null || !canvas) {
        setCropRect({
          x: Math.min(start.x, pt.x),
          y: Math.min(start.y, pt.y),
          w: Math.abs(pt.x - start.x),
          h: Math.abs(pt.y - start.y),
        });
      } else {
        const dx = pt.x - start.x;
        const dy = pt.y - start.y;
        const signX = dx >= 0 ? 1 : -1;
        const signY = dy >= 0 ? 1 : -1;
        let w = Math.abs(dx);
        let h = w / ratio;
        if (Math.abs(dy) > h) {
          h = Math.abs(dy);
          w = h * ratio;
        }
        const maxW = signX > 0 ? canvas.width - start.x : start.x;
        const maxH = signY > 0 ? canvas.height - start.y : start.y;
        if (w > maxW) {
          w = maxW;
          h = w / ratio;
        }
        if (h > maxH) {
          h = maxH;
          w = h * ratio;
        }
        setCropRect({
          x: signX > 0 ? start.x : start.x - w,
          y: signY > 0 ? start.y : start.y - h,
          w,
          h,
        });
      }
    } else if (draftShape) {
      if (draftShape.kind === 'pen') {
        setDraftShape({ ...draftShape, points: [...draftShape.points, pt] });
      } else if (draftShape.kind === 'arrow' || draftShape.kind === 'rect') {
        setDraftShape({ ...draftShape, end: pt });
      }
    }
  };

  const handleMouseUp = () => {
    dragStartRef.current = null;
    if (tool === 'crop' && cropRect && (cropRect.w < 12 || cropRect.h < 12)) {
      setCropRect(null);
    }
    if (draftShape) {
      setShapes((prev) => [...prev, draftShape]);
      setDraftShape(null);
    }
  };

  const handleCommitText = () => {
    if (pendingTextPos && textInput.trim()) {
      setShapes((prev) => [
        ...prev,
        { kind: 'text', color, size: strokeSize, pos: pendingTextPos, text: textInput.trim() },
      ]);
    }
    setPendingTextPos(null);
    setTextInput('');
  };

  const renderResultCanvas = (): HTMLCanvasElement | null => {
    const img = imgRef.current;
    const displayCanvas = canvasRef.current;
    if (!img || !displayCanvas || !rotatedDims) return null;

    // 1. Render full rotated + annotated image at full rotatedDims
    const full = document.createElement('canvas');
    full.width = rotatedDims.w;
    full.height = rotatedDims.h;
    const fctx = full.getContext('2d')!;
    fctx.save();
    fctx.translate(full.width / 2, full.height / 2);
    fctx.rotate((rotationDeg * Math.PI) / 180);
    const drawW = rotationDeg % 180 === 0 ? full.width : full.height;
    const drawH = rotationDeg % 180 === 0 ? full.height : full.width;
    fctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    fctx.restore();

    const coordScale = full.width / displayCanvas.width;
    const strokeScale = full.width / 900;
    fctx.save();
    fctx.scale(coordScale, coordScale);
    for (const s of shapes) drawShape(fctx, s, strokeScale / coordScale);
    fctx.restore();

    // 2. Apply crop if selected
    let sx = 0;
    let sy = 0;
    let sw = full.width;
    let sh = full.height;
    if (cropRect && cropRect.w > 12 && cropRect.h > 12) {
      sx = Math.max(0, Math.round(cropRect.x * coordScale));
      sy = Math.max(0, Math.round(cropRect.y * coordScale));
      sw = Math.min(full.width - sx, Math.round(cropRect.w * coordScale));
      sh = Math.min(full.height - sy, Math.round(cropRect.h * coordScale));
    }

    // 3. Resize to maxWidth
    const targetW = maxWidth > 0 ? Math.min(maxWidth, sw) : sw;
    const ratio = targetW / sw;
    const targetH = Math.max(1, Math.round(sh * ratio));

    const out = document.createElement('canvas');
    out.width = targetW;
    out.height = targetH;
    const octx = out.getContext('2d')!;
    octx.drawImage(full, sx, sy, sw, sh, 0, 0, targetW, targetH);
    return out;
  };

  const handleInsert = () => {
    const out = renderResultCanvas();
    if (!out) return;
    onInsertToReport(out.toDataURL('image/png'), caption);
  };

  const exportPngBytes = async (): Promise<Uint8Array | null> => {
    const out = renderResultCanvas();
    if (!out) return null;
    const blob = await new Promise<Blob>((resolve, reject) => {
      out.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
    });
    return new Uint8Array(await blob.arrayBuffer());
  };

  const handleSaveNote = async () => {
    if (!onSaveToNote || busy) return;
    setBusy(true);
    try {
      const bytes = await exportPngBytes();
      if (bytes) await onSaveToNote(bytes, caption);
    } finally {
      setBusy(false);
    }
  };

  const handleOverwrite = async () => {
    if (!onOverwriteOriginal || busy) return;
    setBusy(true);
    try {
      const bytes = await exportPngBytes();
      if (bytes) await onOverwriteOriginal(bytes, caption);
    } finally {
      setBusy(false);
    }
  };

  const displayW = rotatedDims ? Math.min(1200, rotatedDims.w) : 900;
  const displayH = rotatedDims ? Math.round((displayW / rotatedDims.w) * rotatedDims.h) : 600;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-6 backdrop-blur-xs">
      <div className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl">
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'crop', icon: Crop, label: 'Crop' },
                { id: 'pen', icon: Pen, label: 'Pen' },
                { id: 'arrow', icon: ArrowUpRight, label: 'Arrow' },
                { id: 'rect', icon: Square, label: 'Box' },
                { id: 'text', icon: Type, label: 'Text' },
              ] as const
            ).map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTool(id)}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  tool === id
                    ? 'bg-amber-500 text-white shadow-2xs'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}

            <div className="mx-1 h-5 w-px bg-slate-300" />

            <select
              value={strokeSize}
              onChange={(e) => setStrokeSize(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700"
              title="Stroke size"
            >
              <option value={2}>Thin</option>
              <option value={4}>Medium</option>
              <option value={8}>Thick</option>
            </select>

            <div className="mx-1 h-5 w-px bg-slate-300" />

            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                style={{ backgroundColor: c }}
                className={`h-5 w-5 rounded-full border-2 ${
                  color === c ? 'scale-110 border-slate-900 ring-2 ring-amber-400' : 'border-white'
                }`}
              />
            ))}

            <div className="mx-1 h-5 w-px bg-slate-300" />

            <div className="flex items-center gap-1">
              <span className="text-[11px] font-semibold text-slate-500">Ratio:</span>
              {CROP_ASPECTS.map((aspect) => (
                <button
                  key={aspect.id}
                  type="button"
                  onClick={() => applyCenteredAspectCrop(aspect.id)}
                  className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
                    cropAspect === aspect.id
                      ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-400'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {aspect.label}
                </button>
              ))}
            </div>

            <div className="mx-1 h-5 w-px bg-slate-300" />

            <button
              type="button"
              onClick={() => {
                setRotationDeg((d) => (d + 90) % 360);
                setCropRect(null);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              title="Rotate 90°"
            >
              <RotateCw className="h-3.5 w-3.5" />
              Rotate
            </button>

            <button
              type="button"
              onClick={() => setShapes((prev) => prev.slice(0, -1))}
              disabled={shapes.length === 0}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 disabled:opacity-40"
              title="Undo annotation"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>

            {cropRect && (
              <button
                type="button"
                onClick={() => setCropRect(null)}
                className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700"
              >
                Reset Crop
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Canvas Workspace */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-slate-100 p-4">
          {rotatedDims ? (
            <canvas
              ref={canvasRef}
              width={displayW}
              height={displayH}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              className="max-h-full max-w-full cursor-crosshair rounded bg-white object-contain shadow-md"
            />
          ) : (
            <span className="text-xs text-slate-500">Loading image...</span>
          )}

          {pendingTextPos && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-900/25">
              <div className="w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
                <div className="mb-2 text-xs font-bold">Add Text Label</div>
                <input
                  type="text"
                  autoFocus
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCommitText();
                  }}
                  placeholder="Enter label..."
                  className="mb-2 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-amber-500 focus:outline-none"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingTextPos(null)}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleCommitText}
                    className="rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-white"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Export & Caption Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-3">
          <div className="flex min-w-[240px] flex-1 items-center gap-2">
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Caption for report..."
              className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
            />
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {IMAGE_SIZES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => setMaxWidth(s.value)}
                  className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                    maxWidth === s.value
                      ? 'bg-amber-500 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOverwriteOriginal && (
              <button
                type="button"
                onClick={handleOverwrite}
                disabled={busy}
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Overwrite Original'}
              </button>
            )}
            {onSaveToNote && (
              <button
                type="button"
                onClick={handleSaveNote}
                disabled={busy}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Save as New Note'}
              </button>
            )}
            <button
              type="button"
              onClick={handleInsert}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
            >
              <Check className="h-3.5 w-3.5" />
              Insert to Report
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
