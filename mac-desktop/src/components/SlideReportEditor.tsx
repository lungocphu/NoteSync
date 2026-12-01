import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  CopyPlus,
  Download,
  FileText,
  Image as ImageIcon,
  Languages,
  LayoutTemplate,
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
  X,
} from 'lucide-react';
import type { SlideAspect, SlideDeck, SlideItem, SlideLayout } from '../types';
import { buildPptxBlob, exportSlideDeckToPptx } from '../utils/exportPptx';
import { exportPptxToGoogleSlides } from '../services/driveSyncDesktop';
import { translateViToEn } from '../utils/translateViToEn';
import { DiagramEditorModal } from './DiagramEditorModal';

const SLIDE_BG_PRESETS = [
  { label: 'White', value: '#FFFFFF' },
  { label: 'Slate Light', value: '#F8FAFC' },
  { label: 'Warm Amber', value: '#FFFBEB' },
  { label: 'Sky Light', value: '#EFF6FF' },
  { label: 'Mint Light', value: '#F0FDF4' },
] as const;

const LAYOUT_OPTIONS: Array<{ id: SlideLayout; label: string }> = [
  { id: 'title', label: 'Title Slide' },
  { id: 'content', label: 'Content' },
  { id: 'media_caption', label: 'Photo + Text' },
  { id: 'two_column', label: '2 Columns' },
  { id: 'table', label: 'Table' },
];

