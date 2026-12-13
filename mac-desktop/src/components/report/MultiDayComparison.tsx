import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Crop,
  Download,
  FileCode2,
  GitCompare,
  Loader2,
  Minus,
  Printer,
  Sparkles,
  Square,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { ResolvedEntry, SessionDetail } from '../../types';
import type {
  ControlPanelGuide,
  DeltaDirection,
  MultiDayComparisonReport,
  ReportParameterStatus,
  SavedComparisonSummary,
  VisualComparisonItem,
} from '../../types/report';
import { isAIConfigured } from '../../services/aiClient';
import {
  buildFallbackMultiDayComparison,
  generateMultiDayComparison,
} from '../../services/aiReportService';
import {
  listSavedComparisons,
  loadSavedComparison,
  saveComparisonReport,
} from '../../services/reportStorage';
import { renderCroppedImageDataUrl } from '../../utils/imageCropRenderer';
import {
  buildStandaloneA4Html,
  downloadTextFile,
  escapeHtml,
  slugifyFilename,
} from '../../utils/exportReportHtml';
import { ImageCropModal } from './ImageCropModal';

interface MultiDayComparisonProps {
  watchFolder: string | null;
  comparison: MultiDayComparisonReport | null;
  activePanelGuide?: ControlPanelGuide | null;
  onChangeComparison: (cmp: MultiDayComparisonReport | null) => void;
  imageCache: Record<string, string>;
  getImageBase64: (path: string) => Promise<string | null>;
  onPrintComparison: () => void;
  isPrintView?: boolean;
}

const A4_PX_WIDTH = 1122;
const A4_PX_HEIGHT = 794;

const TREND_STYLE = {
  IMPROVED: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  REGRESSED: 'border-rose-200 bg-rose-50 text-rose-800',
  NEUTRAL: 'border-slate-200 bg-slate-100 text-slate-700',
} as const;

const PARAM_STATUS_CELL: Record<ReportParameterStatus, string> = {
  OK: 'bg-emerald-50/70 text-emerald-900',
  WARN: 'bg-amber-50/70 text-amber-900',
  NG: 'bg-rose-50/70 text-rose-900',
  INFO: 'bg-white text-slate-800',
};

const DELTA_PILL: Record<DeltaDirection, string> = {
  UP_BETTER: 'bg-emerald-100 text-emerald-800',
  DOWN_BETTER: 'bg-emerald-100 text-emerald-800',
  UP_WORSE: 'bg-rose-100 text-rose-800',
  DOWN_WORSE: 'bg-rose-100 text-rose-800',
  CHANGED: 'bg-amber-100 text-amber-800',
  NONE: 'bg-slate-100 text-slate-500',
};

function resolveVisualPath(item: VisualComparisonItem): string {
  const base = (item.sessionPath || '').replace(/\/+$/, '');
  return base && item.imageFile ? `${base}/${item.imageFile}` : '';
}

