import {GoogleGenAI, ThinkingLevel} from '@google/genai';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'mistral'
  | 'github'
  | 'cerebras'
  | 'sambanova'
  | 'pollinations';

export interface ProviderConfig {
  id: ProviderId;
  name: string;
  endpoint: string;
  defaultModel: string;
  envVar: string | null;
  requiresKey: boolean;
  enabled: boolean;
  priority: number;
}

export interface CascadeAttempt {
  provider: ProviderId;
  model: string;
  ok: boolean;
  latencyMs: number;
  status?: number;
  error?: string;
}

const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: 'gemini',
    name: 'Google AI Studio (Gemini)',
    endpoint: 'sdk://@google/genai',
    defaultModel: 'gemini-4-hydrogen',
    envVar: 'GEMINI_API_KEY',
    requiresKey: true,
    enabled: true,
    priority: 1,
  },
  {
    id: 'pollinations',
    name: 'Pollinations AI (Keyless Open)',
    endpoint: 'https://text.pollinations.ai/openai',
    defaultModel: 'openai',
    envVar: null,
    requiresKey: false,
    enabled: true,
    priority: 2,
  },
  {
    id: 'groq',
    name: 'Groq Cloud',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'llama-3.3-70b-versatile',
    envVar: 'GROQ_API_KEY',
    requiresKey: true,
    enabled: true,
    priority: 3,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (:free)',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'openrouter/free',
    envVar: 'OPENROUTER_API_KEY',
    requiresKey: true,
    enabled: true,
    priority: 4,
  },
  {
    id: 'mistral',
    name: 'Mistral / Codestral',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    defaultModel: 'codestral-latest',
    envVar: 'MISTRAL_API_KEY',
    requiresKey: true,
    enabled: true,
    priority: 5,
  },
  {
    id: 'github',
    name: 'GitHub Models',
    endpoint: 'https://models.inference.ai.azure.com/chat/completions',
    defaultModel: 'gpt-4o-mini',
    envVar: 'GITHUB_MODELS_TOKEN',
    requiresKey: true,
    enabled: true,
    priority: 6,
  },
  {
    id: 'cerebras',
    name: 'Cerebras Cloud',
    endpoint: 'https://api.cerebras.ai/v1/chat/completions',
    defaultModel: 'llama-3.3-70b',
    envVar: 'CEREBRAS_API_KEY',
    requiresKey: true,
    enabled: true,
    priority: 7,
  },
  {
    id: 'sambanova',
    name: 'SambaNova Cloud',
    endpoint: 'https://api.sambanova.ai/v1/chat/completions',
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    envVar: 'SAMBANOVA_API_KEY',
    requiresKey: true,
    enabled: true,
    priority: 8,
  },
];

const providersState: ProviderConfig[] = DEFAULT_PROVIDERS.map((p) => ({...p}));

// Short-lived cache for verified Google OAuth tokens (token -> {email, expiresAt})
const googleTokenCache = new Map<string, {email: string; expiresAt: number}>();