export function createEmptySlide(layout: SlideLayout = 'content', title = ''): SlideItem {
  return {
    id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    layout,
    title: title || (layout === 'title' ? 'Field Trial Presentation' : 'New Slide'),
    subtitle: layout === 'title' ? 'Prepared with NoteSync' : '',
    body: '',
    rightBody: '',
    images: [],
    table: layout === 'table' ? { title: 'Data Table', rows: [['Item', 'Value'], ['', '']] } : null,
    bgColor: '#FFFFFF',
    accentColor: '#F59E0B',
    notes: '',
  };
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
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [viInput, setViInput] = useState('');
  const [enOutput, setEnOutput] = useState('');
  const [translating, setTranslating] = useState(false);

  const activeIndex = Math.max(
    0,
    deck.slides.findIndex((s) => s.id === activeSlideId)
  );
  const activeSlide = deck.slides[activeIndex] || deck.slides[0];

  const updateActiveSlide = (patch: Partial<SlideItem>) => {
    if (!activeSlide) return;
    onChangeDeck((prev) => ({
      ...prev,
      slides: prev.slides.map((s) => (s.id === activeSlide.id ? { ...s, ...patch } : s)),
    }));
  };

  const handleAddSlide = (layout: SlideLayout = 'content') => {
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
      title: `${activeSlide.title} (Copy)`,
      images: activeSlide.images.map((im) => ({ ...im })),
      table: activeSlide.table
        ? { ...activeSlide.table, rows: activeSlide.table.rows.map((r) => [...r]) }
        : null,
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
      const [enTitle, enSubtitle, enBody, enRight] = await Promise.all([
        activeSlide.title.trim() ? translateViToEn(activeSlide.title) : Promise.resolve(''),
        activeSlide.subtitle?.trim() ? translateViToEn(activeSlide.subtitle) : Promise.resolve(''),
        activeSlide.body.trim() ? translateViToEn(activeSlide.body) : Promise.resolve(''),
        activeSlide.rightBody?.trim()
          ? translateViToEn(activeSlide.rightBody)
          : Promise.resolve(''),
      ]);
      updateActiveSlide({
        title: enTitle || activeSlide.title,
        subtitle: enSubtitle || activeSlide.subtitle,
        body: enBody || activeSlide.body,
        rightBody: enRight || activeSlide.rightBody,
      });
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
      {/* Row 1: Slide Deck Header & Export */}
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

      {/* Row 2: Slide Formatting Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs text-slate-700">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleAddSlide('content')}
            className="flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[11px] font-bold text-white hover:bg-slate-800"
          >
            <Plus className="h-3 w-3" />
            Slide
          </button>

          <label className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold">
            <LayoutTemplate className="h-3 w-3 text-slate-500" />
            <select
              value={activeSlide.layout}
              onChange={(e) => {
                const nextLayout = e.target.value as SlideLayout;
                updateActiveSlide({
                  layout: nextLayout,
                  table:
                    nextLayout === 'table' && !activeSlide.table
                      ? { title: 'Data Table', rows: [['Item', 'Value'], ['', '']] }
                      : activeSlide.table,
                });
              }}
              className="bg-transparent focus:outline-none"
            >
              {LAYOUT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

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

          <select
            value={deck.fontSizePt}
            onChange={(e) =>
              onChangeDeck((prev) => ({ ...prev, fontSizePt: Number(e.target.value) }))
            }
            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold focus:outline-none"
            title="Slide body font size"
          >
            {[11, 12, 14, 16, 18, 20].map((pt) => (
              <option key={pt} value={pt}>
                {pt}pt
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 pl-1">
            {SLIDE_BG_PRESETS.map((bg) => (
              <button
                key={bg.value}
                type="button"
                title={`Background: ${bg.label}`}
                onClick={() => updateActiveSlide({ bgColor: bg.value })}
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
            onClick={() => setShowDiagramModal(true)}
            className="flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
            title="Draw diagram & insert into slide"
          >
            <Shapes className="h-3 w-3" />
            Diagram
          </button>

          <button
            type="button"
            disabled={translating}
            onClick={() => void handleTranslateSlide()}
            className="flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 disabled:opacity-50"
            title="Translate current slide text VI → EN"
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
                      updateActiveSlide({
                        body: activeSlide.body ? `${activeSlide.body}\n${enOutput}` : enOutput,
                      })
                    }
                    className="rounded bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-white"
                  >
                    Insert to Slide
                  </button>
                </div>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Main Slide Workspace: Left Filmstrip + Center Slide Canvas */}
      <div className="flex min-h-0 flex-1">
        {showSlideList && (
          <aside className="flex w-44 shrink-0 flex-col gap-1.5 overflow-y-auto border-r border-slate-300 bg-slate-100 p-2">
            {deck.slides.map((s, idx) => {
              const isSelected = s.id === activeSlide.id;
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
                      {s.images.length > 0 && <ImageIcon className="h-2.5 w-2.5 text-amber-500" />}
                      {s.table && <Table2 className="h-2.5 w-2.5 text-emerald-600" />}
                      {s.layout === 'two_column' && (
                        <Columns2 className="h-2.5 w-2.5 text-blue-500" />
                      )}
                    </span>
                  </div>
                  <div className="line-clamp-2 text-[11px] font-bold text-slate-800">
                    {s.title || 'Untitled Slide'}
                  </div>
                  {s.body && (
                    <div className="mt-0.5 line-clamp-2 text-[9px] text-slate-500">{s.body}</div>
                  )}
                </button>
              );
            })}
          </aside>
        )}

        {/* Active Slide Canvas + Speaker Notes */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex flex-1 items-center justify-center overflow-y-auto p-6">
            <div
              style={{
                backgroundColor: activeSlide.bgColor || '#FFFFFF',
                aspectRatio: deck.aspect === '16:9' ? '16 / 9' : '4 / 3',
              }}
              className="relative flex w-full max-w-[900px] flex-col overflow-hidden rounded-xl border border-slate-300 shadow-lg"
            >
              {/* Top Accent Strip */}
              <div
                style={{ backgroundColor: activeSlide.accentColor || '#F59E0B' }}
                className="h-1.5 w-full shrink-0"
              />

              {activeSlide.layout === 'title' ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
                  <input
                    type="text"
                    value={activeSlide.title}
                    onChange={(e) => updateActiveSlide({ title: e.target.value })}
                    placeholder="Presentation Title..."
                    className="w-full bg-transparent text-center text-3xl font-bold text-slate-900 focus:outline-none"
                  />
                  <textarea
                    rows={2}
                    value={activeSlide.subtitle ?? activeSlide.body}
                    onChange={(e) => updateActiveSlide({ subtitle: e.target.value })}
                    placeholder="Subtitle, date, author..."
                    className="w-full max-w-xl resize-none bg-transparent text-center text-base text-slate-500 focus:outline-none"
                  />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col p-6">
                  <input
                    type="text"
                    value={activeSlide.title}
                    onChange={(e) => updateActiveSlide({ title: e.target.value })}
                    placeholder="Slide Title..."
                    className="mb-3 w-full border-b border-slate-200/80 bg-transparent pb-1.5 text-xl font-bold text-slate-900 focus:border-amber-500 focus:outline-none"
                  />

                  {activeSlide.layout === 'table' && activeSlide.table ? (
                    <div className="min-h-0 flex-1 overflow-auto">
                      <table className="w-full border-collapse text-xs">
                        <tbody>
                          {activeSlide.table.rows.map((row, rIdx) => (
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
                                    onChange={(e) => {
                                      const nextRows = activeSlide.table!.rows.map((r, ri) =>
                                        ri === rIdx
                                          ? r.map((c, ci) => (ci === cIdx ? e.target.value : c))
                                          : r
                                      );
                                      updateActiveSlide({
                                        table: { ...activeSlide.table!, rows: nextRows },
                                      });
                                    }}
                                    className="w-full bg-transparent px-2 py-1.5 text-slate-800 focus:bg-amber-50/40 focus:outline-none"
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : activeSlide.layout === 'two_column' ? (
                    <div className="grid min-h-0 flex-1 grid-cols-2 gap-4">
                      <textarea
                        value={activeSlide.body}
                        onChange={(e) => updateActiveSlide({ body: e.target.value })}
                        style={{ fontSize: `${deck.fontSizePt}pt` }}
                        placeholder="Left column content..."
                        className="h-full w-full resize-none rounded-lg border border-transparent bg-transparent p-1.5 leading-relaxed text-slate-800 focus:border-slate-200 focus:outline-none"
                      />
                      {activeSlide.images.length > 0 ? (
                        <div className="relative flex items-center justify-center overflow-hidden rounded-lg bg-slate-100/70 p-2">
                          <img
                            src={activeSlide.images[0].src}
                            alt={activeSlide.images[0].caption || ''}
                            className="max-h-full max-w-full object-contain"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateActiveSlide({ images: activeSlide.images.slice(1) })
                            }
                            className="absolute right-2 top-2 rounded-full bg-white/90 p-1 text-rose-600 shadow hover:bg-rose-50"
                            title="Remove image"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <textarea
                          value={activeSlide.rightBody || ''}
                          onChange={(e) => updateActiveSlide({ rightBody: e.target.value })}
                          style={{ fontSize: `${deck.fontSizePt}pt` }}
                          placeholder="Right column content (or insert photo from Note)..."
                          className="h-full w-full resize-none rounded-lg border border-transparent bg-transparent p-1.5 leading-relaxed text-slate-800 focus:border-slate-200 focus:outline-none"
                        />
                      )}
                    </div>
                  ) : activeSlide.layout === 'media_caption' && activeSlide.images.length > 0 ? (
                    <div className="flex min-h-0 flex-1 flex-col gap-3">
                      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                        {activeSlide.images.map((im) => (
                          <div
                            key={im.id}
                            className="relative flex items-center justify-center overflow-hidden rounded-lg bg-slate-100/70 p-2"
                          >
                            <img
                              src={im.src}
                              alt={im.caption || ''}
                              className="max-h-full max-w-full object-contain"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                updateActiveSlide({
                                  images: activeSlide.images.filter((x) => x.id !== im.id),
                                })
                              }
                              className="absolute right-2 top-2 rounded-full bg-white/90 p-1 text-rose-600 shadow hover:bg-rose-50"
                              title="Remove image"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                      <textarea
                        rows={3}
                        value={activeSlide.body}
                        onChange={(e) => updateActiveSlide({ body: e.target.value })}
                        style={{ fontSize: `${deck.fontSizePt}pt` }}
                        placeholder="Photo caption or notes..."
                        className="w-full shrink-0 resize-none rounded-lg border border-slate-200/70 bg-white/60 p-2 leading-relaxed text-slate-800 focus:border-amber-400 focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div className="flex min-h-0 flex-1 gap-4">
                      <textarea
                        value={activeSlide.body}
                        onChange={(e) => updateActiveSlide({ body: e.target.value })}
                        style={{ fontSize: `${deck.fontSizePt}pt` }}
                        placeholder="Click Insert → on any Note entry, or type slide content here..."
                        className="h-full min-w-0 flex-1 resize-none rounded-lg border border-transparent bg-transparent p-1 leading-relaxed text-slate-800 focus:border-slate-200 focus:outline-none"
                      />
                      {activeSlide.images.length > 0 && (
                        <div className="flex w-1/2 flex-col gap-2 overflow-y-auto">
                          {activeSlide.images.map((im) => (
                            <div
                              key={im.id}
                              className="relative flex flex-1 items-center justify-center overflow-hidden rounded-lg bg-slate-100/70 p-2"
                            >
                              <img
                                src={im.src}
                                alt={im.caption || ''}
                                className="max-h-full max-w-full object-contain"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  updateActiveSlide({
                                    images: activeSlide.images.filter((x) => x.id !== im.id),
                                  })
                                }
                                className="absolute right-2 top-2 rounded-full bg-white/90 p-1 text-rose-600 shadow hover:bg-rose-50"
                                title="Remove image"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <FileText className="h-3 w-3" />
                      {deck.title}
                    </span>
                    <span>
                      Slide {activeIndex + 1} / {deck.slides.length}
                    </span>
                  </div>
                </div>
              )}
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
                onChange={(e) => updateActiveSlide({ notes: e.target.value })}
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
            updateActiveSlide({
              layout: activeSlide.layout === 'title' ? 'media_caption' : activeSlide.layout,
              images: [
                ...activeSlide.images,
                { id: `img_${Date.now()}`, src: dataUrl, caption: 'Diagram' },
              ],
            });
            setShowDiagramModal(false);
          }}
        />
      )}
    </main>
  );
};
