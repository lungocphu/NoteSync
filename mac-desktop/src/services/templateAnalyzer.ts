import * as mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import type { SessionDetail } from '../types';
import {
  type ReportTemplateSchema,
  ReportTemplateSchemaZod,
  type TemplateLayoutRow,
  type TemplateSection,
} from '../types/report';
import { type AIInputPart, callStructuredAI, downscaleDataUrlForAI } from './aiClient';

export const BUILTIN_REPORT_TEMPLATES: ReportTemplateSchema[] = [
  {
    id: 'daily_trial_line',
    name: 'Daily Trial / Line Test Report',
    category: 'daily_trial',
    isBuiltIn: true,
    description:
      'Bố cục chuẩn sản xuất/chạy thử: Tóm tắt mục tiêu, Bảng thông số máy + Ảnh hiện trường song song, Bảng vấn đề & điều chỉnh, Next Actions.',
    matchKeywords: [
      'line',
      'trial',
      'run',
      'bơm',
      'pump',
      'nhiệt độ',
      'áp suất',
      'bar',
      'rpm',
      'tank',
      'máy',
      'ca',
      'vận hành',
      'brix',
      'speed',
    ],
    pageConfig: {
      size: 'A4',
      orientation: 'landscape',
      marginMm: 10,
      accentColor: '#2563EB',
      headerStyle: 'banner',
      showPageNumbers: true,
      maxPagesHint: 0,
    },
    headerFields: [
      'project',
      'testDate',
      'lineOrEquipment',
      'versionOrBatch',
      'preparedBy',
      'verdict',
    ],
    layoutRows: [
      {
        id: 'row_summary',
        columns: [{ span: 12, sectionId: 'sec_summary' }],
      },
      {
        id: 'row_params_photos',
        columns: [
          { span: 7, sectionId: 'sec_parameters' },
          { span: 5, sectionId: 'sec_visuals' },
        ],
      },
      {
        id: 'row_issues',
        columns: [{ span: 12, sectionId: 'sec_issues' }],
      },
      {
        id: 'row_actions',
        columns: [{ span: 12, sectionId: 'sec_actions' }],
      },
    ],
    sections: [
      {
        id: 'sec_summary',
        title: '1. Tóm tắt Mục tiêu & Kết quả (Executive Summary)',
        kind: 'summary',
        required: true,
      },
      {
        id: 'sec_parameters',
        title: '2. Thông số Vận hành (Operating Parameters)',
        kind: 'parameters_table',
        required: true,
        tableColumns: [
          { key: 'name', label: 'Thông số', widthPct: 30, numeric: false },
          { key: 'unit', label: 'ĐVT', widthPct: 10, numeric: false },
          { key: 'target', label: 'Mục tiêu', widthPct: 18, numeric: true },
          { key: 'actual', label: 'Thực tế', widthPct: 18, numeric: true },
          { key: 'status', label: 'Đánh giá', widthPct: 12, numeric: false },
          { key: 'note', label: 'Ghi chú', widthPct: 12, numeric: false },
        ],
      },
      {
        id: 'sec_visuals',
        title: '3. Hình ảnh Hiện trường & Mẫu',
        kind: 'image_grid',
        required: false,
        imageGridConfig: { columns: 2, defaultAspect: '4:3', maxImages: 4 },
      },
      {
        id: 'sec_issues',
        title: '4. Vấn đề phát sinh & Điều chỉnh (Issues & Adjustments)',
        kind: 'issues_table',
        required: true,
        tableColumns: [
          { key: 'timestamp', label: 'Giờ', widthPct: 9, numeric: true },
          { key: 'symptom', label: 'Hiện tượng / Vấn đề', widthPct: 24, numeric: false },
          { key: 'rootCause', label: 'Nguyên nhân', widthPct: 20, numeric: false },
          { key: 'adjustment', label: 'Điều chỉnh', widthPct: 22, numeric: false },
          { key: 'result', label: 'Kết quả', widthPct: 15, numeric: false },
          { key: 'status', label: 'Trạng thái', widthPct: 10, numeric: false },
        ],
      },
      {
        id: 'sec_actions',
        title: '5. Hành động tiếp theo (Next Actions)',
        kind: 'next_actions',
        required: true,
      },
    ],
  },
  {
    id: 'lab_formulation',
    name: 'Lab Formulation / Sample Evaluation',
    category: 'lab_formulation',
    isBuiltIn: true,
    description:
      'Dành cho R&D / Lab: Tập trung công thức, tỷ lệ thành phần, chỉ tiêu hóa lý, cảm quan & dải ảnh so sánh mẫu.',
    matchKeywords: [
      'lab',
      'formulation',
      'công thức',
      'recipe',
      'tỷ lệ',
      '%',
      'mẫu',
      'sample',
      'cảm quan',
      'sensory',
      'ph',
      'độ nhớt',
      'viscosity',
      'màu',
      'vị',
    ],
    pageConfig: {
      size: 'A4',
      orientation: 'landscape',
      marginMm: 10,
      accentColor: '#059669',
      headerStyle: 'banner',
      showPageNumbers: true,
      maxPagesHint: 0,
    },
    headerFields: [
      'project',
      'testDate',
      'versionOrBatch',
      'lineOrEquipment',
      'preparedBy',
      'verdict',
    ],
    layoutRows: [
      {
        id: 'row_summary',
        columns: [{ span: 12, sectionId: 'sec_summary' }],
      },
      {
        id: 'row_params_custom',
        columns: [
          { span: 7, sectionId: 'sec_parameters' },
          { span: 5, sectionId: 'sec_sensory' },
        ],
      },
      {
        id: 'row_samples',
        columns: [{ span: 12, sectionId: 'sec_visuals' }],
      },
      {
        id: 'row_issues_actions',
        columns: [
          { span: 7, sectionId: 'sec_issues' },
          { span: 5, sectionId: 'sec_actions' },
        ],
      },
    ],
    sections: [
      {
        id: 'sec_summary',
        title: '1. Mục tiêu Thử nghiệm & Kết luận Mẫu',
        kind: 'summary',
        required: true,
      },
      {
        id: 'sec_parameters',
        title: '2. Thành phần / Chỉ tiêu Đo lường (Formulation & Lab Specs)',
        kind: 'parameters_table',
        required: true,
      },
      {
        id: 'sec_sensory',
        title: '3. Đánh giá Cảm quan & Đặc tính Mẫu',
        kind: 'custom_table',
        required: false,
      },
      {
        id: 'sec_visuals',
        title: '4. Ảnh So sánh Các Mẫu Thử (Sample Gallery)',
        kind: 'image_grid',
        required: false,
        imageGridConfig: { columns: 3, defaultAspect: '1:1', maxImages: 6 },
      },
      {
        id: 'sec_issues',
        title: '5. Ghi nhận Sai lệch & Tinh chỉnh Công thức',
        kind: 'issues_table',
        required: false,
      },
      {
        id: 'sec_actions',
        title: '6. Đề xuất Thử nghiệm Tiếp theo',
        kind: 'next_actions',
        required: true,
      },
    ],
  },
  {
    id: 'troubleshooting_defect',
    name: 'Troubleshooting / Defect Analysis',
    category: 'troubleshooting',
    isBuiltIn: true,
    description:
      'Phân tích sự cố & lỗi: Tập trung chuỗi Hiện tượng → Nguyên nhân → Điều chỉnh → Kết quả kèm ảnh Before / After.',
    matchKeywords: [
      'lỗi',
      'sự cố',
      'defect',
      'ng',
      'fail',
      'troubleshoot',
      'hỏng',
      'rò rỉ',
      'nứt',
      'bọt',
      'cháy',
      'khắc phục',
      'nguyên nhân',
      'before',
      'after',
      'fix',
    ],
    pageConfig: {
      size: 'A4',
      orientation: 'landscape',
      marginMm: 10,
      accentColor: '#D97706',
      headerStyle: 'banner',
      showPageNumbers: true,
      maxPagesHint: 0,
    },
    headerFields: [
      'project',
      'testDate',
      'lineOrEquipment',
      'versionOrBatch',
      'preparedBy',
      'verdict',
    ],
    layoutRows: [
      {
        id: 'row_summary',
        columns: [{ span: 12, sectionId: 'sec_summary' }],
      },
      {
        id: 'row_issues_main',
        columns: [{ span: 12, sectionId: 'sec_issues' }],
      },
      {
        id: 'row_before_after_params',
        columns: [
          { span: 6, sectionId: 'sec_before_after' },
          { span: 6, sectionId: 'sec_parameters' },
        ],
      },
      {
        id: 'row_actions',
        columns: [{ span: 12, sectionId: 'sec_actions' }],
      },
    ],
    sections: [
      {
        id: 'sec_summary',
        title: '1. Tóm tắt Sự cố & Trạng thái Xử lý',
        kind: 'summary',
        required: true,
      },
      {
        id: 'sec_issues',
        title: '2. Phân tích Lỗi: Hiện tượng → Nguyên nhân → Điều chỉnh → Kết quả',
        kind: 'issues_table',
        required: true,
      },
      {
        id: 'sec_before_after',
        title: '3. Hình ảnh Đối chiếu (Before / After)',
        kind: 'before_after',
        required: false,
        imageGridConfig: { columns: 2, defaultAspect: '4:3', maxImages: 4 },
      },
      {
        id: 'sec_parameters',
        title: '4. Thông số Liên quan Trước & Sau Điều chỉnh',
        kind: 'parameters_table',
        required: false,
      },
      {
        id: 'sec_actions',
        title: '5. Hành động Phòng ngừa & Theo dõi',
        kind: 'next_actions',
        required: true,
      },
    ],
  },
  {
    id: 'executive_one_pager',
    name: 'Summary / Executive One-Pager',
    category: 'executive_one_pager',
    isBuiltIn: true,
    description:
      'Báo cáo tổng hợp cô đọng vừa khít 1 trang A4 ngang cho họp nhanh / gửi quản lý.',
    matchKeywords: ['summary', 'one-pager', 'tổng hợp', 'executive', 'review', 'weekly', 'brief'],
    pageConfig: {
      size: 'A4',
      orientation: 'landscape',
      marginMm: 9,
      accentColor: '#0F766E',
      headerStyle: 'compact',
      showPageNumbers: true,
      maxPagesHint: 1,
    },
    headerFields: ['project', 'testDate', 'lineOrEquipment', 'verdict'],
    layoutRows: [
      {
        id: 'row_top',
        columns: [
          { span: 5, sectionId: 'sec_summary' },
          { span: 7, sectionId: 'sec_parameters' },
        ],
      },
      {
        id: 'row_mid',
        columns: [
          { span: 7, sectionId: 'sec_issues' },
          { span: 5, sectionId: 'sec_visuals' },
        ],
      },
      {
        id: 'row_bottom',
        columns: [{ span: 12, sectionId: 'sec_actions' }],
      },
    ],
    sections: [
      {
        id: 'sec_summary',
        title: 'Tóm tắt Điều hành (Executive Brief)',
        kind: 'summary',
        required: true,
      },
      {
        id: 'sec_parameters',
        title: 'Chỉ số Chính (Key KPIs & Parameters)',
        kind: 'parameters_table',
        required: true,
      },
      {
        id: 'sec_issues',
        title: 'Điểm nghẽn & Điều chỉnh chính',
        kind: 'issues_table',
        required: false,
      },
      {
        id: 'sec_visuals',
        title: 'Ảnh minh họa tiêu biểu',
        kind: 'image_grid',
        required: false,
        imageGridConfig: { columns: 2, defaultAspect: '16:9', maxImages: 2 },
      },
      {
        id: 'sec_actions',
        title: 'Quyết định & Việc cần làm ngay',
        kind: 'next_actions',
        required: true,
      },
    ],
  },
];

