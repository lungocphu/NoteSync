import { GoogleGenAI } from '@google/genai';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { z } from 'zod';
import type { AIProviderConfig, AIProviderType, GeminiOAuthAccount } from '../types/report';
import {
  callLocalOllamaChat,
  DEFAULT_OLLAMA_V1_URL,
  detectLocalOllama,
  isLocalEndpointUrl,
  type OllamaHealthInfo,
  pickBestLocalModel,
} from './localOllamaService';

const AI_CONFIG_KEY = 'notesync_ai_config_v1';
const GEMINI_OAUTH_KEY = 'notesync_gemini_oauth_v1';

const DEFAULT_OAUTH_CLIENT_ID =
  '681528401198-9cg693hs9ojgn8m1i0daj54j5pgmu0bu.apps.googleusercontent.com';

export const GEMINI_MODEL_OPTIONS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Recommended — Fast & Multimodal)' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon (Efficient Reasoning)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (High Intelligence)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Ultra-Fast / Low Cost)' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (Lightweight Fallback)' },
] as const;

export const CHATGPT_MODEL_OPTIONS = [
  { id: 'gpt-4o-mini', label: 'GPT-4o mini (Nhanh, tiết kiệm, đa phương thức)' },
  { id: 'gpt-4o', label: 'GPT-4o (Mạnh mẽ, đọc ảnh tốt)' },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini (Ngữ cảnh dài, cân bằng)' },
  { id: 'gpt-4.1', label: 'GPT-4.1 (Phân tích kỹ thuật chính xác)' },
  { id: 'o4-mini', label: 'o4-mini (Suy luận sâu)' },
] as const;

export const MUSE_MODEL_OPTIONS = [
  { id: 'meta/muse-spark-1.1', label: 'Meta Muse Spark 1.1 (Mặc định)' },
  { id: 'meta/llama-4-maverick', label: 'Llama 4 Maverick (Đa phương thức)' },
  { id: 'meta/llama-4-scout', label: 'Llama 4 Scout (Nhanh, ngữ cảnh dài)' },
] as const;

export const CLAUDE_MODEL_OPTIONS = [
  { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4 (Recommended)' },
  { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet (Phân tích kỹ thuật)' },
  { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku (Siêu nhanh, tiết kiệm)' },
] as const;

const GEMINI_FALLBACK_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-4-argon',
  'gemini-4-neon',
] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isBillingOrQuotaError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('insufficient_quota') ||
    lower.includes('credit_balance_exhausted') ||
    lower.includes('no credits remaining') ||
    lower.includes('billing_hard_limit_reached')
  );
}

function isTransientCapacityError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('503') ||
    lower.includes('429') ||
    lower.includes('unavailable') ||
    lower.includes('resource_exhausted') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('failed to fetch')
  );
}

function isModelNotFoundError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('404') ||
    lower.includes('not found') ||
    lower.includes('is not supported')
  );
}

function isFatalAuthOrConfigError(msg: string): boolean {
  return (
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('API Key') ||
    msg.includes('hết hạn') ||
    msg.includes('chưa kết nối')
  );
}

export const DEFAULT_AI_CONFIG: AIProviderConfig = {
  provider: 'gemini',
  geminiAuthMode: 'api_key',
  geminiApiKey: '',
  geminiModel: 'gemini-4-hydrogen',
  geminiOAuthClientId: DEFAULT_OAUTH_CLIENT_ID,
  geminiProjectId: '',
  chatgptApiKey: '',
  chatgptModel: 'gpt-4o-mini',
  museApiKey: '',
  museBaseUrl: 'https://api.meta.ai/v1',
  museModel: 'meta/muse-spark-1.1',
  claudeApiKey: '',
  claudeModel: 'claude-sonnet-4-20250514',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiApiKey: '',
  openaiModel: 'gpt-4o-mini',
  reportLanguage: 'vi',
};

export type AIInputPart =
  | { type: 'text'; text: string }
  | { type: 'image'; base64: string; mimeType: string }
  | { type: 'document'; base64: string; mimeType: string };

export function loadAIConfig(): AIProviderConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (!raw) {
      const oauth = getStoredGeminiAccount();
      return {
        ...DEFAULT_AI_CONFIG,
        geminiAuthMode: oauth ? 'oauth' : 'api_key',
      };
    }
    const parsed = JSON.parse(raw) as Partial<AIProviderConfig>;
    return {
      ...DEFAULT_AI_CONFIG,
      ...parsed,
      geminiOAuthClientId: parsed.geminiOAuthClientId?.trim() || DEFAULT_OAUTH_CLIENT_ID,
      geminiModel: parsed.geminiModel?.trim() || DEFAULT_AI_CONFIG.geminiModel,
      chatgptApiKey: parsed.chatgptApiKey ?? '',
      chatgptModel: parsed.chatgptModel?.trim() || DEFAULT_AI_CONFIG.chatgptModel,
      museApiKey: parsed.museApiKey ?? '',
      museBaseUrl: parsed.museBaseUrl?.trim() || DEFAULT_AI_CONFIG.museBaseUrl,
      museModel: parsed.museModel?.trim() || DEFAULT_AI_CONFIG.museModel,
      claudeApiKey: parsed.claudeApiKey ?? '',
      claudeModel: parsed.claudeModel?.trim() || DEFAULT_AI_CONFIG.claudeModel,
      openaiBaseUrl: parsed.openaiBaseUrl?.trim() || DEFAULT_AI_CONFIG.openaiBaseUrl,
      openaiModel: parsed.openaiModel?.trim() || DEFAULT_AI_CONFIG.openaiModel,
    };
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

