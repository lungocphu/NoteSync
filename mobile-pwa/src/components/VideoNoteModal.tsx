import React, { useEffect, useState } from 'react';
import { Film, Link2, Upload, Video, X } from 'lucide-react';
import { EmbeddedVideoPlayer } from './EmbeddedVideoPlayer';
import { VoiceInputButton } from './VoiceInputButton';

interface VideoNoteModalProps {
  onClose: () => void;
  onSave: (opts: {
    blob?: Blob;
    fileExt?: string;
    mimeType?: string;
    videoUrl?: string;
    caption: string;
  }) => Promise<void>;
}

const MAX_VIDEO_MB = 50;

export const VideoNoteModal: React.FC<VideoNoteModalProps> = ({ onClose, onSave }) => {
  const [mode, setMode] = useState<'file' | 'link'>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [caption, setCaption] = useState('');
  const [captionFocused, setCaptionFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
      setError(`Video quá lớn (${(file.size / (1024 * 1024)).toFixed(1)} MB > ${MAX_VIDEO_MB} MB). Hãy chọn video ngắn hơn hoặc dùng link Google Photos.`);
      return;
    }
    setSelectedFile(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'file' && !selectedFile) {
      setError('Hãy chọn 1 video ngắn từ Gallery.');
      return;
    }
    if (mode === 'link' && !videoUrl.trim()) {
      setError('Hãy dán link Google Photos hoặc link video.');
      return;
    }
    setSaving(true);
    try {
      if (mode === 'file' && selectedFile) {
        const dotIdx = selectedFile.name.lastIndexOf('.');
        const ext = dotIdx >= 0 ? selectedFile.name.slice(dotIdx + 1) : 'mp4';
        await onSave({
          blob: selectedFile,
          fileExt: ext,
          mimeType: selectedFile.type || 'video/mp4',
          caption,
        });
      } else {
        await onSave({
          videoUrl: videoUrl.trim(),
          caption,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save video note');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-3 pt-[max(1rem,env(safe-area-inset-top))] backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-3 rounded-3xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:p-5"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300">
              <Video className="h-4 w-4" />
            </span>
            <h3 className="text-base font-bold">Add Short Video</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-100 p-1.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setMode('file');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
              mode === 'file'
                ? 'border-purple-500 bg-purple-50 text-purple-800 dark:bg-purple-500/20 dark:text-purple-200'
                : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            From Gallery
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('link');
              setError(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
              mode === 'link'
                ? 'border-blue-500 bg-blue-50 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200'
                : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            Drive / Photos
          </button>
        </div>

        {mode === 'file' ? (
          <div className="space-y-2">
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 px-3 py-2.5 text-center transition hover:border-purple-400 dark:border-slate-700 dark:bg-slate-950">
              <Film className="h-5 w-5 shrink-0 text-purple-600" />
              <span className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                {selectedFile
                  ? `${selectedFile.name} (${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB)`
                  : `Tap to choose short video (≤ ${MAX_VIDEO_MB} MB)`}
              </span>
              <input
                type="file"
                accept="video/*"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>
        ) : (
          <div className="space-y-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                Google Drive / Google Photos / Video Link
              </span>
              <input
                type="url"
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
                placeholder="https://drive.google.com/file/d/... hoặc https://photos.app.goo.gl/..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
            {videoUrl.trim().startsWith('http') && !captionFocused && (
              <EmbeddedVideoPlayer url={videoUrl.trim()} compact />
            )}
          </div>
        )}

        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
            Caption / Note
          </span>
          <textarea
            rows={2}
            value={caption}
            onFocus={(e) => {
              setCaptionFocused(true);
              window.setTimeout(() => {
                e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }, 120);
            }}
            onBlur={() => setCaptionFocused(false)}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Mô tả ngắn cho video..."
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>

        {error && (
          <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <VoiceInputButton
            showLangToggle
            label="Nói"
            onTranscript={(spoken) =>
              setCaption((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken))
            }
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || (mode === 'file' ? !selectedFile : !videoUrl.trim())}
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-40"
            >
              {saving ? 'Saving...' : 'Add Video'}
            </button>
          </div>
        </div>

        {mode === 'file' && previewUrl && !captionFocused && (
          <video
            src={previewUrl}
            controls
            playsInline
            className="max-h-36 w-full rounded-xl bg-slate-100 object-contain"
          />
        )}
      </form>
    </div>
  );
};
