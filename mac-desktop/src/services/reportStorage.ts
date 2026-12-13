import { invoke } from '@tauri-apps/api/core';
import type {
  ControlPanelGuide,
  DailyTestReport,
  DeepAnalysesStore,
  LocalSopDocument,
  MultiDayComparisonReport,
  ReportTemplateSchema,
  SavedComparisonSummary,
  SavedDeepAnalysis,
  SavedReportSummary,
  TopicNotebookRecord,
  TopicNotebooksStore,
} from '../types/report';
import {
  ControlPanelGuideSchema,
  DailyTestReportSchema,
  DeepAnalysesStoreSchema,
  LocalSopDocumentSchema,
  MultiDayComparisonReportSchema,
  ReportTemplateSchemaZod,
  TopicNotebooksStoreSchema,
} from '../types/report';

const LS_REPORTS_INDEX = 'notesync_ai_reports_index_v1';
const LS_REPORT_PREFIX = 'notesync_ai_report_';
const LS_COMPARISONS_INDEX = 'notesync_comparisons_index_v1';
const LS_COMPARISON_PREFIX = 'notesync_comparison_';
const LS_CUSTOM_TEMPLATES = 'notesync_custom_report_templates_v1';
const LS_PANEL_GUIDES = 'notesync_panel_guides_v1';
const LS_TOPIC_NOTEBOOKS = 'notesync_topic_notebooks_v1';
const LS_DEEP_ANALYSES = 'notesync_deep_analyses_v1';
const LS_LOCAL_ANALYSES = 'notesync_local_deep_analyses_v1';
const LS_LOCAL_SOPS = 'notesync_local_sops_v1';

async function readReportsText(
  watchFolder: string | null,
  relativePath: string
): Promise<string | null> {
  if (!watchFolder) return null;
  try {
    return await invoke<string>('read_text_file', {
      filePath: `${watchFolder}/${relativePath}`,
    });
  } catch {
    return null;
  }
}

async function writeReportsText(
  watchFolder: string | null,
  folderName: string,
  fileName: string,
  content: string
): Promise<void> {
  if (!watchFolder) return;
  try {
    await invoke('write_session_text_file', {
      rootPath: watchFolder,
      folderName,
      fileName,
      content,
    });
  } catch {
    // Non-fatal; localStorage still acts as fallback
  }
}

// ============================================================================
// Daily Test Reports Storage (_reports/ai-reports/)
// ============================================================================

export async function listSavedReports(watchFolder: string | null): Promise<SavedReportSummary[]> {
  const raw = await readReportsText(watchFolder, '_reports/ai-reports-index.json');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as SavedReportSummary[];
      if (Array.isArray(parsed)) {
        return parsed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }
    } catch {
      // fallback to localStorage
    }
  }
  try {
    const lsRaw = localStorage.getItem(LS_REPORTS_INDEX);
    if (!lsRaw) return [];
    const parsed = JSON.parse(lsRaw) as SavedReportSummary[];
    return Array.isArray(parsed)
      ? parsed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      : [];
  } catch {
    return [];
  }
}

