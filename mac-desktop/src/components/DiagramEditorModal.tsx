import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Circle,
  Diamond,
  Eraser,
  Grid,
  Minus,
  Pen,
  RotateCcw,
  Square,
  Type,
  X,
} from 'lucide-react';

type DiagramTool = 'rect' | 'ellipse' | 'diamond' | 'arrow' | 'line' | 'pen' | 'text';

const STROKE_COLORS = ['#0F172A', '#2563EB', '#EF4444', '#D97706', '#16A34A'] as const;
const FILL_COLORS = [
  { label: 'None', value: '' },
  { label: 'Blue', value: '#DBEAFE' },
  { label: 'Amber', value: '#FEF3C7' },
  { label: 'Green', value: '#DCFCE7' },
  { label: 'Gray', value: '#F1F5F9' },
  { label: 'Red', value: '#FEE2E2' },
] as const;

interface Point {
  x: number;
  y: number;
}

type DiagramElement =
  | {
      kind: 'rect' | 'ellipse' | 'diamond' | 'arrow' | 'line';
      stroke: string;
      fill: string;
      width: number;
      start: Point;
      end: Point;
    }
  | { kind: 'pen'; stroke: string; width: number; points: Point[] }
  | { kind: 'text'; stroke: string; width: number; pos: Point; text: string };

function drawDiagramElement(ctx: CanvasRenderingContext2D, el: DiagramElement) {
  ctx.save();
  ctx.strokeStyle = el.stroke;
  ctx.lineWidth = el.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (el.kind === 'pen') {
    if (el.points.length > 0) {
      ctx.beginPath();
      ctx.moveTo(el.points[0].x, el.points[0].y);
      for (let i = 1; i < el.points.length; i++) ctx.lineTo(el.points[i].x, el.points[i].y);
      ctx.stroke();
    }
  } else if (el.kind === 'text') {
    const fontSize = Math.max(15, el.width * 5);
    ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.fillStyle = el.stroke;
    ctx.fillText(el.text, el.pos.x, el.pos.y);
  } else if (el.kind === 'line') {
    ctx.beginPath();
    ctx.moveTo(el.start.x, el.start.y);
    ctx.lineTo(el.end.x, el.end.y);
    ctx.stroke();
  } else if (el.kind === 'arrow') {
    ctx.beginPath();
    ctx.moveTo(el.start.x, el.start.y);
    ctx.lineTo(el.end.x, el.end.y);
    ctx.stroke();
    const angle = Math.atan2(el.end.y - el.start.y, el.end.x - el.start.x);
    const headLen = Math.max(12, el.width * 3.5);
    ctx.fillStyle = el.stroke;
    ctx.beginPath();
    ctx.moveTo(el.end.x, el.end.y);
    ctx.lineTo(
      el.end.x - headLen * Math.cos(angle - Math.PI / 6),
      el.end.y - headLen * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      el.end.x - headLen * Math.cos(angle + Math.PI / 6),
      el.end.y - headLen * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
  } else {
    const x = Math.min(el.start.x, el.end.x);
    const y = Math.min(el.start.y, el.end.y);
    const w = Math.abs(el.end.x - el.start.x);
    const h = Math.abs(el.end.y - el.start.y);

    ctx.beginPath();
    if (el.kind === 'rect') {
      ctx.roundRect(x, y, w, h, 8);
    } else if (el.kind === 'ellipse') {
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    } else if (el.kind === 'diamond') {
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, y + h / 2);
      ctx.closePath();
    }
    if (el.fill) {
      ctx.fillStyle = el.fill;
      ctx.fill();
    }
    ctx.stroke();
  }

  ctx.restore();
}

interface DiagramEditorModalProps {
  onCancel: () => void;
  onInsertDiagram: (dataUrl: string) => void;
}

