import { z } from 'zod';
import type { SessionDetail } from '../types';
import {
  type ControlPanelGuide,
  type CropAspectPreset,
  type DailyTestReport,
  DailyTestReportSchema,
  type MultiDayComparisonReport,
  MultiDayComparisonReportSchema,
  type PanelReadingRegion,
  type ReportTemplateSchema,
  type ReportVisualItem,
} from '../types/report';
import {
  type AIInputPart,
  callStructuredAI,
  downscaleDataUrlForAI,
  loadAIConfig,
} from './aiClient';
import { clampCropBox, DEFAULT_FULL_CROP_BOX } from '../utils/imageCropRenderer';
import { renderAnnotatedPanelReference } from '../utils/panelGuideRenderer';
import {
  BUILTIN_REPORT_TEMPLATES,
  heuristicSelectTemplate,
} from './templateAnalyzer';
import { getDesktopAuthorName } from './driveSyncDesktop';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function getLanguageDirective(): string {
  const lang = loadAIConfig().reportLanguage;
  if (lang === 'en') {
    return 'Write all report prose, titles, summaries, captions, and recommendations in crisp, professional technical English.';
  }
  if (lang === 'bilingual') {
    return 'Write primary technical descriptions in Vietnamese with concise English engineering terms in parentheses where helpful (e.g., "Độ nhớt (Viscosity)").';
  }
  return 'Write all report summaries, descriptions, captions, and recommendations in clear, concise technical Vietnamese (preserve standard engineering units and terms).';
}

function formatSessionLogsForPrompt(session: SessionDetail): string {
  const lines: string[] = [
    `SESSION_ID: ${session.session_id}`,
    `TITLE: ${session.title}`,
    `PROJECT/TOPIC: ${session.topic || 'General'}`,
    `CREATED_AT: ${session.created_at}`,
    `TAGS: ${(session.tags || []).join(', ') || 'None'}`,
    `ENTRIES (${session.entries.length}):`,
  ];

  for (const entry of session.entries) {
    const author = entry.author ? ` | author=${entry.author}` : '';
    if (entry.type === 'text_note') {
      lines.push(`- [${entry.timestamp}] TEXT (id=${entry.id}${author}): ${entry.content || ''}`);
    } else if (entry.type === 'table_note') {
      const tableText = (entry.rows || [])
        .map((r) => `  | ${r.join(' | ')} |`)
        .join('\n');
      lines.push(
        `- [${entry.timestamp}] TABLE "${entry.title || 'Table'}" (id=${entry.id}${author}):\n${tableText}`
      );
    } else if (entry.type === 'image_note') {
      lines.push(
        `- [${entry.timestamp}] PHOTO (id=${entry.id}, file=${entry.image_file || ''}${author}): caption="${entry.caption || ''}"`
      );
    } else if (entry.type === 'video_note') {
      lines.push(
        `- [${entry.timestamp}] VIDEO (id=${entry.id}${author}): caption="${entry.caption || ''}"`
      );
    }
  }
  return lines.join('\n');
}

// ============================================================================
// Resilient Zod Coercion Helpers (for local/small models like gemma4:e4b)
// ============================================================================

function coerceToString(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return fallback;
  }
}

const looseString = (fallback = '') =>
  z.preprocess((v) => coerceToString(v, fallback), z.string()).default(fallback);

const looseNullableString = () =>
  z
    .preprocess((v) => {
      if (v === null || v === undefined) return null;
      return coerceToString(v, '');
    }, z.string().nullable())
    .default(null);

const looseNumber = (fallback = 0) =>
  z
    .preprocess((v) => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && v.trim()) {
        const parsed = Number(v.trim());
        if (Number.isFinite(parsed)) return parsed;
      }
      return fallback;
    }, z.number())
    .default(fallback);

const looseNullableNumber = () =>
  z
    .preprocess((v) => {
      if (v === null || v === undefined || v === '') return null;
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && v.trim()) {
        const parsed = Number(v.trim());
        if (Number.isFinite(parsed)) return parsed;
      }
      return null;
    }, z.number().nullable())
    .default(null);

const looseStringArray = () =>
  z
    .preprocess((v) => {
      if (Array.isArray(v)) {
        return v
          .map((item) => coerceToString(item, '').trim())
          .filter((s) => s.length > 0);
      }
      if (typeof v === 'string' && v.trim()) {
        return v
          .split(/\r?\n/)
          .map((s) => s.replace(/^[-•*]\s*/, '').trim())
          .filter(Boolean);
      }
      return [];
    }, z.array(z.string()))
    .default([]);

