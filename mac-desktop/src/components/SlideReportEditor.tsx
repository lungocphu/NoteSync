import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Copy,
  CopyPlus,
  Download,
  FileText,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  Languages,
  Layers,
  LayoutTemplate,
  Move,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  Plus,
  Presentation,
  Printer,
  RotateCcw,
  Shapes,
  StickyNote,
  Table2,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type {
  SlideAspect,
  SlideDeck,
  SlideElement,
  SlideItem,
  SlideLayout,
} from '../types';
import { buildPptxBlob, exportSlideDeckToPptx } from '../utils/exportPptx';
import { exportPptxToGoogleSlides } from '../services/driveSyncDesktop';
import { extractImagesFromHtmlDrop, isExternalImageDrag } from '../services/imageImportDesktop';
import { translateViToEn } from '../utils/translateViToEn';
import {
  BUILTIN_SLIDE_TEMPLATES,
  deleteCustomSlideTemplate,
  loadCustomSlideTemplates,
  saveCustomSlideTemplate,
  type SlideTemplate,
} from '../utils/slideTemplates';
import { DiagramEditorModal } from './DiagramEditorModal';

const SLIDE_BG_PRESETS = [
  { label: 'White', value: '#FFFFFF' },
  { label: 'Slate Light', value: '#F8FAFC' },
  { label: 'Warm Amber', value: '#FFFBEB' },
  { label: 'Sky Light', value: '#EFF6FF' },
  { label: 'Mint Light', value: '#F0FDF4' },
] as const;

const BOX_FILL_PRESETS = [
  { label: 'None', value: 'transparent' },
  { label: 'White', value: '#FFFFFF' },
  { label: 'Light Gray', value: '#F1F5F9' },
  { label: 'Light Amber', value: '#FEF3C7' },
  { label: 'Light Blue', value: '#DBEAFE' },
] as const;

const TEXT_COLOR_PRESETS = ['#0F172A', '#334155', '#1D4ED8', '#B45309', '#DC2626'] as const;

const LAYOUT_OPTIONS: Array<{ id: SlideLayout; label: string }> = [
  { id: 'content', label: 'Content' },
  { id: 'title', label: 'Title Slide' },
  { id: 'two_column', label: '2 Columns' },
  { id: 'media_caption', label: 'Photo + Text' },
  { id: 'table', label: 'Table' },
  { id: 'blank', label: 'Blank' },
];