export function saveAIConfig(cfg: AIProviderConfig): void {
  try {
    localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore quota errors
  }
}

export function getStoredGeminiAccount(): GeminiOAuthAccount | null {
  try {
    const raw = localStorage.getItem(GEMINI_OAUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GeminiOAuthAccount;
    if (!parsed.accessToken || Date.now() >= (parsed.expiresAt || 0) - 30_000) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function signOutGeminiAccount(): void {
  localStorage.removeItem(GEMINI_OAUTH_KEY);
}

export async function authorizeGeminiAccount(customClientId?: string): Promise<GeminiOAuthAccount> {
  const cfg = loadAIConfig();
  const clientId = customClientId?.trim() || cfg.geminiOAuthClientId || DEFAULT_OAUTH_CLIENT_ID;

  return new Promise<GeminiOAuthAccount>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | undefined;

    const timeout = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        unlisten?.();
        reject(new Error('Google sign-in timed out after 120 seconds. Please try again.'));
      }
    }, 120_000);

    listen<{ access_token?: string; expires_in?: number } | string>(
      'google-gemini-auth-token',
      async (event) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        unlisten?.();

        const payload = event.payload;
        const accessToken =
          typeof payload === 'string' ? payload : payload?.access_token || '';
        const expiresIn =
          typeof payload === 'string' ? 3600 : Number(payload?.expires_in || 3600);

        if (!accessToken) {
          reject(new Error('Google sign-in returned an empty access token.'));
          return;
        }

        let email: string | undefined;
        let name: string | undefined;
        try {
          const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (infoRes.ok) {
            const info = (await infoRes.json()) as { email?: string; name?: string };
            email = info.email;
            name = info.name;
          }
        } catch {
          // Non-fatal if userinfo fails
        }

        const account: GeminiOAuthAccount = {
          accessToken,
          expiresAt: Date.now() + expiresIn * 1000,
          email,
          name,
        };
        localStorage.setItem(GEMINI_OAUTH_KEY, JSON.stringify(account));
        const nextCfg = { ...loadAIConfig(), provider: 'gemini' as const, geminiAuthMode: 'oauth' as const };
        saveAIConfig(nextCfg);
        resolve(account);
      }
    )
      .then((fn) => {
        unlisten = fn;
        return invoke('start_google_gemini_oauth_desktop', {
          clientId,
          scopes: null,
        });
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          unlisten?.();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
  });
}

export function isProviderConfigured(
  provider: AIProviderType,
  cfg: AIProviderConfig = loadAIConfig()
): boolean {
  if (provider === 'openai') {
    return Boolean(cfg.chatgptApiKey.trim());
  }
  if (provider === 'meta_muse') {
    return Boolean(cfg.museApiKey.trim() && cfg.museBaseUrl.trim());
  }
  if (provider === 'claude') {
    return Boolean(cfg.claudeApiKey.trim());
  }
  if (provider === 'openai_compatible') {
    if (isLocalEndpointUrl(cfg.openaiBaseUrl)) {
      return Boolean(cfg.openaiModel.trim());
    }
    return Boolean(cfg.openaiApiKey.trim() && cfg.openaiBaseUrl.trim());
  }
  if (cfg.geminiAuthMode === 'oauth') {
    return Boolean(getStoredGeminiAccount());
  }
  return Boolean(cfg.geminiApiKey.trim());
}

export function isAIConfigured(cfg: AIProviderConfig = loadAIConfig()): boolean {
  return isProviderConfigured(cfg.provider, cfg);
}