function looseEnum<T extends [string, ...string[]]>(
  values: T,
  fallback: T[number],
  aliases: Record<string, T[number]> = {}
) {
  return z
    .preprocess((v) => {
      if (typeof v !== 'string') return fallback;
      const upper = v.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if ((values as readonly string[]).includes(upper)) return upper;
      if (aliases[upper]) return aliases[upper];
      return fallback;
    }, z.enum(values))
    .default(fallback);
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

// ============================================================================
// Module 1: Daily Test Report Summarization Pipeline
// ============================================================================

const ReportMetadataZod = z
  .object({
    reportTitle: looseString('Báo cáo Thử nghiệm Kỹ thuật'),
    project: looseString('General'),
    testDate: looseString(''),
    lineOrEquipment: looseString(''),
    versionOrBatch: looseString(''),
    preparedBy: looseString(''),
    verdict: looseEnum(['PASS', 'FAIL', 'PENDING'], 'PENDING', {
      PASSED: 'PASS',
      OK: 'PASS',
      SUCCESS: 'PASS',
      DAT: 'PASS',
      ĐẠT: 'PASS',
      FAILED: 'FAIL',
      NG: 'FAIL',
      REJECT: 'FAIL',
      IN_PROGRESS: 'PENDING',
      UNKNOWN: 'PENDING',
      MONITORING: 'PENDING',
    }),
    verdictNote: looseString(''),
  })
  .default({
    reportTitle: 'Báo cáo Thử nghiệm Kỹ thuật',
    project: 'General',
    testDate: '',
    lineOrEquipment: '',
    versionOrBatch: '',
    preparedBy: '',
    verdict: 'PENDING',
    verdictNote: '',
  });

const ExecutiveSummaryZod = z.preprocess(
  (v) => {
    if (typeof v === 'string') {
      return { objective: '', keyOutcome: v.trim(), highlights: [] };
    }
    if (Array.isArray(v)) {
      const items = v.map((x) => coerceToString(x, '').trim()).filter(Boolean);
      return { objective: '', keyOutcome: items[0] || '', highlights: items };
    }
    if (isPlainRecord(v)) return v;
    return { objective: '', keyOutcome: '', highlights: [] };
  },
  z.object({
    objective: looseString(''),
    keyOutcome: looseString(''),
    highlights: looseStringArray(),
  })
);

const DailyParameterRowZod = z.preprocess(
  (v) => {
    if (!isPlainRecord(v)) return { name: coerceToString(v, 'Parameter') };
    return {
      ...v,
      name: v.name ?? v.parameterName ?? v.parameter ?? v.label ?? 'Parameter',
      actual: v.actual ?? v.value ?? v.measured ?? v.reading ?? '',
    };
  },
  z.object({
    group: looseString('General'),
    name: looseString('Parameter'),
    unit: looseString(''),
    target: looseString(''),
    actual: looseString(''),
    status: looseEnum(['OK', 'WARN', 'NG', 'INFO'], 'INFO', {
      PASS: 'OK',
      PASSED: 'OK',
      GOOD: 'OK',
      NORMAL: 'OK',
      WARNING: 'WARN',
      CAUTION: 'WARN',
      ALERT: 'WARN',
      FAIL: 'NG',
      FAILED: 'NG',
      ERROR: 'NG',
      CRITICAL: 'NG',
      OUT_OF_SPEC: 'NG',
      NOTE: 'INFO',
      NA: 'INFO',
    }),
    note: looseString(''),
  })
);

const IssueAdjustmentRowZod = z.preprocess(
  (v) => (isPlainRecord(v) ? v : { symptom: coerceToString(v, '') }),
  z.object({
    timestamp: looseString(''),
    symptom: looseString(''),
    rootCause: looseString(''),
    adjustment: looseString(''),
    result: looseString(''),
    status: looseEnum(['RESOLVED', 'MONITORING', 'OPEN'], 'OPEN', {
      FIXED: 'RESOLVED',
      CLOSED: 'RESOLVED',
      DONE: 'RESOLVED',
      OK: 'RESOLVED',
      WATCH: 'MONITORING',
      IN_PROGRESS: 'MONITORING',
      PENDING: 'OPEN',
      UNRESOLVED: 'OPEN',
    }),
  })
);

const CustomSectionZod = z.preprocess(
  (v) => (isPlainRecord(v) ? v : { sectionId: 'sec_custom', title: 'Custom Section' }),
  z.object({
    sectionId: looseString('sec_custom'),
    title: looseString('Section'),
    kind: looseEnum(['table', 'bullets', 'narrative', 'key_value'], 'table', {
      TABLE: 'table',
      BULLETS: 'bullets',
      LIST: 'bullets',
      NARRATIVE: 'narrative',
      TEXT: 'narrative',
      KEY_VALUE: 'key_value',
      KV: 'key_value',
    }),
    rows: z
      .preprocess(
        (v) =>
          Array.isArray(v)
            ? v.map((row) =>
                Array.isArray(row)
                  ? row.map((cell) => coerceToString(cell, ''))
                  : [coerceToString(row, '')]
              )
            : undefined,
        z.array(z.array(z.string())).optional()
      )
      .optional(),
    bullets: z
      .preprocess((v) => (v === undefined || v === null ? undefined : asArray(v).map((x) => coerceToString(x, ''))), z.array(z.string()).optional())
      .optional(),
    narrative: z
      .preprocess((v) => (v === undefined || v === null ? undefined : coerceToString(v, '')), z.string().optional())
      .optional(),
    kvPairs: z
      .preprocess(
        (v) =>
          Array.isArray(v)
            ? v
                .filter((item) => isPlainRecord(item))
                .map((item) => ({
                  label: coerceToString((item as Record<string, unknown>).label, ''),
                  value: coerceToString((item as Record<string, unknown>).value, ''),
                }))
            : undefined,
        z.array(z.object({ label: z.string(), value: z.string() })).optional()
      )
      .optional(),
  })
);

const NextActionRowZod = z.preprocess(
  (v) => (isPlainRecord(v) ? v : { action: coerceToString(v, '') }),
  z.object({
    action: looseString(''),
    owner: looseString(''),
    dueDate: looseString(''),
    priority: looseEnum(['HIGH', 'MEDIUM', 'LOW'], 'MEDIUM', {
      URGENT: 'HIGH',
      CRITICAL: 'HIGH',
      P0: 'HIGH',
      P1: 'HIGH',
      NORMAL: 'MEDIUM',
      MED: 'MEDIUM',
      P2: 'MEDIUM',
      MINOR: 'LOW',
      P3: 'LOW',
    }),
  })
);

function normalizeDailyReportRaw(raw: unknown): Record<string, unknown> {
  if (!isPlainRecord(raw)) return {};
  const obj: Record<string, unknown> = { ...raw };
  if (!isPlainRecord(obj.metadata)) {
    obj.metadata = {
      reportTitle: obj.reportTitle ?? obj.title ?? 'Báo cáo Thử nghiệm Kỹ thuật',
      project: obj.project ?? 'General',
      testDate: obj.testDate ?? obj.date ?? '',
      lineOrEquipment: obj.lineOrEquipment ?? obj.equipment ?? '',
      versionOrBatch: obj.versionOrBatch ?? obj.batch ?? '',
      preparedBy: obj.preparedBy ?? obj.author ?? '',
      verdict: obj.verdict ?? 'PENDING',
      verdictNote: obj.verdictNote ?? '',
    };
  }
  return obj;
}

const AIDailyReportBaseObjectZod = z.object({
  recommendedTemplateId: looseString('daily_trial_line'),
  templateSelectionReason: looseString(''),
  metadata: ReportMetadataZod,
  executiveSummary: ExecutiveSummaryZod,
  parameters: z.preprocess(asArray, z.array(DailyParameterRowZod)).default([]),
  issuesAndAdjustments: z.preprocess(asArray, z.array(IssueAdjustmentRowZod)).default([]),
  customSections: z.preprocess(asArray, z.array(CustomSectionZod)).default([]),
  nextActions: z.preprocess(asArray, z.array(NextActionRowZod)).default([]),
});

const AIDailyReportResponseZod = z.preprocess(
  normalizeDailyReportRaw,
  AIDailyReportBaseObjectZod
);

const DAILY_REPORT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    recommendedTemplateId: { type: 'string' },
    templateSelectionReason: { type: 'string' },
    metadata: {
      type: 'object',
      properties: {
        reportTitle: { type: 'string' },
        project: { type: 'string' },
        testDate: { type: 'string' },
        lineOrEquipment: { type: 'string' },
        versionOrBatch: { type: 'string' },
        preparedBy: { type: 'string' },
        verdict: { type: 'string', enum: ['PASS', 'FAIL', 'PENDING'] },
        verdictNote: { type: 'string' },
      },
      required: ['reportTitle', 'project', 'testDate', 'verdict'],
    },
    executiveSummary: {
      type: 'object',
      properties: {
        objective: { type: 'string' },
        keyOutcome: { type: 'string' },
        highlights: { type: 'array', items: { type: 'string' } },
      },
      required: ['objective', 'keyOutcome', 'highlights'],
    },
    parameters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          group: { type: 'string' },
          name: { type: 'string' },
          unit: { type: 'string' },
          target: { type: 'string' },
          actual: { type: 'string' },
          status: { type: 'string', enum: ['OK', 'WARN', 'NG', 'INFO'] },
          note: { type: 'string' },
        },
        required: ['name', 'actual', 'status'],
      },
    },
    issuesAndAdjustments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          timestamp: { type: 'string' },
          symptom: { type: 'string' },
          rootCause: { type: 'string' },
          adjustment: { type: 'string' },
          result: { type: 'string' },
          status: { type: 'string', enum: ['RESOLVED', 'MONITORING', 'OPEN'] },
        },
        required: ['symptom', 'adjustment', 'status'],
      },
    },
    customSections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sectionId: { type: 'string' },
          title: { type: 'string' },
          kind: { type: 'string', enum: ['table', 'bullets', 'narrative', 'key_value'] },
          rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          bullets: { type: 'array', items: { type: 'string' } },
          narrative: { type: 'string' },
        },
        required: ['sectionId', 'title', 'kind'],
      },
    },
    nextActions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          owner: { type: 'string' },
          dueDate: { type: 'string' },
          priority: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
        },
        required: ['action', 'priority'],
      },
    },
  },
  required: [
    'recommendedTemplateId',
    'metadata',
    'executiveSummary',
    'parameters',
    'issuesAndAdjustments',
    'nextActions',
  ],
};

