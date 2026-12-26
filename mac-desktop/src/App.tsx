import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CheckCircle2, Download, Loader2, X } from 'lucide-react';
import {
  checkDesktopUpdate,
  installDesktopUpdate,
  type DesktopUpdateInfo,
  type DesktopUpdateProgress,
} from './services/otaUpdaterDesktop';
import { useAppStore } from './store/useAppStore';
import {
  canAutoAuthDesktopDrive,
  ensureFreshDesktopToken,
  getDesktopAccountEmail,
  hasEverLinkedDesktopAuth,
  hasStoredDesktopRefreshToken,
  hydrateDesktopAuthFromDisk,
  shouldRefreshDesktopTokenSoon,
} from './services/driveSyncDesktop';
import {
  probeDesktopConnectivity,
  subscribeDesktopNetworkAndFocus,
} from './services/networkMonitorDesktop';
import { SessionsSidebar } from './components/SessionsSidebar';
import { FieldLogViewer } from './components/FieldLogViewer';
import {
  createElementsForLayout,
  createEmptySlide,
  makeElementId,
} from './components/SlideReportEditor';
import { ReportWorkspace, type WorkspaceTab } from './components/report/ReportWorkspace';
import { A4Preview } from './components/report/A4Preview';
import { MultiDayComparison } from './components/report/MultiDayComparison';
import { resolveTemplateById } from './services/templateAnalyzer';
import type { ResolvedEntry, SlideDeck, SlideElement, SlideItem } from './types';
import type {
  DailyTestReport,
  MultiDayComparisonReport,
  ReportTemplateSchema,
} from './types/report';

