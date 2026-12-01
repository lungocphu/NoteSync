import { invoke } from '@tauri-apps/api/core';

export async function translateViToEn(text: string): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed) return '';

  try {
    const result = await invoke<string>('translate_text', {
      text: trimmed,
      sourceLang: 'vi',
      targetLang: 'en',
    });
    if (result) return result;
  } catch {
    // Fallback to direct browser fetch if Tauri command is unavailable
  }

  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=vi&tl=en&dt=t&q=${encodeURIComponent(
    trimmed
  )}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Translation failed (${res.status})`);
  }
  const data = (await res.json()) as unknown[];
  const segments = Array.isArray(data[0]) ? (data[0] as unknown[][]) : [];
  const joined = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('');
  if (!joined) {
    throw new Error('Translation returned empty result');
  }
  return joined;
}
