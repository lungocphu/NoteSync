import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Crop,
  Eraser,
  Pen,
  RotateCcw,
  RotateCw,
  Square,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { VoiceInputButton } from './VoiceInputButton';

export type AnnotTool = 'pen' | 'arrow' | 'rect' | 'text';
export type CropAspect = 'free' | '4:3' | '16:9' | '1:1';
type CropDragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const COLORS = [
  { name: 'Red', value: '#EF4444' },
  { name: 'Yellow', value: '#EAB308' },
  { name: 'Blue', value: '#3B82F6' },
  { name: 'Green', value: '#22C55E' },
] as const;

const STROKE_SIZES = [
  { label: 'Thin', value: 3 },
  { label: 'Medium', value: 6 },
  { label: 'Thick', value: 10 },
] as const;

interface Point {
  x: number;
  y: number;
  pressure?: number;
}

type AnnotationShape =
  | {
      kind: 'pen';
      color: string;
      size: number;
      points: Point[];
    }
  | {
      kind: 'arrow';
      color: string;
      size: number;
      start: Point;
      end: Point;
    }
  | {
      kind: 'rect';
      color: string;
      size: number;
      start: Point;
      end: Point;
    }
  | {
      kind: 'text';
      color: string;
      size: number;
      position: Point;
      text: string;
    };

const IMAGE_SIZE_STORAGE_KEY = 'linelog_annotator_max_width';
const LEGACY_IMAGE_SIZE_STORAGE_KEY = 'notesync_image_max_width';

const IMAGE_SIZES = [
  { label: '640px', value: 640 },
  { label: '1024px', value: 1024 },
  { label: '1600px', value: 1600 },
  { label: 'Orig', value: 0 },
] as const;

interface AnnotatorModalProps {
  imageFile: Blob;
  initialCaption?: string;
  initialCropMode?: boolean;
  saveButtonLabel?: string;
  currentIndex?: number;
  totalCount?: number;
  onCancel: () => void;
  onSave: (annotatedBlob: Blob, caption: string) => Promise<void> | void;
  onSaveAll?: (annotatedBlob: Blob, caption: string, maxWidth: number) => Promise<void> | void;
}

