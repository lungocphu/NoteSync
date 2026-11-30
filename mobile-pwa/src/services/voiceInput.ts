import { Capacitor, registerPlugin } from '@capacitor/core';

export type VoiceLang = 'vi-VN' | 'en-US';

interface VoiceInputNativePlugin {
  startDictation: (options: { language?: string }) => Promise<{
    text: string;
    canceled?: boolean;
  }>;
}

const VoiceInput = registerPlugin<VoiceInputNativePlugin>('VoiceInput');

const VOICE_LANG_KEY = 'notesync_voice_lang';

export function getSavedVoiceLang(): VoiceLang {
  const saved = localStorage.getItem(VOICE_LANG_KEY);
  return saved === 'en-US' ? 'en-US' : 'vi-VN';
}

export function setSavedVoiceLang(lang: VoiceLang): void {
  localStorage.setItem(VOICE_LANG_KEY, lang);
}

interface WebSpeechRecognitionEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface WebSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: WebSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
}

export async function dictateSpeech(language: VoiceLang = getSavedVoiceLang()): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const res = await VoiceInput.startDictation({ language });
    return (res.text || '').trim();
  }

  const win = window as unknown as {
    SpeechRecognition?: new () => WebSpeechRecognition;
    webkitSpeechRecognition?: new () => WebSpeechRecognition;
  };
  const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
  if (!SpeechRec) {
    throw new Error('Trình duyệt không hỗ trợ nhận diện giọng nói.');
  }

  return new Promise<string>((resolve, reject) => {
    const recognition = new SpeechRec();
    recognition.lang = language;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    let done = false;
    recognition.onresult = (event) => {
      if (done) return;
      done = true;
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      resolve(transcript.trim());
    };
    recognition.onerror = (ev) => {
      if (done) return;
      done = true;
      reject(new Error(ev.error || 'Voice recognition failed'));
    };
    recognition.onend = () => {
      if (!done) {
        done = true;
        resolve('');
      }
    };
    recognition.start();
  });
}
