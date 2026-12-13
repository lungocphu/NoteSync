import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  HardDrive,
  KeyRound,
  RefreshCw,
} from 'lucide-react';
import type { GlobalSyncState } from '../types';

interface SyncStatusPillProps {
  state: GlobalSyncState;
  pendingCount: number;
  syncMessage?: string | null;
  lastSyncedAt?: string | null;
  onSyncNow?: () => void;
  onCancelSync?: () => void;
  onReconnect?: () => void;
  onConnectDrive?: () => void;
}

export const SyncStatusPill: React.FC<SyncStatusPillProps> = ({
  state,
  pendingCount,
  syncMessage,
  lastSyncedAt,
  onSyncNow,
  onCancelSync,
  onReconnect,
  onConnectDrive,
}) => {
  if (state === 'syncing') {
    return (
      <button
        type="button"
        onClick={onCancelSync}
        title="Tap to cancel sync"
        className="inline-flex max-w-[175px] shrink-0 items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100 active:scale-95 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-300"
      >
        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span className="truncate">{syncMessage || 'Syncing...'}</span>
      </button>
    );
  }

  if (state === 'reconnecting') {
    return (
      <span
        title="Checking internet connection..."
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
      >
        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span>Reconnecting...</span>
      </span>
    );
  }

  if (state === 'offline') {
    return (
      <span
        title={
          pendingCount > 0
            ? `Offline — ${pendingCount} note(s) queued to sync automatically when online`
            : 'Offline mode — changes are saved locally'
        }
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
      >
        <CloudOff className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
        <span className="tabular-nums">
          {pendingCount > 0 ? `Offline · ${pendingCount} queued` : 'Offline'}
        </span>
      </span>
    );
  }

  if (state === 'reauth') {
    return (
      <button
        type="button"
        onClick={onReconnect}
        title="Google session expired — tap to reconnect"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 shadow-2xs transition hover:bg-amber-100 active:scale-95 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-300"
      >
        <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>Reconnect</span>
      </button>
    );
  }

  if (state === 'local') {
    return (
      <button
        type="button"
        onClick={onConnectDrive}
        title="Saved locally — tap to connect Google Drive"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
      >
        <HardDrive className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        <span>Local · Connect</span>
      </button>
    );
  }

  if (state === 'error') {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        title="Sync error — tap to retry"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 transition hover:bg-rose-100 active:scale-95 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300"
      >
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Retry Sync</span>
      </button>
    );
  }

  if (state === 'pending') {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        title={`${pendingCount} note(s) waiting to sync — tap to sync now`}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 transition hover:bg-amber-100 active:scale-95 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
      >
        <Cloud className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <span className="tabular-nums">Pending ({pendingCount})</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onSyncNow}
      title={lastSyncedAt ? `Synced at ${lastSyncedAt} — tap to sync now` : 'Synced — tap to refresh'}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700 transition hover:bg-emerald-100 active:scale-95 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
    >
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
      <span>Synced</span>
    </button>
  );
};
