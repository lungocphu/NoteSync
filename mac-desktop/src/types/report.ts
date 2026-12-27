import { z } from 'zod';

// ============================================================================
// AI Provider & Auth Configuration
// ============================================================================

export type AIProviderType =
  | 'gemini'
  | 'openai'
  | 'meta_muse'
  | 'claude'
  | 'openai_compatible';
export type GeminiAuthMode = 'oauth' | 'api_key';
export type ReportLanguage = 'vi' | 'en' | 'bilingual';

export interface AIProviderConfig {
  provider: AIProviderType;
  geminiAuthMode: GeminiAuthMode;
  geminiApiKey: string;
  geminiModel: string;
  geminiOAuthClientId: string;
  geminiProjectId: string;
  chatgptApiKey: string;
  chatgptModel: string;
  museApiKey: string;
  museBaseUrl: string;
  museModel: string;
  claudeApiKey: string;
  claudeModel: string;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiModel: string;
  reportLanguage: ReportLanguage;
}

export interface GeminiOAuthAccount {
  accessToken: string;
  expiresAt: number;
  email?: string;
  name?: string;
}

// ============================================================================
// Module 2: Non-Destructive Image Crop Metadata
// ============================================================================

export type CropAspectPreset = 'free' | '16:9' | '4:3' | '1:1';

export const NormalizedCropBoxSchema = z.object({
  x: z.number().min(0).max(1000).default(0),
  y: z.number().min(0).max(1000).default(0),
  width: z.number().min(10).max(1000).default(1000),
  height: z.number().min(10).max(1000).default(1000),
});
export type NormalizedCropBox = z.infer<typeof NormalizedCropBoxSchema>;

export const ReportImageCropMetaSchema = z.object({
  source: z.enum(['ai', 'manual']).default('ai'),
  aspectRatio: z.enum(['free', '16:9', '4:3', '1:1']).default('4:3'),
  rotation: z.number().min(-360).max(360).default(0),
  zoom: z.number().min(0.25).max(5).default(1),
  cropBox: NormalizedCropBoxSchema.default({ x: 0, y: 0, width: 1000, height: 1000 }),
  aiSuggestedCropBox: NormalizedCropBoxSchema.optional(),
  aiSubjectLabel: z.string().optional(),
  updatedAt: z.string().default(() => new Date().toISOString()),
});
export type ReportImageCropMeta = z.infer<typeof ReportImageCropMetaSchema>;

export const ReportVisualItemSchema = z.object({
  id: z.string(),
  sectionId: z.string().default('visual_evidence'),
  sessionPath: z.string(),
  entryId: z.string(),
  imageFile: z.string().default(''),
  caption: z.string().default(''),
  relevanceScore: z.number().min(0).max(1).optional(),
  role: z.enum(['before', 'after', 'sample', 'detail', 'evidence']).optional(),
  crop: ReportImageCropMetaSchema,
});
export type ReportVisualItem = z.infer<typeof ReportVisualItemSchema>;

// ============================================================================
// Module 1: Daily Test Report (A4 Landscape)
// ============================================================================

export const ReportVerdictSchema = z.enum(['PASS', 'FAIL', 'PENDING']);
export type ReportVerdict = z.infer<typeof ReportVerdictSchema>;

export const ReportParameterStatusSchema = z.enum(['OK', 'WARN', 'NG', 'INFO']);
export type ReportParameterStatus = z.infer<typeof ReportParameterStatusSchema>;

export const ReportParameterRowSchema = z.object({
  id: z.string(),
  group: z.string().default('General'),
  name: z.string(),
  unit: z.string().default(''),
  target: z.string().default(''),
  actual: z.string().default(''),
  status: ReportParameterStatusSchema.default('INFO'),
  note: z.string().default(''),
});
export type ReportParameterRow = z.infer<typeof ReportParameterRowSchema>;

export const ReportIssueStatusSchema = z.enum(['RESOLVED', 'MONITORING', 'OPEN']);
export type ReportIssueStatus = z.infer<typeof ReportIssueStatusSchema>;

export const ReportIssueRowSchema = z.object({
  id: z.string(),
  timestamp: z.string().default(''),
  symptom: z.string().default(''),
  rootCause: z.string().default(''),
  adjustment: z.string().default(''),
  result: z.string().default(''),
  status: ReportIssueStatusSchema.default('OPEN'),
});
export type ReportIssueRow = z.infer<typeof ReportIssueRowSchema>;

export const ReportActionPrioritySchema = z.enum(['HIGH', 'MEDIUM', 'LOW']);
export type ReportActionPriority = z.infer<typeof ReportActionPrioritySchema>;

export const ReportActionRowSchema = z.object({
  id: z.string(),
  action: z.string(),
  owner: z.string().default(''),
  dueDate: z.string().default(''),
  priority: ReportActionPrioritySchema.default('MEDIUM'),
});
export type ReportActionRow = z.infer<typeof ReportActionRowSchema>;