export async function autoActivateLocalAIIfUnconfigured(): Promise<{
  activated: boolean;
  health: OllamaHealthInfo;
  model?: string;
}> {
  const cfg = loadAIConfig();
  const health = await detectLocalOllama(
    isLocalEndpointUrl(cfg.openaiBaseUrl) ? cfg.openaiBaseUrl : undefined
  );
  if (!health.running || health.models.length === 0) {
    return { activated: false, health };
  }

  const hasCloudConfigured =
    isProviderConfigured('gemini', cfg) ||
    isProviderConfigured('openai', cfg) ||
    isProviderConfigured('meta_muse', cfg) ||
    isProviderConfigured('claude', cfg) ||
    (cfg.provider === 'openai_compatible' &&
      !isLocalEndpointUrl(cfg.openaiBaseUrl) &&
      Boolean(cfg.openaiApiKey.trim()));

  if (hasCloudConfigured) {
    return { activated: false, health };
  }

  const bestModel =
    isLocalEndpointUrl(cfg.openaiBaseUrl) && health.models.includes(cfg.openaiModel)
      ? cfg.openaiModel
      : pickBestLocalModel(health.models);

  const alreadyUsingSameLocal =
    cfg.provider === 'openai_compatible' &&
    isLocalEndpointUrl(cfg.openaiBaseUrl) &&
    cfg.openaiModel === bestModel;

  if (!alreadyUsingSameLocal) {
    saveAIConfig({
      ...cfg,
      provider: 'openai_compatible',
      openaiBaseUrl: DEFAULT_OLLAMA_V1_URL,
      openaiApiKey: cfg.openaiApiKey.trim() || 'ollama',
      openaiModel: bestModel,
    });
  }
  return { activated: true, health, model: bestModel };
}

export type GeminiCredentials =
  | { mode: 'api_key'; apiKey: string; model: string }
  | { mode: 'oauth'; accessToken: string; projectId?: string; model: string };

export function getGeminiCredentials(cfg: AIProviderConfig = loadAIConfig()): GeminiCredentials {
  if (cfg.geminiAuthMode === 'oauth') {
    const acct = getStoredGeminiAccount();
    if (!acct) {
      throw new Error(
        'Phiên đăng nhập Google Account cho Gemini đã hết hạn hoặc chưa kết nối. Vui lòng đăng nhập lại trong AI Settings.'
      );
    }
    return {
      mode: 'oauth',
      accessToken: acct.accessToken,
      projectId: cfg.geminiProjectId.trim() || undefined,
      model: cfg.geminiModel,
    };
  }
  const apiKey = cfg.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error(
      'Vui lòng nhập Gemini API Key hoặc đăng nhập Google Account trong AI Settings trước khi dùng AI Analyst / Deep Research.'
    );
  }
  return {
    mode: 'api_key',
    apiKey,
    model: cfg.geminiModel,
  };
}

export function getAIStatusLabel(cfg: AIProviderConfig = loadAIConfig()): {
  configured: boolean;
  label: string;
} {
  if (cfg.provider === 'openai') {
    const ok = Boolean(cfg.chatgptApiKey.trim());
    return {
      configured: ok,
      label: ok ? `ChatGPT (${cfg.chatgptModel})` : 'ChatGPT · Thiếu API Key',
    };
  }
  if (cfg.provider === 'meta_muse') {
    const ok = Boolean(cfg.museApiKey.trim() && cfg.museBaseUrl.trim());
    return {
      configured: ok,
      label: ok ? `Muse AI (${cfg.museModel})` : 'Muse AI · Thiếu API Key',
    };
  }
  if (cfg.provider === 'claude') {
    const ok = Boolean(cfg.claudeApiKey.trim());
    return {
      configured: ok,
      label: ok ? `Claude (${cfg.claudeModel})` : 'Claude · Thiếu API Key',
    };
  }
  if (cfg.provider === 'openai_compatible') {
    if (isLocalEndpointUrl(cfg.openaiBaseUrl)) {
      return {
        configured: Boolean(cfg.openaiModel.trim()),
        label: `AI Nội bộ (${cfg.openaiModel || 'gemma4:e4b'})`,
      };
    }
    const ok = Boolean(cfg.openaiApiKey.trim());
    return {
      configured: ok,
      label: ok ? `Custom AI (${cfg.openaiModel})` : 'AI chưa cấu hình',
    };
  }
  if (cfg.geminiAuthMode === 'oauth') {
    const acct = getStoredGeminiAccount();
    return {
      configured: Boolean(acct),
      label: acct
        ? `Gemini · ${acct.email || 'Google Account'}`
        : 'Gemini · Chưa đăng nhập',
    };
  }
  const ok = Boolean(cfg.geminiApiKey.trim());
  return {
    configured: ok,
    label: ok ? `Gemini (${cfg.geminiModel})` : 'Gemini · Thiếu API Key',
  };
}

export function stripDataUrlPrefix(dataUrlOrBase64: string): {
  base64: string;
  mimeType: string;
} {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrlOrBase64.trim());
  if (match) {
    return { mimeType: match[1], base64: match[2] };
  }
  return { mimeType: 'image/jpeg', base64: dataUrlOrBase64.trim() };
}