export const MultiDayComparison: React.FC<MultiDayComparisonProps> = ({
  watchFolder,
  comparison,
  activePanelGuide = null,
  onChangeComparison,
  imageCache,
  getImageBase64,
  onPrintComparison,
  isPrintView = false,
}) => {
  const { sessions } = useAppStore();

  // Selector filters
  const [selectorOpen, setSelectorOpen] = useState(true);
  const [topicFilter, setTopicFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);

  const [savedList, setSavedList] = useState<SavedComparisonSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Preview scaling & cropped images
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(900);
  const [zoomMode, setZoomMode] = useState<'fit' | '0.75' | '0.9' | '1'>('fit');
  const [croppedMap, setCroppedMap] = useState<Record<string, string>>({});

  // Crop modal state for Visual Comparison Strip
  const [editingVisual, setEditingVisual] = useState<{
    groupId: string;
    item: VisualComparisonItem;
    sessionImages: ResolvedEntry[];
  } | null>(null);

  useEffect(() => {
    if (isPrintView) return;
    void listSavedComparisons(watchFolder).then(setSavedList);
  }, [watchFolder, isPrintView]);

  useEffect(() => {
    if (isPrintView) return;
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isPrintView]);

  // Debounced auto-save when comparison changes
  useEffect(() => {
    if (isPrintView || !comparison) return;
    const timer = window.setTimeout(() => {
      void saveComparisonReport(watchFolder, comparison).then(() =>
        listSavedComparisons(watchFolder).then(setSavedList)
      );
    }, 900);
    return () => window.clearTimeout(timer);
  }, [comparison, watchFolder, isPrintView]);

  // Render cropped comparison images non-destructively
  useEffect(() => {
    if (!comparison) {
      setCroppedMap({});
      return;
    }
    let cancelled = false;
    (async () => {
      const next: Record<string, string> = {};
      for (const grp of comparison.visualComparisonStrip) {
        for (const item of grp.items) {
          const p = resolveVisualPath(item);
          if (!p) continue;
          const raw = imageCache[p] || (await getImageBase64(p));
          if (!raw || cancelled) continue;
          try {
            next[item.id] = await renderCroppedImageDataUrl(raw, item.crop, 1000);
          } catch {
            next[item.id] = raw;
          }
        }
      }
      if (!cancelled) setCroppedMap(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [comparison, imageCache, getImageBase64]);

  const allTopics = useMemo(() => {
    const s = new Set<string>();
    for (const item of sessions) {
      if (item.topic?.trim()) s.add(item.topic.trim());
    }
    return Array.from(s).sort();
  }, [sessions]);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const item of sessions) {
      for (const t of item.tags || []) s.add(t);
    }
    return Array.from(s).sort();
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions
      .filter((s) => {
        if (topicFilter !== 'all' && (s.topic?.trim() || '') !== topicFilter) return false;
        if (tagFilter !== 'all' && !(s.tags || []).includes(tagFilter)) return false;
        if (searchText.trim()) {
          const q = searchText.trim().toLowerCase();
          if (
            !s.title.toLowerCase().includes(q) &&
            !(s.topic || '').toLowerCase().includes(q)
          ) {
            return false;
          }
        }
        const dateStr = s.created_at.slice(0, 10);
        if (fromDate && dateStr < fromDate) return false;
        if (toDate && dateStr > toDate) return false;
        return true;
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [sessions, topicFilter, tagFilter, searchText, fromDate, toDate]);

  const selectedDayOrderMap = useMemo(() => {
    const chosen = sessions
      .filter((s) => selectedPaths.includes(s.session_path))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return new Map(chosen.map((s, idx) => [s.session_path, idx + 1]));
  }, [sessions, selectedPaths]);

  const toggleSelectSession = (path: string) => {
    setSelectedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
    );
  };

  const loadSelectedSessionDetails = async (): Promise<SessionDetail[]> => {
    const details = await Promise.all(
      selectedPaths.map((sessionPath) =>
        invoke<SessionDetail>('load_session_detail', { sessionPath })
      )
    );
    return details.sort((a, b) => a.created_at.localeCompare(b.created_at));
  };

  const handleRunComparison = async (useAI: boolean) => {
    if (selectedPaths.length < 2) {
      setErrorMsg('Hãy chọn ít nhất 2 ngày / phiên test để thực hiện so sánh.');
      return;
    }
    if (useAI && !isAIConfigured()) {
      setErrorMsg('Vui lòng đăng nhập Google Account hoặc nhập API Key trong AI Settings.');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setProgressMsg('Đang tải chi tiết các phiên đã chọn...');
    try {
      const details = await loadSelectedSessionDetails();
      const projectHint = topicFilter !== 'all' ? topicFilter : undefined;
      const result = useAI
        ? await generateMultiDayComparison(details, {
            projectTitle: projectHint,
            panelGuide: activePanelGuide,
            imageCache,
            getImageBase64,
            onProgress: setProgressMsg,
          })
        : buildFallbackMultiDayComparison(details, projectHint);

      const saved = await saveComparisonReport(watchFolder, result);
      onChangeComparison(saved);
      setSavedList(await listSavedComparisons(watchFolder));
      setSelectorOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgressMsg(null);
    }
  };

  const handleLoadSaved = async (id: string) => {
    if (!id) return;
    const loaded = await loadSavedComparison(watchFolder, id);
    if (loaded) {
      onChangeComparison(loaded);
      setSelectorOpen(false);
    }
  };

  const handleOpenVisualCrop = async (groupId: string, item: VisualComparisonItem) => {
    let sessionImages: ResolvedEntry[] = [];
    try {
      const detail = await invoke<SessionDetail>('load_session_detail', {
        sessionPath: item.sessionPath,
      });
      sessionImages = detail.entries.filter(
        (e) => e.type === 'image_note' && Boolean(e.image_path)
      );
    } catch {
      sessionImages = [];
    }
    setEditingVisual({ groupId, item, sessionImages });
  };

  const scale = useMemo(() => {
    if (isPrintView) return 1;
    if (zoomMode === 'fit') {
      const avail = Math.max(360, containerWidth - 40);
      return Math.min(1, avail / A4_PX_WIDTH);
    }
    return Number(zoomMode);
  }, [isPrintView, zoomMode, containerWidth]);

  const handleExportHtml = async () => {
    if (!comparison) return;
    const sheet1 = renderComparisonSheet1Html(comparison);
    const sheet2 = renderComparisonSheet2Html(comparison, croppedMap);
    const html = buildStandaloneA4Html({
      title: comparison.title,
      accentColor: '#059669',
      sheetsHtml: sheet2 ? [sheet1, sheet2] : [sheet1],
    });
    downloadTextFile(`${slugifyFilename(comparison.title)}.html`, html);
  };

  const hasSheet2 = Boolean(
    comparison &&
      (comparison.visualComparisonStrip.length > 0 ||
        comparison.synthesis.convergedFindings.length > 0 ||
        comparison.synthesis.openIssues.length > 0 ||
        comparison.synthesis.recommendedOptimalParameters.length > 0)
  );
  const totalPages = comparison ? (hasSheet2 ? 2 : 1) : 0;

  const renderSheets = () => {
    if (!comparison) return null;
    return (
      <>
        {/* Sheet 1: Header + Executive Synthesis + Adjustment Timeline + Parameter Comparison Matrix */}
        <div
          style={isPrintView ? undefined : { width: `${A4_PX_WIDTH}px`, minHeight: `${A4_PX_HEIGHT}px` }}
          className={`font-report a4-sheet-page flex flex-col justify-between rounded-md border border-slate-200 bg-white p-5 text-slate-900 shadow-sm ${
            isPrintView ? '' : 'mx-auto mb-5'
          }`}
        >
          <div className="space-y-3">
            {/* Header */}
            <header className="flex items-start justify-between gap-4 border-b-2 border-emerald-600 pb-2">
              <div className="min-w-0 flex-1">
                {isPrintView ? (
                  <h1 className="text-[16px] font-bold text-slate-950">{comparison.title}</h1>
                ) : (
                  <input
                    value={comparison.title}
                    onChange={(e) =>
                      onChangeComparison({ ...comparison, title: e.target.value })
                    }
                    className="w-full bg-transparent text-[16px] font-bold text-slate-950 outline-none hover:bg-slate-50 focus:bg-emerald-50/40"
                  />
                )}
                <div className="tabular-nums mt-0.5 flex flex-wrap gap-x-3 text-[10.5px] text-slate-600">
                  <span>
                    Project: <strong className="text-slate-900">{comparison.project}</strong>
                  </span>
                  <span>
                    Range:{' '}
                    <strong className="text-slate-900">
                      {comparison.dateRange.from} → {comparison.dateRange.to}
                    </strong>
                  </span>
                  <span>
                    Sessions: <strong className="text-slate-900">{comparison.sessions.length} ngày</strong>
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-1">
                {comparison.sessions.map((s) => (
                  <span
                    key={s.sessionId}
                    className="tabular-nums rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[9.5px] font-semibold text-slate-700"
                  >
                    {s.label}: {s.verdict}
                  </span>
                ))}
              </div>
            </header>

            {/* Executive Summary */}
            <div className="rounded-md border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-[11px] text-slate-800">
              <span className="font-bold text-emerald-900">Tổng hợp xu hướng: </span>
              {isPrintView ? (
                <span>{comparison.synthesis.executiveSummary}</span>
              ) : (
                <input
                  value={comparison.synthesis.executiveSummary}
                  onChange={(e) =>
                    onChangeComparison({
                      ...comparison,
                      synthesis: { ...comparison.synthesis, executiveSummary: e.target.value },
                    })
                  }
                  className="w-[82%] bg-transparent outline-none focus:bg-white"
                />
              )}
            </div>

            {/* Adjustment Timeline (Day 1 -> Day N) */}
            <div className="break-inside-avoid rounded-md border border-slate-200 bg-white p-2.5">
              <h3 className="mb-2 border-l-[3px] border-emerald-600 pl-2 text-[11px] font-bold uppercase tracking-wide text-slate-800">
                1. Quá trình Điều chỉnh theo Trục Thời gian (Adjustment Timeline)
              </h3>
              <div
                className="grid gap-2"
                style={{
                  gridTemplateColumns: `repeat(${Math.min(
                    4,
                    Math.max(1, comparison.adjustmentTimeline.length)
                  )}, minmax(0, 1fr))`,
                }}
              >
                {comparison.adjustmentTimeline.map((item) => (
                  <div
                    key={item.dayIndex}
                    className="break-inside-avoid rounded border border-slate-200 bg-slate-50 p-2 text-[10px]"
                  >
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <span className="tabular-nums font-bold text-slate-900">
                        Day {item.dayIndex} · {item.date}
                      </span>
                      <span
                        className={`rounded-full border px-1.5 py-0.2 text-[8.5px] font-bold ${
                          TREND_STYLE[item.trend]
                        }`}
                      >
                        {item.trend}
                      </span>
                    </div>
                    {item.sessionTitle && (
                      <div className="mb-1 truncate text-[9.5px] font-semibold text-slate-600">
                        {item.sessionTitle}
                      </div>
                    )}
                    <div className="space-y-1 text-slate-700">
                      <div>
                        <span className="font-semibold text-slate-900">Thay đổi: </span>
                        {item.changesMade.join('; ') || 'Giữ nguyên cấu hình'}
                      </div>
                      <div>
                        <span className="font-semibold text-slate-900">Mục đích: </span>
                        {item.intent || '—'}
                      </div>
                      <div>
                        <span className="font-semibold text-slate-900">Tác động: </span>
                        {item.observedImpact || '—'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Parameter & Result Comparison Matrix */}
            <div className="break-inside-avoid rounded-md border border-slate-200 bg-white p-2.5">
              <h3 className="mb-2 border-l-[3px] border-emerald-600 pl-2 text-[11px] font-bold uppercase tracking-wide text-slate-800">
                2. Bảng So sánh Thông số & Delta qua các Ngày (Parameter Comparison Matrix)
              </h3>
              <table className="tabular-nums w-full border-collapse text-[10px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-700">
                    <th className="border border-slate-300 px-2 py-1 text-left font-bold">
                      Thông số chuẩn hóa
                    </th>
                    <th className="w-[54px] border border-slate-300 px-1.5 py-1 text-left font-bold">
                      ĐVT
                    </th>
                    <th className="w-[84px] border border-slate-300 px-1.5 py-1 text-right font-bold">
                      Mục tiêu
                    </th>
                    {comparison.sessions.map((s) => (
                      <th
                        key={s.dayIndex}
                        className="border border-slate-300 px-2 py-1 text-right font-bold"
                      >
                        {s.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {comparison.parameterMatrix.length === 0 ? (
                    <tr>
                      <td
                        colSpan={3 + comparison.sessions.length}
                        className="border border-slate-200 px-2 py-3 text-center text-slate-400"
                      >
                        Chưa có bảng thông số định lượng để xếp song song.
                      </td>
                    </tr>
                  ) : (
                    comparison.parameterMatrix.map((row) => (
                      <tr key={row.id}>
                        <td className="border border-slate-300 px-2 py-1 font-semibold text-slate-900">
                          {row.parameterName}
                        </td>
                        <td className="border border-slate-300 px-1.5 py-1 text-slate-600">
                          {row.unit}
                        </td>
                        <td className="border border-slate-300 px-1.5 py-1 text-right text-slate-600">
                          {row.target || '—'}
                        </td>
                        {comparison.sessions.map((s) => {
                          const cell = row.valuesByDay.find((v) => v.dayIndex === s.dayIndex);
                          if (!cell) {
                            return (
                              <td
                                key={s.dayIndex}
                                className="border border-slate-300 px-2 py-1 text-right text-slate-400"
                              >
                                —
                              </td>
                            );
                          }
                          return (
                            <td
                              key={s.dayIndex}
                              className={`border border-slate-300 px-2 py-1 text-right ${
                                PARAM_STATUS_CELL[cell.status]
                              }`}
                            >
                              <div className="flex items-center justify-end gap-1.5">
                                {isPrintView ? (
                                  <span className="font-bold">{cell.rawValue}</span>
                                ) : (
                                  <input
                                    value={cell.rawValue}
                                    onChange={(e) =>
                                      onChangeComparison({
                                        ...comparison,
                                        parameterMatrix: comparison.parameterMatrix.map((pm) =>
                                          pm.id === row.id
                                            ? {
                                                ...pm,
                                                valuesByDay: pm.valuesByDay.map((v) =>
                                                  v.dayIndex === s.dayIndex
                                                    ? { ...v, rawValue: e.target.value }
                                                    : v
                                                ),
                                              }
                                            : pm
                                        ),
                                      })
                                    }
                                    className="w-[68px] bg-transparent text-right font-bold outline-none focus:bg-white"
                                  />
                                )}
                                {cell.deltaFromPrev && cell.deltaDirection !== 'NONE' && (
                                  <span
                                    className={`inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[8.5px] font-bold ${
                                      DELTA_PILL[cell.deltaDirection]
                                    }`}
                                  >
                                    {cell.deltaDirection.startsWith('UP') ? (
                                      <ArrowUpRight className="h-2.5 w-2.5" />
                                    ) : cell.deltaDirection.startsWith('DOWN') ? (
                                      <ArrowDownRight className="h-2.5 w-2.5" />
                                    ) : (
                                      <Minus className="h-2.5 w-2.5" />
                                    )}
                                    {cell.deltaFromPrev}
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <footer className="tabular-nums mt-3 flex items-center justify-between border-t border-slate-200 pt-1.5 text-[9.5px] text-slate-500">
            <span>NoteSync Multi-Day Comparison · {comparison.project}</span>
            <span>
              Updated {new Date(comparison.updatedAt).toLocaleString()} · Page 1 / {totalPages}
            </span>
          </footer>
        </div>

        {/* Sheet 2: Visual Comparison Strip + Synthesis & Optimal Parameter Recommendations */}
        {hasSheet2 && (
          <div
            style={
              isPrintView
                ? undefined
                : { width: `${A4_PX_WIDTH}px`, minHeight: `${A4_PX_HEIGHT}px` }
            }
            className={`font-report a4-sheet-page flex flex-col justify-between rounded-md border border-slate-200 bg-white p-5 text-slate-900 shadow-sm ${
              isPrintView ? '' : 'mx-auto mb-5'
            }`}
          >
            <div className="space-y-3">
              {/* Running Header */}
              <header className="flex items-center justify-between border-b-2 border-emerald-600 pb-2">
                <div>
                  <h2 className="text-[14px] font-bold text-slate-950">{comparison.title}</h2>
                  <p className="tabular-nums text-[10px] text-slate-500">
                    {comparison.project} · {comparison.dateRange.from} → {comparison.dateRange.to}
                  </p>
                </div>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                  Visual Strip & Synthesis
                </span>
              </header>

              {/* Visual Comparison Strip */}
              {comparison.visualComparisonStrip.length > 0 && (
                <div className="break-inside-avoid rounded-md border border-slate-200 bg-white p-2.5">
                  <h3 className="mb-2 border-l-[3px] border-emerald-600 pl-2 text-[11px] font-bold uppercase tracking-wide text-slate-800">
                    3. Đối chiếu Trực quan qua các Ngày (Visual Comparison Strip)
                  </h3>
                  <div className="space-y-2.5">
                    {comparison.visualComparisonStrip.map((grp) => (
                      <div key={grp.id}>
                        <div className="mb-1 text-[10.5px] font-bold text-slate-700">
                          {grp.groupTitle}
                        </div>
                        <div
                          className="grid gap-2"
                          style={{
                            gridTemplateColumns: `repeat(${Math.min(
                              4,
                              Math.max(2, grp.items.length)
                            )}, minmax(0, 1fr))`,
                          }}
                        >
                          {grp.items.map((item) => {
                            const src = croppedMap[item.id];
                            return (
                              <figure
                                key={item.id}
                                className="break-inside-avoid rounded border border-slate-200 bg-slate-50 p-1.5"
                              >
                                <div className="tabular-nums mb-1 flex items-center justify-between text-[9.5px] font-bold text-slate-700">
                                  <span>{item.dayLabel}</span>
                                  {!isPrintView && (
                                    <span className="text-[8.5px] font-medium text-blue-600">
                                      Click to Crop
                                    </span>
                                  )}
                                </div>
                                <div
                                  onClick={() =>
                                    !isPrintView && void handleOpenVisualCrop(grp.id, item)
                                  }
                                  className={`flex h-[132px] items-center justify-center overflow-hidden rounded border border-slate-200 bg-white ${
                                    !isPrintView ? 'cursor-pointer hover:border-blue-400' : ''
                                  }`}
                                >
                                  {src ? (
                                    <img
                                      src={src}
                                      alt={item.caption}
                                      className="h-full w-full object-contain"
                                    />
                                  ) : (
                                    <Crop className="h-4 w-4 text-slate-300" />
                                  )}
                                </div>
                                <figcaption className="mt-1 text-[9.5px] leading-tight text-slate-700">
                                  {item.caption}
                                </figcaption>
                              </figure>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Synthesis & Optimal Parameters */}
              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-5 break-inside-avoid space-y-2 rounded-md border border-slate-200 bg-white p-2.5">
                  <h3 className="border-l-[3px] border-emerald-600 pl-2 text-[11px] font-bold uppercase tracking-wide text-slate-800">
                    4. Điểm Hội tụ & Tồn đọng (Findings & Open Issues)
                  </h3>
                  <div>
                    <div className="text-[10px] font-bold text-emerald-800">
                      Đã ổn định / Hội tụ (Converged)
                    </div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px] text-slate-700">
                      {comparison.synthesis.convergedFindings.length === 0 ? (
                        <li className="text-slate-400">Chưa có kết luận hội tụ.</li>
                      ) : (
                        comparison.synthesis.convergedFindings.map((f, i) => <li key={i}>{f}</li>)
                      )}
                    </ul>
                  </div>
                  <div className="border-t border-slate-100 pt-1.5">
                    <div className="text-[10px] font-bold text-rose-700">
                      Vấn đề còn tồn đọng (Open Issues)
                    </div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px] text-slate-700">
                      {comparison.synthesis.openIssues.length === 0 ? (
                        <li className="text-slate-400">Không còn tồn đọng lớn.</li>
                      ) : (
                        comparison.synthesis.openIssues.map((iss, i) => <li key={i}>{iss}</li>)
                      )}
                    </ul>
                  </div>
                </div>

                <div className="col-span-7 break-inside-avoid rounded-md border border-slate-200 bg-white p-2.5">
                  <h3 className="mb-2 border-l-[3px] border-emerald-600 pl-2 text-[11px] font-bold uppercase tracking-wide text-slate-800">
                    5. Bộ Thông số Tối ưu Đề xuất (Optimal Parameters)
                  </h3>
                  <table className="tabular-nums w-full border-collapse text-[10px]">
                    <thead>
                      <tr className="bg-slate-50 text-slate-700">
                        <th className="border border-slate-300 px-2 py-1 text-left font-bold">
                          Thông số
                        </th>
                        <th className="w-[110px] border border-slate-300 px-2 py-1 text-right font-bold">
                          Giá trị tối ưu
                        </th>
                        <th className="w-[74px] border border-slate-300 px-1.5 py-1 text-center font-bold">
                          Độ tin cậy
                        </th>
                        <th className="border border-slate-300 px-2 py-1 text-left font-bold">
                          Cơ sở kỹ thuật
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.synthesis.recommendedOptimalParameters.length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="border border-slate-200 px-2 py-3 text-center text-slate-400"
                          >
                            Chưa có đề xuất thông số tối ưu.
                          </td>
                        </tr>
                      ) : (
                        comparison.synthesis.recommendedOptimalParameters.map((opt) => (
                          <tr key={opt.id}>
                            <td className="border border-slate-300 px-2 py-1 font-semibold text-slate-900">
                              {opt.name}
                            </td>
                            <td className="border border-slate-300 px-2 py-1 text-right font-bold text-emerald-800">
                              {opt.recommendedValue}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 text-center">
                              <span
                                className={`rounded-full px-1.5 py-0.2 text-[8.5px] font-bold ${
                                  opt.confidence === 'HIGH'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : opt.confidence === 'MEDIUM'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {opt.confidence}
                              </span>
                            </td>
                            <td className="border border-slate-300 px-2 py-1 text-slate-700">
                              {opt.rationale}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <footer className="tabular-nums mt-3 flex items-center justify-between border-t border-slate-200 pt-1.5 text-[9.5px] text-slate-500">
              <span>NoteSync Multi-Day Comparison · {comparison.project}</span>
              <span>
                Updated {new Date(comparison.updatedAt).toLocaleString()} · Page 2 / {totalPages}
              </span>
            </footer>
          </div>
        )}
      </>
    );
  };

  if (isPrintView) {
    return <div className="print-a4-landscape">{renderSheets()}</div>;
  }

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col bg-slate-50">
      {/* Top Action & Selector Toggle Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectorOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            <Calendar className="h-3.5 w-3.5 text-emerald-600" />
            Chọn Ngày Test ({selectedPaths.length} đã chọn)
            {selectorOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            disabled={busy || selectedPaths.length < 2}
            onClick={() => void handleRunComparison(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Phân tích & So sánh AI
          </button>

          <button
            type="button"
            disabled={busy || selectedPaths.length < 2}
            onClick={() => void handleRunComparison(false)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5 text-slate-500" />
            So sánh nhanh
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={comparison?.id || ''}
            onChange={(e) => void handleLoadSaved(e.target.value)}
            className="max-w-[200px] rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 outline-none"
          >
            <option value="">Báo cáo so sánh đã lưu ({savedList.length})</option>
            {savedList.map((c) => (
              <option key={c.id} value={c.id}>
                {c.from}→{c.to} · {c.title}
              </option>
            ))}
          </select>

          {comparison && (
            <>
              <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5">
                <ZoomIn className="h-3.5 w-3.5 text-slate-500" />
                <select
                  value={zoomMode}
                  onChange={(e) => setZoomMode(e.target.value as typeof zoomMode)}
                  className="bg-transparent text-[11px] font-medium text-slate-700 outline-none"
                >
                  <option value="fit">Fit ({Math.round(scale * 100)}%)</option>
                  <option value="0.75">75%</option>
                  <option value="0.9">90%</option>
                  <option value="1">100%</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => void handleExportHtml()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FileCode2 className="h-3.5 w-3.5 text-emerald-600" /> HTML
              </button>
              <button
                type="button"
                onClick={onPrintComparison}
                className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
              >
                <Printer className="h-3.5 w-3.5" />
                <Download className="h-3 w-3" /> PDF (A4)
              </button>
            </>
          )}
        </div>
      </div>

      {/* Collapsible Multi-Session Filter & Selector Panel */}
      {selectorOpen && (
        <div className="border-b border-slate-200 bg-slate-50 p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <select
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 outline-none"
            >
              <option value="all">Tất cả Project / Topic</option>
              {allTopics.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 outline-none"
            >
              <option value="all">Tất cả Tag</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </select>

            <input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Tìm tên phiên..."
              className="w-[150px] rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-emerald-500"
            />

            <div className="flex items-center gap-1 text-[11px] text-slate-600">
              <span>Từ</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="tabular-nums rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs outline-none"
              />
              <span>Đến</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="tabular-nums rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs outline-none"
              />
            </div>

            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setSelectedPaths(filteredSessions.map((s) => s.session_path))
                }
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                Chọn tất cả ({filteredSessions.length})
              </button>
              <button
                type="button"
                onClick={() => setSelectedPaths([])}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
              >
                Bỏ chọn
              </button>
            </div>
          </div>

          <div className="grid max-h-[175px] grid-cols-2 gap-1.5 overflow-y-auto pr-1 lg:grid-cols-3">
            {filteredSessions.map((s) => {
              const dayOrder = selectedDayOrderMap.get(s.session_path);
              const checked = dayOrder !== undefined;
              return (
                <button
                  key={s.session_path}
                  type="button"
                  onClick={() => toggleSelectSession(s.session_path)}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition ${
                    checked
                      ? 'border-emerald-500 bg-emerald-50/70'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {checked ? (
                      <CheckSquare className="h-4 w-4 shrink-0 text-emerald-600" />
                    ) : (
                      <Square className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-900">
                        {s.title}
                      </div>
                      <div className="tabular-nums text-[10px] text-slate-500">
                        {s.created_at.slice(0, 10)} · {s.entry_count} mục
                        {s.topic ? ` · ${s.topic}` : ''}
                      </div>
                    </div>
                  </div>
                  {checked && (
                    <span className="tabular-nums shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                      Day {dayOrder}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Progress / Error Banner */}
      {progressMsg && (
        <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {progressMsg}
        </div>
      )}
      {errorMsg && (
        <div className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-800">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5" />
            {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* A4 Landscape Comparison Preview */}
      {comparison ? (
        <div className="min-h-0 flex-1 overflow-auto bg-slate-100 p-4">
          <div style={{ width: `${A4_PX_WIDTH * scale}px`, margin: '0 auto' }}>
            <div
              style={{
                width: `${A4_PX_WIDTH}px`,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
              }}
            >
              {renderSheets()}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <GitCompare className="h-6 w-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900">
              Multi-Day Review & Comparison Report
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Chọn 2 hoặc nhiều ngày test ở danh sách phía trên để AI đối chiếu thông số, tính toán
              Delta, dựng Timeline điều chỉnh (`Day 1` <ArrowRight className="inline h-3 w-3" />{' '}
              `Day N`) và đề xuất bộ thông số tối ưu trên khổ A4 ngang.
            </p>
          </div>
        </div>
      )}

      {/* Image Crop Modal for Visual Comparison Strip */}
      {editingVisual && comparison && (
        <ImageCropModal
          visualItem={{
            id: editingVisual.item.id,
            sectionId: 'visual_comparison',
            sessionPath: editingVisual.item.sessionPath,
            entryId: editingVisual.item.entryId,
            imageFile: editingVisual.item.imageFile,
            caption: editingVisual.item.caption,
            crop: editingVisual.item.crop,
          }}
          sessionImages={editingVisual.sessionImages}
          sessionPathFallback={editingVisual.item.sessionPath}
          reportContextHint={`${comparison.title} — ${editingVisual.item.dayLabel}`}
          imageCache={imageCache}
          getImageBase64={getImageBase64}
          onCancel={() => setEditingVisual(null)}
          onApply={(updated) => {
            onChangeComparison({
              ...comparison,
              visualComparisonStrip: comparison.visualComparisonStrip.map((grp) =>
                grp.id === editingVisual.groupId
                  ? {
                      ...grp,
                      items: grp.items.map((it) =>
                        it.id === updated.id
                          ? {
                              ...it,
                              sessionPath: updated.sessionPath,
                              entryId: updated.entryId,
                              imageFile: updated.imageFile,
                              caption: updated.caption,
                              crop: updated.crop,
                            }
                          : it
                      ),
                    }
                  : grp
              ),
              updatedAt: new Date().toISOString(),
            });
            setEditingVisual(null);
          }}
        />
      )}
    </div>
  );
};

function renderComparisonSheet1Html(cmp: MultiDayComparisonReport): string {
  const hasSheet2 =
    cmp.visualComparisonStrip.length > 0 ||
    cmp.synthesis.convergedFindings.length > 0 ||
    cmp.synthesis.openIssues.length > 0 ||
    cmp.synthesis.recommendedOptimalParameters.length > 0;
  const totalPages = hasSheet2 ? 2 : 1;

  const timelineHtml = cmp.adjustmentTimeline
    .map(
      (t) => `<div style="border:1px solid #e2e8f0;border-radius:6px;padding:6px 8px;background:#f8fafc;font-size:10px;break-inside:avoid;">
        <div style="display:flex;justify-content:space-between;font-weight:700;margin-bottom:4px;">
          <span>Day ${t.dayIndex} · ${escapeHtml(t.date)}</span>
          <span class="badge">${escapeHtml(t.trend)}</span>
        </div>
        <div><strong>Thay đổi:</strong> ${escapeHtml(t.changesMade.join('; ') || '—')}</div>
        <div><strong>Mục đích:</strong> ${escapeHtml(t.intent || '—')}</div>
        <div><strong>Tác động:</strong> ${escapeHtml(t.observedImpact || '—')}</div>
      </div>`
    )
    .join('');

  const dayHeaders = cmp.sessions
    .map((s) => `<th style="text-align:right;">${escapeHtml(s.label)}</th>`)
    .join('');

  const matrixRows = cmp.parameterMatrix
    .map((row) => {
      const cells = cmp.sessions
        .map((s) => {
          const v = row.valuesByDay.find((d) => d.dayIndex === s.dayIndex);
          if (!v) return '<td style="text-align:right;">—</td>';
          const delta =
            v.deltaFromPrev && v.deltaDirection !== 'NONE'
              ? ` <span style="font-size:9px;color:#475569;">(${escapeHtml(v.deltaFromPrev)})</span>`
              : '';
          return `<td style="text-align:right;font-weight:700;">${escapeHtml(v.rawValue)}${delta}</td>`;
        })
        .join('');
      return `<tr>
        <td><strong>${escapeHtml(row.parameterName)}</strong></td>
        <td>${escapeHtml(row.unit)}</td>
        <td style="text-align:right;">${escapeHtml(row.target || '—')}</td>
        ${cells}
      </tr>`;
    })
    .join('');

  return `<section class="a4-sheet">
    <div>
      <div class="a4-header" style="border-bottom-color:#059669;">
        <div>
          <div style="font-size:15px;font-weight:700;">${escapeHtml(cmp.title)}</div>
          <div style="font-size:10.5px;color:#475569;margin-top:2px;">
            Project: <strong>${escapeHtml(cmp.project)}</strong> · Range: <span class="tabular-nums">${escapeHtml(
              cmp.dateRange.from
            )} → ${escapeHtml(cmp.dateRange.to)}</span> · ${cmp.sessions.length} ngày
          </div>
        </div>
      </div>
      <div class="a4-body">
        <div style="border:1px solid #a7f3d0;background:#ecfdf5;border-radius:6px;padding:6px 10px;font-size:10.5px;">
          <strong>Tổng hợp xu hướng:</strong> ${escapeHtml(cmp.synthesis.executiveSummary)}
        </div>
        <div class="a4-card">
          <h3 style="border-left-color:#059669;">1. Quá trình Điều chỉnh theo Thời gian</h3>
          <div style="display:grid;grid-template-columns:repeat(${Math.min(
            4,
            Math.max(1, cmp.adjustmentTimeline.length)
          )}, minmax(0, 1fr));gap:8px;">
            ${timelineHtml}
          </div>
        </div>
        <div class="a4-card">
          <h3 style="border-left-color:#059669;">2. Bảng So sánh Thông số & Delta</h3>
          <table>
            <thead><tr><th>Thông số</th><th>ĐVT</th><th style="text-align:right;">Mục tiêu</th>${dayHeaders}</tr></thead>
            <tbody>${matrixRows}</tbody>
          </table>
        </div>
      </div>
    </div>
    <div class="a4-footer">
      <span>NoteSync Multi-Day Comparison · ${escapeHtml(cmp.project)}</span>
      <span class="tabular-nums">Page 1 / ${totalPages}</span>
    </div>
  </section>`;
}

function renderComparisonSheet2Html(
  cmp: MultiDayComparisonReport,
  croppedMap: Record<string, string>
): string | null {
  const hasSheet2 =
    cmp.visualComparisonStrip.length > 0 ||
    cmp.synthesis.convergedFindings.length > 0 ||
    cmp.synthesis.openIssues.length > 0 ||
    cmp.synthesis.recommendedOptimalParameters.length > 0;
  if (!hasSheet2) return null;

  const stripHtml = cmp.visualComparisonStrip
    .map((grp) => {
      const cards = grp.items
        .map((it) => {
          const src = croppedMap[it.id] || '';
          return `<div class="img-card">
            <div style="font-size:9.5px;font-weight:700;margin-bottom:3px;">${escapeHtml(
              it.dayLabel
            )}</div>
            ${src ? `<img src="${src}" alt="${escapeHtml(it.caption)}" />` : ''}
            <div class="img-cap">${escapeHtml(it.caption)}</div>
          </div>`;
        })
        .join('');
      return `<div style="margin-bottom:8px;">
        <div style="font-size:10.5px;font-weight:700;margin-bottom:4px;">${escapeHtml(
          grp.groupTitle
        )}</div>
        <div class="img-grid" style="grid-template-columns:repeat(${Math.min(
          4,
          Math.max(2, grp.items.length)
        )}, minmax(0, 1fr));">${cards}</div>
      </div>`;
    })
    .join('');

  const converged = cmp.synthesis.convergedFindings
    .map((f) => `<li>${escapeHtml(f)}</li>`)
    .join('');
  const open = cmp.synthesis.openIssues.map((o) => `<li>${escapeHtml(o)}</li>`).join('');
  const optRows = cmp.synthesis.recommendedOptimalParameters
    .map(
      (opt) => `<tr>
        <td><strong>${escapeHtml(opt.name)}</strong></td>
        <td style="text-align:right;font-weight:700;color:#065f46;">${escapeHtml(
          opt.recommendedValue
        )}</td>
        <td style="text-align:center;">${escapeHtml(opt.confidence)}</td>
        <td>${escapeHtml(opt.rationale)}</td>
      </tr>`
    )
    .join('');

  return `<section class="a4-sheet">
    <div>
      <div class="a4-header" style="border-bottom-color:#059669;">
        <div style="font-size:14px;font-weight:700;">${escapeHtml(
          cmp.title
        )} — Visual Strip & Synthesis</div>
      </div>
      <div class="a4-body">
        ${
          stripHtml
            ? `<div class="a4-card"><h3 style="border-left-color:#059669;">3. Đối chiếu Trực quan qua các Ngày</h3>${stripHtml}</div>`
            : ''
        }
        <div class="a4-grid">
          <div class="a4-card" style="grid-column:span 5 / span 5;">
            <h3 style="border-left-color:#059669;">4. Điểm Hội tụ & Tồn đọng</h3>
            <div style="font-size:10px;">
              <strong style="color:#065f46;">Đã ổn định:</strong>
              <ul style="margin:4px 0 8px 16px;padding:0;">${converged || '<li>—</li>'}</ul>
              <strong style="color:#991b1b;">Tồn đọng:</strong>
              <ul style="margin:4px 0 0 16px;padding:0;">${open || '<li>—</li>'}</ul>
            </div>
          </div>
          <div class="a4-card" style="grid-column:span 7 / span 7;">
            <h3 style="border-left-color:#059669;">5. Bộ Thông số Tối ưu Đề xuất</h3>
            <table>
              <thead><tr><th>Thông số</th><th style="text-align:right;">Giá trị tối ưu</th><th style="text-align:center;">Tin cậy</th><th>Cơ sở</th></tr></thead>
              <tbody>${optRows || '<tr><td colspan="4" style="text-align:center;">—</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
    <div class="a4-footer">
      <span>NoteSync Multi-Day Comparison · ${escapeHtml(cmp.project)}</span>
      <span class="tabular-nums">Page 2 / 2</span>
    </div>
  </section>`;
}
