import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Crop,
  ExternalLink,
  FilePlus2,
  FileSpreadsheet,
  Film,
  Folder,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  Languages,
  Link2,
  MessageSquareText,
  PanelLeftOpen,
  PanelRightOpen,
  Pin,
  Plus,
  Printer,
  Send,
  Share2,
  Trash2,
  Upload,
  Users,
  Video,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { getDesktopTeamDisplayName } from '../services/driveSyncDesktop';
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
    activeSession,
    categories,
    imageCache,
    getImageBase64,
    updateNoteMeta,
    addTextNote,
    addTableNote,
    updateTableNote,
    addImageNote,
    overwriteImageNote,
    replaceImageNote,
    addVideoNote,
    reorderEntries,
    deleteEntry,
    setSessionSharedTeam,
  } = useAppStore();
  const activeTeamName = getDesktopTeamDisplayName();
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

  // Pending image note state (from file picker, paste Cmd+V, or drag-and-drop; supports multiple images)
  const [pendingImageBlobs, setPendingImageBlobs] = useState<Blob[]>([]);
  const [pendingImageIndex, setPendingImageIndex] = useState(0);
  const [pendingImagePreview, setPendingImagePreview] = useState<string | null>(null);
  const [pendingCaption, setPendingCaption] = useState('');
  const [imageMaxWidth, setImageMaxWidth] = useState<number>(1600);
  const [savingImage, setSavingImage] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const replaceImageInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingEntry, setReplacingEntry] = useState<{
    entryId: string;
    imagePath?: string | null;
    caption: string;
  } | null>(null);
  const [draggedEntryId, setDraggedEntryId] = useState<string | null>(null);
  const [dragOverEntryId, setDragOverEntryId] = useState<string | null>(null);
  const [showVideoModal, setShowVideoModal] = useState(false);
  const [videoMode, setVideoMode] = useState<'file' | 'link'>('file');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoLinkInput, setVideoLinkInput] = useState('');
  const [videoCaption, setVideoCaption] = useState('');
  const [videoError, setVideoError] = useState<string | null>(null);
  const [savingVideo, setSavingVideo] = useState(false);
  const [videoUrls, setVideoUrls] = useState<Record<string, string>>({});

  const currentPendingBlob = pendingImageBlobs[pendingImageIndex] ?? null;

  useEffect(() => {
    setTitleDraft(activeSession?.title || '');
  }, [activeSession]);

  // Load local video files as object URLs for playback
  useEffect(() => {
    if (!activeSession) {
      setVideoUrls({});
      return;
    }
    let cancelled = false;
    const created: string[] = [];
    (async () => {
      const next: Record<string, string> = {};
      for (const e of activeSession.entries) {
        if (e.type === 'video_note' && e.video_path) {
          try {
            const bytes = await invoke<number[]>('read_file_bytes', { filePath: e.video_path });
            const blob = new Blob([new Uint8Array(bytes)], { type: e.mime_type || 'video/mp4' });
            const url = URL.createObjectURL(blob);
            created.push(url);
            next[e.video_path] = url;
          } catch {
            // Skip unreadable video
          }
        }
      }
      if (!cancelled) {
        setVideoUrls(next);
      } else {
        created.forEach((u) => URL.revokeObjectURL(u));
      }
    })();
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [activeSession]);

  useEffect(() => {
    if (!currentPendingBlob) {
      setPendingImagePreview(null);
      return;
    }
    const url = URL.createObjectURL(currentPendingBlob);
    setPendingImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [currentPendingBlob]);

  const queueImagesForCaption = (blobs: Blob[]) => {
    if (!activeSession || blobs.length === 0) return;
    setPendingImageBlobs(blobs);
    setPendingImageIndex(0);
    setPendingCaption('');
  };

  const clearPendingImages = () => {
    setPendingImageBlobs([]);
    setPendingImageIndex(0);
    setPendingCaption('');
  };

  const handleImageFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) queueImagesForCaption(files);
    e.target.value = '';
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (!activeSession) return;
    const files = Array.from(e.clipboardData.items)
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (files.length > 0) {
      e.preventDefault();
      queueImagesForCaption(files);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (!activeSession) return;
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) {
      queueImagesForCaption(files);
    }
  };

  const handleSaveImageNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !currentPendingBlob || savingImage) return;
    setSavingImage(true);
    try {
      await addImageNote(
        activeSession.session_path,
        currentPendingBlob,
        pendingCaption,
        imageMaxWidth
      );
      if (pendingImageIndex + 1 < pendingImageBlobs.length) {
        setPendingImageIndex((i) => i + 1);
        setPendingCaption('');
      } else {
        clearPendingImages();
      }
    } finally {
      setSavingImage(false);
    }
  };

  const handleSaveAllImageNotes = async () => {
    if (!activeSession || !currentPendingBlob || savingImage) return;
    setSavingImage(true);
    try {
      await addImageNote(
        activeSession.session_path,
        currentPendingBlob,
        pendingCaption,
        imageMaxWidth
      );
      for (const blob of pendingImageBlobs.slice(pendingImageIndex + 1)) {
        await addImageNote(activeSession.session_path, blob, '', imageMaxWidth);
      }
      clearPendingImages();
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
  };

  const categoryOptions = Array.from(
    new Set([
      ...categories,
      ...(activeSession?.topic?.trim() ? [activeSession.topic.trim()] : []),
    ])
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
      className={`relative flex flex-col overflow-hidden border-r border-slate-200 bg-white text-slate-900 ${
        showReport ? 'shrink-0' : 'min-w-0 flex-1'
      } ${isDraggingOver ? 'ring-2 ring-inset ring-amber-400' : ''}`}
    >
      {/* Header: Editable Note Title, Pin, Report Toggle */}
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
            <h2 className="min-w-0 flex-1 truncate text-sm font-bold text-slate-800">Note Stream</h2>
          )}

          <div className="flex shrink-0 items-center gap-1.5">
            {activeSession && (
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
            )}

            {!showReport && (
              <button
                type="button"
                onClick={onToggleReport}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                title="Open Report & Export panel"
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
                Report
              </button>
            )}
          </div>
        </div>

        {/* Action Strip: Export PDF, Share, Insert All */}
        {activeSession && activeSession.entries.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onExportNotePdf}
              className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
              title="Export Note directly to PDF"
            >
              <Printer className="h-3 w-3" />
              PDF
            </button>
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 hover:bg-blue-100"
              title="Share read-only web link"
            >
              <Share2 className="h-3 w-3" />
              Share
            </button>
            <button
              type="button"
              onClick={onInsertAll}
              className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-amber-600"
              title="Insert all entries into Report"
            >
              <FilePlus2 className="h-3 w-3" />
              Insert All
            </button>
          </div>
        )}

        {/* Category (from Sidebar list) + Tags Editor */}
        {activeSession && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <div
              className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700"
              title="Select category (manage categories in Notebooks sidebar)"
            >
              <Folder className="h-3 w-3 text-amber-500" />
              <select
                value={activeSession.topic || ''}
                onChange={(e) => handleChangeTopic(e.target.value || null)}
                aria-label="Note Category"
                className="bg-transparent text-[10px] font-semibold focus:outline-none"
              >
                <option value="">Uncategorized</option>
                {categoryOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            {activeSession.shared_team ? (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-700"
                title={`Shared with team: ${activeSession.shared_team}`}
              >
                <Users className="h-3 w-3" />
                Team: {activeSession.shared_team}
                <button
                  type="button"
                  onClick={() => void setSessionSharedTeam(activeSession.session_path, null)}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-sky-200"
                  title="Make Personal (stop sharing to Team)"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ) : (
              activeTeamName && (
                <button
                  type="button"
                  onClick={() =>
                    void setSessionSharedTeam(activeSession.session_path, activeTeamName)
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 hover:bg-sky-100"
                  title={`Mark this note to sync with Team "${activeTeamName}"`}
                >
                  <Users className="h-3 w-3" />
                  Share to {activeTeamName}
                </button>
              )
            )}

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
            multiple
            onChange={handleImageFilePicked}
            className="hidden"
          />
          <input
            ref={replaceImageInputRef}
            type="file"
            accept="image/*"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file || !activeSession || !replacingEntry) {
                setReplacingEntry(null);
                return;
              }
              const target = replacingEntry;
              setReplacingEntry(null);
              await replaceImageNote(
                activeSession.session_path,
                target.entryId,
                target.imagePath,
                file,
                target.caption,
                imageMaxWidth
              );
            }}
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
            onClick={() => {
              setVideoFile(null);
              setVideoLinkInput('');
              setVideoCaption('');
              setVideoError(null);
              setShowVideoModal(true);
            }}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-purple-300 bg-purple-50 px-2 py-1.5 text-[11px] font-semibold text-purple-800 hover:bg-purple-100"
            title="Add short video from file or Google Photos link"
          >
            <Video className="h-3.5 w-3.5" />
            Video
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
          activeSession.entries.map((entry, entryIdx) => {
            const imgDataUrl = entry.image_path ? imageCache[entry.image_path] : undefined;
            const localVideoUrl = entry.video_path ? videoUrls[entry.video_path] : undefined;
            const handleMoveDesktopEntry = async (delta: -1 | 1) => {
              const ids = activeSession.entries.map((x) => x.id);
              const idx = ids.indexOf(entry.id);
              const nextIdx = idx + delta;
              if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
              const next = [...ids];
              const [moved] = next.splice(idx, 1);
              next.splice(nextIdx, 0, moved);
              await reorderEntries(activeSession.session_path, next);
            };
            const handleDropDesktopEntry = async () => {
              if (!draggedEntryId || draggedEntryId === entry.id) {
                setDraggedEntryId(null);
                setDragOverEntryId(null);
                return;
              }
              const ids = activeSession.entries.map((x) => x.id);
              const fromIdx = ids.indexOf(draggedEntryId);
              const toIdx = ids.indexOf(entry.id);
              setDraggedEntryId(null);
              setDragOverEntryId(null);
              if (fromIdx < 0 || toIdx < 0) return;
              const next = [...ids];
              const [moved] = next.splice(fromIdx, 1);
              next.splice(toIdx, 0, moved);
              await reorderEntries(activeSession.session_path, next);
            };

            return (
              <div
                key={entry.id}
                draggable
                onDragStart={() => setDraggedEntryId(entry.id)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverEntryId(entry.id);
                }}
                onDragLeave={() => {
                  if (dragOverEntryId === entry.id) setDragOverEntryId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleDropDesktopEntry();
                }}
                onDragEnd={() => {
                  setDraggedEntryId(null);
                  setDragOverEntryId(null);
                }}
                className={`overflow-hidden rounded-xl border bg-white shadow-2xs transition ${
                  dragOverEntryId === entry.id
                    ? 'border-amber-500 ring-2 ring-amber-400/40'
                    : 'border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-slate-300" />
                    {entry.type === 'image_note' ? (
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    ) : entry.type === 'video_note' ? (
                      <Video className="h-3.5 w-3.5 shrink-0 text-purple-600" />
                    ) : entry.type === 'table_note' ? (
                      <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    ) : (
                      <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                    )}
                    <span className="font-mono text-xs font-bold text-slate-700">
                      {entry.timestamp}
                    </span>
                    <span className="truncate font-mono text-[10px] text-slate-400">{entry.id}</span>
                    {entry.author && (
                      <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                        {entry.author}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {activeSession.entries.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={entryIdx === 0}
                          onClick={() => void handleMoveDesktopEntry(-1)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-25"
                          title="Move up"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={entryIdx === activeSession.entries.length - 1}
                          onClick={() => void handleMoveDesktopEntry(1)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-25"
                          title="Move down"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </>
                    )}
                    {entry.type === 'image_note' && (
                      <button
                        type="button"
                        onClick={() => {
                          setReplacingEntry({
                            entryId: entry.id,
                            imagePath: entry.image_path,
                            caption: entry.caption || '',
                          });
                          replaceImageInputRef.current?.click();
                        }}
                        className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        title="Replace with another image (keep position)"
                      >
                        <ImagePlus className="h-3 w-3" />
                        Replace
                      </button>
                    )}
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

                {entry.type === 'video_note' ? (
                  <div>
                    {localVideoUrl ? (
                      <video
                        src={localVideoUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="max-h-64 w-full bg-slate-100 object-contain"
                      />
                    ) : entry.video_url ? (
                      /\.(mp4|mov|webm|m4v)(\?|$)/i.test(entry.video_url) ? (
                        <video
                          src={entry.video_url}
                          controls
                          playsInline
                          preload="metadata"
                          className="max-h-64 w-full bg-slate-100 object-contain"
                        />
                      ) : (
                        <div className="flex items-center justify-between gap-2 bg-purple-50/70 px-3 py-2.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <Video className="h-4 w-4 shrink-0 text-purple-600" />
                            <span className="truncate text-xs font-medium text-purple-900">
                              {entry.video_url}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void invoke('open_external_url', { url: entry.video_url })
                            }
                            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-purple-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-purple-700"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Open Video
                          </button>
                        </div>
                      )
                    ) : (
                      <div className="flex h-24 items-center justify-center bg-slate-100 text-xs text-slate-400">
                        Loading {entry.video_file || 'video'}...
                      </div>
                    )}
                    {entry.caption && (
                      <p className="px-3 py-2 text-xs leading-relaxed text-slate-700">
                        {entry.caption}
                      </p>
                    )}
                  </div>
                ) : entry.type === 'image_note' ? (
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
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">Add Image Note</h3>
                {pendingImageBlobs.length > 1 && (
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                    {pendingImageIndex + 1} / {pendingImageBlobs.length}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={clearPendingImages}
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
                  onClick={clearPendingImages}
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
                  {savingImage
                    ? 'Saving...'
                    : pendingImageIndex + 1 < pendingImageBlobs.length
                      ? `Save & Next (${pendingImageIndex + 1}/${pendingImageBlobs.length})`
                      : 'Save Image Note'}
                </button>
                {pendingImageIndex + 1 < pendingImageBlobs.length && (
                  <button
                    type="button"
                    disabled={savingImage}
                    onClick={() => void handleSaveAllImageNotes()}
                    className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                  >
                    Save All ({pendingImageBlobs.length - pendingImageIndex})
                  </button>
                )}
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

      {/* Add Video Note Modal */}
      {showVideoModal && activeSession && (
        <div
          onClick={() => setShowVideoModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              setVideoError(null);
              if (videoMode === 'file' && !videoFile) {
                setVideoError('Please select a short video file.');
                return;
              }
              if (videoMode === 'link' && !videoLinkInput.trim()) {
                setVideoError('Please paste a Google Photos or video link.');
                return;
              }
              setSavingVideo(true);
              try {
                await addVideoNote(activeSession.session_path, {
                  videoFile: videoMode === 'file' ? videoFile || undefined : undefined,
                  videoUrl: videoMode === 'link' ? videoLinkInput.trim() : undefined,
                  caption: videoCaption,
                });
                setShowVideoModal(false);
              } catch (err) {
                setVideoError(err instanceof Error ? err.message : String(err));
              } finally {
                setSavingVideo(false);
              }
            }}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-900 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Video className="h-4 w-4 text-purple-600" />
                <h3 className="text-sm font-bold">Add Short Video</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowVideoModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setVideoMode('file');
                  setVideoError(null);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-bold ${
                  videoMode === 'file'
                    ? 'border-purple-500 bg-purple-50 text-purple-800'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                From Computer
              </button>
              <button
                type="button"
                onClick={() => {
                  setVideoMode('link');
                  setVideoError(null);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-bold ${
                  videoMode === 'link'
                    ? 'border-blue-500 bg-blue-50 text-blue-800'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                Photos / Link
              </button>
            </div>

            {videoMode === 'file' ? (
              <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-4 text-center hover:border-purple-400">
                <Film className="h-5 w-5 text-purple-600" />
                <span className="font-semibold text-slate-700">
                  {videoFile
                    ? `${videoFile.name} (${(videoFile.size / (1024 * 1024)).toFixed(1)} MB)`
                    : 'Choose short video (≤ 50 MB)'}
                </span>
                <input
                  type="file"
                  accept="video/*"
                  onChange={(e) => {
                    setVideoError(null);
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (f.size > 50 * 1024 * 1024) {
                      setVideoError('Video quá lớn (> 50 MB). Hãy chọn video ngắn hơn hoặc dán link Google Photos.');
                      return;
                    }
                    setVideoFile(f);
                  }}
                  className="hidden"
                />
              </label>
            ) : (
              <input
                type="url"
                value={videoLinkInput}
                onChange={(e) => setVideoLinkInput(e.target.value)}
                placeholder="https://photos.app.goo.gl/... or https://.../video.mp4"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            )}

            <textarea
              rows={2}
              value={videoCaption}
              onChange={(e) => setVideoCaption(e.target.value)}
              placeholder="Caption / ghi chú cho video..."
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
            />

            {videoError && (
              <div className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
                {videoError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowVideoModal(false)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingVideo || (videoMode === 'file' ? !videoFile : !videoLinkInput.trim())}
                className="rounded-lg bg-amber-500 px-3.5 py-1.5 font-bold text-slate-950 disabled:opacity-40"
              >
                {savingVideo ? 'Saving...' : 'Add Video'}
              </button>
            </div>
          </form>
        </div>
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
