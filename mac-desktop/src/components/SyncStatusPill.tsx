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
import type { DesktopSyncPhase } from '../store/useAppStore';
import type { DesktopConnectivityState } from '../services/networkMonitorDesktop';

interface SyncStatusPillProps {
  connectivityState: DesktopConnectivityState;
  syncPhase: DesktopSyncPhase;
  isGoogleLinked: boolean;
  pendingCount: number;
  syncProgress?: string | null;
  lastSyncedAt?: string | null;
  onSyncNow: () => void;
  onCancelSync: () => void;
  onReconnect: () => void;
}

export const SyncStatusPill: React.FC<SyncStatusPillProps> = ({
  connectivityState,
  syncPhase,
  isGoogleLinked,
  pendingCount,
  syncProgress,
  lastSyncedAt,
  onSyncNow,
  onCancelSync,
  onReconnect,
}) => {
  if (syncPhase === 'syncing') {
    return (
      <button
        type="button"
        onClick={onCancelSync}
        title="Click to cancel sync"
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100 active:scale-95"
      >
        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span className="min-w-0 truncate">{syncProgress || 'Syncing...'}</span>
      </button>
    );
  }

  if (connectivityState === 'reconnecting') {
    return (
      <span
        title="Checking internet connection..."
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800"
      >
        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span className="min-w-0 truncate">Reconnecting...</span>
      </span>
    );
  }

  if (connectivityState === 'offline') {
    return (
      <span
        title={
          pendingCount > 0
            ? `Offline — ${pendingCount} note(s) queued to sync when online`
            : 'Offline — edits are saved locally'
        }
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600"
      >
        <CloudOff className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        <span className="min-w-0 truncate tabular-nums">
          {pendingCount > 0 ? `Offline · ${pendingCount} queued` : 'Offline'}
        </span>
      </span>
    );
  }

  if (!isGoogleLinked) {
    return (
      <button
        type="button"
        onClick={onReconnect}
        title="Saved locally — click to connect Google Drive"
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 active:scale-95"
      >
        <HardDrive className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        <span className="min-w-0 truncate">Local · Connect Drive</span>
      </button>
    );
  }

  if (syncPhase === 'reauth') {
    return (
      <button
        type="button"
        onClick={onReconnect}
        title="Google session expired — click to reconnect"
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 shadow-2xs transition hover:bg-amber-100 active:scale-95"
      >
        <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-600" />
        <span className="min-w-0 truncate">Reconnect</span>
      </button>
    );
  }

  if (syncPhase === 'error') {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        title="Sync error — click to retry"
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 transition hover:bg-rose-100 active:scale-95"
      >
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 truncate">Retry Sync</span>
      </button>
    );
  }

  if (pendingCount > 0 || syncPhase === 'pending') {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        title={`${pendingCount} note(s) waiting to sync — click to sync now`}
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 transition hover:bg-amber-100 active:scale-95"
      >
        <Cloud className="h-3.5 w-3.5 shrink-0 text-amber-600" />
        <span className="min-w-0 truncate tabular-nums">Pending ({Math.max(1, pendingCount)})</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onSyncNow}
      title={lastSyncedAt ? `Synced at ${lastSyncedAt} — click to refresh` : 'Synced — click to refresh'}
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700 transition hover:bg-emerald-100 active:scale-95"
    >
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">{lastSyncedAt ? `Synced · ${lastSyncedAt}` : 'Synced'}</span>
    </button>
  );
};