export function resolveTemplateById(
  templateId: string,
  customTemplates: ReportTemplateSchema[] = []
): ReportTemplateSchema {
  return (
    customTemplates.find((t) => t.id === templateId) ||
    BUILTIN_REPORT_TEMPLATES.find((t) => t.id === templateId) ||
    BUILTIN_REPORT_TEMPLATES[0]
  );
}

export function getAllTemplates(customTemplates: ReportTemplateSchema[] = []): ReportTemplateSchema[] {
  return [...BUILTIN_REPORT_TEMPLATES, ...customTemplates];
}

export function heuristicSelectTemplate(
  session: SessionDetail,
  templates: ReportTemplateSchema[] = BUILTIN_REPORT_TEMPLATES
): { templateId: string; reason: string } {
  const corpus = [
    session.title,
    session.topic || '',
    ...(session.tags || []),
    ...session.entries.map((e) => `${e.content || ''} ${e.caption || ''} ${e.title || ''}`),
  ]
    .join(' ')
    .toLowerCase();

  let best = templates[0] || BUILTIN_REPORT_TEMPLATES[0];
  let bestScore = -1;

  for (const tpl of templates) {
    let score = 0;
    for (const kw of tpl.matchKeywords || []) {
      if (corpus.includes(kw.toLowerCase())) score += 2;
    }
    if (tpl.id === 'executive_one_pager' && session.entries.length <= 4) {
      score += 1;
    }
    if (tpl.id === 'daily_trial_line' && session.entries.some((e) => e.type === 'table_note')) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = tpl;
    }
  }

  return {
    templateId: best.id,
    reason: `Tự động chọn "${best.name}" dựa trên từ khóa và cấu trúc bảng/ảnh trong ghi chú.`,
  };
}

