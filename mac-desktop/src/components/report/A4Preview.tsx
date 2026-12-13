import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Crop,
  Download,
  FileCode2,
  Plus,
  Printer,
  Sparkles,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import type {
  DailyTestReport,
  ReportActionPriority,
  ReportIssueStatus,
  ReportParameterStatus,
  ReportTemplateSchema,
  ReportVerdict,
  ReportVisualItem,
  TemplateLayoutRow,
  TemplateSection,
} from '../../types/report';
import { BUILTIN_REPORT_TEMPLATES } from '../../services/templateAnalyzer';
import { renderCroppedImageDataUrl } from '../../utils/imageCropRenderer';
import {
  buildStandaloneA4Html,
  downloadTextFile,
  escapeHtml,
  slugifyFilename,
} from '../../utils/exportReportHtml';

interface A4PreviewProps {
  report: DailyTestReport;
  template: ReportTemplateSchema;
  imageCache: Record<string, string>;
  getImageBase64: (path: string) => Promise<string | null>;
  onChangeReport: (updater: (prev: DailyTestReport) => DailyTestReport) => void;
  onImageClick?: (item: ReportVisualItem) => void;
  onAddPhotoSlot?: () => void;
  onPrintPdf: () => void;
  isPrintView?: boolean;
}

const A4_PX_WIDTH = 1122; // 297mm @ 96dpi
const A4_PX_HEIGHT = 794; // 210mm @ 96dpi

const WrapCell: React.FC<{
  value: string;
  onChange: (next: string) => void;
  className?: string;
  placeholder?: string;
}> = ({ value, onChange, className = '', placeholder }) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };

  useLayoutEffect(() => {
    resize();
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      placeholder={placeholder}
      onInput={resize}
      onChange={(e) => {
        resize();
        onChange(e.target.value);
      }}
      className={`block w-full min-w-0 resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent leading-snug outline-none focus:bg-blue-50/50 ${className}`}
    />
  );
};

const VERDICT_BADGE: Record<ReportVerdict, string> = {
  PASS: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  FAIL: 'bg-rose-100 text-rose-800 border-rose-300',
  PENDING: 'bg-amber-100 text-amber-800 border-amber-300',
};

const PARAM_STATUS_BADGE: Record<ReportParameterStatus, string> = {
  OK: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  WARN: 'bg-amber-50 text-amber-700 border-amber-200',
  NG: 'bg-rose-50 text-rose-700 border-rose-200',
  INFO: 'bg-sky-50 text-sky-700 border-sky-200',
};

const ISSUE_STATUS_BADGE: Record<ReportIssueStatus, string> = {
  RESOLVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  MONITORING: 'bg-amber-50 text-amber-700 border-amber-200',
  OPEN: 'bg-rose-50 text-rose-700 border-rose-200',
};

const PRIORITY_BADGE: Record<ReportActionPriority, string> = {
  HIGH: 'bg-rose-50 text-rose-700 border-rose-200',
  MEDIUM: 'bg-amber-50 text-amber-700 border-amber-200',
  LOW: 'bg-slate-100 text-slate-700 border-slate-200',
};

function estimateRowHeightPx(
  row: TemplateLayoutRow,
  sectionMap: Map<string, TemplateSection>,
  report: DailyTestReport
): number {
  let maxColHeight = 90;
  for (const col of row.columns) {
    const sec = sectionMap.get(col.sectionId);
    if (!sec) continue;
    let h = 60;
    if (sec.kind === 'summary') {
      h = 95 + Math.min(80, report.executiveSummary.highlights.length * 18);
    } else if (sec.kind === 'parameters_table') {
      h = 62 + Math.max(2, report.parameters.length) * 26;
    } else if (sec.kind === 'issues_table') {
      h = 62 + Math.max(1, report.issuesAndAdjustments.length) * 34;
    } else if (sec.kind === 'image_grid' || sec.kind === 'before_after') {
      const imgs = report.visualEvidence.length;
      const cols = sec.imageGridConfig?.columns || 2;
      const rows = Math.max(1, Math.ceil(Math.min(imgs || 2, sec.imageGridConfig?.maxImages || 4) / cols));
      h = 56 + rows * 155;
    } else if (sec.kind === 'next_actions') {
      h = 58 + Math.max(1, report.nextActions.length) * 25;
    } else if (sec.kind === 'custom_table') {
      const custom = report.customSections.find((c) => c.sectionId === sec.id);
      h = 70 + (custom?.rows?.length || 3) * 24;
    }
    if (h > maxColHeight) maxColHeight = h;
  }
  return maxColHeight;
}

function paginateTemplateRows(
  template: ReportTemplateSchema,
  report: DailyTestReport
): TemplateLayoutRow[][] {
  const sectionMap = new Map(template.sections.map((s) => [s.id, s]));
  if (template.pageConfig.maxPagesHint === 1) {
    return [template.layoutRows];
  }

  const PAGE_BODY_BUDGET = 540; // px usable body budget inside 210mm sheet
  const pages: TemplateLayoutRow[][] = [];
  let currentPage: TemplateLayoutRow[] = [];
  let currentHeight = 0;

  for (const row of template.layoutRows) {
    const est = estimateRowHeightPx(row, sectionMap, report);
    if (currentPage.length > 0 && currentHeight + est > PAGE_BODY_BUDGET) {
      pages.push(currentPage);
      currentPage = [row];
      currentHeight = est;
    } else {
      currentPage.push(row);
      currentHeight += est + 10;
    }
  }
  if (currentPage.length > 0) {
    pages.push(currentPage);
  }
  return pages.length > 0 ? pages : [template.layoutRows];
}