export async function verifyGoogleOrEnvBearer(
  authHeader: string | undefined,
): Promise<{ok: boolean; email?: string}> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {ok: false};
  }
  const token = authHeader.slice(7).trim();
  if (!token) return {ok: false};

  const envToken = process.env.HUB_GATEWAY_TOKEN?.trim();
  if (envToken && token === envToken) {
    return {ok: true, email: 'secret-token'};
  }

  const cached = googleTokenCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    return {ok: true, email: cached.email};
  }

  try {
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`,
      {method: 'GET'},
    );
    if (!res.ok) return {ok: false};
    const info = (await res.json()) as {
      email?: string;
      email_verified?: string | boolean;
      expires_in?: string | number;
    };
    const verified = info.email_verified === true || info.email_verified === 'true';
    if (!info.email || !verified) return {ok: false};

    const ttlSec = Math.min(300, Math.max(30, Number(info.expires_in) || 60));
    googleTokenCache.set(token, {
      email: info.email,
      expiresAt: Date.now() + ttlSec * 1000,
    });
    return {ok: true, email: info.email};
  } catch {
    return {ok: false};
  }
}

function getProviderApiKey(provider: ProviderConfig): string | null {
  if (provider.id === 'gemini') {
    return process.env.GEMINI_API_KEY?.trim() || null;
  }
  if (provider.envVar && process.env[provider.envVar]?.trim()) {
    return process.env[provider.envVar]!.trim();
  }
  return null;
}

export function listProvidersPublic() {
  return [...providersState]
    .sort((a, b) => a.priority - b.priority)
    .map((p) => {
      const key = getProviderApiKey(p);
      const source = !p.requiresKey ? 'keyless' : key ? 'env' : 'missing';
      return {
        id: p.id,
        name: p.name,
        endpoint: p.endpoint,
        defaultModel: p.defaultModel,
        requiresKey: p.requiresKey,
        enabled: p.enabled,
        priority: p.priority,
        configured: !p.requiresKey || Boolean(key),
        keySource: source,
      };
    });
}

export function updateProviderConfig(
  id: ProviderId,
  updates: {enabled?: boolean; priority?: number; defaultModel?: string},
) {
  const provider = providersState.find((p) => p.id === id);
  if (!provider) {
    throw new Error(`Unknown provider: ${id}`);
  }
  if (typeof updates.enabled === 'boolean') {
    provider.enabled = updates.enabled;
  }
  if (typeof updates.priority === 'number' && Number.isFinite(updates.priority)) {
    provider.priority = Math.max(1, Math.min(99, Math.round(updates.priority)));
  }
  if (typeof updates.defaultModel === 'string' && updates.defaultModel.trim()) {
    provider.defaultModel = updates.defaultModel.trim().slice(0, 120);
  }
  return listProvidersPublic();
}

async function callGeminiProvider(
  apiKey: string,
  model: string,
  messages: ChatMessage[],
): Promise<{content: string; model: string}> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const validModel = model.startsWith('gemini-') ? model : 'gemini-4-hydrogen';
  const systemParts = messages.filter((m) => m.role === 'system').map((m) => m.content);
  const nonSystem = messages.filter((m) => m.role !== 'system');
  const contents = nonSystem.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{text: m.content}],
  }));

  const isGemini4Series =
    validModel === 'gemini-4-hydrogen' ||
    validModel === 'gemini-4-neon' ||
    validModel === 'gemini-4-argon' ||
    validModel === 'gemini-4-carbon';

  const response = await ai.models.generateContent({
    model: validModel,
    contents: contents.length > 0 ? contents : [{role: 'user', parts: [{text: 'Hello'}]}],
    config: {
      ...(systemParts.length > 0 ? {systemInstruction: systemParts.join('\n\n')} : {}),
      ...(isGemini4Series ? {thinkingConfig: {thinkingLevel: ThinkingLevel.LOW}} : {}),
    },
  });

  const text = (response.text || '').trim();
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }
  return {content: text, model: validModel};
}

async function callOpenAiCompatibleProvider(
  provider: ProviderConfig,
  apiKey: string | null,
  model: string,
  messages: ChatMessage[],
): Promise<{content: string; model: string}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    if (provider.id === 'openrouter') {
      headers['X-Title'] = 'AQTS Unified AI Hub';
    }

    const res = await fetch(provider.endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages,
        stream: false,
      }),
    });

    const raw = await res.text();
    let parsed: {
      choices?: {message?: {content?: string}}[];
      error?: {message?: string} | string;
      model?: string;
    } = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }

    if (!res.ok) {
      const errMsg =
        typeof parsed.error === 'string'
          ? parsed.error
          : parsed.error?.message || `HTTP ${res.status}`;
      const error = new Error(`${provider.name}: ${errMsg}`) as Error & {httpStatus?: number};
      error.httpStatus = res.status;
      throw error;
    }

    const content = parsed.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error(`${provider.name} returned empty completion.`);
    }
    return {content, model: parsed.model || model};
  } finally {
    clearTimeout(timer);
  }
}

export async function runCascadingChat(opts: {
  requestedModel?: string;
  messages: ChatMessage[];
  preferredProvider?: ProviderId;
}): Promise<{
  provider: ProviderId;
  providerName: string;
  model: string;
  content: string;
  latencyMs: number;
  attempts: CascadeAttempt[];
}> {
  const requested = (opts.requestedModel || 'cascade/auto').trim();
  const sorted = [...providersState]
    .filter((p) => p.enabled)
    .sort((a, b) => a.priority - b.priority);

  let candidates = sorted;
  let explicitModelOverride: string | null = null;

  if (opts.preferredProvider) {
    const first = sorted.find((p) => p.id === opts.preferredProvider);
    if (first) {
      candidates = [first, ...sorted.filter((p) => p.id !== opts.preferredProvider)];
    }
  } else if (requested && requested !== 'cascade/auto') {
    if (requested.startsWith('gemini-')) {
      const g = sorted.find((p) => p.id === 'gemini');
      if (g) {
        candidates = [g, ...sorted.filter((p) => p.id !== 'gemini')];
        explicitModelOverride = requested;
      }
    } else if (requested.includes('/')) {
      const [prefix, ...rest] = requested.split('/');
      const restModel = rest.join('/');
      const matched = sorted.find((p) => p.id === prefix || (prefix === 'github-models' && p.id === 'github'));
      if (matched) {
        candidates = [matched, ...sorted.filter((p) => p.id !== matched.id)];
        if (restModel) explicitModelOverride = prefix === 'openrouter' ? requested : restModel;
      }
    }
  }

  const attempts: CascadeAttempt[] = [];
  for (const provider of candidates) {
    const key = getProviderApiKey(provider);
    if (provider.requiresKey && !key) {
      continue;
    }

    const modelToUse =
      explicitModelOverride && provider.id === candidates[0]?.id
        ? explicitModelOverride
        : provider.defaultModel;

    const t0 = performance.now();
    try {
      const result =
        provider.id === 'gemini'
          ? await callGeminiProvider(key!, modelToUse, opts.messages)
          : await callOpenAiCompatibleProvider(provider, key, modelToUse, opts.messages);

      const latencyMs = Math.round(performance.now() - t0);
      attempts.push({
        provider: provider.id,
        model: result.model,
        ok: true,
        latencyMs,
        status: 200,
      });

      return {
        provider: provider.id,
        providerName: provider.name,
        model: result.model,
        content: result.content,
        latencyMs,
        attempts,
      };
    } catch (err) {
      const latencyMs = Math.round(performance.now() - t0);
      const httpStatus = (err as {httpStatus?: number})?.httpStatus;
      attempts.push({
        provider: provider.id,
        model: modelToUse,
        ok: false,
        latencyMs,
        status: httpStatus,
        error: err instanceof Error ? err.message : 'Provider call failed',
      });
    }
  }

  const lastError = attempts[attempts.length - 1]?.error || 'No enabled and configured AI providers available.';
  const error = new Error(lastError) as Error & {attempts?: CascadeAttempt[]};
  error.attempts = attempts;
  throw error;
}