export async function loadSavedReport(
  watchFolder: string | null,
  reportId: string
): Promise<DailyTestReport | null> {
  const raw = await readReportsText(watchFolder, `_reports/ai-reports/${reportId}.json`);
  const source = raw ?? localStorage.getItem(`${LS_REPORT_PREFIX}${reportId}`);
  if (!source) return null;
  try {
    const parsed = DailyTestReportSchema.safeParse(JSON.parse(source));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function saveDailyReport(
  watchFolder: string | null,
  report: DailyTestReport
): Promise<DailyTestReport> {
  const updated: DailyTestReport = {
    ...report,
    updatedAt: new Date().toISOString(),
  };
  const payload = JSON.stringify(updated, null, 2);

  await writeReportsText(watchFolder, '_reports/ai-reports', `${updated.id}.json`, payload);
  if (payload.length <= 1_500_000) {
    try {
      localStorage.setItem(`${LS_REPORT_PREFIX}${updated.id}`, payload);
    } catch {
      // Ignore quota errors
    }
  }

  const index = await listSavedReports(watchFolder);
  const summary: SavedReportSummary = {
    id: updated.id,
    title: updated.metadata.reportTitle || 'Untitled Report',
    project: updated.metadata.project || 'General',
    testDate: updated.metadata.testDate || updated.createdAt.slice(0, 10),
    verdict: updated.metadata.verdict,
    templateId: updated.templateId,
    updatedAt: updated.updatedAt,
    sourceSessionId: updated.sourceSessionIds[0],
  };
  const nextIndex = [summary, ...index.filter((r) => r.id !== updated.id)].slice(0, 100);
  const indexPayload = JSON.stringify(nextIndex, null, 2);
  await writeReportsText(watchFolder, '_reports', 'ai-reports-index.json', indexPayload);
  try {
    localStorage.setItem(LS_REPORTS_INDEX, indexPayload);
  } catch {
    // Ignore quota errors
  }

  return updated;
}

export async function deleteSavedReport(
  watchFolder: string | null,
  reportId: string
): Promise<void> {
  localStorage.removeItem(`${LS_REPORT_PREFIX}${reportId}`);
  const index = await listSavedReports(watchFolder);
  const nextIndex = index.filter((r) => r.id !== reportId);
  const indexPayload = JSON.stringify(nextIndex, null, 2);
  await writeReportsText(watchFolder, '_reports', 'ai-reports-index.json', indexPayload);
  try {
    localStorage.setItem(LS_REPORTS_INDEX, indexPayload);
  } catch {
    // Ignore
  }
}

// ============================================================================
// Custom Templates Library (_reports/templates.json)
// ============================================================================

interface StoredTemplatesBundle {
  updatedAt: string;
  templates: ReportTemplateSchema[];
}

export async function loadCustomTemplates(
  watchFolder: string | null
): Promise<ReportTemplateSchema[]> {
  const raw = await readReportsText(watchFolder, '_reports/templates.json');
  const sources = [raw, localStorage.getItem(LS_CUSTOM_TEMPLATES)].filter(
    (x): x is string => Boolean(x)
  );

  for (const src of sources) {
    try {
      const parsed = JSON.parse(src) as StoredTemplatesBundle | ReportTemplateSchema[];
      const arr = Array.isArray(parsed) ? parsed : parsed.templates;
      if (!Array.isArray(arr)) continue;
      const valid: ReportTemplateSchema[] = [];
      for (const item of arr) {
        const res = ReportTemplateSchemaZod.safeParse(item);
        if (res.success) {
          valid.push({ ...res.data, isBuiltIn: false });
        }
      }
      return valid;
    } catch {
      // Try next source
    }
  }
  return [];
}

export async function saveCustomTemplates(
  watchFolder: string | null,
  templates: ReportTemplateSchema[]
): Promise<void> {
  const cleaned = templates.map((t) => ({
    ...t,
    isBuiltIn: false,
    updatedAt: t.updatedAt || new Date().toISOString(),
  }));
  const bundle: StoredTemplatesBundle = {
    updatedAt: new Date().toISOString(),
    templates: cleaned,
  };
  const payload = JSON.stringify(bundle, null, 2);
  await writeReportsText(watchFolder, '_reports', 'templates.json', payload);
  try {
    localStorage.setItem(LS_CUSTOM_TEMPLATES, payload);
  } catch {
    // Ignore
  }
}

export async function upsertCustomTemplate(
  watchFolder: string | null,
  template: ReportTemplateSchema
): Promise<ReportTemplateSchema[]> {
  const existing = await loadCustomTemplates(watchFolder);
  const nextItem: ReportTemplateSchema = {
    ...template,
    isBuiltIn: false,
    updatedAt: new Date().toISOString(),
  };
  const next = [nextItem, ...existing.filter((t) => t.id !== nextItem.id)];
  await saveCustomTemplates(watchFolder, next);
  return next;
}

export async function removeCustomTemplate(
  watchFolder: string | null,
  templateId: string
): Promise<ReportTemplateSchema[]> {
  const existing = await loadCustomTemplates(watchFolder);
  const next = existing.filter((t) => t.id !== templateId);
  await saveCustomTemplates(watchFolder, next);
  return next;
}

// ============================================================================
// Multi-Day Comparison Reports (_reports/comparisons/)
// ============================================================================

export async function listSavedComparisons(
  watchFolder: string | null
): Promise<SavedComparisonSummary[]> {
  const raw = await readReportsText(watchFolder, '_reports/comparisons-index.json');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as SavedComparisonSummary[];
      if (Array.isArray(parsed)) {
        return parsed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }
    } catch {
      // fallback
    }
  }
  try {
    const lsRaw = localStorage.getItem(LS_COMPARISONS_INDEX);
    if (!lsRaw) return [];
    const parsed = JSON.parse(lsRaw) as SavedComparisonSummary[];
    return Array.isArray(parsed)
      ? parsed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      : [];
  } catch {
    return [];
  }
}