function resolveEntryImagePath(report: DailyTestReport, item: ReportVisualItem): string {
  const baseFolder = item.sessionPath || report.sourceSessionPaths[0] || '';
  if (!baseFolder || !item.imageFile) return '';
  const cleanFolder = baseFolder.replace(/\/+$/, '');
  return `${cleanFolder}/${item.imageFile}`;
}

export const A4Preview: React.FC<A4PreviewProps> = ({
  report,
  template = BUILTIN_REPORT_TEMPLATES[0],
  imageCache,
  getImageBase64,
  onChangeReport,
  onImageClick,
  onAddPhotoSlot,
  onPrintPdf,
  isPrintView = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [zoomMode, setZoomMode] = useState<'fit' | '0.75' | '0.9' | '1'>('fit');
  const [containerWidth, setContainerWidth] = useState<number>(900);
  const [croppedMap, setCroppedMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (isPrintView) return;
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setContainerWidth(entry.contentRect.width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isPrintView]);

  // Load raw images & render non-destructive crops whenever report.visualEvidence changes
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next: Record<string, string> = {};
      for (const item of report.visualEvidence) {
        const imgPath = resolveEntryImagePath(report, item);
        if (!imgPath) continue;
        const raw = imageCache[imgPath] || (await getImageBase64(imgPath));
        if (!raw || cancelled) continue;
        try {
          const cropped = await renderCroppedImageDataUrl(raw, item.crop, 1200);
          if (!cancelled) next[item.id] = cropped;
        } catch {
          if (!cancelled) next[item.id] = raw;
        }
      }
      if (!cancelled) {
        setCroppedMap(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [report, imageCache, getImageBase64]);

  const scale = useMemo(() => {
    if (isPrintView) return 1;
    if (zoomMode === 'fit') {
      const avail = Math.max(360, containerWidth - 40);
      return Math.min(1, avail / A4_PX_WIDTH);
    }
    return Number(zoomMode);
  }, [isPrintView, zoomMode, containerWidth]);

  const pages = useMemo(() => paginateTemplateRows(template, report), [template, report]);
  const sectionMap = useMemo(
    () => new Map(template.sections.map((s) => [s.id, s])),
    [template.sections]
  );
  const accent = template.pageConfig.accentColor || '#2563EB';
  const compact = template.pageConfig.maxPagesHint === 1 || template.pageConfig.headerStyle === 'compact';

  const handleExportHtml = async () => {
    // Ensure all visual crops are rendered before HTML serialization
    const renderedMap: Record<string, string> = { ...croppedMap };
    for (const item of report.visualEvidence) {
      if (renderedMap[item.id]) continue;
      const imgPath = resolveEntryImagePath(report, item);
      if (!imgPath) continue;
      const raw = imageCache[imgPath] || (await getImageBase64(imgPath));
      if (raw) {
        renderedMap[item.id] = await renderCroppedImageDataUrl(raw, item.crop, 1200).catch(
          () => raw
        );
      }
    }

    const sheetsHtml = pages.map((rows, pIdx) => {
      const rowsHtml = rows
        .map((row) => {
          const colsHtml = row.columns
            .map((col) => {
              const sec = sectionMap.get(col.sectionId);
              if (!sec) return '';
              return `<div class="a4-card" style="grid-column: span ${col.span} / span ${col.span};">
                <h3>${escapeHtml(sec.title)}</h3>
                ${renderSectionToHtml(sec, report, renderedMap)}
              </div>`;
            })
            .join('');
          return `<div class="a4-grid">${colsHtml}</div>`;
        })
        .join('');

      return `<section class="a4-sheet">
        <div>
          <div class="a4-header">
            <div>
              <div style="font-size:15px;font-weight:700;color:#0f172a;">${escapeHtml(
                report.metadata.reportTitle
              )}</div>
              <div style="font-size:10.5px;color:#475569;margin-top:2px;">
                Project: <strong>${escapeHtml(report.metadata.project)}</strong> · Date: <span class="tabular-nums">${escapeHtml(
                  report.metadata.testDate
                )}</span> · Line/Equip: ${escapeHtml(
                  report.metadata.lineOrEquipment || '—'
                )} · Batch: ${escapeHtml(report.metadata.versionOrBatch || '—')}
              </div>
            </div>
            <div style="text-align:right;">
              <span class="badge badge-${report.metadata.verdict.toLowerCase()}">${escapeHtml(
                report.metadata.verdict
              )}</span>
              ${
                report.metadata.preparedBy
                  ? `<div style="font-size:9.5px;color:#64748b;margin-top:3px;">By ${escapeHtml(
                      report.metadata.preparedBy
                    )}</div>`
                  : ''
              }
            </div>
          </div>
          <div class="a4-body">${rowsHtml}</div>
        </div>
        <div class="a4-footer">
          <span>NoteSync AI Test Report · ${escapeHtml(template.name)}</span>
          <span class="tabular-nums">Updated: ${escapeHtml(
            new Date(report.updatedAt).toLocaleString()
          )} · Page ${pIdx + 1} / ${pages.length}</span>
        </div>
      </section>`;
    });

    const html = buildStandaloneA4Html({
      title: report.metadata.reportTitle,
      accentColor: accent,
      sheetsHtml,
    });
    downloadTextFile(
      `${slugifyFilename(report.metadata.reportTitle)}-${report.metadata.testDate || 'report'}.html`,
      html
    );
  };

  const renderSection = (sec: TemplateSection) => {
    if (sec.kind === 'summary') {
      return (
        <div className="space-y-1.5 text-[11px] leading-snug text-slate-800">
          <div className="grid grid-cols-12 gap-2">
            <div className="col-span-5 rounded border border-slate-200 bg-slate-50 p-1.5">
              <div className="text-[9.5px] font-bold uppercase tracking-wide text-slate-500">
                Mục tiêu (Objective)
              </div>
              {isPrintView ? (
                <p className="mt-0.5 whitespace-pre-wrap">{report.executiveSummary.objective || '—'}</p>
              ) : (
                <textarea
                  value={report.executiveSummary.objective}
                  onChange={(e) =>
                    onChangeReport((prev) => ({
                      ...prev,
                      executiveSummary: { ...prev.executiveSummary, objective: e.target.value },
                    }))
                  }
                  rows={compact ? 2 : 3}
                  className="mt-0.5 w-full resize-none rounded bg-transparent p-0.5 text-[11px] text-slate-800 outline-none hover:bg-white focus:bg-white focus:ring-1 focus:ring-blue-400"
                  placeholder="Nhập mục tiêu thử nghiệm..."
                />
              )}
            </div>
            <div className="col-span-7 rounded border border-slate-200 bg-slate-50 p-1.5">
              <div className="text-[9.5px] font-bold uppercase tracking-wide text-slate-500">
                Kết quả chính & Đánh giá (Key Outcome)
              </div>
              {isPrintView ? (
                <p className="mt-0.5 whitespace-pre-wrap">{report.executiveSummary.keyOutcome || '—'}</p>
              ) : (
                <textarea
                  value={report.executiveSummary.keyOutcome}
                  onChange={(e) =>
                    onChangeReport((prev) => ({
                      ...prev,
                      executiveSummary: { ...prev.executiveSummary, keyOutcome: e.target.value },
                    }))
                  }
                  rows={compact ? 2 : 3}
                  className="mt-0.5 w-full resize-none rounded bg-transparent p-0.5 text-[11px] text-slate-800 outline-none hover:bg-white focus:bg-white focus:ring-1 focus:ring-blue-400"
                  placeholder="Tóm tắt kết quả chính..."
                />
              )}
            </div>
          </div>
          {(report.executiveSummary.highlights.length > 0 || !isPrintView) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {report.executiveSummary.highlights.map((hl, idx) => (
                <div
                  key={idx}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] text-slate-700"
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: accent }} />
                  {isPrintView ? (
                    <span>{hl}</span>
                  ) : (
                    <>
                      <input
                        value={hl}
                        onChange={(e) =>
                          onChangeReport((prev) => ({
                            ...prev,
                            executiveSummary: {
                              ...prev.executiveSummary,
                              highlights: prev.executiveSummary.highlights.map((x, i) =>
                                i === idx ? e.target.value : x
                              ),
                            },
                          }))
                        }
                        className="min-w-[140px] bg-transparent outline-none focus:text-blue-700"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          onChangeReport((prev) => ({
                            ...prev,
                            executiveSummary: {
                              ...prev.executiveSummary,
                              highlights: prev.executiveSummary.highlights.filter((_, i) => i !== idx),
                            },
                          }))
                        }
                        className="text-slate-400 hover:text-rose-600"
                        title="Remove highlight"
                      >
                        ×
                      </button>
                    </>
                  )}
                </div>
              ))}
              {!isPrintView && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeReport((prev) => ({
                      ...prev,
                      executiveSummary: {
                        ...prev.executiveSummary,
                        highlights: [...prev.executiveSummary.highlights, 'Điểm nhấn mới...'],
                      },
                    }))
                  }
                  className="inline-flex items-center gap-0.5 rounded border border-dashed border-slate-300 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 hover:border-blue-400 hover:text-blue-600"
                >
                  <Plus className="h-2.5 w-2.5" /> Highlight
                </button>
              )}
            </div>
          )}
        </div>
      );
    }

    if (sec.kind === 'parameters_table') {
      return (
        <div>
          <table className="tabular-nums w-full border-collapse text-[10.5px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600">
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Thông số
                </th>
                <th className="w-[54px] border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  ĐVT
                </th>
                <th className="w-[84px] border border-slate-300 px-1.5 py-1 text-right font-semibold">
                  Mục tiêu
                </th>
                <th className="w-[84px] border border-slate-300 px-1.5 py-1 text-right font-semibold">
                  Thực tế
                </th>
                <th className="w-[62px] border border-slate-300 px-1.5 py-1 text-center font-semibold">
                  KQ
                </th>
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Ghi chú
                </th>
                {!isPrintView && <th className="w-[24px] border border-slate-300 px-1 py-1" />}
              </tr>
            </thead>
            <tbody>
              {report.parameters.length === 0 ? (
                <tr>
                  <td
                    colSpan={isPrintView ? 6 : 7}
                    className="border border-slate-200 px-2 py-2 text-center text-slate-400"
                  >
                    Chưa có thông số vận hành.
                  </td>
                </tr>
              ) : (
                report.parameters.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/60">
                    <td className="border border-slate-300 px-1.5 py-1 align-top font-medium text-slate-900">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{row.name}</span>
                      ) : (
                        <WrapCell
                          value={row.name}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.map((p) =>
                                p.id === row.id ? { ...p, name: val } : p
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-600">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{row.unit}</span>
                      ) : (
                        <input
                          value={row.unit}
                          onChange={(e) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.map((p) =>
                                p.id === row.id ? { ...p, unit: e.target.value } : p
                              ),
                            }))
                          }
                          className="w-full bg-transparent outline-none focus:bg-blue-50/50"
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-right text-slate-700">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{row.target}</span>
                      ) : (
                        <WrapCell
                          value={row.target}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.map((p) =>
                                p.id === row.id ? { ...p, target: val } : p
                              ),
                            }))
                          }
                          className="text-right"
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-right font-semibold text-slate-900">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{row.actual}</span>
                      ) : (
                        <WrapCell
                          value={row.actual}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.map((p) =>
                                p.id === row.id ? { ...p, actual: val } : p
                              ),
                            }))
                          }
                          className="text-right font-semibold"
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1 py-0.5 text-center">
                      {isPrintView ? (
                        <span
                          className={`inline-block rounded-full border px-1.5 py-0.2 text-[9px] font-bold ${
                            PARAM_STATUS_BADGE[row.status]
                          }`}
                        >
                          {row.status}
                        </span>
                      ) : (
                        <select
                          value={row.status}
                          onChange={(e) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.map((p) =>
                                p.id === row.id
                                  ? { ...p, status: e.target.value as ReportParameterStatus }
                                  : p
                              ),
                            }))
                          }
                          className={`rounded border px-1 py-0.5 text-[9.5px] font-bold outline-none ${
                            PARAM_STATUS_BADGE[row.status]
                          }`}
                        >
                          <option value="OK">OK</option>
                          <option value="WARN">WARN</option>
                          <option value="NG">NG</option>
                          <option value="INFO">INFO</option>
                        </select>
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-600">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{row.note}</span>
                      ) : (
                        <WrapCell
                          value={row.note}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.map((p) =>
                                p.id === row.id ? { ...p, note: val } : p
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    {!isPrintView && (
                      <td className="border border-slate-300 px-1 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            onChangeReport((prev) => ({
                              ...prev,
                              parameters: prev.parameters.filter((p) => p.id !== row.id),
                            }))
                          }
                          className="text-slate-400 hover:text-rose-600"
                          title="Xóa dòng"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {!isPrintView && (
            <button
              type="button"
              onClick={() =>
                onChangeReport((prev) => ({
                  ...prev,
                  parameters: [
                    ...prev.parameters,
                    {
                      id: `p_${Date.now()}`,
                      group: 'General',
                      name: 'Thông số mới',
                      unit: '',
                      target: '',
                      actual: '',
                      status: 'INFO',
                      note: '',
                    },
                  ],
                }))
              }
              className="mt-1.5 inline-flex items-center gap-1 rounded border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600"
            >
              <Plus className="h-3 w-3" /> Thêm thông số
            </button>
          )}
        </div>
      );
    }

    if (sec.kind === 'issues_table') {
      return (
        <div>
          <table className="tabular-nums w-full border-collapse text-[10.5px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600">
                <th className="w-[56px] border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Giờ
                </th>
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Hiện tượng / Vấn đề
                </th>
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Nguyên nhân
                </th>
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Điều chỉnh
                </th>
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Kết quả
                </th>
                <th className="w-[82px] border border-slate-300 px-1.5 py-1 text-center font-semibold">
                  Trạng thái
                </th>
                {!isPrintView && <th className="w-[24px] border border-slate-300 px-1 py-1" />}
              </tr>
            </thead>
            <tbody>
              {report.issuesAndAdjustments.length === 0 ? (
                <tr>
                  <td
                    colSpan={isPrintView ? 6 : 7}
                    className="border border-slate-200 px-2 py-2 text-center text-slate-400"
                  >
                    Không ghi nhận sự cố / điều chỉnh bất thường.
                  </td>
                </tr>
              ) : (
                report.issuesAndAdjustments.map((iss) => (
                  <tr key={iss.id} className="hover:bg-slate-50/60">
                    <td className="border border-slate-300 px-1.5 py-1 text-slate-600">
                      {isPrintView ? (
                        iss.timestamp
                      ) : (
                        <input
                          value={iss.timestamp}
                          onChange={(e) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.map((x) =>
                                x.id === iss.id ? { ...x, timestamp: e.target.value } : x
                              ),
                            }))
                          }
                          className="w-full bg-transparent outline-none"
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top font-medium text-slate-900">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{iss.symptom}</span>
                      ) : (
                        <WrapCell
                          value={iss.symptom}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.map((x) =>
                                x.id === iss.id ? { ...x, symptom: val } : x
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-700">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{iss.rootCause}</span>
                      ) : (
                        <WrapCell
                          value={iss.rootCause}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.map((x) =>
                                x.id === iss.id ? { ...x, rootCause: val } : x
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-800">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{iss.adjustment}</span>
                      ) : (
                        <WrapCell
                          value={iss.adjustment}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.map((x) =>
                                x.id === iss.id ? { ...x, adjustment: val } : x
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-700">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{iss.result}</span>
                      ) : (
                        <WrapCell
                          value={iss.result}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.map((x) =>
                                x.id === iss.id ? { ...x, result: val } : x
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1 py-0.5 text-center">
                      {isPrintView ? (
                        <span
                          className={`inline-block rounded-full border px-1.5 py-0.2 text-[9px] font-bold ${
                            ISSUE_STATUS_BADGE[iss.status]
                          }`}
                        >
                          {iss.status}
                        </span>
                      ) : (
                        <select
                          value={iss.status}
                          onChange={(e) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.map((x) =>
                                x.id === iss.id
                                  ? { ...x, status: e.target.value as ReportIssueStatus }
                                  : x
                              ),
                            }))
                          }
                          className={`rounded border px-1 py-0.5 text-[9px] font-bold outline-none ${
                            ISSUE_STATUS_BADGE[iss.status]
                          }`}
                        >
                          <option value="RESOLVED">RESOLVED</option>
                          <option value="MONITORING">MONITORING</option>
                          <option value="OPEN">OPEN</option>
                        </select>
                      )}
                    </td>
                    {!isPrintView && (
                      <td className="border border-slate-300 px-1 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            onChangeReport((prev) => ({
                              ...prev,
                              issuesAndAdjustments: prev.issuesAndAdjustments.filter(
                                (x) => x.id !== iss.id
                              ),
                            }))
                          }
                          className="text-slate-400 hover:text-rose-600"
                          title="Xóa dòng"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {!isPrintView && (
            <button
              type="button"
              onClick={() =>
                onChangeReport((prev) => ({
                  ...prev,
                  issuesAndAdjustments: [
                    ...prev.issuesAndAdjustments,
                    {
                      id: `iss_${Date.now()}`,
                      timestamp: '',
                      symptom: 'Mô tả vấn đề...',
                      rootCause: '',
                      adjustment: '',
                      result: '',
                      status: 'OPEN',
                    },
                  ],
                }))
              }
              className="mt-1.5 inline-flex items-center gap-1 rounded border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600"
            >
              <Plus className="h-3 w-3" /> Thêm vấn đề / điều chỉnh
            </button>
          )}
        </div>
      );
    }

    if (sec.kind === 'image_grid' || sec.kind === 'before_after') {
      const cols = sec.imageGridConfig?.columns || 2;
      const maxImgs = sec.imageGridConfig?.maxImages || 6;
      const items = report.visualEvidence.slice(0, maxImgs);
      const gridColsClass =
        cols === 3 ? 'grid-cols-3' : cols === 4 ? 'grid-cols-4' : cols === 1 ? 'grid-cols-1' : 'grid-cols-2';

      return (
        <div>
          {items.length === 0 ? (
            <div className="rounded border border-dashed border-slate-300 bg-slate-50 px-3 py-5 text-center text-[11px] text-slate-400">
              Chưa có hình ảnh trong báo cáo.
            </div>
          ) : (
            <div className={`grid ${gridColsClass} gap-2`}>
              {items.map((item) => {
                const src = croppedMap[item.id];
                return (
                  <figure
                    key={item.id}
                    className="break-inside-avoid rounded border border-slate-200 bg-slate-50 p-1.5"
                  >
                    <div
                      onClick={() => !isPrintView && onImageClick?.(item)}
                      className={`group relative flex h-[132px] w-full items-center justify-center overflow-hidden rounded border border-slate-200 bg-white ${
                        !isPrintView ? 'cursor-pointer hover:border-blue-400' : ''
                      }`}
                      title={isPrintView ? undefined : 'Click để chỉnh crop, xoay hoặc đổi ảnh'}
                    >
                      {src ? (
                        <img
                          src={src}
                          alt={item.caption}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <span className="text-[10px] text-slate-400">Đang tải ảnh...</span>
                      )}
                      {!isPrintView && (
                        <>
                          <span
                            className={`absolute left-1.5 top-1.5 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-semibold shadow-sm ${
                              item.crop.source === 'ai'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-blue-100 text-blue-800'
                            }`}
                          >
                            {item.crop.source === 'ai' ? (
                              <>
                                <Sparkles className="h-2.5 w-2.5" /> AI Crop
                              </>
                            ) : (
                              <>
                                <Crop className="h-2.5 w-2.5" /> Manual
                              </>
                            )}
                          </span>
                          {sec.kind === 'before_after' && item.role && (
                            <span className="absolute right-1.5 top-1.5 rounded bg-slate-800/80 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                              {item.role}
                            </span>
                          )}
                          <span className="absolute bottom-1.5 right-1.5 hidden items-center gap-1 rounded bg-white/95 px-2 py-0.5 text-[9.5px] font-semibold text-slate-800 shadow group-hover:inline-flex">
                            <Crop className="h-3 w-3 text-blue-600" /> Chỉnh Crop
                          </span>
                        </>
                      )}
                    </div>
                    <figcaption className="mt-1 flex items-start justify-between gap-1">
                      {isPrintView ? (
                        <span className="text-[9.5px] leading-tight text-slate-700">
                          {item.caption}
                        </span>
                      ) : (
                        <>
                          <WrapCell
                            value={item.caption}
                            onChange={(val) =>
                              onChangeReport((prev) => ({
                                ...prev,
                                visualEvidence: prev.visualEvidence.map((v) =>
                                  v.id === item.id ? { ...v, caption: val } : v
                                ),
                              }))
                            }
                            className="text-[9.5px] text-slate-700 focus:bg-white focus:ring-1 focus:ring-blue-400"
                            placeholder="Caption ảnh..."
                          />
                          <button
                            type="button"
                            onClick={() =>
                              onChangeReport((prev) => ({
                                ...prev,
                                visualEvidence: prev.visualEvidence.filter((v) => v.id !== item.id),
                              }))
                            }
                            className="shrink-0 text-slate-400 hover:text-rose-600"
                            title="Gỡ ảnh khỏi báo cáo"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          )}
          {!isPrintView && onAddPhotoSlot && (
            <button
              type="button"
              onClick={onAddPhotoSlot}
              className="mt-1.5 inline-flex items-center gap-1 rounded border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600"
            >
              <Plus className="h-3 w-3" /> Chọn thêm ảnh từ Session
            </button>
          )}
        </div>
      );
    }

    if (sec.kind === 'next_actions') {
      return (
        <div>
          <table className="tabular-nums w-full border-collapse text-[10.5px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600">
                <th className="w-[68px] border border-slate-300 px-1.5 py-1 text-center font-semibold">
                  Ưu tiên
                </th>
                <th className="border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Hành động tiếp theo
                </th>
                <th className="w-[120px] border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Phụ trách (PIC)
                </th>
                <th className="w-[96px] border border-slate-300 px-1.5 py-1 text-left font-semibold">
                  Hạn (Due)
                </th>
                {!isPrintView && <th className="w-[24px] border border-slate-300 px-1 py-1" />}
              </tr>
            </thead>
            <tbody>
              {report.nextActions.length === 0 ? (
                <tr>
                  <td
                    colSpan={isPrintView ? 4 : 5}
                    className="border border-slate-200 px-2 py-2 text-center text-slate-400"
                  >
                    Chưa có hành động tiếp theo.
                  </td>
                </tr>
              ) : (
                report.nextActions.map((act) => (
                  <tr key={act.id} className="hover:bg-slate-50/60">
                    <td className="border border-slate-300 px-1 py-0.5 text-center">
                      {isPrintView ? (
                        <span
                          className={`inline-block rounded-full border px-1.5 py-0.2 text-[9px] font-bold ${
                            PRIORITY_BADGE[act.priority]
                          }`}
                        >
                          {act.priority}
                        </span>
                      ) : (
                        <select
                          value={act.priority}
                          onChange={(e) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              nextActions: prev.nextActions.map((a) =>
                                a.id === act.id
                                  ? { ...a, priority: e.target.value as ReportActionPriority }
                                  : a
                              ),
                            }))
                          }
                          className={`rounded border px-1 py-0.5 text-[9px] font-bold outline-none ${
                            PRIORITY_BADGE[act.priority]
                          }`}
                        >
                          <option value="HIGH">HIGH</option>
                          <option value="MEDIUM">MEDIUM</option>
                          <option value="LOW">LOW</option>
                        </select>
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-900">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{act.action}</span>
                      ) : (
                        <WrapCell
                          value={act.action}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              nextActions: prev.nextActions.map((a) =>
                                a.id === act.id ? { ...a, action: val } : a
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 align-top text-slate-700">
                      {isPrintView ? (
                        <span className="whitespace-pre-wrap break-words">{act.owner}</span>
                      ) : (
                        <WrapCell
                          value={act.owner}
                          onChange={(val) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              nextActions: prev.nextActions.map((a) =>
                                a.id === act.id ? { ...a, owner: val } : a
                              ),
                            }))
                          }
                        />
                      )}
                    </td>
                    <td className="border border-slate-300 px-1.5 py-1 text-slate-700">
                      {isPrintView ? (
                        act.dueDate
                      ) : (
                        <input
                          value={act.dueDate}
                          onChange={(e) =>
                            onChangeReport((prev) => ({
                              ...prev,
                              nextActions: prev.nextActions.map((a) =>
                                a.id === act.id ? { ...a, dueDate: e.target.value } : a
                              ),
                            }))
                          }
                          className="w-full bg-transparent outline-none"
                        />
                      )}
                    </td>
                    {!isPrintView && (
                      <td className="border border-slate-300 px-1 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            onChangeReport((prev) => ({
                              ...prev,
                              nextActions: prev.nextActions.filter((a) => a.id !== act.id),
                            }))
                          }
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {!isPrintView && (
            <button
              type="button"
              onClick={() =>
                onChangeReport((prev) => ({
                  ...prev,
                  nextActions: [
                    ...prev.nextActions,
                    {
                      id: `act_${Date.now()}`,
                      action: 'Công việc tiếp theo...',
                      owner: '',
                      dueDate: '',
                      priority: 'MEDIUM',
                    },
                  ],
                }))
              }
              className="mt-1.5 inline-flex items-center gap-1 rounded border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600"
            >
              <Plus className="h-3 w-3" /> Thêm Next Action
            </button>
          )}
        </div>
      );
    }

    // custom_table, key_value, or narrative fallback
    const matchedCustom =
      report.customSections.find((c) => c.sectionId === sec.id) ||
      report.customSections[0];
    if (matchedCustom?.rows && matchedCustom.rows.length > 0) {
      return (
        <table className="tabular-nums w-full border-collapse text-[10.5px]">
          <tbody>
            {matchedCustom.rows.map((r, rIdx) => (
              <tr key={rIdx}>
                {r.map((cell, cIdx) =>
                  rIdx === 0 ? (
                    <th
                      key={cIdx}
                      className="border border-slate-300 bg-slate-50 px-1.5 py-1 text-left font-semibold text-slate-700"
                    >
                      {cell}
                    </th>
                  ) : (
                    <td key={cIdx} className="border border-slate-300 px-1.5 py-1 text-slate-800">
                      {cell}
                    </td>
                  )
                )}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }

    if (sec.tableColumns && sec.tableColumns.length > 0) {
      return (
        <table className="tabular-nums w-full border-collapse text-[10.5px]">
          <thead>
            <tr className="bg-slate-50">
              {sec.tableColumns.map((col) => (
                <th
                  key={col.key}
                  className="border border-slate-300 px-1.5 py-1 text-left font-semibold text-slate-700"
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td
                colSpan={sec.tableColumns.length}
                className="border border-slate-200 px-2 py-2 text-center text-slate-400"
              >
                {matchedCustom?.narrative || 'Dữ liệu mục tùy chỉnh từ template.'}
              </td>
            </tr>
          </tbody>
        </table>
      );
    }

    return (
      <div className="rounded border border-slate-200 bg-slate-50 p-2 text-[10.5px] text-slate-700">
        {matchedCustom?.narrative ||
          matchedCustom?.bullets?.join(' • ') ||
          sec.description ||
          'Mục nội dung bổ sung.'}
      </div>
    );
  };

  const sheetsContent = pages.map((rows, pageIdx) => (
    <div
      key={pageIdx}
      style={
        isPrintView
          ? undefined
          : {
              width: `${A4_PX_WIDTH}px`,
              minHeight: `${A4_PX_HEIGHT}px`,
            }
      }
      className={`font-report a4-sheet-page flex flex-col justify-between rounded-md border border-slate-200 bg-white p-5 text-slate-900 shadow-sm ${
        isPrintView ? '' : 'mx-auto mb-5'
      }`}
    >
      <div>
        {/* Running Header on every A4 sheet */}
        <header
          style={{ borderBottomColor: accent }}
          className="mb-3 flex items-start justify-between gap-4 border-b-2 pb-2"
        >
          <div className="min-w-0 flex-1">
            {isPrintView ? (
              <h1 className="text-[16px] font-bold tracking-tight text-slate-950">
                {report.metadata.reportTitle}
              </h1>
            ) : (
              <input
                value={report.metadata.reportTitle}
                onChange={(e) =>
                  onChangeReport((prev) => ({
                    ...prev,
                    metadata: { ...prev.metadata, reportTitle: e.target.value },
                  }))
                }
                className="w-full rounded bg-transparent text-[16px] font-bold tracking-tight text-slate-950 outline-none hover:bg-slate-50 focus:bg-blue-50/40"
              />
            )}
            <div className="tabular-nums mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-slate-600">
              <span>
                Project:{' '}
                {isPrintView ? (
                  <strong className="text-slate-900">{report.metadata.project}</strong>
                ) : (
                  <input
                    value={report.metadata.project}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        metadata: { ...prev.metadata, project: e.target.value },
                      }))
                    }
                    className="w-[120px] rounded bg-slate-50 px-1 font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-blue-400"
                  />
                )}
              </span>
              <span>
                Date:{' '}
                {isPrintView ? (
                  <strong className="text-slate-900">{report.metadata.testDate}</strong>
                ) : (
                  <input
                    value={report.metadata.testDate}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        metadata: { ...prev.metadata, testDate: e.target.value },
                      }))
                    }
                    className="w-[86px] rounded bg-slate-50 px-1 font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-blue-400"
                  />
                )}
              </span>
              <span>
                Line/Equip:{' '}
                {isPrintView ? (
                  <strong className="text-slate-900">{report.metadata.lineOrEquipment}</strong>
                ) : (
                  <input
                    value={report.metadata.lineOrEquipment}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        metadata: { ...prev.metadata, lineOrEquipment: e.target.value },
                      }))
                    }
                    className="w-[140px] rounded bg-slate-50 px-1 font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-blue-400"
                  />
                )}
              </span>
              <span>
                Batch/Ver:{' '}
                {isPrintView ? (
                  <strong className="text-slate-900">{report.metadata.versionOrBatch}</strong>
                ) : (
                  <input
                    value={report.metadata.versionOrBatch}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        metadata: { ...prev.metadata, versionOrBatch: e.target.value },
                      }))
                    }
                    className="w-[100px] rounded bg-slate-50 px-1 font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-blue-400"
                  />
                )}
              </span>
              <span>
                By:{' '}
                {isPrintView ? (
                  <strong className="text-slate-900">{report.metadata.preparedBy}</strong>
                ) : (
                  <input
                    value={report.metadata.preparedBy}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        metadata: { ...prev.metadata, preparedBy: e.target.value },
                      }))
                    }
                    className="w-[100px] rounded bg-slate-50 px-1 font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-blue-400"
                  />
                )}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-1">
            {isPrintView ? (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                  VERDICT_BADGE[report.metadata.verdict]
                }`}
              >
                {report.metadata.verdict}
              </span>
            ) : (
              <select
                value={report.metadata.verdict}
                onChange={(e) =>
                  onChangeReport((prev) => ({
                    ...prev,
                    metadata: { ...prev.metadata, verdict: e.target.value as ReportVerdict },
                  }))
                }
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold outline-none ${
                  VERDICT_BADGE[report.metadata.verdict]
                }`}
              >
                <option value="PASS">PASS</option>
                <option value="FAIL">FAIL</option>
                <option value="PENDING">PENDING</option>
              </select>
            )}
            {report.metadata.verdictNote && (
              <span className="max-w-[260px] truncate text-[9.5px] text-slate-500">
                {report.metadata.verdictNote}
              </span>
            )}
          </div>
        </header>

        {/* 12-Column Template-Driven Body */}
        <div className="space-y-2.5">
          {rows.map((row) => (
            <div key={row.id} className="grid grid-cols-12 items-start gap-2.5">
              {row.columns.map((col) => {
                const sec = sectionMap.get(col.sectionId);
                if (!sec) return null;
                return (
                  <div
                    key={col.sectionId}
                    style={{ gridColumn: `span ${col.span} / span ${col.span}` }}
                    className="break-inside-avoid rounded-md border border-slate-200 bg-white p-2.5"
                  >
                    <h3
                      style={{ borderLeftColor: accent }}
                      className="mb-1.5 border-l-[3px] pl-2 text-[11px] font-bold uppercase tracking-wide text-slate-800"
                    >
                      {sec.title}
                    </h3>
                    {renderSection(sec)}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* Running Footer */}
      <footer className="tabular-nums mt-3 flex items-center justify-between border-t border-slate-200 pt-1.5 text-[9.5px] text-slate-500">
        <span>
          NoteSync Technical Report · Form: {template.name}
        </span>
        <span>
          Updated {new Date(report.updatedAt).toLocaleString()} · Page {pageIdx + 1} / {pages.length}
        </span>
      </footer>
    </div>
  ));

  if (isPrintView) {
    return <div className="print-a4-landscape">{sheetsContent}</div>;
  }

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col bg-slate-100">
      {/* Preview Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2 text-slate-600">
          <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
            A4 Landscape (297 × 210 mm) · {pages.length} trang
          </span>
          <span className="hidden text-[11px] text-slate-500 sm:inline">
            Click trực tiếp vào chữ/ô bảng để sửa, click ảnh để chỉnh crop
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5">
            <ZoomIn className="h-3.5 w-3.5 text-slate-500" />
            <select
              value={zoomMode}
              onChange={(e) => setZoomMode(e.target.value as typeof zoomMode)}
              className="bg-transparent text-[11px] font-medium text-slate-700 outline-none"
            >
              <option value="fit">Auto Fit ({Math.round(scale * 100)}%)</option>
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
            <FileCode2 className="h-3.5 w-3.5 text-blue-600" />
            HTML
          </button>

          <button
            type="button"
            onClick={onPrintPdf}
            className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
          >
            <Printer className="h-3.5 w-3.5" />
            <Download className="h-3 w-3" />
            Export PDF (A4)
          </button>
        </div>
      </div>

      {/* Scaled A4 Pages Viewport */}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <div
          style={{
            width: `${A4_PX_WIDTH * scale}px`,
            margin: '0 auto',
          }}
        >
          <div
            style={{
              width: `${A4_PX_WIDTH}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            {sheetsContent}
          </div>
        </div>
      </div>
    </div>
  );
};

function renderSectionToHtml(
  sec: TemplateSection,
  report: DailyTestReport,
  croppedMap: Record<string, string>
): string {
  if (sec.kind === 'summary') {
    const highlights = report.executiveSummary.highlights
      .map((h) => `<li>${escapeHtml(h)}</li>`)
      .join('');
    return `
      <div style="display:grid;grid-template-columns:5fr 7fr;gap:8px;font-size:10.5px;">
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:4px;padding:6px;">
          <div style="font-size:9px;font-weight:700;color:#64748b;text-transform:uppercase;">Mục tiêu</div>
          <div style="margin-top:2px;white-space:pre-wrap;">${escapeHtml(
            report.executiveSummary.objective || '—'
          )}</div>
        </div>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:4px;padding:6px;">
          <div style="font-size:9px;font-weight:700;color:#64748b;text-transform:uppercase;">Kết quả chính</div>
          <div style="margin-top:2px;white-space:pre-wrap;">${escapeHtml(
            report.executiveSummary.keyOutcome || '—'
          )}</div>
        </div>
      </div>
      ${
        highlights
          ? `<ul style="margin:6px 0 0 16px;padding:0;font-size:10px;color:#334155;">${highlights}</ul>`
          : ''
      }
    `;
  }

  if (sec.kind === 'parameters_table') {
    const rows = report.parameters
      .map(
        (p) => `<tr>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${escapeHtml(p.unit)}</td>
          <td style="text-align:right;">${escapeHtml(p.target)}</td>
          <td style="text-align:right;font-weight:700;">${escapeHtml(p.actual)}</td>
          <td style="text-align:center;"><span class="badge badge-${p.status.toLowerCase()}">${escapeHtml(
            p.status
          )}</span></td>
          <td>${escapeHtml(p.note)}</td>
        </tr>`
      )
      .join('');
    return `<table>
      <thead><tr><th>Thông số</th><th>ĐVT</th><th style="text-align:right;">Mục tiêu</th><th style="text-align:right;">Thực tế</th><th style="text-align:center;">KQ</th><th>Ghi chú</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:#94a3b8;">—</td></tr>'}</tbody>
    </table>`;
  }

  if (sec.kind === 'issues_table') {
    const rows = report.issuesAndAdjustments
      .map(
        (iss) => `<tr>
          <td>${escapeHtml(iss.timestamp)}</td>
          <td><strong>${escapeHtml(iss.symptom)}</strong></td>
          <td>${escapeHtml(iss.rootCause)}</td>
          <td>${escapeHtml(iss.adjustment)}</td>
          <td>${escapeHtml(iss.result)}</td>
          <td style="text-align:center;"><span class="badge badge-${iss.status.toLowerCase()}">${escapeHtml(
            iss.status
          )}</span></td>
        </tr>`
      )
      .join('');
    return `<table>
      <thead><tr><th>Giờ</th><th>Hiện tượng</th><th>Nguyên nhân</th><th>Điều chỉnh</th><th>Kết quả</th><th style="text-align:center;">Trạng thái</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:#94a3b8;">Không ghi nhận sự cố.</td></tr>'}</tbody>
    </table>`;
  }

  if (sec.kind === 'image_grid' || sec.kind === 'before_after') {
    const cols = sec.imageGridConfig?.columns || 2;
    const maxImgs = sec.imageGridConfig?.maxImages || 6;
    const items = report.visualEvidence.slice(0, maxImgs);
    const cards = items
      .map((item) => {
        const src = croppedMap[item.id] || '';
        return `<div class="img-card">
          ${src ? `<img src="${src}" alt="${escapeHtml(item.caption)}" />` : ''}
          <div class="img-cap">${escapeHtml(item.caption)}</div>
        </div>`;
      })
      .join('');
    return `<div class="img-grid" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr));">${
      cards || '<div style="color:#94a3b8;font-size:10px;">Không có ảnh.</div>'
    }</div>`;
  }

  if (sec.kind === 'next_actions') {
    const rows = report.nextActions
      .map(
        (a) => `<tr>
          <td style="text-align:center;"><strong>${escapeHtml(a.priority)}</strong></td>
          <td>${escapeHtml(a.action)}</td>
          <td>${escapeHtml(a.owner)}</td>
          <td>${escapeHtml(a.dueDate)}</td>
        </tr>`
      )
      .join('');
    return `<table>
      <thead><tr><th style="text-align:center;">Ưu tiên</th><th>Hành động</th><th>Phụ trách</th><th>Hạn</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" style="text-align:center;color:#94a3b8;">—</td></tr>'}</tbody>
    </table>`;
  }

  return `<div style="font-size:10.5px;color:#475569;">${escapeHtml(sec.description || '—')}</div>`;
}
