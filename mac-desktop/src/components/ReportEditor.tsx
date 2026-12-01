import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { EditorContent, type Editor } from '@tiptap/react';
import {
  Bold,
  Columns,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Languages,
  List,
  ListOrdered,
  Merge,
  Minus,
  PanelRightClose,
  Presentation,
  Printer,
  Quote,
  Redo2,
  RotateCcw,
  Rows,
  Shapes,
  Split,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { buildDocxBlob, exportTipTapToDocx } from '../utils/exportDocx';
import {
  createGoogleSlidesPresentation,
  exportReportToGoogleDocs,
} from '../services/driveSyncDesktop';
import { translateViToEn } from '../utils/translateViToEn';
import { DiagramEditorModal } from './DiagramEditorModal';

const CELL_COLORS = [
  { label: 'None', value: null },
  { label: 'Light Gray', value: '#E2E8F0' },
  { label: 'Light Blue', value: '#DBEAFE' },
  { label: 'Light Yellow', value: '#FEF08A' },
  { label: 'Light Green', value: '#DCFCE7' },
  { label: 'Light Red', value: '#FEE2E2' },
] as const;

interface ReportEditorProps {
  editor: Editor | null;
  reportTitle?: string;
  lastDraftSavedAt?: string | null;
  googleDocUrl?: string;
  googleSlidesUrl?: string;
  onUpdateGoogleLinks?: (links: { googleDocUrl?: string; googleSlidesUrl?: string }) => void;
  onClearDraft?: () => void;
  onHide?: () => void;
}

export const ReportEditor: React.FC<ReportEditorProps> = ({
  editor,
  reportTitle,
  lastDraftSavedAt,
  googleDocUrl,
  googleSlidesUrl,
  onUpdateGoogleLinks,
  onClearDraft,
  onHide,
}) => {
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<'draft' | 'docs' | 'slides'>('draft');
  const [showDiagramModal, setShowDiagramModal] = useState(false);
  const [showTranslator, setShowTranslator] = useState(false);
  const [viInput, setViInput] = useState('');
  const [enOutput, setEnOutput] = useState('');
  const [translating, setTranslating] = useState(false);
  const [exportFontSize, setExportFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('notesync_report_font_size'));
    return saved >= 8 && saved <= 18 ? saved : 11;
  });
  const embedContainerRef = useRef<HTMLDivElement | null>(null);

  const activeEmbedUrl =
    editorMode === 'docs' ? googleDocUrl : editorMode === 'slides' ? googleSlidesUrl : '';

  const syncEmbedBounds = useCallback(
    async (visible: boolean) => {
      const el = embedContainerRef.current;
      if (!visible || !el || showDiagramModal) {
        await invoke('close_embedded_google_editor').catch(() => {});
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 50 || rect.height < 50) {
        await invoke('close_embedded_google_editor').catch(() => {});
        return;
      }
      await invoke('sync_embedded_google_editor', {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        visible: true,
      }).catch(() => {});
    },
    [showDiagramModal]
  );

  useEffect(() => {
    if (editorMode === 'draft' || !activeEmbedUrl || showDiagramModal) {
      void invoke('close_embedded_google_editor').catch(() => {});
      return;
    }
    const el = embedContainerRef.current;
    if (!el) return;

    const openOrSync = async () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 50 || rect.height < 50) return;
      await invoke('open_embedded_google_editor', {
        url: activeEmbedUrl,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }).catch(async () => {
        await invoke('open_external_url', { url: activeEmbedUrl });
      });
    };
    void openOrSync();

    const observer = new ResizeObserver(() => {
      void syncEmbedBounds(true);
    });
    observer.observe(el);
    const onResize = () => void syncEmbedBounds(true);
    window.addEventListener('resize', onResize);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      void invoke('close_embedded_google_editor').catch(() => {});
    };
  }, [editorMode, activeEmbedUrl, showDiagramModal, syncEmbedBounds]);

  useEffect(() => {
    return () => {
      void invoke('close_embedded_google_editor').catch(() => {});
    };
  }, []);

  if (!editor) {
    return (
      <div className="flex flex-1 items-center justify-center bg-slate-900 text-sm text-slate-400">
        Initializing TipTap editor...
      </div>
    );
  }

  const isInTable = editor.isActive('table');

  const handleExport = async () => {
    try {
      setExportStatus('Exporting...');
      const slug = (reportTitle || 'LineLog-Report')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const savedPath = await exportTipTapToDocx(
        editor.getJSON(),
        `${slug || 'report'}.docx`,
        exportFontSize
      );
      if (savedPath) {
        setExportStatus('Exported!');
        setTimeout(() => setExportStatus(null), 2500);
      } else {
        setExportStatus(null);
      }
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    }
  };

  const handleExportGoogleDocs = async () => {
    try {
      if (googleDocUrl) {
        setEditorMode('docs');
        return;
      }
      setExportStatus('Creating Google Doc...');
      const blob = await buildDocxBlob(editor.getJSON(), exportFontSize);
      const { webViewLink } = await exportReportToGoogleDocs(
        blob,
        reportTitle || 'NoteSync Report',
        false
      );
      onUpdateGoogleLinks?.({ googleDocUrl: webViewLink });
      setEditorMode('docs');
      setExportStatus('Embedded Google Docs ready!');
      setTimeout(() => setExportStatus(null), 2500);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    }
  };

  const handleOpenGoogleSlides = async () => {
    try {
      if (googleSlidesUrl) {
        setEditorMode('slides');
        return;
      }
      setExportStatus('Creating Google Slides...');
      const { webViewLink } = await createGoogleSlidesPresentation(
        reportTitle || 'NoteSync Presentation'
      );
      onUpdateGoogleLinks?.({ googleSlidesUrl: webViewLink });
      setEditorMode('slides');
      setExportStatus('Embedded Google Slides ready!');
      setTimeout(() => setExportStatus(null), 2500);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
    }
  };

  const handleTranslateSelectionOrToggle = async () => {
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, '\n').trim();
    if (selected) {
      try {
        setTranslating(true);
        setExportStatus('Translating VI → EN...');
        const en = await translateViToEn(selected);
        editor.chain().focus().insertContent(en).run();
        setExportStatus('Translated!');
        setTimeout(() => setExportStatus(null), 2000);
      } catch (err) {
        setExportStatus(`Error: ${String(err)}`);
      } finally {
        setTranslating(false);
      }
    } else {
      setShowTranslator((v) => !v);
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

  const handleExportPdf = () => {
    window.print();
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-slate-200 print:bg-white">
      {/* Top Formatting Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-300 bg-white px-4 py-2 text-slate-700 shadow-xs print:hidden">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => editor.chain().focus().undo().run()}
            disabled={!editor.can().undo()}
            className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-35"
            title="Undo"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().redo().run()}
            disabled={!editor.can().redo()}
            className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-35"
            title="Redo"
          >
            <Redo2 className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-slate-300" />

          <button
            type="button"
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('heading', { level: 1 }) ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Heading 1"
          >
            <Heading1 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('heading', { level: 2 }) ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Heading 2"
          >
            <Heading2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('heading', { level: 3 }) ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Heading 3"
          >
            <Heading3 className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-slate-300" />

          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('bold') ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Bold"
          >
            <Bold className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('italic') ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Italic"
          >
            <Italic className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('strike') ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Strikethrough"
          >
            <Strikethrough className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-slate-300" />

          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('bulletList') ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Bullet List"
          >
            <List className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('orderedList') ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Numbered List"
          >
            <ListOrdered className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            className={`rounded-md p-1.5 hover:bg-slate-100 ${
              editor.isActive('blockquote') ? 'bg-slate-200 text-slate-950' : ''
            }`}
            title="Callout / Quote"
          >
            <Quote className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().setHorizontalRule().run()}
            className="rounded-md p-1.5 hover:bg-slate-100"
            title="Horizontal Divider"
          >
            <Minus className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-slate-300" />

          <button
            type="button"
            onClick={() =>
              editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
            className="flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-200"
            title="Insert 3x3 Resizable Table"
          >
            <TableIcon className="h-3.5 w-3.5" />
            Table
          </button>

          <button
            type="button"
            onClick={() => setShowDiagramModal(true)}
            className="flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
            title="Draw shapes & flowchart diagrams"
          >
            <Shapes className="h-3.5 w-3.5" />
            Diagram
          </button>

          <button
            type="button"
            disabled={translating}
            onClick={() => void handleTranslateSelectionOrToggle()}
            className={`flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition ${
              showTranslator
                ? 'border-blue-400 bg-blue-600 text-white'
                : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
            }`}
            title="Translate selected text VI → EN, or open translator panel"
          >
            <Languages className="h-3.5 w-3.5" />
            VI→EN
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {exportStatus && (
            <span className="text-xs font-medium text-slate-600">{exportStatus}</span>
          )}
          <label className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700">
            <span className="font-medium text-slate-500">Size</span>
            <select
              value={exportFontSize}
              onChange={(e) => {
                const next = Number(e.target.value);
                setExportFontSize(next);
                localStorage.setItem('notesync_report_font_size', String(next));
              }}
              className="bg-transparent font-bold text-slate-800 focus:outline-none"
              title="Report font size (pt)"
            >
              {[9, 10, 11, 12, 13, 14, 16].map((pt) => (
                <option key={pt} value={pt}>
                  {pt}pt
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
            title="Save as Word (.docx)"
          >
            <Download className="h-3.5 w-3.5" />
            .docx
          </button>
          <button
            type="button"
            onClick={handleExportGoogleDocs}
            className="flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
            title="Convert draft and open in Google Docs editor"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Google Docs
          </button>
          <button
            type="button"
            onClick={() => void handleOpenGoogleSlides()}
            className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100"
            title="Create or continue in Google Slides editor"
          >
            <Presentation className="h-3.5 w-3.5" />
            Google Slides
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
            title="Print or Save as PDF"
          >
            <Printer className="h-3.5 w-3.5" />
            PDF
          </button>
          {onHide && (
            <button
              type="button"
              onClick={onHide}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              title="Hide Report panel"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
              Hide
            </button>
          )}
        </div>
      </div>

      {/* Mode Switcher (Draft / Embedded Google Docs / Embedded Google Slides) + Auto-saved Draft Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-[11px] text-slate-600 print:hidden">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setEditorMode('draft')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-bold transition ${
              editorMode === 'draft'
                ? 'bg-white text-slate-900 shadow-2xs ring-1 ring-slate-300'
                : 'text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            <FileText className="h-3.5 w-3.5 text-blue-600" />
            NoteSync Draft
          </button>

          <button
            type="button"
            onClick={() => void handleExportGoogleDocs()}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-bold transition ${
              editorMode === 'docs'
                ? 'bg-emerald-600 text-white shadow-2xs'
                : 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
            }`}
            title={
              googleDocUrl
                ? 'Switch to embedded Google Docs editor'
                : 'Convert draft & embed Google Docs editor'
            }
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {googleDocUrl ? 'Google Docs (Embedded)' : 'Google Docs'}
          </button>

          <button
            type="button"
            onClick={() => void handleOpenGoogleSlides()}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-bold transition ${
              editorMode === 'slides'
                ? 'bg-amber-500 text-white shadow-2xs'
                : 'border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
            }`}
            title={
              googleSlidesUrl
                ? 'Switch to embedded Google Slides editor'
                : 'Create & embed Google Slides editor'
            }
          >
            <Presentation className="h-3.5 w-3.5" />
            {googleSlidesUrl ? 'Google Slides (Embedded)' : 'Google Slides'}
          </button>

          <span className="ml-1 font-medium text-slate-400">
            {lastDraftSavedAt
              ? `Saved ${new Date(lastDraftSavedAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : 'Auto-save'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {editorMode !== 'draft' && activeEmbedUrl && (
            <button
              type="button"
              onClick={() => void invoke('open_external_url', { url: activeEmbedUrl })}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold text-slate-700 hover:bg-slate-100"
              title="Open in external browser"
            >
              <ExternalLink className="h-3 w-3" />
              Browser
            </button>
          )}
          {onClearDraft && (
            <button
              type="button"
              onClick={() => {
                setEditorMode('draft');
                onClearDraft();
              }}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold text-slate-500 hover:bg-slate-200 hover:text-slate-800"
              title="Reset report draft & unbind Google Doc/Slides"
            >
              <RotateCcw className="h-3 w-3" />
              New Draft
            </button>
          )}
        </div>
      </div>

      {/* Inline VI -> EN Translator Panel */}
      {showTranslator && (
        <div className="border-b border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs print:hidden">
          <div className="mb-1.5 flex items-center justify-between">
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
          <form onSubmit={(e) => void handleTranslateBox(e)} className="flex flex-col gap-2 sm:flex-row">
            <textarea
              rows={2}
              value={viInput}
              onChange={(e) => setViInput(e.target.value)}
              placeholder="Nhập hoặc dán tiếng Việt cần dịch sang tiếng Anh..."
              className="min-w-0 flex-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
            <div className="flex shrink-0 flex-col justify-center gap-1">
              <button
                type="submit"
                disabled={translating || !viInput.trim()}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {translating ? 'Translating...' : 'Translate VI → EN'}
              </button>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <textarea
                rows={2}
                readOnly
                value={enOutput}
                placeholder="English translation..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800"
              />
              {enOutput && (
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(enOutput)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      editor.chain().focus().insertContent(enOutput).run();
                    }}
                    className="rounded bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-amber-600"
                  >
                    Insert into Report
                  </button>
                </div>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Contextual Table Bubble Menu (active whenever cursor is inside a table) */}
      {isInTable && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-blue-200 bg-blue-50 px-4 py-1.5 text-[11px] font-medium text-slate-800 print:hidden">
          <span className="mr-1 font-bold text-blue-700">Table:</span>

          <button
            type="button"
            onClick={() => editor.chain().focus().addRowBefore().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            <Rows className="h-3 w-3" /> +Row Above
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().addRowAfter().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            <Rows className="h-3 w-3" /> +Row Below
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().deleteRow().run()}
            className="rounded bg-white px-2 py-1 text-rose-600 shadow-2xs hover:bg-rose-50"
          >
            -Row
          </button>

          <div className="mx-0.5 h-4 w-px bg-blue-200" />

          <button
            type="button"
            onClick={() => editor.chain().focus().addColumnBefore().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            <Columns className="h-3 w-3" /> +Col Left
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().addColumnAfter().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            <Columns className="h-3 w-3" /> +Col Right
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().deleteColumn().run()}
            className="rounded bg-white px-2 py-1 text-rose-600 shadow-2xs hover:bg-rose-50"
          >
            -Col
          </button>

          <div className="mx-0.5 h-4 w-px bg-blue-200" />

          <button
            type="button"
            onClick={() => editor.chain().focus().mergeCells().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            <Merge className="h-3 w-3" /> Merge
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().splitCell().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            <Split className="h-3 w-3" /> Split
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleHeaderRow().run()}
            className="rounded bg-white px-2 py-1 shadow-2xs hover:bg-slate-100"
          >
            Header Row
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().deleteTable().run()}
            className="flex items-center gap-1 rounded bg-white px-2 py-1 text-rose-600 shadow-2xs hover:bg-rose-50"
            title="Delete entire table"
          >
            <Trash2 className="h-3 w-3" />
          </button>

          <div className="mx-0.5 h-4 w-px bg-blue-200" />

          {/* Cell Fill Color Swatches */}
          <div className="flex items-center gap-1">
            <span className="text-slate-600">Fill:</span>
            {CELL_COLORS.map((c) => (
              <button
                key={c.label}
                type="button"
                title={c.label}
                onClick={() =>
                  editor.chain().focus().setCellAttribute('backgroundColor', c.value).run()
                }
                style={{ backgroundColor: c.value || '#FFFFFF' }}
                className="h-4 w-4 rounded border border-slate-400 transition hover:scale-110"
              />
            ))}
          </div>
        </div>
      )}

      {/* Document Page Canvas or Embedded Google Docs / Slides Webview */}
      {editorMode === 'draft' ? (
        <div className="flex-1 overflow-y-auto p-6 print:overflow-visible print:p-0">
          <div
            style={{ fontSize: `${exportFontSize}pt` }}
            className="mx-auto min-h-[760px] max-w-[820px] rounded-lg border border-slate-300 bg-white px-10 py-8 shadow-md print:min-h-0 print:max-w-none print:rounded-none print:border-none print:px-4 print:py-2 print:shadow-none"
          >
            <EditorContent editor={editor} />
          </div>
        </div>
      ) : (
        <div
          ref={embedContainerRef}
          className="relative flex min-h-0 flex-1 items-center justify-center bg-white text-xs text-slate-400 print:hidden"
        >
          Loading embedded {editorMode === 'docs' ? 'Google Docs' : 'Google Slides'}...
        </div>
      )}

      {/* Shapes & Diagram Drawing Modal */}
      {showDiagramModal && (
        <DiagramEditorModal
          onCancel={() => setShowDiagramModal(false)}
          onInsertDiagram={(dataUrl) => {
            editor
              .chain()
              .focus('end')
              .insertContent({
                type: 'image',
                attrs: { src: dataUrl, alt: 'Diagram' },
              })
              .run();
            setShowDiagramModal(false);
          }}
        />
      )}
    </main>
  );
};