function drawShape(ctx: CanvasRenderingContext2D, shape: AnnotationShape, scaleFactor = 1): void {
  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (shape.kind === 'pen') {
    if (shape.points.length === 0) {
      ctx.restore();
      return;
    }
    if (shape.points.length === 1) {
      const p = shape.points[0];
      const r = (shape.size * scaleFactor) / 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    for (let i = 1; i < shape.points.length; i++) {
      const prev = shape.points[i - 1];
      const curr = shape.points[i];
      const pressure = curr.pressure && curr.pressure > 0 ? curr.pressure : 0.5;
      const dynamicWidth = shape.size * scaleFactor * (0.65 + pressure * 0.7);
      ctx.lineWidth = dynamicWidth;
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(curr.x, curr.y);
      ctx.stroke();
    }
  } else if (shape.kind === 'arrow') {
    const { start, end } = shape;
    const lineWidth = shape.size * scaleFactor;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = Math.max(14 * scaleFactor, lineWidth * 3.2);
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
    const { start, end } = shape;
    ctx.lineWidth = shape.size * scaleFactor;
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const w = Math.abs(end.x - start.x);
    const h = Math.abs(end.y - start.y);
    ctx.strokeRect(x, y, w, h);
  } else if (shape.kind === 'text') {
    const fontSize = Math.max(18, shape.size * 3.8) * scaleFactor;
    ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = 'top';
    // High-contrast outline for factory lighting legibility
    ctx.lineWidth = Math.max(3, fontSize * 0.14);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.strokeText(shape.text, shape.position.x, shape.position.y);
    ctx.fillStyle = shape.color;
    ctx.fillText(shape.text, shape.position.x, shape.position.y);
  }

  ctx.restore();
}

export const AnnotatorModal: React.FC<AnnotatorModalProps> = ({
  imageFile,
  initialCaption = '',
  initialCropMode = false,
  saveButtonLabel,
  currentIndex = 0,
  totalCount = 1,
  onCancel,
  onSave,
  onSaveAll,
}) => {
  const [drawingMode, setDrawingMode] = useState(false);
  const [cropMode, setCropMode] = useState(initialCropMode);
  const [cropAspect, setCropAspect] = useState<CropAspect>('free');
  const [cropRect, setCropRect] = useState<CropRect>({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
  const [hasTransformed, setHasTransformed] = useState(false);
  const [tool, setTool] = useState<AnnotTool>('pen');
  const [color, setColor] = useState<string>(COLORS[0].value);
  const [strokeSize, setStrokeSize] = useState<number>(STROKE_SIZES[1].value);
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [caption, setCaption] = useState(initialCaption);
  const [captionFocused, setCaptionFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  const [penOnlyMode, setPenOnlyMode] = useState(false);
  const [maxWidth, setMaxWidth] = useState<number>(() => {
    const saved =
      localStorage.getItem(IMAGE_SIZE_STORAGE_KEY) ??
      localStorage.getItem(LEGACY_IMAGE_SIZE_STORAGE_KEY);
    return saved !== null && Number.isFinite(Number(saved)) ? Number(saved) : 1600;
  });

  const handleSelectMaxWidth = (val: number) => {
    setMaxWidth(val);
    localStorage.setItem(IMAGE_SIZE_STORAGE_KEY, String(val));
  };

  // Text label prompt state
  const [pendingTextPos, setPendingTextPos] = useState<Point | null>(null);
  const [textInput, setTextInput] = useState('');

  // Zoom & Pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const imgRef = useRef<HTMLImageElement | HTMLCanvasElement | null>(null);
  const originalImgRef = useRef<HTMLImageElement | null>(null);
  const [imgSize, setImgSize] = useState<{ width: number; height: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const cropDragRef = useRef<{
    mode: CropDragMode;
    startX: number;
    startY: number;
    startRect: CropRect;
    stageW: number;
    stageH: number;
  } | null>(null);

  // Active pointers for S Pen vs multi-touch pinch-to-zoom/pan
  const activePointersRef = useRef<Map<number, { x: number; y: number; pointerType: string }>>(
    new Map()
  );
  const drawingPointerIdRef = useRef<number | null>(null);
  const pinchStartRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    startZoom: number;
    startPan: { x: number; y: number };
  } | null>(null);

  // Load image from Blob/File & reset per-image state when advancing in a multi-photo queue
  useEffect(() => {
    setShapes([]);
    setDraftShape(null);
    setCaption(initialCaption);
    setDrawingMode(false);
    setCropMode(initialCropMode);
    setCropAspect('free');
    setCropRect({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    setHasTransformed(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setImgSize(null);

    const url = URL.createObjectURL(imageFile);
    const img = new Image();
    img.onload = () => {
      originalImgRef.current = img;
      imgRef.current = img;
      setImgSize({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [imageFile, initialCaption, initialCropMode]);

  // Redraw canvas whenever image, shapes, or draftShape changes
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !imgSize) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const scaleFactor = canvas.width / 800;
    for (const s of shapes) {
      drawShape(ctx, s, scaleFactor);
    }
    if (draftShape) {
      drawShape(ctx, draftShape, scaleFactor);
    }
  }, [imgSize, shapes, draftShape]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  // Map client coordinates to canvas image coordinates
  const toCanvasPoint = (clientX: number, clientY: number, pressure?: number): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, pressure };
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * canvas.width;
    const y = ((clientY - rect.top) / rect.height) * canvas.height;
    return { x, y, pressure };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      pointerType: e.pointerType,
    });

    // If S Pen is detected, auto-enable palm rejection for touch if desired
    if (e.pointerType === 'pen' && !penOnlyMode) {
      // Keep track; if 2+ fingers touch, pinch still works
    }

    // Multi-touch (2+ pointers) => pinch-to-zoom / pan
    if (activePointersRef.current.size >= 2) {
      drawingPointerIdRef.current = null;
      setDraftShape(null);
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      pinchStartRef.current = {
        dist,
        midX,
        midY,
        startZoom: zoom,
        startPan: { ...pan },
      };
      return;
    }

    // Palm rejection when Pen-Only mode is active, or when drawing mode is off
    if (!drawingMode || (penOnlyMode && e.pointerType === 'touch')) {
      return;
    }

    const pt = toCanvasPoint(
      e.clientX,
      e.clientY,
      e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5
    );

    if (tool === 'text') {
      setPendingTextPos(pt);
      setTextInput('');
      return;
    }

    drawingPointerIdRef.current = e.pointerId;
    if (tool === 'pen') {
      setDraftShape({
        kind: 'pen',
        color,
        size: strokeSize,
        points: [pt],
      });
    } else if (tool === 'arrow') {
      setDraftShape({
        kind: 'arrow',
        color,
        size: strokeSize,
        start: pt,
        end: pt,
      });
    } else if (tool === 'rect') {
      setDraftShape({
        kind: 'rect',
        color,
        size: strokeSize,
        start: pt,
        end: pt,
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      pointerType: e.pointerType,
    });

    // Multi-touch pinch-to-zoom & pan
    if (activePointersRef.current.size >= 2 && pinchStartRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const scaleRatio = pinchStartRef.current.dist > 0 ? dist / pinchStartRef.current.dist : 1;
      const nextZoom = Math.min(4, Math.max(1, pinchStartRef.current.startZoom * scaleRatio));
      setZoom(nextZoom);
      setPan({
        x: pinchStartRef.current.startPan.x + (midX - pinchStartRef.current.midX),
        y: pinchStartRef.current.startPan.y + (midY - pinchStartRef.current.midY),
      });
      return;
    }

    if (drawingPointerIdRef.current !== e.pointerId || !draftShape) return;

    const pt = toCanvasPoint(
      e.clientX,
      e.clientY,
      e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5
    );

    if (draftShape.kind === 'pen') {
      setDraftShape({
        ...draftShape,
        points: [...draftShape.points, pt],
      });
    } else if (draftShape.kind === 'arrow' || draftShape.kind === 'rect') {
      setDraftShape({
        ...draftShape,
        end: pt,
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }

    if (drawingPointerIdRef.current === e.pointerId && draftShape) {
      setShapes((prev) => [...prev, draftShape]);
      setDraftShape(null);
      drawingPointerIdRef.current = null;
    }
  };

  const handleCommitText = () => {
    if (pendingTextPos && textInput.trim()) {
      setShapes((prev) => [
        ...prev,
        {
          kind: 'text',
          color,
          size: strokeSize,
          position: pendingTextPos,
          text: textInput.trim(),
        },
      ]);
    }
    setPendingTextPos(null);
    setTextInput('');
  };

  const getAspectNumeric = (aspect: CropAspect): number | null => {
    if (aspect === '4:3') return 4 / 3;
    if (aspect === '16:9') return 16 / 9;
    if (aspect === '1:1') return 1;
    return null;
  };

  const bakeWorkingCanvas = (): HTMLCanvasElement => {
    const img = imgRef.current;
    if (!img || !imgSize) throw new Error('Image not loaded');
    const c = document.createElement('canvas');
    c.width = imgSize.width;
    c.height = imgSize.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    ctx.drawImage(img, 0, 0, imgSize.width, imgSize.height);
    if (shapes.length > 0) {
      const displayWidth = canvasRef.current?.width || imgSize.width;
      const coordScale = imgSize.width / displayWidth;
      const strokeScale = imgSize.width / 800;
      ctx.save();
      ctx.scale(coordScale, coordScale);
      for (const s of shapes) {
        drawShape(ctx, s, strokeScale / coordScale);
      }
      ctx.restore();
    }
    return c;
  };

  const handleToggleCropMode = () => {
    if (cropMode) {
      setCropMode(false);
      return;
    }
    setDrawingMode(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCropRect({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    setCropAspect('free');
    setCropMode(true);
  };

  const handleSelectCropAspect = (aspect: CropAspect) => {
    setCropAspect(aspect);
    const ratio = getAspectNumeric(aspect);
    if (!ratio || !imgSize) return;
    // Target normalized ratio: (w * imgW) / (h * imgH) = ratio => w / h = ratio * imgH / imgW
    const normRatio = (ratio * imgSize.height) / imgSize.width;
    let w = 0.86;
    let h = w / normRatio;
    if (h > 0.86) {
      h = 0.86;
      w = h * normRatio;
    }
    setCropRect({
      x: Math.max(0, (1 - w) / 2),
      y: Math.max(0, (1 - h) / 2),
      w: Math.min(1, w),
      h: Math.min(1, h),
    });
  };

  const handleRotate90 = () => {
    if (!imgRef.current || !imgSize) return;
    const baked = bakeWorkingCanvas();
    const rot = document.createElement('canvas');
    rot.width = baked.height;
    rot.height = baked.width;
    const ctx = rot.getContext('2d');
    if (!ctx) return;
    ctx.translate(rot.width / 2, rot.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(baked, -baked.width / 2, -baked.height / 2);
    imgRef.current = rot;
    setShapes([]);
    setDraftShape(null);
    setImgSize({ width: rot.width, height: rot.height });
    setCropRect({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    setHasTransformed(true);
  };

  const handleApplyCrop = () => {
    if (!imgRef.current || !imgSize) return;
    const baked = bakeWorkingCanvas();
    const sx = Math.max(0, Math.round(cropRect.x * baked.width));
    const sy = Math.max(0, Math.round(cropRect.y * baked.height));
    const sw = Math.max(16, Math.min(baked.width - sx, Math.round(cropRect.w * baked.width)));
    const sh = Math.max(16, Math.min(baked.height - sy, Math.round(cropRect.h * baked.height)));

    const cropped = document.createElement('canvas');
    cropped.width = sw;
    cropped.height = sh;
    const ctx = cropped.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(baked, sx, sy, sw, sh, 0, 0, sw, sh);

    imgRef.current = cropped;
    setShapes([]);
    setDraftShape(null);
    setImgSize({ width: sw, height: sh });
    setCropMode(false);
    setHasTransformed(true);
  };

  const handleResetOriginal = () => {
    const orig = originalImgRef.current;
    if (!orig) return;
    imgRef.current = orig;
    setShapes([]);
    setDraftShape(null);
    setImgSize({ width: orig.naturalWidth, height: orig.naturalHeight });
    setCropRect({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    setHasTransformed(false);
  };

  const startCropDrag = (e: React.PointerEvent, mode: CropDragMode) => {
    e.preventDefault();
    e.stopPropagation();
    const stage = cropStageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    cropDragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startRect: { ...cropRect },
      stageW: rect.width,
      stageH: rect.height,
    };
  };

  const handleCropPointerMove = (e: React.PointerEvent) => {
    const drag = cropDragRef.current;
    if (!drag) return;
    e.preventDefault();
    const dx = (e.clientX - drag.startX) / drag.stageW;
    const dy = (e.clientY - drag.startY) / drag.stageH;
    const s = drag.startRect;
    const minSize = 0.08;

    if (drag.mode === 'move') {
      const nx = Math.max(0, Math.min(1 - s.w, s.x + dx));
      const ny = Math.max(0, Math.min(1 - s.h, s.y + dy));
      setCropRect({ x: nx, y: ny, w: s.w, h: s.h });
      return;
    }

    let left = s.x;
    let top = s.y;
    let right = s.x + s.w;
    let bottom = s.y + s.h;

    if (drag.mode.includes('w')) left = Math.max(0, Math.min(right - minSize, s.x + dx));
    if (drag.mode.includes('e')) right = Math.min(1, Math.max(left + minSize, s.x + s.w + dx));
    if (drag.mode.includes('n')) top = Math.max(0, Math.min(bottom - minSize, s.y + dy));
    if (drag.mode.includes('s')) bottom = Math.min(1, Math.max(top + minSize, s.y + s.h + dy));

    const aspect = getAspectNumeric(cropAspect);
    if (aspect && imgSize) {
      const normRatio = (aspect * imgSize.height) / imgSize.width;
      let w = right - left;
      let h = bottom - top;
      if (drag.mode === 'n' || drag.mode === 's') {
        w = h * normRatio;
        if (left + w > 1) {
          w = 1 - left;
          h = w / normRatio;
        }
        right = left + w;
        if (drag.mode === 'n') top = bottom - h;
        else bottom = top + h;
      } else {
        h = w / normRatio;
        if (drag.mode.includes('n')) {
          if (bottom - h < 0) {
            h = bottom;
            w = h * normRatio;
          }
          top = bottom - h;
        } else {
          if (top + h > 1) {
            h = 1 - top;
            w = h * normRatio;
          }
          bottom = top + h;
        }
        if (drag.mode.includes('w')) left = right - w;
        else right = left + w;
      }
    }

    setCropRect({
      x: Math.max(0, left),
      y: Math.max(0, top),
      w: Math.max(minSize, Math.min(1 - Math.max(0, left), right - left)),
      h: Math.max(minSize, Math.min(1 - Math.max(0, top), bottom - top)),
    });
  };

  const handleCropPointerUp = () => {
    cropDragRef.current = null;
  };

  const exportAnnotatedBlob = async (): Promise<Blob> => {
    const img = imgRef.current;
    if (!img || !imgSize) throw new Error('Image not loaded');

    const srcX = cropMode ? Math.max(0, Math.round(cropRect.x * imgSize.width)) : 0;
    const srcY = cropMode ? Math.max(0, Math.round(cropRect.y * imgSize.height)) : 0;
    const srcW = cropMode
      ? Math.max(16, Math.min(imgSize.width - srcX, Math.round(cropRect.w * imgSize.width)))
      : imgSize.width;
    const srcH = cropMode
      ? Math.max(16, Math.min(imgSize.height - srcY, Math.round(cropRect.h * imgSize.height)))
      : imgSize.height;

    const targetWidth = maxWidth > 0 ? Math.min(maxWidth, srcW) : srcW;
    const ratio = targetWidth / srcW;
    const targetHeight = Math.max(1, Math.round(srcH * ratio));

    const offscreen = document.createElement('canvas');
    offscreen.width = targetWidth;
    offscreen.height = targetHeight;
    const ctx = offscreen.getContext('2d');
    if (!ctx) throw new Error('Could not initialize offscreen canvas');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, targetWidth, targetHeight);

    // Scale shapes from display canvas dimensions to export dimensions
    if (shapes.length > 0) {
      const displayWidth = canvasRef.current?.width || imgSize.width;
      const fullCoordScale = (targetWidth / srcW) * (imgSize.width / displayWidth);
      const strokeScale = targetWidth / 800;

      ctx.save();
      ctx.translate(-srcX * (targetWidth / srcW), -srcY * (targetHeight / srcH));
      ctx.scale(fullCoordScale, fullCoordScale);
      for (const s of shapes) {
        drawShape(ctx, s, strokeScale / fullCoordScale);
      }
      ctx.restore();
    }

    return new Promise<Blob>((resolve, reject) => {
      offscreen.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to export JPEG blob'))),
        'image/jpeg',
        0.85
      );
    });
  };

  const handleSave = async (saveAll = false) => {
    if (!imgRef.current || !imgSize || saving) return;
    setSaving(true);
    try {
      const blob = await exportAnnotatedBlob();
      if (saveAll && onSaveAll) {
        await onSaveAll(blob, caption, maxWidth);
      } else {
        await onSave(blob, caption);
      }
    } finally {
      setSaving(false);
    }
  };

  const canvasWidth = imgSize ? Math.min(1600, imgSize.width) : 1200;
  const canvasHeight = imgSize
    ? Math.round((canvasWidth / imgSize.width) * imgSize.height)
    : 900;

  return (
    <div className="fixed inset-0 z-50 flex h-full flex-col overflow-hidden bg-slate-100 text-slate-900 dark:bg-slate-950 dark:text-slate-50">
      {/* Top Compact Utility Bar (Draw Toggle, Undo, Clear, Pen Mode, Size) */}
      <div className="order-1 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="flex items-center gap-1.5">
          {totalCount > 1 && (
            <span className="rounded-lg bg-amber-100 px-2 py-1 text-xs font-extrabold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              {currentIndex + 1} / {totalCount}
            </span>
          )}

          <button
            type="button"
            onClick={handleToggleCropMode}
            className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
              cropMode
                ? 'bg-blue-600 text-white shadow-2xs'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
            title="Cắt / xoay hình ảnh"
          >
            <Crop className="h-3.5 w-3.5" />
            {cropMode ? 'Cropping' : 'Cắt'}
          </button>

          <button
            type="button"
            onClick={() => {
              if (cropMode) setCropMode(false);
              setDrawingMode((v) => !v);
            }}
            className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
              drawingMode
                ? 'bg-amber-500 text-slate-950 shadow-2xs'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
            title="Bật/tắt công cụ vẽ lên hình"
          >
            <Pen className="h-3.5 w-3.5" />
            {drawingMode ? 'Drawing' : 'Draw'}
          </button>

          {hasTransformed && (
            <button
              type="button"
              onClick={handleResetOriginal}
              className="flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              title="Khôi phục ảnh gốc ban đầu"
            >
              <Undo2 className="h-3.5 w-3.5" />
              Ảnh gốc
            </button>
          )}

          {(drawingMode || shapes.length > 0) && (
            <>
              {drawingMode && (
                <button
                  type="button"
                  onClick={() => setPenOnlyMode((v) => !v)}
                  className={`rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                    penOnlyMode
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                  title="Palm rejection: ignore single-finger touch, draw with Apple Pencil / S Pen only"
                >
                  {penOnlyMode ? 'Stylus Only' : 'Stylus + Touch'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShapes((prev) => prev.slice(0, -1))}
                disabled={shapes.length === 0}
                className="rounded-xl bg-slate-200 p-2 text-slate-700 disabled:opacity-40 active:scale-95 dark:bg-slate-800 dark:text-slate-200"
                title="Undo"
              >
                <RotateCcw className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setShapes([])}
                disabled={shapes.length === 0}
                className="rounded-xl bg-slate-200 p-2 text-slate-700 disabled:opacity-40 active:scale-95 dark:bg-slate-800 dark:text-slate-200"
                title="Clear All"
              >
                <Eraser className="h-4 w-4" />
              </button>
            </>
          )}
        </div>

        {/* Image Export Size Selector */}
        <div className="flex items-center gap-1 rounded-xl bg-slate-200/80 p-1 dark:bg-slate-800">
          {IMAGE_SIZES.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => handleSelectMaxWidth(s.value)}
              className={`rounded-lg px-2 py-1 text-[11px] font-bold transition ${
                maxWidth === s.value
                  ? 'bg-amber-500 text-slate-950 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* Canvas Viewport (moves below caption box when typing so text is high & clearly visible) */}
      <div
        ref={containerRef}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-slate-100 dark:bg-slate-950 ${
          captionFocused ? 'order-3' : 'order-2'
        }`}
      >
        {imgSize ? (
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
            className="flex h-full w-full items-center justify-center p-3"
          >
            <div
              ref={cropStageRef}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              style={{ aspectRatio: `${canvasWidth} / ${canvasHeight}` }}
              className="relative flex max-h-full max-w-full items-center justify-center"
            >
              <canvas
                ref={canvasRef}
                width={canvasWidth}
                height={canvasHeight}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="touch-none-canvas block h-full w-full shadow-lg"
              />
              {cropMode && (
                <div className="absolute inset-0 select-none">
                  {/* Dimmed outer masks */}
                  <div
                    className="pointer-events-none absolute left-0 right-0 top-0 bg-slate-900/45"
                    style={{ height: `${cropRect.y * 100}%` }}
                  />
                  <div
                    className="pointer-events-none absolute bottom-0 left-0 right-0 bg-slate-900/45"
                    style={{ height: `${Math.max(0, 1 - cropRect.y - cropRect.h) * 100}%` }}
                  />
                  <div
                    className="pointer-events-none absolute left-0 bg-slate-900/45"
                    style={{
                      top: `${cropRect.y * 100}%`,
                      height: `${cropRect.h * 100}%`,
                      width: `${cropRect.x * 100}%`,
                    }}
                  />
                  <div
                    className="pointer-events-none absolute right-0 bg-slate-900/45"
                    style={{
                      top: `${cropRect.y * 100}%`,
                      height: `${cropRect.h * 100}%`,
                      width: `${Math.max(0, 1 - cropRect.x - cropRect.w) * 100}%`,
                    }}
                  />

                  {/* Interactive Crop Box */}
                  <div
                    onPointerDown={(e) => startCropDrag(e, 'move')}
                    style={{
                      left: `${cropRect.x * 100}%`,
                      top: `${cropRect.y * 100}%`,
                      width: `${cropRect.w * 100}%`,
                      height: `${cropRect.h * 100}%`,
                    }}
                    className="touch-none absolute cursor-move border-2 border-amber-400 shadow-2xs"
                  >
                    {/* Rule-of-thirds grid */}
                    <div className="pointer-events-none absolute inset-y-0 left-1/3 w-px bg-white/45" />
                    <div className="pointer-events-none absolute inset-y-0 left-2/3 w-px bg-white/45" />
                    <div className="pointer-events-none absolute inset-x-0 top-1/3 h-px bg-white/45" />
                    <div className="pointer-events-none absolute inset-x-0 top-2/3 h-px bg-white/45" />

                    {/* 4 large corner touch handles */}
                    {(
                      [
                        { mode: 'nw', pos: '-left-3 -top-3 cursor-nwse-resize' },
                        { mode: 'ne', pos: '-right-3 -top-3 cursor-nesw-resize' },
                        { mode: 'sw', pos: '-bottom-3 -left-3 cursor-nesw-resize' },
                        { mode: 'se', pos: '-bottom-3 -right-3 cursor-nwse-resize' },
                      ] as const
                    ).map(({ mode, pos }) => (
                      <div
                        key={mode}
                        onPointerDown={(e) => startCropDrag(e, mode)}
                        className={`touch-none absolute flex h-7 w-7 items-center justify-center ${pos}`}
                      >
                        <div className="h-3.5 w-3.5 rounded-xs border-2 border-amber-500 bg-white shadow" />
                      </div>
                    ))}

                    {/* Edge handles */}
                    <div
                      onPointerDown={(e) => startCropDrag(e, 'n')}
                      className="touch-none absolute -top-2.5 left-1/2 h-5 w-10 -translate-x-1/2 cursor-ns-resize flex items-center justify-center"
                    >
                      <div className="h-1 w-6 rounded-full bg-white shadow" />
                    </div>
                    <div
                      onPointerDown={(e) => startCropDrag(e, 's')}
                      className="touch-none absolute -bottom-2.5 left-1/2 h-5 w-10 -translate-x-1/2 cursor-ns-resize flex items-center justify-center"
                    >
                      <div className="h-1 w-6 rounded-full bg-white shadow" />
                    </div>
                    <div
                      onPointerDown={(e) => startCropDrag(e, 'w')}
                      className="touch-none absolute -left-2.5 top-1/2 h-10 w-5 -translate-y-1/2 cursor-ew-resize flex items-center justify-center"
                    >
                      <div className="h-6 w-1 rounded-full bg-white shadow" />
                    </div>
                    <div
                      onPointerDown={(e) => startCropDrag(e, 'e')}
                      className="touch-none absolute -right-2.5 top-1/2 h-10 w-5 -translate-y-1/2 cursor-ew-resize flex items-center justify-center"
                    >
                      <div className="h-6 w-1 rounded-full bg-white shadow" />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-sm text-slate-400">Loading photo...</div>
        )}

        {/* Crop Floating Bar */}
        {cropMode && !captionFocused && imgSize && (
          <div className="absolute bottom-3 left-1/2 z-20 flex max-w-[95vw] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white/95 px-2.5 py-2 shadow-xl backdrop-blur">
            {(['free', '4:3', '16:9', '1:1'] as const).map((asp) => (
              <button
                key={asp}
                type="button"
                onClick={() => handleSelectCropAspect(asp)}
                className={`rounded-lg px-2 py-1 text-[11px] font-bold transition ${
                  cropAspect === asp
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {asp === 'free' ? 'Tự do' : asp}
              </button>
            ))}
            <button
              type="button"
              onClick={handleRotate90}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
              title="Xoay 90°"
            >
              <RotateCw className="h-3.5 w-3.5" />
              90°
            </button>
            <button
              type="button"
              onClick={() => setCropMode(false)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={handleApplyCrop}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-extrabold text-slate-950 shadow-2xs"
            >
              <Check className="h-3.5 w-3.5" />
              Áp dụng cắt
            </button>
          </div>
        )}

        {/* Zoom Controls */}
        <div className="absolute right-3 top-3 flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(4, +(z + 0.5).toFixed(1)))}
            className="rounded-full bg-white/90 p-2 text-slate-700 shadow-sm ring-1 ring-slate-300 backdrop-blur dark:bg-slate-900/85 dark:text-slate-200 dark:ring-slate-700"
            title="Zoom In"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="rounded-full bg-white/90 px-2 py-1 text-[11px] font-bold text-slate-700 shadow-sm ring-1 ring-slate-300 backdrop-blur dark:bg-slate-900/85 dark:text-slate-200 dark:ring-slate-700"
          >
            {zoom.toFixed(1)}x
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)))}
            className="rounded-full bg-white/90 p-2 text-slate-700 shadow-sm ring-1 ring-slate-300 backdrop-blur dark:bg-slate-900/85 dark:text-slate-200 dark:ring-slate-700"
            title="Zoom Out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
        </div>

        {/* Floating Compact Toolbar (only shown when drawingMode is activated and not typing caption) */}
        {drawingMode && !captionFocused && (
          <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white/95 px-3 py-2 shadow-xl backdrop-blur dark:border-slate-700/80 dark:bg-slate-900/90">
          {/* Tools */}
          <div className="flex items-center gap-1 border-r border-slate-200 pr-2 dark:border-slate-700">
            {(
              [
                { id: 'pen', icon: Pen, label: 'Pen' },
                { id: 'arrow', icon: ArrowUpRight, label: 'Arrow' },
                { id: 'rect', icon: Square, label: 'Rectangle' },
                { id: 'text', icon: Type, label: 'Text' },
              ] as const
            ).map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTool(id)}
                title={label}
                className={`rounded-xl p-2 transition ${
                  tool === id
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-4 w-4" />
              </button>
            ))}
          </div>

          {/* Colors */}
          <div className="flex items-center gap-1.5 border-r border-slate-200 pr-2 dark:border-slate-700">
            {COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                onClick={() => setColor(c.value)}
                title={c.name}
                style={{ backgroundColor: c.value }}
                className={`h-6 w-6 rounded-full border-2 transition ${
                  color === c.value
                    ? 'scale-110 border-slate-900 ring-2 ring-amber-400 dark:border-white'
                    : 'border-white dark:border-slate-900'
                }`}
              />
            ))}
          </div>

          {/* Stroke Sizes */}
          <div className="flex items-center gap-1">
            {STROKE_SIZES.map((s) => (
              <button
                key={s.value}
                type="button"
                onClick={() => setStrokeSize(s.value)}
                title={s.label}
                className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                  strokeSize === s.value
                    ? 'bg-amber-100 ring-1 ring-amber-500 dark:bg-slate-700'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span
                  className="rounded-full bg-slate-800 dark:bg-white"
                  style={{ width: s.value + 3, height: s.value + 3 }}
                />
              </button>
            ))}
          </div>
        </div>
        )}
      </div>

      {/* Caption + Voice + Cancel / Save Bar (elevates to top below toolbar when typing) */}
      <div
        className={`shrink-0 space-y-2 border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900 ${
          captionFocused
            ? 'order-2 border-b shadow-md'
            : 'order-3 border-t pb-[max(0.75rem,env(safe-area-inset-bottom))]'
        }`}
      >
        <div className="flex items-start gap-2">
          <textarea
            rows={2}
            value={caption}
            onFocus={(e) => {
              setCaptionFocused(true);
              e.currentTarget.scrollIntoView({ block: 'nearest' });
            }}
            onBlur={() => setCaptionFocused(false)}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Nhập hoặc nói chú thích hình ảnh..."
            className="min-w-0 flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm leading-snug text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <VoiceInputButton
            showLangToggle
            onTranscript={(spoken) =>
              setCaption((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken))
            }
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 active:scale-95 dark:bg-slate-800 dark:text-slate-200"
          >
            <X className="h-4 w-4" />
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave(false)}
            disabled={saving || !imgSize}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-500 py-2.5 text-sm font-extrabold text-slate-950 shadow-md shadow-amber-500/20 disabled:opacity-50 active:scale-95"
          >
            <Check className="h-4 w-4" />
            {saving
              ? 'Saving...'
              : saveButtonLabel
                ? saveButtonLabel
                : totalCount > 1 && currentIndex + 1 < totalCount
                  ? `Save & Next (${currentIndex + 1}/${totalCount})`
                  : `Save (${maxWidth > 0 ? `${maxWidth}px` : 'Orig'})`}
          </button>
          {totalCount > 1 && currentIndex + 1 < totalCount && onSaveAll && (
            <button
              type="button"
              onClick={() => void handleSave(true)}
              disabled={saving || !imgSize}
              className="flex items-center justify-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-2.5 text-xs font-extrabold text-amber-800 disabled:opacity-50 active:scale-95 dark:text-amber-300"
              title="Lưu ảnh hiện tại và tự động thêm toàn bộ các ảnh còn lại"
            >
              Save All ({totalCount - currentIndex})
            </button>
          )}
        </div>
      </div>

      {/* Text Label Overlay Dialog */}
      {pendingTextPos && (
        <div className="fixed inset-0 z-60 flex items-start justify-center bg-slate-900/40 p-4 pt-16 backdrop-blur-xs sm:items-center sm:pt-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            <h3 className="mb-2 text-sm font-bold">Add Text Label</h3>
            <div className="mb-3 flex items-center gap-2">
              <input
                type="text"
                autoFocus
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCommitText();
                }}
                placeholder="e.g., 112°C, Valve A"
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <VoiceInputButton
                onTranscript={(spoken) =>
                  setTextInput((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken))
                }
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingTextPos(null)}
                className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCommitText}
                className="rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950"
              >
                Add Label
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
