import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  FolderGit2,
  FolderPlus,
  KeyRound,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  User,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  checkMobileOtaUpdate,
  downloadAndApplyMobileOta,
  getCurrentMobileOtaInfo,
  reloadPwaUpdate,
  type MobileOtaCurrentInfo,
  type MobileOtaManifest,
} from '../services/otaUpdaterMobile';
import { getAuthorName, setAuthorName } from '../db';
import {
  getMobileGeminiApiKey,
  getMobileGeminiModel,
  MOBILE_GEMINI_MODELS,
  setMobileGeminiApiKey,
  setMobileGeminiModel,
} from '../services/aiNotebookStore';
import type { ConnectivityState } from '../types';
import {
  createTeamDriveFolder,
  type DriveTeamMember,
  getGoogleAndroidClientId,
  getGoogleClientId,
  getStoredGoogleEmail,
  getTeamFolderDisplayName,
  getTeamFolderSetting,
  hasStoredGoogleAuth,
  inviteTeamDriveMember,
  listSharedTeamFolders,
  listTeamDriveMembers,
  removeTeamDriveMember,
  requestGoogleAccessToken,
  setGoogleAndroidClientId,
  setGoogleClientId,
  setTeamFolderSetting,
  type SharedTeamFolder,
  signOutGoogle,
} from '../services/driveSync';

const IMAGE_SIZE_STORAGE_KEY = 'linelog_annotator_max_width';
const LEGACY_IMAGE_SIZE_STORAGE_KEY = 'notesync_image_max_width';
const IMAGE_SIZES = [
  { label: '640px', value: 640 },
  { label: '1024px', value: 1024 },
  { label: '1600px', value: 1600 },
  { label: 'Orig', value: 0 },
];