export const DiagramEditorModal: React.FC<DiagramEditorModalProps> = ({
  onCancel,
  onInsertDiagram,
}) => {
  const [tool, setTool] = useState<DiagramTool>('rect');
  const [stroke, setStroke] = useState<string>(STROKE_COLORS[0]);
  const [fill, setFill] = useState<string>(FILL_COLORS[1].value);
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [snapGrid, setSnapGrid] = useState<boolean>(true);
  const [elements, setElements] = useState<DiagramElement[]>([]);
  const [draft, setDraft] = useState<DiagramElement | null>(null);
  const [pendingText, setPendingText] = useState<Point | null>(null);
  const [textVal, setTextVal] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);

  const renderScene = useCallback(
    (includeGrid: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      if (includeGrid) {
        ctx.fillStyle = '#CBD5E1';
        for (let x = 20; x < canvas.width; x += 20) {
          for (let y = 20; y < canvas.height; y += 20) {
            ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
          }
        }
      }

      for (const el of elements) drawDiagramElement(ctx, el);
      if (draft) drawDiagramElement(ctx, draft);
    },
    [elements, draft]
  );

  useEffect(() => {
    renderScene(snapGrid);
  }, [renderScene, snapGrid]);

  const getPoint = (e: React.MouseEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    let x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    let y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    if (snapGrid && tool !== 'pen') {
      x = Math.round(x / 20) * 20;
      y = Math.round(y / 20) * 20;
    }
    return { x, y };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getPoint(e);
    if (tool === 'text') {
      setPendingText(pt);
      setTextVal('');
      return;
    }
    isDrawingRef.current = true;
    if (tool === 'pen') {
      setDraft({ kind: 'pen', stroke, width: strokeWidth, points: [pt] });
    } else {
      setDraft({ kind: tool, stroke, fill, width: strokeWidth, start: pt, end: pt });
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !draft) return;
    const pt = getPoint(e);
    if (draft.kind === 'pen') {
      setDraft({ ...draft, points: [...draft.points, pt] });
    } else if (draft.kind !== 'text') {
      setDraft({ ...draft, end: pt });
    }
  };

  const handleMouseUp = () => {
    isDrawingRef.current = false;
    if (draft) {
      setElements((prev) => [...prev, draft]);
      setDraft(null);
    }
  };

  const commitText = () => {
    if (pendingText && textVal.trim()) {
      setElements((prev) => [
        ...prev,
        { kind: 'text', stroke, width: strokeWidth, pos: pendingText, text: textVal.trim() },
      ]);
    }
    setPendingText(null);
    setTextVal('');
  };

  const handleInsert = () => {
    renderScene(false);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    renderScene(snapGrid);
    onInsertDiagram(dataUrl);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-6 backdrop-blur-xs">
      <div className="flex h-[86vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl">
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'rect', icon: Square, label: 'Box' },
                { id: 'ellipse', icon: Circle, label: 'Circle' },
                { id: 'diamond', icon: Diamond, label: 'Decision' },
                { id: 'arrow', icon: ArrowRight, label: 'Arrow' },
                { id: 'line', icon: Minus, label: 'Line' },
                { id: 'pen', icon: Pen, label: 'Draw' },
                { id: 'text', icon: Type, label: 'Text' },
              ] as const
            ).map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTool(id)}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  tool === id
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}

            <div className="mx-1 h-5 w-px bg-slate-300" />

            <span className="text-[11px] font-semibold text-slate-500">Stroke:</span>
            {STROKE_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setStroke(c)}
                style={{ backgroundColor: c }}
                className={`h-5 w-5 rounded-full border-2 ${
                  stroke === c ? 'scale-110 border-slate-900 ring-2 ring-blue-400' : 'border-white'
                }`}
              />
            ))}

            <div className="mx-1 h-5 w-px bg-slate-300" />

            <span className="text-[11px] font-semibold text-slate-500">Fill:</span>
            {FILL_COLORS.map((c) => (
              <button
                key={c.label}
                type="button"
                title={`Fill: ${c.label}`}
                onClick={() => setFill(c.value)}
                style={{ backgroundColor: c.value || '#FFFFFF' }}
                className={`h-5 w-5 rounded border ${
                  fill === c.value
                    ? 'scale-110 border-blue-600 ring-2 ring-blue-300'
                    : 'border-slate-300'
                }`}
              />
            ))}

            <div className="mx-1 h-5 w-px bg-slate-300" />

            <select
              value={strokeWidth}
              onChange={(e) => setStrokeWidth(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700"
            >
              <option value={2}>2px</option>
              <option value={3}>3px</option>
              <option value={5}>5px</option>
            </select>

            <button
              type="button"
              onClick={() => setSnapGrid((v) => !v)}
              className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold ${
                snapGrid
                  ? 'bg-amber-100 text-amber-800'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
              title="Snap shapes to 20px grid"
            >
              <Grid className="h-3.5 w-3.5" />
              Grid
            </button>

            <button
              type="button"
              onClick={() => setElements((prev) => prev.slice(0, -1))}
              disabled={elements.length === 0}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 disabled:opacity-40"
              title="Undo"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setElements([])}
              disabled={elements.length === 0}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-rose-600 disabled:opacity-40"
              title="Clear All"
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Diagram Canvas */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-100 p-4">
          <canvas
            ref={canvasRef}
            width={1000}
            height={580}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            className="max-h-full max-w-full cursor-crosshair rounded-xl border border-slate-300 bg-white shadow-sm"
          />

          {pendingText && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-900/25">
              <div className="w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
                <div className="mb-2 text-xs font-bold">Add Diagram Text</div>
                <input
                  type="text"
                  autoFocus
                  value={textVal}
                  onChange={(e) => setTextVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitText();
                  }}
                  placeholder="Step 1: Check pressure..."
                  className="mb-2 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingText(null)}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={commitText}
                    className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-bold text-white"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-white px-4 py-3">
          <span className="text-xs text-slate-500">
            Drag to draw shapes &amp; arrows. Diagrams export cleanly to Word (.docx).
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleInsert}
              disabled={elements.length === 0}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700 disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              Insert Diagram to Report
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
