import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Crop,
  FilePlus2,
  FileSpreadsheet,
  Folder,
  Image as ImageIcon,
  ImagePlus,
  Languages,
  MessageSquareText,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Plus,
  Printer,
  Send,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ResolvedEntry } from '../types';
import { ImageCropEditModal } from './ImageCropEditModal';
import { TableImportModal } from './TableImportModal';
import { ResizableTable } from './ResizableTable';
import { ShareNoteModal } from './ShareNoteModal';
import { translateViToEn } from '../utils/translateViToEn';

const PRESET_TAGS = ['Work', 'Field', 'Idea', 'Urgent'];
const IMAGE_SIZES = [
  { label: 'Original', value: 0 },
  { label: '1600px', value: 1600 },
  { label: '1024px', value: 1024 },
  { label: '640px', value: 640 },
] as const;

interface FieldLogViewerProps {
  width: number;
  showSidebar: boolean;
  onShowSidebar: () => void;
  showReport: boolean;
  onToggleReport: () => void;
  onInsertEntry: (entry: ResolvedEntry) => Promise<void> | void;
  onInsertCroppedImage: (dataUrl: string, caption: string) => void;
  onInsertAll: () => Promise<void> | void;
  onExportNotePdf: () => void;
}

export const FieldLogViewer: React.FC<FieldLogViewerProps> = ({
  width,
  showSidebar,
  onShowSidebar,
  showReport,
  onToggleReport,
  onInsertEntry,
  onInsertCroppedImage,
  onInsertAll,
  onExportNotePdf,
}) => {
  const {
    sessions,
    activeSession,
    imageCache,
    getImageBase64,
    updateNoteMeta,
    addTextNote,
    addTableNote,
    updateTableNote,
    addImageNote,
    overwriteImageNote,
    deleteEntry,
  } = useAppStore();
  const [showTableModal, setShowTableModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [editingImage, setEditingImage] = useState<{
    entryId: string;
    imagePath?: string | null;
    src: string;
    caption: string;
  } | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [quickNote, setQuickNote] = useState('');
  const [customTag, setCustomTag] = useState('');
  const [addingTopic, setAddingTopic] = useState(false);
  const [topicInput, setTopicInput] = useState('');

  // Pending image note state (from file picker, paste Cmd+V, or drag-and-drop)
  const [pendingImageBlob, setPendingImageBlob] = useState<Blob | null>(null);
  const [pendingImagePreview, setPendingImagePreview] = useState<string | null>(null);
  const [pendingCaption, setPendingCaption] = useState('');
  const [imageMaxWidth, setImageMaxWidth] = useState<number>(1600);
  const [savingImage, setSavingImage] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setTitleDraft(activeSession?.title || '');
  }, [activeSession]);

  useEffect(() => {
    if (!pendingImageBlob) {
      setPendingImagePreview(null);
      return;
    }
    const url = URL.createObjectURL(pendingImageBlob);
    setPendingImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingImageBlob]);

  const queueImageForCaption = (blob: Blob) => {
    if (!activeSession) return;
    setPendingImageBlob(blob);
    setPendingCaption('');
  };

  const handleImageFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) queueImageForCaption(file);
    e.target.value = '';
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (!activeSession) return;
    const items = Array.from(e.clipboardData.items);
    const imageItem = items.find((it) => it.type.startsWith('image/'));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        e.preventDefault();
        queueImageForCaption(file);
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (!activeSession) return;
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
    if (file) {
      queueImageForCaption(file);
    }
  };

  const handleSaveImageNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !pendingImageBlob || savingImage) return;
    setSavingImage(true);
    try {
      await addImageNote(
        activeSession.session_path,
        pendingImageBlob,
        pendingCaption,
        imageMaxWidth
      );
      setPendingImageBlob(null);
      setPendingCaption('');
    } finally {
      setSavingImage(false);
    }
  };

  const handleSaveTitle = () => {
    if (!activeSession) return;
    if (titleDraft.trim() && titleDraft.trim() !== activeSession.title) {
      void updateNoteMeta(
        activeSession.session_path,
        titleDraft,
        activeSession.tags,
        activeSession.pinned,
        activeSession.topic
      );
    }
  };

  const handleTogglePin = () => {
    if (!activeSession) return;
    void updateNoteMeta(
      activeSession.session_path,
      activeSession.title,
      activeSession.tags,
      !activeSession.pinned,
      activeSession.topic
    );
  };

  const handleToggleTag = (tag: string) => {
    if (!activeSession) return;
    const current = activeSession.tags || [];
    const next = current.includes(tag) ? current.filter((t) => t !== tag) : [...current, tag];
    void updateNoteMeta(
      activeSession.session_path,
      activeSession.title,
      next,
      activeSession.pinned,
      activeSession.topic
    );
  };

  const handleAddCustomTag = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !customTag.trim()) return;
    const next = Array.from(new Set([...(activeSession.tags || []), customTag.trim()]));
    void updateNoteMeta(
      activeSession.session_path,
      activeSession.title,
      next,
      activeSession.pinned,
      activeSession.topic
    );
    setCustomTag('');
  };

  const handleChangeTopic = (nextTopic: string | null) => {
    if (!activeSession) return;
    void updateNoteMeta(
      activeSession.session_path,
      activeSession.title,
      activeSession.tags,
      activeSession.pinned,
      nextTopic?.trim() || null
    );
    setAddingTopic(false);
    setTopicInput('');
  };

  const existingTopics = Array.from(
    new Set(sessions.map((s) => s.topic?.trim()).filter(Boolean) as string[])
  ).sort((a, b) => a.localeCompare(b));

  const handleAddQuickNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !quickNote.trim()) return;
    await addTextNote(activeSession.session_path, quickNote);
    setQuickNote('');
  };

  const handleTranslateEntry = async (entry: ResolvedEntry) => {
    const sourceText =
      entry.type === 'text_note'
        ? entry.content || ''
        : entry.type === 'image_note'
          ? entry.caption || ''
          : entry.title || '';
    if (!sourceText.trim()) return;
    setTranslatingId(entry.id);
    setTranslateError(null);
    try {
      const en = await translateViToEn(sourceText);
      setTranslations((prev) => ({ ...prev, [entry.id]: en }));
    } catch (err) {
      setTranslateError(err instanceof Error ? err.message : 'Translation failed');
    } finally {
      setTranslatingId(null);
    }
  };

  const handleInsertTranslatedEntry = async (entry: ResolvedEntry) => {
    const enText = translations[entry.id];
    if (!enText) return;
    if (entry.type === 'text_note') {
      await onInsertEntry({ ...entry, content: enText });
    } else if (entry.type === 'image_note') {
      await onInsertEntry({ ...entry, caption: enText });
    } else if (entry.type === 'table_note') {
      await onInsertEntry({ ...entry, title: enText });
    }
  };

  return (
    <section
      style={showReport ? { width } : undefined}
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault();
        if (activeSession) setIsDraggingOver(true);
      }}
      onDragLeave={() => setIsDraggingOver(false)}
      onDrop={handleDrop}
      className={`relative flex flex-col border-r border-slate-200 bg-white text-slate-900 ${
        showReport ? 'shrink-0' : 'min-w-0 flex-1'
      } ${isDraggingOver ? 'ring-2 ring-inset ring-amber-400' : ''}`}
    >
      {/* Header: Editable Note Title, Pin, Insert All */}
      <div className="border-b border-slate-200 bg-white px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          {!showSidebar && (
            <button
              type="button"
              onClick={onShowSidebar}
              className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              title="Show Notebooks sidebar"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          {activeSession ? (
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleSaveTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-sm font-bold text-slate-900 hover:border-slate-300 focus:border-amber-500 focus:bg-slate-50 focus:outline-none"
            />
          ) : (
            <h2 className="text-sm font-bold text-slate-800">Note Stream</h2>
          )}

          <div className="flex shrink-0 items-center gap-1.5">
            {activeSession && (
              <>
                <button
                  type="button"
                  onClick={handleTogglePin}
                  className={`rounded-lg p-1.5 transition ${
                    activeSession.pinned
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-100 text-slate-500 hover:text-slate-900'
                  }`}
                  title={activeSession.pinned ? 'Unpin' : 'Pin'}
                >
                  <Pin className="h-3.5 w-3.5" />
                </button>

                {activeSession.entries.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={onExportNotePdf}
                      className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      title="Export Note directly to PDF"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowShareModal(true)}
                      className="flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100"
                      title="Share read-only web link"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      Share
                    </button>
                    <button
                      type="button"
                      onClick={onInsertAll}
                      className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-bold text-white shadow-2xs hover:bg-amber-600"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      Insert All
                    </button>
                  </>
                )}
              </>
            )}

            <button
              type="button"
              onClick={onToggleReport}
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                showReport
                  ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
              title={showReport ? 'Hide Report panel' : 'Open Report & Export panel'}
            >
              {showReport ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
              {showReport ? 'Hide Report' : 'Report / Export'}
            </button>
          </div>
        </div>

        {/* Category/Folder + Tags Editor */}
        {activeSession && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <div className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
              <Folder className="h-3 w-3 text-amber-500" />
              {addingTopic ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleChangeTopic(topicInput);
                  }}
                  className="inline-flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={topicInput}
                    onChange={(e) => setTopicInput(e.target.value)}
                    placeholder="Category..."
                    autoFocus
                    className="w-20 bg-transparent text-[10px] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="text-amber-600 hover:text-amber-700"
                    title="Save category"
                  >
                    <Check className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingTopic(false);
                      setTopicInput('');
                    }}
                    className="text-slate-400 hover:text-slate-600"
                    title="Cancel"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </form>
              ) : (
                <select
                  value={activeSession.topic || ''}
                  onChange={(e) => {
                    if (e.target.value === '__new_topic__') {
                      setAddingTopic(true);
                      setTopicInput('');
                    } else {
                      handleChangeTopic(e.target.value || null);
                    }
                  }}
                  aria-label="Note Category"
                  className="bg-transparent text-[10px] font-semibold focus:outline-none"
                >
                  <option value="">Uncategorized</option>
                  {existingTopics.map((topic) => (
                    <option key={topic} value={topic}>
                      {topic}
                    </option>
                  ))}
                  <option value="__new_topic__">+ New category...</option>
                </select>
              )}
            </div>

            {(activeSession.tags || []).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => handleToggleTag(tag)}
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-200"
                title="Click to remove tag"
              >
                #{tag}
                <X className="h-2.5 w-2.5" />
              </button>
            ))}
            {PRESET_TAGS.filter((t) => !(activeSession.tags || []).includes(t)).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => handleToggleTag(tag)}
                className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600 hover:border-amber-400 hover:text-amber-700"
              >
                + {tag}
              </button>
            ))}
            <form onSubmit={handleAddCustomTag} className="inline-flex items-center gap-1">
              <input
                type="text"
                value={customTag}
                onChange={(e) => setCustomTag(e.target.value)}
                placeholder="tag..."
                className="w-16 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-800 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-full bg-slate-100 p-0.5 text-slate-600 hover:bg-slate-200"
              >
                <Plus className="h-3 w-3" />
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Quick Text Note + Image Note Composer */}
      {activeSession && (
        <form
          onSubmit={handleAddQuickNote}
          className="flex items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2"
        >
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageFilePicked}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
            title="Add image note (or paste Cmd+V / drag & drop)"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Image
          </button>

          <button
            type="button"
            onClick={() => setShowTableModal(true)}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
            title="Import Excel / CSV or create editable table"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Table
          </button>

          <input
            type="text"
            value={quickNote}
            onChange={(e) => setQuickNote(e.target.value)}
            placeholder="Quick note or Cmd+V image..."
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!quickNote.trim()}
            className="shrink-0 rounded-lg bg-amber-500 p-1.5 text-white disabled:opacity-40"
            title="Save text note"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </form>
      )}

      {/* Entries Stream */}
      <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/50 p-3">
        {translateError && (
          <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
            <span>{translateError}</span>
            <button type="button" onClick={() => setTranslateError(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {!activeSession ? (
          <div className="mt-10 text-center text-xs text-slate-400">
            Select or create a note from the sidebar.
          </div>
        ) : activeSession.entries.length === 0 ? (
          <div className="mt-10 text-center text-xs text-slate-500">
            No items yet. Type a quick note, click <strong>Image</strong>, or paste/drop an image.
          </div>
        ) : (
          activeSession.entries.map((entry) => {
            const imgDataUrl = entry.image_path ? imageCache[entry.image_path] : undefined;
            return (
              <div
                key={entry.id}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs"
              >
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    {entry.type === 'image_note' ? (
                      <ImageIcon className="h-3.5 w-3.5 text-amber-500" />
                    ) : entry.type === 'table_note' ? (
                      <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <MessageSquareText className="h-3.5 w-3.5 text-sky-600" />
                    )}
                    <span className="font-mono text-xs font-bold text-slate-700">
                      {entry.timestamp}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">{entry.id}</span>
                  </div>

                  <div className="flex items-center gap-1">
                    {entry.type === 'image_note' && imgDataUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingImage({
                            entryId: entry.id,
                            imagePath: entry.image_path,
                            src: imgDataUrl,
                            caption: entry.caption || '',
                          })
                        }
                        className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        title="Crop / Edit image before inserting"
                      >
                        <Crop className="h-3 w-3" />
                        Crop
                      </button>
                    )}
                    {(entry.content || entry.caption || entry.title) && (
                      <button
                        type="button"
                        disabled={translatingId === entry.id}
                        onClick={() => void handleTranslateEntry(entry)}
                        className="flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                        title="Translate Vietnamese to English"
                      >
                        <Languages className="h-3 w-3" />
                        {translatingId === entry.id ? '...' : 'VI→EN'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void deleteEntry(activeSession.session_path, entry.id)}
                      className="rounded p-1 text-slate-400 hover:text-rose-500"
                      title="Delete item"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onInsertEntry(entry)}
                      className="flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-500 hover:text-white"
                    >
                      Insert
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {entry.type === 'image_note' ? (
                  <div>
                    {imgDataUrl ? (
                      <button
                        type="button"
                        onClick={() => setLightboxSrc(imgDataUrl)}
                        className="block w-full bg-slate-100"
                        title="Click to zoom"
                      >
                        <img
                          src={imgDataUrl}
                          alt={entry.caption || entry.image_file || 'Field photo'}
                          className="max-h-56 w-full object-contain"
                        />
                      </button>
                    ) : (
                      <div className="flex h-28 items-center justify-center bg-slate-100 text-xs text-slate-400">
                        Loading {entry.image_file}...
                      </div>
                    )}
                    {entry.caption && (
                      <p className="px-3 py-2 text-xs leading-relaxed text-slate-700">
                        {entry.caption}
                      </p>
                    )}
                  </div>
                ) : entry.type === 'table_note' ? (
                  <div className="p-2.5">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-800">
                        {entry.title || 'Standard Table'}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            const current = entry.rows || [['Col 1', 'Col 2']];
                            const cols = current[0]?.length || 2;
                            void updateTableNote(
                              activeSession.session_path,
                              entry.id,
                              entry.title || 'Standard Table',
                              [...current, Array(cols).fill('')]
                            );
                          }}
                          className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                        >
                          +Row
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const current = entry.rows || [['Col 1']];
                            void updateTableNote(
                              activeSession.session_path,
                              entry.id,
                              entry.title || 'Standard Table',
                              current.map((r, i) => [...r, i === 0 ? `Col ${r.length + 1}` : ''])
                            );
                          }}
                          className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                        >
                          +Col
                        </button>
                      </div>
                    </div>
                    <ResizableTable
                      tableId={entry.id}
                      rows={entry.rows || []}
                      onCommitCell={(rIdx, cIdx, next) => {
                        const nextRows = (entry.rows || []).map((r, ri) =>
                          ri === rIdx ? r.map((c, ci) => (ci === cIdx ? next : c)) : r
                        );
                        void updateTableNote(
                          activeSession.session_path,
                          entry.id,
                          entry.title || 'Standard Table',
                          nextRows
                        );
                      }}
                    />
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap px-3 py-2.5 text-xs leading-relaxed text-slate-800">
                    {entry.content}
                  </p>
                )}

                {translations[entry.id] && (
                  <div className="border-t border-blue-100 bg-blue-50/60 px-3 py-2">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-blue-700">
                        English (VI → EN)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(translations[entry.id]);
                          }}
                          className="rounded border border-blue-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100"
                        >
                          Copy EN
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleInsertTranslatedEntry(entry)}
                          className="flex items-center gap-0.5 rounded bg-blue-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-blue-700"
                        >
                          Insert EN
                          <ArrowRight className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setTranslations((prev) => {
                              const next = { ...prev };
                              delete next[entry.id];
                              return next;
                            })
                          }
                          className="text-slate-400 hover:text-slate-700"
                          title="Close translation"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
                      {translations[entry.id]}
                    </p>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Add Image Note Caption Modal */}
      {pendingImagePreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleSaveImageNote}
            className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <h3 className="text-sm font-bold text-slate-900">Add Image Note</h3>
              <button
                type="button"
                onClick={() => setPendingImageBlob(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="bg-slate-100 p-3">
              <img
                src={pendingImagePreview}
                alt="Pending note"
                className="mx-auto max-h-64 rounded object-contain"
              />
            </div>
            <div className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-600">Image Size:</span>
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {IMAGE_SIZES.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => setImageMaxWidth(s.value)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                        imageMaxWidth === s.value
                          ? 'bg-amber-500 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="text"
                autoFocus
                value={pendingCaption}
                onChange={(e) => setPendingCaption(e.target.value)}
                placeholder="Enter caption / note for this image..."
                className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingImageBlob(null)}
                  className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingImage}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  {savingImage ? 'Saving...' : 'Save Image Note'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Excel / Standard Table Import Modal */}
      {showTableModal && activeSession && (
        <TableImportModal
          onCancel={() => setShowTableModal(false)}
          onSave={async (title, rows) => {
            await addTableNote(activeSession.session_path, title, rows);
            setShowTableModal(false);
          }}
        />
      )}

      {/* Crop / Edit Image Modal */}
      {editingImage && activeSession && (
        <ImageCropEditModal
          imageSrc={editingImage.src}
          initialCaption={editingImage.caption}
          onCancel={() => setEditingImage(null)}
          onInsertToReport={(dataUrl, cap) => {
            onInsertCroppedImage(dataUrl, cap);
            setEditingImage(null);
          }}
          onOverwriteOriginal={async (pngBytes, cap) => {
            await overwriteImageNote(
              activeSession.session_path,
              editingImage.entryId,
              editingImage.imagePath,
              pngBytes,
              cap
            );
            setEditingImage(null);
          }}
          onSaveToNote={async (pngBytes, cap) => {
            const blob = new Blob([new Uint8Array(pngBytes)], { type: 'image/png' });
            await addImageNote(activeSession.session_path, blob, cap, 0);
            setEditingImage(null);
          }}
        />
      )}

      {/* Share Read-Only Web Link Modal */}
      {showShareModal && activeSession && (
        <ShareNoteModal
          session={activeSession}
          imageCache={imageCache}
          getImageBase64={getImageBase64}
          onClose={() => setShowShareModal(false)}
        />
      )}

      {/* Lightbox Zoom Modal */}
      {lightboxSrc && (
        <div
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-6 backdrop-blur-xs"
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="absolute right-5 top-5 rounded-full bg-white p-2 text-slate-800 shadow-lg"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="Zoomed note"
            className="max-h-full max-w-full rounded-xl bg-white object-contain p-2 shadow-2xl"
          />
        </div>
      )}
    </section>
  );
};
