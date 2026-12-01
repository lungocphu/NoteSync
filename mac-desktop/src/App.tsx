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

const REPORT_DRAFT_KEY = 'notesync_report_draft_v1';
const SHOW_REPORT_KEY = 'notesync_show_report';
const DEFAULT_REPORT_HTML = `
  <h1>Field Trial Report</h1>
  <p>Select a session on the left and click <strong>Insert →</strong> on any field note or photo to build your report. You can also insert free-resizable tables and export directly to <code>.docx</code>.</p>
`;

interface ReportDraftStorage {
  content?: JSONContent;
  googleDocUrl?: string;
  googleSlidesUrl?: string;
  updatedAt?: string;
}

function loadSavedReportDraft(): ReportDraftStorage {
  try {
    const raw = localStorage.getItem(REPORT_DRAFT_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as ReportDraftStorage;
  } catch {
    return {};
  }
}

export function App() {
  const { activeSession, imageCache, initWatchFolder, refreshSessions, getImageBase64, error } =
    useAppStore();

  const initialDraftRef = useRef<ReportDraftStorage | null>(null);
  if (initialDraftRef.current === null) {
    initialDraftRef.current = loadSavedReportDraft();
  }

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('notesync_sidebar_width'));
    return saved >= 180 && saved <= 420 ? saved : 248;
  });
  const [showSidebar, setShowSidebar] = useState<boolean>(() => {
    const saved = localStorage.getItem('notesync_show_sidebar');
    return saved === null ? true : saved === '1';
  });
  const [viewerWidth, setViewerWidth] = useState(380);
  const [showReport, setShowReport] = useState<boolean>(() => {
    const saved = localStorage.getItem(SHOW_REPORT_KEY);
    if (saved !== null) return saved === '1';
    return Boolean(initialDraftRef.current?.content);
  });
  const [printingNote, setPrintingNote] = useState(false);
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<string | null>(
    initialDraftRef.current.updatedAt || null
  );
  const [googleDocUrl, setGoogleDocUrl] = useState<string>(
    initialDraftRef.current.googleDocUrl || ''
  );
  const [googleSlidesUrl, setGoogleSlidesUrl] = useState<string>(
    initialDraftRef.current.googleSlidesUrl || ''
  );
  const draftSaveTimerRef = useRef<number | null>(null);
  const sidebarDraggingRef = useRef(false);
  const draggingRef = useRef(false);

  useEffect(() => {
    localStorage.setItem('notesync_sidebar_width', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem('notesync_show_sidebar', showSidebar ? '1' : '0');
  }, [showSidebar]);

  useEffect(() => {
    localStorage.setItem(SHOW_REPORT_KEY, showReport ? '1' : '0');
  }, [showReport]);

  const persistDraft = useCallback(
    (
      content: JSONContent,
      links?: { googleDocUrl?: string; googleSlidesUrl?: string }
    ) => {
      const now = new Date().toISOString();
      const payload: ReportDraftStorage = {
        content,
        googleDocUrl: links?.googleDocUrl ?? googleDocUrl,
        googleSlidesUrl: links?.googleSlidesUrl ?? googleSlidesUrl,
        updatedAt: now,
      };
      try {
        localStorage.setItem(REPORT_DRAFT_KEY, JSON.stringify(payload));
        setLastDraftSavedAt(now);
      } catch {
        // Ignore storage quota errors
      }
    },
    [googleDocUrl, googleSlidesUrl]
  );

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
    content: initialDraftRef.current.content || DEFAULT_REPORT_HTML,
    onUpdate: ({ editor: ed }) => {
      if (draftSaveTimerRef.current !== null) {
        window.clearTimeout(draftSaveTimerRef.current);
      }
      draftSaveTimerRef.current = window.setTimeout(() => {
        persistDraft(ed.getJSON());
      }, 400);
    },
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

  // Resizable splitters for Column 1 (Sidebar) and Column 2 (Field Log)
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (sidebarDraggingRef.current) {
        const nextSidebar = Math.min(420, Math.max(180, e.clientX));
        setSidebarWidth(nextSidebar);
        return;
      }
      if (!draggingRef.current) return;
      const offset = showSidebar ? sidebarWidth : 0;
      const next = Math.min(620, Math.max(280, e.clientX - offset));
      setViewerWidth(next);
    };
    const onMouseUp = () => {
      sidebarDraggingRef.current = false;
      draggingRef.current = false;
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [showSidebar, sidebarWidth]);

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

  const handleExportNotePdf = useCallback(async () => {
    if (!activeSession) return;
    for (const entry of activeSession.entries) {
      if (entry.type === 'image_note' && entry.image_path && !imageCache[entry.image_path]) {
        await getImageBase64(entry.image_path);
      }
    }
    setPrintingNote(true);
  }, [activeSession, imageCache, getImageBase64]);

  useEffect(() => {
    if (!printingNote) return;
    const onAfterPrint = () => setPrintingNote(false);
    window.addEventListener('afterprint', onAfterPrint);
    const timer = window.setTimeout(() => {
      window.print();
      setPrintingNote(false);
    }, 100);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [printingNote]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-100 text-slate-900 print:h-auto print:overflow-visible print:bg-white">
      {error && (
        <div className="bg-rose-600 px-4 py-1 text-xs font-medium text-white print:hidden">
          {error}
        </div>
      )}
      <div className={`flex min-h-0 flex-1 ${printingNote ? 'print:hidden' : ''}`}>
        {/* Column 1: Resizable & Collapsible Sessions Sidebar */}
        {showSidebar && (
          <>
            <SessionsSidebar width={sidebarWidth} onHide={() => setShowSidebar(false)} />
            <div
              onMouseDown={() => {
                sidebarDraggingRef.current = true;
              }}
              className="w-1 cursor-col-resize bg-slate-200 transition hover:bg-amber-500"
              title="Drag to resize Notebooks sidebar"
            />
          </>
        )}

        {/* Column 2: Field Log Stream Viewer (flex-1 when report hidden, resizable when report visible) */}
        <FieldLogViewer
          width={viewerWidth}
          showSidebar={showSidebar}
          onShowSidebar={() => setShowSidebar(true)}
          showReport={showReport}
          onToggleReport={() => setShowReport((prev) => !prev)}
          onInsertEntry={appendEntryToEditor}
          onInsertCroppedImage={handleInsertCroppedImage}
          onInsertAll={handleInsertAll}
          onExportNotePdf={() => void handleExportNotePdf()}
        />

        {/* Drag Handle & Column 3: TipTap Report Editor */}
        {showReport && (
          <>
            <div
              onMouseDown={() => {
                draggingRef.current = true;
              }}
              className="w-1 cursor-col-resize bg-slate-200 transition hover:bg-amber-500 print:hidden"
              title="Drag to resize Field Log panel"
            />
            <ReportEditor
              editor={editor}
              reportTitle={activeSession?.title}
              lastDraftSavedAt={lastDraftSavedAt}
              googleDocUrl={googleDocUrl}
              googleSlidesUrl={googleSlidesUrl}
              onUpdateGoogleLinks={(links) => {
                if (links.googleDocUrl !== undefined) setGoogleDocUrl(links.googleDocUrl);
                if (links.googleSlidesUrl !== undefined) setGoogleSlidesUrl(links.googleSlidesUrl);
                if (editor) persistDraft(editor.getJSON(), links);
              }}
              onClearDraft={() => {
                localStorage.removeItem(REPORT_DRAFT_KEY);
                setGoogleDocUrl('');
                setGoogleSlidesUrl('');
                setLastDraftSavedAt(null);
                editor?.commands.setContent(DEFAULT_REPORT_HTML);
              }}
              onHide={() => setShowReport(false)}
            />
          </>
        )}
      </div>

      {/* Dedicated Printable Note View when exporting Note directly to PDF */}
      {printingNote && activeSession && (
        <article className="hidden bg-white p-8 text-slate-900 print:block">
          <h1 className="text-2xl font-bold text-slate-950">{activeSession.title}</h1>
          <p className="mt-1 text-xs text-slate-500">
            {new Date(activeSession.created_at).toLocaleString()} • {activeSession.entries.length}{' '}
            items
            {activeSession.tags && activeSession.tags.length > 0
              ? ` • ${activeSession.tags.map((t) => `#${t}`).join(' ')}`
              : ''}
          </p>
          <div className="mt-6 space-y-4">
            {activeSession.entries.map((entry) => (
              <div
                key={entry.id}
                className="break-inside-avoid rounded-lg border border-slate-200 p-3"
              >
                <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                  {entry.timestamp}
                </div>
                {entry.type === 'text_note' && (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                    {entry.content}
                  </p>
                )}
                {entry.type === 'image_note' && (
                  <div>
                    {entry.image_path && imageCache[entry.image_path] && (
                      <img
                        src={imageCache[entry.image_path]}
                        alt={entry.caption || entry.image_file || ''}
                        className="max-h-[480px] w-auto rounded border border-slate-200 object-contain"
                      />
                    )}
                    {entry.caption && (
                      <p className="mt-2 text-xs font-medium text-slate-700">{entry.caption}</p>
                    )}
                  </div>
                )}
                {entry.type === 'table_note' && entry.rows && (
                  <div>
                    {entry.title && (
                      <h3 className="mb-1.5 text-sm font-bold text-slate-900">{entry.title}</h3>
                    )}
                    <table className="w-full border-collapse text-xs">
                      <tbody>
                        {entry.rows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            {row.map((cell, cIdx) =>
                              rIdx === 0 ? (
                                <th
                                  key={cIdx}
                                  className="border border-slate-300 bg-slate-100 px-2 py-1 text-left font-bold"
                                >
                                  {cell}
                                </th>
                              ) : (
                                <td key={cIdx} className="border border-slate-300 px-2 py-1">
                                  {cell}
                                </td>
                              )
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
        </article>
      )}
    </div>
  );
}

export default App;
