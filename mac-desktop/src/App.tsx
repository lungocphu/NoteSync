import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useEditor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import { CustomTableCell, CustomTableHeader } from './extensions/CustomTableCells';
import { useAppStore } from './store/useAppStore';
import { SessionsSidebar } from './components/SessionsSidebar';
import { FieldLogViewer } from './components/FieldLogViewer';
import { ReportEditor } from './components/ReportEditor';
import type { ResolvedEntry } from './types';

export function App() {
  const { activeSession, initWatchFolder, refreshSessions, getImageBase64, error } =
    useAppStore();

  const [viewerWidth, setViewerWidth] = useState(380);
  const [showReport, setShowReport] = useState(false);
  const draggingRef = useRef(false);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Image.configure({
        inline: false,
        allowBase64: true,
      }),
      Table.configure({
        resizable: true,
        handleWidth: 5,
        cellMinWidth: 60,
        lastColumnResizable: true,
      }),
      TableRow,
      CustomTableHeader,
      CustomTableCell,
    ],
    content: `
      <h1>Field Trial Report</h1>
      <p>Select a session on the left and click <strong>Insert →</strong> on any field note or photo to build your report. You can also insert free-resizable tables and export directly to <code>.docx</code>.</p>
    `,
  });

  useEffect(() => {
    void initWatchFolder();
  }, [initWatchFolder]);

  // Listen to Rust notify file watcher events
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen('sessions-updated', () => {
      void refreshSessions();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [refreshSessions]);

  // Resizable splitter between Column 2 and Column 3
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const next = Math.min(620, Math.max(280, e.clientX - 248));
      setViewerWidth(next);
    };
    const onMouseUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const appendEntryToEditor = useCallback(
    async (entry: ResolvedEntry) => {
      if (!editor) return;
      setShowReport(true);
      if (entry.type === 'image_note' && entry.image_path) {
        const base64 = await getImageBase64(entry.image_path);
        const nodes: JSONContent[] = [];
        if (base64) {
          nodes.push({
            type: 'image',
            attrs: {
              src: base64,
              alt: entry.caption || entry.image_file || '',
            },
          });
        }
        nodes.push({
          type: 'paragraph',
          content: [
            { type: 'text', marks: [{ type: 'bold' }], text: `[${entry.timestamp}] ` },
            { type: 'text', text: entry.caption || entry.image_file || '' },
          ],
        });
        editor.chain().focus('end').insertContent(nodes).run();
      } else if (entry.type === 'table_note' && entry.rows && entry.rows.length > 0) {
        const nodes: JSONContent[] = [];
        if (entry.title) {
          nodes.push({
            type: 'heading',
            attrs: { level: 3 },
            content: [{ type: 'text', text: `[${entry.timestamp}] ${entry.title}` }],
          });
        }
        nodes.push({
          type: 'table',
          content: entry.rows.map((row, rIdx) => ({
            type: 'tableRow',
            content: row.map((cell) => ({
              type: rIdx === 0 ? 'tableHeader' : 'tableCell',
              content: [
                {
                  type: 'paragraph',
                  content: cell ? [{ type: 'text', text: cell }] : [],
                },
              ],
            })),
          })),
        });
        editor.chain().focus('end').insertContent(nodes).run();
      } else if (entry.type === 'text_note' && entry.content) {
        editor
          .chain()
          .focus('end')
          .insertContent({
            type: 'paragraph',
            content: [
              { type: 'text', marks: [{ type: 'bold' }], text: `[${entry.timestamp}] ` },
              { type: 'text', text: entry.content },
            ],
          })
          .run();
      }
    },
    [editor, getImageBase64]
  );

  const handleInsertCroppedImage = useCallback(
    (dataUrl: string, caption: string) => {
      if (!editor) return;
      setShowReport(true);
      const nodes: JSONContent[] = [
        { type: 'image', attrs: { src: dataUrl, alt: caption || 'Cropped image' } },
      ];
      if (caption.trim()) {
        nodes.push({
          type: 'paragraph',
          content: [{ type: 'text', text: caption.trim() }],
        });
      }
      editor.chain().focus('end').insertContent(nodes).run();
    },
    [editor]
  );

  const handleInsertAll = useCallback(async () => {
    if (!editor || !activeSession) return;
    setShowReport(true);
    editor
      .chain()
      .focus('end')
      .insertContent({
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: activeSession.title }],
      })
      .run();

    for (const entry of activeSession.entries) {
      await appendEntryToEditor(entry);
    }
  }, [editor, activeSession, appendEntryToEditor]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-100 text-slate-900">
      {error && (
        <div className="bg-rose-600 px-4 py-1 text-xs font-medium text-white">{error}</div>
      )}
      <div className="flex min-h-0 flex-1">
        {/* Column 1: Sessions Sidebar (248px) */}
        <SessionsSidebar />

        {/* Column 2: Field Log Stream Viewer (flex-1 when report hidden, resizable when report visible) */}
        <FieldLogViewer
          width={viewerWidth}
          showReport={showReport}
          onToggleReport={() => setShowReport((prev) => !prev)}
          onInsertEntry={appendEntryToEditor}
          onInsertCroppedImage={handleInsertCroppedImage}
          onInsertAll={handleInsertAll}
        />

        {/* Drag Handle & Column 3: TipTap Report Editor */}
        {showReport && (
          <>
            <div
              onMouseDown={() => {
                draggingRef.current = true;
              }}
              className="w-1 cursor-col-resize bg-slate-200 transition hover:bg-amber-500"
              title="Drag to resize Field Log panel"
            />
            <ReportEditor
              editor={editor}
              reportTitle={activeSession?.title}
              onHide={() => setShowReport(false)}
            />
          </>
        )}
      </div>
    </div>
  );
}

export default App;