const SLIDE_DECK_KEY = 'notesync_slide_deck_v2';
const SHOW_REPORT_KEY = 'notesync_show_report';
const VIEWER_WIDTH_KEY = 'notesync_viewer_width';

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
    sessions,
    activeSession,
    imageCache,
    initWatchFolder,
    refreshSessions,
    getImageBase64,
    syncToast,
    clearSyncToast,
    error,
  } = useAppStore();

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('notesync_sidebar_width'));
    return saved >= 160 && saved <= 420 ? saved : 248;
  });
  const [showSidebar, setShowSidebar] = useState<boolean>(() => {
    const saved = localStorage.getItem('notesync_show_sidebar');
    return saved === null ? true : saved === '1';
  });
  const [viewerWidth, setViewerWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(VIEWER_WIDTH_KEY));
    return saved >= 240 && saved <= 900 ? saved : 400;
  });
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1380
  );
  const [showReport, setShowReport] = useState<boolean>(() => {
    const saved = localStorage.getItem(SHOW_REPORT_KEY);
    return saved === null ? true : saved === '1';
  });
  const [deck, setDeck] = useState<SlideDeck>(() => loadSavedDeck());
  const [activeSlideId, setActiveSlideId] = useState<string>(() => deck.slides[0]?.id || '');
  const [printingMode, setPrintingMode] = useState<
    'none' | 'note' | 'slides' | 'a4-report' | 'a4-comparison'
  >('none');
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('slides');
  const [activeReport, setActiveReport] = useState<DailyTestReport | null>(null);
  const [activeComparison, setActiveComparison] = useState<MultiDayComparisonReport | null>(null);
  const [customTemplates, setCustomTemplates] = useState<ReportTemplateSchema[]>([]);
  const [availableUpdate, setAvailableUpdate] = useState<DesktopUpdateInfo | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<DesktopUpdateProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const sidebarDraggingRef = useRef(false);
  const draggingRef = useRef(false);
  const prevPanelsRef = useRef<{ sidebar: boolean; report: boolean }>({
    sidebar: true,
    report: false,
  });

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void checkDesktopUpdate({ silent: true }).then((res) => {
        if (!cancelled && res.status === 'available' && res.update) {
          setAvailableUpdate(res.update);
        }
      });
    }, 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const handleInstallDesktopUpdate = useCallback(async () => {
    if (!availableUpdate || installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    setUpdateProgress({ downloaded: 0, percent: 0 });
    try {
      await installDesktopUpdate(availableUpdate, (p) => setUpdateProgress(p));
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
      setInstallingUpdate(false);
    }
  }, [availableUpdate, installingUpdate]);

  useEffect(() => {
    localStorage.setItem('notesync_sidebar_width', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem(VIEWER_WIDTH_KEY, String(viewerWidth));
  }, [viewerWidth]);

  useEffect(() => {
    localStorage.setItem('notesync_show_sidebar', showSidebar ? '1' : '0');
  }, [showSidebar]);

  useEffect(() => {
    localStorage.setItem(SHOW_REPORT_KEY, showReport ? '1' : '0');
  }, [showReport]);

  const effectiveSidebarWidth = Math.min(
    sidebarWidth,
    Math.max(160, Math.floor(windowWidth * 0.42))
  );
  const availableForMain = Math.max(
    200,
    windowWidth - (showSidebar ? effectiveSidebarWidth + 4 : 0) - 4
  );
  const effectiveViewerWidth = Math.min(
    Math.max(240, viewerWidth),
    Math.max(240, availableForMain - 240)
  );

  const handleToggleCompactSplit = useCallback(() => {
    if (showSidebar || showReport) {
      prevPanelsRef.current = { sidebar: showSidebar, report: showReport };
      setShowSidebar(false);
      setShowReport(false);
    } else {
      const prev = prevPanelsRef.current;
      if (!prev.sidebar && !prev.report) {
        setShowSidebar(true);
      } else {
        setShowSidebar(prev.sidebar);
        setShowReport(prev.report);
      }
    }
  }, [showSidebar, showReport]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        handleToggleCompactSplit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleCompactSplit]);

  // Prevent WKWebView from navigating away when external files/images are dropped outside drop zones
  useEffect(() => {
    const preventWindowFileDrop = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      const types = Array.from(e.dataTransfer?.types || []);
      if (
        types.includes('Files') &&
        !types.includes('application/x-notesync-note') &&
        !types.includes('application/x-notesync-entry')
      ) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', preventWindowFileDrop);
    window.addEventListener('drop', preventWindowFileDrop);
    return () => {
      window.removeEventListener('dragover', preventWindowFileDrop);
      window.removeEventListener('drop', preventWindowFileDrop);
    };
  }, []);

  const deckLoadedFromFileRef = useRef(false);
  const lastSavedDeckRef = useRef<SlideDeck | null>(deck);

  // Load SlideDeck from <watchFolder>/_reports/current.deck.json on startup/sync
  useEffect(() => {
    if (!watchFolder) return;
    let cancelled = false;
    (async () => {
      try {
        const text = await invoke<string>('read_text_file', {
          filePath: `${watchFolder}/_reports/current.deck.json`,
        });
        const parsed = JSON.parse(text) as SlideDeck;
        if (
          !cancelled &&
          parsed &&
          Array.isArray(parsed.slides) &&
          parsed.slides.length > 0 &&
          Array.isArray(parsed.slides[0]?.elements)
        ) {
          deckLoadedFromFileRef.current = true;
          lastSavedDeckRef.current = parsed;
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
    if (lastSavedDeckRef.current === deck) return;
    const timer = window.setTimeout(() => {
      lastSavedDeckRef.current = deck;
      const payload = JSON.stringify({ ...deck, updatedAt: new Date().toISOString() }, null, 2);
      if (watchFolder && deckLoadedFromFileRef.current) {
        void invoke('write_session_text_file', {
          rootPath: watchFolder,
          folderName: '_reports',
          fileName: 'current.deck.json',
          content: payload,
        }).catch(() => {
          // Ignore file write errors
        });
      }
      if (payload.length <= 2_000_000) {
        try {
          localStorage.setItem(SLIDE_DECK_KEY, payload);
        } catch {
          // Ignore storage quota errors (expected when deck contains large images)
        }
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [deck, watchFolder]);

  const startupSyncedFolderRef = useRef<string | null>(null);
  const reconnectSettleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void initWatchFolder();
  }, [initWatchFolder]);

  // Immediately hydrate persisted Google auth from disk on mount (independent of watchFolder)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await hydrateDesktopAuthFromDisk();
      if (cancelled) return;
      useAppStore.setState({
        desktopAccountEmail: getDesktopAccountEmail(),
        isGoogleLinked: hasEverLinkedDesktopAuth(),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Proactive keep-alive: silently refresh access token before expiry
  useEffect(() => {
    const keepAliveTimer = window.setInterval(() => {
      const st = useAppStore.getState();
      if (st.connectivityState === 'offline' || !shouldRefreshDesktopTokenSoon()) return;
      void ensureFreshDesktopToken().then((token) => {
        if (!token) return;
        const curr = useAppStore.getState();
        if (curr.syncPhase === 'reauth') {
          useAppStore.setState({
            syncPhase: curr.dirtySessionIds.length > 0 ? 'pending' : 'idle',
            isGoogleLinked: hasEverLinkedDesktopAuth(),
            desktopAccountEmail: getDesktopAccountEmail(),
          });
        }
      });
    }, 4 * 60 * 1000);
    return () => window.clearInterval(keepAliveTimer);
  }, []);

  // Startup non-blocking connectivity check + auto-sync once watchFolder is ready
  useEffect(() => {
    if (!watchFolder || startupSyncedFolderRef.current === watchFolder) return;
    startupSyncedFolderRef.current = watchFolder;
    let cancelled = false;
    (async () => {
      await hydrateDesktopAuthFromDisk();
      if (cancelled) return;
      useAppStore.setState({
        desktopAccountEmail: getDesktopAccountEmail(),
        isGoogleLinked: hasEverLinkedDesktopAuth(),
      });
      const reachable = await probeDesktopConnectivity(undefined, 2_500);
      if (cancelled) return;
      const st = useAppStore.getState();
      if (!reachable) {
        st.setConnectivityState('offline');
        return;
      }
      st.setConnectivityState('online');
      if (hasStoredDesktopRefreshToken() && shouldRefreshDesktopTokenSoon()) {
        const refreshedToken = await ensureFreshDesktopToken();
        if (cancelled) return;
        if (refreshedToken) {
          const curr = useAppStore.getState();
          useAppStore.setState({
            desktopAccountEmail: getDesktopAccountEmail(),
            isGoogleLinked: hasEverLinkedDesktopAuth(),
            ...(curr.syncPhase === 'reauth'
              ? { syncPhase: curr.dirtySessionIds.length > 0 ? 'pending' : 'idle' }
              : {}),
          });
        }
      }
      if (!st.autoSyncEnabled) return;
      if (canAutoAuthDesktopDrive()) {
        void st.triggerDesktopSync({ interactive: false, skipPull: false });
      } else if (hasEverLinkedDesktopAuth()) {
        useAppStore.setState({ syncPhase: 'reauth' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [watchFolder]);

  // Smart offline <-> online & window focus auto-sync listener
  useEffect(() => {
    const unsubscribe = subscribeDesktopNetworkAndFocus({
      onOffline: () => {
        if (reconnectSettleTimerRef.current !== null) {
          window.clearTimeout(reconnectSettleTimerRef.current);
          reconnectSettleTimerRef.current = null;
        }
        const st = useAppStore.getState();
        st.cancelDesktopSync();
        st.setConnectivityState('offline');
        st.clearSyncError();
      },
      onReconnecting: () => {
        if (reconnectSettleTimerRef.current !== null) {
          window.clearTimeout(reconnectSettleTimerRef.current);
        }
        useAppStore.getState().setConnectivityState('reconnecting');
        reconnectSettleTimerRef.current = window.setTimeout(async () => {
          reconnectSettleTimerRef.current = null;
          const reachable = await probeDesktopConnectivity(undefined, 2_500);
          const st = useAppStore.getState();
          if (!reachable) {
            st.setConnectivityState('offline');
            return;
          }
          st.setConnectivityState('online');
          if (shouldRefreshDesktopTokenSoon()) {
            void ensureFreshDesktopToken().then((token) => {
              if (!token) return;
              const curr = useAppStore.getState();
              if (curr.syncPhase === 'reauth') {
                useAppStore.setState({
                  syncPhase: curr.dirtySessionIds.length > 0 ? 'pending' : 'idle',
                  isGoogleLinked: hasEverLinkedDesktopAuth(),
                  desktopAccountEmail: getDesktopAccountEmail(),
                });
              }
            });
          }
          if (st.autoSyncEnabled && canAutoAuthDesktopDrive()) {
            void st.triggerDesktopSync({ interactive: false, skipPull: false });
          } else if (hasEverLinkedDesktopAuth() && !canAutoAuthDesktopDrive()) {
            useAppStore.setState({ syncPhase: 'reauth' });
          }
        }, 200);
      },
      onOnline: () => {
        if (reconnectSettleTimerRef.current !== null) {
          window.clearTimeout(reconnectSettleTimerRef.current);
        }
        useAppStore.getState().setConnectivityState('online');
        reconnectSettleTimerRef.current = window.setTimeout(() => {
          reconnectSettleTimerRef.current = null;
          const st = useAppStore.getState();
          if (shouldRefreshDesktopTokenSoon()) {
            void ensureFreshDesktopToken().then((token) => {
              if (!token) return;
              const curr = useAppStore.getState();
              if (curr.syncPhase === 'reauth') {
                useAppStore.setState({
                  syncPhase: curr.dirtySessionIds.length > 0 ? 'pending' : 'idle',
                  isGoogleLinked: hasEverLinkedDesktopAuth(),
                  desktopAccountEmail: getDesktopAccountEmail(),
                });
              }
            });
          }
          if (st.autoSyncEnabled && canAutoAuthDesktopDrive()) {
            void st.triggerDesktopSync({ interactive: false, skipPull: false });
          }
        }, 150);
      },
      onFocusResume: () => {
        void probeDesktopConnectivity(undefined, 2_500).then((reachable) => {
          const st = useAppStore.getState();
          if (!reachable) {
            st.setConnectivityState('offline');
            return;
          }
          st.setConnectivityState('online');
          if (shouldRefreshDesktopTokenSoon()) {
            void ensureFreshDesktopToken().then((token) => {
              if (!token) return;
              const curr = useAppStore.getState();
              if (curr.syncPhase === 'reauth') {
                useAppStore.setState({
                  syncPhase: curr.dirtySessionIds.length > 0 ? 'pending' : 'idle',
                  isGoogleLinked: hasEverLinkedDesktopAuth(),
                  desktopAccountEmail: getDesktopAccountEmail(),
                });
              }
            });
          }
          if (!st.autoSyncEnabled || st.isDriveSyncing) return;
          if (!canAutoAuthDesktopDrive()) {
            if (hasEverLinkedDesktopAuth()) {
              useAppStore.setState({ syncPhase: 'reauth' });
            }
            return;
          }
          const stale = Date.now() - st.lastSyncCompletedEpoch > 30_000;
          if (st.dirtySessionIds.length > 0 || stale) {
            void st.triggerDesktopSync({ interactive: false, skipPull: false });
          }
        });
      },
    });
    return () => {
      unsubscribe();
      if (reconnectSettleTimerRef.current !== null) {
        window.clearTimeout(reconnectSettleTimerRef.current);
        reconnectSettleTimerRef.current = null;
      }
    };
  }, []);

  // Listen to Rust notify file watcher events (debounced + suppressed during Drive sync)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let debounceTimer: number | undefined;
    listen('sessions-updated', () => {
      if (useAppStore.getState().isDriveSyncing) return;
      if (debounceTimer !== undefined) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = undefined;
        if (!useAppStore.getState().isDriveSyncing) {
          void refreshSessions();
        }
      }, 400);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (debounceTimer !== undefined) {
        window.clearTimeout(debounceTimer);
      }
      if (unlisten) unlisten();
    };
  }, [refreshSessions]);

  // Resizable splitters for Column 1 (Sidebar) and Column 2 (Field Log)
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (sidebarDraggingRef.current) {
        const nextSidebar = Math.min(420, Math.max(160, e.clientX));
        setSidebarWidth(nextSidebar);
        return;
      }
      if (!draggingRef.current) return;
      const offset = showSidebar ? effectiveSidebarWidth + 4 : 0;
      const maxViewer = Math.max(260, availableForMain - 240);
      const next = Math.min(maxViewer, Math.max(240, e.clientX - offset));
      setViewerWidth(next);
    };
    const onMouseUp = () => {
      if (sidebarDraggingRef.current || draggingRef.current) {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
      sidebarDraggingRef.current = false;
      draggingRef.current = false;
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [showSidebar, effectiveSidebarWidth, availableForMain]);

  const appendEntryToSlide = useCallback(
    async (entry: ResolvedEntry) => {
      setShowReport(true);
      setWorkspaceTab('slides');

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
      } else if (entry.type === 'image_note' && entry.image_url) {
        const text = `${entry.caption ? `${entry.caption}\n` : ''}${entry.image_url}`;
        const newSlide: SlideItem = {
          id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          layout: 'content',
          elements: [
            {
              id: makeElementId(),
              kind: 'text',
              x: 6,
              y: 8,
              w: 88,
              h: 12,
              text: `Shared Photo (${entry.timestamp})`,
              fontSize: 18,
              bold: true,
              color: '#0F172A',
            },
            {
              id: makeElementId(),
              kind: 'text',
              x: 6,
              y: 25,
              w: 88,
              h: 55,
              text,
              fontSize: 13,
              color: '#1E293B',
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
      setWorkspaceTab('slides');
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
    setWorkspaceTab('slides');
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
      } else if (entry.type === 'image_note' && entry.image_url) {
        generated.push({
          id: `slide_${Date.now()}_${entry.id}`,
          layout: 'content',
          elements: [
            {
              id: makeElementId(),
              kind: 'text',
              x: 6,
              y: 8,
              w: 88,
              h: 12,
              text: entry.caption || `Shared Photo (${entry.timestamp})`,
              fontSize: 18,
              bold: true,
              color: '#0F172A',
            },
            {
              id: makeElementId(),
              kind: 'text',
              x: 6,
              y: 25,
              w: 88,
              h: 55,
              text: `${entry.caption ? `${entry.caption}\n` : ''}${entry.image_url}`,
              fontSize: 13,
              color: '#1E293B',
            },
          ],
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
    const isA4Landscape = printingMode === 'a4-report' || printingMode === 'a4-comparison';
    let styleEl: HTMLStyleElement | null = null;
    if (isA4Landscape) {
      styleEl = document.createElement('style');
      styleEl.setAttribute('data-notesync-print', 'a4-landscape');
      styleEl.textContent = '@media print { @page { size: A4 landscape; margin: 10mm; } }';
      document.head.appendChild(styleEl);
    }
    const onAfterPrint = () => {
      setPrintingMode('none');
      styleEl?.remove();
    };
    window.addEventListener('afterprint', onAfterPrint);
    const delayMs = isA4Landscape ? 260 : 100;
    const timer = window.setTimeout(() => {
      window.print();
      setPrintingMode('none');
      styleEl?.remove();
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', onAfterPrint);
      styleEl?.remove();
    };
  }, [printingMode]);

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-slate-100 text-slate-900 print:h-auto print:overflow-visible print:bg-white">
      {error && (
        <div className="no-print-shell bg-rose-600 px-4 py-1 text-xs font-medium text-white print:hidden">
          {error}
        </div>
      )}
      {syncToast && (
        <div className="no-print-shell fixed right-4 top-3 z-50 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 shadow-lg print:hidden">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{syncToast}</span>
          <button
            type="button"
            onClick={clearSyncToast}
            className="rounded p-0.5 text-emerald-500 hover:bg-emerald-100 hover:text-emerald-700"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div
        className={`no-print-shell flex min-h-0 flex-1 ${
          printingMode !== 'none' ? 'print:hidden' : ''
        }`}
      >
        {/* Column 1: Resizable & Collapsible Sessions Sidebar */}
        {showSidebar && (
          <>
            <SessionsSidebar width={effectiveSidebarWidth} onHide={() => setShowSidebar(false)} />
            <div
              onMouseDown={() => {
                sidebarDraggingRef.current = true;
                document.body.style.cursor = 'col-resize';
                document.body.style.userSelect = 'none';
              }}
              className="w-1 cursor-col-resize bg-slate-200 transition hover:bg-amber-500"
              title="Drag to resize Notebooks sidebar"
            />
          </>
        )}

        {/* Column 2: Field Log Stream Viewer */}
        <FieldLogViewer
          width={effectiveViewerWidth}
          showSidebar={showSidebar}
          onShowSidebar={() => setShowSidebar(true)}
          showReport={showReport}
          onToggleReport={() => setShowReport((prev) => !prev)}
          isCompactSplit={!showSidebar && !showReport}
          onToggleCompactSplit={handleToggleCompactSplit}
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
                document.body.style.cursor = 'col-resize';
                document.body.style.userSelect = 'none';
              }}
              className="w-1 cursor-col-resize bg-slate-200 transition hover:bg-amber-500"
              title="Drag to resize Field Log panel"
            />
            <ReportWorkspace
              activeTab={workspaceTab}
              onChangeTab={setWorkspaceTab}
              watchFolder={watchFolder}
              sessions={sessions}
              activeSession={activeSession}
              imageCache={imageCache}
              getImageBase64={getImageBase64}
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
              activeReport={activeReport}
              onChangeActiveReport={setActiveReport}
              activeComparison={activeComparison}
              onChangeActiveComparison={setActiveComparison}
              customTemplates={customTemplates}
              onChangeCustomTemplates={setCustomTemplates}
              onPrintA4Report={() => setPrintingMode('a4-report')}
              onPrintA4Comparison={() => setPrintingMode('a4-comparison')}
              onHide={() => setShowReport(false)}
            />
          </>
        )}
      </div>

      {availableUpdate && (
        <div className="no-print-shell fixed bottom-4 right-4 z-50 w-80 rounded-2xl border border-blue-200 bg-white p-3.5 text-xs text-slate-900 shadow-xl print:hidden">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                <Download className="h-4 w-4" />
              </div>
              <div>
                <div className="font-bold text-slate-900">
                  Có bản cập nhật NoteSync v{availableUpdate.version}
                </div>
                <div className="text-[11px] text-slate-500">
                  Sẵn sàng cài đặt OTA &amp; khởi động lại
                </div>
              </div>
            </div>
            {!installingUpdate && (
              <button
                type="button"
                onClick={() => setAvailableUpdate(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                title="Đóng"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {availableUpdate.notes && (
            <p className="mt-2 line-clamp-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
              {availableUpdate.notes}
            </p>
          )}
          {installingUpdate && (
            <div className="mt-2.5 space-y-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full bg-blue-600 transition-all"
                  style={{ width: `${updateProgress?.percent ?? 15}%` }}
                />
              </div>
              <div className="text-[10px] font-semibold text-blue-700">
                Đang tải bản cập nhật{updateProgress?.percent !== undefined ? ` (${updateProgress.percent}%)` : '...'}
              </div>
            </div>
          )}
          {updateError && (
            <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
              {updateError}
            </div>
          )}
          <div className="mt-3 flex items-center justify-end gap-2">
            {!installingUpdate && (
              <button
                type="button"
                onClick={() => setAvailableUpdate(null)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
              >
                Để sau
              </button>
            )}
            <button
              type="button"
              disabled={installingUpdate}
              onClick={() => void handleInstallDesktopUpdate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-bold text-white shadow-2xs hover:bg-blue-700 disabled:opacity-50"
            >
              {installingUpdate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {installingUpdate ? 'Đang cập nhật...' : 'Cập nhật & khởi động lại'}
            </button>
          </div>
        </div>
      )}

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
            {activeSession.entries.map((entry, idx) => (
              <div
                key={entry.id}
                className="break-inside-avoid rounded-lg border border-slate-200 p-3"
              >
                <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                  #{idx + 1} • {entry.timestamp}
                </div>
                {entry.type === 'text_note' && (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                    {entry.content}
                  </p>
                )}
                {entry.type === 'image_note' && (
                  <div>
                    {entry.image_path && imageCache[entry.image_path] ? (
                      <img
                        src={imageCache[entry.image_path]}
                        alt={entry.caption || entry.image_file || ''}
                        className="max-h-[480px] w-auto rounded border border-slate-200 object-contain"
                      />
                    ) : entry.image_url ? (
                      <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                        Link ảnh chia sẻ: <span className="font-mono break-all">{entry.image_url}</span>
                      </div>
                    ) : null}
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

      {/* Dedicated Printable AI Daily Test Report (A4 Landscape) */}
      {printingMode === 'a4-report' && activeReport && (
        <div className="hidden bg-white print:block">
          <A4Preview
            report={activeReport}
            template={resolveTemplateById(activeReport.templateId, customTemplates)}
            imageCache={imageCache}
            getImageBase64={getImageBase64}
            onChangeReport={() => {}}
            onPrintPdf={() => {}}
            isPrintView
          />
        </div>
      )}

      {/* Dedicated Printable Multi-Day Comparison Report (A4 Landscape) */}
      {printingMode === 'a4-comparison' && activeComparison && (
        <div className="hidden bg-white print:block">
          <MultiDayComparison
            watchFolder={watchFolder}
            comparison={activeComparison}
            onChangeComparison={() => {}}
            imageCache={imageCache}
            getImageBase64={getImageBase64}
            onPrintComparison={() => {}}
            isPrintView
          />
        </div>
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
