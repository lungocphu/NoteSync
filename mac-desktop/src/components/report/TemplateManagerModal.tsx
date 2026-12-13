import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  FileUp,
  LayoutTemplate,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ReportTemplateSchema,
  TemplateSection,
  TemplateSectionKind,
} from '../../types/report';
import {
  analyzeCustomTemplateFile,
  BUILTIN_REPORT_TEMPLATES,
} from '../../services/templateAnalyzer';
import { removeCustomTemplate, upsertCustomTemplate } from '../../services/reportStorage';

interface TemplateManagerModalProps {
  watchFolder: string | null;
  activeTemplateId: string;
  customTemplates: ReportTemplateSchema[];
  onChangeCustomTemplates: (list: ReportTemplateSchema[]) => void;
  onSelectTemplate: (templateId: string) => void;
  onClose: () => void;
}

const ACCENT_PRESETS = [
  '#2563EB',
  '#059669',
  '#D97706',
  '#0F766E',
  '#7C3AED',
  '#DC2626',
] as const;

const SECTION_KIND_OPTIONS: Array<{ value: TemplateSectionKind; label: string }> = [
  { value: 'summary', label: 'Executive Summary' },
  { value: 'parameters_table', label: 'Parameters Table' },
  { value: 'issues_table', label: 'Issues & Adjustments' },
  { value: 'image_grid', label: 'Photo Grid' },
  { value: 'before_after', label: 'Before / After Photos' },
  { value: 'custom_table', label: 'Custom Table' },
  { value: 'key_value', label: 'Key-Value Specs' },
  { value: 'narrative', label: 'Narrative Notes' },
  { value: 'next_actions', label: 'Next Actions' },
];

