import React, { useState } from 'react';
import { EditorContent, type Editor } from '@tiptap/react';
import {
  Bold,
  Columns,
  Download,
  FileSpreadsheet,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Merge,
  Minus,
  PanelRightClose,
  Printer,
  Quote,
  Redo2,
  Rows,
  Shapes,
  Split,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo2,
} from 'lucide-react';
import { buildDocxBlob, exportTipTapToDocx } from '../utils/exportDocx';
import { exportReportToGoogleDocs } from '../services/driveSyncDesktop';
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
  onHide?: () => void;
}

export const ReportEditor: React.FC<ReportEditorProps> = ({ editor, reportTitle, onHide }) => {
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [showDiagramModal, setShowDiagramModal] = useState(false);
  const [exportFontSize, setExportFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('notesync_report_font_size'));
    return saved >= 8 && saved <= 18 ? saved : 11;
  });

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
      setExportStatus('Uploading to Google Docs...');
      const blob = await buildDocxBlob(editor.getJSON(), exportFontSize);
      await exportReportToGoogleDocs(blob, reportTitle || 'NoteSync Report');
      setExportStatus('Opened in Google Docs!');
      setTimeout(() => setExportStatus(null), 3000);
    } catch (err) {
      setExportStatus(`Error: ${String(err)}`);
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
            title="Convert and open in Google Docs"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Google Docs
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

      {/* Document Page Canvas */}
      <div className="flex-1 overflow-y-auto p-6 print:overflow-visible print:p-0">
        <div
          style={{ fontSize: `${exportFontSize}pt` }}
          className="mx-auto min-h-[760px] max-w-[820px] rounded-lg border border-slate-300 bg-white px-10 py-8 shadow-md print:min-h-0 print:max-w-none print:rounded-none print:border-none print:px-4 print:py-2 print:shadow-none"
        >
          <EditorContent editor={editor} />
        </div>
      </div>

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