function normalizeAnalyzedTemplate(
  raw: ReportTemplateSchema,
  fileName: string,
  fileType: string
): ReportTemplateSchema {
  const validIds = new Set(raw.sections.map((s) => s.id));
  const cleanedRows: TemplateLayoutRow[] = [];

  for (const row of raw.layoutRows) {
    const cols = row.columns.filter((c) => validIds.has(c.sectionId));
    if (cols.length === 0) continue;
    const total = cols.reduce((sum, c) => sum + c.span, 0);
    if (total !== 12 && cols.length > 0) {
      const scaled = cols.map((c) => ({
        ...c,
        span: Math.max(2, Math.round((c.span / total) * 12)),
      }));
      const diff = 12 - scaled.reduce((s, c) => s + c.span, 0);
      scaled[0].span = Math.max(2, scaled[0].span + diff);
      cleanedRows.push({ id: row.id, columns: scaled });
    } else {
      cleanedRows.push({ id: row.id, columns: cols });
    }
  }

  // Ensure every section appears in at least one layout row
  const placedIds = new Set(cleanedRows.flatMap((r) => r.columns.map((c) => c.sectionId)));
  const finalSections: TemplateSection[] = raw.sections.map((s) => ({
    ...s,
    id: s.id.trim() || `sec_${Math.random().toString(36).slice(2, 7)}`,
  }));

  for (const sec of finalSections) {
    if (!placedIds.has(sec.id)) {
      cleanedRows.push({
        id: `row_${sec.id}`,
        columns: [{ span: 12, sectionId: sec.id }],
      });
    }
  }

  return {
    ...raw,
    id: raw.id.startsWith('tpl_') ? raw.id : `tpl_${Date.now()}`,
    isBuiltIn: false,
    category: 'custom',
    updatedAt: new Date().toISOString(),
    layoutRows:
      cleanedRows.length > 0
        ? cleanedRows
        : finalSections.map((s, idx) => ({
            id: `row_${idx + 1}`,
            columns: [{ span: 12, sectionId: s.id }],
          })),
    sections: finalSections,
    sourceFileMeta: {
      fileName,
      fileType,
      importedAt: new Date().toISOString(),
    },
  };
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error(`Failed to read file ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read file ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const TEMPLATE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    category: {
      type: 'string',
      enum: ['daily_trial', 'lab_formulation', 'troubleshooting', 'executive_one_pager', 'custom'],
    },
    description: { type: 'string' },
    matchKeywords: { type: 'array', items: { type: 'string' } },
    pageConfig: {
      type: 'object',
      properties: {
        size: { type: 'string', enum: ['A4'] },
        orientation: { type: 'string', enum: ['landscape'] },
        marginMm: { type: 'number' },
        accentColor: { type: 'string' },
        headerStyle: { type: 'string', enum: ['compact', 'banner', 'minimal'] },
        showPageNumbers: { type: 'boolean' },
        maxPagesHint: { type: 'number' },
      },
      required: ['size', 'orientation', 'accentColor', 'headerStyle'],
    },
    headerFields: {
      type: 'array',
      items: {
        type: 'string',
        enum: [
          'project',
          'testDate',
          'lineOrEquipment',
          'versionOrBatch',
          'preparedBy',
          'verdict',
        ],
      },
    },
    layoutRows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          columns: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                span: { type: 'number' },
                sectionId: { type: 'string' },
              },
              required: ['span', 'sectionId'],
            },
          },
        },
        required: ['id', 'columns'],
      },
    },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          kind: {
            type: 'string',
            enum: [
              'summary',
              'parameters_table',
              'issues_table',
              'image_grid',
              'before_after',
              'key_value',
              'narrative',
              'custom_table',
              'next_actions',
            ],
          },
          required: { type: 'boolean' },
          description: { type: 'string' },
          tableColumns: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                key: { type: 'string' },
                label: { type: 'string' },
                widthPct: { type: 'number' },
                numeric: { type: 'boolean' },
              },
              required: ['key', 'label'],
            },
          },
          imageGridConfig: {
            type: 'object',
            properties: {
              columns: { type: 'number' },
              defaultAspect: { type: 'string', enum: ['free', '16:9', '4:3', '1:1'] },
              maxImages: { type: 'number' },
            },
          },
        },
        required: ['id', 'title', 'kind'],
      },
    },
  },
  required: ['id', 'name', 'pageConfig', 'layoutRows', 'sections'],
};

const AnalyzedTemplateZod = z.object({
  id: z.string().default(() => `tpl_${Date.now()}`),
  name: z.string().min(1),
  category: z
    .enum(['daily_trial', 'lab_formulation', 'troubleshooting', 'executive_one_pager', 'custom'])
    .default('custom'),
  description: z.string().default('Imported custom A4 landscape template'),
  matchKeywords: z.array(z.string()).default([]),
  pageConfig: z
    .object({
      size: z.literal('A4').default('A4'),
      orientation: z.literal('landscape').default('landscape'),
      marginMm: z.number().min(5).max(25).default(10),
      accentColor: z.string().default('#2563EB'),
      headerStyle: z.enum(['compact', 'banner', 'minimal']).default('banner'),
      showPageNumbers: z.boolean().default(true),
      maxPagesHint: z.number().min(0).max(10).default(0),
    })
    .default({
      size: 'A4',
      orientation: 'landscape',
      marginMm: 10,
      accentColor: '#2563EB',
      headerStyle: 'banner',
      showPageNumbers: true,
      maxPagesHint: 0,
    }),
  headerFields: z
    .array(
      z.enum([
        'project',
        'testDate',
        'lineOrEquipment',
        'versionOrBatch',
        'preparedBy',
        'verdict',
      ])
    )
    .default(['project', 'testDate', 'lineOrEquipment', 'versionOrBatch', 'preparedBy', 'verdict']),
  layoutRows: z.array(
    z.object({
      id: z.string(),
      columns: z.array(
        z.object({
          span: z.number().min(1).max(12),
          sectionId: z.string(),
        })
      ),
    })
  ),
  sections: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.enum([
        'summary',
        'parameters_table',
        'issues_table',
        'image_grid',
        'before_after',
        'key_value',
        'narrative',
        'custom_table',
        'next_actions',
      ]),
      required: z.boolean().default(true),
      description: z.string().optional(),
      tableColumns: z
        .array(
          z.object({
            key: z.string(),
            label: z.string(),
            widthPct: z.number().min(5).max(80).default(20),
            numeric: z.boolean().default(false),
          })
        )
        .optional(),
      imageGridConfig: z
        .object({
          columns: z.number().min(1).max(4).default(2),
          defaultAspect: z.enum(['free', '16:9', '4:3', '1:1']).default('4:3'),
          maxImages: z.number().min(1).max(12).default(4),
        })
        .optional(),
    })
  ),
});

export async function analyzeCustomTemplateFile(
  file: File,
  onProgress?: (msg: string) => void
): Promise<ReportTemplateSchema> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const parts: AIInputPart[] = [];

  onProgress?.(`Đang đọc cấu trúc file "${file.name}"...`);

  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    const dataUrl = await fileToDataUrl(file);
    const downscaled = await downscaleDataUrlForAI(dataUrl, 1600, 0.85);
    parts.push({
      type: 'text',
      text: `Analyze this scanned/screenshot report form ("${file.name}") and convert its layout, sections, table columns, and image slots into an A4 Landscape Reusable Template JSON.`,
    });
    parts.push({
      type: 'image',
      base64: downscaled.base64,
      mimeType: downscaled.mimeType,
    });
  } else if (ext === 'pdf') {
    const base64 = await fileToBase64(file);
    parts.push({
      type: 'text',
      text: `Analyze this PDF report template ("${file.name}") and convert its sections, table columns, photo areas, header/footer, and column layout into an A4 Landscape Reusable Template JSON.`,
    });
    parts.push({
      type: 'document',
      base64,
      mimeType: 'application/pdf',
    });
  } else if (ext === 'docx') {
    const buf = await file.arrayBuffer();
    const res = await mammoth.convertToHtml({ arrayBuffer: buf });
    const htmlExcerpt = res.value.slice(0, 24000);
    parts.push({
      type: 'text',
      text: `Analyze this DOCX report template extracted as HTML ("${file.name}") and convert its sections, tables, column headers, and photo placeholders into an A4 Landscape Reusable Template JSON.\n\nHTML STRUCTURE:\n${htmlExcerpt}`,
    });
  } else if (['xlsx', 'xls', 'csv'].includes(ext)) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheetSummaries = wb.SheetNames.slice(0, 3).map((sheetName) => {
      const ws = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: '' }).slice(0, 45);
      const merges = ws['!merges'] || [];
      return `Sheet "${sheetName}" (merges: ${merges.length}):\n${rows
        .map((r, idx) => `R${idx + 1}: ${r.slice(0, 14).join(' | ')}`)
        .join('\n')}`;
    });
    parts.push({
      type: 'text',
      text: `Analyze this Excel/CSV report template ("${file.name}") and convert its header fields, table blocks, column headers, and section arrangement into an A4 Landscape Reusable Template JSON.\n\n${sheetSummaries.join('\n\n')}`,
    });
  } else if (['html', 'htm'].includes(ext)) {
    const rawHtml = await file.text();
    const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
    doc.querySelectorAll('script, style, svg').forEach((el) => el.remove());
    const cleanHtml = (doc.body?.innerHTML || rawHtml).slice(0, 24000);
    parts.push({
      type: 'text',
      text: `Analyze this HTML report template ("${file.name}") and convert its sections, grid layout, table columns, and image regions into an A4 Landscape Reusable Template JSON.\n\nHTML:\n${cleanHtml}`,
    });
  } else {
    throw new Error(
      `Định dạng ".${ext}" chưa được hỗ trợ. Hỗ trợ: .pdf, .docx, .xlsx, .xls, .csv, .html, .png, .jpg, .webp`
    );
  }

  onProgress?.('AI đang phân tích bố cục thành Template JSON...');

  const systemPrompt = `You are a Senior Document Systems Architect. Convert an uploaded engineering/QC/lab report form into a structured A4 Landscape Reusable Template JSON.
Rules:
1. Map the document into a 12-column grid (layoutRows). Each row's columns MUST have spans summing to 12 (e.g., [12], [7,5], [6,6], [4,4,4]).
2. Map sections to the closest semantic "kind":
   - "summary": executive summary / objectives / conclusion
   - "parameters_table": operating / lab / recipe / KPI measurements table
   - "issues_table": problems, defects, root causes, adjustments
   - "image_grid": photo gallery / visual inspection / sample photos
   - "before_after": before/after photo comparison
   - "custom_table": specialized checklist, sensory evaluation, or extra table
   - "key_value": metadata/specs box
   - "narrative": freeform notes/observations
   - "next_actions": action items / follow-up plan
3. Preserve original column header labels in tableColumns when tables are present.
4. Keep accentColor crisp & light-theme friendly (e.g., #2563EB, #059669, #D97706, #0F766E). Never use #000000.
5. Output valid JSON matching the schema.`;

  const parsed = await callStructuredAI({
    systemPrompt,
    parts,
    jsonSchema: TEMPLATE_JSON_SCHEMA,
    zodSchema: AnalyzedTemplateZod,
    temperature: 0.15,
  });

  const baseNormalized = normalizeAnalyzedTemplate(
    {
      ...parsed,
      isBuiltIn: false,
    },
    file.name,
    ext || 'unknown'
  );

  // Final validation against full ReportTemplateSchemaZod
  const checked = ReportTemplateSchemaZod.parse(baseNormalized);
  return checked;
}
