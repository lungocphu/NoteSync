import React, { useEffect, useRef, useState } from 'react';
import { FolderPlus, Lock, Users, X } from 'lucide-react';

interface NewSessionDialogProps {
  isOpen: boolean;
  defaultTitle: string;
  existingTopics: string[];
  defaultTopic?: string;
  activeTeamName?: string;
  onClose: () => void;
  onCreate: (title: string, topic?: string, shareToTeam?: boolean) => void;
}

const NEW_TOPIC_OPTION = '__new_topic__';

export function NewSessionDialog({
  isOpen,
  defaultTitle,
  existingTopics,
  defaultTopic = '',
  activeTeamName,
  onClose,
  onCreate,
}: NewSessionDialogProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [selectedTopic, setSelectedTopic] = useState(defaultTopic);
  const [customTopic, setCustomTopic] = useState('');
  const [shareToTeam, setShareToTeam] = useState(Boolean(activeTeamName));
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTitle(defaultTitle);
    setSelectedTopic(defaultTopic);
    setCustomTopic('');
    setShareToTeam(Boolean(activeTeamName));
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [isOpen, defaultTitle, defaultTopic, activeTeamName]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const finalTitle = title.trim() || defaultTitle;
    const rawTopic =
      selectedTopic === NEW_TOPIC_OPTION ? customTopic.trim() : selectedTopic.trim();
    onCreate(finalTitle, rawTopic || undefined, shareToTeam);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600">
              <FolderPlus className="h-4 w-4" />
            </span>
            <h3 className="text-base font-bold">New Note</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Note Title
            </label>
            <input
              ref={inputRef}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={defaultTitle}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Topic / Folder
            </label>
            <select
              value={selectedTopic}
              onChange={(e) => setSelectedTopic(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-100"
            >
              <option value="">Uncategorized</option>
              {existingTopics.map((topic) => (
                <option key={topic} value={topic}>
                  {topic}
                </option>
              ))}
              <option value={NEW_TOPIC_OPTION}>+ New topic...</option>
            </select>

            {selectedTopic === NEW_TOPIC_OPTION && (
              <input
                type="text"
                value={customTopic}
                onChange={(e) => setCustomTopic(e.target.value)}
                placeholder="Enter topic name..."
                autoFocus
                className="mt-2 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-100"
              />
            )}
          </div>

          {activeTeamName && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                Sharing
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setShareToTeam(false)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    !shareToTeam
                      ? 'border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                      : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  <Lock className="h-3.5 w-3.5" />
                  Personal
                </button>
                <button
                  type="button"
                  onClick={() => setShareToTeam(true)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    shareToTeam
                      ? 'border-sky-500 bg-sky-50 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
                      : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  <span className="truncate">Team: {activeTeamName}</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-sm hover:bg-amber-400 active:scale-95"
            >
              Create
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