export function buildFallbackDailyReport(
  session: SessionDetail,
  templateId?: string
): DailyTestReport {
  const heuristic = heuristicSelectTemplate(session);
  const chosenTemplateId = templateId || heuristic.templateId;
  const nowIso = new Date().toISOString();
  const testDate = session.created_at ? session.created_at.slice(0, 10) : nowIso.slice(0, 10);

  const parameters = session.entries
    .filter((e) => e.type === 'table_note' && e.rows && e.rows.length > 1)
    .flatMap((e) =>
      (e.rows || []).slice(1).map((row, idx) => ({
        id: makeId(`param_${idx}`),
        group: e.title || 'Measurements',
        name: row[0] || `Item ${idx + 1}`,
        unit: row[1] || '',
        target: row[2] || '',
        actual: row[3] || row[1] || '',
        status: 'INFO' as const,
        note: row.slice(4).join(' · '),
      }))
    );

  const textNotes = session.entries.filter((e) => e.type === 'text_note' && e.content?.trim());

  const visualEvidence: ReportVisualItem[] = session.entries
    .filter((e) => e.type === 'image_note' && Boolean(e.image_path))
    .slice(0, 6)
    .map((e, idx) => ({
      id: makeId(`vis_${idx}`),
      sectionId: 'sec_visuals',
      sessionPath: session.session_path,
      entryId: e.id,
      imageFile: e.image_file || '',
      caption: e.caption || `Ảnh ghi nhận (${e.timestamp})`,
      relevanceScore: 0.8,
      role: 'evidence',
      crop: {
        source: 'manual',
        aspectRatio: '4:3',
        rotation: 0,
        zoom: 1,
        cropBox: { ...DEFAULT_FULL_CROP_BOX },
        updatedAt: nowIso,
      },
    }));

  return DailyTestReportSchema.parse({
    schemaVersion: 1,
    id: makeId('rpt'),
    createdAt: nowIso,
    updatedAt: nowIso,
    sourceSessionIds: [session.session_id],
    sourceSessionPaths: [session.session_path],
    templateId: chosenTemplateId,
    templateSelectionReason: heuristic.reason,
    metadata: {
      reportTitle: session.title || 'Báo cáo Thử nghiệm Ngày',
      project: session.topic || 'General',
      testDate,
      lineOrEquipment: (session.tags || []).join(', ') || '—',
      versionOrBatch: session.session_id,
      preparedBy: getDesktopAuthorName() || 'NoteSync Engineer',
      verdict: 'PENDING',
      verdictNote: 'Bản nháp tạo nhanh từ dữ liệu ghi chú (chưa qua AI tổng hợp).',
    },
    executiveSummary: {
      objective: `Tổng hợp dữ liệu ghi chú phiên "${session.title}".`,
      keyOutcome: textNotes.map((n) => `[${n.timestamp}] ${n.content}`).join('\n') || 'Chưa có mô tả chi tiết.',
      highlights: textNotes.slice(0, 4).map((n) => `${n.timestamp}: ${n.content || ''}`),
    },
    parameters,
    issuesAndAdjustments: [],
    visualEvidence,
    customSections: [],
    nextActions: [],
  });
}

// ============================================================================
// Module 2: Vision AI Auto-Crop & Relevance Selection
// ============================================================================

const VisionCropResponseZod = z.object({
  images: z
    .array(
      z.object({
        entryId: z.string(),
        selected: z.boolean().default(true),
        relevanceScore: z.number().min(0).max(1).default(0.8),
        role: z
          .enum(['before', 'after', 'sample', 'detail', 'evidence'])
          .default('evidence'),
        caption: z.string().default(''),
        subjectLabel: z.string().default('Main subject'),
        aspectRatio: z.enum(['free', '16:9', '4:3', '1:1']).default('4:3'),
        bounding_box: z
          .object({
            x: z.number().min(0).max(1000).default(0),
            y: z.number().min(0).max(1000).default(0),
            width: z.number().min(50).max(1000).default(1000),
            height: z.number().min(50).max(1000).default(1000),
          })
          .default({ x: 0, y: 0, width: 1000, height: 1000 }),
      })
    )
    .default([]),
});

const VISION_CROP_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    images: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          entryId: { type: 'string' },
          selected: { type: 'boolean' },
          relevanceScore: { type: 'number' },
          role: { type: 'string', enum: ['before', 'after', 'sample', 'detail', 'evidence'] },
          caption: { type: 'string' },
          subjectLabel: { type: 'string' },
          aspectRatio: { type: 'string', enum: ['free', '16:9', '4:3', '1:1'] },
          bounding_box: {
            type: 'object',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
            },
            required: ['x', 'y', 'width', 'height'],
          },
        },
        required: ['entryId', 'selected', 'caption', 'bounding_box'],
      },
    },
  },
  required: ['images'],
};

export async function runAiVisionAutoCrop(
  session: SessionDetail,
  reportContext: { title: string; summary: string },
  imageCache: Record<string, string>,
  getImageBase64: (path: string) => Promise<string | null>,
  onProgress?: (msg: string) => void
): Promise<ReportVisualItem[]> {
  const imageEntries = session.entries
    .filter((e) => e.type === 'image_note' && Boolean(e.image_path))
    .slice(0, 12);

  if (imageEntries.length === 0) return [];

  onProgress?.(`AI Vision đang phân tích & auto-crop ${imageEntries.length} ảnh...`);

  const parts: AIInputPart[] = [
    {
      type: 'text',
      text: `Report Title: ${reportContext.title}
Context Summary: ${reportContext.summary}

Analyze the ${imageEntries.length} candidate test/field photos below.
For EACH photo (identified by its exact entryId):
1. Decide "selected": true for crisp, informative photos relevant to the test report (select up to 6 best if many duplicates exist).
2. Return "bounding_box": { x, y, width, height } normalized on a 0..1000 coordinate space focusing tightly on the key technical subject (e.g., product surface, cross-section, machine HMI/gauge screen, defect location) while keeping comfortable framing margin.
3. Write a concise technical "caption" and short "subjectLabel".
4. Choose "role" ("before" | "after" | "sample" | "detail" | "evidence") and best "aspectRatio" ("4:3" | "16:9" | "1:1" | "free").
${getLanguageDirective()}`,
    },
  ];

  const validEntries: typeof imageEntries = [];
  for (const entry of imageEntries) {
    const p = entry.image_path as string;
    const rawUrl = imageCache[p] || (await getImageBase64(p));
    if (!rawUrl) continue;
    const downscaled = await downscaleDataUrlForAI(rawUrl, 1024, 0.8);
    validEntries.push(entry);
    parts.push({
      type: 'text',
      text: `PHOTO entryId="${entry.id}" | timestamp="${entry.timestamp}" | user_caption="${entry.caption || ''}"`,
    });
    parts.push({
      type: 'image',
      base64: downscaled.base64,
      mimeType: downscaled.mimeType,
    });
  }

  if (validEntries.length === 0) return [];

  const aiResult = await callStructuredAI({
    systemPrompt:
      'You are an industrial QC & R&D Vision Specialist. Identify the primary technical subject in each photo and output tight normalized 0..1000 bounding boxes + concise technical captions.',
    parts,
    jsonSchema: VISION_CROP_JSON_SCHEMA,
    zodSchema: VisionCropResponseZod,
    temperature: 0.15,
  });

  const nowIso = new Date().toISOString();
  const byEntryId = new Map(aiResult.images.map((item) => [item.entryId, item]));
  const items: ReportVisualItem[] = [];

  for (const entry of validEntries) {
    const match = byEntryId.get(entry.id);
    if (match && match.selected === false) continue;

    const box = clampCropBox(match?.bounding_box);
    const aspect: CropAspectPreset = match?.aspectRatio || '4:3';
    items.push({
      id: makeId('vis'),
      sectionId: 'sec_visuals',
      sessionPath: session.session_path,
      entryId: entry.id,
      imageFile: entry.image_file || '',
      caption: match?.caption?.trim() || entry.caption || `Ảnh (${entry.timestamp})`,
      relevanceScore: match?.relevanceScore ?? 0.85,
      role: match?.role || 'evidence',
      crop: {
        source: 'ai',
        aspectRatio: aspect,
        rotation: 0,
        zoom: 1,
        cropBox: box,
        aiSuggestedCropBox: box,
        aiSubjectLabel: match?.subjectLabel || 'Trọng tâm kỹ thuật',
        updatedAt: nowIso,
      },
    });
  }

  // Fallback if AI returned selected=false for everything
  if (items.length === 0) {
    return validEntries.slice(0, 4).map((entry) => ({
      id: makeId('vis'),
      sectionId: 'sec_visuals',
      sessionPath: session.session_path,
      entryId: entry.id,
      imageFile: entry.image_file || '',
      caption: entry.caption || `Ảnh (${entry.timestamp})`,
      relevanceScore: 0.75,
      role: 'evidence',
      crop: {
        source: 'ai',
        aspectRatio: '4:3',
        rotation: 0,
        zoom: 1,
        cropBox: { ...DEFAULT_FULL_CROP_BOX },
        aiSuggestedCropBox: { ...DEFAULT_FULL_CROP_BOX },
        aiSubjectLabel: 'Full frame',
        updatedAt: nowIso,
      },
    }));
  }

  return items.sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0)).slice(0, 8);
}

