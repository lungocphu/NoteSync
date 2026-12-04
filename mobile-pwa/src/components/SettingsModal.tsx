import React, { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  KeyRound,
  LogOut,
  Moon,
  RefreshCw,
  Smartphone,
  Sun,
  X,
} from 'lucide-react';
import {
  getGoogleAndroidClientId,
  getGoogleClientId,
  hasStoredGoogleAuth,
  requestGoogleAccessToken,
  setGoogleAndroidClientId,
  setGoogleClientId,
  signOutGoogle,
} from '../services/driveSync';

const IMAGE_SIZE_STORAGE_KEY = 'linelog_annotator_max_width';
const IMAGE_SIZES = [
  { label: '800px', value: 800 },
  { label: '1200px', value: 1200 },
  { label: '1600px', value: 1600 },
  { label: 'Orig', value: 0 },
];

interface SettingsModalProps {
  darkMode: boolean;
  isSignedIn: boolean;
  onToggleDarkMode: () => void;
  onAuthChanged: (signedIn: boolean) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  darkMode,
  isSignedIn,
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
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(!isNative);
  const [saved, setSaved] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [defaultMaxWidth, setDefaultMaxWidth] = useState<number>(() => {
    const savedVal = localStorage.getItem(IMAGE_SIZE_STORAGE_KEY);
    return savedVal !== null ? Number(savedVal) : 1600;
  });

  const authReady = isSignedIn || hasStoredGoogleAuth();

  const handleSelectMaxWidth = (val: number) => {
    setDefaultMaxWidth(val);
    localStorage.setItem(IMAGE_SIZE_STORAGE_KEY, String(val));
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
              NoteSync Mobile • {nativeLabel} • v1.1.0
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
                    authReady
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400'
                  }`}
                >
                  {authReady ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Cloud className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <div className="text-sm font-semibold">Google Drive Sync</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {authReady
                      ? 'Connected to /NoteSync/'
                      : 'Sign in to sync notes across devices'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {authReady && (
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
                  {connecting ? 'Connecting...' : authReady ? 'Reconnect' : 'Sign In'}
                </button>
              </div>
            </div>

            {authError && (
              <div className="mt-2.5 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
                {authError}
              </div>
            )}
          </div>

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
        </div>
      </div>
    </div>
  );
};
