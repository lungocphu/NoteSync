import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  BookOpen,
  BookmarkCheck,
  BrainCircuit,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudUpload,
  Copy,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderOpen,
  HardDrive,
  Loader2,
  Lock,
  MessageSquarePlus,
  Microscope,
  Play,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type { SessionDetail, SessionSummary } from '../../types';
import type {
  AnalystChatMessage,
  LocalSopDocument,
  RAGCitation,
  SavedDeepAnalysis,
  TopicNotebookRecord,
  TopicNotebooksStore,
} from '../../types/report';
import {
  autoActivateLocalAIIfUnconfigured,
  isProviderConfigured,
  loadAIConfig,
} from '../../services/aiClient';
import {
  askTopicKnowledgeBase,
  cancelDeepResearchInteraction,
  type DeepResearchAgentId,
  pollDeepResearchInteraction,
  removeSopFromTopicStore,
  startDeepResearch,
  syncTopicToFileSearchStore,
  uploadSopToTopicStore,
} from '../../services/geminiKnowledgeService';
import {
  askExternalProviderAnalyst,
  askLocalOllamaAnalyst,
  extractTextFromLocalSopFile,
  runExternalProviderDeepSynthesis,
  runLocalDeepSynthesis,
} from '../../services/localAnalystService';
import {
  DEFAULT_OLLAMA_ORIGIN,
  detectLocalOllama,
  ensureOllamaRunning,
  type OllamaHealthInfo,
  pickBestLocalModel,
} from '../../services/localOllamaService';
import {
  exportAnalysisToGoogleDoc,
  getTopicLabel,
  normalizeTopicKey,
  prepareExternalAiContextBundle,
  syncTopicToNotebookLmBridge,
} from '../../services/notebookLmBridge';
import {
  createEmptyTopicNotebookRecord,
  deleteAnyAnalysis,
  deleteLocalSop,
  loadAllAnalysesCombined,
  loadLocalSops,
  loadTopicNotebooksStore,
  saveAnalysisWithPrivacy,
  saveLocalSop,
  setAnalysisCloudSync,
  upsertTopicNotebook,
} from '../../services/reportStorage';
import { MarkdownViewer } from './MarkdownViewer';

type AnalystSubTab = 'chat' | 'deep_research' | 'library';
type AnalystEngine = 'local' | 'external_ai' | 'cloud';
type ExternalProviderChoice = 'openai' | 'meta_muse' | 'claude';

function externalProviderShortName(p: ExternalProviderChoice): string {
  if (p === 'openai') return 'ChatGPT';
  if (p === 'meta_muse') return 'Muse AI';
  return 'Claude';
}

function externalProviderEngineId(p: ExternalProviderChoice): 'chatgpt' | 'meta_muse' | 'claude' {
  if (p === 'openai') return 'chatgpt';
  if (p === 'meta_muse') return 'meta_muse';
  return 'claude';
}

const ANALYST_ENGINE_PREF_KEY = 'notesync_analyst_engine_pref_v1';

interface AIAnalystWorkspaceProps {
  watchFolder: string | null;
  sessions: SessionSummary[];
  activeSession: SessionDetail | null;
  getImageBase64: (path: string) => Promise<string | null>;
  onOpenAISettings: () => void;
}

const CHAT_QUICK_PROMPTS = [
  'Tổng hợp diễn biến các thông số chính qua các ngày thử nghiệm gần nhất?',
  'Các lỗi (NG/WARN) hoặc bất thường nào xuất hiện nhiều nhất và nguyên nhân nghi ngờ?',
  'So sánh kết quả đo thực tế gần đây với tiêu chuẩn / tài liệu SOP đã nạp?',
  'Đề xuất bộ thông số tối ưu hoặc bước kiểm tra tiếp theo cho ngày mai?',
];

const DEEP_RESEARCH_QUICK_PROMPTS = [
  'Phân tích toàn diện xu hướng thông số đa ngày, đánh giá độ ổn định quy trình, chỉ ra thông số trôi dạt và khuyến nghị cửa sổ vận hành tối ưu.',
  'Truy nguyên nguyên nhân gốc rễ (Root Cause Analysis) cho toàn bộ các điểm bất thường/lỗi đã ghi nhận trong chủ đề này, đối chiếu với tài liệu SOP.',
  'Lập báo cáo tổng kết R&D hoàn chỉnh cho chủ đề này gồm: Tóm tắt điều hành, Ma trận thông số, Phân tích rủi ro và Kế hoạch hành động.',
];