export async function runSingleImageAiCrop(
  sourceDataUrl: string,
  contextHint: string,
  captionHint: string
): Promise<{
  cropBox: ReturnType<typeof clampCropBox>;
  aspectRatio: CropAspectPreset;
  subjectLabel: string;
  suggestedCaption: string;
}> {
  const downscaled = await downscaleDataUrlForAI(sourceDataUrl, 1024, 0.82);
  const SingleCropZod = z.object({
    subjectLabel: z.string().default('Main subject'),
    caption: z.string().default(captionHint),
    aspectRatio: z.enum(['free', '16:9', '4:3', '1:1']).default('4:3'),
    bounding_box: z.object({
      x: z.number().min(0).max(1000),
      y: z.number().min(0).max(1000),
      width: z.number().min(50).max(1000),
      height: z.number().min(50).max(1000),
    }),
  });

  const res = await callStructuredAI({
    systemPrompt:
      'Locate the main technical subject (defect, sample texture, equipment screen, gauge) and return a normalized 0..1000 bounding_box.',
    parts: [
      {
        type: 'text',
        text: `Report context: ${contextHint}\nOriginal caption: ${captionHint}\n${getLanguageDirective()}`,
      },
      { type: 'image', base64: downscaled.base64, mimeType: downscaled.mimeType },
    ],
    jsonSchema: {
      type: 'object',
      properties: {
        subjectLabel: { type: 'string' },
        caption: { type: 'string' },
        aspectRatio: { type: 'string', enum: ['free', '16:9', '4:3', '1:1'] },
        bounding_box: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
      },
      required: ['subjectLabel', 'caption', 'aspectRatio', 'bounding_box'],
    },
    zodSchema: SingleCropZod,
    temperature: 0.1,
  });

  return {
    cropBox: clampCropBox(res.bounding_box),
    aspectRatio: res.aspectRatio,
    subjectLabel: res.subjectLabel,
    suggestedCaption: res.caption || captionHint,
  };
}

export async function detectControlPanelRegions(
  referenceDataUrl: string,
  machineHint = ''
): Promise<PanelReadingRegion[]> {
  const downscaled = await downscaleDataUrlForAI(referenceDataUrl, 1280, 0.85);
  const DetectRegionsZod = z.object({
    regions: z
      .array(
        z.object({
          parameterName: z.string().min(1),
          unit: z.string().default(''),
          target: z.string().default(''),
          group: z.string().default('HMI Panel'),
          readingHint: z.string().default(''),
          bounding_box: z.object({
            x: z.number().min(0).max(1000),
            y: z.number().min(0).max(1000),
            width: z.number().min(20).max(1000),
            height: z.number().min(20).max(1000),
          }),
        })
      )
      .default([]),
  });

  const res = await callStructuredAI({
    systemPrompt: `You are an Industrial HMI & Control Panel Vision Specialist.
Inspect the machine control panel / HMI / PLC screen / gauge photo and locate every readable process parameter, setpoint, or status indicator.
Return a clean ordered list with normalized 0..1000 bounding_box around each value/display box, clean parameterName, unit, and concise readingHint (describing where on the screen/panel it is located).
${getLanguageDirective()}`,
    parts: [
      {
        type: 'text',
        text: `Machine / Line context: ${machineHint || 'Industrial control panel / HMI screen'}.
Detect all key numeric fields and status readouts on this reference panel image.`,
      },
      { type: 'image', base64: downscaled.base64, mimeType: downscaled.mimeType },
    ],
    jsonSchema: {
      type: 'object',
      properties: {
        regions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              parameterName: { type: 'string' },
              unit: { type: 'string' },
              target: { type: 'string' },
              group: { type: 'string' },
              readingHint: { type: 'string' },
              bounding_box: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  width: { type: 'number' },
                  height: { type: 'number' },
                },
                required: ['x', 'y', 'width', 'height'],
              },
            },
            required: ['parameterName', 'bounding_box'],
          },
        },
      },
      required: ['regions'],
    },
    zodSchema: DetectRegionsZod,
    temperature: 0.1,
  });

  return res.regions.map((r, idx) => ({
    id: makeId(`reg_${idx + 1}`),
    index: idx + 1,
    parameterName: r.parameterName.trim(),
    unit: r.unit.trim(),
    target: r.target.trim(),
    group: r.group.trim() || 'HMI Panel',
    readingHint: r.readingHint.trim(),
    box: clampCropBox(r.bounding_box),
  }));
}