export const ReportCustomSectionSchema = z.object({
  sectionId: z.string(),
  title: z.string(),
  kind: z.enum(['table', 'bullets', 'narrative', 'key_value']).default('narrative'),
  rows: z.array(z.array(z.string())).optional(),
  bullets: z.array(z.string()).optional(),
  narrative: z.string().optional(),
  kvPairs: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
});
export type ReportCustomSection = z.infer<typeof ReportCustomSectionSchema>;

export const ReportMetadataSchema = z.object({
  reportTitle: z.string().default('Daily Test Report'),
  project: z.string().default('General'),
  testDate: z.string().default(''),
  lineOrEquipment: z.string().default(''),
  versionOrBatch: z.string().default(''),
  preparedBy: z.string().default(''),
  verdict: ReportVerdictSchema.default('PENDING'),
  verdictNote: z.string().default(''),
});
export type ReportMetadata = z.infer<typeof ReportMetadataSchema>;

export const ReportExecutiveSummarySchema = z.object({
  objective: z.string().default(''),
  keyOutcome: z.string().default(''),
  highlights: z.array(z.string()).default([]),
});
export type ReportExecutiveSummary = z.infer<typeof ReportExecutiveSummarySchema>;

export const DailyTestReportSchema = z.object({
  schemaVersion: z.number().default(1),
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  sourceSessionIds: z.array(z.string()).default([]),
  sourceSessionPaths: z.array(z.string()).default([]),
  templateId: z.string().default('daily_trial_line'),
  templateSelectionReason: z.string().default(''),
  panelGuideId: z.string().optional(),
  metadata: ReportMetadataSchema,
  executiveSummary: ReportExecutiveSummarySchema,
  parameters: z.array(ReportParameterRowSchema).default([]),
  issuesAndAdjustments: z.array(ReportIssueRowSchema).default([]),
  visualEvidence: z.array(ReportVisualItemSchema).default([]),
  customSections: z.array(ReportCustomSectionSchema).default([]),
  nextActions: z.array(ReportActionRowSchema).default([]),
});
export type DailyTestReport = z.infer<typeof DailyTestReportSchema>;

export interface SavedReportSummary {
  id: string;
  title: string;
  project: string;
  testDate: string;
  verdict: ReportVerdict;
  templateId: string;
  updatedAt: string;
  sourceSessionId?: string;
}

// ============================================================================
// Module 3: Dynamic Form Selector & Reusable Template Engine
// ============================================================================

export type TemplateCategory =
  | 'daily_trial'
  | 'lab_formulation'
  | 'troubleshooting'
  | 'executive_one_pager'
  | 'custom';

export type TemplateSectionKind =
  | 'summary'
  | 'parameters_table'
  | 'issues_table'
  | 'image_grid'
  | 'before_after'
  | 'key_value'
  | 'narrative'
  | 'custom_table'
  | 'next_actions';

export const TemplateTableColumnSchema = z.object({
  key: z.string(),
  label: z.string(),
  widthPct: z.number().min(5).max(80).default(20),
  numeric: z.boolean().default(false),
});
export type TemplateTableColumn = z.infer<typeof TemplateTableColumnSchema>;

export const TemplateSectionSchema = z.object({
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
  tableColumns: z.array(TemplateTableColumnSchema).optional(),
  imageGridConfig: z
    .object({
      columns: z.number().min(1).max(4).default(2),
      defaultAspect: z.enum(['free', '16:9', '4:3', '1:1']).default('4:3'),
      maxImages: z.number().min(1).max(12).default(4),
    })
    .optional(),
});
export type TemplateSection = z.infer<typeof TemplateSectionSchema>;

export const TemplateLayoutColumnSchema = z.object({
  span: z.number().min(1).max(12).default(12),
  sectionId: z.string(),
});
export type TemplateLayoutColumn = z.infer<typeof TemplateLayoutColumnSchema>;

export const TemplateLayoutRowSchema = z.object({
  id: z.string(),
  columns: z.array(TemplateLayoutColumnSchema).min(1),
});
export type TemplateLayoutRow = z.infer<typeof TemplateLayoutRowSchema>;

