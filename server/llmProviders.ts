/**
 * Multi-provider LLM gateway for Papyr (server-side only).
 *
 * All prompts in server/gemini.ts are written in the @google/genai request shape
 * (contents/parts + config.systemInstruction + responseSchema). This module:
 *   - creates the Google client for Gemini (AI Studio key) or Vertex AI;
 *   - translates the same request into OpenAI Chat Completions, Anthropic Messages,
 *     or any OpenAI-compatible server (Ollama, LM Studio, vLLM, OpenRouter...);
 *   - offers a cheap connectivity/credential probe used by the settings screen.
 *
 * Credentials are resolved through credentialStore (env first, then the local file
 * written by the UI). Keys are never logged nor returned to the browser.
 */
import { GoogleGenAI } from '@google/genai';
import { getCredential, type CredentialName } from './credentialStore.ts';
import {
  AI_PROVIDER_IDS,
  getDefaultModel,
  isAIProviderId,
  normalizeStoredModelId,
  type AIProviderId,
} from '../src/data/aiModelCatalog.ts';

export { AI_PROVIDER_IDS, isAIProviderId, type AIProviderId };

export interface ProviderConfig {
  id: AIProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
  project: string;
  location: string;
}

export type CredentialOverrides = Partial<Record<CredentialName, string>>;

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';
const GENERATION_TIMEOUT_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 20_000;
const USER_AGENT = 'Papyr/1.0 (+https://github.com/drayonrichard/Papyr)';

export function getProviderDisplayName(id: AIProviderId): string {
  switch (id) {
    case 'gemini':
      return 'Gemini (Google AI Studio)';
    case 'vertex':
      return 'Gemini (Vertex AI)';
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Anthropic Claude';
    case 'openai_compatible':
      return 'Local / OpenAI-Compat (Ollama / LM Studio)';
    case 'none':
      return 'Modo sem IA (0 tokens)';
  }
}

export function isGoogleProvider(id: AIProviderId): boolean {
  return id === 'gemini' || id === 'vertex';
}

export function resolveProviderConfig(id: AIProviderId, overrides: CredentialOverrides = {}): ProviderConfig {
  const get = (name: CredentialName): string => {
    const o = overrides[name];
    return typeof o === 'string' && o.trim() ? o.trim() : getCredential(name);
  };
  switch (id) {
    case 'gemini':
      return {
        id,
        apiKey: get('GEMINI_API_KEY'),
        model: normalizeStoredModelId(get('GEMINI_MODEL')) || getDefaultModel('gemini'),
        baseUrl: '',
        project: '',
        location: '',
      };
    case 'vertex':
      return {
        id,
        apiKey: get('VERTEX_API_KEY'),
        model: normalizeStoredModelId(get('VERTEX_MODEL')) || getDefaultModel('vertex'),
        baseUrl: '',
        project: get('VERTEX_PROJECT'),
        location: get('VERTEX_LOCATION') || 'global',
      };
    case 'openai':
      return {
        id,
        apiKey: get('OPENAI_API_KEY'),
        model: normalizeStoredModelId(get('OPENAI_MODEL')) || getDefaultModel('openai'),
        baseUrl: get('OPENAI_BASE_URL') || DEFAULT_OPENAI_BASE_URL,
        project: '',
        location: '',
      };
    case 'anthropic':
      return {
        id,
        apiKey: get('ANTHROPIC_API_KEY'),
        model: normalizeStoredModelId(get('ANTHROPIC_MODEL')) || getDefaultModel('anthropic'),
        baseUrl: get('ANTHROPIC_BASE_URL') || DEFAULT_ANTHROPIC_BASE_URL,
        project: '',
        location: '',
      };
    case 'openai_compatible':
      return {
        id,
        apiKey: get('OPENAI_COMPAT_API_KEY'),
        model: get('OPENAI_COMPAT_MODEL'),
        baseUrl: get('OPENAI_COMPAT_BASE_URL'),
        project: '',
        location: '',
      };
    case 'none':
      return {
        id,
        apiKey: '',
        model: '',
        baseUrl: '',
        project: '',
        location: '',
      };
  }
}

