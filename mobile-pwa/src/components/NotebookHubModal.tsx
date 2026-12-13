import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type { LocalSession } from '../types';
import {
  createEmptyTopicNotebookRecord,
  getMobileGeminiApiKey,
  getTopicLabel,
  loadDeepAnalysesStoreLocal,
  loadTopicNotebooksStoreLocal,
  normalizeTopicKey,
  openExternalUrl,
  type RAGCitation,
  type SavedDeepAnalysis,
  setMobileGeminiApiKey,
  upsertDeepAnalysisLocal,
  upsertTopicNotebookLocal,
} from '../services/aiNotebookStore';
import { pushReportsMetadataToDrive, upsertMobileLivingGoogleDoc } from '../services/driveSync';
import { askMobileGeminiRag } from '../services/mobileGeminiRag';
import { MarkdownViewer } from './MarkdownViewer';

type HubTab = 'notebooklm' | 'analyses' | 'ask';

interface NotebookHubModalProps {
  sessions: LocalSession[];
  activeSession: LocalSession | null;
  isGoogleLinked: boolean;
  onSyncReportsDone?: () => void;
  onClose: () => void;
}

interface MobileChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: RAGCitation[];
}

export const NotebookHubModal: React.FC<NotebookHubModalProps> = ({
  sessions,
  activeSession,
  isGoogleLinked,
  onSyncReportsDone,
  onClose,
}) => {
  const [topicKey, setTopicKey] = useState<string>(() => normalizeTopicKey(activeSession?.topic));
  const [tab, setTab] = useState<HubTab>('notebooklm');
  const [notebooksStore, setNotebooksStore] = useState(() => loadTopicNotebooksStoreLocal());
  const [analysesStore, setAnalysesStore] = useState(() => loadDeepAnalysesStoreLocal());

  // NotebookLM Bridge state
  const [notebookUrlDraft, setNotebookUrlDraft] = useState('');
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ ok: boolean; msg: string } | null>(null);

  // Saved analyses viewer
  const [selectedAnalysis, setSelectedAnalysis] = useState<SavedDeepAnalysis | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Mobile Quick RAG state
  const [geminiKeyDraft, setGeminiKeyDraft] = useState(() => getMobileGeminiApiKey());
  const [hasGeminiKey, setHasGeminiKey] = useState(() => Boolean(getMobileGeminiApiKey()));
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatMessages, setChatMessages] = useState<MobileChatMsg[]>([]);
  const [lastInteractionId, setLastInteractionId] = useState<string | undefined>(undefined);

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
  const currentRecord = useMemo(
    () =>
      notebooksStore.items[topicKey] || createEmptyTopicNotebookRecord(topicKey, topicLabel),
    [notebooksStore.items, topicKey, topicLabel]
  );

  useEffect(() => {
    setNotebookUrlDraft(currentRecord.notebookLmUrl || '');
    setChatMessages([]);
    setLastInteractionId(undefined);
  }, [topicKey, currentRecord.notebookLmUrl]);

  const filteredAnalyses = useMemo(() => {
    const forTopic = analysesStore.items.filter((i) => i.topicKey === topicKey);
    return forTopic.length > 0 ? forTopic : analysesStore.items;
  }, [analysesStore.items, topicKey]);

  const handleSaveNotebookUrl = async () => {
    const clean = notebookUrlDraft.trim();
    upsertTopicNotebookLocal(topicKey, topicLabel, (prev) => ({
      ...prev,
      notebookLmUrl: clean || undefined,
    }));
    setNotebooksStore(loadTopicNotebooksStoreLocal());
    if (isGoogleLinked) {
      try {
        await pushReportsMetadataToDrive();
        onSyncReportsDone?.();
      } catch {
        // Offline OK — local state saved and will push next sync
      }
    }
    setStatusBanner({
      ok: true,
      msg: clean ? 'Đã lưu link NotebookLM (đồng bộ Drive sang Mac).' : 'Đã xóa link NotebookLM.',
    });
  };

  const handleUpdateLivingDoc = async () => {
    if (!isGoogleLinked) {
      setStatusBanner({ ok: false, msg: 'Cần kết nối Google Drive trước khi xuất Living Doc.' });
      return;
    }
    setBusyMsg('Đang cập nhật Living Doc lên Google Drive...');
    setStatusBanner(null);
    try {
      const res = await upsertMobileLivingGoogleDoc({
        topicKey,
        topicLabel,
        sessions: topicSessions,
        onProgress: (msg) => setBusyMsg(msg),
      });
      setNotebooksStore(loadTopicNotebooksStoreLocal());
      onSyncReportsDone?.();
      setStatusBanner({
        ok: true,
        msg: `Đã cập nhật Living Doc (${res.record.lastLivingSessionCount || topicSessions.length} ghi chú). Trong NotebookLM chỉ cần bấm Sync!`,
      });
    } catch (err) {
      setStatusBanner({
        ok: false,
        msg: err instanceof Error ? err.message : 'Không cập nhật được Living Doc.',
      });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleAskGemini = async (qOverride?: string) => {
    const question = (qOverride ?? chatInput).trim();
    if (!question || chatBusy) return;
    setChatMessages((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text: question }]);
    if (!qOverride) setChatInput('');
    setChatBusy(true);
    setStatusBanner(null);
    try {
      const res = await askMobileGeminiRag({
        topicLabel,
        prompt: question,
        fileSearchStoreName: currentRecord.fileSearchStoreName,
        previousInteractionId: lastInteractionId,
        fallbackSessions: topicSessions,
      });
      if (res.interactionId) setLastInteractionId(res.interactionId);
      setChatMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: res.text,
          citations: res.citations,
        },
      ]);
    } catch (err) {
      setStatusBanner({
        ok: false,
        msg: err instanceof Error ? err.message : 'Lỗi hỏi Gemini.',
      });
    } finally {
      setChatBusy(false);
    }
  };

  const handleSaveMobileAnswer = async (msg: MobileChatMsg, idx: number) => {
    const prevUser = [...chatMessages]
      .slice(0, idx)
      .reverse()
      .find((m) => m.role === 'user');
    const prompt = prevUser?.text || 'Mobile Gemini Q&A';
    const next = upsertDeepAnalysisLocal({
      id: `mchat_${Date.now()}`,
      topicKey,
      topicLabel,
      mode: 'rag_chat',
      agentOrModel: 'gemini-mobile',
      title: prompt.slice(0, 68),
      prompt,
      markdown: msg.text,
      citations: msg.citations || [],
      status: 'completed',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    setAnalysesStore(next);
    if (isGoogleLinked) {
      void pushReportsMetadataToDrive().catch(() => {});
    }
    setStatusBanner({ ok: true, msg: 'Đã lưu vào Báo cáo AI (đồng bộ sang Mac).' });
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 backdrop-blur-[1px] sm:items-center sm:p-4">
      <div className="flex h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-slate-50 text-slate-900 shadow-2xl sm:h-[84vh] sm:rounded-2xl">
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-600" />
            <h2 className="text-sm font-bold text-slate-900">AI &amp; NotebookLM Hub</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-100 p-1.5 text-slate-600 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Topic Picker + Sub-tabs */}
        <div className="space-y-2 border-b border-slate-200 bg-white px-4 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <select
              value={topicKey}
              onChange={(e) => setTopicKey(e.target.value)}
              className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-900 outline-none focus:border-blue-500"
            >
              <option value="__all__">Tất cả ghi chú ({sessions.length})</option>
              {availableTopics.map(([name, count]) => (
                <option key={name} value={name}>
                  {name} ({count})
                </option>
              ))}
            </select>
            <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
              {topicSessions.length} notes
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setTab('notebooklm')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold transition ${
                tab === 'notebooklm' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 text-amber-500" />
              NotebookLM
            </button>
            <button
              type="button"
              onClick={() => setTab('analyses')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold transition ${
                tab === 'analyses' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
              }`}
            >
              <FolderOpen className="h-3.5 w-3.5 text-emerald-600" />
              Báo cáo ({analysesStore.items.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('ask')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold transition ${
                tab === 'ask' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
              }`}
            >
              <MessageSquareText className="h-3.5 w-3.5 text-blue-600" />
              Hỏi Gemini
            </button>
          </div>
        </div>

        {/* Status / Progress Banner */}
        {(busyMsg || statusBanner) && (
          <div
            className={`flex items-center gap-2 border-b px-4 py-2 text-xs ${
              busyMsg
                ? 'border-blue-200 bg-blue-50 text-blue-800'
                : statusBanner?.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {busyMsg ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : statusBanner?.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="flex-1">{busyMsg || statusBanner?.msg}</span>
          </div>
        )}

        {/* Tab 1: NotebookLM Bridge */}
        {tab === 'notebooklm' && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <h3 className="text-xs font-bold text-slate-900">1. NotebookLM cho chủ đề này</h3>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Mở nhanh NotebookLM đã gắn nguồn Living Doc trên S26 Ultra.
              </p>

              <div className="mt-2.5 flex items-center gap-1.5">
                <input
                  type="url"
                  value={notebookUrlDraft}
                  onChange={(e) => setNotebookUrlDraft(e.target.value)}
                  placeholder="https://notebooklm.google.com/notebook/..."
                  className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveNotebookUrl()}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                >
                  <Save className="h-3.5 w-3.5" />
                  Lưu
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  void openExternalUrl(
                    notebookUrlDraft.trim() || 'https://notebooklm.google.com/'
                  )
                }
                className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-xs font-bold text-white shadow-2xs active:scale-[0.99]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {notebookUrlDraft.trim() ? 'Mở NotebookLM của Chủ đề' : 'Mở Google NotebookLM'}
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    2. Living Doc &amp; Sheet trên Drive
                  </h3>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Đẩy ghi chú mới từ S26 Ultra vào cùng 1 Google Doc (giữ nguyên fileId).
                  </p>
                </div>
                {currentRecord.lastLivingExportAt && (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    {currentRecord.lastLivingExportAt.slice(5, 16).replace('T', ' ')}
                  </span>
                )}
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={Boolean(busyMsg) || topicSessions.length === 0}
                  onClick={() => void handleUpdateLivingDoc()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-bold text-slate-950 shadow-2xs active:scale-[0.99] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busyMsg ? 'animate-spin' : ''}`} />
                  Cập nhật Living Doc
                </button>

                {currentRecord.livingDocUrl && (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(currentRecord.livingDocUrl!)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                  >
                    <FileText className="h-3.5 w-3.5 text-blue-600" />
                    Mở Doc
                  </button>
                )}

                {currentRecord.livingSheetUrl && (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(currentRecord.livingSheetUrl!)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                    Mở Sheet
                  </button>
                )}
              </div>
            </div>

            {currentRecord.fileSearchStoreName && (
              <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900">
                <div className="font-bold">Kho tri thức Gemini đã đồng bộ từ Mac:</div>
                <div className="mt-0.5 text-[11px] text-blue-800">
                  {currentRecord.fileSearchStoreDisplayName || topicLabel} ·{' '}
                  {Object.keys(currentRecord.indexedSessions || {}).length} notes ·{' '}
                  {(currentRecord.uploadedSops || []).length} SOP
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Saved Deep Research & AI Reports (Offline-readable) */}
        {tab === 'analyses' && (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {selectedAnalysis ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                <div className="mb-2.5 flex items-start justify-between gap-2 border-b border-slate-100 pb-2">
                  <div>
                    <button
                      type="button"
                      onClick={() => setSelectedAnalysis(null)}
                      className="mb-1 text-[11px] font-bold text-blue-600"
                    >
                      ← Quay lại danh sách
                    </button>
                    <h4 className="text-sm font-bold text-slate-900">{selectedAnalysis.title}</h4>
                    <p className="text-[11px] text-slate-500">
                      {selectedAnalysis.topicLabel} · {selectedAnalysis.createdAt.slice(0, 16).replace('T', ' ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(selectedAnalysis.id, selectedAnalysis.markdown)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                  >
                    {copiedId === selectedAnalysis.id ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    Copy
                  </button>
                </div>
                <MarkdownViewer markdown={selectedAnalysis.markdown} />
              </div>
            ) : filteredAnalyses.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                Chưa có báo cáo Deep Research / AI Analyst nào được đồng bộ từ Mac.
              </div>
            ) : (
              <div className="space-y-2">
                {filteredAnalyses.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedAnalysis(item)}
                    className="w-full rounded-2xl border border-slate-200 bg-white p-3 text-left shadow-2xs transition hover:border-blue-300"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                          item.mode === 'deep_research'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-blue-100 text-blue-800'
                        }`}
                      >
                        {item.mode === 'deep_research' ? 'Deep Research' : 'AI Chat'}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {item.createdAt.slice(0, 10)}
                      </span>
                    </div>
                    <div className="mt-1.5 text-xs font-bold text-slate-900">{item.title}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">{item.topicLabel}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Quick Gemini RAG Q&A on Mobile */}
        {tab === 'ask' && (
          <div className="flex min-h-0 flex-1 flex-col">
            {!hasGeminiKey ? (
              <div className="p-4">
                <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
                  <h3 className="text-xs font-bold text-slate-900">
                    Nhập Gemini API Key để hỏi đáp trực tiếp trên S26 Ultra
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {currentRecord.fileSearchStoreName
                      ? 'Sẽ truy vấn trực tiếp kho FileSearch đa phương thức (bao gồm ảnh & SOP) đã đồng bộ từ Mac.'
                      : 'Sẽ phân tích trực tiếp trên nội dung text & bảng của các ghi chú hiện có trên máy.'}
                  </p>
                  <input
                    type="password"
                    value={geminiKeyDraft}
                    onChange={(e) => setGeminiKeyDraft(e.target.value)}
                    placeholder="AIzaSy..."
                    className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={!geminiKeyDraft.trim()}
                    onClick={() => {
                      setMobileGeminiApiKey(geminiKeyDraft);
                      setHasGeminiKey(Boolean(geminiKeyDraft.trim()));
                    }}
                    className="w-full rounded-xl bg-blue-600 py-2 text-xs font-bold text-white disabled:opacity-50"
                  >
                    Lưu Gemini API Key
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5">
                  {chatMessages.length === 0 ? (
                    <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3.5 text-xs text-slate-600">
                      <div className="font-bold text-slate-900">
                        {currentRecord.fileSearchStoreName
                          ? `Đang dùng Gemini FileSearch (${topicLabel})`
                          : `Đang phân tích ghi chú cục bộ (${topicLabel})`}
                      </div>
                      <div className="grid grid-cols-1 gap-1.5">
                        {[
                          'Tóm tắt những điểm bất thường / lỗi gần đây nhất?',
                          'Các thông số chính đang thay đổi như thế nào qua các ngày?',
                        ].map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => void handleAskGemini(q)}
                            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-[11px] font-medium text-slate-700"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    chatMessages.map((m, idx) => (
                      <div
                        key={m.id}
                        className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[90%] rounded-2xl border px-3 py-2 shadow-2xs ${
                            m.role === 'user'
                              ? 'border-blue-200 bg-blue-50 text-slate-900'
                              : 'border-slate-200 bg-white text-slate-800'
                          }`}
                        >
                          {m.role === 'user' ? (
                            <p className="text-xs font-medium">{m.text}</p>
                          ) : (
                            <>
                              <MarkdownViewer markdown={m.text} />
                              {m.citations && m.citations.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1 border-t border-slate-100 pt-1.5">
                                  {m.citations.map((c, cIdx) => (
                                    <span
                                      key={cIdx}
                                      className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600"
                                    >
                                      {c.title}
                                    </span>
                                  ))}
                                </div>
                              )}
                              <div className="mt-1.5 flex justify-end gap-3 border-t border-slate-100 pt-1">
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(m.id, m.text)}
                                  className="text-[11px] font-medium text-slate-500"
                                >
                                  {copiedId === m.id ? 'Đã copy' : 'Copy'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveMobileAnswer(m, idx)}
                                  className="text-[11px] font-semibold text-blue-600"
                                >
                                  Lưu báo cáo
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                  {chatBusy && (
                    <div className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                      Gemini đang phân tích...
                    </div>
                  )}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAskGemini();
                  }}
                  className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
                >
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder={`Hỏi về "${topicLabel}"...`}
                    className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={chatBusy || !chatInput.trim()}
                    className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </form>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