export const ReportTemplateSchemaZod = z.object({
  id: z.string(),
  name: z.string(),
  category: z
    .enum([
      'daily_trial',
      'lab_formulation',
      'troubleshooting',
      'executive_one_pager',
      'custom',
    ])
    .default('custom'),
  isBuiltIn: z.boolean().default(false),
  description: z.string().default(''),
  matchKeywords: z.array(z.string()).default([]),
  updatedAt: z.string().optional(),
  pageConfig: z.object({
    size: z.literal('A4').default('A4'),
    orientation: z.literal('landscape').default('landscape'),
    marginMm: z.number().min(5).max(25).default(10),
    accentColor: z.string().default('#2563EB'),
    headerStyle: z.enum(['compact', 'banner', 'minimal']).default('banner'),
    showPageNumbers: z.boolean().default(true),
    maxPagesHint: z.number().min(0).max(10).default(0),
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
  layoutRows: z.array(TemplateLayoutRowSchema).min(1),
  sections: z.array(TemplateSectionSchema).min(1),
  sourceFileMeta: z
    .object({
      fileName: z.string(),
      fileType: z.string(),
      importedAt: z.string(),
    })
    .optional(),
});
export type ReportTemplateSchema = z.infer<typeof ReportTemplateSchemaZod>;

// ============================================================================
// Module 4: Multi-Day Review, Adjustment Tracking & Comparison Report
// ============================================================================

export const ComparisonSessionRefSchema = z.object({
  dayIndex: z.number().min(1),
  label: z.string(),
  sessionId: z.string(),
  sessionPath: z.string(),
  title: z.string(),
  date: z.string(),
  verdict: ReportVerdictSchema.default('PENDING'),
});
export type ComparisonSessionRef = z.infer<typeof ComparisonSessionRefSchema>;

export const AdjustmentTimelineItemSchema = z.object({
  dayIndex: z.number().min(1),
  date: z.string(),
  sessionTitle: z.string().default(''),
  changesMade: z.array(z.string()).default([]),
  intent: z.string().default(''),
  observedImpact: z.string().default(''),
  trend: z.enum(['IMPROVED', 'REGRESSED', 'NEUTRAL']).default('NEUTRAL'),
});
export type AdjustmentTimelineItem = z.infer<typeof AdjustmentTimelineItemSchema>;

export type DeltaDirection =
  | 'UP_BETTER'
  | 'DOWN_BETTER'
  | 'UP_WORSE'
  | 'DOWN_WORSE'
  | 'CHANGED'
  | 'NONE';

export const ParameterDayValueSchema = z.object({
  dayIndex: z.number().min(1),
  rawValue: z.string().default('—'),
  numericValue: z.number().nullable().default(null),
  status: ReportParameterStatusSchema.default('INFO'),
  deltaFromPrev: z.string().nullable().default(null),
  deltaDirection: z
    .enum(['UP_BETTER', 'DOWN_BETTER', 'UP_WORSE', 'DOWN_WORSE', 'CHANGED', 'NONE'])
    .default('NONE'),
});
export type ParameterDayValue = z.infer<typeof ParameterDayValueSchema>;

export const ParameterComparisonRowSchema = z.object({
  id: z.string(),
  parameterName: z.string(),
  unit: z.string().default(''),
  target: z.string().default(''),
  valuesByDay: z.array(ParameterDayValueSchema).default([]),
});
export type ParameterComparisonRow = z.infer<typeof ParameterComparisonRowSchema>;

export const VisualComparisonItemSchema = z.object({
  id: z.string(),
  dayIndex: z.number().min(1),
  dayLabel: z.string(),
  sessionPath: z.string(),
  entryId: z.string(),
  imageFile: z.string().default(''),
  caption: z.string().default(''),
  crop: ReportImageCropMetaSchema,
});
export type VisualComparisonItem = z.infer<typeof VisualComparisonItemSchema>;

export const VisualComparisonGroupSchema = z.object({
  id: z.string(),
  groupTitle: z.string(),
  items: z.array(VisualComparisonItemSchema).default([]),
});
export type VisualComparisonGroup = z.infer<typeof VisualComparisonGroupSchema>;

export const OptimalParameterRecommendationSchema = z.object({
  id: z.string(),
  name: z.string(),
  recommendedValue: z.string(),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
  rationale: z.string().default(''),
});
export type OptimalParameterRecommendation = z.infer<typeof OptimalParameterRecommendationSchema>;

export const MultiDayComparisonReportSchema = z.object({
  schemaVersion: z.number().default(1),
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  title: z.string(),
  project: z.string().default('General'),
  dateRange: z.object({
    from: z.string().default(''),
    to: z.string().default(''),
  }),
  sessions: z.array(ComparisonSessionRefSchema).default([]),
  adjustmentTimeline: z.array(AdjustmentTimelineItemSchema).default([]),
  parameterMatrix: z.array(ParameterComparisonRowSchema).default([]),
  visualComparisonStrip: z.array(VisualComparisonGroupSchema).default([]),
  synthesis: z.object({
    executiveSummary: z.string().default(''),
    convergedFindings: z.array(z.string()).default([]),
    openIssues: z.array(z.string()).default([]),
    recommendedOptimalParameters: z.array(OptimalParameterRecommendationSchema).default([]),
  }),
});
export type MultiDayComparisonReport = z.infer<typeof MultiDayComparisonReportSchema>;

export interface SavedComparisonSummary {
  id: string;
  title: string;
  project: string;
  sessionCount: number;
  from: string;
  to: string;
  updatedAt: string;
}

// ============================================================================
// Control Panel / HMI Visual Reading Guide
// ============================================================================

export const PanelReadingRegionSchema = z.object({
  id: z.string(),
  index: z.number().min(1),
  parameterName: z.string().min(1),
  unit: z.string().default(''),
  target: z.string().default(''),
  group: z.string().default('HMI Panel'),
  readingHint: z.string().default(''),
  box: NormalizedCropBoxSchema,
});
export type PanelReadingRegion = z.infer<typeof PanelReadingRegionSchema>;

export const ControlPanelGuideSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  machineOrLine: z.string().default(''),
  description: z.string().default(''),
  globalInstructions: z.string().default(''),
  referenceImageDataUrl: z.string().default(''),
  regions: z.array(PanelReadingRegionSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ControlPanelGuide = z.infer<typeof ControlPanelGuideSchema>;

// ============================================================================
// Intelligence Hub: NotebookLM Bridge & Gemini FileSearch / Deep Research
// ============================================================================

export const TopicIndexedSessionMetaSchema = z.object({
  updatedAt: z.string(),
  documentName: z.string().optional(),
  imageDocNames: z.array(z.string()).optional(),
});
export type TopicIndexedSessionMeta = z.infer<typeof TopicIndexedSessionMetaSchema>;

export const TopicUploadedSopSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  documentName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().optional(),
  uploadedAt: z.string(),
});
export type TopicUploadedSop = z.infer<typeof TopicUploadedSopSchema>;

export const TopicNotebookRecordSchema = z.object({
  topicKey: z.string(),
  topicLabel: z.string(),
  notebookLmUrl: z.string().optional(),
  livingDocId: z.string().optional(),
  livingDocUrl: z.string().optional(),
  livingDocName: z.string().optional(),
  livingSheetId: z.string().optional(),
  livingSheetUrl: z.string().optional(),
  livingSheetName: z.string().optional(),
  livingMarkdownId: z.string().optional(),
  livingMarkdownUrl: z.string().optional(),
  lastLivingExportAt: z.string().optional(),
  lastLivingSessionCount: z.number().optional(),
  fileSearchStoreName: z.string().optional(),
  fileSearchStoreDisplayName: z.string().optional(),
  indexedSessions: z.record(z.string(), TopicIndexedSessionMetaSchema).default({}),
  uploadedSops: z.array(TopicUploadedSopSchema).default([]),
  lastIndexedAt: z.string().optional(),
  updatedAt: z.string(),
});
export type TopicNotebookRecord = z.infer<typeof TopicNotebookRecordSchema>;

export const TopicNotebooksStoreSchema = z.object({
  updatedAt: z.string(),
  items: z.record(z.string(), TopicNotebookRecordSchema).default({}),
});
export type TopicNotebooksStore = z.infer<typeof TopicNotebooksStoreSchema>;

export const RAGCitationSchema = z.object({
  title: z.string(),
  fileName: z.string().optional(),
  source: z.string().optional(),
  mediaId: z.string().optional(),
});
export type RAGCitation = z.infer<typeof RAGCitationSchema>;

export interface AnalystChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: RAGCitation[];
  interactionId?: string;
  createdAt: string;
}