/** Lists which required fields are still missing for a provider. */
export function getMissingFields(cfg: ProviderConfig): string[] {
  const missing: string[] = [];
  switch (cfg.id) {
    case 'gemini':
      if (!cfg.apiKey) missing.push('GEMINI_API_KEY');
      break;
    case 'vertex':
      if (!cfg.apiKey && !cfg.project) missing.push('VERTEX_API_KEY ou VERTEX_PROJECT');
      break;
    case 'openai':
      if (!cfg.apiKey) missing.push('OPENAI_API_KEY');
      break;
    case 'anthropic':
      if (!cfg.apiKey) missing.push('ANTHROPIC_API_KEY');
      break;
    case 'openai_compatible':
      if (!cfg.baseUrl) missing.push('OPENAI_COMPAT_BASE_URL');
      if (!cfg.model) missing.push('OPENAI_COMPAT_MODEL');
      break;
    case 'none':
      break;
  }
  return missing;
}

export function isProviderConfigured(cfg: ProviderConfig): boolean {
  if (cfg.id === 'none') return true;
  return getMissingFields(cfg).length === 0;
}

export function isAIEnabled(cfg: ProviderConfig = getActiveProviderConfig()): boolean {
  if (cfg.id === 'none') return false;
  return isProviderConfigured(cfg);
}

/**
 * Returns true if the provider supports binary `application/pdf` input in multimodal prompts.
 * Local OpenAI-compatible servers (Ollama / LM Studio) do not support `type: 'file'` PDF blocks.
 */
export function providerSupportsPdfInput(id: AIProviderId): boolean {
  return id === 'gemini' || id === 'vertex' || id === 'anthropic' || id === 'openai';
}

export function getActiveProviderId(): AIProviderId {
  const raw = getCredential('AI_PROVIDER').toLowerCase();
  return isAIProviderId(raw) ? raw : 'gemini';
}

export function getActiveProviderConfig(): ProviderConfig {
  return resolveProviderConfig(getActiveProviderId());
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly provider: AIProviderId;

  constructor(provider: AIProviderId, status: number, detail: string) {
    super(`${getProviderDisplayName(provider)}: HTTP ${status}${detail ? ` — ${detail}` : ''}`);
    this.name = 'ProviderHttpError';
    this.status = status;
    this.provider = provider;
  }
}