export async function generateDailyTestReport(
  session: SessionDetail,
  opts: {
    forcedTemplateId?: string;
    allTemplates?: ReportTemplateSchema[];
    panelGuide?: ControlPanelGuide | null;
    imageCache: Record<string, string>;
    getImageBase64: (path: string) => Promise<string | null>;
    onProgress?: (stage: string) => void;
  }
): Promise<DailyTestReport> {
  const templates = opts.allTemplates?.length ? opts.allTemplates : BUILTIN_REPORT_TEMPLATES;
  const templateCatalogDesc = templates
    .map((t) => `- id="${t.id}" | name="${t.name}" | desc="${t.description}"`)
    .join('\n');

  opts.onProgress?.(
    opts.panelGuide
      ? `Đang đọc thông số theo mẫu HMI "${opts.panelGuide.name}" & tổng hợp báo cáo...`
      : 'Đang tổng hợp log, bảng thông số & nội dung báo cáo bằng AI...'
  );

  const guide = opts.panelGuide && opts.panelGuide.regions.length > 0 ? opts.panelGuide : null;
  const parts: AIInputPart[] = [];

  if (guide) {
    const regionSpec = guide.regions
      .map(
        (r) =>
          `  #${r.index}: parameterName="${r.parameterName}" | unit="${r.unit}" | target="${
            r.target || ''
          }" | box_0_1000=[x:${r.box.x}, y:${r.box.y}, w:${r.box.width}, h:${
            r.box.height
          }] | hint="${r.readingHint || ''}"`
      )
      .join('\n');

    parts.push({
      type: 'text',
      text: `=== HMI / CONTROL PANEL VISUAL READING GUIDE (MANDATORY PARAMETER FORMAT) ===
Guide Name: ${guide.name}
Machine / Line: ${guide.machineOrLine || '—'}
Global Reading Instructions: ${guide.globalInstructions || 'Follow numbered boxes #1..#N on the annotated reference image.'}
Annotated Reference Regions:
${regionSpec}

Reference HMI image with numbered boxes (#1..#${guide.regions.length}) follows immediately:`,
    });

    if (guide.referenceImageDataUrl) {
      try {
        const annotated = await renderAnnotatedPanelReference(
          guide.referenceImageDataUrl,
          guide.regions,
          1024
        );
        parts.push({
          type: 'image',
          base64: annotated.base64,
          mimeType: annotated.mimeType,
        });
      } catch {
        // Continue with coordinate & hint specification even if reference image fails to render
      }
    }
  }

  parts.push({
    type: 'text',
    text: `Analyze the following field/lab test session logs and photos and generate a structured Daily Test Report JSON.

AVAILABLE TEMPLATES (choose the single best "recommendedTemplateId" unless overridden, and give a concise 1-sentence "templateSelectionReason"):
${templateCatalogDesc}

${getLanguageDirective()}

RAW SESSION LOGS:
${formatSessionLogsForPrompt(session)}`,
  });

  // Attach up to 6 downscaled images for text/parameter extraction context (e.g. reading gauges/screens in photos)
  const imgEntries = session.entries
    .filter((e) => e.type === 'image_note' && Boolean(e.image_path))
    .slice(0, 6);
  for (const img of imgEntries) {
    const rawUrl =
      opts.imageCache[img.image_path as string] ||
      (await opts.getImageBase64(img.image_path as string));
    if (!rawUrl) continue;
    try {
      const scaled = await downscaleDataUrlForAI(rawUrl, 1024, 0.8);
      parts.push({
        type: 'text',
        text: `Context photo [${img.timestamp}] (${img.caption || img.image_file || ''}):`,
      });
      parts.push({
        type: 'image',
        base64: scaled.base64,
        mimeType: scaled.mimeType,
      });
    } catch {
      // Skip unreadable image
    }
  }

  const hmiRule = guide
    ? `
6. MANDATORY HMI READING GUIDE COMPLIANCE:
   - Use the attached annotated reference HMI image (#1..#${guide.regions.length}) and its coordinates/hints to locate and read EVERY guided field from today's control panel photos (and logs).
   - Output the "parameters" array in the EXACT order #1..#${guide.regions.length} using the EXACT "name", "unit", and "target" defined in the guide.
   - If a guided parameter is obscured or absent in today's photos/logs, still include its row with actual="—" and status="INFO" (note="Không hiển thị trên ảnh/log").
   - Evaluate status ("OK" | "WARN" | "NG") against the guide's "target" when a numeric reading is available.
   - Append any extra non-HMI measurements found in text/table logs AFTER the guided #1..#${guide.regions.length} rows.`
    : '';

  const aiReport = await callStructuredAI({
    systemPrompt: `You are a Senior Process & R&D Test Engineer.
Convert raw daily field notes, parameter tables, and machine/sample observations into a precise, executive-ready Daily Test Report JSON.
Rules:
1. Extract EVERY numerical measurement into "parameters" with clean unit, target (if mentioned), actual, and status (OK/WARN/NG/INFO).
2. Extract problems/defects and their fixes into "issuesAndAdjustments" (symptom, rootCause, adjustment, result, status).
3. Determine overall verdict ("PASS" | "FAIL" | "PENDING") accurately from the notes.
4. Do NOT invent measurements that are not in the logs or photos; leave unknown target/unit empty string "".
5. If the session fits a specialized custom section (e.g. Sensory Evaluation in Lab Formulation), populate "customSections".${hmiRule}`,
    parts,
    jsonSchema: DAILY_REPORT_JSON_SCHEMA,
    zodSchema: AIDailyReportResponseZod,
    temperature: 0.15,
  });

  const validTemplateIds = new Set(templates.map((t) => t.id));
  const chosenTemplateId = opts.forcedTemplateId
    ? opts.forcedTemplateId
    : validTemplateIds.has(aiReport.recommendedTemplateId)
      ? aiReport.recommendedTemplateId
      : heuristicSelectTemplate(session, templates).templateId;

  // Stage 2: Vision Auto-Crop for images in this session
  let visualEvidence: ReportVisualItem[] = [];
  if (session.entries.some((e) => e.type === 'image_note' && Boolean(e.image_path))) {
    try {
      visualEvidence = await runAiVisionAutoCrop(
        session,
        {
          title: aiReport.metadata.reportTitle || session.title,
          summary: aiReport.executiveSummary.keyOutcome || aiReport.executiveSummary.objective,
        },
        opts.imageCache,
        opts.getImageBase64,
        opts.onProgress
      );
    } catch {
      // Fallback: attach raw full-frame visual items if vision crop fails
      const nowIso = new Date().toISOString();
      visualEvidence = session.entries
        .filter((e) => e.type === 'image_note' && Boolean(e.image_path))
        .slice(0, 6)
        .map((e) => ({
          id: makeId('vis'),
          sectionId: 'sec_visuals',
          sessionPath: session.session_path,
          entryId: e.id,
          imageFile: e.image_file || '',
          caption: e.caption || `Ảnh (${e.timestamp})`,
          relevanceScore: 0.8,
          role: 'evidence' as const,
          crop: {
            source: 'manual' as const,
            aspectRatio: '4:3' as const,
            rotation: 0,
            zoom: 1,
            cropBox: { ...DEFAULT_FULL_CROP_BOX },
            updatedAt: nowIso,
          },
        }));
    }
  }

  const nowIso = new Date().toISOString();
  const defaultTestDate = session.created_at
    ? session.created_at.slice(0, 10)
    : nowIso.slice(0, 10);

  return DailyTestReportSchema.parse({
    schemaVersion: 1,
    id: makeId('rpt'),
    createdAt: nowIso,
    updatedAt: nowIso,
    sourceSessionIds: [session.session_id],
    sourceSessionPaths: [session.session_path],
    templateId: chosenTemplateId,
    templateSelectionReason:
      aiReport.templateSelectionReason ||
      heuristicSelectTemplate(session, templates).reason,
    panelGuideId: guide?.id,
    metadata: {
      ...aiReport.metadata,
      project: aiReport.metadata.project || session.topic || 'General',
      testDate: aiReport.metadata.testDate || defaultTestDate,
      preparedBy: aiReport.metadata.preparedBy || getDesktopAuthorName() || 'NoteSync Engineer',
    },
    executiveSummary: aiReport.executiveSummary,
    parameters: aiReport.parameters.map((p, idx) => ({
      ...p,
      id: makeId(`p_${idx}`),
    })),
    issuesAndAdjustments: aiReport.issuesAndAdjustments.map((iss, idx) => ({
      ...iss,
      id: makeId(`iss_${idx}`),
    })),
    visualEvidence,
    customSections: aiReport.customSections,
    nextActions: aiReport.nextActions.map((act, idx) => ({
      ...act,
      id: makeId(`act_${idx}`),
    })),
  });
}