export function makeElementId(): string {
  return `el_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createElementsForLayout(layout: SlideLayout, title = ''): SlideElement[] {
  if (layout === 'blank') return [];
  if (layout === 'title') {
    return [
      {
        id: makeElementId(),
        kind: 'text',
        x: 10,
        y: 28,
        w: 80,
        h: 22,
        text: title || 'Field Trial Presentation',
        fontSize: 28,
        bold: true,
        align: 'center',
        color: '#0F172A',
      },
      {
        id: makeElementId(),
        kind: 'text',
        x: 15,
        y: 54,
        w: 70,
        h: 16,
        text: 'Prepared with NoteSync',
        fontSize: 15,
        align: 'center',
        color: '#475569',
      },
    ];
  }
  if (layout === 'two_column') {
    return [
      {
        id: makeElementId(),
        kind: 'text',
        x: 5,
        y: 6,
        w: 90,
        h: 12,
        text: title || 'Comparison / 2 Columns',
        fontSize: 20,
        bold: true,
        color: '#0F172A',
      },
      {
        id: makeElementId(),
        kind: 'text',
        x: 5,
        y: 21,
        w: 43,
        h: 70,
        text: 'Left column notes...',
        fontSize: 14,
        color: '#1E293B',
        fillColor: '#F8FAFC',
        borderColor: '#E2E8F0',
      },
      {
        id: makeElementId(),
        kind: 'text',
        x: 52,
        y: 21,
        w: 43,
        h: 70,
        text: 'Right column notes (or paste/insert photo)...',
        fontSize: 14,
        color: '#1E293B',
        fillColor: '#F8FAFC',
        borderColor: '#E2E8F0',
      },
    ];
  }
  if (layout === 'media_caption') {
    return [
      {
        id: makeElementId(),
        kind: 'text',
        x: 5,
        y: 6,
        w: 90,
        h: 12,
        text: title || 'Photo Observation',
        fontSize: 20,
        bold: true,
        color: '#0F172A',
      },
      {
        id: makeElementId(),
        kind: 'text',
        x: 5,
        y: 74,
        w: 90,
        h: 18,
        text: 'Caption / observation notes...',
        fontSize: 13,
        color: '#334155',
      },
    ];
  }
  if (layout === 'table') {
    return [
      {
        id: makeElementId(),
        kind: 'text',
        x: 5,
        y: 6,
        w: 90,
        h: 12,
        text: title || 'Data Table',
        fontSize: 20,
        bold: true,
        color: '#0F172A',
      },
      {
        id: makeElementId(),
        kind: 'table',
        x: 5,
        y: 21,
        w: 90,
        h: 68,
        rows: [
          ['Parameter', 'Target', 'Actual'],
          ['Sample 1', '', ''],
          ['Sample 2', '', ''],
        ],
        fontSize: 12,
      },
    ];
  }
  // default 'content'
  return [
    {
      id: makeElementId(),
      kind: 'text',
      x: 5,
      y: 6,
      w: 90,
      h: 12,
      text: title || 'Slide Title',
      fontSize: 20,
      bold: true,
      color: '#0F172A',
    },
    {
      id: makeElementId(),
      kind: 'text',
      x: 5,
      y: 21,
      w: 90,
      h: 70,
      text: '',
      fontSize: 14,
      color: '#1E293B',
    },
  ];
}

export function createEmptySlide(layout: SlideLayout = 'content', title = ''): SlideItem {
  return {
    id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    layout,
    elements: createElementsForLayout(layout, title),
    bgColor: '#FFFFFF',
    accentColor: '#F59E0B',
    notes: '',
  };
}

function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

interface SlideReportEditorProps {
  deck: SlideDeck;
  activeSlideId: string;
  onSelectSlide: (id: string) => void;
  onChangeDeck: (updater: (prev: SlideDeck) => SlideDeck) => void;
  onResetDeck: () => void;
  onPrintSlides: () => void;
  onHide?: () => void;
}

export const SlideReportEditor: React.FC<SlideReportEditorProps> = ({
  deck,
  activeSlideId,
  onSelectSlide,
  onChangeDeck,
  onResetDeck,
  onPrintSlides,
  onHide,
}) => {
  const [showSlideList, setShowSlideList] = useState(true);
  const [showNotes, setShowNotes] = useState(false);
  const [showTranslator, setShowTranslator] = useState(false);
  const [showDiagramModal, setShowDiagramModal] = useState(false);
  const [showTemplatesModal, setShowTemplatesModal] = useState(false);
  const [customTemplates, setCustomTemplates] = useState<SlideTemplate[]>(() =>
    loadCustomSlideTemplates()
  );
  const [newTemplateName, setNewTemplateName] = useState('');
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [newSlideLayout, setNewSlideLayout] = useState<SlideLayout>('content');
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [viInput, setViInput] = useState('');
  const [enOutput, setEnOutput] = useState('');
  const [translating, setTranslating] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const interactionRef = useRef<{
    mode: 'move' | 'resize';
    elId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const activeIndex = Math.max(
    0,
    deck.slides.findIndex((s) => s.id === activeSlideId)
  );
  const activeSlide = deck.slides[activeIndex] || deck.slides[0];
  const selectedEl = activeSlide?.elements.find((e) => e.id === selectedElId) || null;

  useEffect(() => {
    setSelectedElId(null);
  }, [activeSlideId]);

  const updateActiveSlide = useCallback(
    (updater: (slide: SlideItem) => SlideItem) => {
      if (!activeSlide) return;
      onChangeDeck((prev) => ({
        ...prev,
        slides: prev.slides.map((s) => (s.id === activeSlide.id ? updater(s) : s)),
      }));
    },
    [activeSlide, onChangeDeck]
  );

  const updateElement = useCallback(
    (elId: string, patch: Partial<SlideElement>) => {
      updateActiveSlide((s) => ({
        ...s,
        elements: s.elements.map((el) => (el.id === elId ? { ...el, ...patch } : el)),
      }));
    },
    [updateActiveSlide]
  );

  // Pointer drag / resize handling on slide canvas
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const state = interactionRef.current;
      const canvas = canvasRef.current;
      if (!state || !canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dxPct = ((e.clientX - state.startX) / rect.width) * 100;
      const dyPct = ((e.clientY - state.startY) / rect.height) * 100;

      if (state.mode === 'move') {
        const nextX = Math.max(0, Math.min(100 - state.origW, state.origX + dxPct));
        const nextY = Math.max(0, Math.min(100 - state.origH, state.origY + dyPct));
        updateElement(state.elId, {
          x: Math.round(nextX * 10) / 10,
          y: Math.round(nextY * 10) / 10,
        });
      } else {
        const nextW = Math.max(10, Math.min(100 - state.origX, state.origW + dxPct));
        const nextH = Math.max(8, Math.min(100 - state.origY, state.origH + dyPct));
        updateElement(state.elId, {
          w: Math.round(nextW * 10) / 10,
          h: Math.round(nextH * 10) / 10,
        });
      }
    };

    const onMouseUp = () => {
      interactionRef.current = null;
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [updateElement]);

  const addElementToSlide = useCallback(
    (el: SlideElement) => {
      updateActiveSlide((s) => ({
        ...s,
        elements: [...s.elements, el],
      }));
      setSelectedElId(el.id);
    },
    [updateActiveSlide]
  );

  const handleAddTextBox = () => {
    addElementToSlide({
      id: makeElementId(),
      kind: 'text',
      x: 12,
      y: 25,
      w: 45,
      h: 22,
      text: 'New text box...',
      fontSize: deck.fontSizePt || 14,
      color: '#0F172A',
      fillColor: 'transparent',
      borderColor: 'transparent',
    });
  };

  const handleAddTable = () => {
    addElementToSlide({
      id: makeElementId(),
      kind: 'table',
      x: 10,
      y: 25,
      w: 80,
      h: 55,
      rows: [
        ['Column 1', 'Column 2', 'Column 3'],
        ['', '', ''],
        ['', '', ''],
      ],
      fontSize: 12,
    });
  };

  const handleInsertImageBlob = async (blob: Blob) => {
    const src = await fileToDataUrl(blob);
    addElementToSlide({
      id: makeElementId(),
      kind: 'image',
      x: 18,
      y: 20,
      w: 48,
      h: 54,
      src,
    });
  };

  const handleCanvasPaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find((item) => item.type.startsWith('image/'));
    if (imgItem) {
      e.preventDefault();
      const file = imgItem.getAsFile();
      if (file) await handleInsertImageBlob(file);
      return;
    }

    const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
    if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
      const text = e.clipboardData?.getData('text/plain')?.trim();
      if (text) {
        e.preventDefault();
        addElementToSlide({
          id: makeElementId(),
          kind: 'text',
          x: 10,
          y: 25,
          w: 65,
          h: 30,
          text,
          fontSize: deck.fontSizePt || 14,
          color: '#0F172A',
        });
      }
    }
  };

  const handleCanvasDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    if (!isExternalImageDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    try {
      const res = await extractImagesFromHtmlDrop(e.dataTransfer);
      for (const blob of res.blobs) {
        await handleInsertImageBlob(blob);
      }
    } catch {
      // Fallback to direct image file check if remote fetch fails
      const file = Array.from(e.dataTransfer.files || []).find((f) => f.type.startsWith('image/'));
      if (file) await handleInsertImageBlob(file);
    }
  };

  const handleDuplicateElement = () => {
    if (!selectedEl) return;
    const copy: SlideElement = {
      ...selectedEl,
      id: makeElementId(),
      x: Math.min(85, selectedEl.x + 3),
      y: Math.min(85, selectedEl.y + 3),
      rows: selectedEl.rows ? selectedEl.rows.map((r) => [...r]) : undefined,
    };
    addElementToSlide(copy);
  };

  const handleDeleteElement = (elId: string) => {
    updateActiveSlide((s) => ({
      ...s,
      elements: s.elements.filter((e) => e.id !== elId),
    }));
    if (selectedElId === elId) setSelectedElId(null);
  };

  const handleLayerElement = (dir: 1 | -1) => {
    if (!selectedEl || !activeSlide) return;
    const idx = activeSlide.elements.findIndex((e) => e.id === selectedEl.id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= activeSlide.elements.length) return;
    updateActiveSlide((s) => {
      const next = [...s.elements];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return { ...s, elements: next };
    });
  };

  const handleAddSlide = (layout: SlideLayout = newSlideLayout) => {
    const next = createEmptySlide(layout, `Slide ${deck.slides.length + 1}`);
    onChangeDeck((prev) => {
      const idx = prev.slides.findIndex((s) => s.id === activeSlide?.id);
      const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
      const slides = [...prev.slides];
      slides.splice(insertAt, 0, next);
      return { ...prev, slides };
    });
    onSelectSlide(next.id);
  };

  const handleDuplicateSlide = () => {
    if (!activeSlide) return;
    const copy: SlideItem = {
      ...activeSlide,
      id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      elements: activeSlide.elements.map((el) => ({
        ...el,
        id: makeElementId(),
        rows: el.rows ? el.rows.map((r) => [...r]) : undefined,
      })),
    };
    onChangeDeck((prev) => {
      const slides = [...prev.slides];
      slides.splice(activeIndex + 1, 0, copy);
      return { ...prev, slides };
    });
    onSelectSlide(copy.id);
  };

  const handleDeleteSlide = (id: string) => {
    if (deck.slides.length <= 1) return;
    const idx = deck.slides.findIndex((s) => s.id === id);
    const remaining = deck.slides.filter((s) => s.id !== id);
    onChangeDeck((prev) => ({ ...prev, slides: remaining }));
    if (id === activeSlide?.id) {
      const fallback = remaining[Math.max(0, idx - 1)] || remaining[0];
      if (fallback) onSelectSlide(fallback.id);
    }
  };

  const handleMoveSlide = (dir: -1 | 1) => {
    const target = activeIndex + dir;
    if (target < 0 || target >= deck.slides.length) return;
    onChangeDeck((prev) => {
      const slides = [...prev.slides];
      const [moved] = slides.splice(activeIndex, 1);
      slides.splice(target, 0, moved);
      return { ...prev, slides };
    });
  };

  const handleExportPptx = async () => {
    try {
      setExportStatus('Exporting .pptx...');
      const slug = (deck.title || 'notesync-slides')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const saved = await exportSlideDeckToPptx(deck, `${slug || 'slides'}.pptx`);
      setExportStatus(saved ? 'Exported .pptx!' : null);
      if (saved) setTimeout(() => setExportStatus(null), 2500);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    }
  };

  const handleExportGoogleSlides = async () => {
    try {
      setExportStatus('Uploading to Google Slides...');
      const blob = await buildPptxBlob(deck);
      await exportPptxToGoogleSlides(blob, deck.title || 'NoteSync Presentation');
      setExportStatus('Opened in Google Slides!');
      setTimeout(() => setExportStatus(null), 3000);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    }
  };

  const handleTranslateSlide = async () => {
    if (!activeSlide || translating) return;
    setTranslating(true);
    setExportStatus('Translating slide VI → EN...');
    try {
      const translatedElements = await Promise.all(
        activeSlide.elements.map(async (el) => {
          if (el.kind === 'text' && el.text?.trim()) {
            const en = await translateViToEn(el.text);
            return { ...el, text: en || el.text };
          }
          return el;
        })
      );
      updateActiveSlide((s) => ({ ...s, elements: translatedElements }));
      setExportStatus('Slide translated!');
      setTimeout(() => setExportStatus(null), 2000);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    } finally {
      setTranslating(false);
    }
  };

  const handleTranslateBox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!viInput.trim() || translating) return;
    setTranslating(true);
    try {
      const en = await translateViToEn(viInput);
      setEnOutput(en);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    } finally {
      setTranslating(false);
    }
  };

  if (!activeSlide) return null;

  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-200 text-slate-900 print:hidden">
      {/* Row 1: Deck Title & Export */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-300 bg-white px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSlideList((v) => !v)}
            className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 hover:bg-slate-100"
            title={showSlideList ? 'Collapse slide list' : 'Expand slide list'}
          >
            {showSlideList ? (
              <PanelLeftClose className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            )}
          </button>
          <Presentation className="h-4 w-4 shrink-0 text-amber-500" />
          <input
            type="text"
            value={deck.title}
            onChange={(e) => onChangeDeck((prev) => ({ ...prev, title: e.target.value }))}
            placeholder="Presentation Title..."
            className="min-w-0 w-44 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-bold text-slate-900 hover:border-slate-300 focus:border-amber-500 focus:bg-slate-50 focus:outline-none"
          />
          <span className="hidden text-[11px] font-medium text-slate-400 sm:inline">
            {deck.slides.length} slides · Auto-saved
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {exportStatus && (
            <span className="text-[11px] font-semibold text-blue-700">{exportStatus}</span>
          )}
          <button
            type="button"
            onClick={() => setShowTemplatesModal(true)}
            className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
            title="Use Report Form Template or Save Current Form"
          >
            <LayoutTemplate className="h-3.5 w-3.5 text-amber-500" />
            Templates
          </button>
          <button
            type="button"
            onClick={() => setShowTranslator((v) => !v)}
            className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-bold transition ${
              showTranslator
                ? 'border-blue-500 bg-blue-600 text-white'
                : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
            }`}
            title="Toggle VI → EN Translator"
          >
            <Languages className="h-3.5 w-3.5" />
            VI→EN
          </button>
          <button
            type="button"
            onClick={() => void handleExportPptx()}
            className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-white shadow-2xs hover:bg-amber-600"
            title="Export PowerPoint (.pptx)"
          >
            <Download className="h-3.5 w-3.5" />
            .pptx
          </button>
          <button
            type="button"
            onClick={() => void handleExportGoogleSlides()}
            className="flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
            title="Upload .pptx to Drive and open in Google Slides (Chrome)"
          >
            <Presentation className="h-3.5 w-3.5" />
            Google Slides
          </button>
          <button
            type="button"
            onClick={onPrintSlides}
            className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-slate-100"
            title="Export Slides to PDF"
          >
            <Printer className="h-3.5 w-3.5" />
            PDF
          </button>
          <button
            type="button"
            onClick={onResetDeck}
            className="rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 hover:bg-slate-100"
            title="New Presentation Deck"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          {onHide && (
            <button
              type="button"
              onClick={onHide}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
              title="Hide Slides panel"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
              Hide
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Slide Elements & Formatting Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs text-slate-700">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center overflow-hidden rounded-md border border-slate-300 bg-white">
            <button
              type="button"
              onClick={() => handleAddSlide(newSlideLayout)}
              className="flex items-center gap-1 bg-slate-900 px-2 py-1 text-[11px] font-bold text-white hover:bg-slate-800"
            >
              <Plus className="h-3 w-3" />
              Slide
            </button>
            <select
              value={newSlideLayout}
              onChange={(e) => setNewSlideLayout(e.target.value as SlideLayout)}
              className="bg-transparent px-1.5 py-1 text-[11px] font-semibold focus:outline-none"
              title="Layout for new slide"
            >
              {LAYOUT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={handleAddTextBox}
            className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold hover:bg-slate-100"
            title="Add movable Text Box"
          >
            <Type className="h-3 w-3 text-slate-700" />
            Text Box
          </button>

          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold hover:bg-slate-100"
            title="Insert Image (or Cmd+V / Drag & Drop onto slide)"
          >
            <ImagePlus className="h-3 w-3 text-amber-600" />
            Image
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleInsertImageBlob(f);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={handleAddTable}
            className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold hover:bg-slate-100"
            title="Insert Table"
          >
            <Table2 className="h-3 w-3 text-emerald-600" />
            Table
          </button>

          <button
            type="button"
            onClick={() => setShowDiagramModal(true)}
            className="flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
            title="Draw diagram & insert into slide"
          >
            <Shapes className="h-3 w-3" />
            Diagram
          </button>

          <select
            value={deck.aspect}
            onChange={(e) =>
              onChangeDeck((prev) => ({ ...prev, aspect: e.target.value as SlideAspect }))
            }
            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold focus:outline-none"
            title="Slide aspect ratio"
          >
            <option value="16:9">16:9</option>
            <option value="4:3">4:3</option>
          </select>

          <div className="flex items-center gap-1 pl-1">
            {SLIDE_BG_PRESETS.map((bg) => (
              <button
                key={bg.value}
                type="button"
                title={`Slide background: ${bg.label}`}
                onClick={() =>
                  updateActiveSlide((s) => ({ ...s, bgColor: bg.value }))
                }
                style={{ backgroundColor: bg.value }}
                className={`h-4 w-4 rounded-full border transition hover:scale-110 ${
                  (activeSlide.bgColor || '#FFFFFF') === bg.value
                    ? 'border-amber-500 ring-2 ring-amber-300'
                    : 'border-slate-300'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            disabled={translating}
            onClick={() => void handleTranslateSlide()}
            className="flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 disabled:opacity-50"
            title="Translate all text boxes on current slide VI → EN"
          >
            <Languages className="h-3 w-3" />
            Translate Slide
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => handleMoveSlide(-1)}
            disabled={activeIndex === 0}
            className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-35"
            title="Move slide up"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => handleMoveSlide(1)}
            disabled={activeIndex >= deck.slides.length - 1}
            className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-35"
            title="Move slide down"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleDuplicateSlide}
            className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100"
            title="Duplicate slide"
          >
            <CopyPlus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => handleDeleteSlide(activeSlide.id)}
            disabled={deck.slides.length <= 1}
            className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50 disabled:opacity-35"
            title="Delete slide"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Contextual Selected Element Toolbar (PowerPoint-style) */}
      {selectedEl && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-200 bg-blue-50 px-3.5 py-1 text-[11px] text-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-blue-700 uppercase">{selectedEl.kind}:</span>

            {selectedEl.kind === 'text' && (
              <>
                <select
                  value={selectedEl.fontSize || 14}
                  onChange={(e) =>
                    updateElement(selectedEl.id, { fontSize: Number(e.target.value) })
                  }
                  className="rounded border border-blue-200 bg-white px-1.5 py-0.5 font-semibold"
                  title="Font size"
                >
                  {[10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36].map((pt) => (
                    <option key={pt} value={pt}>
                      {pt}pt
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => updateElement(selectedEl.id, { bold: !selectedEl.bold })}
                  className={`rounded p-1 ${
                    selectedEl.bold ? 'bg-blue-600 text-white' : 'bg-white hover:bg-slate-100'
                  }`}
                  title="Bold"
                >
                  <Bold className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => updateElement(selectedEl.id, { italic: !selectedEl.italic })}
                  className={`rounded p-1 ${
                    selectedEl.italic ? 'bg-blue-600 text-white' : 'bg-white hover:bg-slate-100'
                  }`}
                  title="Italic"
                >
                  <Italic className="h-3 w-3" />
                </button>
                {(
                  [
                    { id: 'left', icon: AlignLeft },
                    { id: 'center', icon: AlignCenter },
                    { id: 'right', icon: AlignRight },
                  ] as const
                ).map(({ id, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => updateElement(selectedEl.id, { align: id })}
                    className={`rounded p-1 ${
                      (selectedEl.align || 'left') === id
                        ? 'bg-blue-600 text-white'
                        : 'bg-white hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                  </button>
                ))}
                <div className="mx-1 h-3.5 w-px bg-blue-200" />
                <span className="text-slate-500">Text:</span>
                {TEXT_COLOR_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => updateElement(selectedEl.id, { color: c })}
                    style={{ backgroundColor: c }}
                    className={`h-3.5 w-3.5 rounded-full border ${
                      (selectedEl.color || '#0F172A') === c
                        ? 'ring-2 ring-blue-500'
                        : 'border-white'
                    }`}
                  />
                ))}
                <div className="mx-1 h-3.5 w-px bg-blue-200" />
                <span className="text-slate-500">Fill:</span>
                {BOX_FILL_PRESETS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    title={f.label}
                    onClick={() => updateElement(selectedEl.id, { fillColor: f.value })}
                    style={{
                      backgroundColor: f.value === 'transparent' ? '#FFFFFF' : f.value,
                    }}
                    className={`h-3.5 w-3.5 rounded border border-slate-400 ${
                      (selectedEl.fillColor || 'transparent') === f.value
                        ? 'ring-2 ring-blue-500'
                        : ''
                    }`}
                  />
                ))}
              </>
            )}

            {selectedEl.kind === 'table' && selectedEl.rows && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const cols = selectedEl.rows?.[0]?.length || 3;
                    updateElement(selectedEl.id, {
                      rows: [...selectedEl.rows!, Array(cols).fill('')],
                    });
                  }}
                  className="rounded bg-white px-2 py-0.5 font-semibold hover:bg-slate-100"
                >
                  +Row
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateElement(selectedEl.id, {
                      rows: selectedEl.rows!.map((r) => [...r, '']),
                    });
                  }}
                  className="rounded bg-white px-2 py-0.5 font-semibold hover:bg-slate-100"
                >
                  +Col
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => handleLayerElement(-1)}
              className="flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-semibold hover:bg-slate-100"
              title="Send Backward"
            >
              <Layers className="h-3 w-3" />↓
            </button>
            <button
              type="button"
              onClick={() => handleLayerElement(1)}
              className="flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-semibold hover:bg-slate-100"
              title="Bring Forward"
            >
              <Layers className="h-3 w-3" />↑
            </button>
            <button
              type="button"
              onClick={handleDuplicateElement}
              className="flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-semibold hover:bg-slate-100"
              title="Duplicate element"
            >
              <Copy className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => handleDeleteElement(selectedEl.id)}
              className="flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-semibold text-rose-600 hover:bg-rose-50"
              title="Delete element"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Inline VI -> EN Translator Panel */}
      {showTranslator && (
        <div className="border-b border-blue-200 bg-blue-50/70 px-4 py-2 text-xs">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-bold text-blue-800">
              <Languages className="h-3.5 w-3.5" />
              Translator (Vietnamese → English)
            </span>
            <button
              type="button"
              onClick={() => setShowTranslator(false)}
              className="rounded p-0.5 text-slate-500 hover:bg-blue-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <form onSubmit={(e) => void handleTranslateBox(e)} className="flex gap-2">
            <textarea
              rows={2}
              value={viInput}
              onChange={(e) => setViInput(e.target.value)}
              placeholder="Nhập tiếng Việt cần dịch..."
              className="min-w-0 flex-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={translating || !viInput.trim()}
              className="shrink-0 self-center rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {translating ? '...' : 'VI → EN'}
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <textarea
                rows={2}
                readOnly
                value={enOutput}
                placeholder="English result..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs"
              />
              {enOutput && (
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(enOutput)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700"
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      addElementToSlide({
                        id: makeElementId(),
                        kind: 'text',
                        x: 10,
                        y: 25,
                        w: 75,
                        h: 25,
                        text: enOutput,
                        fontSize: deck.fontSizePt || 14,
                        color: '#0F172A',
                      })
                    }
                    className="rounded bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-white"
                  >
                    Add to Slide
                  </button>
                </div>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Main Slide Workspace: Left Filmstrip + Center Free-Canvas */}
      <div className="flex min-h-0 flex-1">
        {showSlideList && (
          <aside className="flex w-44 shrink-0 flex-col gap-1.5 overflow-y-auto border-r border-slate-300 bg-slate-100 p-2">
            {deck.slides.map((s, idx) => {
              const isSelected = s.id === activeSlide.id;
              const firstText = s.elements.find((e) => e.kind === 'text' && e.text?.trim())?.text;
              const imgCount = s.elements.filter((e) => e.kind === 'image').length;
              const hasTable = s.elements.some((e) => e.kind === 'table');
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectSlide(s.id)}
                  style={{ backgroundColor: s.bgColor || '#FFFFFF' }}
                  className={`group relative flex flex-col rounded-lg border p-2 text-left transition ${
                    isSelected
                      ? 'border-amber-500 ring-2 ring-amber-400/60'
                      : 'border-slate-300 hover:border-slate-400'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between text-[10px] font-bold text-slate-400">
                    <span>#{idx + 1}</span>
                    <span className="flex items-center gap-1">
                      {imgCount > 0 && <ImageIcon className="h-2.5 w-2.5 text-amber-500" />}
                      {hasTable && <Table2 className="h-2.5 w-2.5 text-emerald-600" />}
                    </span>
                  </div>
                  <div className="line-clamp-2 text-[11px] font-bold text-slate-800">
                    {firstText || 'Blank Slide'}
                  </div>
                </button>
              );
            })}
          </aside>
        )}

        {/* Free-Canvas Slide Area (Supports Cmd+V paste, Drag & Drop, Move & Resize) */}
        <div
          className="flex min-w-0 flex-1 flex-col overflow-hidden"
          onPaste={(e) => void handleCanvasPaste(e)}
          tabIndex={0}
        >
          <div
            className="flex flex-1 items-center justify-center overflow-y-auto p-6"
            onClick={() => setSelectedElId(null)}
          >
            <div
              ref={canvasRef}
              onDragOver={(e) => {
                if (!isExternalImageDrag(e.dataTransfer)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                setIsDraggingFile(true);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setIsDraggingFile(false);
                }
              }}
              onDrop={(e) => void handleCanvasDrop(e)}
              onClick={(e) => e.stopPropagation()}
              style={{
                backgroundColor: activeSlide.bgColor || '#FFFFFF',
                aspectRatio: deck.aspect === '16:9' ? '16 / 9' : '4 / 3',
              }}
              className={`relative w-full max-w-[920px] overflow-hidden rounded-xl border border-slate-300 shadow-lg ${
                isDraggingFile ? 'ring-4 ring-amber-400' : ''
              }`}
            >
              {/* Top Accent Strip */}
              <div
                style={{ backgroundColor: activeSlide.accentColor || '#F59E0B' }}
                className="pointer-events-none absolute inset-x-0 top-0 h-1.5"
              />

              {/* Empty hint */}
              {activeSlide.elements.length === 0 && (
                <div
                  onClick={() => setSelectedElId(null)}
                  className="flex h-full w-full items-center justify-center text-xs text-slate-400"
                >
                  Click <strong>+ Text Box</strong>, <strong>Insert →</strong> from Note, or press{' '}
                  <kbd className="mx-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono">Cmd+V</kbd> to
                  paste an image
                </div>
              )}

              {/* Free-positioned Elements */}
              {activeSlide.elements.map((el) => {
                const isSelected = el.id === selectedElId;
                return (
                  <div
                    key={el.id}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setSelectedElId(el.id);
                      if (el.kind === 'image') {
                        interactionRef.current = {
                          mode: 'move',
                          elId: el.id,
                          startX: e.clientX,
                          startY: e.clientY,
                          origX: el.x,
                          origY: el.y,
                          origW: el.w,
                          origH: el.h,
                        };
                      }
                    }}
                    style={{
                      left: `${el.x}%`,
                      top: `${el.y}%`,
                      width: `${el.w}%`,
                      height: `${el.h}%`,
                      backgroundColor:
                        el.kind === 'text' && el.fillColor && el.fillColor !== 'transparent'
                          ? el.fillColor
                          : undefined,
                      borderColor:
                        el.kind === 'text' && el.borderColor && el.borderColor !== 'transparent'
                          ? el.borderColor
                          : undefined,
                    }}
                    className={`group absolute flex flex-col ${
                      el.kind === 'text' && el.borderColor && el.borderColor !== 'transparent'
                        ? 'border'
                        : ''
                    } ${
                      isSelected
                        ? 'z-20 ring-2 ring-blue-500'
                        : 'hover:ring-1 hover:ring-slate-300'
                    }`}
                  >
                    {/* Move Drag Handle (visible on hover/select for text & table) */}
                    {(el.kind === 'text' || el.kind === 'table') && (
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setSelectedElId(el.id);
                          interactionRef.current = {
                            mode: 'move',
                            elId: el.id,
                            startX: e.clientX,
                            startY: e.clientY,
                            origX: el.x,
                            origY: el.y,
                            origW: el.w,
                            origH: el.h,
                          };
                        }}
                        className={`flex h-4 w-full shrink-0 cursor-move items-center justify-center bg-blue-500/90 text-white transition ${
                          isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-90'
                        }`}
                        title="Drag to move"
                      >
                        <Move className="h-2.5 w-2.5" />
                      </div>
                    )}

                    {el.kind === 'text' && (
                      <textarea
                        value={el.text || ''}
                        onFocus={() => setSelectedElId(el.id)}
                        onChange={(e) => updateElement(el.id, { text: e.target.value })}
                        placeholder="Type text..."
                        style={{
                          fontSize: `${el.fontSize || 14}pt`,
                          fontWeight: el.bold ? 700 : 400,
                          fontStyle: el.italic ? 'italic' : 'normal',
                          textAlign: el.align || 'left',
                          color: el.color || '#0F172A',
                        }}
                        className="h-full min-h-0 w-full flex-1 resize-none bg-transparent p-1.5 leading-snug focus:outline-none"
                      />
                    )}

                    {el.kind === 'image' && el.src && (
                      <img
                        src={el.src}
                        alt=""
                        draggable={false}
                        className="h-full w-full cursor-move select-none object-contain"
                      />
                    )}

                    {el.kind === 'table' && el.rows && (
                      <div className="min-h-0 flex-1 overflow-auto bg-white">
                        <table className="w-full border-collapse text-xs">
                          <tbody>
                            {el.rows.map((row, rIdx) => (
                              <tr key={rIdx}>
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className={`border border-slate-300 p-0 ${
                                      rIdx === 0 ? 'bg-slate-100 font-bold' : 'bg-white'
                                    }`}
                                  >
                                    <input
                                      type="text"
                                      value={cell}
                                      onFocus={() => setSelectedElId(el.id)}
                                      onChange={(e) => {
                                        const nextRows = el.rows!.map((r, ri) =>
                                          ri === rIdx
                                            ? r.map((c, ci) => (ci === cIdx ? e.target.value : c))
                                            : r
                                        );
                                        updateElement(el.id, { rows: nextRows });
                                      }}
                                      className="w-full bg-transparent px-1.5 py-1 text-slate-800 focus:bg-amber-50/40 focus:outline-none"
                                    />
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Bottom-Right Resize Handle */}
                    {isSelected && (
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          interactionRef.current = {
                            mode: 'resize',
                            elId: el.id,
                            startX: e.clientX,
                            startY: e.clientY,
                            origX: el.x,
                            origY: el.y,
                            origW: el.w,
                            origH: el.h,
                          };
                        }}
                        className="absolute -bottom-1.5 -right-1.5 z-30 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border-2 border-white bg-blue-600 shadow"
                        title="Drag to resize"
                      />
                    )}
                  </div>
                );
              })}

              {/* Slide Footer */}
              <div className="pointer-events-none absolute inset-x-4 bottom-1.5 flex items-center justify-between text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <FileText className="h-3 w-3" />
                  {deck.title}
                </span>
                <span>
                  {activeIndex + 1} / {deck.slides.length}
                </span>
              </div>
            </div>
          </div>

          {/* Collapsible Speaker Notes */}
          <div className="border-t border-slate-300 bg-white px-4 py-1.5">
            <button
              type="button"
              onClick={() => setShowNotes((v) => !v)}
              className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 hover:text-slate-800"
            >
              <StickyNote className="h-3.5 w-3.5" />
              Speaker Notes {activeSlide.notes?.trim() ? '•' : ''}
            </button>
            {showNotes && (
              <textarea
                rows={2}
                value={activeSlide.notes || ''}
                onChange={(e) =>
                  updateActiveSlide((s) => ({ ...s, notes: e.target.value }))
                }
                placeholder="Speaker notes for this slide..."
                className="mt-1.5 w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 focus:border-amber-500 focus:outline-none"
              />
            )}
          </div>
        </div>
      </div>

      {/* Diagram Modal */}
      {showDiagramModal && (
        <DiagramEditorModal
          onCancel={() => setShowDiagramModal(false)}
          onInsertDiagram={(dataUrl) => {
            addElementToSlide({
              id: makeElementId(),
              kind: 'image',
              x: 15,
              y: 18,
              w: 60,
              h: 65,
              src: dataUrl,
            });
            setShowDiagramModal(false);
          }}
        />
      )}

      {/* Report Form Templates Modal */}
      {showTemplatesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-6 backdrop-blur-xs"
          onClick={() => setShowTemplatesModal(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
              <div className="flex items-center gap-2">
                <LayoutTemplate className="h-4 w-4 text-amber-500" />
                <h3 className="text-sm font-bold">Report Form Templates</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowTemplatesModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto p-4 text-xs">
              {/* Save Current Deck as Custom Form */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newTemplateName.trim()) return;
                  saveCustomSlideTemplate(newTemplateName, deck.slides);
                  setCustomTemplates(loadCustomSlideTemplates());
                  setNewTemplateName('');
                }}
                className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3"
              >
                <input
                  type="text"
                  value={newTemplateName}
                  onChange={(e) => setNewTemplateName(e.target.value)}
                  placeholder="Save current slides as form template..."
                  className="min-w-0 flex-1 rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-xs focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!newTemplateName.trim()}
                  className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-white hover:bg-amber-600 disabled:opacity-40"
                >
                  Save Form
                </button>
              </form>

              <div className="space-y-2">
                {[...customTemplates, ...BUILTIN_SLIDE_TEMPLATES].map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 font-bold text-slate-900">
                        <span>{tpl.name}</span>
                        {tpl.isCustom && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            Custom
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">{tpl.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const slides = tpl.buildSlides();
                          onChangeDeck((prev) => ({
                            ...prev,
                            title: tpl.name,
                            slides,
                          }));
                          if (slides[0]) onSelectSlide(slides[0].id);
                          setShowTemplatesModal(false);
                        }}
                        className="rounded-lg bg-blue-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-700"
                      >
                        Use Form
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const slides = tpl.buildSlides();
                          onChangeDeck((prev) => ({
                            ...prev,
                            slides: [...prev.slides, ...slides],
                          }));
                          if (slides[0]) onSelectSlide(slides[0].id);
                          setShowTemplatesModal(false);
                        }}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        + Append
                      </button>
                      {tpl.isCustom && (
                        <button
                          type="button"
                          onClick={() => {
                            deleteCustomSlideTemplate(tpl.id);
                            setCustomTemplates(loadCustomSlideTemplates());
                          }}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="Delete custom form"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