export const AIAnalystWorkspace: React.FC<AIAnalystWorkspaceProps> = ({
  watchFolder,
  sessions,
  activeSession,
  getImageBase64,
  onOpenAISettings,
}) => {
  const [topicKey, setTopicKey] = useState<string>(() =>
    normalizeTopicKey(activeSession?.topic)
  );
  const [engine, setEngine] = useState<AnalystEngine>(() => {
    const saved = localStorage.getItem(ANALYST_ENGINE_PREF_KEY);
    if (saved === 'cloud' || saved === 'external_ai' || saved === 'local') return saved;
    const cfg = loadAIConfig();
    if (cfg.provider === 'openai' || cfg.provider === 'meta_muse' || cfg.provider === 'claude') {
      return 'external_ai';
    }
    return 'local';
  });
  const [externalProvider, setExternalProvider] = useState<ExternalProviderChoice>(() => {
    const cfg = loadAIConfig();
    if (cfg.provider === 'openai' || cfg.provider === 'meta_muse' || cfg.provider === 'claude') {
      return cfg.provider;
    }
    if (isProviderConfigured('openai', cfg)) return 'openai';
    if (isProviderConfigured('claude', cfg)) return 'claude';
    if (isProviderConfigured('meta_muse', cfg)) return 'meta_muse';
    return 'openai';
  });
  const [includeExternalImages, setIncludeExternalImages] = useState(true);
  const [ollamaHealth, setOllamaHealth] = useState<OllamaHealthInfo>({
    running: false,
    installed: false,
    base_url: DEFAULT_OLLAMA_ORIGIN,
    models: [],
  });
  const [selectedLocalModel, setSelectedLocalModel] = useState<string>('gemma4:e4b');
  const [startingOllama, setStartingOllama] = useState(false);

  const [notebooksStore, setNotebooksStore] = useState<TopicNotebooksStore>({
    updatedAt: '',
    items: {},
  });
  const [combinedAnalyses, setCombinedAnalyses] = useState<SavedDeepAnalysis[]>([]);
  const [localSops, setLocalSops] = useState<LocalSopDocument[]>([]);

  const [subTab, setSubTab] = useState<AnalystSubTab>('chat');
  const [showSetupCards, setShowSetupCards] = useState(true);
  const [bannerStatus, setBannerStatus] = useState<{
    kind: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  // NotebookLM Bridge & External AI Hub controls
  const [notebookUrlDraft, setNotebookUrlDraft] = useState('');
  const [includeDocThumbs, setIncludeDocThumbs] = useState(false);
  const [docSyncBusy, setDocSyncBusy] = useState(false);
  const [bridgeBusyTarget, setBridgeBusyTarget] = useState<string | null>(null);
  const [lastExportedBundlePath, setLastExportedBundlePath] = useState<string | null>(null);
  const [mcpStatus, setMcpStatus] = useState<{
    installed: boolean;
    config_path: string;
    binary_path: string;
    watch_folder?: string | null;
    claude_dir_exists: boolean;
  } | null>(null);
  const [mcpInstalling, setMcpInstalling] = useState(false);

  // Gemini FileSearchStore & Local SOP controls
  const [includeIndexImages, setIncludeIndexImages] = useState(true);
  const [indexBusy, setIndexBusy] = useState(false);
  const [sopUploadBusy, setSopUploadBusy] = useState(false);
  const sopFileInputRef = useRef<HTMLInputElement | null>(null);
  const localSopInputRef = useRef<HTMLInputElement | null>(null);
  const indexAbortRef = useRef<AbortController | null>(null);

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatMessages, setChatMessages] = useState<AnalystChatMessage[]>([]);
  const [lastInteractionId, setLastInteractionId] = useState<string | undefined>(undefined);
  const [savedChatMap, setSavedChatMap] = useState<Record<string, string>>({});
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Deep Analysis / Research state
  const [researchAgent, setResearchAgent] = useState<DeepResearchAgentId>(
    'deep-research-preview-04-2026'
  );
  const [collaborativePlanning, setCollaborativePlanning] = useState(false);
  const [researchPrompt, setResearchPrompt] = useState(DEEP_RESEARCH_QUICK_PROMPTS[0]);
  const [researchRunning, setResearchRunning] = useState(false);
  const [researchInteractionId, setResearchInteractionId] = useState<string | null>(null);
  const [researchStatusText, setResearchStatusText] = useState('');
  const [researchThoughts, setResearchThoughts] = useState<string[]>([]);
  const [researchElapsedSec, setResearchElapsedSec] = useState(0);
  const [researchOutput, setResearchOutput] = useState<{
    savedId?: string;
    syncToCloud?: boolean;
    markdown: string;
    citations: RAGCitation[];
    prompt: string;
    isPlanProposal?: boolean;
  } | null>(null);
  const [planFeedback, setPlanFeedback] = useState('');

  // Saved library state
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'local' | 'cloud'>('all');
  const [libraryFilterTopicOnly, setLibraryFilterTopicOnly] = useState(false);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exportingDocId, setExportingDocId] = useState<string | null>(null);

  const availableTopics = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sessions) {
      const k = normalizeTopicKey(s.topic);
      if (k !== '__all__') {
        map.set(k, (map.get(k) || 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [sessions]);

  const topicSessions = useMemo(() => {
    if (topicKey === '__all__') return sessions;
    return sessions.filter((s) => normalizeTopicKey(s.topic) === topicKey);
  }, [sessions, topicKey]);

  const topicLabel = useMemo(() => getTopicLabel(topicKey), [topicKey]);

  const currentRecord: TopicNotebookRecord = useMemo(
    () =>
      notebooksStore.items[topicKey] ||
      createEmptyTopicNotebookRecord(topicKey, topicLabel),
    [notebooksStore.items, topicKey, topicLabel]
  );

  // Detect Ollama & auto-activate Local AI on mount
  const refreshOllamaStatus = async () => {
    const res = await autoActivateLocalAIIfUnconfigured();
    const h = res.health;
    setOllamaHealth(h);
    if (h.models.length > 0) {
      setSelectedLocalModel((prev) =>
        h.models.includes(prev) ? prev : pickBestLocalModel(h.models)
      );
    }
    return h;
  };

  useEffect(() => {
    void refreshOllamaStatus();
  }, []);

  useEffect(() => {
    void loadTopicNotebooksStore(watchFolder).then(setNotebooksStore);
    void loadAllAnalysesCombined(watchFolder).then(setCombinedAnalyses);
    void invoke<{
      installed: boolean;
      config_path: string;
      binary_path: string;
      watch_folder?: string | null;
      claude_dir_exists: boolean;
    }>('get_claude_mcp_status', { watchFolder })
      .then(setMcpStatus)
      .catch(() => setMcpStatus(null));
  }, [watchFolder]);

  useEffect(() => {
    void loadLocalSops(watchFolder, topicKey).then(setLocalSops);
  }, [watchFolder, topicKey]);

  useEffect(() => {
    setNotebookUrlDraft(currentRecord.notebookLmUrl || '');
  }, [currentRecord.notebookLmUrl, topicKey]);

  useEffect(() => {
    localStorage.setItem(ANALYST_ENGINE_PREF_KEY, engine);
  }, [engine]);

  // Reset chat context on topic change
  useEffect(() => {
    setChatMessages([]);
    setLastInteractionId(undefined);
    setSavedChatMap({});
  }, [topicKey]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages, chatBusy]);

  // Cloud Deep Research polling effect
  useEffect(() => {
    if (engine !== 'cloud' || !researchRunning || !researchInteractionId) return;

    const timer = window.setInterval(() => {
      setResearchElapsedSec((s) => s + 1);
    }, 1000);

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await pollDeepResearchInteraction(researchInteractionId);
        if (cancelled) return;
        setResearchStatusText(res.status);
        if (res.thoughts.length > 0) {
          setResearchThoughts(res.thoughts.slice(-5));
        }
        if (res.status === 'completed') {
          setResearchRunning(false);
          const isPlan =
            collaborativePlanning &&
            !researchOutput?.isPlanProposal &&
            /plan|kế hoạch|bước 1/i.test(res.text.slice(0, 400));
          const id = `dr_${Date.now()}`;
          setResearchOutput({
            savedId: isPlan ? undefined : id,
            syncToCloud: true,
            markdown: res.text || 'Nghiên cứu hoàn tất nhưng không có nội dung trả về.',
            citations: res.citations,
            prompt: researchPrompt,
            isPlanProposal: isPlan,
          });
          if (!isPlan && res.text.trim()) {
            const firstHeading = res.text
              .split('\n')
              .find((l) => l.trim().startsWith('#'))
              ?.replace(/^#+\s*/, '')
              .trim();
            const savedItem: SavedDeepAnalysis = {
              id,
              topicKey,
              topicLabel,
              mode: 'deep_research',
              engine: 'gemini_cloud',
              syncToCloud: true,
              agentOrModel: researchAgent,
              title: firstHeading || `Deep Research: ${topicLabel}`,
              prompt: researchPrompt,
              markdown: res.text,
              citations: res.citations,
              interactionId: researchInteractionId,
              status: 'completed',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            const nextList = await saveAnalysisWithPrivacy(watchFolder, savedItem);
            setCombinedAnalyses(nextList);
            setBannerStatus({
              kind: 'success',
              text: 'Deep Research đã hoàn tất và tự động đồng bộ Drive sang S26 Ultra.',
            });
          }
        } else if (res.status === 'failed' || res.status === 'cancelled') {
          setResearchRunning(false);
          setBannerStatus({
            kind: 'error',
            text: `Deep Research ${res.status}: ${res.errorMessage || 'Không thành công.'}`,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setResearchStatusText(`Đang chờ (${err instanceof Error ? err.message : 'polling'})`);
        }
      }
    };

    void poll();
    const pollInterval = window.setInterval(() => void poll(), 4500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(pollInterval);
    };
  }, [
    engine,
    researchRunning,
    researchInteractionId,
    collaborativePlanning,
    researchOutput?.isPlanProposal,
    researchPrompt,
    topicKey,
    topicLabel,
    researchAgent,
    watchFolder,
  ]);

  // Local timer tick while local synthesis is running
  useEffect(() => {
    if (engine !== 'local' || !researchRunning) return;
    const t = window.setInterval(() => setResearchElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [engine, researchRunning]);

  const indexedSessionCount = useMemo(() => {
    return topicSessions.filter((s) => {
      const m = currentRecord.indexedSessions[s.session_id];
      return m && m.updatedAt === s.updated_at && m.documentName;
    }).length;
  }, [topicSessions, currentRecord.indexedSessions]);

  const handleStartOllama = async () => {
    setStartingOllama(true);
    setBannerStatus({ kind: 'info', text: 'Đang khởi động Ollama AI nội bộ trên máy Mac...' });
    try {
      const h = await ensureOllamaRunning();
      setOllamaHealth(h);
      if (h.models.length > 0) {
        setSelectedLocalModel(pickBestLocalModel(h.models));
      }
      await autoActivateLocalAIIfUnconfigured();
      setBannerStatus({
        kind: 'success',
        text: `AI Nội bộ đã sẵn sàng (${pickBestLocalModel(h.models)}).`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không khởi động được Ollama.',
      });
    } finally {
      setStartingOllama(false);
    }
  };

  const handleOpenExternal = async (url: string) => {
    try {
      await invoke('open_external_url', { url });
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleSyncLivingDoc = async () => {
    setDocSyncBusy(true);
    setBannerStatus({ kind: 'info', text: 'Đang tổng hợp Living Doc, Sheet & file .md lên Google Drive...' });
    try {
      const res = await syncTopicToNotebookLmBridge({
        watchFolder,
        topicKey,
        topicLabel,
        sessions: topicSessions,
        includeThumbnails: includeDocThumbs,
        openDoc: false,
        getImageBase64,
        onProgress: (msg) => setBannerStatus({ kind: 'info', text: msg }),
      });
      setNotebooksStore(await loadTopicNotebooksStore(watchFolder));
      setBannerStatus({
        kind: 'success',
        text: `Đã cập nhật AI Hub (${res.sessionCount} phiên${
          res.tableCount > 0 ? `, ${res.tableCount} bảng Sheet` : ''
        }${res.markdownUrl ? ', kèm file .md' : ''}) — sẵn sàng cho ChatGPT Drive, Claude Project, Gemini & NotebookLM!`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể đồng bộ Google Drive AI Hub.',
      });
    } finally {
      setDocSyncBusy(false);
    }
  };

  const handleInstallClaudeMcp = async () => {
    setMcpInstalling(true);
    try {
      const res = await invoke<{
        installed: boolean;
        config_path: string;
        binary_path: string;
        watch_folder?: string | null;
        claude_dir_exists: boolean;
      }>('install_claude_desktop_mcp', { watchFolder });
      setMcpStatus(res);
      setBannerStatus({
        kind: 'success',
        text: 'Đã kết nối NoteSync MCP vào Claude Desktop! Hãy khởi động lại Claude Desktop 1 lần để AI tự đọc ghi chú realtime.',
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setMcpInstalling(false);
    }
  };

  const handleOpenInExternalAiWeb = async (
    target: 'chatgpt' | 'claude' | 'muse' | 'gemini' | 'reveal_only'
  ) => {
    if (topicSessions.length === 0) {
      setBannerStatus({ kind: 'error', text: 'Chưa có ghi chú nào trong chủ đề này để xuất.' });
      return;
    }
    setBridgeBusyTarget(target);
    try {
      const bundle = await prepareExternalAiContextBundle({
        watchFolder,
        topicKey,
        topicLabel,
        sessions: topicSessions,
        revealInFinder: target === 'reveal_only',
      });
      setLastExportedBundlePath(bundle.mdPath);

      if (target === 'reveal_only') {
        setBannerStatus({
          kind: 'success',
          text: `Đã xuất file ${bundle.mdPath}${bundle.csvPath ? ' & file CSV bảng thông số' : ''}.`,
        });
        return;
      }

      try {
        await navigator.clipboard.writeText(bundle.clipboardText);
      } catch {
        // Fallback non-fatal
      }

      const targetMeta =
        target === 'chatgpt'
          ? { name: 'ChatGPT', url: 'https://chatgpt.com' }
          : target === 'claude'
            ? { name: 'Claude', url: 'https://claude.ai/new' }
            : target === 'muse'
              ? { name: 'Meta Muse AI', url: 'https://www.meta.ai' }
              : { name: 'Gemini', url: 'https://gemini.google.com/app' };

      await handleOpenExternal(targetMeta.url);
      setBannerStatus({
        kind: 'success',
        text: `Đã copy dữ liệu (${bundle.sessionCount} phiên) & xuất file .md cho ${targetMeta.name} — nhấn ⌘V trong khung chat${bundle.truncatedForClipboard ? ' (hoặc kéo file .md vào để đọc đầy đủ)' : ''}!`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không xuất được gói dữ liệu cho AI ngoài.',
      });
    } finally {
      setBridgeBusyTarget(null);
    }
  };

  const handleSaveNotebookUrl = async () => {
    const clean = notebookUrlDraft.trim();
    try {
      await upsertTopicNotebook(watchFolder, topicKey, topicLabel, (prev) => ({
        ...prev,
        notebookLmUrl: clean || undefined,
      }));
      setNotebooksStore(await loadTopicNotebooksStore(watchFolder));
      setBannerStatus({
        kind: 'success',
        text: clean
          ? 'Đã lưu link NotebookLM cho chủ đề này (sync sang S26 Ultra).'
          : 'Đã xóa link NotebookLM khỏi chủ đề này.',
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không lưu được link NotebookLM.',
      });
    }
  };

  const handleAddLocalSopFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSopUploadBusy(true);
    setBannerStatus({ kind: 'info', text: `Đang trích xuất nội dung "${file.name}" vào kho nội bộ...` });
    try {
      const textContent = await extractTextFromLocalSopFile(file);
      const doc: LocalSopDocument = {
        id: `lsop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        topicKey,
        fileName: file.name,
        mimeType: file.type || 'text/plain',
        textContent,
        sizeBytes: file.size,
        addedAt: new Date().toISOString(),
      };
      const updated = await saveLocalSop(watchFolder, doc);
      setLocalSops(updated);
      setBannerStatus({
        kind: 'success',
        text: `Đã lưu SOP nội bộ "${file.name}" (chỉ lưu trên máy Mac, chưa đẩy lên Cloud).`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không đọc được file SOP.',
      });
    } finally {
      setSopUploadBusy(false);
    }
  };

  const handleSyncGeminiKnowledge = async () => {
    setIndexBusy(true);
    const ac = new AbortController();
    indexAbortRef.current = ac;
    setBannerStatus({ kind: 'info', text: 'Đang đẩy dữ liệu chủ đề lên Gemini Cloud FileSearchStore...' });
    try {
      const res = await syncTopicToFileSearchStore({
        watchFolder,
        topicKey,
        topicLabel,
        sessions: topicSessions,
        includeImages: includeIndexImages,
        getImageBase64,
        onProgress: (msg) => setBannerStatus({ kind: 'info', text: msg }),
        signal: ac.signal,
      });
      setNotebooksStore(await loadTopicNotebooksStore(watchFolder));
      setBannerStatus({
        kind: 'success',
        text: `Đã đẩy lên Gemini Cloud: ${res.syncedSessions} note, ${res.uploadedImages} ảnh (bỏ qua ${res.skippedSessions} note không đổi).`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lỗi đẩy dữ liệu lên Gemini Cloud.',
      });
    } finally {
      indexAbortRef.current = null;
      setIndexBusy(false);
    }
  };

  const handleUploadCloudSopFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSopUploadBusy(true);
    setBannerStatus({ kind: 'info', text: `Đang tải "${file.name}" lên Gemini Cloud...` });
    try {
      await uploadSopToTopicStore({
        watchFolder,
        topicKey,
        topicLabel,
        file,
        onProgress: (msg) => setBannerStatus({ kind: 'info', text: msg }),
      });
      setNotebooksStore(await loadTopicNotebooksStore(watchFolder));
      setBannerStatus({
        kind: 'success',
        text: `Đã nạp SOP "${file.name}" lên Gemini Cloud cho "${topicLabel}".`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không tải được tài liệu SOP lên Cloud.',
      });
    } finally {
      setSopUploadBusy(false);
    }
  };

  const handleRemoveCloudSop = async (sopId: string) => {
    try {
      await removeSopFromTopicStore({ watchFolder, topicKey, topicLabel, sopId });
      setNotebooksStore(await loadTopicNotebooksStore(watchFolder));
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không xóa được SOP.',
      });
    }
  };

  const handleSendChat = async (promptOverride?: string) => {
    const question = (promptOverride ?? chatInput).trim();
    if (!question || chatBusy) return;

    if (engine === 'cloud' && !currentRecord.fileSearchStoreName) {
      setBannerStatus({
        kind: 'error',
        text: 'Vui lòng bấm "Đẩy chủ đề lên Gemini Cloud" trước khi hỏi đáp trên Gemini Cloud.',
      });
      return;
    }

    const userMsg: AnalystChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: question,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...chatMessages, userMsg];
    setChatMessages(nextHistory);
    if (!promptOverride) setChatInput('');
    setChatBusy(true);
    setBannerStatus(null);

    try {
      const cfg = loadAIConfig();
      if (engine === 'local') {
        const res = await askLocalOllamaAnalyst({
          watchFolder,
          topicKey,
          topicLabel,
          sessions: topicSessions,
          prompt: question,
          history: chatMessages,
          model: selectedLocalModel,
          language: cfg.reportLanguage,
        });
        const h = await detectLocalOllama();
        setOllamaHealth(h);
        setChatMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            text: res.text,
            citations: res.citations,
            createdAt: new Date().toISOString(),
          },
        ]);
      } else if (engine === 'external_ai') {
        const res = await askExternalProviderAnalyst({
          provider: externalProvider,
          watchFolder,
          topicKey,
          topicLabel,
          sessions: topicSessions,
          prompt: question,
          history: chatMessages,
          includeImages: includeExternalImages,
          getImageBase64,
          language: cfg.reportLanguage,
        });
        setChatMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            text: res.text,
            citations: res.citations,
            createdAt: new Date().toISOString(),
          },
        ]);
      } else {
        const res = await askTopicKnowledgeBase({
          storeName: currentRecord.fileSearchStoreName!,
          prompt: question,
          previousInteractionId: lastInteractionId,
          topicLabel,
          model: cfg.geminiModel,
          language: cfg.reportLanguage,
        });
        if (res.interactionId) setLastInteractionId(res.interactionId);
        setChatMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            text: res.text,
            citations: res.citations,
            interactionId: res.interactionId,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lỗi phân tích AI.',
      });
    } finally {
      setChatBusy(false);
    }
  };

  const handleSaveChatMessage = async (
    msg: AnalystChatMessage,
    index: number,
    syncToCloud: boolean
  ) => {
    const prevUser = [...chatMessages]
      .slice(0, index)
      .reverse()
      .find((m) => m.role === 'user');
    const prompt = prevUser?.text || 'AI Analyst RAG Q&A';
    const cfg = loadAIConfig();
    const existingSavedId = savedChatMap[msg.id];
    const id = existingSavedId || `chat_${Date.now()}`;
    const savedEngine =
      engine === 'local'
        ? 'local_ollama'
        : engine === 'external_ai'
          ? externalProviderEngineId(externalProvider)
          : 'gemini_cloud';
    const savedModel =
      engine === 'local'
        ? selectedLocalModel
        : engine === 'external_ai'
          ? externalProvider === 'openai'
            ? cfg.chatgptModel
            : externalProvider === 'meta_muse'
              ? cfg.museModel
              : cfg.claudeModel
          : cfg.geminiModel || 'gemini-4-hydrogen';
    const item: SavedDeepAnalysis = {
      id,
      topicKey,
      topicLabel,
      mode: 'rag_chat',
      engine: savedEngine,
      syncToCloud,
      agentOrModel: savedModel,
      title: prompt.slice(0, 72) + (prompt.length > 72 ? '...' : ''),
      prompt,
      markdown: msg.text,
      citations: msg.citations || [],
      interactionId: msg.interactionId,
      status: 'completed',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const nextList = await saveAnalysisWithPrivacy(watchFolder, item);
    setCombinedAnalyses(nextList);
    setSavedChatMap((prev) => ({ ...prev, [msg.id]: id }));
    setBannerStatus({
      kind: 'success',
      text: syncToCloud
        ? 'Đã lưu & đánh dấu đồng bộ lên Drive (S26 Ultra sẽ nhận được).'
        : 'Đã lưu vào máy Mac (Chỉ nội bộ — chưa đưa lên Cloud).',
    });
  };

  const handleStartDeepAnalysis = async () => {
    const cleanPrompt = researchPrompt.trim();
    if (!cleanPrompt || researchRunning) return;
    setResearchOutput(null);
    setResearchThoughts([]);
    setResearchElapsedSec(0);
    setBannerStatus(null);
    const cfg = loadAIConfig();

    if (engine === 'local') {
      setResearchRunning(true);
      setResearchStatusText(`AI Nội bộ (${selectedLocalModel})`);
      try {
        const res = await runLocalDeepSynthesis({
          watchFolder,
          topicKey,
          topicLabel,
          sessions: topicSessions,
          prompt: cleanPrompt,
          model: selectedLocalModel,
          language: cfg.reportLanguage,
          onProgress: (msg) => setResearchThoughts((prev) => [...prev.slice(-4), msg]),
        });
        const id = `local_dr_${Date.now()}`;
        const firstHeading = res.markdown
          .split('\n')
          .find((l) => l.trim().startsWith('#'))
          ?.replace(/^#+\s*/, '')
          .trim();
        const savedItem: SavedDeepAnalysis = {
          id,
          topicKey,
          topicLabel,
          mode: 'deep_research',
          engine: 'local_ollama',
          syncToCloud: false,
          agentOrModel: res.modelUsed,
          title: firstHeading || `Tổng hợp Nội bộ: ${topicLabel}`,
          prompt: cleanPrompt,
          markdown: res.markdown,
          citations: res.citations,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        const nextList = await saveAnalysisWithPrivacy(watchFolder, savedItem);
        setCombinedAnalyses(nextList);
        setResearchOutput({
          savedId: id,
          syncToCloud: false,
          markdown: res.markdown,
          citations: res.citations,
          prompt: cleanPrompt,
        });
        setBannerStatus({
          kind: 'success',
          text: 'Hoàn tất phân tích chuyên sâu nội bộ (100% offline). Bạn có thể giữ riêng trên Mac hoặc bấm "Đưa lên Cloud" khi cần.',
        });
      } catch (err) {
        setBannerStatus({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Lỗi phân tích chuyên sâu nội bộ.',
        });
      } finally {
        setResearchRunning(false);
      }
      return;
    }

    if (engine === 'external_ai') {
      const label = externalProviderShortName(externalProvider);
      setResearchRunning(true);
      setResearchStatusText(label);
      try {
        const res = await runExternalProviderDeepSynthesis({
          provider: externalProvider,
          watchFolder,
          topicKey,
          topicLabel,
          sessions: topicSessions,
          prompt: cleanPrompt,
          includeImages: includeExternalImages,
          getImageBase64,
          language: cfg.reportLanguage,
          onProgress: (msg) => setResearchThoughts((prev) => [...prev.slice(-4), msg]),
        });
        const id = `ext_dr_${Date.now()}`;
        const firstHeading = res.markdown
          .split('\n')
          .find((l) => l.trim().startsWith('#'))
          ?.replace(/^#+\s*/, '')
          .trim();
        const savedItem: SavedDeepAnalysis = {
          id,
          topicKey,
          topicLabel,
          mode: 'deep_research',
          engine: externalProviderEngineId(externalProvider),
          syncToCloud: false,
          agentOrModel: res.modelUsed,
          title: firstHeading || `Phân tích ${label}: ${topicLabel}`,
          prompt: cleanPrompt,
          markdown: res.markdown,
          citations: res.citations,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        const nextList = await saveAnalysisWithPrivacy(watchFolder, savedItem);
        setCombinedAnalyses(nextList);
        setResearchOutput({
          savedId: id,
          syncToCloud: false,
          markdown: res.markdown,
          citations: res.citations,
          prompt: cleanPrompt,
        });
        setBannerStatus({
          kind: 'success',
          text: `Hoàn tất phân tích chuyên sâu bằng ${label} (${res.modelUsed}). Đã lưu cục bộ trên Mac.`,
        });
      } catch (err) {
        setBannerStatus({
          kind: 'error',
          text: err instanceof Error ? err.message : `Lỗi phân tích chuyên sâu bằng ${label}.`,
        });
      } finally {
        setResearchRunning(false);
      }
      return;
    }

    // Cloud Deep Research
    setResearchStatusText('starting');
    try {
      const started = await startDeepResearch({
        storeName: currentRecord.fileSearchStoreName,
        prompt: cleanPrompt,
        topicLabel,
        agent: researchAgent,
        collaborativePlanning,
        language: cfg.reportLanguage,
      });
      setResearchInteractionId(started.interactionId);
      setResearchStatusText(started.status);
      setResearchRunning(true);
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không khởi chạy được Cloud Deep Research.',
      });
    }
  };

  const handleApproveResearchPlan = async () => {
    if (!researchInteractionId || researchRunning) return;
    const approvalText = planFeedback.trim()
      ? `Phê duyệt kế hoạch với điều chỉnh sau: ${planFeedback.trim()}. Hãy bắt đầu nghiên cứu ngay.`
      : 'Phê duyệt kế hoạch này. Hãy bắt đầu nghiên cứu chi tiết ngay.';
    setResearchOutput((prev) => (prev ? { ...prev, isPlanProposal: false } : null));
    setPlanFeedback('');
    setResearchElapsedSec(0);
    setResearchStatusText('in_progress');
    try {
      const started = await startDeepResearch({
        storeName: currentRecord.fileSearchStoreName,
        prompt: approvalText,
        topicLabel,
        agent: researchAgent,
        previousInteractionId: researchInteractionId,
      });
      setResearchInteractionId(started.interactionId);
      setResearchRunning(true);
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể tiếp tục kế hoạch nghiên cứu.',
      });
    }
  };

  const handleCancelDeepResearch = async () => {
    if (engine === 'local' || engine === 'external_ai') {
      setResearchRunning(false);
      return;
    }
    if (!researchInteractionId) return;
    setResearchRunning(false);
    await cancelDeepResearchInteraction(researchInteractionId);
    setBannerStatus({ kind: 'info', text: 'Đã gửi yêu cầu dừng Cloud Deep Research.' });
  };

  const handleToggleAnalysisCloudSync = async (id: string, targetCloud: boolean) => {
    const nextList = await setAnalysisCloudSync(watchFolder, id, targetCloud);
    setCombinedAnalyses(nextList);
    if (researchOutput?.savedId === id) {
      setResearchOutput((prev) => (prev ? { ...prev, syncToCloud: targetCloud } : null));
    }
    setBannerStatus({
      kind: 'success',
      text: targetCloud
        ? 'Đã đưa báo cáo vào hàng đợi đồng bộ Cloud (bấm Sync Drive để đẩy sang S26 Ultra).'
        : 'Đã chuyển báo cáo về chế độ Chỉ nội bộ trên Mac (gỡ khỏi Drive sync).',
    });
  };

  const handleExportAnalysisDoc = async (analysis: SavedDeepAnalysis) => {
    setExportingDocId(analysis.id);
    setBannerStatus({ kind: 'info', text: 'Đang xuất báo cáo lên Google Docs để chia sẻ...' });
    try {
      const res = await exportAnalysisToGoogleDoc(analysis);
      setBannerStatus({
        kind: 'success',
        text: `Đã xuất Google Doc (${res.id}) và mở trong trình duyệt để chia sẻ.`,
      });
    } catch (err) {
      setBannerStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không xuất được Google Doc.',
      });
    } finally {
      setExportingDocId(null);
    }
  };

  const handleCopyMarkdown = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const filteredAnalyses = useMemo(() => {
    return combinedAnalyses.filter((i) => {
      if (libraryFilterTopicOnly && i.topicKey !== topicKey) return false;
      const isCloud = i.syncToCloud !== false;
      if (libraryFilter === 'local' && isCloud) return false;
      if (libraryFilter === 'cloud' && !isCloud) return false;
      return true;
    });
  }, [combinedAnalyses, libraryFilter, libraryFilterTopicOnly, topicKey]);

  const activeLibraryItem = useMemo(
    () =>
      filteredAnalyses.find((i) => i.id === selectedAnalysisId) ||
      filteredAnalyses[0] ||
      null,
    [filteredAnalyses, selectedAnalysisId]
  );

  const formatDuration = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-50 text-slate-900">
      {/* Top Topic, Engine Switcher & Privacy Status Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1">
            <BrainCircuit className="h-3.5 w-3.5 text-blue-600" />
            <span className="text-[11px] font-semibold text-slate-600">Chủ đề:</span>
            <select
              value={topicKey}
              onChange={(e) => setTopicKey(e.target.value)}
              className="bg-transparent text-xs font-bold text-slate-900 outline-none"
            >
              <option value="__all__">Tất cả ghi chú ({sessions.length})</option>
              {availableTopics.map(([name, count]) => (
                <option key={name} value={name}>
                  {name} ({count})
                </option>
              ))}
            </select>
          </div>

          {/* Engine Switcher: Local Ollama | ChatGPT/Muse/Claude | Gemini Cloud */}
          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setEngine('local')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                engine === 'local'
                  ? 'bg-white text-emerald-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <HardDrive className="h-3 w-3 text-emerald-600" />
              AI Nội bộ
            </button>
            <button
              type="button"
              onClick={() => setEngine('external_ai')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                engine === 'external_ai'
                  ? 'bg-white text-violet-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sparkles className="h-3 w-3 text-violet-600" />
              ChatGPT · Muse · Claude
            </button>
            <button
              type="button"
              onClick={() => setEngine('cloud')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                engine === 'cloud'
                  ? 'bg-white text-blue-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cloud className="h-3 w-3 text-blue-600" />
              Gemini Cloud
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {engine === 'local' ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-emerald-800">
              <Lock className="h-2.5 w-2.5" />
              100% Nội bộ trên Mac
            </span>
          ) : engine === 'external_ai' ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-violet-800">
              <Sparkles className="h-2.5 w-2.5" />
              {externalProviderShortName(externalProvider)} · Truy cập trực tiếp
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[10.5px] font-semibold text-blue-800">
              <Cloud className="h-2.5 w-2.5" />
              Cloud · Đồng bộ &amp; Deep Research
            </span>
          )}

          <button
            type="button"
            onClick={() => setShowSetupCards((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
          >
            {showSetupCards ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {showSetupCards ? 'Thu gọn' : 'Nguồn & Cloud'}
          </button>
        </div>
      </div>

      {/* Status Banner */}
      {bannerStatus && (
        <div
          className={`flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs ${
            bannerStatus.kind === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : bannerStatus.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-blue-200 bg-blue-50 text-blue-800'
          }`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {bannerStatus.kind === 'error' ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            ) : bannerStatus.kind === 'success' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            )}
            <span className="truncate">{bannerStatus.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerStatus(null)}
            className="shrink-0 text-[11px] font-semibold underline opacity-80 hover:opacity-100"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Setup Cards: Local Knowledge + Cloud/Share Bridge */}
      {showSetupCards && (
        <div className="grid grid-cols-1 gap-2.5 border-b border-slate-200 bg-slate-50 p-3 xl:grid-cols-2">
          {engine === 'local' ? (
            /* Local Knowledge & Ollama Status Card */
            <div className="rounded-xl border border-emerald-200 bg-white p-3 shadow-2xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <HardDrive className="h-4 w-4 text-emerald-600" />
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">
                      Kho Tri Thức Nội Bộ (100% Offline trên Mac)
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Tự đọc {topicSessions.length} ghi chú + {localSops.length} SOP cục bộ qua Ollama, không gửi lên mạng.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshOllamaStatus()}
                  className="rounded-md border border-slate-200 bg-slate-50 p-1 text-slate-600 hover:bg-slate-100"
                  title="Kiểm tra lại Ollama"
                >
                  <RefreshCw className="h-3 w-3" />
                </button>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {ollamaHealth.running ? (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    Model:
                    <select
                      value={selectedLocalModel}
                      onChange={(e) => setSelectedLocalModel(e.target.value)}
                      className="bg-transparent font-bold outline-none"
                    >
                      {(ollamaHealth.models.length > 0 ? ollamaHealth.models : ['gemma4:e4b']).map(
                        (m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        )
                      )}
                    </select>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={startingOllama}
                    onClick={() => void handleStartOllama()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {startingOllama ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {ollamaHealth.installed ? 'Khởi động Ollama ngay' : 'Kiểm tra Ollama'}
                  </button>
                )}

                <input
                  ref={localSopInputRef}
                  type="file"
                  accept=".txt,.md,.csv,.json,.docx,.xlsx,.xls,.pdf"
                  onChange={(e) => void handleAddLocalSopFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={sopUploadBusy}
                  onClick={() => localSopInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <FileUp className="h-3 w-3 text-emerald-600" />
                  + Nạp SOP nội bộ (.txt/.docx/.xlsx)
                </button>
              </div>

              {localSops.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {localSops.map((sop) => (
                    <span
                      key={sop.id}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-700"
                    >
                      <FileText className="h-2.5 w-2.5 text-emerald-600" />
                      <span className="max-w-[160px] truncate">{sop.fileName}</span>
                      <button
                        type="button"
                        onClick={async () => setLocalSops(await deleteLocalSop(watchFolder, sop.id, topicKey))}
                        className="text-slate-400 hover:text-rose-600"
                        title="Xóa SOP nội bộ"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : engine === 'external_ai' ? (
            /* Direct ChatGPT · Meta Muse AI · Claude Card */
            <div className="rounded-xl border border-violet-200 bg-white p-3 shadow-2xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-violet-600" />
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">
                      ChatGPT · Meta Muse AI · Claude (Truy cập dữ liệu trực tiếp)
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Truy cập trực tiếp {topicSessions.length} ghi chú + {localSops.length} SOP cục bộ{includeExternalImages ? ' + tối đa 6 ảnh gần nhất' : ''}.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenAISettings}
                  className="shrink-0 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-800 hover:bg-violet-100"
                >
                  Cấu hình / Key
                </button>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {(['openai', 'meta_muse', 'claude'] as const).map((p) => {
                  const cfgNow = loadAIConfig();
                  const ready = isProviderConfigured(p, cfgNow);
                  const active = externalProvider === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setExternalProvider(p)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                        active
                          ? 'border-violet-500 bg-violet-50 text-violet-900 shadow-2xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          ready ? 'bg-emerald-500' : 'bg-slate-300'
                        }`}
                      />
                      {externalProviderShortName(p)}
                    </button>
                  );
                })}

                <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700">
                  <input
                    type="checkbox"
                    checked={includeExternalImages}
                    onChange={(e) => setIncludeExternalImages(e.target.checked)}
                    className="accent-violet-600"
                  />
                  Kèm ảnh hiện trường
                </label>

                <input
                  ref={localSopInputRef}
                  type="file"
                  accept=".txt,.md,.csv,.json,.docx,.xlsx,.xls,.pdf"
                  onChange={(e) => void handleAddLocalSopFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={sopUploadBusy}
                  onClick={() => localSopInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <FileUp className="h-3 w-3 text-violet-600" />
                  + SOP cục bộ
                </button>
              </div>

              {!isProviderConfigured(externalProvider, loadAIConfig()) && (
                <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  Chưa nhập API Key cho <strong>{externalProviderShortName(externalProvider)}</strong>.
                  Bấm <strong>Cấu hình / Key</strong> để đăng nhập / dán API Key.
                </div>
              )}

              {localSops.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {localSops.map((sop) => (
                    <span
                      key={sop.id}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-700"
                    >
                      <FileText className="h-2.5 w-2.5 text-violet-600" />
                      <span className="max-w-[160px] truncate">{sop.fileName}</span>
                      <button
                        type="button"
                        onClick={async () => setLocalSops(await deleteLocalSop(watchFolder, sop.id, topicKey))}
                        className="text-slate-400 hover:text-rose-600"
                        title="Xóa SOP cục bộ"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            /* Cloud Gemini FileSearchStore Card */
            <div className="rounded-xl border border-blue-200 bg-white p-3 shadow-2xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Database className="h-4 w-4 text-blue-600" />
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">
                      Gemini Cloud FileSearch (gemini-embedding-2)
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Index ghi chú, ảnh hiện trường &amp; SOP PDF lên Cloud cho RAG + Deep Research.
                    </p>
                  </div>
                </div>
                {currentRecord.fileSearchStoreName && (
                  <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                    {indexedSessionCount}/{topicSessions.length} notes ·{' '}
                    {currentRecord.uploadedSops.length} SOP
                  </span>
                )}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={indexBusy || topicSessions.length === 0}
                  onClick={() => void handleSyncGeminiKnowledge()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-blue-700 disabled:opacity-50"
                >
                  {indexBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CloudUpload className="h-3.5 w-3.5" />
                  )}
                  {indexBusy ? 'Đang đẩy...' : 'Đẩy chủ đề lên Gemini Cloud'}
                </button>

                {indexBusy && (
                  <button
                    type="button"
                    onClick={() => indexAbortRef.current?.abort()}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700"
                  >
                    <Square className="h-3 w-3" />
                    Dừng
                  </button>
                )}

                <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700">
                  <input
                    type="checkbox"
                    checked={includeIndexImages}
                    onChange={(e) => setIncludeIndexImages(e.target.checked)}
                    className="accent-blue-600"
                  />
                  Kèm ảnh
                </label>

                <input
                  ref={sopFileInputRef}
                  type="file"
                  accept=".pdf,.txt,.md,.csv,.png,.jpg,.jpeg"
                  onChange={(e) => void handleUploadCloudSopFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={sopUploadBusy}
                  onClick={() => sopFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <FileUp className="h-3 w-3 text-blue-600" />
                  + SOP Cloud
                </button>

                <button
                  type="button"
                  onClick={onOpenAISettings}
                  className="ml-auto text-[11px] font-semibold text-slate-500 underline hover:text-slate-800"
                >
                  AI Settings
                </button>
              </div>

              {currentRecord.uploadedSops.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {currentRecord.uploadedSops.map((sop) => (
                    <span
                      key={sop.id}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-700"
                    >
                      <FileText className="h-2.5 w-2.5 text-blue-600" />
                      <span className="max-w-[150px] truncate">{sop.displayName}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveCloudSop(sop.id)}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Always-Available 3-Layer External AI Access Card (No API Key Required) */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <BookOpen className="h-4 w-4 text-amber-500" />
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    Kết nối AI Ngoài (Không cần API Key)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Dùng trực tiếp tài khoản ChatGPT, Claude, Meta Muse AI &amp; Gemini đang đăng nhập sẵn.
                  </p>
                </div>
              </div>
              {currentRecord.lastLivingExportAt && (
                <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                  {currentRecord.lastLivingExportAt.slice(5, 16).replace('T', ' ')}
                </span>
              )}
            </div>

            {/* Layer 3: 1-Click Send & Open in Web AI */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold text-slate-700">
                  1-Click Copy dữ liệu + Mở web AI:
                </span>
                <button
                  type="button"
                  disabled={Boolean(bridgeBusyTarget) || topicSessions.length === 0}
                  onClick={() => void handleOpenInExternalAiWeb('reveal_only')}
                  className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-blue-700 hover:underline disabled:opacity-40"
                  title={lastExportedBundlePath || 'Xuất & mở file Markdown + CSV trong Finder'}
                >
                  <FolderOpen className="h-3 w-3" />
                  Xuất &amp; mở file .md
                </button>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    { id: 'chatgpt', label: 'ChatGPT' },
                    { id: 'claude', label: 'Claude' },
                    { id: 'muse', label: 'Muse AI' },
                    { id: 'gemini', label: 'Gemini' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={Boolean(bridgeBusyTarget) || topicSessions.length === 0}
                    onClick={() => void handleOpenInExternalAiWeb(item.id)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-bold text-slate-800 shadow-2xs transition hover:border-blue-300 hover:bg-blue-50 disabled:opacity-40"
                  >
                    {bridgeBusyTarget === item.id ? (
                      <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
                    ) : (
                      <ExternalLink className="h-3 w-3 text-blue-600" />
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Layer 1: Claude Desktop Local MCP */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/50 px-2.5 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-900">
                  <span>Claude Desktop MCP (Realtime trên Mac)</span>
                  {mcpStatus?.installed && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-800">
                      Đã cài
                    </span>
                  )}
                </div>
                <p className="truncate text-[10px] text-slate-600">
                  {mcpStatus?.installed
                    ? 'Claude tự đọc trực tiếp thư mục ghi chú NoteSync.'
                    : 'Cài 1 lần để Claude Desktop tự tìm & đọc ghi chú.'}
                </p>
              </div>
              <button
                type="button"
                disabled={mcpInstalling}
                onClick={() => void handleInstallClaudeMcp()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-blue-700 disabled:opacity-50"
              >
                {mcpInstalling && <Loader2 className="h-3 w-3 animate-spin" />}
                {mcpStatus?.installed ? 'Cập nhật MCP' : 'Cài vào Claude'}
              </button>
            </div>

            {/* Layer 2: Google Drive AI Hub (Doc + Sheet + Markdown) */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={docSyncBusy || topicSessions.length === 0}
                onClick={() => void handleSyncLivingDoc()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 shadow-2xs hover:bg-amber-400 disabled:opacity-50"
              >
                {docSyncBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="h-3.5 w-3.5" />
                )}
                {currentRecord.livingDocId ? 'Cập nhật AI Hub (Drive)' : 'Tạo AI Hub (Drive)'}
              </button>

              {engine === 'local' && (
                <button
                  type="button"
                  disabled={indexBusy || topicSessions.length === 0}
                  onClick={() => void handleSyncGeminiKnowledge()}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                >
                  <Cloud className="h-3 w-3" />
                  Gemini Cloud
                </button>
              )}

              <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700">
                <input
                  type="checkbox"
                  checked={includeDocThumbs}
                  onChange={(e) => setIncludeDocThumbs(e.target.checked)}
                  className="accent-amber-500"
                />
                Kèm ảnh
              </label>

              {currentRecord.livingDocUrl && (
                <button
                  type="button"
                  onClick={() => void handleOpenExternal(currentRecord.livingDocUrl!)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <ExternalLink className="h-3 w-3 text-blue-600" />
                  Doc
                </button>
              )}

              {currentRecord.livingSheetUrl && (
                <button
                  type="button"
                  onClick={() => void handleOpenExternal(currentRecord.livingSheetUrl!)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <FileSpreadsheet className="h-3 w-3 text-emerald-600" />
                  Sheet
                </button>
              )}

              {currentRecord.livingMarkdownUrl && (
                <button
                  type="button"
                  onClick={() => void handleOpenExternal(currentRecord.livingMarkdownUrl!)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <FileText className="h-3 w-3 text-violet-600" />
                  .md
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="url"
                value={notebookUrlDraft}
                onChange={(e) => setNotebookUrlDraft(e.target.value)}
                placeholder="Link https://notebooklm.google.com/notebook/..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
              />
              <button
                type="button"
                onClick={() => void handleSaveNotebookUrl()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Save className="h-3 w-3" />
                Lưu
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleOpenExternal(
                    notebookUrlDraft.trim() || 'https://notebooklm.google.com/'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
              >
                <ExternalLink className="h-3 w-3" />
                NotebookLM
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sub-mode Tab Switcher */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
          <button
            type="button"
            onClick={() => setSubTab('chat')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              subTab === 'chat'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-blue-600" />
            AI Analyst Chat
          </button>
          <button
            type="button"
            onClick={() => setSubTab('deep_research')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              subTab === 'deep_research'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Microscope className="h-3.5 w-3.5 text-amber-500" />
            {engine === 'local'
              ? 'Tổng hợp sâu (Nội bộ)'
              : engine === 'external_ai'
                ? `Tổng hợp sâu (${externalProviderShortName(externalProvider)})`
                : 'Deep Research (Cloud)'}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('library')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              subTab === 'library'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FolderOpen className="h-3.5 w-3.5 text-emerald-600" />
            Thư viện ({combinedAnalyses.length})
          </button>
        </div>

        {subTab === 'chat' && chatMessages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setChatMessages([]);
              setLastInteractionId(undefined);
              setSavedChatMap({});
            }}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
          >
            <MessageSquarePlus className="h-3 w-3" />
            Hội thoại mới
          </button>
        )}
      </div>

      {/* Mode 1: Multi-turn Chat */}
      {subTab === 'chat' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {chatMessages.length === 0 ? (
              <div className="mx-auto max-w-2xl space-y-3 py-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
                  <h4 className="text-xs font-bold text-slate-900">
                    {engine === 'local'
                      ? `AI Nội bộ (${selectedLocalModel}) · Hỏi đáp Offline ngay trên Mac`
                      : engine === 'external_ai'
                        ? `${externalProviderShortName(externalProvider)} · Phân tích trực tiếp dữ liệu NoteSync`
                        : 'Gemini Cloud RAG · Hỏi đáp trên FileSearchStore'}
                  </h4>
                  <p className="mt-1 text-xs text-slate-600">
                    {engine === 'local'
                      ? `Đang kết nối ${topicSessions.length} ghi chú & ${localSops.length} SOP cục bộ. Dữ liệu chỉ xử lý trên máy Mac cho đến khi bạn bấm "Đưa lên Cloud".`
                      : engine === 'external_ai'
                        ? `Đang cấp quyền đọc ${topicSessions.length} ghi chú, ${localSops.length} SOP cục bộ${includeExternalImages ? ' và ảnh hiện trường gần nhất' : ''} cho ${externalProviderShortName(externalProvider)}.`
                        : currentRecord.fileSearchStoreName
                          ? `Đang dùng kho Cloud "${currentRecord.fileSearchStoreDisplayName || topicLabel}" (${indexedSessionCount} notes, ${currentRecord.uploadedSops.length} SOP).`
                          : 'Chưa đồng bộ chủ đề này lên Gemini Cloud. Bấm "Đẩy chủ đề lên Gemini Cloud" ở trên.'}
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {CHAT_QUICK_PROMPTS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void handleSendChat(q)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-left text-[11px] font-medium text-slate-700 transition hover:border-blue-300 hover:bg-blue-50/60"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              chatMessages.map((msg, idx) => {
                const savedId = savedChatMap[msg.id];
                const savedObj = savedId
                  ? combinedAnalyses.find((a) => a.id === savedId)
                  : undefined;
                return (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-xl border px-3.5 py-2.5 shadow-2xs ${
                        msg.role === 'user'
                          ? 'border-blue-200 bg-blue-50 text-slate-900'
                          : 'border-slate-200 bg-white text-slate-800'
                      }`}
                    >
                      {msg.role === 'user' ? (
                        <p className="whitespace-pre-wrap text-xs font-medium text-slate-900">
                          {msg.text}
                        </p>
                      ) : (
                        <>
                          <MarkdownViewer markdown={msg.text} />
                          {msg.citations && msg.citations.length > 0 && (
                            <div className="mt-2.5 border-t border-slate-100 pt-2">
                              <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                                Nguồn trích dẫn ({msg.citations.length})
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {msg.citations.map((c, cIdx) => (
                                  <span
                                    key={cIdx}
                                    className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700"
                                  >
                                    <FileText className="h-2.5 w-2.5 text-blue-600" />
                                    {c.title}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                          <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCopyMarkdown(msg.id, msg.text)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                            >
                              {copiedId === msg.id ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              Copy
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveChatMessage(msg, idx, false)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900"
                            >
                              <BookmarkCheck className="h-3 w-3" />
                              {savedObj && savedObj.syncToCloud === false ? 'Đã lưu Nội bộ' : 'Lưu Nội bộ'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveChatMessage(msg, idx, true)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-800"
                            >
                              <CloudUpload className="h-3 w-3" />
                              {savedObj && savedObj.syncToCloud !== false
                                ? 'Đã đánh dấu lên Cloud'
                                : 'Đưa lên Cloud'}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {chatBusy && (
              <div className="flex justify-start">
                <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600 shadow-2xs">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                  {engine === 'local'
                    ? `${selectedLocalModel} đang phân tích cục bộ trên Mac...`
                    : engine === 'external_ai'
                      ? `${externalProviderShortName(externalProvider)} đang phân tích dữ liệu NoteSync...`
                      : 'Đang truy xuất qua Gemini Cloud FileSearch...'}
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendChat();
            }}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-2.5"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={`Hỏi ${engine === 'local' ? 'AI Nội bộ' : engine === 'external_ai' ? externalProviderShortName(externalProvider) : 'Gemini Cloud'} về "${topicLabel}"...`}
              className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500 focus:bg-white"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                engine === 'local'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : engine === 'external_ai'
                    ? 'bg-violet-600 hover:bg-violet-700'
                    : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              <Send className="h-3.5 w-3.5" />
              Gửi
            </button>
          </form>
        </div>
      )}

      {/* Mode 2: Deep Synthesis (Local) / Deep Research (Cloud) */}
      {subTab === 'deep_research' && (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {engine === 'local' ? (
                <div className="flex items-center gap-2 text-xs font-bold text-emerald-800">
                  <HardDrive className="h-4 w-4 text-emerald-600" />
                  Phân tích 2 chặng cục bộ trên {selectedLocalModel} (Offline 100%)
                </div>
              ) : engine === 'external_ai' ? (
                <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-violet-900">
                  <Sparkles className="h-4 w-4 text-violet-600" />
                  Phân tích tổng hợp bằng {externalProviderShortName(externalProvider)} ({topicSessions.length} phiên · {localSops.length} SOP)
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-xs font-bold text-slate-800">Agent:</label>
                  <select
                    value={researchAgent}
                    onChange={(e) => setResearchAgent(e.target.value as DeepResearchAgentId)}
                    disabled={researchRunning}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-800 outline-none"
                  >
                    <option value="deep-research-preview-04-2026">
                      Deep Research (Nhanh &amp; Hiệu quả)
                    </option>
                    <option value="deep-research-max-preview-04-2026">
                      Deep Research Max (Toàn diện tối đa)
                    </option>
                  </select>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={collaborativePlanning}
                      onChange={(e) => setCollaborativePlanning(e.target.checked)}
                      disabled={researchRunning}
                      className="accent-amber-500"
                    />
                    Duyệt kế hoạch trước khi chạy
                  </label>
                </div>
              )}

              <span className="text-[11px] text-slate-500">
                {engine === 'local' || engine === 'external_ai'
                  ? 'Tự lưu ở chế độ Nội bộ trên Mac'
                  : currentRecord.fileSearchStoreName
                    ? 'Có kết nối FileSearchStore'
                    : 'Chưa gắn FileSearchStore'}
              </span>
            </div>

            <textarea
              rows={3}
              value={researchPrompt}
              onChange={(e) => setResearchPrompt(e.target.value)}
              disabled={researchRunning}
              placeholder="Mô tả bài toán nghiên cứu chuyên sâu (xu hướng thông số, truy nguyên nguyên nhân lỗi, đối chiếu SOP)..."
              className="mt-2.5 w-full rounded-lg border border-slate-300 bg-slate-50 p-2.5 text-xs text-slate-900 outline-none focus:border-blue-500 focus:bg-white"
            />

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {DEEP_RESEARCH_QUICK_PROMPTS.map((tpl, i) => (
                  <button
                    key={i}
                    type="button"
                    disabled={researchRunning}
                    onClick={() => setResearchPrompt(tpl)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[10.5px] font-medium text-slate-600 hover:bg-slate-100"
                  >
                    Mẫu {i + 1}
                  </button>
                ))}
              </div>

              {researchRunning ? (
                <button
                  type="button"
                  onClick={() => void handleCancelDeepResearch()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                >
                  <Square className="h-3.5 w-3.5" />
                  Dừng ({formatDuration(researchElapsedSec)})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!researchPrompt.trim()}
                  onClick={() => void handleStartDeepAnalysis()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-950 shadow-2xs hover:bg-amber-400 disabled:opacity-50"
                >
                  <Microscope className="h-3.5 w-3.5" />
                  {engine === 'local'
                    ? 'Chạy Tổng hợp Nội bộ'
                    : engine === 'external_ai'
                      ? `Chạy phân tích (${externalProviderShortName(externalProvider)})`
                      : 'Chạy Cloud Deep Research'}
                </button>
              )}
            </div>
          </div>

          {researchRunning && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-blue-900">
                  <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                  Đang xử lý ({researchStatusText})
                </div>
                <span className="tabular-nums rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-blue-700">
                  {formatDuration(researchElapsedSec)}
                </span>
              </div>
              {researchThoughts.length > 0 && (
                <div className="mt-2 space-y-1 rounded-lg border border-blue-100 bg-white p-2.5 text-[11px] text-slate-700">
                  {researchThoughts.map((t, idx) => (
                    <div key={idx} className="truncate">
                      • {t}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {researchOutput && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-bold text-slate-900">
                    {researchOutput.isPlanProposal
                      ? 'Đề xuất Kế hoạch Nghiên cứu (Chờ phê duyệt)'
                      : 'Báo cáo Phân tích Chuyên sâu'}
                  </h4>
                  {researchOutput.savedId && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        researchOutput.syncToCloud === false
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-blue-50 text-blue-700'
                      }`}
                    >
                      {researchOutput.syncToCloud === false ? '🔒 Chỉ nội bộ (Mac)' : '☁️ Sync Cloud'}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {researchOutput.savedId && researchOutput.syncToCloud === false && (
                    <button
                      type="button"
                      onClick={() => void handleToggleAnalysisCloudSync(researchOutput.savedId!, true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                    >
                      <CloudUpload className="h-3 w-3" />
                      Đưa lên Cloud (Sync S26U)
                    </button>
                  )}
                  {researchOutput.savedId && (
                    <button
                      type="button"
                      disabled={exportingDocId === researchOutput.savedId}
                      onClick={() => {
                        const found = combinedAnalyses.find((a) => a.id === researchOutput.savedId);
                        if (found) void handleExportAnalysisDoc(found);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Xuất Google Doc chia sẻ
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown('dr_out', researchOutput.markdown)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedId === 'dr_out' ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    Copy
                  </button>
                </div>
              </div>

              {researchOutput.isPlanProposal && (
                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                  <input
                    type="text"
                    value={planFeedback}
                    onChange={(e) => setPlanFeedback(e.target.value)}
                    placeholder="Ghi chú bổ sung cho kế hoạch (không bắt buộc)..."
                    className="min-w-0 flex-1 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleApproveResearchPlan()}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950 hover:bg-amber-400"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Duyệt &amp; Bắt đầu nghiên cứu
                  </button>
                </div>
              )}

              <MarkdownViewer markdown={researchOutput.markdown} />

              {researchOutput.citations.length > 0 && (
                <div className="mt-3 border-t border-slate-100 pt-2">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                    Nguồn tham chiếu ({researchOutput.citations.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {researchOutput.citations.map((c, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10.5px] text-slate-700"
                      >
                        <FileText className="h-2.5 w-2.5 text-blue-600" />
                        {c.title}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Mode 3: Saved Analyses Library with Local/Cloud Filter & 1-click Share */}
      {subTab === 'library' && (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white">
            <div className="space-y-1.5 border-b border-slate-100 px-3 py-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  Đã lưu ({filteredAnalyses.length})
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-600">
                  <input
                    type="checkbox"
                    checked={libraryFilterTopicOnly}
                    onChange={(e) => setLibraryFilterTopicOnly(e.target.checked)}
                    className="accent-blue-600"
                  />
                  Chỉ chủ đề này
                </label>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5 text-[10.5px] font-semibold">
                {(['all', 'local', 'cloud'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setLibraryFilter(f)}
                    className={`rounded py-1 ${
                      libraryFilter === f ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                    }`}
                  >
                    {f === 'all' ? 'Tất cả' : f === 'local' ? 'Nội bộ' : 'Cloud'}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {filteredAnalyses.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-400">
                  Chưa có báo cáo phân tích nào phù hợp bộ lọc.
                </p>
              ) : (
                filteredAnalyses.map((item) => {
                  const selected = activeLibraryItem?.id === item.id;
                  const isCloud = item.syncToCloud !== false;
                  return (
                    <div
                      key={item.id}
                      onClick={() => setSelectedAnalysisId(item.id)}
                      className={`cursor-pointer rounded-lg border p-2 transition ${
                        selected
                          ? 'border-blue-300 bg-blue-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                              item.mode === 'deep_research'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-blue-100 text-blue-800'
                            }`}
                          >
                            {item.mode === 'deep_research' ? 'Deep' : 'Chat'}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                              isCloud
                                ? 'bg-sky-100 text-sky-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {isCloud ? 'Cloud' : 'Nội bộ'}
                          </span>
                          {(item.engine === 'chatgpt' ||
                            item.engine === 'meta_muse' ||
                            item.engine === 'claude') && (
                            <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[9.5px] font-semibold text-violet-800">
                              {item.engine === 'chatgpt'
                                ? 'ChatGPT'
                                : item.engine === 'meta_muse'
                                  ? 'Muse AI'
                                  : 'Claude'}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400">
                          {item.createdAt.slice(0, 10)}
                        </span>
                      </div>
                      <div className="mt-1 line-clamp-2 text-xs font-semibold text-slate-900">
                        {item.title}
                      </div>
                      <div className="mt-0.5 truncate text-[10px] text-slate-500">
                        {item.topicLabel} · {item.agentOrModel}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-4">
            {activeLibraryItem ? (
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900">{activeLibraryItem.title}</h4>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {activeLibraryItem.topicLabel} · {activeLibraryItem.agentOrModel} ·{' '}
                      {activeLibraryItem.createdAt.slice(0, 16).replace('T', ' ')}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeLibraryItem.syncToCloud === false ? (
                      <button
                        type="button"
                        onClick={() => void handleToggleAnalysisCloudSync(activeLibraryItem.id, true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                      >
                        <CloudUpload className="h-3 w-3" />
                        Đưa lên Cloud (Sync S26U)
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleToggleAnalysisCloudSync(activeLibraryItem.id, false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Lock className="h-3 w-3 text-emerald-600" />
                        Chuyển về Nội bộ
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={exportingDocId === activeLibraryItem.id}
                      onClick={() => void handleExportAnalysisDoc(activeLibraryItem)}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      {exportingDocId === activeLibraryItem.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <ExternalLink className="h-3 w-3" />
                      )}
                      Xuất Google Doc
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyMarkdown(activeLibraryItem.id, activeLibraryItem.markdown)
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      {copiedId === activeLibraryItem.id ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      Copy
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        const next = await deleteAnyAnalysis(watchFolder, activeLibraryItem.id);
                        setCombinedAnalyses(next);
                        if (selectedAnalysisId === activeLibraryItem.id) {
                          setSelectedAnalysisId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3 w-3" />
                      Xóa
                    </button>
                  </div>
                </div>
                <MarkdownViewer markdown={activeLibraryItem.markdown} />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-slate-400">
                Chọn một phân tích bên trái để xem chi tiết.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
