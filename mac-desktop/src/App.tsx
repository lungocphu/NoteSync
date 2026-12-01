import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from './store/useAppStore';
import { SessionsSidebar } from './components/SessionsSidebar';
import { FieldLogViewer } from './components/FieldLogViewer';
import { createEmptySlide, SlideReportEditor } from './components/SlideReportEditor';
import type { ResolvedEntry, SlideDeck, SlideItem } from './types';

const SLIDE_DECK_KEY = 'notesync_slide_deck_v1';
const SHOW_REPORT_KEY = 'notesync_show_report';

function createDefaultDeck(title = 'Field Trial Presentation'): SlideDeck {
  return {
    title,
    aspect: '16:9',
    fontSizePt: 14,
    slides: [createEmptySlide('title', title)],
    updatedAt: new Date().toISOString(),
  };
}

function loadSavedDeck(): SlideDeck {
  try {
    const raw = localStorage.getItem(SLIDE_DECK_KEY);
    if (!raw) return createDefaultDeck();
    const parsed = JSON.parse(raw) as SlideDeck;
    if (!parsed || !Array.isArray(parsed.slides) || parsed.slides.length === 0) {
      return createDefaultDeck();
    }
    return parsed;
  } catch {
    return createDefaultDeck();
  }
}

export function App() {
  const { activeSession, imageCache, initWatchFolder, refreshSessions, getImageBase64, error } =
    useAppStore();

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
    return saved === null ? true : saved === '1';
  });
  const [deck, setDeck] = useState<SlideDeck>(() => loadSavedDeck());
  const [activeSlideId, setActiveSlideId] = useState<string>(() => deck.slides[0]?.id || '');
  const [printingMode, setPrintingMode] = useState<'none' | 'note' | 'slides'>('none');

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

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(
          SLIDE_DECK_KEY,
          JSON.stringify({ ...deck, updatedAt: new Date().toISOString() })
        );
      } catch {
        // Ignore storage quota errors
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [deck]);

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

  const appendEntryToSlide = useCallback(
    async (entry: ResolvedEntry) => {
      setShowReport(true);

      if (entry.type === 'image_note' && entry.image_path) {
        const base64 = imageCache[entry.image_path] || (await getImageBase64(entry.image_path));
        if (!base64) return;
        const caption = entry.caption || entry.image_file || '';
        const imgObj = { id: `img_${Date.now()}`, src: base64, caption };

        let createdId: string | null = null;
        setDeck((prev) => {
          const idx = prev.slides.findIndex((s) => s.id === activeSlideId);
          const current = prev.slides[idx] || prev.slides[0];
          if (!current || current.layout === 'title' || current.images.length >= 2) {
            const newSlide: SlideItem = {
              ...createEmptySlide('media_caption', caption || `Photo (${entry.timestamp})`),
              body: caption ? `[${entry.timestamp}] ${caption}` : '',
              images: [imgObj],
            };
            createdId = newSlide.id;
            const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
            const slides = [...prev.slides];
            slides.splice(insertAt, 0, newSlide);
            return { ...prev, slides };
          }
          return {
            ...prev,
            slides: prev.slides.map((s) =>
              s.id === current.id
                ? {
                    ...s,
                    layout: s.images.length === 0 && !s.body.trim() ? 'media_caption' : s.layout,
                    images: [...s.images, imgObj],
                    body: caption
                      ? s.body
                        ? `${s.body}\n[${entry.timestamp}] ${caption}`
                        : `[${entry.timestamp}] ${caption}`
                      : s.body,
                  }
                : s
            ),
          };
        });
        if (createdId) setActiveSlideId(createdId);
      } else if (entry.type === 'table_note' && entry.rows && entry.rows.length > 0) {
        const newSlide: SlideItem = {
          ...createEmptySlide('table', entry.title || `Table (${entry.timestamp})`),
          table: {
            title: entry.title || 'Standard Table',
            rows: entry.rows.map((r) => [...r]),
          },
        };
        setDeck((prev) => {
          const idx = prev.slides.findIndex((s) => s.id === activeSlideId);
          const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
          const slides = [...prev.slides];
          slides.splice(insertAt, 0, newSlide);
          return { ...prev, slides };
        });
        setActiveSlideId(newSlide.id);
      } else {
        const line = `[${entry.timestamp}] ${entry.content || ''}`;
        let createdId: string | null = null;
        setDeck((prev) => {
          const idx = prev.slides.findIndex((s) => s.id === activeSlideId);
          const current = prev.slides[idx] || prev.slides[0];
          if (!current || current.layout === 'title') {
            const newSlide: SlideItem = {
              ...createEmptySlide('content', activeSession?.title || 'Field Notes'),
              body: line,
            };
            createdId = newSlide.id;
            const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
            const slides = [...prev.slides];
            slides.splice(insertAt, 0, newSlide);
            return { ...prev, slides };
          }
          return {
            ...prev,
            slides: prev.slides.map((s) =>
              s.id === current.id
                ? { ...s, body: s.body ? `${s.body}\n${line}` : line }
                : s
            ),
          };
        });
        if (createdId) setActiveSlideId(createdId);
      }
    },
    [activeSession, activeSlideId, getImageBase64, imageCache]
  );

  const handleInsertCroppedImage = useCallback(
    (dataUrl: string, caption: string) => {
      setShowReport(true);
      const newSlide: SlideItem = {
        ...createEmptySlide('media_caption', caption || 'Cropped Image'),
        body: caption.trim(),
        images: [{ id: `img_${Date.now()}`, src: dataUrl, caption: caption.trim() }],
      };
      setDeck((prev) => {
        const idx = prev.slides.findIndex((s) => s.id === activeSlideId);
        const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
        const slides = [...prev.slides];
        slides.splice(insertAt, 0, newSlide);
        return { ...prev, slides };
      });
      setActiveSlideId(newSlide.id);
    },
    [activeSlideId]
  );

  const handleInsertAll = useCallback(async () => {
    if (!activeSession) return;
    setShowReport(true);
    const titleSlide = createEmptySlide('title', activeSession.title);
    titleSlide.subtitle = `${new Date(activeSession.created_at).toLocaleDateString()}${
      activeSession.tags?.length ? ` · ${activeSession.tags.map((t) => `#${t}`).join(' ')}` : ''
    }`;

    const generated: SlideItem[] = [titleSlide];
    for (const entry of activeSession.entries) {
      if (entry.type === 'image_note' && entry.image_path) {
        const base64 = imageCache[entry.image_path] || (await getImageBase64(entry.image_path));
        const cap = entry.caption || entry.image_file || '';
        const s = createEmptySlide('media_caption', cap || `Photo (${entry.timestamp})`);
        s.body = cap ? `[${entry.timestamp}] ${cap}` : '';
        if (base64) s.images = [{ id: `img_${Date.now()}_${entry.id}`, src: base64, caption: cap }];
        generated.push(s);
      } else if (entry.type === 'table_note' && entry.rows && entry.rows.length > 0) {
        const s = createEmptySlide('table', entry.title || `Table (${entry.timestamp})`);
        s.table = { title: entry.title || 'Standard Table', rows: entry.rows.map((r) => [...r]) };
        generated.push(s);
      } else {
        const s = createEmptySlide('content', `${activeSession.title} (${entry.timestamp})`);
        s.body = entry.content || '';
        generated.push(s);
      }
    }

    setDeck((prev) => ({
      ...prev,
      title: activeSession.title,
      slides: [...prev.slides, ...generated],
    }));
    setActiveSlideId(generated[0].id);
  }, [activeSession, getImageBase64, imageCache]);

  const handleExportNotePdf = useCallback(async () => {
    if (!activeSession) return;
    for (const entry of activeSession.entries) {
      if (entry.type === 'image_note' && entry.image_path && !imageCache[entry.image_path]) {
        await getImageBase64(entry.image_path);
      }
    }
    setPrintingMode('note');
  }, [activeSession, imageCache, getImageBase64]);

  useEffect(() => {
    if (printingMode === 'none') return;
    const onAfterPrint = () => setPrintingMode('none');
    window.addEventListener('afterprint', onAfterPrint);
    const timer = window.setTimeout(() => {
      window.print();
      setPrintingMode('none');
    }, 100);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [printingMode]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-100 text-slate-900 print:h-auto print:overflow-visible print:bg-white">
      {error && (
        <div className="bg-rose-600 px-4 py-1 text-xs font-medium text-white print:hidden">
          {error}
        </div>
      )}
      <div className={`flex min-h-0 flex-1 ${printingMode !== 'none' ? 'print:hidden' : ''}`}>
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

        {/* Column 2: Field Log Stream Viewer */}
        <FieldLogViewer
          width={viewerWidth}
          showSidebar={showSidebar}
          onShowSidebar={() => setShowSidebar(true)}
          showReport={showReport}
          onToggleReport={() => setShowReport((prev) => !prev)}
          onInsertEntry={appendEntryToSlide}
          onInsertCroppedImage={handleInsertCroppedImage}
          onInsertAll={handleInsertAll}
          onExportNotePdf={() => void handleExportNotePdf()}
        />

        {/* Drag Handle & Column 3: Slide-Style Report Editor */}
        {showReport && (
          <>
            <div
              onMouseDown={() => {
                draggingRef.current = true;
              }}
              className="w-1 cursor-col-resize bg-slate-200 transition hover:bg-amber-500"
              title="Drag to resize Field Log panel"
            />
            <SlideReportEditor
              deck={deck}
              activeSlideId={activeSlideId}
              onSelectSlide={setActiveSlideId}
              onChangeDeck={(updater) => setDeck((prev) => updater(prev))}
              onResetDeck={() => {
                const fresh = createDefaultDeck(activeSession?.title || 'Field Trial Presentation');
                setDeck(fresh);
                setActiveSlideId(fresh.slides[0].id);
              }}
              onPrintSlides={() => setPrintingMode('slides')}
              onHide={() => setShowReport(false)}
            />
          </>
        )}
      </div>

      {/* Dedicated Printable Note View */}
      {printingMode === 'note' && activeSession && (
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

      {/* Dedicated Printable Slides View */}
      {printingMode === 'slides' && (
        <div className="hidden bg-white print:block">
          {deck.slides.map((s, idx) => (
            <section
              key={s.id}
              style={{ backgroundColor: s.bgColor || '#FFFFFF' }}
              className="flex h-[95vh] break-after-page flex-col justify-between border border-slate-200 p-10"
            >
              <div>
                <div
                  style={{ backgroundColor: s.accentColor || '#F59E0B' }}
                  className="mb-6 h-1.5 w-full"
                />
                <h2 className="text-2xl font-bold text-slate-900">{s.title}</h2>
                {s.subtitle && <p className="mt-2 text-base text-slate-600">{s.subtitle}</p>}
                {s.body && (
                  <p className="mt-4 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                    {s.body}
                  </p>
                )}
                {s.images.length > 0 && (
                  <div className="mt-4 grid grid-cols-2 gap-4">
                    {s.images.map((im) => (
                      <img
                        key={im.id}
                        src={im.src}
                        alt={im.caption || ''}
                        className="max-h-[420px] w-full object-contain"
                      />
                    ))}
                  </div>
                )}
                {s.table && s.table.rows.length > 0 && (
                  <table className="mt-4 w-full border-collapse text-xs">
                    <tbody>
                      {s.table.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className={`border border-slate-300 px-2 py-1 ${
                                rIdx === 0 ? 'bg-slate-100 font-bold' : ''
                              }`}
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="text-right text-[10px] text-slate-400">
                Slide {idx + 1} / {deck.slides.length}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
