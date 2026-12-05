import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from './store/useAppStore';
import { SessionsSidebar } from './components/SessionsSidebar';
import { FieldLogViewer } from './components/FieldLogViewer';
import {
  createElementsForLayout,
  createEmptySlide,
  makeElementId,
  SlideReportEditor,
} from './components/SlideReportEditor';
import type { ResolvedEntry, SlideDeck, SlideElement, SlideItem } from './types';

const SLIDE_DECK_KEY = 'notesync_slide_deck_v2';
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
    if (
      !parsed ||
      !Array.isArray(parsed.slides) ||
      parsed.slides.length === 0 ||
      !Array.isArray(parsed.slides[0]?.elements)
    ) {
      return createDefaultDeck();
    }
    return parsed;
  } catch {
    return createDefaultDeck();
  }
}

export function App() {
  const {
    watchFolder,
    activeSession,
    imageCache,
    initWatchFolder,
    refreshSessions,
    getImageBase64,
    error,
  } = useAppStore();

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

  const deckLoadedFromFileRef = useRef(false);

  // Load SlideDeck from <watchFolder>/_reports/current.deck.json on startup/sync
  useEffect(() => {
    if (!watchFolder) return;
    let cancelled = false;
    (async () => {
      try {
        const raw = await invoke<number[]>('read_file_bytes', {
          filePath: `${watchFolder}/_reports/current.deck.json`,
        });
        const text = new TextDecoder().decode(new Uint8Array(raw));
        const parsed = JSON.parse(text) as SlideDeck;
        if (
          !cancelled &&
          parsed &&
          Array.isArray(parsed.slides) &&
          parsed.slides.length > 0 &&
          Array.isArray(parsed.slides[0]?.elements)
        ) {
          deckLoadedFromFileRef.current = true;
          setDeck(parsed);
          setActiveSlideId((prev) =>
            parsed.slides.some((s) => s.id === prev) ? prev : parsed.slides[0].id
          );
          return;
        }
      } catch {
        // File doesn't exist yet; migrate localStorage deck to file on next save
      }
      deckLoadedFromFileRef.current = true;
    })();
    return () => {
      cancelled = true;
    };
  }, [watchFolder]);

  // Persist SlideDeck to <watchFolder>/_reports/current.deck.json (with localStorage fallback)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const payload = JSON.stringify({ ...deck, updatedAt: new Date().toISOString() }, null, 2);
      if (watchFolder && deckLoadedFromFileRef.current) {
        const bytes = Array.from(new TextEncoder().encode(payload));
        void invoke('write_session_file_bytes', {
          rootPath: watchFolder,
          folderName: '_reports',
          fileName: 'current.deck.json',
          bytes,
        }).catch(() => {
          // Ignore file write errors
        });
      }
      try {
        localStorage.setItem(SLIDE_DECK_KEY, payload);
      } catch {
        // Ignore storage quota errors (expected when deck contains large images)
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [deck, watchFolder]);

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
        const newImgEl: SlideElement = {
          id: makeElementId(),
          kind: 'image',
          x: 15,
          y: 20,
          w: 70,
          h: 54,
          src: base64,
        };

        let createdId: string | null = null;
        setDeck((prev) => {
          const idx = prev.slides.findIndex((s) => s.id === activeSlideId);
          const current = prev.slides[idx] || prev.slides[0];
          const existingImgs = current ? current.elements.filter((e) => e.kind === 'image') : [];

          if (!current || current.layout === 'title' || existingImgs.length >= 2) {
            const elements: SlideElement[] = [
              {
                id: makeElementId(),
                kind: 'text',
                x: 5,
                y: 5,
                w: 90,
                h: 11,
                text: caption || `Photo (${entry.timestamp})`,
                fontSize: 18,
                bold: true,
                color: '#0F172A',
              },
              newImgEl,
            ];
            if (caption) {
              elements.push({
                id: makeElementId(),
                kind: 'text',
                x: 5,
                y: 77,
                w: 90,
                h: 15,
                text: `[${entry.timestamp}] ${caption}`,
                fontSize: 13,
                color: '#334155',
              });
            }
            const newSlide: SlideItem = {
              id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              layout: 'media_caption',
              elements,
              bgColor: '#FFFFFF',
              accentColor: '#F59E0B',
            };
            createdId = newSlide.id;
            const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
            const slides = [...prev.slides];
            slides.splice(insertAt, 0, newSlide);
            return { ...prev, slides };
          }

          // Insert into current slide (offset if an image already exists)
          const placedImg: SlideElement =
            existingImgs.length === 1
              ? { ...newImgEl, x: 52, y: 20, w: 43, h: 52 }
              : { ...newImgEl, x: 10, y: 20, w: 45, h: 52 };
          return {
            ...prev,
            slides: prev.slides.map((s) =>
              s.id === current.id ? { ...s, elements: [...s.elements, placedImg] } : s
            ),
          };
        });
        if (createdId) setActiveSlideId(createdId);
      } else if (entry.type === 'table_note' && entry.rows && entry.rows.length > 0) {
        const newSlide: SlideItem = {
          id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          layout: 'table',
          elements: [
            {
              id: makeElementId(),
              kind: 'text',
              x: 5,
              y: 5,
              w: 90,
              h: 11,
              text: entry.title || `Table (${entry.timestamp})`,
              fontSize: 18,
              bold: true,
              color: '#0F172A',
            },
            {
              id: makeElementId(),
              kind: 'table',
              x: 5,
              y: 19,
              w: 90,
              h: 72,
              rows: entry.rows.map((r) => [...r]),
              fontSize: 12,
            },
          ],
          bgColor: '#FFFFFF',
          accentColor: '#F59E0B',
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
              id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              layout: 'content',
              elements: [
                {
                  id: makeElementId(),
                  kind: 'text',
                  x: 5,
                  y: 6,
                  w: 90,
                  h: 11,
                  text: activeSession?.title || 'Field Notes',
                  fontSize: 20,
                  bold: true,
                  color: '#0F172A',
                },
                {
                  id: makeElementId(),
                  kind: 'text',
                  x: 5,
                  y: 20,
                  w: 90,
                  h: 70,
                  text: line,
                  fontSize: 14,
                  color: '#1E293B',
                },
              ],
              bgColor: '#FFFFFF',
              accentColor: '#F59E0B',
            };
            createdId = newSlide.id;
            const insertAt = idx >= 0 ? idx + 1 : prev.slides.length;
            const slides = [...prev.slides];
            slides.splice(insertAt, 0, newSlide);
            return { ...prev, slides };
          }

          // Append to the last non-title text element, or add a new text box
          const textEls = current.elements.filter((e) => e.kind === 'text');
          const bodyEl = textEls.length > 1 ? textEls[textEls.length - 1] : textEls[0];
          if (bodyEl) {
            return {
              ...prev,
              slides: prev.slides.map((s) =>
                s.id === current.id
                  ? {
                      ...s,
                      elements: s.elements.map((el) =>
                        el.id === bodyEl.id
                          ? { ...el, text: el.text ? `${el.text}\n${line}` : line }
                          : el
                      ),
                    }
                  : s
              ),
            };
          }
          const addedText: SlideElement = {
            id: makeElementId(),
            kind: 'text',
            x: 5,
            y: 20,
            w: 90,
            h: 35,
            text: line,
            fontSize: 14,
            color: '#1E293B',
          };
          return {
            ...prev,
            slides: prev.slides.map((s) =>
              s.id === current.id ? { ...s, elements: [...s.elements, addedText] } : s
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
      const elements: SlideElement[] = [
        {
          id: makeElementId(),
          kind: 'text',
          x: 5,
          y: 5,
          w: 90,
          h: 11,
          text: caption.trim() || 'Cropped Image',
          fontSize: 18,
          bold: true,
          color: '#0F172A',
        },
        {
          id: makeElementId(),
          kind: 'image',
          x: 12,
          y: 19,
          w: 76,
          h: 62,
          src: dataUrl,
        },
      ];
      const newSlide: SlideItem = {
        id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        layout: 'media_caption',
        elements,
        bgColor: '#FFFFFF',
        accentColor: '#F59E0B',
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
    const titleEls = createElementsForLayout('title', activeSession.title);
    if (titleEls[1]) {
      titleEls[1].text = `${new Date(activeSession.created_at).toLocaleDateString()}${
        activeSession.tags?.length ? ` · ${activeSession.tags.map((t) => `#${t}`).join(' ')}` : ''
      }`;
    }
    const titleSlide: SlideItem = {
      id: `slide_${Date.now()}_title`,
      layout: 'title',
      elements: titleEls,
      bgColor: '#FFFFFF',
      accentColor: '#F59E0B',
    };

    const generated: SlideItem[] = [titleSlide];
    for (const entry of activeSession.entries) {
      if (entry.type === 'image_note' && entry.image_path) {
        const base64 = imageCache[entry.image_path] || (await getImageBase64(entry.image_path));
        const cap = entry.caption || entry.image_file || '';
        const els: SlideElement[] = [
          {
            id: makeElementId(),
            kind: 'text',
            x: 5,
            y: 5,
            w: 90,
            h: 11,
            text: cap || `Photo (${entry.timestamp})`,
            fontSize: 18,
            bold: true,
            color: '#0F172A',
          },
        ];
        if (base64) {
          els.push({
            id: makeElementId(),
            kind: 'image',
            x: 15,
            y: 19,
            w: 70,
            h: 58,
            src: base64,
          });
        }
        if (cap) {
          els.push({
            id: makeElementId(),
            kind: 'text',
            x: 5,
            y: 80,
            w: 90,
            h: 12,
            text: `[${entry.timestamp}] ${cap}`,
            fontSize: 12,
            color: '#334155',
          });
        }
        generated.push({
          id: `slide_${Date.now()}_${entry.id}`,
          layout: 'media_caption',
          elements: els,
          bgColor: '#FFFFFF',
          accentColor: '#F59E0B',
        });
      } else if (entry.type === 'table_note' && entry.rows && entry.rows.length > 0) {
        generated.push({
          id: `slide_${Date.now()}_${entry.id}`,
          layout: 'table',
          elements: [
            {
              id: makeElementId(),
              kind: 'text',
              x: 5,
              y: 5,
              w: 90,
              h: 11,
              text: entry.title || `Table (${entry.timestamp})`,
              fontSize: 18,
              bold: true,
              color: '#0F172A',
            },
            {
              id: makeElementId(),
              kind: 'table',
              x: 5,
              y: 19,
              w: 90,
              h: 72,
              rows: entry.rows.map((r) => [...r]),
              fontSize: 12,
            },
          ],
          bgColor: '#FFFFFF',
          accentColor: '#F59E0B',
        });
      } else {
        generated.push({
          id: `slide_${Date.now()}_${entry.id}`,
          layout: 'content',
          elements: [
            {
              id: makeElementId(),
              kind: 'text',
              x: 5,
              y: 5,
              w: 90,
              h: 11,
              text: `${activeSession.title} (${entry.timestamp})`,
              fontSize: 18,
              bold: true,
              color: '#0F172A',
            },
            {
              id: makeElementId(),
              kind: 'text',
              x: 5,
              y: 20,
              w: 90,
              h: 70,
              text: entry.content || '',
              fontSize: 14,
              color: '#1E293B',
            },
          ],
          bgColor: '#FFFFFF',
          accentColor: '#F59E0B',
        });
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

        {/* Drag Handle & Column 3: Free-Canvas Slide Report Editor */}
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
                const fresh = createDefaultDeck(
                  activeSession?.title || 'Field Trial Presentation'
                );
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

      {/* Dedicated Printable Slides View (1:1 Free-Canvas Layout) */}
      {printingMode === 'slides' && (
        <div className="hidden bg-white print:block">
          {deck.slides.map((s, idx) => (
            <section
              key={s.id}
              style={{
                backgroundColor: s.bgColor || '#FFFFFF',
                aspectRatio: deck.aspect === '16:9' ? '16 / 9' : '4 / 3',
              }}
              className="relative mx-auto mb-4 w-full break-after-page overflow-hidden border border-slate-200"
            >
              <div
                style={{ backgroundColor: s.accentColor || '#F59E0B' }}
                className="absolute inset-x-0 top-0 h-1.5"
              />
              {s.elements.map((el) => (
                <div
                  key={el.id}
                  style={{
                    left: `${el.x}%`,
                    top: `${el.y}%`,
                    width: `${el.w}%`,
                    height: `${el.h}%`,
                    backgroundColor:
                      el.kind === 'text' && el.fillColor && el.fillColor !== 'transparent'
                        ? el.fillColor
                        : undefined,
                  }}
                  className="absolute overflow-hidden"
                >
                  {el.kind === 'text' && (
                    <div
                      style={{
                        fontSize: `${el.fontSize || 14}pt`,
                        fontWeight: el.bold ? 700 : 400,
                        fontStyle: el.italic ? 'italic' : 'normal',
                        textAlign: el.align || 'left',
                        color: el.color || '#0F172A',
                      }}
                      className="whitespace-pre-wrap p-1.5 leading-snug"
                    >
                      {el.text}
                    </div>
                  )}
                  {el.kind === 'image' && el.src && (
                    <img src={el.src} alt="" className="h-full w-full object-contain" />
                  )}
                  {el.kind === 'table' && el.rows && (
                    <table className="w-full border-collapse text-xs">
                      <tbody>
                        {el.rows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            {row.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className={`border border-slate-300 px-1.5 py-1 ${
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
              ))}
              <div className="absolute bottom-2 right-4 text-[10px] text-slate-400">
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