const AIRefineReportResponseZod = z.preprocess(
  normalizeDailyReportRaw,
  AIDailyReportBaseObjectZod.extend({
    visualCaptions: z
      .preprocess(
        asArray,
        z.array(
          z.object({
            id: looseString(''),
            caption: looseString(''),
          })
        )
      )
      .default([]),
  })
);

const REFINE_REPORT_JSON_SCHEMA: Record<string, unknown> = {
  ...DAILY_REPORT_JSON_SCHEMA,
  properties: {
    ...(DAILY_REPORT_JSON_SCHEMA.properties as Record<string, unknown>),
    visualCaptions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          caption: { type: 'string' },
        },
        required: ['id', 'caption'],
      },
    },
  },
};

export async function refineDailyTestReport(
  currentReport: DailyTestReport,
  instruction: string,
  onProgress?: (msg: string) => void
): Promise<DailyTestReport> {
  const trimmed = instruction.trim();
  if (!trimmed) {
    throw new Error('Vui lòng nhập yêu cầu chỉnh sửa cho AI.');
  }

  onProgress?.('AI đang điều chỉnh nội dung báo cáo theo yêu cầu của bạn...');

  const editablePayload = {
    metadata: currentReport.metadata,
    executiveSummary: currentReport.executiveSummary,
    parameters: currentReport.parameters.map(({ id: _id, ...rest }) => rest),
    issuesAndAdjustments: currentReport.issuesAndAdjustments.map(({ id: _id, ...rest }) => rest),
    customSections: currentReport.customSections,
    nextActions: currentReport.nextActions.map(({ id: _id, ...rest }) => rest),
    visualCaptions: currentReport.visualEvidence.map((v) => ({
      id: v.id,
      caption: v.caption,
    })),
  };

  const refined = await callStructuredAI({
    systemPrompt: `You are a Senior Process & R&D Test Report Editor.
Apply the user's requested edits to an existing Daily Test Report JSON.
Rules:
1. Modify ONLY what the user's instruction asks to change (e.g., translate language, shorten notes, filter/reorder rows, adjust statuses/verdict, polish wording, update captions).
2. Preserve all unaffected numerical values, units, measurements, and technical facts faithfully — NEVER fabricate new measurements.
3. Keep the exact JSON schema structure. Always include "recommendedTemplateId" (can keep "${currentReport.templateId}").
4. Return the complete updated JSON object.`,
    parts: [
      {
        type: 'text',
        text: `USER EDIT INSTRUCTION:
${trimmed}

CURRENT REPORT JSON:
${JSON.stringify(editablePayload, null, 2)}`,
      },
    ],
    jsonSchema: REFINE_REPORT_JSON_SCHEMA,
    zodSchema: AIRefineReportResponseZod,
    temperature: 0.15,
  });

  const captionMap = new Map(refined.visualCaptions.map((vc) => [vc.id, vc.caption]));

  return DailyTestReportSchema.parse({
    ...currentReport,
    updatedAt: new Date().toISOString(),
    metadata: {
      ...currentReport.metadata,
      ...refined.metadata,
    },
    executiveSummary: refined.executiveSummary,
    parameters: refined.parameters.map((p, idx) => ({
      ...p,
      id: currentReport.parameters[idx]?.id || makeId(`p_${idx}`),
    })),
    issuesAndAdjustments: refined.issuesAndAdjustments.map((iss, idx) => ({
      ...iss,
      id: currentReport.issuesAndAdjustments[idx]?.id || makeId(`iss_${idx}`),
    })),
    customSections: refined.customSections,
    nextActions: refined.nextActions.map((act, idx) => ({
      ...act,
      id: currentReport.nextActions[idx]?.id || makeId(`act_${idx}`),
    })),
    visualEvidence: currentReport.visualEvidence.map((v) => ({
      ...v,
      caption: captionMap.get(v.id)?.trim() || v.caption,
    })),
  });
}

// ============================================================================
// Module 4: Multi-Day Cross-Session Analysis Engine
// ============================================================================

const AIMultiDayResponseZod = z.preprocess(
  (raw) => (isPlainRecord(raw) ? raw : {}),
  z.object({
    title: looseString('So sánh Thử nghiệm Đa ngày'),
    project: looseString('General'),
    sessionVerdicts: z
      .preprocess(
        asArray,
        z.array(
          z.object({
            dayIndex: looseNumber(1),
            verdict: looseEnum(['PASS', 'FAIL', 'PENDING'], 'PENDING', {
              PASSED: 'PASS',
              OK: 'PASS',
              FAILED: 'FAIL',
              NG: 'FAIL',
            }),
          })
        )
      )
      .default([]),
    adjustmentTimeline: z
      .preprocess(
        asArray,
        z.array(
          z.object({
            dayIndex: looseNumber(1),
            date: looseString(''),
            sessionTitle: looseString(''),
            changesMade: looseStringArray(),
            intent: looseString(''),
            observedImpact: looseString(''),
            trend: looseEnum(['IMPROVED', 'REGRESSED', 'NEUTRAL'], 'NEUTRAL', {
              BETTER: 'IMPROVED',
              UP: 'IMPROVED',
              WORSE: 'REGRESSED',
              DOWN: 'REGRESSED',
              STABLE: 'NEUTRAL',
              SAME: 'NEUTRAL',
            }),
          })
        )
      )
      .default([]),
    parameterMatrix: z
      .preprocess(
        asArray,
        z.array(
          z.preprocess(
            (v) =>
              isPlainRecord(v)
                ? { ...v, parameterName: v.parameterName ?? v.name ?? 'Parameter' }
                : { parameterName: coerceToString(v, 'Parameter') },
            z.object({
              parameterName: looseString('Parameter'),
              unit: looseString(''),
              target: looseString(''),
              valuesByDay: z
                .preprocess(
                  asArray,
                  z.array(
                    z.object({
                      dayIndex: looseNumber(1),
                      rawValue: looseString('—'),
                      numericValue: looseNullableNumber(),
                      status: looseEnum(['OK', 'WARN', 'NG', 'INFO'], 'INFO', {
                        PASS: 'OK',
                        WARNING: 'WARN',
                        FAIL: 'NG',
                      }),
                      deltaFromPrev: looseNullableString(),
                      deltaDirection: looseEnum(
                        [
                          'UP_BETTER',
                          'DOWN_BETTER',
                          'UP_WORSE',
                          'DOWN_WORSE',
                          'CHANGED',
                          'NONE',
                        ],
                        'NONE'
                      ),
                    })
                  )
                )
                .default([]),
            })
          )
        )
      )
      .default([]),
    visualComparisonStrip: z
      .preprocess(
        asArray,
        z.array(
          z.object({
            groupTitle: looseString('Comparison'),
            items: z
              .preprocess(
                asArray,
                z.array(
                  z.object({
                    dayIndex: looseNumber(1),
                    sessionPath: looseString(''),
                    entryId: looseString(''),
                    caption: looseString(''),
                    bounding_box: z
                      .object({
                        x: looseNumber(0),
                        y: looseNumber(0),
                        width: looseNumber(1000),
                        height: looseNumber(1000),
                      })
                      .default({ x: 0, y: 0, width: 1000, height: 1000 }),
                  })
                )
              )
              .default([]),
          })
        )
      )
      .default([]),
    synthesis: z.preprocess(
      (v) => {
        if (typeof v === 'string') {
          return {
            executiveSummary: v.trim(),
            convergedFindings: [],
            openIssues: [],
            recommendedOptimalParameters: [],
          };
        }
        return isPlainRecord(v) ? v : {};
      },
      z.object({
        executiveSummary: looseString(''),
        convergedFindings: looseStringArray(),
        openIssues: looseStringArray(),
        recommendedOptimalParameters: z
          .preprocess(
            asArray,
            z.array(
              z.object({
                name: looseString('Parameter'),
                recommendedValue: looseString(''),
                confidence: looseEnum(['HIGH', 'MEDIUM', 'LOW'], 'MEDIUM'),
                rationale: looseString(''),
              })
            )
          )
          .default([]),
      })
    ),
  })
);