export async function downscaleDataUrlForAI(
  dataUrl: string,
  maxDim = 1024,
  quality = 0.8
): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const longest = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = longest > maxDim ? maxDim / longest : 1;
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(stripDataUrlPrefix(dataUrl));
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const outUrl = canvas.toDataURL('image/jpeg', quality);
      resolve(stripDataUrlPrefix(outUrl));
    };
    img.onerror = () => reject(new Error('Failed to decode image for AI analysis'));
    img.src = dataUrl;
  });
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  const firstObj = candidate.indexOf('{');
  const firstArr = candidate.indexOf('[');
  if (firstObj === -1 && firstArr === -1) return candidate;

  const useArray = firstArr !== -1 && (firstObj === -1 || firstArr < firstObj);
  const openChar = useArray ? '[' : '{';
  const closeChar = useArray ? ']' : '}';
  const start = candidate.indexOf(openChar);
  const end = candidate.lastIndexOf(closeChar);
  if (start >= 0 && end > start) {
    return candidate.slice(start, end + 1);
  }
  return candidate;
}

function mapPartsToGeminiInteractions(parts: AIInputPart[]) {
  return parts.map((p) => {
    if (p.type === 'text') {
      return { type: 'text' as const, text: p.text };
    }
    if (p.type === 'image') {
      return {
        type: 'image' as const,
        data: p.base64,
        mime_type: p.mimeType,
      };
    }
    return {
      type: 'document' as const,
      data: p.base64,
      mime_type: p.mimeType,
    };
  });
}

function mapPartsToGeminiGenerateContent(parts: AIInputPart[]) {
  return parts.map((p) => {
    if (p.type === 'text') {
      return { text: p.text };
    }
    return {
      inlineData: {
        mimeType: p.mimeType,
        data: p.base64,
      },
    };
  });
}

function sanitizeSchemaForGenerateContent(schema: Record<string, unknown>): Record<string, unknown> {
  // generateContent responseSchema supports a subset of JSON Schema (no additionalProperties)
  const clone: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    if (Array.isArray(v)) {
      clone[k] = v.map((item) =>
        item && typeof item === 'object'
          ? sanitizeSchemaForGenerateContent(item as Record<string, unknown>)
          : item
      );
    } else if (v && typeof v === 'object') {
      clone[k] = sanitizeSchemaForGenerateContent(v as Record<string, unknown>);
    } else {
      clone[k] = v;
    }
  }
  return clone;
}

async function invokeGeminiApiKey(
  cfg: AIProviderConfig,
  systemPrompt: string,
  parts: AIInputPart[],
  jsonSchema: Record<string, unknown>,
  temperature: number
): Promise<string> {
  const apiKey = cfg.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('Vui lòng nhập Gemini API Key hoặc đăng nhập tài khoản Google trong AI Settings.');
  }

  const ai = new GoogleGenAI({ apiKey });
  try {
    const interaction = await ai.interactions.create({
      model: cfg.geminiModel,
      system_instruction: systemPrompt,
      input: mapPartsToGeminiInteractions(parts),
      store: false,
      generation_config: {
        temperature,
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: jsonSchema,
      },
    });
    if (interaction.output_text) {
      return interaction.output_text;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Fallback to generateContent REST if interactions endpoint rejects a model/proxy
    if (
      msg.includes('404') ||
      msg.includes('not found') ||
      msg.includes('not supported') ||
      msg.includes('400')
    ) {
      return invokeGeminiGenerateContentRest(
        { apiKey },
        cfg.geminiModel,
        systemPrompt,
        parts,
        jsonSchema,
        temperature
      );
    }
    throw err;
  }

  return invokeGeminiGenerateContentRest(
    { apiKey },
    cfg.geminiModel,
    systemPrompt,
    parts,
    jsonSchema,
    temperature
  );
}