export const SavedDeepAnalysisSchema = z.object({
  id: z.string(),
  topicKey: z.string(),
  topicLabel: z.string(),
  mode: z.enum(['rag_chat', 'deep_research']),
  engine: z
    .enum([
      'local_ollama',
      'gemini_cloud',
      'chatgpt',
      'meta_muse',
      'claude',
      'openai_compatible',
    ])
    .optional(),
  syncToCloud: z.boolean().optional(),
  agentOrModel: z.string(),
  title: z.string(),
  prompt: z.string(),
  markdown: z.string(),
  citations: z.array(RAGCitationSchema).default([]),
  interactionId: z.string().optional(),
  status: z.enum(['completed', 'in_progress', 'failed', 'cancelled']).default('completed'),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SavedDeepAnalysis = z.infer<typeof SavedDeepAnalysisSchema>;

export const DeepAnalysesStoreSchema = z.object({
  updatedAt: z.string(),
  items: z.array(SavedDeepAnalysisSchema).default([]),
});
export type DeepAnalysesStore = z.infer<typeof DeepAnalysesStoreSchema>;

export const LocalSopDocumentSchema = z.object({
  id: z.string(),
  topicKey: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  textContent: z.string(),
  sizeBytes: z.number().default(0),
  addedAt: z.string(),
  syncedToGeminiDocName: z.string().optional(),
});
export type LocalSopDocument = z.infer<typeof LocalSopDocumentSchema>;