const MULTIDAY_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    project: { type: 'string' },
    sessionVerdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dayIndex: { type: 'number' },
          verdict: { type: 'string', enum: ['PASS', 'FAIL', 'PENDING'] },
        },
        required: ['dayIndex', 'verdict'],
      },
    },
    adjustmentTimeline: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dayIndex: { type: 'number' },
          date: { type: 'string' },
          sessionTitle: { type: 'string' },
          changesMade: { type: 'array', items: { type: 'string' } },
          intent: { type: 'string' },
          observedImpact: { type: 'string' },
          trend: { type: 'string', enum: ['IMPROVED', 'REGRESSED', 'NEUTRAL'] },
        },
        required: ['dayIndex', 'date', 'changesMade', 'intent', 'observedImpact', 'trend'],
      },
    },
    parameterMatrix: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          parameterName: { type: 'string' },
          unit: { type: 'string' },
          target: { type: 'string' },
          valuesByDay: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                dayIndex: { type: 'number' },
                rawValue: { type: 'string' },
                numericValue: { type: ['number', 'null'] },
                status: { type: 'string', enum: ['OK', 'WARN', 'NG', 'INFO'] },
                deltaFromPrev: { type: ['string', 'null'] },
                deltaDirection: {
                  type: 'string',
                  enum: [
                    'UP_BETTER',
                    'DOWN_BETTER',
                    'UP_WORSE',
                    'DOWN_WORSE',
                    'CHANGED',
                    'NONE',
                  ],
                },
              },
              required: ['dayIndex', 'rawValue', 'status', 'deltaDirection'],
            },
          },
        },
        required: ['parameterName', 'valuesByDay'],
      },
    },
    visualComparisonStrip: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          groupTitle: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                dayIndex: { type: 'number' },
                sessionPath: { type: 'string' },
                entryId: { type: 'string' },
                caption: { type: 'string' },
                bounding_box: {
                  type: 'object',
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' },
                    width: { type: 'number' },
                    height: { type: 'number' },
                  },
                  required: ['x', 'y', 'width', 'height'],
                },
              },
              required: ['dayIndex', 'sessionPath', 'entryId', 'caption'],
            },
          },
        },
        required: ['groupTitle', 'items'],
      },
    },
    synthesis: {
      type: 'object',
      properties: {
        executiveSummary: { type: 'string' },
        convergedFindings: { type: 'array', items: { type: 'string' } },
        openIssues: { type: 'array', items: { type: 'string' } },
        recommendedOptimalParameters: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              recommendedValue: { type: 'string' },
              confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
              rationale: { type: 'string' },
            },
            required: ['name', 'recommendedValue', 'confidence', 'rationale'],
          },
        },
      },
      required: [
        'executiveSummary',
        'convergedFindings',
        'openIssues',
        'recommendedOptimalParameters',
      ],
    },
  },
  required: [
    'title',
    'adjustmentTimeline',
    'parameterMatrix',
    'visualComparisonStrip',
    'synthesis',
  ],
};