/** Removes any occurrence of the secret from upstream error text and truncates it. */
export function sanitizeUpstreamDetail(detail: string, secrets: string[]): string {
  let out = String(detail || '');
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('***');
  }
  out = out.replace(/([?&]key=)[^&\s"']+/gi, '$1***');
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > 300 ? `${out.slice(0, 300)}…` : out;
}

function joinUrl(base: string, suffix: string): string {
  return `${base.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const externalSignal = init.signal;
  if (externalSignal?.aborted) {
    throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
  }
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
      }
      throw new Error('deadline exceeded: o provedor de IA não respondeu dentro do tempo limite.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

async function readErrorDetail(res: Response, secrets: string[]): Promise<string> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    return '';
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const err = parsed.error as Record<string, unknown> | string | undefined;
    const msg =
      typeof err === 'string'
        ? err
        : typeof err?.message === 'string'
        ? err.message
        : typeof parsed.message === 'string'
        ? parsed.message
        : text;
    return sanitizeUpstreamDetail(msg, secrets);
  } catch {
    return sanitizeUpstreamDetail(text, secrets);
  }
}

// ---------------------------------------------------------------------------
// Google (AI Studio / Vertex)
// ---------------------------------------------------------------------------

export function createGoogleGenAIClient(cfg: ProviderConfig): GoogleGenAI {
  const httpOptions = { headers: { 'User-Agent': USER_AGENT } };
  if (cfg.id === 'gemini') {
    if (!cfg.apiKey) {
      throw new Error(
        'Chave da API Gemini não configurada. Abra "Backup & Configurações › Provedor de IA" e informe sua chave.'
      );
    }
    return new GoogleGenAI({ apiKey: cfg.apiKey, httpOptions });
  }
  if (cfg.id === 'vertex') {
    if (cfg.apiKey) {
      // Vertex AI express mode: API key only (project/location must not be sent together).
      return new GoogleGenAI({ vertexai: true, apiKey: cfg.apiKey, httpOptions });
    }
    if (!cfg.project) {
      throw new Error('Vertex AI requer uma chave (modo express) ou o ID do projeto Google Cloud.');
    }
    // Uses Application Default Credentials (gcloud auth application-default login
    // or GOOGLE_APPLICATION_CREDENTIALS pointing to a service account file).
    return new GoogleGenAI({ vertexai: true, project: cfg.project, location: cfg.location, httpOptions });
  }
  throw new Error(`Provedor ${cfg.id} não usa o SDK do Google.`);
}

// ---------------------------------------------------------------------------
// Request translation (Gemini shape -> neutral)
// ---------------------------------------------------------------------------

interface NeutralPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

export interface NeutralRequest {
  system: string;
  parts: NeutralPart[];
  jsonSchema: Record<string, unknown> | null;
  wantsJson: boolean;
}

function collectParts(value: unknown): NeutralPart[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') return value ? [{ text: value }] : [];
  if (Array.isArray(value)) return value.flatMap(collectParts);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.parts)) return obj.parts.flatMap(collectParts);
    if (typeof obj.text === 'string') return obj.text ? [{ text: obj.text }] : [];
    const inline = obj.inlineData as Record<string, unknown> | undefined;
    if (inline && typeof inline.data === 'string') {
      return [{ inlineData: { mimeType: String(inline.mimeType || 'application/octet-stream'), data: inline.data } }];
    }
  }
  return [];
}

/** Converts a Gemini `Schema` (Type.OBJECT, nullable, ...) into standard JSON Schema. */
export function geminiSchemaToJsonSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return {};
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const rawType = typeof src.type === 'string' ? src.type.toLowerCase() : '';
  if (rawType && rawType !== 'type_unspecified') {
    out.type = src.nullable === true ? [rawType, 'null'] : rawType;
  }
  if (typeof src.description === 'string') out.description = src.description;
  if (Array.isArray(src.enum)) out.enum = [...src.enum];
  if (src.properties && typeof src.properties === 'object') {
    const props: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(src.properties as Record<string, unknown>)) {
      props[key] = geminiSchemaToJsonSchema(val);
    }
    out.properties = props;
  }
  if (Array.isArray(src.required)) out.required = [...src.required];
  if (src.items) out.items = geminiSchemaToJsonSchema(src.items);
  if (Array.isArray(src.anyOf)) out.anyOf = src.anyOf.map(geminiSchemaToJsonSchema);
  for (const numeric of ['minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength'] as const) {
    if (src[numeric] !== undefined && Number.isFinite(Number(src[numeric]))) {
      out[numeric] = Number(src[numeric]);
    }
  }
  return out;
}

export function toNeutralRequest(params: Record<string, unknown>): NeutralRequest {
  const config = (params.config || {}) as Record<string, unknown>;
  const system = collectParts(config.systemInstruction)
    .map((p) => p.text || '')
    .filter(Boolean)
    .join('\n\n');
  const wantsJson = config.responseMimeType === 'application/json';
  const jsonSchema = wantsJson && config.responseSchema ? geminiSchemaToJsonSchema(config.responseSchema) : null;
  return { system, parts: collectParts(params.contents), jsonSchema, wantsJson };
}

function buildJsonInstruction(req: NeutralRequest): string {
  if (!req.wantsJson) return '';
  const schemaText = req.jsonSchema ? `\nJSON Schema:\n${JSON.stringify(req.jsonSchema)}` : '';
  return `\n\nRespond ONLY with a single valid JSON object (no Markdown fences, no prose) that conforms to the following schema.${schemaText}`;
}

function hasPdf(req: NeutralRequest): boolean {
  return req.parts.some((p) => p.inlineData?.mimeType === 'application/pdf');
}

// ---------------------------------------------------------------------------
// OpenAI / OpenAI-compatible
// ---------------------------------------------------------------------------

function buildOpenAIMessages(req: NeutralRequest): unknown[] {
  const messages: unknown[] = [];
  const system = `${req.system}${buildJsonInstruction(req)}`.trim();
  if (system) messages.push({ role: 'system', content: system });
  const content: unknown[] = [];
  for (const part of req.parts) {
    if (part.text) {
      content.push({ type: 'text', text: part.text });
    } else if (part.inlineData) {
      const dataUri = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
      if (part.inlineData.mimeType.startsWith('image/')) {
        content.push({ type: 'image_url', image_url: { url: dataUri } });
      } else {
        content.push({ type: 'file', file: { filename: 'document.pdf', file_data: dataUri } });
      }
    }
  }
  const onlyText = content.every((c) => (c as { type: string }).type === 'text');
  messages.push({
    role: 'user',
    content: onlyText ? content.map((c) => (c as { text: string }).text).join('\n\n') : content,
  });
  return messages;
}

async function generateOpenAI(
  cfg: ProviderConfig,
  req: NeutralRequest,
  signal?: AbortSignal
): Promise<string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
  };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const send = async (responseFormat: unknown) => {
    const body: Record<string, unknown> = { model: cfg.model, messages: buildOpenAIMessages(req) };
    if (responseFormat) body.response_format = responseFormat;
    return fetchWithTimeout(
      joinUrl(cfg.baseUrl, 'chat/completions'),
      { method: 'POST', headers, body: JSON.stringify(body), signal },
      GENERATION_TIMEOUT_MS
    );
  };

  let responseFormat: unknown = null;
  if (req.wantsJson) {
    responseFormat = req.jsonSchema
      ? { type: 'json_schema', json_schema: { name: 'papyr_response', schema: req.jsonSchema, strict: false } }
      : { type: 'json_object' };
  }

  let res = await send(responseFormat);
  if (!res.ok && res.status === 400 && req.wantsJson && cfg.id === 'openai_compatible') {
    // Some local servers do not implement json_schema; fall back to json_object, then plain prompt.
    res = await send({ type: 'json_object' });
    if (!res.ok && res.status === 400) res = await send(null);
  }
  if (!res.ok) {
    const detail = await readErrorDetail(res, [cfg.apiKey]);
    if ((res.status === 400 || res.status === 415 || res.status === 422) && hasPdf(req)) {
      throw new ProviderHttpError(
        cfg.id,
        res.status,
        `o modelo "${cfg.model}" não aceitou o PDF enviado diretamente (${detail}). Use a extração local de texto ou um modelo com suporte a arquivos.`
      );
    }
    throw new ProviderHttpError(cfg.id, res.status, detail);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: unknown; refusal?: string } }>;
  };
  const message = data.choices?.[0]?.message;
  if (message?.refusal) {
    throw new Error(`O modelo recusou a solicitação: ${sanitizeUpstreamDetail(message.refusal, [])}`);
  }
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : ''))
      .join('');
  }
  return '';
}

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

function anthropicMaxTokens(): number {
  const raw = Number(process.env.ANTHROPIC_MAX_TOKENS || '');
  return Number.isFinite(raw) && raw >= 256 ? Math.floor(raw) : 16000;
}

async function generateAnthropic(
  cfg: ProviderConfig,
  req: NeutralRequest,
  signal?: AbortSignal
): Promise<string> {
  const content: unknown[] = [];
  for (const part of req.parts) {
    if (part.inlineData) {
      const isImage = part.inlineData.mimeType.startsWith('image/');
      content.push({
        type: isImage ? 'image' : 'document',
        source: { type: 'base64', media_type: part.inlineData.mimeType, data: part.inlineData.data },
      });
    } else if (part.text) {
      content.push({ type: 'text', text: part.text });
    }
  }

  const body: Record<string, unknown> = {
    model: cfg.model,
    max_tokens: anthropicMaxTokens(),
    messages: [{ role: 'user', content }],
  };

  const schemaIsObject =
    req.jsonSchema && (req.jsonSchema.type === 'object' || (Array.isArray(req.jsonSchema.type) && req.jsonSchema.type.includes('object')));
  const useTool = req.wantsJson && schemaIsObject;
  const system = `${req.system}${useTool ? '' : buildJsonInstruction(req)}`.trim();
  if (system) body.system = system;
  if (useTool) {
    // Forced tool use is Anthropic's most reliable way to obtain schema-shaped JSON.
    body.tools = [
      {
        name: 'emit_result',
        description: 'Return the final structured result.',
        input_schema: { ...req.jsonSchema, type: 'object' },
      },
    ];
    body.tool_choice = { type: 'tool', name: 'emit_result' };
  }

  const res = await fetchWithTimeout(
    joinUrl(cfg.baseUrl, 'v1/messages'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        'x-api-key': cfg.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
      signal,
    },
    GENERATION_TIMEOUT_MS
  );
  if (!res.ok) {
    throw new ProviderHttpError(cfg.id, res.status, await readErrorDetail(res, [cfg.apiKey]));
  }
  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string; input?: unknown }>;
  };
  const blocks = data.content || [];
  if (useTool) {
    const tool = blocks.find((b) => b.type === 'tool_use');
    if (tool && tool.input && typeof tool.input === 'object') return JSON.stringify(tool.input);
  }
  return blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}

/**
 * Executes a Gemini-shaped request against a non-Google provider and returns plain text
 * (JSON text when a responseSchema was requested).
 */
export async function generateWithNonGoogleProvider(
  cfg: ProviderConfig,
  params: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ text: string }> {
  if (signal?.aborted) {
    throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
  }
  const missing = getMissingFields(cfg);
  if (missing.length > 0) {
    throw new Error(
      `${getProviderDisplayName(cfg.id)} não está configurado (faltando: ${missing.join(', ')}). Abra "Backup & Configurações › Provedor de IA".`
    );
  }
  const req = toNeutralRequest(params);
  if (cfg.id === 'anthropic') return { text: await generateAnthropic(cfg, req, signal) };
  if (cfg.id === 'openai' || cfg.id === 'openai_compatible') {
    return { text: await generateOpenAI(cfg, req, signal) };
  }
  throw new Error(`Provedor ${cfg.id} deve usar o cliente Google.`);
}

// ---------------------------------------------------------------------------
// Connectivity / credential probe (no tokens consumed)
// ---------------------------------------------------------------------------

export type ProviderTestCode =
  | 'ok'
  | 'missing_credentials'
  | 'invalid_key'
  | 'model_not_found'
  | 'unreachable'
  | 'error';

export interface ProviderTestResult {
  ok: boolean;
  provider: AIProviderId;
  code: ProviderTestCode;
  message: string;
  model?: string;
  availableModels?: string[];
}

function classifyStatus(status: number): ProviderTestCode {
  if (status === 401 || status === 403) return 'invalid_key';
  if (status === 404) return 'model_not_found';
  return 'error';
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('deadline exceeded')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function describeNetworkError(err: unknown, secrets: string[]): string {
  const msg = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
  return sanitizeUpstreamDetail(`${msg}${cause}`, secrets);
}

function isTlsCertificateError(lowerMessage: string): boolean {
  return (
    lowerMessage.includes('local issuer certificate') ||
    lowerMessage.includes('self-signed certificate') ||
    lowerMessage.includes('self signed certificate') ||
    lowerMessage.includes('unable to verify the first certificate')
  );
}

async function probeGoogle(cfg: ProviderConfig): Promise<ProviderTestResult> {
  try {
    const ai = createGoogleGenAIClient(cfg);
    const names: string[] = [];
    await withTimeout(
      (async () => {
        const pager = await ai.models.list({ config: { pageSize: 50 } });
        for await (const model of pager) {
          const name = String((model as { name?: string }).name || '').replace(/^(publishers\/google\/)?models\//, '');
          if (name) names.push(name);
          if (names.length >= 50) break;
        }
      })(),
      PROBE_TIMEOUT_MS
    );
    return {
      ok: true,
      provider: cfg.id,
      code: 'ok',
      message: `Credencial aceita por ${getProviderDisplayName(cfg.id)}.`,
      availableModels: names.slice(0, 20),
    };
  } catch (err) {
    const raw = describeNetworkError(err, [cfg.apiKey]);
    const lower = raw.toLowerCase();
    const statusMatch = raw.match(/\b(400|401|403|404|429|500|503)\b/);
    const status = statusMatch ? Number(statusMatch[1]) : 0;
    let code: ProviderTestCode = 'error';
    if (status === 401 || status === 403 || lower.includes('api_key_invalid') || lower.includes('api key not valid') || lower.includes('permission')) {
      code = 'invalid_key';
    } else if (status === 400 && lower.includes('key')) {
      code = 'invalid_key';
    } else if (lower.includes('could not load the default credentials') || lower.includes('application default credentials')) {
      code = 'invalid_key';
    } else if (lower.includes('fetch failed') || lower.includes('enotfound') || lower.includes('econnrefused') || lower.includes('deadline')) {
      code = 'unreachable';
    }
    let hint =
      cfg.id === 'vertex' && !cfg.apiKey
        ? ' Verifique o ID do projeto, a região e se as Application Default Credentials estão ativas (gcloud auth application-default login).'
        : '';
    if (isTlsCertificateError(lower)) {
      hint = ' Certificado TLS não confiável (provável proxy corporativo com inspeção SSL). Inicie o servidor com "node --use-system-ca server.ts" (npm start já faz isso) ou defina NODE_EXTRA_CA_CERTS apontando para o certificado raiz da empresa.';
    }
    return { ok: false, provider: cfg.id, code, message: `${raw}${hint}` };
  }
}

async function probeOpenAILike(cfg: ProviderConfig): Promise<ProviderTestResult> {
  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': USER_AGENT };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  try {
    const res = await fetchWithTimeout(joinUrl(cfg.baseUrl, 'models'), { headers }, PROBE_TIMEOUT_MS);
    if (!res.ok) {
      const detail = await readErrorDetail(res, [cfg.apiKey]);
      return {
        ok: false,
        provider: cfg.id,
        code: classifyStatus(res.status),
        message: `HTTP ${res.status}${detail ? ` — ${detail}` : ''}`,
      };
    }
    const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
    const ids = (data.data || []).map((m) => String(m.id || '')).filter(Boolean);
    if (ids.length > 0 && !ids.includes(cfg.model)) {
      return {
        ok: false,
        provider: cfg.id,
        code: 'model_not_found',
        model: cfg.model,
        message: `Credencial aceita, mas o modelo "${cfg.model}" não foi encontrado neste servidor.`,
        availableModels: ids.slice(0, 30),
      };
    }
    return {
      ok: true,
      provider: cfg.id,
      code: 'ok',
      model: cfg.model,
      message: `Conexão com ${getProviderDisplayName(cfg.id)} verificada (modelo "${cfg.model}").`,
      availableModels: ids.slice(0, 30),
    };
  } catch (err) {
    return {
      ok: false,
      provider: cfg.id,
      code: 'unreachable',
      message: `Não foi possível conectar a ${cfg.baseUrl}: ${describeNetworkError(err, [cfg.apiKey])}`,
    };
  }
}

async function probeAnthropic(cfg: ProviderConfig): Promise<ProviderTestResult> {
  try {
    const res = await fetchWithTimeout(
      joinUrl(cfg.baseUrl, `v1/models/${encodeURIComponent(cfg.model)}`),
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          'x-api-key': cfg.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
      },
      PROBE_TIMEOUT_MS
    );
    if (!res.ok) {
      const detail = await readErrorDetail(res, [cfg.apiKey]);
      const code = classifyStatus(res.status);
      return {
        ok: false,
        provider: cfg.id,
        code,
        model: cfg.model,
        message:
          code === 'model_not_found'
            ? `Credencial aceita, mas o modelo "${cfg.model}" não existe ou não está disponível para esta conta.`
            : `HTTP ${res.status}${detail ? ` — ${detail}` : ''}`,
      };
    }
    return {
      ok: true,
      provider: cfg.id,
      code: 'ok',
      model: cfg.model,
      message: `Conexão com Anthropic verificada (modelo "${cfg.model}").`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: cfg.id,
      code: 'unreachable',
      message: `Não foi possível conectar à Anthropic: ${describeNetworkError(err, [cfg.apiKey])}`,
    };
  }
}

export async function testProviderConnection(
  id: AIProviderId,
  overrides: CredentialOverrides = {}
): Promise<ProviderTestResult> {
  if (id === 'none') {
    return {
      ok: true,
      provider: 'none',
      code: 'ok',
      message: 'Modo sem IA (0 tokens) ativo.',
    };
  }
  const cfg = resolveProviderConfig(id, overrides);
  const missing = getMissingFields(cfg);
  if (missing.length > 0) {
    return {
      ok: false,
      provider: id,
      code: 'missing_credentials',
      message: `Preencha os campos obrigatórios: ${missing.join(', ')}.`,
    };
  }
  if (isGoogleProvider(id)) return probeGoogle(cfg);
  if (id === 'anthropic') return probeAnthropic(cfg);
  return probeOpenAILike(cfg);
}

// ---------------------------------------------------------------------------
// Local Server Auto-Detection (Ollama & LM Studio — strictly hardcoded loopback)
// ---------------------------------------------------------------------------

export interface DetectedLocalServer {
  kind: 'ollama' | 'lmstudio';
  label: string;
  baseUrl: string;
  models: string[];
}

export interface LocalDetectTargets {
  ollamaOrigin?: string;
  lmstudioOrigin?: string;
}

const LOCAL_DETECT_TIMEOUT_MS = 1_500;

async function probeOllama(origin: string): Promise<DetectedLocalServer | null> {
  // Prefer Ollama native /api/tags, fallback to /v1/models
  try {
    const res = await fetchWithTimeout(
      joinUrl(origin, 'api/tags'),
      { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
      LOCAL_DETECT_TIMEOUT_MS
    );
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        models?: Array<{ name?: string; model?: string }>;
      };
      const models = (data.models || [])
        .map((m) => String(m.name || m.model || '').trim())
        .filter(Boolean);
      return {
        kind: 'ollama',
        label: 'Ollama (Local)',
        baseUrl: joinUrl(origin, 'v1'),
        models,
      };
    }
  } catch {
    /* fallback to /v1/models */
  }

  try {
    const res = await fetchWithTimeout(
      joinUrl(origin, 'v1/models'),
      { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
      LOCAL_DETECT_TIMEOUT_MS
    );
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const models = (data.data || []).map((m) => String(m.id || '').trim()).filter(Boolean);
      return {
        kind: 'ollama',
        label: 'Ollama (Local)',
        baseUrl: joinUrl(origin, 'v1'),
        models,
      };
    }
  } catch {
    /* unreachable */
  }
  return null;
}

async function probeLmStudio(origin: string): Promise<DetectedLocalServer | null> {
  try {
    const res = await fetchWithTimeout(
      joinUrl(origin, 'v1/models'),
      { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
      LOCAL_DETECT_TIMEOUT_MS
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
    const models = (data.data || []).map((m) => String(m.id || '').trim()).filter(Boolean);
    return {
      kind: 'lmstudio',
      label: 'LM Studio (Local)',
      baseUrl: joinUrl(origin, 'v1'),
      models,
    };
  } catch {
    return null;
  }
}

/**
 * Probes only hardcoded loopback addresses for Ollama (127.0.0.1:11434) and
 * LM Studio (127.0.0.1:1234). Never accepts user-supplied URLs from HTTP requests
 * (internal override parameter is strictly for automated unit tests).
 */
export async function detectLocalServers(
  testTargets?: LocalDetectTargets
): Promise<DetectedLocalServer[]> {
  const ollamaOrigin = testTargets?.ollamaOrigin || 'http://127.0.0.1:11434';
  const lmstudioOrigin = testTargets?.lmstudioOrigin || 'http://127.0.0.1:1234';
  const results = await Promise.all([probeOllama(ollamaOrigin), probeLmStudio(lmstudioOrigin)]);
  return results.filter((item): item is DetectedLocalServer => item !== null);
}

// ---------------------------------------------------------------------------
// Provider Model Listing (Catalog + Live Discovery)
// ---------------------------------------------------------------------------

export interface ProviderModelsResponse {
  provider: AIProviderId;
  defaultModel: string;
  discovered: string[];
}

export async function listProviderModels(id: AIProviderId): Promise<ProviderModelsResponse> {
  const cfg = resolveProviderConfig(id);
  const defaultModel = cfg.model || getDefaultModel(id);

  if (id === 'none') {
    return { provider: id, defaultModel: '', discovered: [] };
  }

  let discovered: string[] = [];
  if (isProviderConfigured(cfg)) {
    try {
      if (isGoogleProvider(id)) {
        const probe = await probeGoogle(cfg);
        if (probe.ok && probe.availableModels) {
          discovered = probe.availableModels.filter((m) => m.toLowerCase().startsWith('gemini-'));
        }
      } else if (id === 'openai' || id === 'openai_compatible') {
        const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': USER_AGENT };
        if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
        const res = await fetchWithTimeout(joinUrl(cfg.baseUrl, 'models'), { headers }, 5_000);
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
          discovered = (data.data || [])
            .map((m) => String(m.id || '').trim())
            .filter(Boolean)
            .slice(0, 60);
        }
      } else if (id === 'anthropic') {
        const res = await fetchWithTimeout(
          joinUrl(cfg.baseUrl, 'v1/models'),
          {
            headers: {
              Accept: 'application/json',
              'User-Agent': USER_AGENT,
              'x-api-key': cfg.apiKey,
              'anthropic-version': ANTHROPIC_VERSION,
            },
          },
          5_000
        );
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
          discovered = (data.data || [])
            .map((m) => String(m.id || '').trim())
            .filter(Boolean)
            .slice(0, 40);
        }
      }
    } catch {
      /* non-fatal: fall back to static catalog */
    }
  }

  return {
    provider: id,
    defaultModel,
    discovered,
  };
}
