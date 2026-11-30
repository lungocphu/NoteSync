import React, { useState } from 'react';
import { Mic } from 'lucide-react';
import {
  dictateSpeech,
  getSavedVoiceLang,
  setSavedVoiceLang,
  type VoiceLang,
} from '../services/voiceInput';

interface VoiceInputButtonProps {
  onTranscript: (text: string) => void;
  showLangToggle?: boolean;
  label?: string;
  className?: string;
}

export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  onTranscript,
  showLangToggle = false,
  label,
  className = '',
}) => {
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState<VoiceLang>(getSavedVoiceLang);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const toggleLang = () => {
    const next: VoiceLang = lang === 'vi-VN' ? 'en-US' : 'vi-VN';
    setLang(next);
    setSavedVoiceLang(next);
  };

  const handleDictate = async () => {
    if (listening) return;
    setErrorMsg(null);
    setListening(true);
    try {
      const text = await dictateSpeech(lang);
      if (text) {
        onTranscript(text);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Voice input error');
      setTimeout(() => setErrorMsg(null), 3000);
    } finally {
      setListening(false);
    }
  };

  return (
    <div className="relative inline-flex items-center gap-1">
      {showLangToggle && (
        <button
          type="button"
          onClick={toggleLang}
          className="rounded-lg border border-slate-300 bg-slate-100 px-2 py-1.5 text-[11px] font-bold text-slate-700 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          title="Switch voice language (VI / EN)"
        >
          {lang === 'vi-VN' ? 'VI' : 'EN'}
        </button>
      )}
      <button
        type="button"
        onClick={handleDictate}
        disabled={listening}
        className={`inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white shadow-xs transition active:scale-95 disabled:opacity-60 ${className}`}
        title={`Voice to Text (${lang})`}
      >
        <Mic className={`h-4 w-4 ${listening ? 'animate-pulse' : ''}`} />
        {label ? <span>{listening ? 'Listening...' : label}</span> : null}
      </button>

      {errorMsg && (
        <div className="absolute bottom-full right-0 mb-1.5 w-48 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-medium text-white shadow-lg">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
