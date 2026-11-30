import React, { useState } from 'react';
import { KeyRound, Moon, Smartphone, Sun, X } from 'lucide-react';
import {
  getGoogleAndroidClientId,
  getGoogleClientId,
  setGoogleAndroidClientId,
  setGoogleClientId,
  signOutGoogle,
} from '../services/driveSync';

interface SettingsModalProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  darkMode,
  onToggleDarkMode,
  onClose,
}) => {
  const [clientId, setClientId] = useState(getGoogleClientId());
  const [androidClientId, setAndroidClientId] = useState(getGoogleAndroidClientId());
  const [saved, setSaved] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setGoogleClientId(clientId);
    setGoogleAndroidClientId(androidClientId);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 backdrop-blur-xs sm:items-center sm:p-4">
      <div className="w-full max-w-md rounded-t-3xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:rounded-3xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">Settings</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-100 p-2 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Theme toggle */}
        <div className="mb-5 flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
          <div>
            <div className="text-sm font-semibold">High-Contrast Factory Theme</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Switch between Dark & Light mode
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white dark:bg-amber-500 dark:text-slate-950"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            {darkMode ? 'Light' : 'Dark'}
          </button>
        </div>

        {/* Google Client IDs */}
        <form onSubmit={handleSave} className="space-y-3">
          <label className="block">
            <span className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
              <Smartphone className="h-4 w-4 text-amber-500" />
              Google OAuth2 Android Client ID (APK)
            </span>
            <input
              type="text"
              value={androidClientId}
              onChange={(e) => setAndroidClientId(e.target.value)}
              placeholder="1234567890-xyz.apps.googleusercontent.com"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-mono text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </label>

          <label className="block">
            <span className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
              <KeyRound className="h-4 w-4 text-amber-500" />
              Google OAuth2 Web Client ID (Browser/PWA)
            </span>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="1234567890-abc.apps.googleusercontent.com"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-mono text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </label>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Syncs to <code className="font-mono">/NoteSync/</code> on Google Drive.
          </p>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => {
                signOutGoogle();
                onClose();
              }}
              className="rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-semibold text-rose-500"
            >
              Revoke Token
            </button>
            <button
              type="submit"
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-md"
            >
              {saved ? 'Saved!' : 'Save Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