export function buildFallbackMultiDayComparison(
  rawSessions: SessionDetail[],
  projectTitle?: string
): MultiDayComparisonReport {
  const sorted = [...rawSessions].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const nowIso = new Date().toISOString();
  const project =
    projectTitle?.trim() || sorted.find((s) => s.topic)?.topic || sorted[0]?.title || 'Project';
  const from = sorted[0]?.created_at?.slice(0, 10) || '';
  const to = sorted[sorted.length - 1]?.created_at?.slice(0, 10) || '';

  const sessionRefs = sorted.map((s, idx) => ({
    dayIndex: idx + 1,
    label: `Day ${idx + 1} (${s.created_at.slice(5, 10)})`,
    sessionId: s.session_id,
    sessionPath: s.session_path,
    title: s.title,
    date: s.created_at.slice(0, 10),
    verdict: 'PENDING' as const,
  }));

  const timeline = sorted.map((s, idx) => {
    const notes = s.entries
      .filter((e) => e.type === 'text_note' && e.content?.trim())
      .map((e) => e.content!.trim());
    return {
      dayIndex: idx + 1,
      date: s.created_at.slice(0, 10),
      sessionTitle: s.title,
      changesMade: notes.slice(0, 3),
      intent: s.title,
      observedImpact: notes[notes.length - 1] || `${s.entries.length} ghi chú`,
      trend: 'NEUTRAL' as const,
    };
  });

  const stripItems = sorted
    .map((s, idx) => {
      const firstImg = s.entries.find((e) => e.type === 'image_note' && Boolean(e.image_path));
      if (!firstImg) return null;
      return {
        id: makeId(`cmp_img_${idx}`),
        dayIndex: idx + 1,
        dayLabel: `Day ${idx + 1} (${s.created_at.slice(5, 10)})`,
        sessionPath: s.session_path,
        entryId: firstImg.id,
        imageFile: firstImg.image_file || '',
        caption: firstImg.caption || s.title,
        crop: {
          source: 'manual' as const,
          aspectRatio: '4:3' as const,
          rotation: 0,
          zoom: 1,
          cropBox: { ...DEFAULT_FULL_CROP_BOX },
          updatedAt: nowIso,
        },
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return MultiDayComparisonReportSchema.parse({
    schemaVersion: 1,
    id: makeId('cmp'),
    createdAt: nowIso,
    updatedAt: nowIso,
    title: `Báo cáo So sánh Đa ngày — ${project}`,
    project,
    dateRange: { from, to },
    sessions: sessionRefs,
    adjustmentTimeline: timeline,
    parameterMatrix: [],
    visualComparisonStrip:
      stripItems.length > 0
        ? [
            {
              id: makeId('grp'),
              groupTitle: 'Ảnh đối chiếu qua các ngày',
              items: stripItems,
            },
          ]
        : [],
    synthesis: {
      executiveSummary: `Tổng hợp ${sorted.length} phiên thử nghiệm từ ${from} đến ${to}.`,
      convergedFindings: [],
      openIssues: [],
      recommendedOptimalParameters: [],
    },
  });
}

export async function generateMultiDayComparison(
  rawSessions: SessionDetail[],
  opts: {
    projectTitle?: string;
    panelGuide?: ControlPanelGuide | null;
    imageCache: Record<string, string>;
    getImageBase64: (path: string) => Promise<string | null>;
    onProgress?: (msg: string) => void;
  }
): Promise<MultiDayComparisonReport> {
  if (rawSessions.length < 2) {
    throw new Error('Vui lòng chọn ít nhất 2 ngày / phiên test để thực hiện so sánh.');
  }

  const sorted = [...rawSessions].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const project =
    opts.projectTitle?.trim() || sorted.find((s) => s.topic)?.topic || sorted[0]?.title || 'Project';

  opts.onProgress?.(`Đang chuẩn bị dữ liệu & ảnh từ ${sorted.length} ngày test...`);

  const guideSpec =
    opts.panelGuide && opts.panelGuide.regions.length > 0
      ? `\nCANONICAL PARAMETER FORMAT (HMI Guide "${opts.panelGuide.name}"):\n` +
        opts.panelGuide.regions
          .map(
            (r) =>
              `- #${r.index} "${r.parameterName}" (unit="${r.unit}", target="${r.target}", hint="${r.readingHint}")`
          )
          .join('\n') +
        `\nUse these exact canonical parameter names, units, and targets first when building "parameterMatrix".\n`
      : '';

  const sessionMetaIndex = new Map<string, { dayIndex: number; entryMap: Map<string, string> }>();
  const parts: AIInputPart[] = [
    {
      type: 'text',
      text: `Perform a Cross-Day Engineering Trial Analysis across ${sorted.length} chronological sessions for project "${project}".
${getLanguageDirective()}
${guideSpec}
INSTRUCTIONS:
1. Build "adjustmentTimeline" for Day 1 .. Day ${sorted.length}: clearly identify what parameters/ingredients/settings changed on each day, why (intent), and the observed impact (trend: IMPROVED / REGRESSED / NEUTRAL).
2. Build "parameterMatrix": normalize synonymous parameter names across days (e.g., "Temp" vs "Nhiệt độ bồn nấu" -> one canonical row). Include "valuesByDay" for every dayIndex 1..${sorted.length}, calculate "deltaFromPrev" (e.g. "+1.5", "-3.0°C", "OK→NG"), and semantic "deltaDirection" (UP_BETTER, DOWN_BETTER, UP_WORSE, DOWN_WORSE, CHANGED, NONE).
3. Build "visualComparisonStrip": group comparable sample/equipment photos across days (e.g., "Bề mặt sản phẩm", "Cấu trúc mặt cắt") using exact sessionPath & entryId, with 0..1000 bounding_box focusing on the same comparable region.
4. Build "synthesis": convergedFindings, openIssues, and recommendedOptimalParameters with confidence and rationale.`,
    },
  ];

  // Limit total images sent to AI across days (max 12)
  const maxPerDay = Math.max(1, Math.floor(12 / sorted.length));
  let totalImagesSent = 0;

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const dayIdx = i + 1;
    const entryMap = new Map<string, string>();
    for (const e of s.entries) {
      if (e.image_file) entryMap.set(e.id, e.image_file);
    }
    sessionMetaIndex.set(s.session_path, { dayIndex: dayIdx, entryMap });

    parts.push({
      type: 'text',
      text: `\n=== DAY ${dayIdx} | date=${s.created_at.slice(0, 10)} | sessionPath="${s.session_path}" ===\n${formatSessionLogsForPrompt(s)}`,
    });

    const imgs = s.entries
      .filter((e) => e.type === 'image_note' && Boolean(e.image_path))
      .slice(0, maxPerDay);

    for (const img of imgs) {
      if (totalImagesSent >= 12) break;
      const rawUrl =
        opts.imageCache[img.image_path as string] ||
        (await opts.getImageBase64(img.image_path as string));
      if (!rawUrl) continue;
      try {
        const scaled = await downscaleDataUrlForAI(rawUrl, 896, 0.75);
        totalImagesSent++;
        parts.push({
          type: 'text',
          text: `DAY ${dayIdx} PHOTO: sessionPath="${s.session_path}" | entryId="${img.id}" | caption="${img.caption || ''}"`,
        });
        parts.push({
          type: 'image',
          base64: scaled.base64,
          mimeType: scaled.mimeType,
        });
      } catch {
        // Ignore decode issue
      }
    }
  }

  opts.onProgress?.('AI đang đối chiếu thông số, tính Delta và tổng hợp xu hướng hội tụ...');

  const aiRes = await callStructuredAI({
    systemPrompt:
      'You are a Principal R&D & Process Optimization Engineer analyzing multi-day trial iterations. Output precise structured JSON without inventing unrecorded measurements.',
    parts,
    jsonSchema: MULTIDAY_JSON_SCHEMA,
    zodSchema: AIMultiDayResponseZod,
    temperature: 0.2,
  });

  const nowIso = new Date().toISOString();
  const verdictMap = new Map(aiRes.sessionVerdicts.map((v) => [v.dayIndex, v.verdict]));

  const sessionRefs = sorted.map((s, idx) => ({
    dayIndex: idx + 1,
    label: `Day ${idx + 1} (${s.created_at.slice(5, 10)})`,
    sessionId: s.session_id,
    sessionPath: s.session_path,
    title: s.title,
    date: s.created_at.slice(0, 10),
    verdict: verdictMap.get(idx + 1) || ('PENDING' as const),
  }));

  const visualGroups = aiRes.visualComparisonStrip
    .map((grp, gIdx) => {
      const validItems = grp.items
        .map((item, iIdx) => {
          const targetSession =
            sorted.find((s) => s.session_path === item.sessionPath) || sorted[item.dayIndex - 1];
          if (!targetSession) return null;
          const entry = targetSession.entries.find((e) => e.id === item.entryId);
          if (!entry || !entry.image_path) return null;
          const box = clampCropBox(item.bounding_box);
          return {
            id: makeId(`cmp_vis_${gIdx}_${iIdx}`),
            dayIndex: item.dayIndex,
            dayLabel: `Day ${item.dayIndex} (${targetSession.created_at.slice(5, 10)})`,
            sessionPath: targetSession.session_path,
            entryId: entry.id,
            imageFile: entry.image_file || '',
            caption: item.caption || entry.caption || '',
            crop: {
              source: 'ai' as const,
              aspectRatio: '4:3' as const,
              rotation: 0,
              zoom: 1,
              cropBox: box,
              aiSuggestedCropBox: box,
              aiSubjectLabel: grp.groupTitle,
              updatedAt: nowIso,
            },
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      if (validItems.length === 0) return null;
      return {
        id: makeId(`grp_${gIdx}`),
        groupTitle: grp.groupTitle,
        items: validItems,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const from = sorted[0]?.created_at?.slice(0, 10) || '';
  const to = sorted[sorted.length - 1]?.created_at?.slice(0, 10) || '';

  return MultiDayComparisonReportSchema.parse({
    schemaVersion: 1,
    id: makeId('cmp'),
    createdAt: nowIso,
    updatedAt: nowIso,
    title: aiRes.title || `Báo cáo So sánh Đa ngày — ${project}`,
    project: aiRes.project || project,
    dateRange: { from, to },
    sessions: sessionRefs,
    adjustmentTimeline: aiRes.adjustmentTimeline,
    parameterMatrix: aiRes.parameterMatrix.map((row, idx) => ({
      ...row,
      id: makeId(`pm_${idx}`),
    })),
    visualComparisonStrip: visualGroups,
    synthesis: {
      ...aiRes.synthesis,
      recommendedOptimalParameters: aiRes.synthesis.recommendedOptimalParameters.map((opt, idx) => ({
        ...opt,
        id: makeId(`opt_${idx}`),
      })),
    },
  });
}