interface SettingsModalProps {
  darkMode: boolean;
  isSignedIn: boolean;
  needsReauth?: boolean;
  accountEmail?: string;
  connectivityState?: ConnectivityState;
  pendingCount?: number;
  onSyncNow?: () => void;
  onToggleDarkMode: () => void;
  onAuthChanged: (signedIn: boolean) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  darkMode,
  isSignedIn,
  needsReauth = false,
  accountEmail = '',
  connectivityState = 'online',
  pendingCount = 0,
  onSyncNow,
  onToggleDarkMode,
  onAuthChanged,
  onClose,
}) => {
  const isNative = Capacitor.isNativePlatform();
  const platform = Capacitor.getPlatform();
  const nativeLabel =
    platform === 'ios'
      ? 'iPad / iOS'
      : platform === 'android'
        ? 'Android'
        : 'Web PWA';

  const [clientId, setClientId] = useState(getGoogleClientId());
  const [nativeClientId, setNativeClientId] = useState(getGoogleAndroidClientId());
  const [authorName, setAuthorNameInput] = useState(getAuthorName());
  const [teamFolder, setTeamFolderInput] = useState(getTeamFolderSetting());
  const [teamSaved, setTeamSaved] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [showCreateTeam, setShowCreateTeam] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamShareUrl, setTeamShareUrl] = useState<string | null>(null);
  const [teamCopied, setTeamCopied] = useState(false);
  const [teamMembers, setTeamMembers] = useState<DriveTeamMember[]>([]);
  const [sharedTeams, setSharedTeams] = useState<SharedTeamFolder[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'writer' | 'reader'>('writer');
  const [teamMsg, setTeamMsg] = useState<string | null>(null);
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(!isNative);
  const [saved, setSaved] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [defaultMaxWidth, setDefaultMaxWidth] = useState<number>(() => {
    const savedVal =
      localStorage.getItem(IMAGE_SIZE_STORAGE_KEY) ??
      localStorage.getItem(LEGACY_IMAGE_SIZE_STORAGE_KEY);
    return savedVal !== null && Number.isFinite(Number(savedVal)) ? Number(savedVal) : 1600;
  });
  const [geminiApiKey, setGeminiApiKey] = useState(() => getMobileGeminiApiKey());
  const [geminiModel, setGeminiModel] = useState(() => getMobileGeminiModel());
  const [geminiSaved, setGeminiSaved] = useState(false);
  const [otaInfo, setOtaInfo] = useState<MobileOtaCurrentInfo | null>(null);
  const [otaChecking, setOtaChecking] = useState(false);
  const [otaApplying, setOtaApplying] = useState(false);
  const [otaPercent, setOtaPercent] = useState(0);
  const [otaStatusText, setOtaStatusText] = useState<string | null>(null);
  const [otaManifest, setOtaManifest] = useState<MobileOtaManifest | null>(null);
  const [otaNeedsPwaReload, setOtaNeedsPwaReload] = useState(false);

  useEffect(() => {
    void getCurrentMobileOtaInfo().then(setOtaInfo);
  }, []);

  const authReady = isSignedIn || hasStoredGoogleAuth();
  const displayEmail = accountEmail || getStoredGoogleEmail();

  const handleSelectMaxWidth = (val: number) => {
    setDefaultMaxWidth(val);
    localStorage.setItem(IMAGE_SIZE_STORAGE_KEY, String(val));
  };

  const handleSaveTeamProfile = (e: React.FormEvent) => {
    e.preventDefault();
    setAuthorName(authorName);
    setTeamFolderSetting(teamFolder);
    setTeamSaved(true);
    setTimeout(() => setTeamSaved(false), 2000);
  };

  const handleCreateTeamFolder = async () => {
    setTeamMsg(null);
    setTeamBusy(true);
    try {
      const res = await createTeamDriveFolder(newTeamName || 'NoteSync-Team');
      setTeamFolderInput(res.shareUrl);
      setTeamShareUrl(res.shareUrl);
      setShowCreateTeam(false);
      setNewTeamName('');
      const loaded = await listTeamDriveMembers(res.shareUrl);
      setTeamMembers(loaded.members);
      setTeamMsg(`Created "${res.name}"`);
    } catch (err) {
      setTeamMsg(err instanceof Error ? err.message : 'Failed to create team folder');
    } finally {
      setTeamBusy(false);
    }
  };

  const handleLoadMembers = async () => {
    setTeamMsg(null);
    setTeamBusy(true);
    try {
      setTeamFolderSetting(teamFolder);
      const res = await listTeamDriveMembers(teamFolder);
      setTeamMembers(res.members);
      setTeamShareUrl(res.shareUrl);
    } catch (err) {
      setTeamMsg(err instanceof Error ? err.message : 'Failed to load members');
    } finally {
      setTeamBusy(false);
    }
  };

  const handleInviteMember = async () => {
    if (!inviteEmail.trim()) return;
    setTeamMsg(null);
    setTeamBusy(true);
    try {
      await inviteTeamDriveMember(inviteEmail, inviteRole, teamFolder);
      setInviteEmail('');
      const res = await listTeamDriveMembers(teamFolder);
      setTeamMembers(res.members);
      setTeamShareUrl(res.shareUrl);
      setTeamMsg('Member added & notified via email');
    } catch (err) {
      setTeamMsg(err instanceof Error ? err.message : 'Failed to add member');
    } finally {
      setTeamBusy(false);
    }
  };

  const handleRemoveMember = async (permId: string) => {
    setTeamMsg(null);
    setTeamBusy(true);
    try {
      await removeTeamDriveMember(permId, teamFolder);
      setTeamMembers((prev) => prev.filter((m) => m.id !== permId));
    } catch (err) {
      setTeamMsg(err instanceof Error ? err.message : 'Failed to remove member');
    } finally {
      setTeamBusy(false);
    }
  };

  const handleCopyShareLink = async () => {
    const link = teamShareUrl || (teamFolder.includes('drive.google.com') ? teamFolder : '');
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setTeamCopied(true);
      setTimeout(() => setTeamCopied(false), 2000);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleFindSharedTeams = async () => {
    setTeamMsg(null);
    setTeamBusy(true);
    try {
      const list = await listSharedTeamFolders();
      setSharedTeams(list);
      if (list.length === 0) {
        setTeamMsg('No shared folders found in "Shared with me"');
      }
    } catch (err) {
      setTeamMsg(err instanceof Error ? err.message : 'Failed to list shared folders');
    } finally {
      setTeamBusy(false);
    }
  };

  const handleUseSharedTeam = (folder: SharedTeamFolder) => {
    setTeamFolderInput(folder.shareUrl);
    setTeamFolderSetting(folder.shareUrl, folder.name);
    setTeamShareUrl(folder.shareUrl);
    setTeamMsg(`Switched to Team "${folder.name}" — tap Sync to load notes`);
  };

  const handleBackToPersonal = () => {
    setTeamFolderInput('');
    setTeamFolderSetting('');
    setTeamShareUrl(null);
    setTeamMembers([]);
    setTeamMsg('Switched back to Personal (/NoteSync/)');
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setGoogleClientId(clientId);
    setGoogleAndroidClientId(nativeClientId);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleConnectDrive = async () => {
    setAuthError(null);
    setGoogleClientId(clientId);
    setGoogleAndroidClientId(nativeClientId);
    setConnecting(true);
    try {
      await requestGoogleAccessToken(true);
      onAuthChanged(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = () => {
    signOutGoogle();
    onAuthChanged(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 backdrop-blur-xs sm:items-center sm:p-4">
      <div className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:rounded-3xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold">Settings</h2>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              NoteSync Mobile • {nativeLabel} • v1.2.0
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-100 p-2 text-slate-600 transition hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Google Drive Connection Status Card */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                    authReady && !needsReauth
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400'
                  }`}
                >
                  {authReady && !needsReauth ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Cloud className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <div className="text-sm font-semibold">Google Drive Sync</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {needsReauth
                      ? `Session expired${displayEmail ? ` (${displayEmail})` : ''} — tap Reconnect`
                      : authReady
                        ? `Connected${displayEmail ? ` • ${displayEmail}` : ''} (${teamFolder ? `${getTeamFolderDisplayName() || 'Team'}/NoteSync` : '/NoteSync/'})`
                        : 'Sign in to sync notes across devices'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {(authReady || needsReauth) && (
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    className="rounded-xl border border-rose-200 bg-white p-2 text-rose-600 transition hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-400"
                    title="Disconnect Google account"
                  >
                    <LogOut className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleConnectDrive()}
                  disabled={connecting}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-bold text-slate-950 shadow-2xs transition active:scale-95 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${connecting ? 'animate-spin' : ''}`} />
                  {connecting ? 'Connecting...' : authReady || needsReauth ? 'Reconnect' : 'Sign In'}
                </button>
              </div>
            </div>

            {authError && (
              <div className="mt-2.5 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
                {authError}
              </div>
            )}

            <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 text-[11px] dark:border-slate-800">
              <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span
                  className={`h-2 w-2 rounded-full ${
                    connectivityState === 'online'
                      ? 'bg-emerald-500'
                      : connectivityState === 'reconnecting'
                        ? 'bg-amber-500 animate-pulse'
                        : 'bg-slate-400'
                  }`}
                />
                <span>
                  {connectivityState === 'online'
                    ? 'Online'
                    : connectivityState === 'reconnecting'
                      ? 'Reconnecting...'
                      : 'Offline (local mode)'}
                  {pendingCount > 0 ? ` • ${pendingCount} note(s) queued` : ' • All synced'}
                </span>
              </div>
              {authReady && !needsReauth && onSyncNow && (
                <button
                  type="button"
                  onClick={() => {
                    onSyncNow();
                    onClose();
                  }}
                  className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs transition hover:bg-blue-700 active:scale-95"
                >
                  Sync Now
                </button>
              )}
            </div>
          </div>

          {/* Team & Profile */}
          <form onSubmit={handleSaveTeamProfile} className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <label className="block">
              <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold">
                <User className="h-3.5 w-3.5 text-amber-500" />
                Author / Lab Member Name
              </span>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorNameInput(e.target.value)}
                placeholder="e.g. Phu, Lan, Minh..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold">
                <FolderGit2 className="h-3.5 w-3.5 text-amber-500" />
                Team / Sync Folder (Drive Name, ID, or URL)
              </span>
              <input
                type="text"
                value={teamFolder}
                onChange={(e) => setTeamFolderInput(e.target.value)}
                placeholder="NoteSync (default) or paste shared Drive folder URL"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">
                All NoteSync sessions &amp; reports are grouped inside a single &quot;NoteSync&quot; subfolder.
              </span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1.5">
                {authReady && (
                  <button
                    type="button"
                    onClick={() => setShowCreateTeam((v) => !v)}
                    disabled={teamBusy}
                    className="flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <FolderPlus className="h-3.5 w-3.5 text-amber-500" />
                    Create Team
                  </button>
                )}
                {authReady && (
                  <button
                    type="button"
                    onClick={() => void handleFindSharedTeams()}
                    disabled={teamBusy}
                    className="flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Users className="h-3.5 w-3.5 text-sky-600" />
                    Shared with me
                  </button>
                )}
                {teamFolder && (
                  <button
                    type="button"
                    onClick={handleBackToPersonal}
                    className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    Personal
                  </button>
                )}
                {(teamShareUrl || teamFolder.includes('drive.google.com')) && (
                  <button
                    type="button"
                    onClick={() => void handleCopyShareLink()}
                    className="flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Copy className="h-3.5 w-3.5 text-sky-500" />
                    {teamCopied ? 'Copied!' : 'Copy Link'}
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="rounded-xl bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 shadow-2xs transition active:scale-95"
              >
                {teamSaved ? 'Saved!' : 'Save'}
              </button>
            </div>

            {sharedTeams.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-sky-200 bg-sky-50/70 p-2.5 dark:border-sky-500/30 dark:bg-sky-500/10">
                <div className="text-[11px] font-bold text-sky-800 dark:text-sky-300">
                  Shared with me (tap to join):
                </div>
                {sharedTeams.map((sf) => (
                  <div
                    key={sf.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="min-w-0 flex-1 truncate">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {sf.name}
                      </span>
                      {sf.ownerName && (
                        <span className="ml-1 text-slate-400">by {sf.ownerName}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleUseSharedTeam(sf)}
                      className="rounded-lg bg-sky-600 px-2.5 py-1 text-[10px] font-bold text-white"
                    >
                      Use Team
                    </button>
                  </div>
                ))}
              </div>
            )}

            {showCreateTeam && (
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="New team folder name (e.g. Lab-R&D)"
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateTeamFolder()}
                  disabled={teamBusy}
                  className="rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                >
                  Create
                </button>
              </div>
            )}

            {authReady && (
              <div className="space-y-2 border-t border-slate-200 pt-2.5 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <Users className="h-3.5 w-3.5 text-sky-600" />
                    Team Members
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleLoadMembers()}
                    disabled={teamBusy}
                    className="flex items-center gap-1 text-[11px] font-semibold text-sky-600 hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${teamBusy ? 'animate-spin' : ''}`} />
                    {teamMembers.length > 0 ? 'Refresh' : 'Load Members'}
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="teammate@gmail.com"
                    className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as 'writer' | 'reader')}
                    className="rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="writer">Editor</option>
                    <option value="reader">Viewer</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleInviteMember()}
                    disabled={teamBusy || !inviteEmail.trim()}
                    className="flex items-center gap-1 rounded-xl bg-sky-600 px-2.5 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>

                {teamMsg && (
                  <div className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                    {teamMsg}
                  </div>
                )}

                {teamMembers.length > 0 && (
                  <div className="max-h-36 space-y-1 overflow-y-auto">
                    {teamMembers.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="min-w-0 flex-1 truncate">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">
                            {m.displayName || m.emailAddress}
                          </span>
                          {m.displayName && m.emailAddress && (
                            <span className="ml-1 text-slate-400">({m.emailAddress})</span>
                          )}
                        </div>
                        <div className="ml-2 flex items-center gap-1.5">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {m.role === 'writer' ? 'Editor' : m.role === 'reader' ? 'Viewer' : m.role}
                          </span>
                          {m.role !== 'owner' && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveMember(m.id)}
                              disabled={teamBusy}
                              className="text-rose-500 hover:text-rose-700 disabled:opacity-40"
                              title="Remove member"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </form>

          {/* Default Image Quality */}
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <div>
              <div className="text-sm font-semibold">Default Image Size</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Used when adding single or batch photos
              </div>
            </div>
            <div className="flex items-center gap-1 rounded-xl bg-slate-200/80 p-1 dark:bg-slate-800">
              {IMAGE_SIZES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => handleSelectMaxWidth(s.value)}
                  className={`rounded-lg px-2 py-1 text-[11px] font-bold transition ${
                    defaultMaxWidth === s.value
                      ? 'bg-amber-500 text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Theme toggle */}
          <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <div>
              <div className="text-sm font-semibold">Appearance</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Default Light mode or Dark mode
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleDarkMode}
              className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              {darkMode ? <Sun className="h-4 w-4 text-amber-500" /> : <Moon className="h-4 w-4 text-slate-600" />}
              {darkMode ? 'Light' : 'Dark'}
            </button>
          </div>

          {/* Google OAuth Client IDs */}
          <form onSubmit={handleSave} className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            {isNative && (
              <label className="block">
                <span className="mb-1.5 flex items-center justify-between text-xs font-semibold">
                  <span className="flex items-center gap-1.5">
                    <Smartphone className="h-3.5 w-3.5 text-amber-500" />
                    {platform === 'ios'
                      ? 'Google OAuth2 iOS Client ID (iPad/iPhone)'
                      : 'Google OAuth2 Android Client ID (APK)'}
                  </span>
                  {nativeClientId && (
                    <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400">
                      Configured
                    </span>
                  )}
                </span>
                <input
                  type="text"
                  value={nativeClientId}
                  onChange={(e) => setNativeClientId(e.target.value)}
                  placeholder="1234567890-xyz.apps.googleusercontent.com"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </label>
            )}

            <button
              type="button"
              onClick={() => setShowAdvancedOAuth((v) => !v)}
              className="flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              {showAdvancedOAuth ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              Web / Browser OAuth Client ID
            </button>

            {showAdvancedOAuth && (
              <label className="block">
                <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold">
                  <KeyRound className="h-3.5 w-3.5 text-amber-500" />
                  Google OAuth2 Web Client ID (Browser/PWA)
                </span>
                <input
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="1234567890-abc.apps.googleusercontent.com"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </label>
            )}

            <div className="flex items-center justify-end pt-1">
              <button
                type="submit"
                className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-2xs transition active:scale-95"
              >
                {saved ? 'Saved!' : 'Save Client IDs'}
              </button>
            </div>
          </form>

          {/* Optional Gemini AI (Mobile RAG Q&A) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setMobileGeminiApiKey(geminiApiKey);
              setMobileGeminiModel(geminiModel);
              setGeminiSaved(true);
              setTimeout(() => setGeminiSaved(false), 1800);
            }}
            className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                Gemini AI (Optional · Mobile RAG Q&amp;A)
              </div>
              {geminiApiKey.trim() && (
                <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                  Configured
                </span>
              )}
            </div>
            <input
              type="password"
              value={geminiApiKey}
              onChange={(e) => setGeminiApiKey(e.target.value)}
              placeholder="Gemini API Key (AIzaSy...)"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <div className="flex items-center gap-2">
              <select
                value={geminiModel}
                onChange={(e) => setGeminiModel(e.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {MOBILE_GEMINI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="shrink-0 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xs active:scale-95"
              >
                {geminiSaved ? 'Saved!' : 'Save Gemini'}
              </button>
            </div>
          </form>

          {/* App OTA Update */}
          <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                  <Download className="h-3.5 w-3.5 text-blue-600" />
                  Cập nhật ứng dụng (OTA)
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {nativeLabel} ·{' '}
                  {otaInfo
                    ? otaInfo.nativeBundleVersion !== 'builtin'
                      ? otaInfo.nativeBundleVersion
                      : `v${otaInfo.appVersion}`
                    : 'v1.2.0'}
                </div>
              </div>
              <button
                type="button"
                disabled={otaChecking || otaApplying}
                onClick={async () => {
                  setOtaChecking(true);
                  setOtaStatusText(null);
                  setOtaNeedsPwaReload(false);
                  const res = await checkMobileOtaUpdate({ silent: false });
                  setOtaInfo(res.current);
                  if (res.status === 'available' && res.manifest) {
                    setOtaManifest(res.manifest);
                    setOtaStatusText(
                      res.message || `Có bản mới (${res.manifest.buildNumber || res.manifest.version})`
                    );
                  } else if (res.status === 'pwa-reload') {
                    setOtaManifest(null);
                    setOtaNeedsPwaReload(true);
                    setOtaStatusText(res.message || 'Đã có bản Web PWA mới.');
                  } else {
                    setOtaManifest(null);
                    setOtaStatusText(res.message || 'Đang dùng bản mới nhất.');
                  }
                  setOtaChecking(false);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 active:scale-95 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${otaChecking ? 'animate-spin' : ''}`} />
                {otaChecking ? 'Đang kiểm tra...' : 'Kiểm tra'}
              </button>
            </div>
            {otaStatusText && (
              <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[11px] text-slate-700">
                {otaStatusText}
              </div>
            )}
            {otaApplying && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-blue-600 transition-all"
                    style={{ width: `${Math.max(10, otaPercent)}%` }}
                  />
                </div>
                <div className="text-[10px] font-semibold text-blue-700">
                  Đang tải gói OTA ({otaPercent}%)...
                </div>
              </div>
            )}
            {otaManifest && (
              <button
                type="button"
                disabled={otaApplying}
                onClick={async () => {
                  setOtaApplying(true);
                  setOtaPercent(0);
                  try {
                    await downloadAndApplyMobileOta(otaManifest, (p) => setOtaPercent(p));
                  } catch (err) {
                    setOtaStatusText(
                      err instanceof Error ? err.message : 'Cập nhật OTA thất bại.'
                    );
                    setOtaApplying(false);
                  }
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {otaApplying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {otaApplying
                  ? 'Đang cài đặt...'
                  : `Cập nhật ngay (${otaManifest.buildNumber || otaManifest.version})`}
              </button>
            )}
            {otaNeedsPwaReload && (
              <button
                type="button"
                onClick={() => void reloadPwaUpdate()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-bold text-slate-950"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Tải lại để cập nhật ngay
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