async function invokeGeminiOAuth(
  cfg: AIProviderConfig,
  systemPrompt: string,
  parts: AIInputPart[],
  jsonSchema: Record<string, unknown>,
  temperature: number
): Promise<string> {
  const acct = getStoredGeminiAccount();
  if (!acct) {
    throw new Error(
      'Phiên đăng nhập Google Account cho Gemini đã hết hạn hoặc chưa kết nối. Vui lòng đăng nhập lại trong AI Settings.'
    );
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${acct.accessToken}`,
  };
  if (cfg.geminiProjectId.trim()) {
    headers['x-goog-user-project'] = cfg.geminiProjectId.trim();
  }

  const body = {
    model: cfg.geminiModel,
    system_instruction: systemPrompt,
    input: mapPartsToGeminiInteractions(parts),
    store: false,
    generation_config: {
      temperature,
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: jsonSchema,
    },
  };

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (res.status === 401) {
    signOutGeminiAccount();
    throw new Error('Token Google Account đã hết hạn (401). Vui lòng đăng nhập lại.');
  }

  if (res.ok) {
    const data = (await res.json()) as {
      outputs?: Array<{ type?: string; text?: string }>;
      output_text?: string;
    };
    if (data.output_text) return data.output_text;
    const textParts = (data.outputs || [])
      .filter((o) => typeof o.text === 'string')
      .map((o) => o.text as string)
      .join('');
    if (textParts) return textParts;
  }

  if (res.status === 404 || res.status === 400) {
    return invokeGeminiGenerateContentRest(
      { bearerToken: acct.accessToken, projectId: cfg.geminiProjectId.trim() || undefined },
      cfg.geminiModel,
      systemPrompt,
      parts,
      jsonSchema,
      temperature
    );
  }

  const errText = await res.text().catch(() => '');
  if (res.status === 403) {
    throw new Error(
      `Tài khoản Google chưa bật quyền Generative Language API trên OAuth project (403). Bạn có thể nhập GCP Project ID trong Advanced hoặc chuyển sang chế độ Gemini API Key. Chi tiết: ${errText.slice(0, 220)}`
    );
  }
  throw new Error(`Gemini OAuth API ${res.status}: ${errText || res.statusText}`);
}

async function invokeGeminiGenerateContentRest(
  auth: { apiKey?: string; bearerToken?: string; projectId?: string },
  model: string,
  systemPrompt: string,
  parts: AIInputPart[],
  jsonSchema: Record<string, unknown>,
  temperature: number
): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  if (auth.apiKey) {
    url += `?key=${encodeURIComponent(auth.apiKey)}`;
  } else if (auth.bearerToken) {
    headers['Authorization'] = `Bearer ${auth.bearerToken}`;
    if (auth.projectId) {
      headers['x-goog-user-project'] = auth.projectId;
    }
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: mapPartsToGeminiGenerateContent(parts) }],
      generationConfig: {
        temperature,
        responseMimeType: 'application/json',
        responseSchema: sanitizeSchemaForGenerateContent(jsonSchema),
      },
    }),
  });

  if (res.status === 401 && auth.bearerToken) {
    signOutGeminiAccount();
    throw new Error('Token Google Account đã hết hạn (401). Vui lòng đăng nhập lại.');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (res.status === 403 && auth.bearerToken) {
      throw new Error(
        `Google OAuth bị từ chối (403). Vui lòng bật Generative Language API trên project hoặc dùng Gemini API Key. ${text.slice(0, 180)}`
      );
    }
    throw new Error(`Gemini API ${res.status}: ${text || res.statusText}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const out =
    data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || '';
  if (!out) {
    throw new Error('Gemini returned an empty response.');
  }
  return out;
}

interface OpenAICompatibleTarget {
  baseUrl: string;
  apiKey: string;
  model: string;
  label: string;
}

function resolveOpenAICompatibleTarget(
  cfg: AIProviderConfig,
  provider: AIProviderType = cfg.provider
): OpenAICompatibleTarget {
  if (provider === 'openai') {
    return {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: cfg.chatgptApiKey.trim(),
      model: cfg.chatgptModel.trim() || 'gpt-4o-mini',
      label: 'ChatGPT (OpenAI)',
    };
  }
  if (provider === 'meta_muse') {
    return {
      baseUrl: (cfg.museBaseUrl.trim() || 'https://api.meta.ai/v1').replace(/\/+$/, ''),
      apiKey: cfg.museApiKey.trim(),
      model: cfg.museModel.trim() || 'meta/muse-spark-1.1',
      label: 'Meta Muse AI',
    };
  }
  return {
    baseUrl: cfg.openaiBaseUrl.trim().replace(/\/+$/, ''),
    apiKey: cfg.openaiApiKey.trim(),
    model: cfg.openaiModel.trim(),
    label: 'OpenAI-Compatible',
  };
}

function isReasoningModelWithoutTemperature(model: string): boolean {
  return /^(o1|o3|o4)(?:$|[-_])/i.test(model.trim());
}

function providerDisplayName(provider: AIProviderType): string {
  switch (provider) {
    case 'openai':
      return 'ChatGPT (OpenAI)';
    case 'meta_muse':
      return 'Meta Muse AI';
    case 'claude':
      return 'Claude (Anthropic)';
    case 'gemini':
      return 'Gemini';
    default:
      return 'OpenAI-Compatible';
  }
}

function activeModelForProvider(cfg: AIProviderConfig, provider: AIProviderType = cfg.provider): string {
  switch (provider) {
    case 'openai':
      return cfg.chatgptModel.trim() || 'gpt-4o-mini';
    case 'meta_muse':
      return cfg.museModel.trim() || 'meta/muse-spark-1.1';
    case 'claude':
      return cfg.claudeModel.trim() || 'claude-sonnet-4-20250514';
    case 'gemini':
      return cfg.geminiModel;
    default:
      return cfg.openaiModel;
  }
}

function mapPartsToAnthropicContent(parts: AIInputPart[]): Array<Record<string, unknown>> {
  return parts.map((p) => {
    if (p.type === 'text') {
      return { type: 'text', text: p.text };
    }
    if (p.type === 'image') {
      return {
        type: 'image',
        source: {
          type: 'base64',
          media_type: p.mimeType || 'image/jpeg',
          data: p.base64,
        },
      };
    }
    if (p.mimeType === 'application/pdf') {
      return {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: p.base64,
        },
      };
    }
    return {
      type: 'text',
      text: `[Tài liệu đính kèm (${p.mimeType}) — Claude chỉ đọc trực tiếp PDF nhị phân; hãy dựa vào văn bản trích xuất nếu có.]`,
    };
  });
}