export async function loadSavedComparison(
  watchFolder: string | null,
  comparisonId: string
): Promise<MultiDayComparisonReport | null> {
  const raw = await readReportsText(watchFolder, `_reports/comparisons/${comparisonId}.json`);
  const source = raw ?? localStorage.getItem(`${LS_COMPARISON_PREFIX}${comparisonId}`);
  if (!source) return null;
  try {
    const parsed = MultiDayComparisonReportSchema.safeParse(JSON.parse(source));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function saveComparisonReport(
  watchFolder: string | null,
  comparison: MultiDayComparisonReport
): Promise<MultiDayComparisonReport> {
  const updated: MultiDayComparisonReport = {
    ...comparison,
    updatedAt: new Date().toISOString(),
  };
  const payload = JSON.stringify(updated, null, 2);

  await writeReportsText(watchFolder, '_reports/comparisons', `${updated.id}.json`, payload);
  if (payload.length <= 1_500_000) {
    try {
      localStorage.setItem(`${LS_COMPARISON_PREFIX}${updated.id}`, payload);
    } catch {
      // Ignore
    }
  }

  const index = await listSavedComparisons(watchFolder);
  const summary: SavedComparisonSummary = {
    id: updated.id,
    title: updated.title,
    project: updated.project,
    sessionCount: updated.sessions.length,
    from: updated.dateRange.from,
    to: updated.dateRange.to,
    updatedAt: updated.updatedAt,
  };
  const nextIndex = [summary, ...index.filter((c) => c.id !== updated.id)].slice(0, 60);
  const indexPayload = JSON.stringify(nextIndex, null, 2);
  await writeReportsText(watchFolder, '_reports', 'comparisons-index.json', indexPayload);
  try {
    localStorage.setItem(LS_COMPARISONS_INDEX, indexPayload);
  } catch {
    // Ignore
  }

  return updated;
}

// ============================================================================
// Control Panel / HMI Visual Reading Guides (_reports/panel-guides.json)
// ============================================================================

interface StoredPanelGuidesBundle {
  updatedAt: string;
  guides: ControlPanelGuide[];
}

export async function loadControlPanelGuides(
  watchFolder: string | null
): Promise<ControlPanelGuide[]> {
  const raw = await readReportsText(watchFolder, '_reports/panel-guides.json');
  const sources = [raw, localStorage.getItem(LS_PANEL_GUIDES)].filter(
    (x): x is string => Boolean(x)
  );

  for (const src of sources) {
    try {
      const parsed = JSON.parse(src) as StoredPanelGuidesBundle | ControlPanelGuide[];
      const arr = Array.isArray(parsed) ? parsed : parsed.guides;
      if (!Array.isArray(arr)) continue;
      const valid: ControlPanelGuide[] = [];
      for (const item of arr) {
        const res = ControlPanelGuideSchema.safeParse(item);
        if (res.success) valid.push(res.data);
      }
      return valid.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch {
      // Try next source
    }
  }
  return [];
}

export async function saveControlPanelGuides(
  watchFolder: string | null,
  guides: ControlPanelGuide[]
): Promise<void> {
  const cleaned = guides.map((g) => ({
    ...g,
    updatedAt: g.updatedAt || new Date().toISOString(),
  }));
  const bundle: StoredPanelGuidesBundle = {
    updatedAt: new Date().toISOString(),
    guides: cleaned,
  };
  const payload = JSON.stringify(bundle, null, 2);
  await writeReportsText(watchFolder, '_reports', 'panel-guides.json', payload);
  try {
    localStorage.setItem(LS_PANEL_GUIDES, payload);
  } catch {
    // Ignore quota errors
  }
}

export async function upsertControlPanelGuide(
  watchFolder: string | null,
  guide: ControlPanelGuide
): Promise<ControlPanelGuide[]> {
  const existing = await loadControlPanelGuides(watchFolder);
  const nextItem: ControlPanelGuide = {
    ...guide,
    updatedAt: new Date().toISOString(),
  };
  const next = [nextItem, ...existing.filter((g) => g.id !== nextItem.id)];
  await saveControlPanelGuides(watchFolder, next);
  return next;
}

export async function removeControlPanelGuide(
  watchFolder: string | null,
  guideId: string
): Promise<ControlPanelGuide[]> {
  const existing = await loadControlPanelGuides(watchFolder);
  const next = existing.filter((g) => g.id !== guideId);
  await saveControlPanelGuides(watchFolder, next);
  return next;
}

// ============================================================================
// Intelligence Hub Storage (_reports/topic-notebooks.json & deep-analyses.json)
// ============================================================================

export function createEmptyTopicNotebookRecord(
  topicKey: string,
  topicLabel: string
): TopicNotebookRecord {
  return {
    topicKey,
    topicLabel,
    indexedSessions: {},
    uploadedSops: [],
    updatedAt: new Date(0).toISOString(),
  };
}

export function mergeTopicNotebooksStores(
  local: TopicNotebooksStore,
  remote: TopicNotebooksStore
): TopicNotebooksStore {
  const keys = new Set([...Object.keys(local.items || {}), ...Object.keys(remote.items || {})]);
  const items: Record<string, TopicNotebookRecord> = {};
  for (const key of keys) {
    const l = local.items?.[key];
    const r = remote.items?.[key];
    if (l && !r) {
      items[key] = l;
    } else if (r && !l) {
      items[key] = r;
    } else if (l && r) {
      const primary = (r.updatedAt || '') > (l.updatedAt || '') ? r : l;
      const secondary = primary === r ? l : r;
      const sopMap = new Map(secondary.uploadedSops.map((s) => [s.id, s]));
      for (const s of primary.uploadedSops) sopMap.set(s.id, s);
      items[key] = {
        ...secondary,
        ...primary,
        notebookLmUrl: primary.notebookLmUrl || secondary.notebookLmUrl,
        livingDocId: primary.livingDocId || secondary.livingDocId,
        livingDocUrl: primary.livingDocUrl || secondary.livingDocUrl,
        livingDocName: primary.livingDocName || secondary.livingDocName,
        livingSheetId: primary.livingSheetId || secondary.livingSheetId,
        livingSheetUrl: primary.livingSheetUrl || secondary.livingSheetUrl,
        livingSheetName: primary.livingSheetName || secondary.livingSheetName,
        fileSearchStoreName: primary.fileSearchStoreName || secondary.fileSearchStoreName,
        fileSearchStoreDisplayName:
          primary.fileSearchStoreDisplayName || secondary.fileSearchStoreDisplayName,
        indexedSessions: {
          ...(secondary.indexedSessions || {}),
          ...(primary.indexedSessions || {}),
        },
        uploadedSops: Array.from(sopMap.values()),
      };
    }
  }
  const latestTs =
    (remote.updatedAt || '') > (local.updatedAt || '') ? remote.updatedAt : local.updatedAt;
  return {
    updatedAt: latestTs || new Date().toISOString(),
    items,
  };
}

export async function loadTopicNotebooksStore(
  watchFolder: string | null
): Promise<TopicNotebooksStore> {
  const rawFile = await readReportsText(watchFolder, '_reports/topic-notebooks.json');
  const rawLs = localStorage.getItem(LS_TOPIC_NOTEBOOKS);
  const sources = [rawFile, rawLs].filter((s): s is string => Boolean(s));
  for (const src of sources) {
    try {
      const parsed = TopicNotebooksStoreSchema.safeParse(JSON.parse(src));
      if (parsed.success) return parsed.data;
    } catch {
      // try next
    }
  }
  return { updatedAt: '', items: {} };
}

export async function saveTopicNotebooksStore(
  watchFolder: string | null,
  store: TopicNotebooksStore
): Promise<void> {
  const normalized: TopicNotebooksStore = {
    updatedAt: store.updatedAt || new Date().toISOString(),
    items: store.items || {},
  };
  const payload = JSON.stringify(normalized, null, 2);
  await writeReportsText(watchFolder, '_reports', 'topic-notebooks.json', payload);
  try {
    localStorage.setItem(LS_TOPIC_NOTEBOOKS, payload);
  } catch {
    // Ignore quota errors
  }
}

export async function upsertTopicNotebook(
  watchFolder: string | null,
  topicKey: string,
  topicLabel: string,
  updater: (prev: TopicNotebookRecord) => TopicNotebookRecord
): Promise<TopicNotebookRecord> {
  const store = await loadTopicNotebooksStore(watchFolder);
  const existing = store.items[topicKey] || createEmptyTopicNotebookRecord(topicKey, topicLabel);
  const now = new Date().toISOString();
  const nextRecord: TopicNotebookRecord = {
    ...updater(existing),
    topicKey,
    topicLabel: topicLabel || existing.topicLabel,
    updatedAt: now,
  };
  await saveTopicNotebooksStore(watchFolder, {
    updatedAt: now,
    items: {
      ...store.items,
      [topicKey]: nextRecord,
    },
  });
  return nextRecord;
}

const MAX_SAVED_ANALYSES = 40;

export function mergeDeepAnalysesStores(
  local: DeepAnalysesStore,
  remote: DeepAnalysesStore
): DeepAnalysesStore {
  const map = new Map<string, SavedDeepAnalysis>();
  for (const item of [...(local.items || []), ...(remote.items || [])]) {
    const prev = map.get(item.id);
    if (!prev || (item.updatedAt || '') > (prev.updatedAt || '')) {
      map.set(item.id, item);
    }
  }
  const items = Array.from(map.values())
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
    .slice(0, MAX_SAVED_ANALYSES);
  const latestTs =
    (remote.updatedAt || '') > (local.updatedAt || '') ? remote.updatedAt : local.updatedAt;
  return {
    updatedAt: latestTs || new Date().toISOString(),
    items,
  };
}

export async function loadDeepAnalysesStore(
  watchFolder: string | null
): Promise<DeepAnalysesStore> {
  const rawFile = await readReportsText(watchFolder, '_reports/deep-analyses.json');
  const rawLs = localStorage.getItem(LS_DEEP_ANALYSES);
  const sources = [rawFile, rawLs].filter((s): s is string => Boolean(s));
  for (const src of sources) {
    try {
      const parsed = DeepAnalysesStoreSchema.safeParse(JSON.parse(src));
      if (parsed.success) {
        return {
          updatedAt: parsed.data.updatedAt,
          items: [...parsed.data.items].sort((a, b) =>
            (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
          ),
        };
      }
    } catch {
      // try next
    }
  }
  return { updatedAt: '', items: [] };
}

export async function saveDeepAnalysesStore(
  watchFolder: string | null,
  store: DeepAnalysesStore
): Promise<void> {
  const normalized: DeepAnalysesStore = {
    updatedAt: store.updatedAt || new Date().toISOString(),
    items: [...(store.items || [])]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, MAX_SAVED_ANALYSES),
  };
  const payload = JSON.stringify(normalized, null, 2);
  await writeReportsText(watchFolder, '_reports', 'deep-analyses.json', payload);
  try {
    localStorage.setItem(LS_DEEP_ANALYSES, payload);
  } catch {
    // Ignore quota errors
  }
}

export async function upsertDeepAnalysis(
  watchFolder: string | null,
  analysis: SavedDeepAnalysis
): Promise<DeepAnalysesStore> {
  const store = await loadDeepAnalysesStore(watchFolder);
  const now = new Date().toISOString();
  const nextItem: SavedDeepAnalysis = { ...analysis, updatedAt: now };
  const nextStore: DeepAnalysesStore = {
    updatedAt: now,
    items: [nextItem, ...store.items.filter((i) => i.id !== analysis.id)].slice(
      0,
      MAX_SAVED_ANALYSES
    ),
  };
  await saveDeepAnalysesStore(watchFolder, nextStore);
  return nextStore;
}

export async function deleteDeepAnalysis(
  watchFolder: string | null,
  id: string
): Promise<DeepAnalysesStore> {
  const store = await loadDeepAnalysesStore(watchFolder);
  const now = new Date().toISOString();
  const nextStore: DeepAnalysesStore = {
    updatedAt: now,
    items: store.items.filter((i) => i.id !== id),
  };
  await saveDeepAnalysesStore(watchFolder, nextStore);
  return nextStore;
}

// ============================================================================
// Local-Only Privacy Analyses & Local SOP Storage (NOT synced to Drive)
// ============================================================================

async function loadLocalOnlyAnalysesStore(watchFolder: string | null): Promise<DeepAnalysesStore> {
  const rawFile = await readReportsText(watchFolder, '_reports/local-deep-analyses.json');
  const rawLs = localStorage.getItem(LS_LOCAL_ANALYSES);
  const sources = [rawFile, rawLs].filter((s): s is string => Boolean(s));
  for (const src of sources) {
    try {
      const parsed = DeepAnalysesStoreSchema.safeParse(JSON.parse(src));
      if (parsed.success) {
        return {
          updatedAt: parsed.data.updatedAt,
          items: [...parsed.data.items].sort((a, b) =>
            (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
          ),
        };
      }
    } catch {
      // try next
    }
  }
  return { updatedAt: '', items: [] };
}

async function saveLocalOnlyAnalysesStore(
  watchFolder: string | null,
  store: DeepAnalysesStore
): Promise<void> {
  const normalized: DeepAnalysesStore = {
    updatedAt: store.updatedAt || new Date().toISOString(),
    items: [...(store.items || [])]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, 60),
  };
  const payload = JSON.stringify(normalized, null, 2);
  await writeReportsText(watchFolder, '_reports', 'local-deep-analyses.json', payload);
  try {
    localStorage.setItem(LS_LOCAL_ANALYSES, payload);
  } catch {
    // Ignore quota errors
  }
}

export async function loadAllAnalysesCombined(
  watchFolder: string | null
): Promise<SavedDeepAnalysis[]> {
  const [cloudStore, localStore] = await Promise.all([
    loadDeepAnalysesStore(watchFolder),
    loadLocalOnlyAnalysesStore(watchFolder),
  ]);
  const map = new Map<string, SavedDeepAnalysis>();
  for (const item of localStore.items) {
    map.set(item.id, { ...item, syncToCloud: false });
  }
  for (const item of cloudStore.items) {
    map.set(item.id, { ...item, syncToCloud: item.syncToCloud ?? true });
  }
  return Array.from(map.values()).sort((a, b) =>
    (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
  );
}

export async function saveAnalysisWithPrivacy(
  watchFolder: string | null,
  analysis: SavedDeepAnalysis
): Promise<SavedDeepAnalysis[]> {
  const now = new Date().toISOString();
  const isCloud = analysis.syncToCloud !== false;
  const normalized: SavedDeepAnalysis = {
    ...analysis,
    syncToCloud: isCloud,
    updatedAt: now,
  };

  if (isCloud) {
    await upsertDeepAnalysis(watchFolder, normalized);
    const localStore = await loadLocalOnlyAnalysesStore(watchFolder);
    if (localStore.items.some((i) => i.id === normalized.id)) {
      await saveLocalOnlyAnalysesStore(watchFolder, {
        updatedAt: now,
        items: localStore.items.filter((i) => i.id !== normalized.id),
      });
    }
  } else {
    const localStore = await loadLocalOnlyAnalysesStore(watchFolder);
    await saveLocalOnlyAnalysesStore(watchFolder, {
      updatedAt: now,
      items: [normalized, ...localStore.items.filter((i) => i.id !== normalized.id)],
    });
    const cloudStore = await loadDeepAnalysesStore(watchFolder);
    if (cloudStore.items.some((i) => i.id === normalized.id)) {
      await saveDeepAnalysesStore(watchFolder, {
        updatedAt: now,
        items: cloudStore.items.filter((i) => i.id !== normalized.id),
      });
    }
  }

  return loadAllAnalysesCombined(watchFolder);
}

export async function setAnalysisCloudSync(
  watchFolder: string | null,
  id: string,
  syncToCloud: boolean
): Promise<SavedDeepAnalysis[]> {
  const all = await loadAllAnalysesCombined(watchFolder);
  const target = all.find((i) => i.id === id);
  if (!target) return all;
  return saveAnalysisWithPrivacy(watchFolder, { ...target, syncToCloud });
}

export async function deleteAnyAnalysis(
  watchFolder: string | null,
  id: string
): Promise<SavedDeepAnalysis[]> {
  await deleteDeepAnalysis(watchFolder, id);
  const localStore = await loadLocalOnlyAnalysesStore(watchFolder);
  if (localStore.items.some((i) => i.id === id)) {
    await saveLocalOnlyAnalysesStore(watchFolder, {
      updatedAt: new Date().toISOString(),
      items: localStore.items.filter((i) => i.id !== id),
    });
  }
  return loadAllAnalysesCombined(watchFolder);
}

export async function loadAllLocalSops(watchFolder: string | null): Promise<LocalSopDocument[]> {
  const rawFile = await readReportsText(watchFolder, '_reports/local-sops.json');
  const rawLs = localStorage.getItem(LS_LOCAL_SOPS);
  const sources = [rawFile, rawLs].filter((s): s is string => Boolean(s));
  for (const src of sources) {
    try {
      const parsed = JSON.parse(src) as { items?: unknown[] } | unknown[];
      const arr = Array.isArray(parsed) ? parsed : parsed.items;
      if (!Array.isArray(arr)) continue;
      const valid: LocalSopDocument[] = [];
      for (const item of arr) {
        const res = LocalSopDocumentSchema.safeParse(item);
        if (res.success) valid.push(res.data);
      }
      return valid.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    } catch {
      // try next
    }
  }
  return [];
}

export async function loadLocalSops(
  watchFolder: string | null,
  topicKey: string
): Promise<LocalSopDocument[]> {
  const all = await loadAllLocalSops(watchFolder);
  if (topicKey === '__all__') return all;
  return all.filter((s) => s.topicKey === topicKey || s.topicKey === '__all__');
}

async function persistAllLocalSops(
  watchFolder: string | null,
  items: LocalSopDocument[]
): Promise<void> {
  const payload = JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2);
  await writeReportsText(watchFolder, '_reports', 'local-sops.json', payload);
  try {
    localStorage.setItem(LS_LOCAL_SOPS, payload);
  } catch {
    // Ignore quota errors
  }
}

export async function saveLocalSop(
  watchFolder: string | null,
  sop: LocalSopDocument
): Promise<LocalSopDocument[]> {
  const all = await loadAllLocalSops(watchFolder);
  const next = [sop, ...all.filter((s) => s.id !== sop.id)];
  await persistAllLocalSops(watchFolder, next);
  return loadLocalSops(watchFolder, sop.topicKey);
}

export async function deleteLocalSop(
  watchFolder: string | null,
  sopId: string,
  topicKey: string
): Promise<LocalSopDocument[]> {
  const all = await loadAllLocalSops(watchFolder);
  const next = all.filter((s) => s.id !== sopId);
  await persistAllLocalSops(watchFolder, next);
  return loadLocalSops(watchFolder, topicKey);
}
