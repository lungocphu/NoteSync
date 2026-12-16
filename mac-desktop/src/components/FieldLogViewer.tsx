import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Columns2,
  Crop,
  Download,
  FilePlus2,
  FileSpreadsheet,
  Folder,
  FunctionSquare,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  Languages,
  Loader2,
  MessageSquareText,
  PanelLeftOpen,
  PanelRightOpen,
  Pin,
  Plus,
  Printer,
  Send,
  Share2,
  Sigma,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { getDesktopTeamDisplayName } from '../services/driveSyncDesktop';
import type { ResolvedEntry } from '../types';
import { ImageCropEditModal } from './ImageCropEditModal';
import { ReplaceImageModal } from './ReplaceImageModal';
import { TableImportModal } from './TableImportModal';
import { ResizableTable } from './ResizableTable';
import { ShareNoteModal } from './ShareNoteModal';
import { translateViToEn } from '../utils/translateViToEn';
import { EmbeddedVideoPlayer } from './EmbeddedVideoPlayer';
import { readDesktopClipboardText, VideoNoteModal } from './VideoNoteModal';
import {
  extractImageFromPasteEvent,
  extractImagesFromHtmlDrop,
  fetchRemoteImageAsBlob,
  isImagePathLike,
  readLocalImageAsBlob,
} from '../services/imageImportDesktop';
import {
  extractVideoUrlFromText,
  isLikelyVideoLink,
  parseVideoLink,
} from '../services/videoLinkService';
import {
  appendTotalColumn,
  appendTotalRow,
  commitTableCell,
  exportTableToXlsxDesktop,
  recalculateTable,
} from '../utils/formulaTable';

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
  isCompactSplit: boolean;
  onToggleCompactSplit: () => void;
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
  isCompactSplit,
  onToggleCompactSplit,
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
  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);
  const pasteShortcutLabel = isMac ? 'Cmd+V' : 'Ctrl+V';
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
  const [replacingEntry, setReplacingEntry] = useState<{
    entryId: string;
    imagePath?: string | null;
    src?: string;
    caption: string;
  } | null>(null);
  const [replaceDropTargetId, setReplaceDropTargetId] = useState<string | null>(null);
  const [replacingCardId, setReplacingCardId] = useState<string | null>(null);
  const [replaceErrorToast, setReplaceErrorToast] = useState<string | null>(null);
  const [modalDroppedFile, setModalDroppedFile] = useState<{ seq: number; path: string } | null>(
    null
  );
  const [isModalNativeDraggingOver, setIsModalNativeDraggingOver] = useState(false);
  const lastDropHandledAtRef = useRef<number>(0);
  const [armedEntryId, setArmedEntryId] = useState<string | null>(null);
  const [draggedEntryId, setDraggedEntryId] = useState<string | null>(null);
  const [dragOverEntryId, setDragOverEntryId] = useState<string | null>(null);
  const [dragOverPosition, setDragOverPosition] = useState<'before' | 'after'>('before');
  const [showVideoModal, setShowVideoModal] = useState(false);
  const [videoModalPreset, setVideoModalPreset] = useState<{
    mode?: 'file' | 'link';
    url?: string;
    caption?: string;
    sourceBanner?: string | null;
  } | null>(null);
  const [clipboardVideoSuggestion, setClipboardVideoSuggestion] = useState<{
    url: string;
    label: string;
    canAlsoBeImage: boolean;
  } | null>(null);
  const dismissedClipboardUrlRef = useRef<string>('');
  const showVideoModalRef = useRef<boolean>(false);
  showVideoModalRef.current = showVideoModal;
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;
  const [videoUrls, setVideoUrls] = useState<Record<string, string>>({});
  const [gridCoordsMap, setGridCoordsMap] = useState<Record<string, boolean>>({});
  const viewerSectionRef = useRef<HTMLElement | null>(null);
  const quickNoteRef = useRef<HTMLTextAreaElement | null>(null);

  const currentPendingBlob = pendingImageBlobs[pendingImageIndex] ?? null;

  useEffect(() => {
    setTitleDraft(activeSession?.title || '');
  }, [activeSession]);

  const videoEntries =
    activeSession?.entries
      .filter((e) => e.type === 'video_note' && Boolean(e.video_path))
      .map((e) => ({
        videoPath: e.video_path as string,
        mimeType: e.mime_type || 'video/mp4',
      })) || [];
  const videoPathsKey = videoEntries.map((v) => `${v.videoPath}:${v.mimeType}`).join('|');

  // Load local video files as object URLs for playback (only when video paths actually change)
  useEffect(() => {
    if (!videoPathsKey) {
      setVideoUrls({});
      return;
    }
    let cancelled = false;
    const created: string[] = [];
    (async () => {
      const next: Record<string, string> = {};
      for (const item of videoEntries) {
        try {
          const buf = await invoke<ArrayBuffer>('read_file_bytes', { filePath: item.videoPath });
          const blob = new Blob([buf], { type: item.mimeType });
          const url = URL.createObjectURL(blob);
          created.push(url);
          next[item.videoPath] = url;
        } catch {
          // Skip unreadable video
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoPathsKey]);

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

  const handlePaste = async (e: React.ClipboardEvent) => {
    if (e.defaultPrevented || !activeSession || Boolean(replacingEntry)) return;
    const files = Array.from(e.clipboardData.items)
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (files.length > 0) {
      e.preventDefault();
      queueImagesForCaption(files);
      return;
    }
    const html = e.clipboardData.getData('text/html');
    if (html && /<img[^>]+src=/i.test(html)) {
      e.preventDefault();
      try {
        const res = await extractImageFromPasteEvent(e.nativeEvent, false);
        if (res) queueImagesForCaption([res.blob]);
      } catch (err) {
        setReplaceErrorToast(
          err instanceof Error ? err.message : typeof err === 'string' ? err : 'Không đọc được ảnh dán.'
        );
      }
    }
  };

  useEffect(() => {
    const el = quickNoteRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [quickNote]);

  useEffect(() => {
    const hasOpenModal =
      showTableModal ||
      Boolean(editingImage) ||
      Boolean(replacingEntry) ||
      showVideoModal ||
      showShareModal ||
      Boolean(pendingImagePreview);
    if (!activeSession || hasOpenModal) return;

    const onWindowPaste = async (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditableTarget = Boolean(
        activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable ||
            activeEl.closest('[contenteditable="true"]'))
      );
      const inOtherPanelEditable = Boolean(
        activeEl &&
          viewerSectionRef.current &&
          !viewerSectionRef.current.contains(activeEl) &&
          isEditableTarget
      );
      if (inOtherPanelEditable) return;

      const items = Array.from(e.clipboardData?.items || []);
      const imageFiles = items
        .filter((it) => it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      if (imageFiles.length > 0) {
        e.preventDefault();
        queueImagesForCaption(imageFiles);
        return;
      }

      if (!isEditableTarget) {
        const pastedHtml = e.clipboardData?.getData('text/html') || '';
        const hasHtmlImg = /<img[^>]+src=/i.test(pastedHtml);
        const pastedText = e.clipboardData?.getData('text/plain') || '';
        const pastedVideoUrl = !hasHtmlImg ? extractVideoUrlFromText(pastedText) : null;

        // If user pasted a Google Photos / Drive / YouTube / video URL, handle cleanly as video
        // (prevents accidentally downloading a Google Photos video thumbnail as a static image)
        if (pastedVideoUrl && isLikelyVideoLink(pastedVideoUrl)) {
          e.preventDefault();
          const parsed = parseVideoLink(pastedVideoUrl);
          dismissedClipboardUrlRef.current = pastedVideoUrl;
          if (parsed.kind === 'youtube' || parsed.kind === 'direct_video') {
            setClipboardVideoSuggestion(null);
            setVideoModalPreset({
              mode: 'link',
              url: pastedVideoUrl,
              sourceBanner: `Đã dán link ${parsed.label}`,
            });
            setShowVideoModal(true);
          } else {
            setClipboardVideoSuggestion({
              url: pastedVideoUrl,
              label: parsed.label,
              canAlsoBeImage: parsed.kind === 'google_photos' || parsed.kind === 'google_drive',
            });
          }
          return;
        }

        try {
          const pastedImg = await extractImageFromPasteEvent(e, false);
          if (pastedImg) {
            e.preventDefault();
            queueImagesForCaption([pastedImg.blob]);
            return;
          }
        } catch (err) {
          setReplaceErrorToast(
            err instanceof Error
              ? err.message
              : typeof err === 'string'
                ? err
                : 'Không đọc được ảnh từ Clipboard.'
          );
          return;
        }
        if (pastedText.trim()) {
          e.preventDefault();
          setQuickNote((prev) => (prev ? `${prev}\n${pastedText}` : pastedText));
          setTimeout(() => quickNoteRef.current?.focus(), 0);
        }
      }
    };

    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  });

  // Silently detect newly copied Google Photos / Drive / video links when returning to NoteSync Desktop
  useEffect(() => {
    const checkClipboard = async () => {
      if (showVideoModalRef.current || !activeSessionRef.current) return;
      const text = await readDesktopClipboardText();
      if (!text) return;
      const extracted = extractVideoUrlFromText(text);
      if (!extracted || !isLikelyVideoLink(extracted)) return;
      if (extracted === dismissedClipboardUrlRef.current) return;
      const alreadyInSession = activeSessionRef.current.entries.some(
        (entry) => entry.type === 'video_note' && entry.video_url?.trim() === extracted
      );
      if (alreadyInSession) {
        dismissedClipboardUrlRef.current = extracted;
        return;
      }
      const parsed = parseVideoLink(extracted);
      setClipboardVideoSuggestion({
        url: extracted,
        label: parsed.label,
        canAlsoBeImage: parsed.kind === 'google_photos' || parsed.kind === 'google_drive',
      });
    };

    const onFocus = () => {
      void checkClipboard();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const handleReplaceCardWithBlob = async (entryId: string, blob: Blob) => {
    if (!activeSession) return;
    const target = activeSession.entries.find(
      (x) => x.id === entryId && x.type === 'image_note'
    );
    if (!target) return;
    setReplacingCardId(entryId);
    setReplaceErrorToast(null);
    try {
      await replaceImageNote(
        activeSession.session_path,
        target.id,
        target.image_path,
        blob,
        target.caption || '',
        imageMaxWidth
      );
    } catch (err) {
      setReplaceErrorToast(
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Không thể thay thế ảnh.'
      );
    } finally {
      setReplacingCardId(null);
    }
  };

  // Refs for Tauri native OS drag-drop listener (Finder, Photos, Preview, etc.)
  const dragContextRef = useRef({
    activeSession,
    replacingEntry,
    imageMaxWidth,
    queueImagesForCaption,
    handleReplaceCardWithBlob,
  });
  dragContextRef.current = {
    activeSession,
    replacingEntry,
    imageMaxWidth,
    queueImagesForCaption,
    handleReplaceCardWithBlob,
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    const findEntryIdAtPos = (pos?: { x: number; y: number }): string | null => {
      if (!pos) return null;
      const dpr = window.devicePixelRatio || 1;
      const el = document.elementFromPoint(pos.x / dpr, pos.y / dpr);
      return (
        el
          ?.closest('[data-replace-image-entry-id]')
          ?.getAttribute('data-replace-image-entry-id') || null
      );
    };

    const isInsideViewerAtPos = (pos?: { x: number; y: number }): boolean => {
      if (!pos || !viewerSectionRef.current) return false;
      const dpr = window.devicePixelRatio || 1;
      const el = document.elementFromPoint(pos.x / dpr, pos.y / dpr);
      return Boolean(el && viewerSectionRef.current.contains(el));
    };

    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (disposed) return;
        const ctx = dragContextRef.current;
        const payload = event.payload;

        if (payload.type === 'enter' || payload.type === 'over') {
          if (ctx.replacingEntry) {
            setIsModalNativeDraggingOver(true);
            setReplaceDropTargetId(null);
            setIsDraggingOver(false);
            return;
          }
          if (!ctx.activeSession) return;
          const targetId = findEntryIdAtPos(payload.position);
          if (targetId) {
            setReplaceDropTargetId(targetId);
            setIsDraggingOver(false);
          } else if (isInsideViewerAtPos(payload.position)) {
            setReplaceDropTargetId(null);
            setIsDraggingOver(true);
          } else {
            setReplaceDropTargetId(null);
            setIsDraggingOver(false);
          }
          return;
        }

        if (payload.type === 'leave') {
          setIsModalNativeDraggingOver(false);
          setReplaceDropTargetId(null);
          setIsDraggingOver(false);
          return;
        }

        if (payload.type === 'drop') {
          setIsModalNativeDraggingOver(false);
          setReplaceDropTargetId(null);
          setIsDraggingOver(false);

          const imagePaths = (payload.paths || []).filter((p) => isImagePathLike(p));
          if (imagePaths.length === 0) return;

          lastDropHandledAtRef.current = Date.now();

          if (ctx.replacingEntry) {
            setModalDroppedFile({ seq: Date.now(), path: imagePaths[0] });
            return;
          }

          if (!ctx.activeSession) return;

          const targetId = findEntryIdAtPos(payload.position);
          if (targetId) {
            try {
              const res = await readLocalImageAsBlob(imagePaths[0]);
              await ctx.handleReplaceCardWithBlob(targetId, res.blob);
            } catch (err) {
              setReplaceErrorToast(
                err instanceof Error
                  ? err.message
                  : typeof err === 'string'
                    ? err
                    : 'Không đọc được ảnh được kéo thả.'
              );
            }
            return;
          }

          if (isInsideViewerAtPos(payload.position)) {
            try {
              const loaded = await Promise.all(imagePaths.map((p) => readLocalImageAsBlob(p)));
              const blobs = loaded.map((r) => r.blob);
              if (blobs.length > 0) {
                ctx.queueImagesForCaption(blobs);
              }
            } catch (err) {
              setReplaceErrorToast(
                err instanceof Error
                  ? err.message
                  : typeof err === 'string'
                    ? err
                    : 'Không đọc được ảnh được kéo thả.'
              );
            }
          }
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ignore if running outside Tauri webview
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    setReplaceDropTargetId(null);
    if (!activeSession || replacingEntry) return;
    if (draggedEntryId || e.dataTransfer.types.includes('application/x-notesync-entry')) return;
    if (Date.now() - lastDropHandledAtRef.current < 250) return;

    // Check for dragged video link (YouTube / direct video) before image drop fallback
    if (e.dataTransfer.files.length === 0) {
      const uriList = e.dataTransfer.getData('text/uri-list') || '';
      const plain = e.dataTransfer.getData('text/plain') || '';
      const droppedUrl = extractVideoUrlFromText(uriList) || extractVideoUrlFromText(plain);
      if (droppedUrl) {
        const parsed = parseVideoLink(droppedUrl);
        if (parsed.kind === 'youtube' || parsed.kind === 'direct_video') {
          setVideoModalPreset({
            mode: 'link',
            url: droppedUrl,
            sourceBanner: `Đã nhận link ${parsed.label} kéo thả`,
          });
          setShowVideoModal(true);
          return;
        }
      }
    }

    try {
      const res = await extractImagesFromHtmlDrop(e.dataTransfer);
      if (res.blobs.length > 0) {
        queueImagesForCaption(res.blobs);
      }
    } catch (err) {
      setReplaceErrorToast(
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Không tải được ảnh được kéo thả.'
      );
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
      ref={viewerSectionRef}
      style={showReport ? { width } : undefined}
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault();
        if (
          activeSession &&
          !draggedEntryId &&
          !e.dataTransfer.types.includes('application/x-notesync-entry')
        ) {
          setIsDraggingOver(true);
        }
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
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-100 text-slate-500 hover:text-slate-900'
                }`}
                title={activeSession.pinned ? 'Unpin' : 'Pin'}
              >
                <Pin className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={onToggleCompactSplit}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${
                isCompactSplit
                  ? 'border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
              title="Chế độ chia đôi màn hình (Ẩn/Hiện thanh bên · Cmd+\)"
            >
              <Columns2 className="h-3.5 w-3.5" />
              {isCompactSplit ? 'Full' : 'Split'}
            </button>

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
              className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 shadow-2xs transition hover:bg-amber-400 active:scale-95"
              title="Insert all entries into Report"
            >
              <FilePlus2 className="h-3 w-3" />
              Insert All
            </button>
          </div>
        )}

        {/* Topic (from Sidebar list) + Tags Editor */}
        {activeSession && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <div
              className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700"
              title="Select topic (manage topics in sidebar)"
            >
              <Folder className="h-3 w-3 text-amber-500" />
              <select
                value={activeSession.topic || ''}
                onChange={(e) => handleChangeTopic(e.target.value || null)}
                aria-label="Note Topic"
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
          className="flex flex-wrap items-end gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2"
        >
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*,.heic,.heif,.tif,.tiff"
            multiple
            onChange={handleImageFilePicked}
            className="hidden"
          />
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
              title={`Add image note (or paste ${pasteShortcutLabel} / drag & drop)`}
            >
              <ImagePlus className="h-3.5 w-3.5" />
              Image
            </button>

            <button
              type="button"
              onClick={() => {
                setVideoModalPreset(null);
                setShowVideoModal(true);
              }}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-purple-300 bg-purple-50 px-2 py-1.5 text-[11px] font-semibold text-purple-800 hover:bg-purple-100"
              title="Chèn link video từ Google Photos / Drive hoặc chọn file video"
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
          </div>

          <div className="flex min-w-[180px] flex-1 items-end gap-1.5">
            <textarea
              ref={quickNoteRef}
              rows={1}
              value={quickNote}
              onChange={(e) => setQuickNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (quickNote.trim()) {
                    void addTextNote(activeSession.session_path, quickNote).then(() =>
                      setQuickNote('')
                    );
                  }
                }
              }}
              placeholder={`Quick note or ${pasteShortcutLabel} text/image (Shift+Enter xuống dòng)...`}
              className="max-h-28 min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs leading-snug text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!quickNote.trim()}
              className="shrink-0 rounded-lg bg-amber-500 p-1.5 text-slate-950 transition hover:bg-amber-400 disabled:opacity-40"
              title="Save text note (Enter)"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </div>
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
        {replaceErrorToast && (
          <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
            <span>{replaceErrorToast}</span>
            <button type="button" onClick={() => setReplaceErrorToast(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {!activeSession ? (
          <div className="mt-10 text-center text-xs text-slate-400">
            Select or create a note from the sidebar.
          </div>
        ) : activeSession.entries.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center shadow-2xs">
            <p className="text-sm font-bold text-slate-800">Empty Note</p>
            <p className="mt-1 text-xs text-slate-500">
              Type a quick note above, click <strong>Image</strong>, or paste/drop an image here.
            </p>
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
            const handleDropDesktopEntry = async (
              e: React.DragEvent,
              pos: 'before' | 'after'
            ) => {
              const fromId =
                draggedEntryId || e.dataTransfer.getData('application/x-notesync-entry');
              setArmedEntryId(null);
              setDraggedEntryId(null);
              setDragOverEntryId(null);
              if (!fromId || fromId === entry.id) return;
              const ids = activeSession.entries.map((x) => x.id);
              const fromIdx = ids.indexOf(fromId);
              if (fromIdx < 0 || !ids.includes(entry.id)) return;
              const next = [...ids];
              const [moved] = next.splice(fromIdx, 1);
              const targetIdx = next.indexOf(entry.id);
              const insertIdx = pos === 'after' ? targetIdx + 1 : targetIdx;
              next.splice(insertIdx, 0, moved);
              await reorderEntries(activeSession.session_path, next);
            };

            const isDropTarget = dragOverEntryId === entry.id && draggedEntryId !== entry.id;
            const isInternalEntryDrag =
              Boolean(draggedEntryId) ||
              false;

            return (
              <div
                key={entry.id}
                data-replace-image-entry-id={entry.type === 'image_note' ? entry.id : undefined}
                draggable={armedEntryId === entry.id}
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-notesync-entry', entry.id);
                  e.dataTransfer.setData('text/plain', entry.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDraggedEntryId(entry.id);
                }}
                onDragOver={(e) => {
                  const isEntryDrag =
                    isInternalEntryDrag ||
                    e.dataTransfer.types.includes('application/x-notesync-entry');
                  if (isEntryDrag) {
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    setDragOverEntryId(entry.id);
                    setDragOverPosition(pos);
                    return;
                  }
                  if (entry.type === 'image_note') {
                    e.preventDefault();
                    e.stopPropagation();
                    setReplaceDropTargetId(entry.id);
                    setIsDraggingOver(false);
                  }
                }}
                onDragLeave={(e) => {
                  if (dragOverEntryId === entry.id) setDragOverEntryId(null);
                  if (
                    replaceDropTargetId === entry.id &&
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setReplaceDropTargetId(null);
                  }
                }}
                onDrop={(e) => {
                  const isEntryDrag =
                    isInternalEntryDrag ||
                    e.dataTransfer.types.includes('application/x-notesync-entry');
                  if (isEntryDrag) {
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    void handleDropDesktopEntry(e, pos);
                    return;
                  }
                  if (entry.type === 'image_note') {
                    e.preventDefault();
                    e.stopPropagation();
                    setReplaceDropTargetId(null);
                    setIsDraggingOver(false);
                    if (Date.now() - lastDropHandledAtRef.current < 250) return;
                    void (async () => {
                      try {
                        const res = await extractImagesFromHtmlDrop(e.dataTransfer);
                        if (res.blobs.length > 0) {
                          await handleReplaceCardWithBlob(entry.id, res.blobs[0]);
                        }
                      } catch (err) {
                        setReplaceErrorToast(
                          err instanceof Error
                            ? err.message
                            : typeof err === 'string'
                              ? err
                              : 'Không tải được ảnh được kéo thả.'
                        );
                      }
                    })();
                  }
                }}
                onDragEnd={() => {
                  setArmedEntryId(null);
                  setDraggedEntryId(null);
                  setDragOverEntryId(null);
                  setReplaceDropTargetId(null);
                }}
                className={`overflow-hidden rounded-2xl border bg-white shadow-2xs transition ${
                  draggedEntryId === entry.id
                    ? 'opacity-50 border-amber-300'
                    : replaceDropTargetId === entry.id
                    ? 'border-blue-500 ring-2 ring-blue-400/50'
                    : isDropTarget && dragOverPosition === 'before'
                    ? 'border-slate-200 border-t-4 border-t-amber-500 ring-1 ring-amber-400/30'
                    : isDropTarget && dragOverPosition === 'after'
                    ? 'border-slate-200 border-b-4 border-b-amber-500 ring-1 ring-amber-400/30'
                    : 'border-slate-200/90'
                }`}
              >
                <div
                  onMouseDown={(e) => {
                    const target = e.target as HTMLElement;
                    if (!target.closest('button, a, input, textarea, select')) {
                      setArmedEntryId(entry.id);
                    }
                  }}
                  onMouseUp={() => setArmedEntryId(null)}
                  className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/70 px-3 py-1.5 select-none"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      title="Kéo để sắp xếp lại vị trí"
                      className="inline-flex shrink-0 cursor-grab items-center rounded p-0.5 text-slate-400 hover:bg-amber-50 hover:text-amber-600 active:cursor-grabbing"
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                    </span>
                    {entry.type === 'image_note' ? (
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    ) : entry.type === 'video_note' ? (
                      <Video className="h-3.5 w-3.5 shrink-0 text-purple-600" />
                    ) : entry.type === 'table_note' ? (
                      <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    ) : (
                      <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                    )}
                    <span
                      title={entry.id}
                      className="tabular-nums font-mono text-xs font-bold text-slate-700"
                    >
                      {entry.timestamp}
                    </span>
                    {entry.author && (
                      <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                        {entry.author}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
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
                            src: imgDataUrl,
                            caption: entry.caption || '',
                          });
                        }}
                        className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        title="Thay thế ảnh (từ ứng dụng khác, Google Photos, Clipboard hoặc file)"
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
                      <EmbeddedVideoPlayer url={entry.video_url} />
                    ) : (
                      <div className="flex h-24 items-center justify-center bg-slate-100 text-xs text-slate-400">
                        Loading {entry.video_file || 'video'}...
                      </div>
                    )}
                    {entry.caption && (
                      <p className="break-words px-3 py-2 text-xs leading-relaxed text-slate-700">
                        {entry.caption}
                      </p>
                    )}
                  </div>
                ) : entry.type === 'image_note' ? (
                  <div className="relative">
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
                    {replaceDropTargetId === entry.id && (
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 border-2 border-dashed border-blue-500 bg-blue-50/90 text-blue-700">
                        <ImagePlus className="h-6 w-6" />
                        <span className="text-xs font-bold">
                          Thả ảnh vào đây để thay thế (Replace)
                        </span>
                      </div>
                    )}
                    {replacingCardId === entry.id && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-white/85 text-blue-700 backdrop-blur-2xs">
                        <Loader2 className="h-5 w-5 animate-spin" />
                        <span className="text-xs font-bold">Đang thay thế ảnh...</span>
                      </div>
                    )}
                    {entry.caption && (
                      <p className="break-words px-3 py-2 text-xs leading-relaxed text-slate-700">
                        {entry.caption}
                      </p>
                    )}
                  </div>
                ) : entry.type === 'table_note' ? (
                  (() => {
                    const hasFormulas = Boolean(
                      entry.formulas && Object.keys(entry.formulas).length > 0
                    );
                    const showGridCoords = gridCoordsMap[entry.id] ?? hasFormulas;
                    return (
                      <div className="p-2.5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-800">
                              {entry.title || 'Standard Table'}
                            </span>
                            {hasFormulas && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                fx
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                const current = entry.rows || [['Col 1', 'Col 2']];
                                const cols = current[0]?.length || 2;
                                const next = recalculateTable(
                                  [...current, Array(cols).fill('')],
                                  entry.formulas
                                );
                                void updateTableNote(
                                  activeSession.session_path,
                                  entry.id,
                                  entry.title || 'Standard Table',
                                  next.rows,
                                  next.formulas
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
                                const next = recalculateTable(
                                  current.map((r, i) => [
                                    ...r,
                                    i === 0 ? `Col ${r.length + 1}` : '',
                                  ]),
                                  entry.formulas
                                );
                                void updateTableNote(
                                  activeSession.session_path,
                                  entry.id,
                                  entry.title || 'Standard Table',
                                  next.rows,
                                  next.formulas
                                );
                              }}
                              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                            >
                              +Col
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const current = entry.rows || [['Col 1', 'Col 2']];
                                const next = appendTotalColumn(current, entry.formulas, 'SUM');
                                setGridCoordsMap((prev) => ({ ...prev, [entry.id]: true }));
                                void updateTableNote(
                                  activeSession.session_path,
                                  entry.id,
                                  entry.title || 'Standard Table',
                                  next.rows,
                                  next.formulas
                                );
                              }}
                              title="Thêm cột Tổng (SUM theo từng hàng)"
                              className="inline-flex items-center gap-0.5 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100"
                            >
                              <Sigma className="h-2.5 w-2.5" /> Col
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const current = entry.rows || [['Col 1', 'Col 2']];
                                const next = appendTotalRow(current, entry.formulas, 'SUM');
                                setGridCoordsMap((prev) => ({ ...prev, [entry.id]: true }));
                                void updateTableNote(
                                  activeSession.session_path,
                                  entry.id,
                                  entry.title || 'Standard Table',
                                  next.rows,
                                  next.formulas
                                );
                              }}
                              title="Thêm dòng Tổng (SUM theo từng cột)"
                              className="inline-flex items-center gap-0.5 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100"
                            >
                              <Sigma className="h-2.5 w-2.5" /> Row
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setGridCoordsMap((prev) => ({
                                  ...prev,
                                  [entry.id]: !showGridCoords,
                                }))
                              }
                              title="Hiện/Ẩn tọa độ A, B, C & thanh công thức fx"
                              className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                                showGridCoords
                                  ? 'border-amber-300 bg-amber-50 text-amber-800'
                                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              <FunctionSquare className="h-2.5 w-2.5" /> fx
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void exportTableToXlsxDesktop(
                                  entry.title || 'NoteSync-Table',
                                  entry.rows || [],
                                  entry.formulas
                                );
                              }}
                              title="Xuất file Excel (.xlsx) giữ nguyên công thức"
                              className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                            >
                              <Download className="h-2.5 w-2.5" /> .xlsx
                            </button>
                          </div>
                        </div>
                        <ResizableTable
                          tableId={entry.id}
                          rows={entry.rows || []}
                          formulas={entry.formulas}
                          showGridCoords={showGridCoords}
                          onCommitCell={(rIdx, cIdx, nextInput) => {
                            const next = commitTableCell(
                              entry.rows || [],
                              entry.formulas,
                              rIdx,
                              cIdx,
                              nextInput
                            );
                            void updateTableNote(
                              activeSession.session_path,
                              entry.id,
                              entry.title || 'Standard Table',
                              next.rows,
                              next.formulas
                            );
                          }}
                        />
                      </div>
                    );
                  })()
                ) : (
                  <p className="whitespace-pre-wrap break-words px-3 py-2.5 text-xs leading-relaxed text-slate-800">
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
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl"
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-600">Image Size:</span>
                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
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
              <div className="flex flex-wrap justify-end gap-2">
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
          onSave={async (title, rows, formulas) => {
            await addTableNote(activeSession.session_path, title, rows, formulas);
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

      {/* Replace Image Modal */}
      {replacingEntry && activeSession && (
        <ReplaceImageModal
          currentImageSrc={replacingEntry.src}
          initialCaption={replacingEntry.caption}
          initialMaxWidth={imageMaxWidth}
          droppedFileTrigger={modalDroppedFile}
          isNativeDraggingOver={isModalNativeDraggingOver}
          onCancel={() => {
            setReplacingEntry(null);
            setModalDroppedFile(null);
            setIsModalNativeDraggingOver(false);
          }}
          onConfirm={async (blob, caption, chosenMaxWidth) => {
            setImageMaxWidth(chosenMaxWidth);
            await replaceImageNote(
              activeSession.session_path,
              replacingEntry.entryId,
              replacingEntry.imagePath,
              blob,
              caption,
              chosenMaxWidth
            );
            setReplacingEntry(null);
            setModalDroppedFile(null);
            setIsModalNativeDraggingOver(false);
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
        <VideoNoteModal
          initialMode={videoModalPreset?.mode}
          initialUrl={videoModalPreset?.url}
          initialCaption={videoModalPreset?.caption}
          sourceBanner={videoModalPreset?.sourceBanner}
          onClose={() => {
            setShowVideoModal(false);
            setVideoModalPreset(null);
          }}
          onSave={async (opts) => {
            await addVideoNote(activeSession.session_path, opts);
            if (opts.videoUrl) {
              dismissedClipboardUrlRef.current = opts.videoUrl.trim();
              setClipboardVideoSuggestion(null);
            }
          }}
        />
      )}

      {/* Floating 1-Click Clipboard Video Link Suggestion Banner */}
      {clipboardVideoSuggestion && activeSession && !showVideoModal && (
        <div className="fixed bottom-4 right-4 z-40 w-[min(420px,calc(100vw-2rem))] rounded-2xl border border-blue-200 bg-white p-3 text-slate-900 shadow-2xl">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <Video className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-slate-900">
                Phát hiện link {clipboardVideoSuggestion.label} trong Clipboard
              </div>
              <div className="truncate text-[11px] text-slate-500">
                {clipboardVideoSuggestion.url}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                dismissedClipboardUrlRef.current = clipboardVideoSuggestion.url;
                setClipboardVideoSuggestion(null);
              }}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="Đóng"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
            {clipboardVideoSuggestion.canAlsoBeImage && (
              <button
                type="button"
                onClick={async () => {
                  const url = clipboardVideoSuggestion.url;
                  dismissedClipboardUrlRef.current = url;
                  setClipboardVideoSuggestion(null);
                  try {
                    const res = await fetchRemoteImageAsBlob(url);
                    queueImagesForCaption([res.blob]);
                  } catch (err) {
                    setReplaceErrorToast(
                      err instanceof Error
                        ? err.message
                        : 'Không tải được ảnh từ link này.'
                    );
                  }
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                Chèn như ảnh
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const url = clipboardVideoSuggestion.url;
                const label = clipboardVideoSuggestion.label;
                dismissedClipboardUrlRef.current = url;
                setClipboardVideoSuggestion(null);
                setVideoModalPreset({
                  mode: 'link',
                  url,
                  sourceBanner: `Đã nhận link ${label} từ Clipboard`,
                });
                setShowVideoModal(true);
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
            >
              Thêm ghi chú...
            </button>
            <button
              type="button"
              onClick={async () => {
                const url = clipboardVideoSuggestion.url;
                dismissedClipboardUrlRef.current = url;
                setClipboardVideoSuggestion(null);
                try {
                  await addVideoNote(activeSession.session_path, {
                    videoUrl: url,
                    caption: '',
                  });
                } catch (err) {
                  setReplaceErrorToast(
                    err instanceof Error ? err.message : 'Không thể chèn link video.'
                  );
                }
              }}
              className="rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-bold text-slate-950 shadow-2xs hover:bg-amber-400"
            >
              Chèn video ngay
            </button>
          </div>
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
