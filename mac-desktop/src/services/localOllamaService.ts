import { invoke } from '@tauri-apps/api/core';

export const DEFAULT_OLLAMA_ORIGIN = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_V1_URL = 'http://127.0.0.1:11434/v1';

export interface OllamaHealthInfo {
  running: boolean;
  installed: boolean;
  binary_path?: string | null;
  base_url: string;
  models: string[];
}

export function isLocalEndpointUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test((url || '').trim());
}

export function pickBestLocalModel(models: string[]): string {
  if (!models || models.length === 0) return 'gemma4:e4b';
  const exact = models.find((m) => m.toLowerCase() === 'gemma4:e4b');
  if (exact) return exact;
  const gemma4 = models.find((m) => m.toLowerCase().includes('gemma4'));
  if (gemma4) return gemma4;
  const gemma = models.find((m) => m.toLowerCase().includes('gemma'));
  if (gemma) return gemma;
  const qwen = models.find((m) => m.toLowerCase().includes('qwen'));
  if (qwen) return qwen;
  const llama = models.find((m) => m.toLowerCase().includes('llama'));
  if (llama) return llama;
  return models[0];
}

export async function detectLocalOllama(baseUrl?: string): Promise<OllamaHealthInfo> {
  const target = baseUrl && isLocalEndpointUrl(baseUrl) ? baseUrl : DEFAULT_OLLAMA_ORIGIN;
  try {
    return await invoke<OllamaHealthInfo>('ollama_health_check', { baseUrl: target });
  } catch {
    // Fallback when running in plain browser without Tauri runtime
    const cleanOrigin = target.replace(/\/v1.*$/i, '').replace(/\/+$/, '');
    try {
      const res = await fetch(`${cleanOrigin}/api/tags`);
      if (res.ok) {
        const json = (await res.json()) as { models?: Array<{ name?: string }> };
        const models = (json.models || [])
          .map((m) => (m.name || '').trim())
          .filter(Boolean);
        return {
          running: true,
          installed: true,
          base_url: cleanOrigin,
          models,
        };
      }
    } catch {
      // ignore
    }
    return {
      running: false,
      installed: false,
      base_url: cleanOrigin,
      models: [],
    };
  }
}

export async function ensureOllamaRunning(baseUrl?: string): Promise<OllamaHealthInfo> {
  const initial = await detectLocalOllama(baseUrl);
  if (initial.running) return initial;
  if (!initial.installed) {
    throw new Error(
      'Chưa tìm thấy Ollama trên máy Mac. Hãy cài Ollama (https://ollama.com) hoặc chạy `brew install ollama && ollama pull gemma4:e4b`.'
    );
  }
  await invoke<boolean>('start_ollama_service');
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => window.setTimeout(r, 550));
    const check = await detectLocalOllama(baseUrl);
    if (check.running) return check;
  }
  throw new Error('Đã gửi lệnh khởi động Ollama nhưng chưa thấy phản hồi ở cổng 11434.');
}

export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: unknown;
}

export async function callLocalOllamaChat(opts: {
  baseUrl?: string;
  model: string;
  messages: LocalChatMessage[];
  temperature?: number;
  responseFormat?: Record<string, unknown>;
}): Promise<{ content: string; raw: unknown }> {
  const targetBase = opts.baseUrl && isLocalEndpointUrl(opts.baseUrl)
    ? opts.baseUrl.trim()
    : DEFAULT_OLLAMA_V1_URL;

  const payload: Record<string, unknown> = {
    model: opts.model.trim() || 'gemma4:e4b',
    messages: opts.messages,
    temperature: opts.temperature ?? 0.25,
    stream: false,
    ...(opts.responseFormat ? { response_format: opts.responseFormat } : {}),
  };
  const bodyJson = JSON.stringify(payload);

  let rawText: string;
  try {
    rawText = await invoke<string>('ollama_chat_proxy', {
      baseUrl: targetBase,
      bodyJson,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    // Fallback to direct fetch only if Tauri invoke isn't registered (web dev preview)
    if (errMsg.includes('not allowed') || errMsg.includes('__TAURI_INTERNALS__') || errMsg.includes('Command')) {
      const clean = targetBase.replace(/\/+$/, '');
      const endpoint = clean.endsWith('/chat/completions')
        ? clean
        : clean.endsWith('/v1')
          ? `${clean}/chat/completions`
          : `${clean}/v1/chat/completions`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyJson,
      });
      rawText = await res.text();
    } else {
      throw err;
    }
  }

  let parsed: {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string } | string;
  };
  try {
    parsed = JSON.parse(rawText) as typeof parsed;
  } catch {
    throw new Error(`Phản hồi từ Ollama không phải JSON hợp lệ: ${rawText.slice(0, 220)}`);
  }

  if (parsed.error) {
    const msg =
      typeof parsed.error === 'string' ? parsed.error : parsed.error.message || 'Ollama API error';
    throw new Error(msg);
  }

  const content = parsed.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new Error('AI Nội bộ (Ollama) không trả về nội dung.');
  }
  return { content, raw: parsed };
}
