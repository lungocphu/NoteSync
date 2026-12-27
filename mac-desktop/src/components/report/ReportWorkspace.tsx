import React, { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileSpreadsheet,
  GitCompare,
  KeyRound,
  LayoutTemplate,
  Loader2,
  LogIn,
  LogOut,
  Monitor,
  PanelRightClose,
  Presentation,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import type { ResolvedEntry, SessionDetail, SessionSummary, SlideDeck } from '../../types';
import type {
  AIProviderConfig,
  ControlPanelGuide,
  DailyTestReport,
  GeminiOAuthAccount,
  MultiDayComparisonReport,
  ReportTemplateSchema,
  ReportVisualItem,
  SavedReportSummary,
} from '../../types/report';
import {
  authorizeGeminiAccount,
  autoActivateLocalAIIfUnconfigured,
  CHATGPT_MODEL_OPTIONS,
  CLAUDE_MODEL_OPTIONS,
  GEMINI_MODEL_OPTIONS,
  getAIStatusLabel,
  getStoredGeminiAccount,
  isAIConfigured,
  isProviderConfigured,
  loadAIConfig,
  MUSE_MODEL_OPTIONS,
  saveAIConfig,
  signOutGeminiAccount,
  testAIConnection,
} from '../../services/aiClient';
import {
  DEFAULT_OLLAMA_V1_URL,
  detectLocalOllama,
  ensureOllamaRunning,
  isLocalEndpointUrl,
  type OllamaHealthInfo,
  pickBestLocalModel,
} from '../../services/localOllamaService';
import {
  buildFallbackDailyReport,
  generateDailyTestReport,
  refineDailyTestReport,
  runAiVisionAutoCrop,
} from '../../services/aiReportService';
import {
  deleteSavedReport,
  listSavedReports,
  loadControlPanelGuides,
  loadCustomTemplates,
  loadSavedReport,
  saveDailyReport,
} from '../../services/reportStorage';
import {
  getAllTemplates,
  resolveTemplateById,
} from '../../services/templateAnalyzer';
import { SlideReportEditor } from '../SlideReportEditor';
import { A4Preview } from './A4Preview';
import { ImageCropModal } from './ImageCropModal';
import { TemplateManagerModal } from './TemplateManagerModal';
import { MultiDayComparison } from './MultiDayComparison';
import { ControlPanelGuideModal } from './ControlPanelGuideModal';
import { AIAnalystWorkspace } from './AIAnalystWorkspace';

const SELECTED_PANEL_GUIDE_KEY = 'notesync_selected_panel_guide_v1';

export type WorkspaceTab = 'slides' | 'daily_report' | 'multi_day' | 'ai_analyst';

interface ReportWorkspaceProps {
  activeTab: WorkspaceTab;
  onChangeTab: (tab: WorkspaceTab) => void;
  watchFolder: string | null;
  sessions: SessionSummary[];
  activeSession: SessionDetail | null;
  imageCache: Record<string, string>;
  getImageBase64: (path: string) => Promise<string | null>;
  // Slides props
  deck: SlideDeck;
  activeSlideId: string;
  onSelectSlide: (id: string) => void;
  onChangeDeck: (updater: (prev: SlideDeck) => SlideDeck) => void;
  onResetDeck: () => void;
  onPrintSlides: () => void;
  // A4 Report & Comparison state lifted for print container
  activeReport: DailyTestReport | null;
  onChangeActiveReport: (report: DailyTestReport | null) => void;
  activeComparison: MultiDayComparisonReport | null;
  onChangeActiveComparison: (cmp: MultiDayComparisonReport | null) => void;
  customTemplates: ReportTemplateSchema[];
  onChangeCustomTemplates: (list: ReportTemplateSchema[]) => void;
  onPrintA4Report: () => void;
  onPrintA4Comparison: () => void;
  onHide: () => void;
}

export const ReportWorkspace: React.FC<ReportWorkspaceProps> = ({
  activeTab,
  onChangeTab,
  watchFolder,
  sessions,
  activeSession,
  imageCache,
  getImageBase64,
  deck,
  activeSlideId,
  onSelectSlide,
  onChangeDeck,
  onResetDeck,
  onPrintSlides,
  activeReport,
  onChangeActiveReport,
  activeComparison,
  onChangeActiveComparison,
  customTemplates,
  onChangeCustomTemplates,
  onPrintA4Report,
  onPrintA4Comparison,
  onHide,
}) => {
  const [showAISettings, setShowAISettings] = useState(false);
  const [aiConfig, setAiConfig] = useState<AIProviderConfig>(() => loadAIConfig());
  const [oauthAccount, setOauthAccount] = useState<GeminiOAuthAccount | null>(() =>
    getStoredGeminiAccount()
  );
  const [oauthBusy, setOauthBusy] = useState(false);
  const [showOtherProviders, setShowOtherProviders] = useState<boolean>(
    () => loadAIConfig().provider === 'openai_compatible'
  );
  const [selectedDirectProvider, setSelectedDirectProvider] = useState<
    'openai' | 'meta_muse' | 'claude'
  >(() => {
    const p = loadAIConfig().provider;
    if (p === 'openai' || p === 'meta_muse' || p === 'claude') return p;
    return 'openai';
  });
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingAI, setTestingAI] = useState(false);
  const [ollamaInfo, setOllamaInfo] = useState<OllamaHealthInfo | null>(null);
  const [startingOllama, setStartingOllama] = useState(false);

  useEffect(() => {
    void autoActivateLocalAIIfUnconfigured().then((res) => {
      setOllamaInfo(res.health);
      if (res.activated) {
        setAiConfig(loadAIConfig());
      }
    });
  }, []);

  const refreshOllamaInfo = async () => {
    const h = await detectLocalOllama();
    setOllamaInfo(h);
    return h;
  };

  const handleActivateLocalOllama = async () => {
    setStartingOllama(true);
    setTestResult(null);
    try {
      const h = await ensureOllamaRunning();
      setOllamaInfo(h);
      const model = pickBestLocalModel(h.models);
      handleSaveSettings({
        ...aiConfig,
        provider: 'openai_compatible',
        openaiBaseUrl: DEFAULT_OLLAMA_V1_URL,
        openaiApiKey: 'ollama',
        openaiModel: model,
      });
      setTestResult({
        ok: true,
        message: `Đã tự động kết nối AI Nội bộ (${model}) · Chạy 100% offline trên máy Mac.`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Không khởi động được Ollama.',
      });
    } finally {
      setStartingOllama(false);
    }
  };

  const [savedReports, setSavedReports] = useState<SavedReportSummary[]>([]);
  const [generating, setGenerating] = useState(false);
  const [refiningBusy, setRefiningBusy] = useState(false);
  const [refinePrompt, setRefinePrompt] = useState('');
  const [previousReportSnapshot, setPreviousReportSnapshot] = useState<DailyTestReport | null>(
    null
  );
  const [croppingBusy, setCroppingBusy] = useState(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [showPhotoPicker, setShowPhotoPicker] = useState(false);
  const [showTemplateManager, setShowTemplateManager] = useState(false);
  const [showPanelGuideModal, setShowPanelGuideModal] = useState(false);
  const [panelGuides, setPanelGuides] = useState<ControlPanelGuide[]>([]);
  const [selectedPanelGuideId, setSelectedPanelGuideId] = useState<string | null>(() => {
    return localStorage.getItem(SELECTED_PANEL_GUIDE_KEY) || null;
  });
  const [selectedVisualForCrop, setSelectedVisualForCrop] = useState<ReportVisualItem | null>(
    null
  );
  const [reportSourceImages, setReportSourceImages] = useState<ResolvedEntry[] | null>(null);

  // If activeReport originates from a different session than activeSession, load its photo entries cleanly
  useEffect(() => {
    const srcPath = activeReport?.sourceSessionPaths[0];
    if (!srcPath || (activeSession && activeSession.session_path === srcPath)) {
      setReportSourceImages(null);
      return;
    }
    let cancelled = false;
    invoke<SessionDetail>('load_session_detail', { sessionPath: srcPath })
      .then((detail) => {
        if (!cancelled) {
          setReportSourceImages(
            detail.entries.filter((e) => e.type === 'image_note' && Boolean(e.image_path))
          );
        }
      })
      .catch(() => {
        if (!cancelled) setReportSourceImages(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeReport?.sourceSessionPaths, activeSession]);

  // Refresh saved reports, custom templates & HMI panel guides when watchFolder changes
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [reports, tpls, guides] = await Promise.all([
        listSavedReports(watchFolder),
        loadCustomTemplates(watchFolder),
        loadControlPanelGuides(watchFolder),
      ]);
      if (!cancelled) {
        setSavedReports(reports);
        onChangeCustomTemplates(tpls);
        setPanelGuides(guides);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [watchFolder, onChangeCustomTemplates]);

  const handleSelectPanelGuide = (id: string | null) => {
    setSelectedPanelGuideId(id);
    if (id) {
      localStorage.setItem(SELECTED_PANEL_GUIDE_KEY, id);
    } else {
      localStorage.removeItem(SELECTED_PANEL_GUIDE_KEY);
    }
  };

  const activePanelGuide = useMemo(
    () => panelGuides.find((g) => g.id === selectedPanelGuideId) || null,
    [panelGuides, selectedPanelGuideId]
  );

  // Debounced auto-save when user inline-edits activeReport
  useEffect(() => {
    if (!activeReport) return;
    const timer = window.setTimeout(() => {
      void saveDailyReport(watchFolder, activeReport).then(() =>
        listSavedReports(watchFolder).then(setSavedReports)
      );
    }, 900);
    return () => window.clearTimeout(timer);
  }, [activeReport, watchFolder]);

  const allTemplates = useMemo(() => getAllTemplates(customTemplates), [customTemplates]);
  const activeTemplate = useMemo(
    () => resolveTemplateById(activeReport?.templateId || 'daily_trial_line', customTemplates),
    [activeReport?.templateId, customTemplates]
  );

  const aiStatus = useMemo(
    () => getAIStatusLabel(aiConfig),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [aiConfig, oauthAccount]
  );

  const handleSaveSettings = (next: AIProviderConfig) => {
    setAiConfig(next);
    saveAIConfig(next);
    setTestResult(null);
  };

  const handleGoogleSignIn = async () => {
    setOauthBusy(true);
    setTestResult(null);
    try {
      const acct = await authorizeGeminiAccount(aiConfig.geminiOAuthClientId);
      setOauthAccount(acct);
      const updated = {
        ...aiConfig,
        provider: 'gemini' as const,
        geminiAuthMode: 'oauth' as const,
      };
      handleSaveSettings(updated);
      setTestResult({
        ok: true,
        message: `Đã kết nối tài khoản Google: ${acct.email || 'Authenticated'}`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleGoogleSignOut = () => {
    signOutGeminiAccount();
    setOauthAccount(null);
    setTestResult(null);
  };

  const handleTestAI = async () => {
    setTestingAI(true);
    setTestResult(null);
    const res = await testAIConnection(aiConfig);
    setTestResult({ ok: res.ok, message: res.message });
    setTestingAI(false);
  };

  const handleGenerateReport = async () => {
    if (!activeSession) {
      setReportError('Hãy chọn một phiên ghi chú ở cột giữa trước khi tạo báo cáo.');
      return;
    }
    if (!isAIConfigured(aiConfig)) {
      setShowAISettings(true);
      setReportError('Vui lòng đăng nhập Google Account hoặc nhập API Key trước khi chạy AI.');
      return;
    }

    setGenerating(true);
    setReportError(null);
    setProgressMsg('Đang thu thập dữ liệu phiên test...');
    try {
      const report = await generateDailyTestReport(activeSession, {
        allTemplates,
        panelGuide: activePanelGuide,
        imageCache,
        getImageBase64,
        onProgress: setProgressMsg,
      });
      const saved = await saveDailyReport(watchFolder, report);
      setPreviousReportSnapshot(null);
      onChangeActiveReport(saved);
      setSavedReports(await listSavedReports(watchFolder));
    } catch (err) {
      setReportError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
      setProgressMsg(null);
    }
  };

  const handleRefineReport = async (instructionText?: string) => {
    if (!activeReport || refiningBusy) return;
    const text = (instructionText ?? refinePrompt).trim();
    if (!text) return;
    if (!isAIConfigured(aiConfig)) {
      setShowAISettings(true);
      setReportError('Vui lòng cấu hình Google AI trước khi yêu cầu AI chỉnh sửa báo cáo.');
      return;
    }

    setRefiningBusy(true);
    setReportError(null);
    const snapshot = JSON.parse(JSON.stringify(activeReport)) as DailyTestReport;
    try {
      const updated = await refineDailyTestReport(activeReport, text, setProgressMsg);
      const saved = await saveDailyReport(watchFolder, updated);
      setPreviousReportSnapshot(snapshot);
      onChangeActiveReport(saved);
      setSavedReports(await listSavedReports(watchFolder));
      if (!instructionText) {
        setRefinePrompt('');
      }
    } catch (err) {
      setReportError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefiningBusy(false);
      setProgressMsg(null);
    }
  };

  const handleUndoRefine = async () => {
    if (!previousReportSnapshot) return;
    const restored = await saveDailyReport(watchFolder, previousReportSnapshot);
    onChangeActiveReport(restored);
    setPreviousReportSnapshot(null);
  };

  const handleQuickDraft = async () => {
    if (!activeSession) return;
    setReportError(null);
    setPreviousReportSnapshot(null);
    const draft = buildFallbackDailyReport(activeSession);
    const saved = await saveDailyReport(watchFolder, draft);
    onChangeActiveReport(saved);
    setSavedReports(await listSavedReports(watchFolder));
  };

  const handleLoadReport = async (id: string) => {
    if (!id) return;
    const loaded = await loadSavedReport(watchFolder, id);
    if (loaded) {
      setPreviousReportSnapshot(null);
      onChangeActiveReport(loaded);
      setReportError(null);
    }
  };

  const handleDeleteCurrentReport = async () => {
    if (!activeReport) return;
    await deleteSavedReport(watchFolder, activeReport.id);
    setPreviousReportSnapshot(null);
    onChangeActiveReport(null);
    setSavedReports(await listSavedReports(watchFolder));
  };

  const handleRunVisionAutoCropAll = async () => {
    if (!activeSession || !activeReport) return;
    if (!isAIConfigured(aiConfig)) {
      setShowAISettings(true);
      return;
    }
    setCroppingBusy(true);
    setReportError(null);
    setProgressMsg('AI Vision đang chọn ảnh & auto-crop...');
    try {
      const visuals = await runAiVisionAutoCrop(
        activeSession,
        {
          title: activeReport.metadata.reportTitle,
          summary: activeReport.executiveSummary.keyOutcome,
        },
        imageCache,
        getImageBase64,
        setProgressMsg
      );
      onChangeActiveReport({
        ...activeReport,
        visualEvidence: visuals,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      setReportError(err instanceof Error ? err.message : String(err));
    } finally {
      setCroppingBusy(false);
      setProgressMsg(null);
    }
  };

  const sessionImageEntries: ResolvedEntry[] = useMemo(
    () =>
      (activeSession?.entries || []).filter(
        (e) => e.type === 'image_note' && Boolean(e.image_path)
      ),
    [activeSession]
  );

  const handleAddSessionPhoto = (entry: ResolvedEntry) => {
    if (!activeReport || !activeSession) return;
    const newItem: ReportVisualItem = {
      id: `vis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sectionId: 'sec_visuals',
      sessionPath: activeSession.session_path,
      entryId: entry.id,
      imageFile: entry.image_file || '',
      caption: entry.caption || `Ảnh (${entry.timestamp})`,
      relevanceScore: 0.85,
      role: 'evidence',
      crop: {
        source: 'manual',
        aspectRatio: '4:3',
        rotation: 0,
        zoom: 1,
        cropBox: { x: 0, y: 0, width: 1000, height: 1000 },
        updatedAt: new Date().toISOString(),
      },
    };
    onChangeActiveReport({
      ...activeReport,
      visualEvidence: [...activeReport.visualEvidence, newItem],
      updatedAt: new Date().toISOString(),
    });
    setShowPhotoPicker(false);
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-slate-50">
      {/* Top Mode Bar (Light Mode) */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
          <button
            type="button"
            onClick={() => onChangeTab('slides')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              activeTab === 'slides'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Presentation className="h-3.5 w-3.5 text-amber-500" />
            Slides
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('daily_report')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              activeTab === 'daily_report'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-blue-600" />
            AI Daily Report (A4)
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('multi_day')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              activeTab === 'multi_day'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <GitCompare className="h-3.5 w-3.5 text-emerald-600" />
            Multi-Day Compare
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('ai_analyst')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              activeTab === 'ai_analyst'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BrainCircuit className="h-3.5 w-3.5 text-indigo-600" />
            AI Analyst &amp; NotebookLM
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowAISettings(true)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
              aiStatus.configured
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
            }`}
            title="Cấu hình Google Gemini Account / API Key"
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span className="max-w-[180px] truncate">{aiStatus.label}</span>
          </button>
          <button
            type="button"
            onClick={onHide}
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            title="Ẩn panel báo cáo"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Tab 1: Existing SlideReportEditor */}
      {activeTab === 'slides' && (
        <SlideReportEditor
          deck={deck}
          activeSlideId={activeSlideId}
          onSelectSlide={onSelectSlide}
          onChangeDeck={onChangeDeck}
          onResetDeck={onResetDeck}
          onPrintSlides={onPrintSlides}
          onHide={onHide}
        />
      )}

      {/* Tab 2: AI Daily Test Report (A4 Landscape) */}
      {activeTab === 'daily_report' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Action Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={generating || !activeSession}
                onClick={() => void handleGenerateReport()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {generating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {generating ? 'Đang tạo báo cáo...' : 'Tạo Báo Cáo AI (Từ Note hiện tại)'}
              </button>

              <button
                type="button"
                disabled={generating || !activeSession}
                onClick={() => void handleQuickDraft()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                title="Tạo bản nháp cấu trúc từ log mà không gọi AI"
              >
                <Wand2 className="h-3.5 w-3.5 text-slate-500" />
                Draft nhanh
              </button>

              {activeReport && activeSession && (
                <button
                  type="button"
                  disabled={croppingBusy}
                  onClick={() => void handleRunVisionAutoCropAll()}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  {croppingBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                  )}
                  AI Auto-Crop Ảnh
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeReport && (
                <div className="flex items-center gap-1.5">
                  <LayoutTemplate className="h-3.5 w-3.5 text-slate-500" />
                  <select
                    value={activeReport.templateId}
                    onChange={(e) =>
                      onChangeActiveReport({
                        ...activeReport,
                        templateId: e.target.value,
                        updatedAt: new Date().toISOString(),
                      })
                    }
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 outline-none focus:border-blue-500"
                    title={activeReport.templateSelectionReason || 'Đổi mẫu báo cáo'}
                  >
                    {allTemplates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} {t.isBuiltIn ? '' : '(Custom)'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowTemplateManager(true)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                title="Quản lý mẫu & Upload file (.pdf/.docx/.xlsx/.html/ảnh) để tạo Template mới"
              >
                <LayoutTemplate className="h-3.5 w-3.5 text-blue-600" />
                Templates / Import
              </button>

              <div className="flex items-center gap-1">
                <select
                  value={activePanelGuide?.id || ''}
                  onChange={(e) => handleSelectPanelGuide(e.target.value || null)}
                  className={`max-w-[175px] rounded-md border px-2 py-1 text-xs font-medium outline-none ${
                    activePanelGuide
                      ? 'border-amber-300 bg-amber-50 text-amber-900'
                      : 'border-slate-300 bg-white text-slate-700'
                  }`}
                  title="Chọn mẫu hướng dẫn đọc vị trí dữ liệu trên bảng điều khiển (HMI)"
                >
                  <option value="">Đọc HMI: Tự do</option>
                  {panelGuides.map((g) => (
                    <option key={g.id} value={g.id}>
                      HMI: {g.name} ({g.regions.length})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setShowPanelGuideModal(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  title="Thiết lập / chỉnh sửa hướng dẫn vị trí đọc thông số trên ảnh bảng điều khiển"
                >
                  <Monitor className="h-3.5 w-3.5 text-amber-700" />
                  Hướng dẫn HMI
                </button>
              </div>

              <select
                value={activeReport?.id || ''}
                onChange={(e) => void handleLoadReport(e.target.value)}
                className="max-w-[200px] rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 outline-none"
              >
                <option value="">Báo cáo đã lưu ({savedReports.length})</option>
                {savedReports.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.testDate} · {r.title}
                  </option>
                ))}
              </select>

              {activeReport && (
                <button
                  type="button"
                  onClick={() => void handleDeleteCurrentReport()}
                  className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                  title="Xóa báo cáo này khỏi danh sách đã lưu"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Progress / Error / AI Template Reason Banners */}
          {progressMsg && (
            <div className="flex items-center gap-2 border-b border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {progressMsg}
            </div>
          )}
          {reportError && (
            <div className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-800">
              <span className="flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {reportError}
              </span>
              <button
                type="button"
                onClick={() => setReportError(null)}
                className="text-rose-600 hover:text-rose-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {(activeReport?.templateSelectionReason || activePanelGuide) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1 text-[11px] text-slate-600">
              {activeReport?.templateSelectionReason ? (
                <span>
                  <strong className="text-blue-700">Form đang dùng ({activeTemplate.name}):</strong>{' '}
                  {activeReport.templateSelectionReason}
                </span>
              ) : (
                <span />
              )}
              {activePanelGuide && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-900">
                  <Monitor className="h-3 w-3 text-amber-700" />
                  Format HMI: {activePanelGuide.name} ({activePanelGuide.regions.length} ô thông số)
                </span>
              )}
            </div>
          )}

          {/* AI Refine Bar (Adjust current report via natural-language prompt) */}
          {activeReport && (
            <div className="border-b border-slate-200 bg-white px-3 py-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRefineReport();
                }}
                className="flex flex-wrap items-center gap-2"
              >
                <div className="flex min-w-[260px] flex-1 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 focus-within:border-blue-500 focus-within:bg-white">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                  <input
                    value={refinePrompt}
                    onChange={(e) => setRefinePrompt(e.target.value)}
                    disabled={refiningBusy}
                    placeholder="Yêu cầu AI điều chỉnh báo cáo... (VD: Dịch bảng sang Tiếng Việt, rút gọn ghi chú, lọc thông số chính)"
                    className="w-full bg-transparent text-xs text-slate-900 outline-none placeholder:text-slate-400"
                  />
                </div>
                <button
                  type="submit"
                  disabled={refiningBusy || !refinePrompt.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {refiningBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {refiningBusy ? 'Đang sửa...' : 'AI Chỉnh sửa'}
                </button>
                {previousReportSnapshot && (
                  <button
                    type="button"
                    disabled={refiningBusy}
                    onClick={() => void handleUndoRefine()}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    title="Khôi phục lại báo cáo ngay trước lần AI chỉnh sửa"
                  >
                    <Undo2 className="h-3.5 w-3.5" /> Hoàn tác
                  </button>
                )}
              </form>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] font-medium text-slate-500">Gợi ý nhanh:</span>
                {[
                  'Dịch toàn bộ nội dung & bảng thông số sang Tiếng Việt chuẩn kỹ thuật',
                  'Dịch toàn bộ báo cáo sang Tiếng Anh kỹ thuật',
                  'Rút gọn cột Ghi chú thật súc tích dưới 8 từ mỗi dòng',
                  'Chỉ giữ lại các thông số chính (Brix, Nhiệt độ, Áp suất) và các mục NG/WARN',
                ].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={refiningBusy}
                    onClick={() => void handleRefineReport(chip)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10.5px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* A4 Preview or Empty State */}
          {activeReport ? (
            <A4Preview
              report={activeReport}
              template={activeTemplate}
              imageCache={imageCache}
              getImageBase64={getImageBase64}
              onChangeReport={(updater) => onChangeActiveReport(updater(activeReport))}
              onImageClick={(item) => setSelectedVisualForCrop(item)}
              onAddPhotoSlot={
                sessionImageEntries.length > 0 ? () => setShowPhotoPicker(true) : undefined
              }
              onPrintPdf={onPrintA4Report}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  AI Daily Test Report (A4 Landscape)
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                  Tổng hợp toàn bộ ghi chú text, bảng thông số, lỗi phát sinh và ảnh hiện trường
                  của phiên test đang chọn thành báo cáo kỹ thuật chuẩn A4 ngang (297×210mm).
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    disabled={!activeSession || generating}
                    onClick={() => void handleGenerateReport()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Tạo Báo Cáo AI ngay
                  </button>
                  <button
                    type="button"
                    disabled={!activeSession}
                    onClick={() => void handleQuickDraft()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Tạo Draft không cần AI
                  </button>
                </div>
                {!aiStatus.configured && (
                  <button
                    type="button"
                    onClick={() => setShowAISettings(true)}
                    className="mt-3 text-[11px] font-semibold text-amber-700 underline hover:text-amber-900"
                  >
                    Kết nối Google Account hoặc nhập Gemini API Key
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Multi-Day Review & Comparison Report */}
      {activeTab === 'multi_day' && (
        <MultiDayComparison
          watchFolder={watchFolder}
          comparison={activeComparison}
          activePanelGuide={activePanelGuide}
          onChangeComparison={onChangeActiveComparison}
          imageCache={imageCache}
          getImageBase64={getImageBase64}
          onPrintComparison={onPrintA4Comparison}
        />
      )}

      {/* Tab 4: Intelligence Hub (NotebookLM Living Doc + Gemini FileSearch RAG + Deep Research) */}
      {activeTab === 'ai_analyst' && (
        <AIAnalystWorkspace
          watchFolder={watchFolder}
          sessions={sessions}
          activeSession={activeSession}
          getImageBase64={getImageBase64}
          onOpenAISettings={() => setShowAISettings(true)}
        />
      )}

      {/* Quick Session Photo Picker Modal */}
      {showPhotoPicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">
                Chọn ảnh từ phiên "{activeSession?.title}"
              </h4>
              <button
                type="button"
                onClick={() => setShowPhotoPicker(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid max-h-[360px] grid-cols-3 gap-2.5 overflow-y-auto">
              {(reportSourceImages ?? sessionImageEntries).map((entry) => {
                const src = entry.image_path ? imageCache[entry.image_path] : undefined;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => handleAddSessionPhoto(entry)}
                    className="flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-left hover:border-blue-500 hover:bg-blue-50/40"
                  >
                    <div className="flex h-24 w-full items-center justify-center overflow-hidden rounded bg-white">
                      {src ? (
                        <img src={src} alt={entry.caption || ''} className="h-full w-full object-contain" />
                      ) : (
                        <span className="text-[10px] text-slate-400">{entry.image_file}</span>
                      )}
                    </div>
                    <div className="mt-1 line-clamp-2 text-[10px] font-medium text-slate-700">
                      [{entry.timestamp}] {entry.caption || entry.image_file}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Module 2: Non-Destructive Image Cropper Modal */}
      {selectedVisualForCrop && activeReport && (
        <ImageCropModal
          visualItem={selectedVisualForCrop}
          sessionImages={reportSourceImages ?? sessionImageEntries}
          sessionPathFallback={
            selectedVisualForCrop.sessionPath ||
            activeReport.sourceSessionPaths[0] ||
            activeSession?.session_path ||
            ''
          }
          reportContextHint={`${activeReport.metadata.reportTitle} — ${activeReport.executiveSummary.keyOutcome}`}
          imageCache={imageCache}
          getImageBase64={getImageBase64}
          onCancel={() => setSelectedVisualForCrop(null)}
          onApply={(updatedItem) => {
            onChangeActiveReport({
              ...activeReport,
              visualEvidence: activeReport.visualEvidence.map((v) =>
                v.id === updatedItem.id ? updatedItem : v
              ),
              updatedAt: new Date().toISOString(),
            });
            setSelectedVisualForCrop(null);
          }}
        />
      )}

      {/* Module 3: Dynamic Form Selector & Custom Template Analyzer Modal */}
      {showTemplateManager && (
        <TemplateManagerModal
          watchFolder={watchFolder}
          activeTemplateId={activeReport?.templateId || 'daily_trial_line'}
          customTemplates={customTemplates}
          onChangeCustomTemplates={onChangeCustomTemplates}
          onSelectTemplate={(tplId) => {
            if (activeReport) {
              onChangeActiveReport({
                ...activeReport,
                templateId: tplId,
                updatedAt: new Date().toISOString(),
              });
            }
          }}
          onClose={() => setShowTemplateManager(false)}
        />
      )}

      {/* Control Panel / HMI Visual Reading Guide Modal */}
      {showPanelGuideModal && (
        <ControlPanelGuideModal
          watchFolder={watchFolder}
          guides={panelGuides}
          activeGuideId={selectedPanelGuideId}
          sessionImages={reportSourceImages ?? sessionImageEntries}
          imageCache={imageCache}
          getImageBase64={getImageBase64}
          onChangeGuides={setPanelGuides}
          onSelectGuide={handleSelectPanelGuide}
          onClose={() => setShowPanelGuideModal(false)}
        />
      )}

      {/* AI Settings Modal (Google AI Primary + Other Providers Collapsed) */}
      {showAISettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Cấu hình AI (Gemini · ChatGPT · Muse AI · Claude)
                </h3>
                <p className="text-xs text-slate-500">
                  Lưu riêng API Key từng hãng, chuyển đổi không mất key · Chỉ lưu cục bộ trên máy.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAISettings(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
              {/* Local-First AI Card: Ollama (100% Offline) */}
              <div
                className={`rounded-xl border p-3.5 transition ${
                  aiConfig.provider === 'openai_compatible' && isLocalEndpointUrl(aiConfig.openaiBaseUrl)
                    ? 'border-emerald-300 bg-emerald-50/40'
                    : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      AI Nội bộ · Ollama trên máy Mac (100% Offline)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {ollamaInfo?.running
                        ? `Đang chạy · Model: ${ollamaInfo.models.join(', ') || 'gemma4:e4b'}`
                        : ollamaInfo?.installed
                          ? 'Đã cài Ollama trên Mac (chưa bật)'
                          : 'Chưa phát hiện Ollama tại localhost:11434'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void refreshOllamaInfo()}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      Quét lại
                    </button>
                    <button
                      type="button"
                      disabled={startingOllama}
                      onClick={() => void handleActivateLocalOllama()}
                      className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {startingOllama ? 'Đang bật...' : 'Dùng AI Nội bộ'}
                    </button>
                  </div>
                </div>
                {ollamaInfo?.models && ollamaInfo.models.length > 0 && aiConfig.provider === 'openai_compatible' && isLocalEndpointUrl(aiConfig.openaiBaseUrl) && (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[11px] font-semibold text-slate-600">Model cục bộ:</span>
                    <select
                      value={aiConfig.openaiModel}
                      onChange={(e) =>
                        handleSaveSettings({
                          ...aiConfig,
                          provider: 'openai_compatible',
                          openaiBaseUrl: DEFAULT_OLLAMA_V1_URL,
                          openaiApiKey: 'ollama',
                          openaiModel: e.target.value,
                        })
                      }
                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-800 outline-none"
                    >
                      {ollamaInfo.models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Primary Cloud Card: Google AI (Gemini) */}
              <div
                className={`rounded-xl border p-3.5 transition ${
                  aiConfig.provider === 'gemini'
                    ? 'border-blue-300 bg-blue-50/30'
                    : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white">
                      <Sparkles className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-xs font-bold text-slate-900">
                        Google AI · Gemini (Mặc định)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Hỗ trợ đầy đủ Vision Crop, PDF Template & Phân tích đa ngày
                      </div>
                    </div>
                  </div>
                  {aiConfig.provider !== 'gemini' && (
                    <button
                      type="button"
                      onClick={() => handleSaveSettings({ ...aiConfig, provider: 'gemini' })}
                      className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                    >
                      Dùng Google AI
                    </button>
                  )}
                </div>

                {/* Auth Mode Switch */}
                <div className="mb-3 flex gap-1.5 rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() =>
                      handleSaveSettings({
                        ...aiConfig,
                        provider: 'gemini',
                        geminiAuthMode: 'api_key',
                      })
                    }
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold ${
                      aiConfig.provider === 'gemini' && aiConfig.geminiAuthMode === 'api_key'
                        ? 'bg-white text-blue-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <KeyRound className="h-3.5 w-3.5" /> Gemini API Key (Khuyên dùng)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleSaveSettings({
                        ...aiConfig,
                        provider: 'gemini',
                        geminiAuthMode: 'oauth',
                      })
                    }
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold ${
                      aiConfig.provider === 'gemini' && aiConfig.geminiAuthMode === 'oauth'
                        ? 'bg-white text-blue-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <LogIn className="h-3.5 w-3.5" /> Đăng nhập Google Account
                  </button>
                </div>

                {aiConfig.geminiAuthMode === 'api_key' ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700">
                        Gemini API Key (Google AI Studio)
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          void invoke('open_external_url', {
                            url: 'https://aistudio.google.com/apikey',
                          })
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-800"
                      >
                        Lấy Key miễn phí <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                    <input
                      type="password"
                      value={aiConfig.geminiApiKey}
                      onChange={(e) =>
                        handleSaveSettings({
                          ...aiConfig,
                          provider: 'gemini',
                          geminiAuthMode: 'api_key',
                          geminiApiKey: e.target.value,
                        })
                      }
                      placeholder="AIza..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500"
                    />
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-white p-3">
                    {oauthAccount ? (
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold text-emerald-700">
                            Đã đăng nhập Google Account
                          </div>
                          <div className="text-xs text-slate-700">
                            {oauthAccount.email || oauthAccount.name || 'Connected'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleGoogleSignOut}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <LogOut className="h-3.5 w-3.5" /> Đăng xuất
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs text-slate-600">
                          Đăng nhập bằng Google (yêu cầu project OAuth đã bật Generative Language
                          API).
                        </p>
                        <button
                          type="button"
                          disabled={oauthBusy}
                          onClick={() => void handleGoogleSignIn()}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {oauthBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <LogIn className="h-3.5 w-3.5" />
                          )}
                          Sign in with Google
                        </button>
                      </div>
                    )}

                    <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2">
                      <button
                        type="button"
                        onClick={() =>
                          void invoke('open_external_url', {
                            url: 'https://console.developers.google.com/apis/api/generativelanguage.googleapis.com/overview?project=681528401198',
                          })
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-800"
                      >
                        Bật Generative Language API trên GCP Console <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>

                    <details className="mt-2 border-t border-slate-100 pt-2 text-xs">
                      <summary className="cursor-pointer font-medium text-slate-600">
                        Nâng cao (OAuth Client ID & GCP Project ID)
                      </summary>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-600">
                            OAuth Client ID
                          </label>
                          <input
                            value={aiConfig.geminiOAuthClientId}
                            onChange={(e) =>
                              handleSaveSettings({
                                ...aiConfig,
                                geminiOAuthClientId: e.target.value,
                              })
                            }
                            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-blue-500"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-600">
                            GCP Project ID (x-goog-user-project)
                          </label>
                          <input
                            value={aiConfig.geminiProjectId}
                            onChange={(e) =>
                              handleSaveSettings({
                                ...aiConfig,
                                geminiProjectId: e.target.value,
                              })
                            }
                            placeholder="Optional"
                            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                <div className="mt-3">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Gemini Model
                  </label>
                  <select
                    value={aiConfig.geminiModel}
                    onChange={(e) =>
                      handleSaveSettings({
                        ...aiConfig,
                        provider: 'gemini',
                        geminiModel: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500"
                  >
                    {GEMINI_MODEL_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Tự động retry với backoff và fallback sang model Gemini khác nếu quá tải tạm
                    thời (503/429).
                  </p>
                </div>
              </div>

              {/* Report Language */}
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2">
                <span className="text-xs font-semibold text-slate-700">Ngôn ngữ Báo cáo AI</span>
                <select
                  value={aiConfig.reportLanguage}
                  onChange={(e) =>
                    handleSaveSettings({
                      ...aiConfig,
                      reportLanguage: e.target.value as AIProviderConfig['reportLanguage'],
                    })
                  }
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 outline-none"
                >
                  <option value="vi">Tiếng Việt (Kỹ thuật)</option>
                  <option value="en">English (Technical)</option>
                  <option value="bilingual">Song ngữ VI / EN</option>
                </select>
              </div>

              {/* Direct First-Class Providers: ChatGPT · Meta Muse AI · Claude */}
              <div
                className={`rounded-xl border p-3.5 transition ${
                  aiConfig.provider === 'openai' ||
                  aiConfig.provider === 'meta_muse' ||
                  aiConfig.provider === 'claude'
                    ? 'border-blue-300 bg-blue-50/35'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">
                      ChatGPT · Muse AI · Claude (Kết nối trực tiếp)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Lưu riêng API Key từng hãng để dùng cho AI Analyst, Báo cáo ngày &amp; So sánh đa ngày.
                    </p>
                  </div>
                  {(aiConfig.provider === 'openai' ||
                    aiConfig.provider === 'meta_muse' ||
                    aiConfig.provider === 'claude') && (
                    <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-800">
                      Đang dùng mặc định
                    </span>
                  )}
                </div>

                {/* Provider Tabs */}
                <div className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-lg bg-slate-100 p-1">
                  {(
                    [
                      { id: 'openai', label: 'ChatGPT (OpenAI)' },
                      { id: 'meta_muse', label: 'Meta Muse AI' },
                      { id: 'claude', label: 'Claude (Anthropic)' },
                    ] as const
                  ).map((tab) => {
                    const isActive = selectedDirectProvider === tab.id;
                    const configured = isProviderConfigured(tab.id, aiConfig);
                    const isDefault = aiConfig.provider === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setSelectedDirectProvider(tab.id);
                          setTestResult(null);
                          if (configured) {
                            handleSaveSettings({ ...aiConfig, provider: tab.id });
                          }
                        }}
                        className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-bold transition ${
                          isActive
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            configured ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                        <span className="truncate">{tab.label}</span>
                        {isDefault && (
                          <span className="rounded bg-blue-100 px-1 text-[9px] font-bold text-blue-700">
                            ★
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Selected Direct Provider Form */}
                {selectedDirectProvider === 'openai' && (
                  <div className="mt-3 space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">
                        OpenAI API · `https://api.openai.com/v1`
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void invoke('open_external_url', {
                            url: 'https://platform.openai.com/api-keys',
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Đăng nhập / Lấy API Key
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                          OpenAI API Key
                        </label>
                        <input
                          type="password"
                          value={aiConfig.chatgptApiKey}
                          onChange={(e) =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai',
                              chatgptApiKey: e.target.value,
                            })
                          }
                          placeholder="sk-proj-..."
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                          Model ChatGPT
                        </label>
                        <select
                          value={
                            CHATGPT_MODEL_OPTIONS.some((m) => m.id === aiConfig.chatgptModel)
                              ? aiConfig.chatgptModel
                              : '__custom__'
                          }
                          onChange={(e) => {
                            if (e.target.value !== '__custom__') {
                              handleSaveSettings({
                                ...aiConfig,
                                provider: 'openai',
                                chatgptModel: e.target.value,
                              });
                            }
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                        >
                          {CHATGPT_MODEL_OPTIONS.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                          <option value="__custom__">Model tùy chỉnh...</option>
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        value={aiConfig.chatgptModel}
                        onChange={(e) =>
                          handleSaveSettings({
                            ...aiConfig,
                            chatgptModel: e.target.value,
                          })
                        }
                        placeholder="gpt-4o-mini"
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-700 outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveSettings({ ...aiConfig, provider: 'openai' })}
                        className={`rounded-lg px-3 py-1 text-[11px] font-bold transition ${
                          aiConfig.provider === 'openai'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-blue-600 text-white hover:bg-blue-700'
                        }`}
                      >
                        {aiConfig.provider === 'openai'
                          ? 'Đang dùng ChatGPT'
                          : 'Dùng ChatGPT làm mặc định'}
                      </button>
                    </div>
                    <p className="text-[10.5px] text-slate-500">
                      Lưu ý: Tài khoản ChatGPT Plus/Pro trên web tách biệt với OpenAI API Credits.
                    </p>
                  </div>
                )}

                {selectedDirectProvider === 'meta_muse' && (
                  <div className="mt-3 space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Meta Muse AI · OpenAI-Compatible API
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void invoke('open_external_url', {
                            url: 'https://www.meta.ai',
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Mở Meta AI
                      </button>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Base URL (mặc định Meta API hoặc gateway tương thích)
                      </label>
                      <input
                        value={aiConfig.museBaseUrl}
                        onChange={(e) =>
                          handleSaveSettings({
                            ...aiConfig,
                            museBaseUrl: e.target.value,
                          })
                        }
                        placeholder="https://api.meta.ai/v1"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                          Meta Muse API Key
                        </label>
                        <input
                          type="password"
                          value={aiConfig.museApiKey}
                          onChange={(e) =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'meta_muse',
                              museApiKey: e.target.value,
                            })
                          }
                          placeholder="LLM|... hoặc key gateway"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                          Model Muse AI
                        </label>
                        <select
                          value={
                            MUSE_MODEL_OPTIONS.some((m) => m.id === aiConfig.museModel)
                              ? aiConfig.museModel
                              : '__custom__'
                          }
                          onChange={(e) => {
                            if (e.target.value !== '__custom__') {
                              handleSaveSettings({
                                ...aiConfig,
                                provider: 'meta_muse',
                                museModel: e.target.value,
                              });
                            }
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                        >
                          {MUSE_MODEL_OPTIONS.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                          <option value="__custom__">Model tùy chỉnh...</option>
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        value={aiConfig.museModel}
                        onChange={(e) =>
                          handleSaveSettings({
                            ...aiConfig,
                            museModel: e.target.value,
                          })
                        }
                        placeholder="meta/muse-spark-1.1"
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-700 outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveSettings({ ...aiConfig, provider: 'meta_muse' })}
                        className={`rounded-lg px-3 py-1 text-[11px] font-bold transition ${
                          aiConfig.provider === 'meta_muse'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-blue-600 text-white hover:bg-blue-700'
                        }`}
                      >
                        {aiConfig.provider === 'meta_muse'
                          ? 'Đang dùng Muse AI'
                          : 'Dùng Muse AI làm mặc định'}
                      </button>
                    </div>
                    <p className="text-[10.5px] text-slate-500">
                      Hỗ trợ trực tiếp endpoint Meta AI API (`https://api.meta.ai/v1`) hoặc OpenRouter (`https://openrouter.ai/api/v1`).
                    </p>
                  </div>
                )}

                {selectedDirectProvider === 'claude' && (
                  <div className="mt-3 space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Anthropic Claude Direct · Messages API
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void invoke('open_external_url', {
                            url: 'https://console.anthropic.com/settings/keys',
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Đăng nhập / Lấy API Key
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                          Anthropic API Key
                        </label>
                        <input
                          type="password"
                          value={aiConfig.claudeApiKey}
                          onChange={(e) =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'claude',
                              claudeApiKey: e.target.value,
                            })
                          }
                          placeholder="sk-ant-api03-..."
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                          Model Claude
                        </label>
                        <select
                          value={
                            CLAUDE_MODEL_OPTIONS.some((m) => m.id === aiConfig.claudeModel)
                              ? aiConfig.claudeModel
                              : '__custom__'
                          }
                          onChange={(e) => {
                            if (e.target.value !== '__custom__') {
                              handleSaveSettings({
                                ...aiConfig,
                                provider: 'claude',
                                claudeModel: e.target.value,
                              });
                            }
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                        >
                          {CLAUDE_MODEL_OPTIONS.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                          <option value="__custom__">Model tùy chỉnh...</option>
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        value={aiConfig.claudeModel}
                        onChange={(e) =>
                          handleSaveSettings({
                            ...aiConfig,
                            claudeModel: e.target.value,
                          })
                        }
                        placeholder="claude-sonnet-4-20250514"
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-700 outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveSettings({ ...aiConfig, provider: 'claude' })}
                        className={`rounded-lg px-3 py-1 text-[11px] font-bold transition ${
                          aiConfig.provider === 'claude'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-blue-600 text-white hover:bg-blue-700'
                        }`}
                      >
                        {aiConfig.provider === 'claude'
                          ? 'Đang dùng Claude'
                          : 'Dùng Claude làm mặc định'}
                      </button>
                    </div>
                    <p className="text-[10.5px] text-slate-500">
                      Kết nối trực tiếp Anthropic Messages API (hỗ trợ cả ảnh &amp; PDF). Lưu ý: gói Claude Pro trên web tách biệt với API Credits.
                    </p>
                  </div>
                )}
              </div>

              {/* Collapsible Section: Other Providers (External / Future Upgrades) */}
              <div className="rounded-xl border border-slate-200 bg-white">
                <button
                  type="button"
                  onClick={() => setShowOtherProviders((v) => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-left hover:bg-slate-50"
                >
                  <div className="flex items-center gap-2">
                    {showOtherProviders ? (
                      <ChevronDown className="h-4 w-4 text-slate-500" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-slate-500" />
                    )}
                    <div>
                      <span className="text-xs font-bold text-slate-800">
                        Tùy chọn khác (Nhà cung cấp ngoài / Thử nghiệm nâng cấp)
                      </span>
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                        OpenAI · Meta Muse · OpenRouter/Claude · Ollama
                      </span>
                    </div>
                  </div>
                  {aiConfig.provider === 'openai_compatible' && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                      Đang bật
                    </span>
                  )}
                </button>

                {showOtherProviders && (
                  <div className="space-y-2.5 border-t border-slate-100 bg-slate-50/70 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-600">
                        Chọn preset nhanh (OpenAI-Compatible):
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai_compatible',
                              openaiBaseUrl: 'https://api.openai.com/v1',
                              openaiModel: 'gpt-4o-mini',
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          OpenAI
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai_compatible',
                              openaiBaseUrl: 'https://api.meta.ai/v1',
                              openaiModel: 'meta/muse-spark-1.1',
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Meta Muse
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai_compatible',
                              openaiBaseUrl: 'https://openrouter.ai/api/v1',
                              openaiModel: 'anthropic/claude-sonnet-4',
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          OpenRouter (Claude)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai_compatible',
                              openaiBaseUrl: 'http://localhost:11434/v1',
                              openaiModel: 'gemma4:e4b',
                              openaiApiKey: aiConfig.openaiApiKey || 'ollama',
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Ollama Local
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Base URL
                      </label>
                      <input
                        value={aiConfig.openaiBaseUrl}
                        onChange={(e) =>
                          handleSaveSettings({
                            ...aiConfig,
                            provider: 'openai_compatible',
                            openaiBaseUrl: e.target.value,
                          })
                        }
                        placeholder="https://api.openai.com/v1"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          API Key
                        </label>
                        <input
                          type="password"
                          value={aiConfig.openaiApiKey}
                          onChange={(e) =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai_compatible',
                              openaiApiKey: e.target.value,
                            })
                          }
                          placeholder="sk-... / LLM|..."
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Model Name
                        </label>
                        <input
                          value={aiConfig.openaiModel}
                          onChange={(e) =>
                            handleSaveSettings({
                              ...aiConfig,
                              provider: 'openai_compatible',
                              openaiModel: e.target.value,
                            })
                          }
                          placeholder="gpt-4o-mini"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {testResult && (
                <div
                  className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${
                    testResult.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <span>{testResult.message}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-5 py-3">
              <button
                type="button"
                disabled={testingAI}
                onClick={() => void handleTestAI()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                {testingAI && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Test Connection
              </button>
              <button
                type="button"
                onClick={() => setShowAISettings(false)}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Xong
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