function mapPartsToOpenAIContent(parts: AIInputPart[]): Array<Record<string, unknown>> {
  return parts.map((p) => {
    if (p.type === 'text') {
      return { type: 'text', text: p.text };
    }
    if (p.type === 'image') {
      return {
        type: 'image_url',
        image_url: { url: `data:${p.mimeType};base64,${p.base64}`, detail: 'high' },
      };
    }
    return {
      type: 'text',
      text: `[Attached binary document (${p.mimeType}) — endpoint cannot inspect raw PDF binaries directly; rely on extracted text if provided.]`,
    };
  });
}

async function invokeAnthropicClaude(opts: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AIInputPart[] }>;
  temperature?: number;
  maxTokens?: number;
}): Promise<string> {
  const apiKey = opts.apiKey.trim();
  if (!apiKey) {
    throw new Error(
      'Vui lòng nhập Anthropic API Key cho Claude trong AI Settings trước khi phân tích.'
    );
  }

  const mappedMessages = opts.messages.map((m) => ({
    role: m.role,
    content:
      typeof m.content === 'string'
        ? [{ type: 'text', text: m.content }]
        : mapPartsToAnthropicContent(m.content),
  }));

  const body: Record<string, unknown> = {
    model: opts.model.trim() || 'claude-sonnet-4-20250514',
    max_tokens: opts.maxTokens ?? 4096,
    system: opts.systemPrompt,
    messages: mappedMessages,
  };
  if (typeof opts.temperature === 'number') {
    body.temperature = opts.temperature;
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Claude (Anthropic) từ chối API Key (${res.status}). Hãy kiểm tra lại key tại console.anthropic.com. Chi tiết: ${errText.slice(0, 220)}`
      );
    }
    throw new Error(`Claude API ${res.status}: ${errText || res.statusText}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = (data.content || [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text || '')
    .join('')
    .trim();
  if (!text) {
    throw new Error('Claude (Anthropic) returned an empty response.');
  }
  return text;
}

async function invokeOpenAICompatible(
  cfg: AIProviderConfig,
  systemPrompt: string,
  parts: AIInputPart[],
  jsonSchema: Record<string, unknown>,
  temperature: number,
  providerOverride?: AIProviderType
): Promise<string> {
  const target = resolveOpenAICompatibleTarget(cfg, providerOverride || cfg.provider);
  const baseUrl = target.baseUrl;
  const isLocal = isLocalEndpointUrl(baseUrl);
  const apiKey = target.apiKey || (isLocal ? 'ollama' : '');
  if (!baseUrl || !apiKey) {
    throw new Error(
      `Vui lòng nhập API Key cho ${target.label} trong AI Settings trước khi sử dụng.`
    );
  }

  const contentParts = mapPartsToOpenAIContent(parts);

  if (isLocal) {
    const schemaInstruction = `\n\nSTRICT JSON SCHEMA REQUIREMENT:\nReturn ONLY a single valid JSON object matching this exact JSON Schema (use exact property names and nesting; every string field must be a JSON string, never a raw number):\n${JSON.stringify(jsonSchema)}`;
    const messages = [
      { role: 'system' as const, content: `${systemPrompt}${schemaInstruction}` },
      { role: 'user' as const, content: contentParts },
    ];
    try {
      const res = await callLocalOllamaChat({
        baseUrl,
        model: target.model,
        messages,
        temperature,
        responseFormat: {
          type: 'json_schema',
          json_schema: {
            name: 'notesync_structured_output',
            strict: false,
            schema: jsonSchema,
          },
        },
      });
      return res.content;
    } catch {
      try {
        const res = await callLocalOllamaChat({
          baseUrl,
          model: target.model,
          messages,
          temperature,
          responseFormat: { type: 'json_object' },
        });
        return res.content;
      } catch {
        const fallback = await callLocalOllamaChat({
          baseUrl,
          model: target.model,
          messages,
          temperature,
        });
        return fallback.content;
      }
    }
  }

  const url = `${baseUrl}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };

  const payload: Record<string, unknown> = {
    model: target.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: contentParts },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'notesync_structured_output',
        strict: false,
        schema: jsonSchema,
      },
    },
  };
  if (!isReasoningModelWithoutTemperature(target.model)) {
    payload.temperature = temperature;
  }

  let res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  if (res.status === 400) {
    // Fallback to json_object without temperature if provider/model rejects json_schema or temperature
    const fallbackPayload: Record<string, unknown> = {
      model: target.model,
      messages: payload.messages,
      response_format: { type: 'json_object' },
    };
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(fallbackPayload),
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `${target.label} từ chối API Key (${res.status}). Hãy kiểm tra lại key trong AI Settings. Chi tiết: ${errText.slice(0, 220)}`
      );
    }
    throw new Error(`${target.label} API ${res.status}: ${errText || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new Error(`${target.label} returned an empty response.`);
  }
  return content;
}

export async function callChatAI(opts: {
  providerOverride?: 'openai' | 'meta_muse' | 'claude' | 'openai_compatible';
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AIInputPart[] }>;
  temperature?: number;
  maxTokens?: number;
  configOverride?: AIProviderConfig;
}): Promise<{ text: string; modelUsed: string; providerUsed: AIProviderType }> {
  const cfg = opts.configOverride || loadAIConfig();
  const providerUsed: AIProviderType = opts.providerOverride || cfg.provider;
  const temperature = opts.temperature ?? 0.25;

  if (providerUsed === 'claude') {
    const modelUsed = cfg.claudeModel.trim() || 'claude-sonnet-4-20250514';
    const text = await invokeAnthropicClaude({
      apiKey: cfg.claudeApiKey,
      model: modelUsed,
      systemPrompt: opts.systemPrompt,
      messages: opts.messages,
      temperature,
      maxTokens: opts.maxTokens ?? 4096,
    });
    return { text, modelUsed, providerUsed };
  }

  const target = resolveOpenAICompatibleTarget(cfg, providerUsed);
  const isLocal = isLocalEndpointUrl(target.baseUrl);
  const apiKey = target.apiKey || (isLocal ? 'ollama' : '');
  if (!target.baseUrl || !apiKey) {
    throw new Error(
      `Vui lòng nhập API Key cho ${target.label} trong AI Settings trước khi phân tích.`
    );
  }

  const apiMessages = [
    { role: 'system', content: opts.systemPrompt },
    ...opts.messages.map((m) => ({
      role: m.role,
      content: typeof m.content === 'string' ? m.content : mapPartsToOpenAIContent(m.content),
    })),
  ];

  const payload: Record<string, unknown> = {
    model: target.model,
    messages: apiMessages,
  };
  if (typeof opts.maxTokens === 'number') {
    if (isReasoningModelWithoutTemperature(target.model)) {
      payload.max_completion_tokens = opts.maxTokens;
    } else {
      payload.max_tokens = opts.maxTokens;
    }
  }
  if (!isReasoningModelWithoutTemperature(target.model)) {
    payload.temperature = temperature;
  }

  let res = await fetch(`${target.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (res.status === 400 && payload.temperature !== undefined) {
    const retryPayload = { ...payload };
    delete retryPayload.temperature;
    res = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(retryPayload),
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `${target.label} từ chối API Key (${res.status}). Hãy kiểm tra lại key trong AI Settings. Chi tiết: ${errText.slice(0, 220)}`
      );
    }
    throw new Error(`${target.label} API ${res.status}: ${errText || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim() || '';
  if (!text) {
    throw new Error(`${target.label} returned an empty response.`);
  }
  return { text, modelUsed: target.model, providerUsed };
}

let lastResponderModel = '';

export async function callStructuredAI<T>(opts: {
  systemPrompt: string;
  parts: AIInputPart[];
  jsonSchema: Record<string, unknown>;
  zodSchema: z.ZodType<T>;
  temperature?: number;
  maxRetries?: number;
  configOverride?: AIProviderConfig;
}): Promise<T> {
  const cfg = opts.configOverride || loadAIConfig();
  const temperature = opts.temperature ?? 0.2;
  const maxSchemaRetries = opts.maxRetries ?? 2;

  const modelsToTry =
    cfg.provider === 'gemini'
      ? [
          cfg.geminiModel,
          ...GEMINI_FALLBACK_MODELS.filter((m) => m !== cfg.geminiModel).slice(0, 3),
        ]
      : [activeModelForProvider(cfg)];

  let lastError: Error | null = null;
  let sawCapacityError = false;

  for (const modelName of modelsToTry) {
    const modelCfg: AIProviderConfig =
      cfg.provider === 'gemini'
        ? { ...cfg, geminiModel: modelName }
        : cfg.provider === 'openai'
          ? { ...cfg, chatgptModel: modelName }
          : cfg.provider === 'meta_muse'
            ? { ...cfg, museModel: modelName }
            : cfg.provider === 'claude'
              ? { ...cfg, claudeModel: modelName }
              : { ...cfg, openaiModel: modelName };

    let currentParts = [...opts.parts];
    let schemaAttempts = 0;
    let transientAttempts = 0;
    const maxTransientAttempts = 2;

    while (schemaAttempts <= maxSchemaRetries) {
      try {
        let rawText: string;
        if (modelCfg.provider === 'claude') {
          const schemaSystem = `${opts.systemPrompt}\n\nSTRICT JSON SCHEMA REQUIREMENT:\nReturn ONLY a single valid JSON object (no markdown fences or commentary) matching this exact JSON Schema:\n${JSON.stringify(opts.jsonSchema)}`;
          rawText = await invokeAnthropicClaude({
            apiKey: modelCfg.claudeApiKey,
            model: modelCfg.claudeModel,
            systemPrompt: schemaSystem,
            messages: [{ role: 'user', content: currentParts }],
            temperature,
            maxTokens: 4096,
          });
        } else if (
          modelCfg.provider === 'openai' ||
          modelCfg.provider === 'meta_muse' ||
          modelCfg.provider === 'openai_compatible'
        ) {
          rawText = await invokeOpenAICompatible(
            modelCfg,
            opts.systemPrompt,
            currentParts,
            opts.jsonSchema,
            temperature,
            modelCfg.provider
          );
        } else if (modelCfg.geminiAuthMode === 'oauth') {
          rawText = await invokeGeminiOAuth(
            modelCfg,
            opts.systemPrompt,
            currentParts,
            opts.jsonSchema,
            temperature
          );
        } else {
          rawText = await invokeGeminiApiKey(
            modelCfg,
            opts.systemPrompt,
            currentParts,
            opts.jsonSchema,
            temperature
          );
        }

        const jsonText = extractJsonText(rawText);
        const parsedJson = JSON.parse(jsonText) as unknown;
        const validated = opts.zodSchema.safeParse(parsedJson);
        if (validated.success) {
          lastResponderModel = modelName;
          return validated.data;
        }

        const issueMsg = validated.error.issues
          .slice(0, 6)
          .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
          .join('; ');
        lastError = new Error(`Schema validation failed (${modelName}): ${issueMsg}`);

        schemaAttempts++;
        if (schemaAttempts <= maxSchemaRetries) {
          currentParts = [
            ...opts.parts,
            {
              type: 'text',
              text: `\n[SYSTEM REPAIR NOTE]: Your previous JSON output failed validation (${issueMsg}). Return ONLY a valid JSON object matching this exact schema (all string values must be quoted JSON strings, not bare numbers; keep exact nested object structure):\n${JSON.stringify(opts.jsonSchema)}`,
            },
          ];
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const msg = lastError.message;

        if (isFatalAuthOrConfigError(msg)) {
          throw lastError;
        }

        if (isBillingOrQuotaError(msg)) {
          const providerName = providerDisplayName(modelCfg.provider);
          throw new Error(
            `Tài khoản ${providerName} đã hết hạn mức / credit API (không phải lỗi quá tải tạm thời). Lưu ý: gói ChatGPT Plus/Pro hay Claude Pro trên web tách biệt với API Credits. Hãy nạp credit tại billing của nhà cung cấp hoặc dùng Google Gemini API Key (có Free Tier). Chi tiết: ${msg}`
          );
        }

        if (isTransientCapacityError(msg)) {
          sawCapacityError = true;
          if (transientAttempts < maxTransientAttempts) {
            const delayMs = transientAttempts === 0 ? 1200 : 2500;
            transientAttempts++;
            await sleep(delayMs);
            continue; // Retry same model without polluting currentParts
          }
          // Exhausted transient retries on this model -> advance to next fallback model
          break;
        }

        if (isModelNotFoundError(msg)) {
          // Model unavailable -> advance immediately to next fallback model
          break;
        }

        schemaAttempts++;
        if (schemaAttempts <= maxSchemaRetries) {
          currentParts = [
            ...opts.parts,
            {
              type: 'text',
              text: `\n[SYSTEM REPAIR NOTE]: Previous attempt failed (${msg}). Return ONLY valid JSON matching the schema.`,
            },
          ];
        }
      }
    }
  }

  if (sawCapacityError) {
    const providerLabel = providerDisplayName(cfg.provider);
    throw new Error(
      `Máy chủ ${providerLabel} đang quá tải tạm thời hoặc chạm giới hạn tốc độ (503/429). Vui lòng thử lại sau vài giây hoặc đổi model trong AI Settings. (${lastError?.message || ''})`
    );
  }

  throw lastError || new Error('AI structured generation failed.');
}

export async function testAIConnection(
  cfg: AIProviderConfig = loadAIConfig()
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const started = performance.now();
  const PingSchema = z.object({
    status: z.string(),
    modelAck: z.string().optional(),
  });
  try {
    const res = await callStructuredAI({
      configOverride: cfg,
      systemPrompt: 'Respond with JSON confirming connection health.',
      parts: [{ type: 'text', text: 'Return {"status": "ok", "modelAck": "ready"}.' }],
      jsonSchema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          modelAck: { type: 'string' },
        },
        required: ['status'],
      },
      zodSchema: PingSchema,
      maxRetries: 1,
    });
    const latencyMs = Math.round(performance.now() - started);
    const used = lastResponderModel || activeModelForProvider(cfg);
    const fallbackNote =
      cfg.provider === 'gemini' && used !== cfg.geminiModel
        ? ` (auto-fallback từ ${cfg.geminiModel} → ${used})`
        : ` (${used})`;
    return {
      ok: true,
      message: `Connected (${res.status})${fallbackNote} in ${latencyMs} ms`,
      latencyMs,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      latencyMs: Math.round(performance.now() - started),
    };
  }
}