const WireframeThumbnail: React.FC<{ template: ReportTemplateSchema; compact?: boolean }> = ({
  template,
  compact = false,
}) => {
  const secMap = useMemo(
    () => new Map(template.sections.map((s) => [s.id, s])),
    [template.sections]
  );
  const accent = template.pageConfig.accentColor || '#2563EB';

  return (
    <div
      className={`aspect-[297/210] w-full overflow-hidden rounded-lg border border-slate-200 bg-white ${
        compact ? 'p-2' : 'p-3.5 shadow-sm'
      } flex flex-col justify-between`}
    >
      <div>
        {/* Wireframe Header */}
        <div
          style={{ borderBottomColor: accent }}
          className={`flex items-center justify-between border-b-2 ${
            compact ? 'mb-1.5 pb-1' : 'mb-2.5 pb-1.5'
          }`}
        >
          <div className="space-y-0.5">
            <div
              className={`rounded bg-slate-800 ${compact ? 'h-1.5 w-24' : 'h-2.5 w-48'}`}
            />
            {!compact && (
              <div className="h-1.5 w-32 rounded bg-slate-300" />
            )}
          </div>
          <div
            style={{ backgroundColor: accent }}
            className={`rounded-full opacity-85 ${compact ? 'h-2 w-7' : 'h-3.5 w-12'}`}
          />
        </div>

        {/* 12-Col Grid Rows */}
        <div className={compact ? 'space-y-1' : 'space-y-2'}>
          {template.layoutRows.map((row) => (
            <div key={row.id} className="grid grid-cols-12 gap-1.5">
              {row.columns.map((col, idx) => {
                const sec = secMap.get(col.sectionId);
                return (
                  <div
                    key={`${row.id}_${col.sectionId}_${idx}`}
                    style={{ gridColumn: `span ${col.span} / span ${col.span}` }}
                    className={`rounded border border-slate-200 bg-slate-50 ${
                      compact ? 'p-1' : 'p-2'
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <span
                        style={{ backgroundColor: accent }}
                        className="inline-block h-2 w-0.5 shrink-0 rounded"
                      />
                      <span
                        className={`truncate font-bold text-slate-700 ${
                          compact ? 'text-[7px]' : 'text-[10px]'
                        }`}
                      >
                        {sec?.title || col.sectionId}
                      </span>
                    </div>
                    {!compact && (
                      <div className="mt-1.5 space-y-1">
                        {sec?.kind === 'image_grid' || sec?.kind === 'before_after' ? (
                          <div className="grid grid-cols-2 gap-1">
                            <div className="h-8 rounded border border-dashed border-slate-300 bg-white" />
                            <div className="h-8 rounded border border-dashed border-slate-300 bg-white" />
                          </div>
                        ) : sec?.kind === 'parameters_table' ||
                          sec?.kind === 'issues_table' ||
                          sec?.kind === 'custom_table' ? (
                          <div className="space-y-0.5">
                            <div className="h-2.5 w-full rounded bg-slate-200" />
                            <div className="h-2 w-full rounded bg-white" />
                            <div className="h-2 w-5/6 rounded bg-white" />
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <div className="h-2 w-full rounded bg-slate-200" />
                            <div className="h-2 w-3/4 rounded bg-slate-200" />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* Wireframe Footer */}
      <div className="mt-1 flex items-center justify-between border-t border-slate-100 pt-1">
        <div className="h-1 w-16 rounded bg-slate-200" />
        <div className="h-1 w-10 rounded bg-slate-200" />
      </div>
    </div>
  );
};

export const TemplateManagerModal: React.FC<TemplateManagerModalProps> = ({
  watchFolder,
  activeTemplateId,
  customTemplates,
  onChangeCustomTemplates,
  onSelectTemplate,
  onClose,
}) => {
  const [tab, setTab] = useState<'library' | 'import'>('library');
  const [analyzing, setAnalyzing] = useState(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [draftTemplate, setDraftTemplate] = useState<ReportTemplateSchema | null>(null);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const allTemplates = useMemo(
    () => [...BUILTIN_REPORT_TEMPLATES, ...customTemplates],
    [customTemplates]
  );

  const handleAnalyzeFile = async (file: File) => {
    setAnalyzing(true);
    setErrorMsg(null);
    setProgressMsg(`Đang phân tích file "${file.name}"...`);
    try {
      const schema = await analyzeCustomTemplateFile(file, setProgressMsg);
      setDraftTemplate(schema);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
      setProgressMsg(null);
    }
  };

  const handleDuplicateToEditor = (tpl: ReportTemplateSchema) => {
    const cloned: ReportTemplateSchema = {
      ...JSON.parse(JSON.stringify(tpl)),
      id: `tpl_${Date.now()}`,
      name: `${tpl.name} (Copy)`,
      isBuiltIn: false,
      category: 'custom',
      updatedAt: new Date().toISOString(),
    };
    setDraftTemplate(cloned);
    setTab('import');
    setErrorMsg(null);
  };

  const handleEditCustom = (tpl: ReportTemplateSchema) => {
    setDraftTemplate(JSON.parse(JSON.stringify(tpl)) as ReportTemplateSchema);
    setTab('import');
    setErrorMsg(null);
  };

  const handleDeleteCustom = async (tplId: string) => {
    const next = await removeCustomTemplate(watchFolder, tplId);
    onChangeCustomTemplates(next);
  };

  const handleSaveDraft = async (applyImmediately: boolean) => {
    if (!draftTemplate) return;
    setSaving(true);
    try {
      const next = await upsertCustomTemplate(watchFolder, draftTemplate);
      onChangeCustomTemplates(next);
      if (applyImmediately) {
        onSelectTemplate(draftTemplate.id);
        onClose();
      } else {
        setDraftTemplate(null);
        setTab('library');
      }
    } finally {
      setSaving(false);
    }
  };

  const updateSection = (secId: string, patch: Partial<TemplateSection>) => {
    if (!draftTemplate) return;
    setDraftTemplate({
      ...draftTemplate,
      sections: draftTemplate.sections.map((s) => (s.id === secId ? { ...s, ...patch } : s)),
    });
  };

  const updateSectionSpan = (secId: string, nextSpan: number) => {
    if (!draftTemplate) return;
    const clamped = Math.max(3, Math.min(12, nextSpan));
    setDraftTemplate({
      ...draftTemplate,
      layoutRows: draftTemplate.layoutRows.map((row) => ({
        ...row,
        columns: row.columns.map((col) =>
          col.sectionId === secId ? { ...col, span: clamped } : col
        ),
      })),
    });
  };

  const getSectionSpan = (secId: string): number => {
    if (!draftTemplate) return 12;
    for (const row of draftTemplate.layoutRows) {
      const found = row.columns.find((c) => c.sectionId === secId);
      if (found) return found.span;
    }
    return 12;
  };

  const moveSection = (index: number, delta: -1 | 1) => {
    if (!draftTemplate) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= draftTemplate.sections.length) return;
    const nextSections = [...draftTemplate.sections];
    const [moved] = nextSections.splice(index, 1);
    nextSections.splice(targetIdx, 0, moved);

    // Rebuild sequential rows preserving spans
    const nextRows = nextSections.map((sec, idx) => ({
      id: `row_${idx + 1}`,
      columns: [{ span: getSectionSpan(sec.id), sectionId: sec.id }],
    }));

    setDraftTemplate({
      ...draftTemplate,
      sections: nextSections,
      layoutRows: nextRows,
    });
  };

  const addNewSection = () => {
    if (!draftTemplate) return;
    const id = `sec_${Date.now().toString(36)}`;
    const newSec: TemplateSection = {
      id,
      title: 'Mục nội dung mới',
      kind: 'custom_table',
      required: false,
    };
    setDraftTemplate({
      ...draftTemplate,
      sections: [...draftTemplate.sections, newSec],
      layoutRows: [
        ...draftTemplate.layoutRows,
        { id: `row_${id}`, columns: [{ span: 12, sectionId: id }] },
      ],
    });
  };

  const removeSection = (secId: string) => {
    if (!draftTemplate || draftTemplate.sections.length <= 1) return;
    const nextSections = draftTemplate.sections.filter((s) => s.id !== secId);
    const nextRows = draftTemplate.layoutRows
      .map((r) => ({
        ...r,
        columns: r.columns.filter((c) => c.sectionId !== secId),
      }))
      .filter((r) => r.columns.length > 0);
    setDraftTemplate({
      ...draftTemplate,
      sections: nextSections,
      layoutRows: nextRows,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
      <div className="flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
              <LayoutTemplate className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Report Template Engine & Custom Form Analyzer
              </h3>
              <p className="text-[11px] text-slate-500">
                Chọn mẫu A4 ngang chuẩn hoặc upload form (.pdf, .docx, .xlsx, .html, ảnh) để AI
                chuyển đổi thành Template JSON tái sử dụng
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-slate-200/70 p-0.5">
              <button
                type="button"
                onClick={() => setTab('library')}
                className={`rounded-md px-3 py-1 text-xs font-semibold ${
                  tab === 'library' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Template Library ({allTemplates.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('import')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-xs font-semibold ${
                  tab === 'import' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600'
                }`}
              >
                <FileUp className="h-3.5 w-3.5" /> Import & Analyze Form
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {tab === 'library' ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {allTemplates.map((tpl) => {
                const isSelected = tpl.id === activeTemplateId;
                return (
                  <div
                    key={tpl.id}
                    className={`flex flex-col justify-between rounded-xl border bg-white p-3.5 shadow-sm transition ${
                      isSelected ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200'
                    }`}
                  >
                    <div>
                      <div className="mb-2 flex items-start justify-between gap-2">
                        <div>
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              tpl.isBuiltIn
                                ? 'bg-slate-100 text-slate-700'
                                : 'bg-blue-50 text-blue-700'
                            }`}
                          >
                            {tpl.isBuiltIn ? 'Built-in' : 'Custom Library'}
                          </span>
                          <h4 className="mt-1 text-xs font-bold text-slate-900">{tpl.name}</h4>
                        </div>
                        <span className="tabular-nums text-[10.5px] font-medium text-slate-500">
                          {tpl.sections.length} mục
                        </span>
                      </div>

                      <WireframeThumbnail template={tpl} compact />

                      <p className="mt-2 line-clamp-2 text-[11px] leading-snug text-slate-600">
                        {tpl.description}
                      </p>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-1.5 border-t border-slate-100 pt-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectTemplate(tpl.id);
                          onClose();
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                          isSelected
                            ? 'bg-blue-50 text-blue-700'
                            : 'bg-blue-600 text-white hover:bg-blue-700'
                        }`}
                      >
                        <Check className="h-3 w-3" />
                        {isSelected ? 'Đang dùng' : 'Áp dụng Form'}
                      </button>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDuplicateToEditor(tpl)}
                          className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50"
                          title="Nhân bản để chỉnh sửa thành mẫu riêng"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        {!tpl.isBuiltIn && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleEditCustom(tpl)}
                              className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50"
                              title="Chỉnh sửa Template"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteCustom(tpl.id)}
                              className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                              title="Xóa Template"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col bg-slate-50">
            {/* Upload Dropzone */}
            <div className="border-b border-slate-200 bg-white px-4 py-3">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleAnalyzeFile(file);
                }}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-dashed px-4 py-3 transition ${
                  isDragging ? 'border-blue-500 bg-blue-50/60' : 'border-slate-300 bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
                    {analyzing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                  </div>
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      {analyzing
                        ? progressMsg || 'Đang phân tích cấu trúc...'
                        : 'Kéo thả hoặc chọn file biểu mẫu báo cáo của bạn'}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Hỗ trợ: <span className="font-semibold">.pdf, .docx, .xlsx, .html</span> và
                      ảnh chụp form <span className="font-semibold">.png / .jpg</span>
                    </div>
                  </div>
                </div>

                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.docx,.xlsx,.xls,.csv,.html,.htm,.png,.jpg,.jpeg,.webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleAnalyzeFile(file);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Chọn File & Phân tích AI
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div className="mt-2 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>

            {/* Wireframe Preview + Lightweight Structure Editor */}
            {draftTemplate ? (
              <div className="flex min-h-0 flex-1">
                {/* Left: Live Wireframe Preview */}
                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wide text-slate-600">
                      Xem trước Wireframe (A4 Landscape 12-Column Grid)
                    </span>
                    {draftTemplate.sourceFileMeta && (
                      <span className="rounded bg-slate-200 px-2 py-0.5 text-[10.5px] font-medium text-slate-700">
                        Nguồn: {draftTemplate.sourceFileMeta.fileName}
                      </span>
                    )}
                  </div>
                  <WireframeThumbnail template={draftTemplate} />
                </div>

                {/* Right: Structure Editor */}
                <aside className="flex w-[370px] shrink-0 flex-col border-l border-slate-200 bg-white">
                  <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-800">
                        Tên Template
                      </label>
                      <input
                        value={draftTemplate.name}
                        onChange={(e) =>
                          setDraftTemplate({ ...draftTemplate, name: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-blue-500"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-800">
                        Mô tả ngắn
                      </label>
                      <textarea
                        rows={2}
                        value={draftTemplate.description}
                        onChange={(e) =>
                          setDraftTemplate({ ...draftTemplate, description: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs outline-none focus:border-blue-500"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-bold text-slate-700">
                          Màu nhấn (Accent)
                        </label>
                        <div className="flex items-center gap-1.5">
                          {ACCENT_PRESETS.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              onClick={() =>
                                setDraftTemplate({
                                  ...draftTemplate,
                                  pageConfig: { ...draftTemplate.pageConfig, accentColor: hex },
                                })
                              }
                              style={{ backgroundColor: hex }}
                              className={`h-5 w-5 rounded-full border-2 ${
                                draftTemplate.pageConfig.accentColor === hex
                                  ? 'border-slate-900 scale-110'
                                  : 'border-white'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-bold text-slate-700">
                          Header Style
                        </label>
                        <select
                          value={draftTemplate.pageConfig.headerStyle}
                          onChange={(e) =>
                            setDraftTemplate({
                              ...draftTemplate,
                              pageConfig: {
                                ...draftTemplate.pageConfig,
                                headerStyle: e.target.value as 'compact' | 'banner' | 'minimal',
                              },
                            })
                          }
                          className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs outline-none"
                        >
                          <option value="banner">Banner</option>
                          <option value="compact">Compact (1-Page)</option>
                          <option value="minimal">Minimal</option>
                        </select>
                      </div>
                    </div>

                    <div className="border-t border-slate-100 pt-2">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-800">
                          Cấu trúc các mục ({draftTemplate.sections.length})
                        </span>
                        <button
                          type="button"
                          onClick={addNewSection}
                          className="inline-flex items-center gap-1 rounded border border-dashed border-slate-300 px-2 py-0.5 text-[10.5px] font-semibold text-blue-700 hover:border-blue-400"
                        >
                          <Plus className="h-3 w-3" /> Thêm mục
                        </button>
                      </div>

                      <div className="space-y-2">
                        {draftTemplate.sections.map((sec, idx) => (
                          <div
                            key={sec.id}
                            className="rounded-lg border border-slate-200 bg-slate-50 p-2"
                          >
                            <div className="flex items-center gap-1">
                              <input
                                value={sec.title}
                                onChange={(e) =>
                                  updateSection(sec.id, { title: e.target.value })
                                }
                                className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold outline-none focus:border-blue-500"
                              />
                              <button
                                type="button"
                                onClick={() => moveSection(idx, -1)}
                                className="rounded p-1 text-slate-500 hover:bg-white"
                                title="Lên"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveSection(idx, 1)}
                                className="rounded p-1 text-slate-500 hover:bg-white"
                                title="Xuống"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeSection(sec.id)}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="Xóa mục"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                            <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                              <select
                                value={sec.kind}
                                onChange={(e) =>
                                  updateSection(sec.id, {
                                    kind: e.target.value as TemplateSectionKind,
                                  })
                                }
                                className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none"
                              >
                                {SECTION_KIND_OPTIONS.map((k) => (
                                  <option key={k.value} value={k.value}>
                                    {k.label}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={getSectionSpan(sec.id)}
                                onChange={(e) =>
                                  updateSectionSpan(sec.id, Number(e.target.value))
                                }
                                className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none"
                              >
                                <option value={12}>Full Width (12/12)</option>
                                <option value={7}>Wide (7/12)</option>
                                <option value={6}>Half (6/12)</option>
                                <option value={5}>Side (5/12)</option>
                                <option value={4}>1/3 Width (4/12)</option>
                              </select>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveDraft(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      Lưu vào Library
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveDraft(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Check className="h-3.5 w-3.5" /> Lưu & Áp dụng ngay
                    </button>
                  </div>
                </aside>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-8 text-center">
                <div className="max-w-md text-xs text-slate-500">
                  Chọn một file biểu mẫu ở trên để AI nhận diện cấu trúc cột, bảng thông số, vùng
                  ảnh và tạo wireframe có thể tùy chỉnh. Hoặc bấm nút <strong>Copy</strong> trên bất
                  kỳ mẫu nào ở tab <strong>Template Library</strong> để nhân bản & chỉnh sửa.
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
