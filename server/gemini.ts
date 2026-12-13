import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';
import type {
  AIModelId,
  ArticleAnalysis,
  ArticleClassification,
  ArticleEnglishSnapshot,
  ArticleRecord,
  AugmentationRow,
  BaseDocumentSpec,
  CoherenceCriterion,
  CoherenceDimensionResult,
  CoherenceEvaluation,
  CoherenceStatus,
  CustomSynthesisView,
  DiscussionScope,
  MarkdownSourceMode,
  QuestionValidationAnswer,
  SynthesisBoardEntry,
  SynthesisTableEntry,
  TetradItem,
  TetradQuadrant,
  ValidationFieldKey,
  ValidationQuestion,
  ValidationVerdict,
} from '../src/types.ts';
import { BASELINE_AUGMENTATION_TABLE, BASELINE_TETRAD } from '../src/data/baseline.ts';
import { extractSectionsFromMarkdown } from './scraper.ts';
import {
  createGoogleGenAIClient,
  generateWithNonGoogleProvider,
  getActiveProviderConfig,
  getProviderDisplayName,
  isGoogleProvider,
  sanitizeUpstreamDetail,
  type ProviderConfig,
} from './llmProviders.ts';
import {
  ALL_GEMINI_CATALOG_IDS,
  doesModelBelongToProvider,
  findCatalogModel,
  getDefaultModel,
  getFallbackModel,
  normalizeStoredModelId,
} from '../src/data/aiModelCatalog.ts';

/** Model identifier reported back to the UI (active provider's model ID). */
export type ModelUsedLabel = string;

/** Models that benefit from explicit LOW thinking budget when returning strict JSON. */
const MODELS_REQUIRING_LOW_THINKING = new Set<string>(['gemini-4-hydrogen']);

/**
 * Resolves Papyr rolling aliases (`*-latest`) to concrete model IDs accepted by
 * both Google AI Studio and Vertex AI so alias mismatches never trigger HTTP 404.
 */
function resolveSdkModelId(model: AIModelId): string {
  switch (model) {
    case 'gemini-flash-lite-latest':
      return 'gemini-3.5-flash-lite';
    case 'gemini-flash-latest':
      return 'gemini-4-hydrogen';
    default:
      return model;
  }
}

function getModelDisplayName(model: AIModelId): string {
  const fromCatalog =
    findCatalogModel('gemini', model) ||
    findCatalogModel('openai', model) ||
    findCatalogModel('anthropic', model);
  if (fromCatalog) return fromCatalog.label;
  return model || 'Modelo de IA';
}

const MODEL_OVERLOAD_COOLDOWN_MS = 45_000;
const modelOverloadUntil = new Map<AIModelId, number>();

function isModelInOverloadCooldown(model: AIModelId): boolean {
  const until = modelOverloadUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelOverloadUntil.delete(model);
    return false;
  }
  return true;
}

function markModelOverloaded(model: AIModelId): void {
  modelOverloadUntil.set(model, Date.now() + MODEL_OVERLOAD_COOLDOWN_MS);
}

function clearModelOverload(model: AIModelId): void {
  modelOverloadUntil.delete(model);
}

export class GeminiServiceError extends Error {
  readonly statusCode: number;
  readonly isTransient: boolean;
  readonly modelTried: AIModelId;

  constructor(message: string, opts: { statusCode: number; isTransient: boolean; modelTried: AIModelId }) {
    super(message);
    this.name = 'GeminiServiceError';
    this.statusCode = opts.statusCode;
    this.isTransient = opts.isTransient;
    this.modelTried = opts.modelTried;
  }
}

export interface GeminiExecutionOptions {
  model?: AIModelId;
  allowFallback?: boolean;
  signal?: AbortSignal;
}

function normalizeGoogleModelId(raw?: unknown, fallback?: string): AIModelId {
  const clean = normalizeStoredModelId(raw);
  if (
    clean &&
    ((ALL_GEMINI_CATALOG_IDS as readonly string[]).includes(clean) ||
      clean.toLowerCase().startsWith('gemini-'))
  ) {
    return clean;
  }
  const cleanFallback = normalizeStoredModelId(fallback);
  return cleanFallback || getDefaultModel('gemini');
}

/**
 * Normalizes a requested model ID against the currently active provider.
 * Honors per-request model overrides across all providers (Gemini, Vertex,
 * OpenAI, Anthropic, and local OpenAI-compatible servers) and falls back to
 * the provider's configured default when omitted or incompatible.
 */
export function normalizeRequestedModel(raw?: unknown, cfg?: ProviderConfig): AIModelId {
  const activeCfg = cfg || getActiveProviderConfig();
  if (activeCfg.id === 'none') return '';
  const clean = normalizeStoredModelId(raw);
  if (isGoogleProvider(activeCfg.id)) {
    return normalizeGoogleModelId(clean, activeCfg.model || getDefaultModel(activeCfg.id));
  }
  const fallback = normalizeStoredModelId(activeCfg.model) || getDefaultModel(activeCfg.id);
  if (clean && doesModelBelongToProvider(activeCfg.id, clean)) {
    return clean;
  }
  return fallback;
}

class InvalidGeminiJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidGeminiJsonError';
  }
}

type ModelCaller = (
  params: Omit<GenerateContentParameters, 'model'>,
  model: AIModelId
) => Promise<{ text: string | undefined; modelLabel: ModelUsedLabel }>;

/**
 * Builds a single-call executor bound to the active AI provider.
 * Gemini / Vertex use the official Google SDK; OpenAI, Anthropic, and local
 * OpenAI-compatible servers receive the translated request and honor the
 * per-request model override (falling back to the configured default).
 */
function getModelCaller(cfg: ProviderConfig, signal?: AbortSignal): ModelCaller {
  if (isGoogleProvider(cfg.id)) {
    const ai: GoogleGenAI = createGoogleGenAIClient(cfg);
    return async (params, model) => {
      if (signal?.aborted) {
        throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
      }
      const response: GenerateContentResponse = await ai.models.generateContent({
        ...params,
        model: resolveSdkModelId(model),
      });
      return { text: response.text, modelLabel: model };
    };
  }
  return async (params, model) => {
    const effectiveModel = model || cfg.model;
    const { text } = await generateWithNonGoogleProvider(
      { ...cfg, model: effectiveModel },
      params as unknown as Record<string, unknown>,
      signal
    );
    return { text, modelLabel: effectiveModel };
  };
}

function getActiveApiLabel(): string {
  try {
    return `API ${getProviderDisplayName(getActiveProviderConfig().id)}`;
  } catch {
    return 'API de IA';
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Requisição cancelada pelo cliente.', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Requisição cancelada pelo cliente.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function getErrorText(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function getErrorStatusCode(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.status === 'number') return obj.status;
    if (typeof obj.code === 'number') return obj.code;
    if (obj.error && typeof obj.error === 'object') {
      const inner = obj.error as Record<string, unknown>;
      if (typeof inner.code === 'number') return inner.code;
    }
  }
  const text = getErrorText(err);
  const match = text.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function isOverloadOrRateLimitError(err: unknown): boolean {
  const status = getErrorStatusCode(err);
  if (status === 429 || status === 503 || status === 504) return true;
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit')
  );
}

function isModelNotFoundError(err: unknown): boolean {
  const status = getErrorStatusCode(err);
  if (status === 404) return true;
  const msg = getErrorText(err).toLowerCase();
  return msg.includes('not_found') || msg.includes('no longer available');
}

function isRetryableGeminiError(err: unknown): boolean {
  if (err instanceof InvalidGeminiJsonError) {
    return true;
  }
  const status = getErrorStatusCode(err);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('deadline exceeded') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('socket hang up') ||
    msg.includes('unexpected end of json') ||
    msg.includes('invalid json')
  );
}

export function formatFriendlyGeminiError(
  err: unknown,
  modelTried: AIModelId,
  modelsTried?: AIModelId[]
): string {
  const uniqueTried = Array.from(
    new Set(modelsTried && modelsTried.length > 0 ? modelsTried : [modelTried])
  );
  const triedBoth = uniqueTried.length > 1;
  const triedLabels = uniqueTried.map(getModelDisplayName).join(' e ');
  const alternateLabel = getModelDisplayName(getFallbackModel('gemini', modelTried));
  const apiLabel = getActiveApiLabel();

  if (err instanceof InvalidGeminiJsonError) {
    return triedBoth
      ? `Os modelos testados (${triedLabels}) retornaram uma resposta estruturada incompleta ou inválida após múltiplas tentativas. Clique em "Reprocessar Erros" em instantes.`
      : `O modelo ${getModelDisplayName(modelTried)} retornou uma resposta estruturada incompleta ou inválida após múltiplas tentativas. Clique em "Reprocessar Erros" ou alterne para "${alternateLabel}" na barra superior.`;
  }

  const status = getErrorStatusCode(err);
  const raw = getErrorText(err).toLowerCase();

  if (status === 503 || raw.includes('unavailable') || raw.includes('high demand') || raw.includes('overloaded')) {
    return triedBoth
      ? `Os servidores da ${apiLabel} estão temporariamente sobrecarregados (erro 503 — alta demanda) nos modelos testados (${triedLabels}). Aguarde alguns instantes e clique em "Reprocessar Erros".`
      : `O modelo ${getModelDisplayName(modelTried)} está temporariamente sobrecarregado (erro 503 — alta demanda) após múltiplas tentativas. Selecione "${alternateLabel}" na barra superior ou clique em "Reprocessar Erros" em instantes.`;
  }
  if (status === 429 || raw.includes('resource_exhausted') || raw.includes('quota') || raw.includes('rate limit')) {
    return triedBoth
      ? `Limite temporário de requisições da ${apiLabel} atingido (429) nos modelos testados (${triedLabels}). Aguarde alguns segundos e clique em "Reprocessar Erros".`
      : `Limite temporário de requisições da ${apiLabel} atingido (429) no modelo ${getModelDisplayName(modelTried)}. Aguarde alguns segundos e clique em "Reprocessar Erros" ou alterne para "${alternateLabel}" na barra superior.`;
  }
  if (status === 401 || status === 403 || raw.includes('api_key_invalid') || raw.includes('permission_denied')) {
    return `Erro de autenticação ou permissão na ${apiLabel}. Verifique a credencial em "Backup & Configurações › Provedor de IA" e use "Testar conexão".`;
  }
  if (status === 404 || raw.includes('not_found')) {
    return triedBoth
      ? `Os modelos solicitados (${triedLabels}) estão indisponíveis no momento (404). Tente novamente em instantes.`
      : `Modelo ${getModelDisplayName(modelTried)} indisponível no momento (404). Tente alternar para "${alternateLabel}" na barra superior.`;
  }
  if (
    raw.includes('etimedout') ||
    raw.includes('econnreset') ||
    raw.includes('deadline exceeded') ||
    raw.includes('fetch failed') ||
    raw.includes('socket hang up')
  ) {
    return `Tempo limite ou falha de conexão com a ${apiLabel} (${triedLabels}). Clique em "Reprocessar Erros" para tentar novamente.`;
  }
  if (raw.includes('json') || raw.includes('syntaxerror') || raw.includes('unexpected token')) {
    return triedBoth
      ? `Os modelos testados (${triedLabels}) retornaram um formato JSON inválido. Clique em "Reprocessar Erros" em instantes.`
      : `O modelo ${getModelDisplayName(modelTried)} retornou um formato JSON inválido. Clique em "Reprocessar Erros" ou alterne para "${alternateLabel}" na barra superior.`;
  }

  // Only pass through clean, pre-localized human messages that do not contain raw JSON or SDK stack noise
  if (err instanceof Error && err.message) {
    const trimmed = err.message.trim();
    const looksLikeRawJsonOrSdk =
      trimmed.includes('{') ||
      trimmed.includes('}') ||
      trimmed.includes('[') ||
      trimmed.toLowerCase().includes('apierror') ||
      trimmed.toLowerCase().includes('got status:') ||
      trimmed.length > 260;
    if (!looksLikeRawJsonOrSdk) {
      return trimmed;
    }
  }

  return `Falha temporária na comunicação com a ${apiLabel}. Clique em "Reprocessar Erros" para tentar novamente.`;
}

function buildGeminiServiceError(
  err: unknown,
  modelTried: AIModelId,
  modelsTried?: AIModelId[]
): GeminiServiceError {
  const status = getErrorStatusCode(err);
  const transient = isRetryableGeminiError(err);
  if (status === 401 || status === 403 || status === 404) {
    const activeCfg = getActiveProviderConfig();
    const rawDetail = sanitizeUpstreamDetail(getErrorText(err), [activeCfg.apiKey]);
    console.warn(
      `[AI upstream ${status}] provider=${activeCfg.id} model=${modelTried} detail=${rawDetail}`
    );
  }
  return new GeminiServiceError(formatFriendlyGeminiError(err, modelTried, modelsTried), {
    statusCode: status || (transient ? 503 : 500),
    isTransient: transient,
    modelTried,
  });
}

function buildModelExecutionQueue(
  primaryModel: AIModelId,
  allowFallback: boolean,
  providerUsesGeminiModels = true
): Array<{ model: AIModelId; maxAttempts: number; pauseBeforeMs?: number }> {
  if (!allowFallback || !providerUsesGeminiModels) {
    return [{ model: primaryModel, maxAttempts: 3 }];
  }

  const alternateModel = getFallbackModel('gemini', primaryModel);
  if (!alternateModel || alternateModel === primaryModel) {
    return [{ model: primaryModel, maxAttempts: 3 }];
  }
  const primaryCooling = isModelInOverloadCooldown(primaryModel);
  const alternateCooling = isModelInOverloadCooldown(alternateModel);

  // If primary just hit overload cooldown and alternate is healthy, route directly to alternate first
  if (primaryCooling && !alternateCooling) {
    return [
      { model: alternateModel, maxAttempts: 2 },
      { model: primaryModel, maxAttempts: 1, pauseBeforeMs: 900 },
    ];
  }

  return [
    { model: primaryModel, maxAttempts: 2 },
    { model: alternateModel, maxAttempts: 2 },
  ];
}

function applyModelCompatibleParams(
  params: Omit<GenerateContentParameters, 'model'>,
  model: AIModelId
): Omit<GenerateContentParameters, 'model'> {
  if (
    MODELS_REQUIRING_LOW_THINKING.has(resolveSdkModelId(model)) &&
    params.config?.responseMimeType === 'application/json' &&
    !params.config.thinkingConfig
  ) {
    return {
      ...params,
      config: {
        ...params.config,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    };
  }
  return params;
}

/**
 * Extracts and parses a JSON object from Gemini output, safely stripping BOM,
 * Markdown code fences, or leading/trailing prose around the outermost balanced {...} block.
 */
function extractAndParseJsonObject(rawText: string | undefined): Record<string, unknown> | null {
  if (!rawText) return null;
  const cleaned = rawText
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) return null;

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const val = JSON.parse(candidate);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(cleaned);
  if (direct) return direct;

  // Fallback: locate the outermost balanced JSON object while respecting string literals
  const start = cleaned.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return tryParse(cleaned.slice(start, i + 1));
        }
      }
    }
  }

  return null;
}

async function generateContentWithRetry(
  params: Omit<GenerateContentParameters, 'model'>,
  options?: GeminiExecutionOptions
): Promise<{ response: { text: string | undefined }; modelUsed: ModelUsedLabel }> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
  }
  const providerCfg = getActiveProviderConfig();
  if (providerCfg.id === 'none') {
    throw new GeminiServiceError(
      'Modo sem IA (0 tokens) ativo. Configure um provedor em "Backup & Configurações › Provedor de IA" para usar recursos de IA.',
      { statusCode: 409, isTransient: false, modelTried: '' }
    );
  }
  const callModel = getModelCaller(providerCfg, signal);
  const primaryModel = normalizeRequestedModel(options?.model, providerCfg);
  const allowFallback = options?.allowFallback !== false;
  const modelQueue = buildModelExecutionQueue(
    primaryModel,
    allowFallback,
    isGoogleProvider(providerCfg.id)
  );

  let lastError: unknown;
  let lastModel: AIModelId = primaryModel;
  const modelsTried: AIModelId[] = [];

  for (let stageIdx = 0; stageIdx < modelQueue.length; stageIdx++) {
    const stage = modelQueue[stageIdx];
    const hasNextStage = stageIdx < modelQueue.length - 1;
    if (signal?.aborted) {
      throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
    }
    if (stage.pauseBeforeMs) {
      await sleep(stage.pauseBeforeMs, signal);
    }
    lastModel = stage.model;
    if (!modelsTried.includes(stage.model)) {
      modelsTried.push(stage.model);
    }
    const effectiveParams = applyModelCompatibleParams(params, stage.model);
    let stageHitOverload = false;

    for (let attempt = 1; attempt <= stage.maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
      }
      try {
        const { text, modelLabel } = await callModel(effectiveParams, stage.model);
        clearModelOverload(stage.model);
        return { response: { text }, modelUsed: modelLabel };
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) {
          throw err;
        }
        lastError = err;
        if (isOverloadOrRateLimitError(err)) {
          stageHitOverload = true;
        }
        if (isModelNotFoundError(err) && hasNextStage) {
          const nextModel = modelQueue[stageIdx + 1].model;
          const rawDetail = sanitizeUpstreamDetail(getErrorText(err), [providerCfg.apiKey]);
          console.warn(
            `[AI upstream 404] provider=${providerCfg.id} model=${stage.model} -> fallback=${nextModel} detail=${rawDetail}`
          );
          markModelOverloaded(stage.model);
          break;
        }
        const retryable = isRetryableGeminiError(err);
        if (!retryable) {
          throw buildGeminiServiceError(err, stage.model, modelsTried);
        }
        if (attempt < stage.maxAttempts) {
          const baseDelay = 1200 * Math.pow(2, attempt - 1);
          const jitter = Math.floor(Math.random() * 500);
          await sleep(baseDelay + jitter, signal);
        }
      }
    }

    if (stageHitOverload) {
      markModelOverloaded(stage.model);
    }
  }

  throw buildGeminiServiceError(lastError, lastModel, modelsTried);
}

async function generateStructuredJsonWithRetry(
  params: Omit<GenerateContentParameters, 'model'>,
  validate: (parsed: Record<string, unknown>) => boolean,
  options?: GeminiExecutionOptions
): Promise<{ parsed: Record<string, unknown>; modelUsed: ModelUsedLabel }> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
  }
  const providerCfg = getActiveProviderConfig();
  if (providerCfg.id === 'none') {
    throw new GeminiServiceError(
      'Modo sem IA (0 tokens) ativo. Configure um provedor em "Backup & Configurações › Provedor de IA" para usar recursos de IA.',
      { statusCode: 409, isTransient: false, modelTried: '' }
    );
  }
  const callModel = getModelCaller(providerCfg, signal);
  const primaryModel = normalizeRequestedModel(options?.model, providerCfg);
  const allowFallback = options?.allowFallback !== false;
  const modelQueue = buildModelExecutionQueue(
    primaryModel,
    allowFallback,
    isGoogleProvider(providerCfg.id)
  );

  let lastError: unknown;
  let lastModel: AIModelId = primaryModel;
  const modelsTried: AIModelId[] = [];

  for (let stageIdx = 0; stageIdx < modelQueue.length; stageIdx++) {
    const stage = modelQueue[stageIdx];
    const hasNextStage = stageIdx < modelQueue.length - 1;
    if (signal?.aborted) {
      throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
    }
    if (stage.pauseBeforeMs) {
      await sleep(stage.pauseBeforeMs, signal);
    }
    lastModel = stage.model;
    if (!modelsTried.includes(stage.model)) {
      modelsTried.push(stage.model);
    }
    const effectiveParams = applyModelCompatibleParams(params, stage.model);
    let stageHitOverload = false;

    for (let attempt = 1; attempt <= stage.maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Requisição cancelada pelo cliente.', 'AbortError');
      }
      try {
        const { text, modelLabel } = await callModel(effectiveParams, stage.model);
        const parsed = extractAndParseJsonObject(text);
        if (!parsed || !validate(parsed)) {
          throw new InvalidGeminiJsonError('JSON estruturado incompleto ou inválido retornado pelo modelo.');
        }
        clearModelOverload(stage.model);
        return { parsed, modelUsed: modelLabel };
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) {
          throw err;
        }
        lastError = err;
        if (isOverloadOrRateLimitError(err)) {
          stageHitOverload = true;
        }
        if (isModelNotFoundError(err) && hasNextStage) {
          const nextModel = modelQueue[stageIdx + 1].model;
          const rawDetail = sanitizeUpstreamDetail(getErrorText(err), [providerCfg.apiKey]);
          console.warn(
            `[AI upstream 404] provider=${providerCfg.id} model=${stage.model} -> fallback=${nextModel} detail=${rawDetail}`
          );
          markModelOverloaded(stage.model);
          break;
        }
        const retryable = isRetryableGeminiError(err);
        if (!retryable) {
          throw buildGeminiServiceError(err, stage.model, modelsTried);
        }
        if (attempt < stage.maxAttempts) {
          const baseDelay =
            err instanceof InvalidGeminiJsonError ? 900 * attempt : 1200 * Math.pow(2, attempt - 1);
          const jitter = Math.floor(Math.random() * 500);
          await sleep(baseDelay + jitter, signal);
        }
      }
    }

    if (stageHitOverload) {
      markModelOverloaded(stage.model);
    }
  }

  throw buildGeminiServiceError(lastError, lastModel, modelsTried);
}

/**
 * Multimodal PDF -> Markdown (.md) converter reserved strictly for PDFs with unreadable
 * text layers (corrupted font tables like ACM PUA glyphs, scanned images) or explicit
 * user opt-in refinement for complex LaTeX formulas and multi-span tables.
 */
export async function convertPdfToMarkdownWithGemini(
  pdfBase64: string,
  options?: GeminiExecutionOptions
): Promise<{ markdown: string; modelUsed: ModelUsedLabel }> {
  const { response, modelUsed } = await generateContentWithRetry(
    {
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: pdfBase64,
            },
          },
          {
            text: `Transcribe this complete scientific PDF verbatim into clean, faithful GitHub-Flavored Markdown (.md).
RULES:
1. Preserve EVERY section from Title and Abstract through Introduction, Related Work, Methodology, Experiments/Results, Discussion, Limitations, Threats to Validity, and Conclusions. Do NOT summarize, paraphrase, or omit content.
2. Use proper Markdown heading hierarchy (# for paper title, ## for main sections, ### for subsections).
3. Reconstruct ALL data tables as valid GitHub-Flavored Markdown tables (| Col 1 | Col 2 |) preserving exact numeric values, headers, and units.
4. Preserve EVERY mathematical expression, equation, variable, fraction, summation, and calculation using exact LaTeX syntax: inline math with $...$ and display equations with $$...$$.
5. For EVERY figure, chart, plot, or diagram image, include its exact caption and transcribe visible quantitative values into a compact Markdown table plus a concise factual description prefixed with "> **[Figura]**:".
6. ZERO LINKS: NEVER output Markdown hyperlinks ([text](url) or <url>). If a URL or DOI appears in the paper, write it as plain text only.
7. Preserve bullet/numbered lists, code blocks (with fenced backticks), and repair line-break hyphenated words.
8. Exclude repetitive running page headers, page numbers, and watermark/copyright footers.
9. Output ONLY the raw Markdown document without wrapping it in an outer code fence.`,
          },
        ],
      },
    },
    options
  );

  let md = (response.text || '').replace(/^\uFEFF/, '').trim();
  if (/^```(?:markdown|md)\s*\n/i.test(md) && /\n```\s*$/.test(md)) {
    md = md.replace(/^```(?:markdown|md)\s*\n/i, '').replace(/\n```\s*$/, '').trim();
  }
  if (md.length < 40) {
    throw new Error('O modelo retornou conteúdo Markdown insuficiente ao ler o PDF original.');
  }
  return { markdown: md, modelUsed };
}

/**
 * High-precision 1-page-per-call multimodal PDF -> raw Markdown converter.
 * Receives a single-page mini-PDF (1 physical page only) and returns raw Markdown directly
 * (NO JSON wrapper!) so LaTeX backslashes (\frac, \theta, \beta, \nu, \rho) are NEVER
 * corrupted by JSON escaping and page alignment is 100% deterministic.
 */
export async function convertSinglePdfPageToMarkdownWithGemini(
  singlePagePdfBase64: string,
  originalPageNumber: number,
  pageReasons: string[],
  options?: GeminiExecutionOptions,
  localDraftMarkdown?: string
): Promise<{
  markdown: string;
  modelUsed: ModelUsedLabel;
}> {
  const detectedSummary =
    pageReasons.length > 0 ? pageReasons.join(', ') : 'formulas, tables, figures';
  const trimmedDraft = (localDraftMarkdown || '').trim().slice(0, 12_000);
  const draftBlock = trimmedDraft
    ? `\n\nLOCAL TEXT DRAFT OF PAGE ${originalPageNumber} (use as verbatim prose anchor — DO NOT omit, truncate, or summarize body paragraphs; focus your corrections on formulas, tables, figures, and broken glyphs):\n<<<DRAFT>>>\n${trimmedDraft}\n<<<END_DRAFT>>>`
    : '';

  const prompt = `You are a precision scientific document transcriber converting THIS SINGLE PAGE (page ${originalPageNumber} of a research paper; detected elements: ${detectedSummary}) into clean GitHub-Flavored Markdown (.md) rendered with remark-gfm + rehype-katex.

CRITICAL TRANSCRIPTION RULES:
1. MATHEMATICAL FORMULAS & CALCULATIONS (HIGHEST PRIORITY): Transcribe EVERY SINGLE mathematical formula, equation, derivation, inline symbol, variable, subscript, superscript, fraction, integral, summation, matrix, and statistical expression using strict KaTeX-compatible LaTeX:
   - Inline math: $...$ with NO leading/trailing spaces inside delimiters (e.g., $\\alpha$, $f(x) = \\sum_{i=1}^{n} w_i x_i$; NEVER write $ x $).
   - Display/numbered equations: $$ on its OWN line before and after the formula (\\n$$\\n...\\n$$\\n), preserving equation numbers like \\tag{1}.
   - Inside Markdown table cells, NEVER use a raw pipe | inside $...$ (use \\mid for conditional probability $P(A \\mid B)$ and \\Vert for norms $\\Vert x \\Vert$).
   - NEVER flatten formulas into broken Unicode or omit symbols.
2. FIGURES, CHARTS, DIAGRAMS & IMAGES: For EVERY figure, plot, architecture diagram, flowchart, or embedded image on this page:
   - Preserve the exact figure caption (e.g., **Figure 2: ...**).
   - If the figure/chart contains readable numbers, axis ticks, percentages, or comparisons, transcribe those values into a valid GitHub-Flavored Markdown table.
   - Add a concise, objective visual transcription block starting with "> **[Figura]**:" describing the visual structure, components, flow, axes, and key trends so zero visual information is lost.
3. TABLES: Reconstruct ALL tables as valid GitHub-Flavored Markdown tables (| Col 1 | Col 2 | with a | --- | --- | separator row and identical column count on every row). NEVER emit HTML <table> or <br> tags.
4. VERBATIM PROSE & HEADINGS: Preserve ALL body paragraphs, headings (## / ###), and lists on this page faithfully without summarizing or skipping text. Repair line-break hyphenated words and corrupted font glyphs.
5. ZERO LINKS: NEVER output Markdown hyperlinks ([text](url) or <url>). If a URL or DOI is visibly printed on this page, write it strictly as plain unlinked text.
6. Exclude repetitive running page headers/footers and standalone page numbers.
7. Output ONLY the raw Markdown for this single page — do NOT wrap the response in JSON or outer \`\`\`markdown fences.${draftBlock}`;

  const { response, modelUsed } = await generateContentWithRetry(
    {
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: singlePagePdfBase64,
            },
          },
          { text: prompt },
        ],
      },
      config: {
        temperature: 0.1,
      },
    },
    options
  );

  let md = (response.text || '').replace(/^\uFEFF/, '').trim();
  if (/^```(?:markdown|md)\s*\n/i.test(md) && /\n```\s*$/.test(md)) {
    md = md.replace(/^```(?:markdown|md)\s*\n/i, '').replace(/\n```\s*$/, '').trim();
  }
  const validation = validateRefinedPageMarkdown(md);
  if (!validation.ok) {
    throw new Error(
      `Transcrição inválida retornada para a página ${originalPageNumber} do PDF (${validation.reason}).`
    );
  }
  return { markdown: md, modelUsed };
}

/**
 * Validates that an AI-transcribed single PDF page is usable Markdown rather than
 * an empty string, a model refusal, or broken unbalanced display-math delimiters.
 */
export function validateRefinedPageMarkdown(md: string): { ok: boolean; reason?: string } {
  const clean = (md || '').trim();
  if (clean.length < 10) {
    return { ok: false, reason: 'conteúdo vazio ou muito curto' };
  }
  const head = clean.slice(0, 260).toLowerCase();
  if (
    /^(?:i['’]?m sorry|i cannot|i can['’]?t|sorry,?\s+i|as an ai|não consigo ler|não é possível ler|desculpe,?\s+não)/.test(
      head
    ) &&
    clean.length < 500
  ) {
    return { ok: false, reason: 'recusa do modelo ao ler o PDF' };
  }
  const displayMathDelimiters = clean.match(/(?<!\\)\$\$/g) || [];
  if (displayMathDelimiters.length % 2 !== 0) {
    return { ok: false, reason: 'delimitadores LaTeX $$ desbalanceados' };
  }
  return { ok: true };
}

function formatBaselineTetradForPrompt(items: TetradItem[]): string {
  const byQuad: Record<TetradQuadrant, TetradItem[]> = {
    enhances: [],
    reverses: [],
    retrieves: [],
    obsolesces: [],
  };
  for (const item of items) {
    byQuad[item.quadrant].push(item);
  }
  return (['enhances', 'reverses', 'retrieves', 'obsolesces'] as TetradQuadrant[])
    .map((q) => {
      const lines = byQuad[q]
        .map((it) => `  - [${it.id}] ${it.category ? `(${it.category}) ` : ''}${it.label}`)
        .join('\n');
      return `${q.toUpperCase()}:\n${lines}`;
    })
    .join('\n\n');
}

function formatBaselineTableForPrompt(rows: AugmentationRow[]): string {
  return rows
    .map(
      (r) =>
        `${r.code}. ${r.form}\n  Source (McLuhan's Tetrad — Table 9): ${r.tetradSource || 'Not specified'}\n  Challenge: ${r.originalChallenge}\n  Opportunity: ${r.originalOpportunity}`
    )
    .join('\n\n');
}

const SCREENING_PROTOCOL_PROMPT = `
=== SYSTEMATIC REVIEW SCREENING PROTOCOL (1ST PDF DECISION FLOWCHART) ===
Evaluate the paper strictly according to the two sequential screening questions from the GenAI Copilots in SDLC protocol:
- Q1: "Based on title, abstract and keywords provided is there a chance that the paper discusses the role and/or implications of GenAI or LLMs on the software development process or life-cycle?"
- Q2 (only relevant if Q1 is true): "Based on title, abstract and keywords provided does the paper utilize GenAI or LLMs as a tool to support or automate tasks along the software development process or life-cycle (and not as part of the resulting software system, product, or application)?"
- discussionScope:
  - "single_task": Passes Q1 AND Q2, and focuses on "Single Statements or Tasks" (e.g., narrow SE task evaluation, benchmark, code completion, unit test generation, automated program repair, single-task metric study).
  - "broader_discussion": Passes Q1 AND Q2, and offers a "Broader Discussion" addressing systemic impacts across the SDLC, human-AI collaboration, developer roles, sociotechnical trade-offs, ethics, governance, or the future of SE.
  - "out_of_scope": Fails Q1 OR fails Q2 (e.g., unrelated to GenAI in the SDLC, or uses GenAI only inside the resulting software product rather than as a tool supporting the software development process).
`;

export async function extractConclusionFromPdfWithGemini(
  pdfBase64: string,
  options?: GeminiExecutionOptions
): Promise<string> {
  const { response } = await generateContentWithRetry(
    {
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: pdfBase64,
            },
          },
          {
            text: 'Extract the verbatim Conclusion section (including Conclusions, Concluding Remarks, or Discussion & Future Work if merged with Conclusions) from this scientific paper. Do not include References, running page headers, or footers. Repair line-break hyphenated words. Return only the clean extracted text.',
          },
        ],
      },
    },
    options
  );
  return (response.text || '').trim();
}

export interface MissingSectionsAiInput {
  prunedMarkdownBody: string;
  detectedHeadings: string[];
  needIntroduction: boolean;
  needMethodology: boolean;
  needResults: boolean;
  needConclusion: boolean;
}

export interface MissingSectionsAiResult {
  introductionText: string;
  methodologyText: string;
  resultsText: string;
  conclusionText: string;
  hasExplicitConclusion: boolean;
  modelUsed: ModelUsedLabel;
}

/**
 * Selective AI fallback invoked ONLY when the deterministic structural .md parser
 * fails to locate one or more scientific sections (e.g. non-standard section naming).
 * Receives the Markdown body already pruned before References and Appendices.
 */
export async function extractMissingSectionsFromMarkdownWithGemini(
  input: MissingSectionsAiInput,
  options?: GeminiExecutionOptions
): Promise<MissingSectionsAiResult> {
  const body = input.prunedMarkdownBody.trim();
  if (body.length < 120) {
    return {
      introductionText: '',
      methodologyText: '',
      resultsText: '',
      conclusionText: '',
      hasExplicitConclusion: false,
      modelUsed: normalizeRequestedModel(options?.model),
    };
  }

  // Build a focused window of the pre-References/pre-Appendix Markdown body
  let excerpt = body;
  if (body.length > 28000) {
    const headPart = body.slice(0, 12000);
    const tailPart = body.slice(Math.max(12000, body.length - 16000));
    excerpt = `${headPart}\n\n[... TRECHO INTERMEDIÁRIO OMITIDO ...]\n\n${tailPart}`;
  }

  const requestedList = [
    input.needIntroduction ? 'Introduction' : null,
    input.needMethodology ? 'Methodology' : null,
    input.needResults ? 'Results / Discussion' : null,
    input.needConclusion ? 'Conclusion' : null,
  ]
    .filter(Boolean)
    .join(', ');

  const prompt = `You are a scientific document structure parser. The deterministic Markdown heading parser could not find the following section(s) under standard headings: ${requestedList}.

=== DETECTED HEADINGS IN THE .MD FILE ===
${input.detectedHeadings.length > 0 ? input.detectedHeadings.slice(0, 60).join('\n') : '(No standard Markdown headings detected)'}

=== MAIN PAPER BODY (.MD, ALREADY PRUNED BEFORE REFERENCES & APPENDICES) ===
${excerpt}

STRICT EXTRACTION RULES:
1. Extract ONLY the requested missing section(s) (${requestedList}) verbatim from the Markdown text above. For any section NOT requested, return "" (empty string).
2. NEVER extract text from Appendices, prompt templates (e.g., "{ TITLE }", "{ ABSTRACT }", "Prompts for GenAI Robots", "<Role>", "<Task>"), References, or Bibliographies.
3. For "conclusionText": ONLY extract it if the paper genuinely contains an explicit Conclusion / Concluding Remarks / Summary & Future Work section. If the paper does NOT have an explicit Conclusion section (for example, if it ends with a table, an appendix, or a mid-body section), you MUST return "" (empty string) for "conclusionText" and set "hasExplicitConclusion" to false. Never guess or slice random trailing paragraphs as a fake conclusion.`;

  const { parsed: rawParsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction:
          'You extract verbatim scientific sections from Markdown (.md) papers. Never fabricate text and never copy appendices, prompt templates, or bibliography entries into Conclusion.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            introductionText: {
              type: Type.STRING,
              description:
                'Verbatim Introduction section if requested and present in the main body; otherwise empty string "".',
            },
            methodologyText: {
              type: Type.STRING,
              description:
                'Verbatim Methodology / Study Design / Approach section if requested and present in the main body; otherwise empty string "".',
            },
            resultsText: {
              type: Type.STRING,
              description:
                'Verbatim Results / Findings / Evaluation / Discussion section if requested and present in the main body; otherwise empty string "".',
            },
            conclusionText: {
              type: Type.STRING,
              description:
                'Verbatim Conclusion / Concluding Remarks section if requested and explicitly present in the main body; MUST be empty string "" if the paper has no explicit Conclusion section.',
            },
            hasExplicitConclusion: {
              type: Type.BOOLEAN,
              description:
                'True ONLY if a genuine Conclusion / Concluding Remarks section was found in the main paper body.',
            },
          },
          required: [
            'introductionText',
            'methodologyText',
            'resultsText',
            'conclusionText',
            'hasExplicitConclusion',
          ],
        },
      },
    },
    (obj) => typeof obj === 'object' && obj !== null && 'hasExplicitConclusion' in obj,
    options
  );

  const parsed = rawParsed as {
    introductionText?: string;
    methodologyText?: string;
    resultsText?: string;
    conclusionText?: string;
    hasExplicitConclusion?: boolean;
  };

  const rawConclusion = input.needConclusion ? String(parsed.conclusionText || '').trim() : '';
  // Guard against any prompt-template leakage even from AI fallback
  const isPromptTemplateLeak =
    /\{\s*(?:TITLE|ABSTRACT|KEYWORDS)\s*\}/i.test(rawConclusion) ||
    /Prompts\s+for\s+GenAI\s+Robots/i.test(rawConclusion);

  const validConclusion =
    !isPromptTemplateLeak && parsed.hasExplicitConclusion && rawConclusion.length >= 80
      ? rawConclusion
      : '';

  return {
    introductionText: input.needIntroduction ? String(parsed.introductionText || '').trim() : '',
    methodologyText: input.needMethodology ? String(parsed.methodologyText || '').trim() : '',
    resultsText: input.needResults ? String(parsed.resultsText || '').trim() : '',
    conclusionText: validConclusion,
    hasExplicitConclusion: Boolean(validConclusion),
    modelUsed,
  };
}


/**
 * STAGE 1 (Isolated English Analytical Call):
 * Analyzes and screens the scientific paper strictly in academic English to eliminate
 * cross-lingual interference and context drift.
 */
export async function analyzeArticleConclusionEnglish(
  article: {
    title: string;
    authors?: string;
    year?: string;
    venue?: string;
    abstract?: string;
    keywords?: string;
    conclusionText: string;
  },
  options?: GeminiExecutionOptions
): Promise<ArticleAnalysis> {
  const prompt = `Analyze the CONCLUSION section (using Title, Abstract, and Keywords as context) of the scientific paper below for an academic literature update on "GenAI Copilots in SDLC".

=== PAPER METADATA ===
Title: ${article.title}
Authors: ${article.authors || 'Not provided'}
Year: ${article.year || 'Not provided'}
Venue: ${article.venue || 'Not provided'}
Keywords: ${article.keywords || 'Not provided'}
Abstract (context): ${article.abstract || 'Not provided'}

=== EXTRACTED CONCLUSION TEXT ===
${article.conclusionText.slice(0, 45000)}

${SCREENING_PROTOCOL_PROMPT}

=== BASELINE MCLUHAN TETRAD ===
${formatBaselineTetradForPrompt(BASELINE_TETRAD)}

=== BASELINE AUGMENTATION TABLE A1–A10 (WITH TABLE 9 TETRAD SOURCES) ===
${formatBaselineTableForPrompt(BASELINE_AUGMENTATION_TABLE)}

STRICT RULES:
1. Write ALL analytical text strictly in clear, precise academic ENGLISH. Do not switch languages.
2. First check coherence: verify whether the Extracted Conclusion Text actually corresponds to the Paper Title and Abstract above. If the text appears corrupted, boilerplate/paywall text, or from a different paper, explain briefly in "coherenceWarning"; otherwise return "" (empty string).
3. Spell out uncommon paper-specific acronyms in full when first mentioned in "summary" and "keyPoints" so every sentence is self-contained and unambiguous.
4. In "evidenceQuotes", cite 1 to 3 concise verbatim sentences/clauses directly from the conclusion.
5. In "classification", evaluate ONLY the 1st PDF screening protocol (q1Pass, q1Justification, q2Pass, q2Justification, discussionScope). If q1Pass is false OR q2Pass is false, discussionScope MUST be "out_of_scope".
6. In "tetradSignals", report only concepts genuinely evidenced by the conclusion. Use relation="reinforces" if it confirms an existing baseline item, "expands" if it broadens an existing item, or "new" ONLY for genuinely novel concepts absent from the baseline Tetrad.
7. In "tableSignals", link only to rows A1..A10 (or "NEW" if a genuinely new augmentation form appears) substantiated by the conclusion. Respect the Table 9 links to McLuhan's Tetrad. Set requiresTextUpdate=true only when the conclusion introduces a challenge or opportunity warranting an edit to the baseline table wording.`;

  const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction:
          'You are a senior Software Engineering researcher performing rigorous systematic literature coding. Always output valid JSON containing precise, self-contained academic English strictly grounded in the provided paper.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            coherenceWarning: {
              type: Type.STRING,
              description:
                'Empty string if the conclusion matches the title/abstract. Otherwise a brief English warning explaining the mismatch or extraction noise.',
            },
            summary: {
              type: Type.STRING,
              description:
                'Concise 2-3 sentence executive summary in clear academic English explaining what the paper concludes about GenAI/LLMs in SE/SDLC.',
            },
            keyPoints: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '3 to 6 self-contained academic English bullet points capturing the key conclusions.',
            },
            sdlcPhases: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description:
                'Impacted SDLC phases (e.g., Requirements, Design & Documentation, Implementation, Testing & QA, Maintenance, Project Management, Human & Team Factors).',
            },
            evidenceQuotes: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '1 to 3 short verbatim quotes extracted directly from the conclusion text.',
            },
            classification: {
              type: Type.OBJECT,
              properties: {
                q1Pass: {
                  type: Type.BOOLEAN,
                  description:
                    'True if there is a chance the paper discusses the role and/or implications of GenAI or LLMs on the software development process or life-cycle.',
                },
                q1Justification: {
                  type: Type.STRING,
                  description: 'One concise English sentence justifying Q1.',
                },
                q2Pass: {
                  type: Type.BOOLEAN,
                  description:
                    'True if the paper utilizes GenAI or LLMs as a tool to support or automate tasks along the SDLC (and not as part of the resulting software product).',
                },
                q2Justification: {
                  type: Type.STRING,
                  description: 'One concise English sentence justifying Q2.',
                },
                discussionScope: {
                  type: Type.STRING,
                  description: 'Must be one of: single_task, broader_discussion, out_of_scope',
                },
              },
              required: [
                'q1Pass',
                'q1Justification',
                'q2Pass',
                'q2Justification',
                'discussionScope',
              ],
            },
            tetradSignals: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  quadrant: {
                    type: Type.STRING,
                    description: 'enhances, reverses, retrieves, or obsolesces',
                  },
                  category: {
                    type: Type.STRING,
                    description: 'Subcategory (especially for enhances).',
                  },
                  item: {
                    type: Type.STRING,
                    description: 'Tetrad item label in English.',
                  },
                  relation: {
                    type: Type.STRING,
                    description: 'reinforces, expands, or new',
                  },
                  evidence: {
                    type: Type.STRING,
                    description: 'Concise English explanation of how the conclusion supports this signal.',
                  },
                },
                required: ['quadrant', 'item', 'relation', 'evidence'],
              },
            },
            tableSignals: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: {
                    type: Type.STRING,
                    description: 'A1..A10 or NEW',
                  },
                  suggestedTitle: {
                    type: Type.STRING,
                    description: 'Suggested title only when code is NEW.',
                  },
                  challengeEvidence: {
                    type: Type.STRING,
                    description: 'Concise English evidence on challenges from the conclusion.',
                  },
                  opportunityEvidence: {
                    type: Type.STRING,
                    description: 'Concise English evidence on opportunities from the conclusion.',
                  },
                  requiresTextUpdate: {
                    type: Type.BOOLEAN,
                    description: 'True only if the conclusion justifies modifying the baseline A1–A10 wording.',
                  },
                },
                required: ['code', 'challengeEvidence', 'opportunityEvidence', 'requiresTextUpdate'],
              },
            },
          },
          required: [
            'coherenceWarning',
            'summary',
            'keyPoints',
            'sdlcPhases',
            'evidenceQuotes',
            'classification',
            'tetradSignals',
            'tableSignals',
          ],
        },
      },
    },
    (obj) => typeof obj.summary === 'string' && obj.summary.trim().length > 10,
    options
  );

  const validQuadrants = new Set(['enhances', 'reverses', 'retrieves', 'obsolesces']);
  const validRelations = new Set(['reinforces', 'expands', 'new']);
  const validScopes = new Set<DiscussionScope>(['single_task', 'broader_discussion', 'out_of_scope']);

  const rawClass = (parsed.classification || {}) as Record<string, unknown>;
  const q1Pass = Boolean(rawClass.q1Pass);
  const q2Pass = Boolean(rawClass.q2Pass);
  const rawScope = String(rawClass.discussionScope || 'single_task').toLowerCase() as DiscussionScope;
  const resolvedScope: DiscussionScope =
    !q1Pass || !q2Pass
      ? 'out_of_scope'
      : validScopes.has(rawScope)
        ? rawScope
        : 'single_task';

  const classification: ArticleClassification = {
    q1Pass,
    q1Justification: String(rawClass.q1Justification || '').trim(),
    q2Pass,
    q2Justification: String(rawClass.q2Justification || '').trim(),
    discussionScope: resolvedScope,
  };

  const tetradSignals = Array.isArray(parsed.tetradSignals)
    ? parsed.tetradSignals
      .filter((s: Record<string, unknown>) => validQuadrants.has(String(s.quadrant).toLowerCase()))
      .map((s: Record<string, unknown>) => ({
        quadrant: String(s.quadrant).toLowerCase() as TetradQuadrant,
        category: s.category ? String(s.category) : undefined,
        item: String(s.item || ''),
        relation: validRelations.has(String(s.relation))
          ? (String(s.relation) as 'reinforces' | 'expands' | 'new')
          : 'reinforces',
        evidence: String(s.evidence || ''),
      }))
    : [];

  const tableSignals = Array.isArray(parsed.tableSignals)
    ? parsed.tableSignals.map((t: Record<string, unknown>) => ({
      code: String(t.code || 'A1').toUpperCase(),
      suggestedTitle: t.suggestedTitle ? String(t.suggestedTitle) : undefined,
      challengeEvidence: String(t.challengeEvidence || ''),
      opportunityEvidence: String(t.opportunityEvidence || ''),
      requiresTextUpdate: Boolean(t.requiresTextUpdate),
    }))
    : [];

  const summary = String(parsed.summary || '').trim();
  const keyPoints = Array.isArray(parsed.keyPoints)
    ? parsed.keyPoints.map((kp) => String(kp).trim()).filter(Boolean)
    : [];
  const coherenceWarning = String(parsed.coherenceWarning || '').trim() || undefined;

  const originalEnglish: ArticleEnglishSnapshot = {
    summary,
    keyPoints,
    classification,
    tetradSignals,
    tableSignals,
    coherenceWarning,
  };

  return {
    summary,
    keyPoints,
    sdlcPhases: Array.isArray(parsed.sdlcPhases)
      ? parsed.sdlcPhases.map((p) => String(p).trim()).filter(Boolean)
      : [],
    evidenceQuotes: Array.isArray(parsed.evidenceQuotes)
      ? parsed.evidenceQuotes.map((q) => String(q).trim()).filter(Boolean)
      : [],
    tetradSignals,
    tableSignals,
    classification,
    originalEnglish,
    coherenceWarning,
    modelUsed,
    analyzedAt: new Date().toISOString(),
  };
}



export interface SynthesisResponse {
  tetradChangeSummary: string;
  existingTetradUpdates: Array<{
    id: string;
    status: 'reinforced' | 'updated';
    updatedLabel?: string;
    changeExplanation: string;
    supportingArticleIds: string[];
  }>;
  newTetradItems: Array<{
    quadrant: TetradQuadrant;
    category?: string;
    label: string;
    changeExplanation: string;
    supportingArticleIds: string[];
  }>;
  tableChangeSummary: string;
  tableUpdates: Array<{
    code: string;
    hasChanges: boolean;
    proposedChallenge: string;
    proposedOpportunity: string;
    changeRationale: string;
    supportingArticleIds: string[];
  }>;
  newTableRows: Array<{
    code: string;
    form: string;
    tetradSource?: string;
    proposedChallenge: string;
    proposedOpportunity: string;
    changeRationale: string;
    supportingArticleIds: string[];
  }>;
  modelUsed?: ModelUsedLabel;
}

export interface StructuredSynthesisContext {
  projectName?: string;
  researchTopic?: string;
  researchObjective?: string;
  existingTetrad?: TetradItem[];
  existingTable?: AugmentationRow[];
}

export async function synthesizeTetradAndTable(
  analyzedArticles: ArticleRecord[],
  options?: GeminiExecutionOptions & StructuredSynthesisContext
): Promise<SynthesisResponse> {
  const existingTetrad = Array.isArray(options?.existingTetrad) ? options.existingTetrad : [];
  const existingTable = Array.isArray(options?.existingTable) ? options.existingTable : [];
  const isCleanSlate = existingTetrad.length === 0 && existingTable.length === 0;

  const topicLabel =
    options?.researchTopic?.trim() ||
    options?.projectName?.trim() ||
    'the research domain represented by the provided articles';
  const objectiveLabel =
    options?.researchObjective?.trim() ||
    'Synthesize empirical findings, recurring effects, methodological trade-offs, challenges, and research opportunities across the literature.';

  const compactEvidence = analyzedArticles
    .filter(
      (a) =>
        Boolean(a.analysis) ||
        a.questionValidation?.status === 'completed' ||
        (a.conclusionText || '').trim().length >= 60 ||
        (a.abstract || '').trim().length >= 60
    )
    .map((a) => ({
      id: a.id,
      title: a.title,
      year: a.year,
      venue: a.venue,
      citations: typeof a.citationCount === 'number' ? a.citationCount : undefined,
      compositeScore: a.scoreBreakdown?.totalScore,
      coherence: a.questionValidation?.coherence
        ? {
          overallStatus: a.questionValidation.coherence.overallStatus,
          overallSummary: a.questionValidation.coherence.overallSummary,
          coherenceGaps: a.questionValidation.coherence.coherenceGaps,
        }
        : undefined,
      validatedAnswers: (a.questionValidation?.answers || []).slice(0, 8).map((ans) => ({
        code: ans.questionCode,
        verdict: ans.verdict,
        justification: ans.justification,
      })),
      classification: a.analysis?.classification
        ? {
          q1Pass: a.analysis.classification.q1Pass,
          q2Pass: a.analysis.classification.q2Pass,
          discussionScope: a.analysis.classification.discussionScope,
        }
        : undefined,
      summary: a.analysis?.originalEnglish?.summary || a.analysis?.summary || undefined,
      keyPoints: a.analysis?.originalEnglish?.keyPoints || a.analysis?.keyPoints || undefined,
      tetradSignals:
        a.analysis?.originalEnglish?.tetradSignals || a.analysis?.tetradSignals || undefined,
      tableSignals:
        a.analysis?.originalEnglish?.tableSignals || a.analysis?.tableSignals || undefined,
      methodologyExcerpt: a.methodologyText ? a.methodologyText.slice(0, 650) : undefined,
      resultsExcerpt: a.resultsText ? a.resultsText.slice(0, 650) : undefined,
      conclusionOrAbstract: (a.conclusionText || a.abstract || '').slice(0, 850),
    }));

  const prompt = isCleanSlate
    ? `You are a senior academic researcher performing a domain-agnostic structured literature synthesis using McLuhan's Tetrad and a Synthesized Points Table.

=== RESEARCH CONTEXT ===
Research Topic: ${topicLabel}
Research Objective: ${objectiveLabel}

WRITE ALL TEXT FIELDS STRICTLY IN CLEAR, RIGOROUS ACADEMIC ENGLISH.

EXACT OBJECTIVES (CLEAN-SLATE INITIAL SYNTHESIS):
1. **Build McLuhan's Tetrad from Scratch**: Leave "existingTetradUpdates" as an empty array []. Populate "newTetradItems" with 3 to 5 crisp, evidence-grounded items for EACH of the four quadrants ("enhances", "reverses", "retrieves", "obsolesces") tailored strictly to the research topic and the provided papers.
   - For "enhances", assign meaningful domain-relevant "category" groupings (2 to 4 categories matching this research domain).
   - Provide a concise academic English "changeExplanation" grounding each item in the papers, and list ONLY valid article IDs from the provided dataset under "supportingArticleIds".
2. **Build the Synthesized Points Table from Scratch**: Leave "tableUpdates" as an empty array []. Populate "newTableRows" with 5 to 10 core synthesized dimensions numbered "P1", "P2", "P3", ... representing the key recurring themes, mechanisms, or forms evidenced by the papers.
   - For each row, provide:
     - "code": "P1", "P2", ...
     - "form": concise academic dimension title
     - "tetradSource": which McLuhan Tetrad quadrant(s) and concept(s) originate this dimension
     - "proposedChallenge": concise academic English synthesis of the main challenges, limitations, or methodological tensions
     - "proposedOpportunity": concise academic English synthesis of the main opportunities, validated benefits, or future research directions
     - "changeRationale": brief academic English explanation linking the evidence and coherence findings
     - "supportingArticleIds": ONLY valid article IDs from the provided list.

=== RESEARCH ARTICLES (${compactEvidence.length}) ===
${JSON.stringify(compactEvidence, null, 2).slice(0, 65000)}`
    : `You are a senior academic researcher consolidating new literature findings into an existing McLuhan's Tetrad and Synthesized Points Table.

=== RESEARCH CONTEXT ===
Research Topic: ${topicLabel}
Research Objective: ${objectiveLabel}

WRITE ALL TEXT FIELDS STRICTLY IN CLEAR, RIGOROUS ACADEMIC ENGLISH.

EXACT OBJECTIVES (INCREMENTAL UPDATE):
1. **Update McLuhan's Tetrad**: Compare the provided papers against the existing Tetrad items below.
   - For existing items supported by the papers, add an entry to "existingTetradUpdates" using the EXACT existing item ID, marking "reinforced" (concept confirmed with additional evidence) or "updated" (scope/label refined).
   - If a genuinely new effect emerges that is absent from the existing Tetrad, add it to "newTetradItems" with a concise academic English "changeExplanation".
   - Use ONLY article IDs present in the provided list under "supportingArticleIds".
2. **Update the Synthesized Points Table**: Evaluate each existing table row below while preserving alignment with McLuhan's Tetrad.
   - Only revise Challenge/Opportunity texts when new evidence genuinely warrants an update; rows may remain unchanged.
   - If papers do NOT justify altering a row's Challenge/Opportunity wording, set "hasChanges": false, preserve the EXACT existing wording in "proposedChallenge" and "proposedOpportunity", and explain in "changeRationale" why it was kept.
   - If solid evidence warrants updating the text, set "hasChanges": true, propose concise updated academic English text, and explain in "changeRationale" what changed and which articles support it.
   - Add entries to "newTableRows" (continuing the existing numbering sequence, e.g., next P# or A#) ONLY if a clearly distinct, recurring new dimension appears across the articles, specifying its originating Tetrad quadrant/item in "tetradSource".

=== EXISTING TETRAD ITEMS (${existingTetrad.length}) ===
${existingTetrad.length > 0 ? formatBaselineTetradForPrompt(existingTetrad) : '(Empty — create initial items in newTetradItems)'}

=== EXISTING SYNTHESIZED TABLE ROWS (${existingTable.length}) ===
${existingTable.length > 0 ? formatBaselineTableForPrompt(existingTable) : '(Empty — create initial rows P1..Pn in newTableRows)'}

=== RESEARCH ARTICLES (${compactEvidence.length}) ===
${JSON.stringify(compactEvidence, null, 2).slice(0, 65000)}`;

  const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction:
          'You are a senior academic researcher performing rigorous, domain-agnostic systematic literature synthesis using McLuhan\'s Tetrad and a Synthesized Points Table. Write every summary, label, rationale, challenge, and opportunity strictly in clear academic English, returning strictly valid JSON matching the schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            tetradChangeSummary: {
              type: Type.STRING,
              description:
                'Clear academic English synthesis explaining the Tetrad structure, key themes, or modifications.',
            },
            existingTetradUpdates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING, description: 'Exact existing Tetrad item ID' },
                  status: { type: Type.STRING, description: 'reinforced or updated' },
                  updatedLabel: {
                    type: Type.STRING,
                    description: 'Updated concise English label, only if status=updated',
                  },
                  changeExplanation: {
                    type: Type.STRING,
                    description: 'Academic English explanation of the reinforcement or modification.',
                  },
                  supportingArticleIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['id', 'status', 'changeExplanation', 'supportingArticleIds'],
              },
            },
            newTetradItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  quadrant: {
                    type: Type.STRING,
                    description: 'enhances, reverses, retrieves, or obsolesces',
                  },
                  category: {
                    type: Type.STRING,
                    description: 'Domain-appropriate category (especially for enhances)',
                  },
                  label: {
                    type: Type.STRING,
                    description: 'Concise academic English label for this Tetrad item',
                  },
                  changeExplanation: {
                    type: Type.STRING,
                    description: 'Clear academic English explanation grounding this item in the evidence.',
                  },
                  supportingArticleIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['quadrant', 'label', 'changeExplanation', 'supportingArticleIds'],
              },
            },
            tableChangeSummary: {
              type: Type.STRING,
              description: 'Academic English summary of the synthesized table points or updates.',
            },
            tableUpdates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING, description: 'Existing row code (e.g. P1 or A1)' },
                  hasChanges: { type: Type.BOOLEAN },
                  proposedChallenge: { type: Type.STRING },
                  proposedOpportunity: { type: Type.STRING },
                  changeRationale: { type: Type.STRING, description: 'Academic English rationale.' },
                  supportingArticleIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: [
                  'code',
                  'hasChanges',
                  'proposedChallenge',
                  'proposedOpportunity',
                  'changeRationale',
                  'supportingArticleIds',
                ],
              },
            },
            newTableRows: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING, description: 'e.g. P1, P2, or next sequential code' },
                  form: { type: Type.STRING, description: 'Concise dimension / synthesized point title' },
                  tetradSource: {
                    type: Type.STRING,
                    description: 'McLuhan Tetrad quadrant and concept originating this point.',
                  },
                  proposedChallenge: { type: Type.STRING },
                  proposedOpportunity: { type: Type.STRING },
                  changeRationale: { type: Type.STRING, description: 'Academic English rationale.' },
                  supportingArticleIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: [
                  'code',
                  'form',
                  'proposedChallenge',
                  'proposedOpportunity',
                  'changeRationale',
                  'supportingArticleIds',
                ],
              },
            },
          },
          required: [
            'tetradChangeSummary',
            'existingTetradUpdates',
            'newTetradItems',
            'tableChangeSummary',
            'tableUpdates',
            'newTableRows',
          ],
        },
      },
    },
    (obj) =>
      (typeof obj.tetradChangeSummary === 'string' && obj.tetradChangeSummary.trim().length > 0) ||
      (Array.isArray(obj.newTetradItems) && obj.newTetradItems.length > 0) ||
      (Array.isArray(obj.newTableRows) && obj.newTableRows.length > 0) ||
      (Array.isArray(obj.tableUpdates) && obj.tableUpdates.length > 0),
    options
  );

  return {
    tetradChangeSummary: String(parsed.tetradChangeSummary || '').trim(),
    existingTetradUpdates: Array.isArray(parsed.existingTetradUpdates)
      ? (parsed.existingTetradUpdates as SynthesisResponse['existingTetradUpdates'])
      : [],
    newTetradItems: Array.isArray(parsed.newTetradItems)
      ? (parsed.newTetradItems as SynthesisResponse['newTetradItems'])
      : [],
    tableChangeSummary: String(parsed.tableChangeSummary || '').trim(),
    tableUpdates: Array.isArray(parsed.tableUpdates)
      ? (parsed.tableUpdates as SynthesisResponse['tableUpdates'])
      : [],
    newTableRows: Array.isArray(parsed.newTableRows)
      ? (parsed.newTableRows as SynthesisResponse['newTableRows'])
      : [],
    modelUsed,
  };
}

const ALL_VALIDATION_FIELDS: ValidationFieldKey[] = [
  'title',
  'abstract',
  'keywords',
  'introduction',
  'methodology',
  'results',
  'resume',
  'conclusion',
];

const VALIDATION_FIELD_PROMPT_LABELS: Record<ValidationFieldKey, string> = {
  title: 'Title',
  abstract: 'Abstract',
  keywords: 'Keywords',
  introduction: 'Introduction / Objectives',
  methodology: 'Methodology',
  results: 'Results & Empirical Data',
  resume: 'Resume / Overview',
  conclusion: 'Conclusion',
};

export interface ValidateArticleQuestionsInput {
  article: {
    title?: string;
    abstract?: string;
    keywords?: string;
    introductionText?: string;
    methodologyText?: string;
    resultsText?: string;
    resumeText?: string;
    conclusionText?: string;
  };
  questions: ValidationQuestion[];
  defaultFields: ValidationFieldKey[];
}

export async function validateArticleQuestions(
  input: ValidateArticleQuestionsInput,
  options?: GeminiExecutionOptions
): Promise<{
  answers: QuestionValidationAnswer[];
  fieldsEvaluated: ValidationFieldKey[];
  modelUsed: ModelUsedLabel;
}> {
  const activeQuestions = input.questions.filter((q) => q.enabled && q.text.trim().length > 0);
  if (activeQuestions.length === 0) {
    throw new Error('Enable or add at least one validation question before running.');
  }

  const normalizeFields = (raw?: ValidationFieldKey[]): ValidationFieldKey[] => {
    if (!Array.isArray(raw)) return [];
    const unique: ValidationFieldKey[] = [];
    for (const f of raw) {
      if (ALL_VALIDATION_FIELDS.includes(f) && !unique.includes(f)) {
        unique.push(f);
      }
    }
    return unique;
  };

  const defaultFields = normalizeFields(input.defaultFields);

  const sectionContent: Record<ValidationFieldKey, string> = {
    title: String(input.article.title || '').trim().slice(0, 2000),
    abstract: String(input.article.abstract || '').trim().slice(0, 15000),
    keywords: String(input.article.keywords || '').trim().slice(0, 2500),
    introduction: String(input.article.introductionText || '').trim().slice(0, 45000),
    methodology: String(input.article.methodologyText || '').trim().slice(0, 45000),
    results: String(input.article.resultsText || '').trim().slice(0, 45000),
    resume: String(input.article.resumeText || '').trim().slice(0, 25000),
    conclusion: String(input.article.conclusionText || '').trim().slice(0, 45000),
  };

  const effectiveFieldsByQuestion = new Map<string, ValidationFieldKey[]>();
  const unionFields = new Set<ValidationFieldKey>();
  let anyUnrestricted = false;

  for (const q of activeQuestions) {
    const override = normalizeFields(q.fieldsOverride);
    const chosen = override.length > 0 ? override : defaultFields;
    effectiveFieldsByQuestion.set(q.id, chosen);
    if (chosen.length === 0) {
      anyUnrestricted = true;
    } else {
      chosen.forEach((f) => unionFields.add(f));
    }
  }

  const allowedSectionKeys: ValidationFieldKey[] = anyUnrestricted
    ? ALL_VALIDATION_FIELDS.filter((f) => sectionContent[f].length > 0)
    : ALL_VALIDATION_FIELDS.filter((f) => unionFields.has(f));

  const populatedAllowedKeys = allowedSectionKeys.filter((f) => sectionContent[f].length > 0);

  // If literally none of the requested sections have content, return an honest deterministic answer without calling the LLM
  if (populatedAllowedKeys.length === 0) {
    const missingList = allowedSectionKeys.length > 0 ? allowedSectionKeys : ALL_VALIDATION_FIELDS;
    const missingLabels = missingList.map((f) => VALIDATION_FIELD_PROMPT_LABELS[f]).join(', ');
    return {
      answers: activeQuestions.map((q) => {
        const reqFields = effectiveFieldsByQuestion.get(q.id) || [];
        return {
          questionId: q.id,
          questionCode: q.code,
          questionTextSnapshot: q.text.trim(),
          verdict: 'no',
          justification: `None of the selected sections (${missingLabels}) contain available text for this article. Scrape the article, upload a PDF, or select additional sections.`,
          evidenceQuote: '',
          evidenceSection: 'none',
          missingRequestedSections: reqFields.length > 0 ? reqFields : missingList,
        };
      }),
      fieldsEvaluated: [],
      modelUsed: normalizeRequestedModel(options?.model),
    };
  }

  const sectionsBlock = populatedAllowedKeys
    .map((key) => `=== SECTION: ${key.toUpperCase()} (${VALIDATION_FIELD_PROMPT_LABELS[key]}) ===\n${sectionContent[key]}`)
    .join('\n\n');

  const questionsBlock = activeQuestions
    .map((q) => {
      const reqFields = effectiveFieldsByQuestion.get(q.id) || [];
      const scopeDesc =
        reqFields.length === 0
          ? `ALL AVAILABLE SECTIONS (${populatedAllowedKeys.join(', ')})`
          : `STRICTLY ONLY: ${reqFields.join(', ')}`;
      const missingForQ =
        reqFields.length > 0 ? reqFields.filter((f) => sectionContent[f].length === 0) : [];
      return [
        `- ID: "${q.id}" | Code: "${q.code}"`,
        `  Question: ${q.text.trim()}`,
        q.criteria?.trim() ? `  Acceptance Criteria: ${q.criteria.trim()}` : null,
        `  Permitted Sections: ${scopeDesc}`,
        missingForQ.length > 0
          ? `  Note: These requested sections are EMPTY in this article: ${missingForQ.join(', ')}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  const systemInstruction = `You are a rigorous Systematic Literature Review (SLR) screening validator.
Your task is to evaluate whether a scientific article answers each user-defined research/screening question strictly based on the article sections provided.

STRICT RULES:
1. Evaluate EACH question independently using ONLY its Permitted Sections. Never rely on external knowledge or sections not permitted for that question.
2. Choose one of three verdicts:
   - "yes": The permitted sections clearly and directly answer or satisfy the question.
   - "partial": The permitted sections address the question only indirectly, partially, superficially, or with limited evidence.
   - "no": The permitted sections do NOT answer the question, contradict it, or lack sufficient text to verify it.
3. Write "justification" strictly in clear, objective academic English (1 to 3 sentences), citing concrete reasons from the permitted text. If key requested sections are missing/empty, explicitly note that.
4. Provide "evidenceQuote": a short verbatim excerpt (1 to 2 sentences, in the original language of the article) taken directly from the permitted section(s) that best supports your verdict. Leave empty ("") ONLY if no supporting quote exists.
5. Provide "evidenceSection": exact key among "title", "abstract", "keywords", "resume", "conclusion", "methodology", "multiple" (if combining 2+ permitted sections), or "none" (if no evidence found).
6. Return an entry for EVERY question ID listed.`;

  const prompt = `ARTICLE SECTIONS PROVIDED:
${sectionsBlock}

QUESTIONS TO VALIDATE:
${questionsBlock}

Return a JSON object containing an "answers" array with one item per question ID. Write all justifications strictly in academic English.`;

  const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            answers: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  questionId: { type: Type.STRING },
                  verdict: {
                    type: Type.STRING,
                    description: 'Must be exactly one of: yes, partial, no',
                  },
                  justification: {
                    type: Type.STRING,
                    description: 'Objective academic English justification.',
                  },
                  evidenceQuote: {
                    type: Type.STRING,
                    description: 'Verbatim excerpt extracted from the permitted article sections.',
                  },
                  evidenceSection: {
                    type: Type.STRING,
                    description:
                      'Exact section key: title, abstract, keywords, resume, conclusion, methodology, multiple, or none.',
                  },
                },
                required: [
                  'questionId',
                  'verdict',
                  'justification',
                  'evidenceQuote',
                  'evidenceSection',
                ],
              },
            },
          },
          required: ['answers'],
        },
      },
    },
    (obj) => Array.isArray(obj.answers) && obj.answers.length > 0,
    options
  );

  const rawAnswers = Array.isArray(parsed.answers)
    ? (parsed.answers as Array<Record<string, unknown>>)
    : [];
  const answerById = new Map<string, Record<string, unknown>>();
  rawAnswers.forEach((item) => {
    const id = String(item?.questionId || '').trim();
    if (id) answerById.set(id, item);
  });

  const validSections = new Set<string>([...ALL_VALIDATION_FIELDS, 'multiple', 'none']);

  const normalizedAnswers: QuestionValidationAnswer[] = activeQuestions.map((q, idx) => {
    const raw = answerById.get(q.id) || rawAnswers[idx] || {};
    const rawVerdict = String(raw.verdict || '').toLowerCase().trim();
    const verdict: ValidationVerdict =
      rawVerdict === 'yes' || rawVerdict === 'sim'
        ? 'yes'
        : rawVerdict === 'partial' || rawVerdict === 'parcial'
          ? 'partial'
          : 'no';

    const rawSec = String(raw.evidenceSection || 'none').toLowerCase().trim();
    const evidenceSection = (
      validSections.has(rawSec) ? rawSec : 'none'
    ) as QuestionValidationAnswer['evidenceSection'];

    const reqFields = effectiveFieldsByQuestion.get(q.id) || [];
    const missingRequestedSections =
      reqFields.length > 0 ? reqFields.filter((f) => sectionContent[f].length === 0) : [];

    return {
      questionId: q.id,
      questionCode: q.code,
      questionTextSnapshot: q.text.trim(),
      verdict,
      justification:
        String(raw.justification || '').trim() ||
        'Unable to generate a detailed justification for this question.',
      evidenceQuote: String(raw.evidenceQuote || '').trim(),
      evidenceSection,
      missingRequestedSections:
        missingRequestedSections.length > 0 ? missingRequestedSections : undefined,
    };
  });

  return {
    answers: normalizedAnswers,
    fieldsEvaluated: populatedAllowedKeys,
    modelUsed,
  };
}

// ============================================================================
// Unified Validator: Custom Research Questions + Full-Article Scientific Coherence
// ============================================================================
export interface ValidateArticleUnifiedInput {
  projectContext: {
    name?: string;
    researchTopic?: string;
    researchObjective?: string;
  };
  article: {
    title?: string;
    abstract?: string;
    keywords?: string;
    introductionText?: string;
    methodologyText?: string;
    resultsText?: string;
    resumeText?: string;
    conclusionText?: string;
    fullMarkdown?: string;
    markdownSource?: MarkdownSourceMode;
  };
  questions: ValidationQuestion[];
  coherenceCriteria: CoherenceCriterion[];
  defaultFields: ValidationFieldKey[];
}

const MAX_FULL_MARKDOWN_VALIDATION_CHARS = 180_000;

export async function validateArticleUnified(
  input: ValidateArticleUnifiedInput,
  options?: GeminiExecutionOptions
): Promise<{
  answers: QuestionValidationAnswer[];
  coherence?: CoherenceEvaluation;
  fieldsEvaluated: ValidationFieldKey[];
  modelUsed: ModelUsedLabel;
}> {
  const activeQuestions = (input.questions || []).filter(
    (q) => q.enabled && q.text.trim().length > 0
  );
  const activeCriteria = (input.coherenceCriteria || []).filter(
    (c) => c.enabled && c.label.trim().length > 0
  );

  if (activeQuestions.length === 0 && activeCriteria.length === 0) {
    throw new Error('Enable at least one validation question or coherence criterion before running.');
  }

  const normalizeFields = (raw?: ValidationFieldKey[]): ValidationFieldKey[] => {
    if (!Array.isArray(raw)) return [];
    const unique: ValidationFieldKey[] = [];
    for (const f of raw) {
      if (ALL_VALIDATION_FIELDS.includes(f) && !unique.includes(f)) {
        unique.push(f);
      }
    }
    return unique;
  };

  const defaultFields = normalizeFields(input.defaultFields);

  const rawFullMarkdown = String(input.article.fullMarkdown || '').trim();
  const hasFullMarkdown = rawFullMarkdown.length >= 40;
  const fullMarkdownBody = hasFullMarkdown
    ? rawFullMarkdown.slice(0, MAX_FULL_MARKDOWN_VALIDATION_CHARS)
    : '';

  const sectionContent: Record<ValidationFieldKey, string> = {
    title: String(input.article.title || '').trim().slice(0, 2000),
    abstract: String(input.article.abstract || '').trim().slice(0, 15000),
    keywords: String(input.article.keywords || '').trim().slice(0, 2500),
    introduction: String(input.article.introductionText || '').trim().slice(0, 45000),
    methodology: String(input.article.methodologyText || '').trim().slice(0, 45000),
    results: String(input.article.resultsText || '').trim().slice(0, 45000),
    resume: String(input.article.resumeText || '').trim().slice(0, 25000),
    conclusion: String(input.article.conclusionText || '').trim().slice(0, 45000),
  };

  // Automatic server-side structural extraction from fullMarkdown if body sections were not yet extracted
  if (
    hasFullMarkdown &&
    !sectionContent.introduction &&
    !sectionContent.methodology &&
    !sectionContent.results &&
    !sectionContent.conclusion
  ) {
    const parsedFromMd = extractSectionsFromMarkdown(rawFullMarkdown);
    sectionContent.introduction = (parsedFromMd.introductionText || '').trim().slice(0, 45000);
    sectionContent.methodology = (parsedFromMd.methodologyText || '').trim().slice(0, 45000);
    sectionContent.results = (parsedFromMd.resultsText || '').trim().slice(0, 45000);
    sectionContent.resume = (parsedFromMd.resumeText || '').trim().slice(0, 25000);
    sectionContent.conclusion = (parsedFromMd.conclusionText || '').trim().slice(0, 45000);
  }

  const populatedAllKeys: ValidationFieldKey[] = ALL_VALIDATION_FIELDS.filter(
    (f) => sectionContent[f].length > 0
  );

  if (!hasFullMarkdown && populatedAllKeys.length === 0) {
    return {
      answers: activeQuestions.map((q) => ({
        questionId: q.id,
        questionCode: q.code,
        questionTextSnapshot: q.text.trim(),
        verdict: 'no',
        justification:
          'No article sections or Markdown document contain available text. Download the paper PDF in Stage 2 or populate the article sections.',
        evidenceQuote: '',
        evidenceSection: 'none',
      })),
      coherence:
        activeCriteria.length > 0
          ? {
            overallStatus: 'incoherent',
            overallSummary:
              'Insufficient article text to evaluate methodological and empirical coherence.',
            dimensions: activeCriteria.map((c) => ({
              criterionId: c.id,
              code: c.code,
              label: c.label,
              status: 'incoherent',
              justification: 'No text available in this article to inspect.',
              evidenceQuote: '',
              evidenceSection: 'none',
            })),
            coherenceGaps: ['Full Markdown document and abstract sections are missing.'],
          }
          : undefined,
      fieldsEvaluated: [],
      modelUsed: normalizeRequestedModel(options?.model),
    };
  }

  const effectiveFieldsByQuestion = new Map<string, ValidationFieldKey[]>();
  const unionSelectedSet = new Set<ValidationFieldKey>();
  let anyQuestionUnrestricted = activeQuestions.length === 0;
  for (const q of activeQuestions) {
    const override = normalizeFields(q.fieldsOverride);
    const eff = override.length > 0 ? override : defaultFields;
    effectiveFieldsByQuestion.set(q.id, eff);
    if (eff.length === 0) {
      anyQuestionUnrestricted = true;
    } else {
      for (const f of eff) unionSelectedSet.add(f);
    }
  }

  const unionSelectedFields = ALL_VALIDATION_FIELDS.filter((f) => unionSelectedSet.has(f));
  const useStrictlySelectedExtractedSections =
    !anyQuestionUnrestricted &&
    activeCriteria.length === 0 &&
    unionSelectedFields.some((f) => sectionContent[f].length > 0);

  const selectedExtractedBlock = (
    useStrictlySelectedExtractedSections ? unionSelectedFields : populatedAllKeys
  )
    .filter((key) => sectionContent[key].length > 0)
    .map(
      (key) =>
        `=== SECTION: ${key.toUpperCase()} (${VALIDATION_FIELD_PROMPT_LABELS[key]}) ===\n${sectionContent[key]}`
    )
    .join('\n\n');

  const articleContentBlock = useStrictlySelectedExtractedSections
    ? selectedExtractedBlock
    : hasFullMarkdown
      ? `${selectedExtractedBlock ? `${selectedExtractedBlock}\n\n` : ''}=== FULL ARTICLE MARKDOWN (.MD) DOCUMENT (COMPLETE PAPER INCLUDING HEADINGS, TABLES, FORMULAS, DISCUSSION & LIMITATIONS) ===\n${fullMarkdownBody}`
      : selectedExtractedBlock;

  const questionsBlock = activeQuestions
    .map((q) => {
      const reqFields = effectiveFieldsByQuestion.get(q.id) || [];
      const scopeDesc =
        reqFields.length === 0
          ? hasFullMarkdown
            ? 'ENTIRE FULL MARKDOWN DOCUMENT (all sections, tables, formulas, discussion, limitations, and conclusions)'
            : `ALL AVAILABLE SECTIONS (${populatedAllKeys.join(', ')})`
          : `STRICTLY ONLY EXTRACTED SECTIONS: ${reqFields.join(', ')}`;
      const missingForQ =
        reqFields.length > 0 ? reqFields.filter((f) => sectionContent[f].length === 0) : [];
      return [
        `- ID: "${q.id}" | Code: "${q.code}"`,
        `  Question: ${q.text.trim()}`,
        q.criteria?.trim() ? `  Acceptance Criteria: ${q.criteria.trim()}` : null,
        `  Permitted Scope: ${scopeDesc}`,
        missingForQ.length > 0
          ? `  Note: Empty or absent sections in this paper: ${missingForQ.join(', ')}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  const coherenceBlock = activeCriteria
    .map(
      (c) =>
        `- Criterion ID: "${c.id}" | Code: "${c.code}" | Dimension: ${c.label}\n  Evaluation Requirement: ${c.description}`
    )
    .join('\n');

  const projectContextBlock = [
    input.projectContext.name ? `Project Title: ${input.projectContext.name}` : '',
    input.projectContext.researchTopic
      ? `Research Topic / Domain: ${input.projectContext.researchTopic}`
      : '',
    input.projectContext.researchObjective
      ? `Core Research Objective: ${input.projectContext.researchObjective}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const systemInstruction = `You are a rigorous senior academic reviewer performing a unified systematic-review evaluation in academic English.
You have TWO tasks in a single JSON response:
1. CUSTOM SCREENING QUESTIONS: For each question ID, evaluate ONLY its Permitted Scope (when evaluating the full Markdown document, use headings, data tables, formulas, discussion, limitations, and conclusions as evidence) and return verdict ("yes" | "partial" | "no"), objective academic English justification (1-3 sentences), verbatim evidenceQuote, and evidenceSection.
2. SCIENTIFIC COHERENCE AUDIT: Inspect the ENTIRE paper (objectives, methodology, empirical data tables, mathematical formulas/results, discussion, threats to validity/limitations, and conclusions) to audit whether the article forms a scientifically coherent, interlocked study aligned with the research project's topic and objective:
   - Check not just whether a tool, method, or concept is mentioned, but HOW it was used, what empirical DATA, tables, or formulas substantiate it, whether the METHODOLOGY is transparent and appropriate, and whether Objectives -> Methodology -> Data/Results -> Conclusion logically tie together without unsupported leaps.
   - For each coherence criterion, assign status: "coherent" (strong, explicit alignment and evidence), "partial" (incomplete details, missing methodological transparency, or only abstract-level evidence), or "incoherent" (superficial mention only, disconnected claims, missing empirical backing, or off-topic).
   - Provide an overallStatus ("coherent" | "partial" | "incoherent"), a concise overallSummary (2-3 sentences), and a coherenceGaps array listing concrete breaks/weaknesses (empty array if strongly coherent).
All text outputs must be in crisp, objective academic English. evidenceSection must be one of: title, abstract, keywords, introduction, methodology, results, resume, conclusion, multiple, none.`;

  const prompt = `${projectContextBlock ? `RESEARCH PROJECT CONTEXT:\n${projectContextBlock}\n\n` : ''}${hasFullMarkdown ? 'FULL ARTICLE CONTENT (MARKDOWN):' : 'ARTICLE SECTIONS AVAILABLE:'}
${articleContentBlock}

${activeQuestions.length > 0 ? `PART 1 — CUSTOM QUESTIONS TO VALIDATE:\n${questionsBlock}\n` : 'PART 1 — No custom questions requested (return empty answers array).\n'}
${activeCriteria.length > 0 ? `PART 2 — SCIENTIFIC COHERENCE CRITERIA TO AUDIT:\n${coherenceBlock}\n` : 'PART 2 — No coherence criteria requested.\n'}
Return valid JSON adhering strictly to the schema.`;

  const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            answers: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  questionId: { type: Type.STRING },
                  verdict: { type: Type.STRING },
                  justification: { type: Type.STRING },
                  evidenceQuote: { type: Type.STRING },
                  evidenceSection: { type: Type.STRING },
                },
                required: [
                  'questionId',
                  'verdict',
                  'justification',
                  'evidenceQuote',
                  'evidenceSection',
                ],
              },
            },
            coherence: {
              type: Type.OBJECT,
              properties: {
                overallStatus: { type: Type.STRING },
                overallSummary: { type: Type.STRING },
                coherenceGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
                dimensions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      criterionId: { type: Type.STRING },
                      status: { type: Type.STRING },
                      justification: { type: Type.STRING },
                      evidenceQuote: { type: Type.STRING },
                      evidenceSection: { type: Type.STRING },
                    },
                    required: [
                      'criterionId',
                      'status',
                      'justification',
                      'evidenceQuote',
                      'evidenceSection',
                    ],
                  },
                },
              },
              required: ['overallStatus', 'overallSummary', 'coherenceGaps', 'dimensions'],
            },
          },
          required: ['answers', 'coherence'],
        },
      },
    },
    (obj) => Array.isArray(obj.answers),
    options
  );

  const validSections = new Set<string>([...ALL_VALIDATION_FIELDS, 'multiple', 'none']);

  const rawAnswers = Array.isArray(parsed.answers)
    ? (parsed.answers as Array<Record<string, unknown>>)
    : [];
  const answerById = new Map<string, Record<string, unknown>>();
  rawAnswers.forEach((item) => {
    const id = String(item?.questionId || '').trim();
    if (id) answerById.set(id, item);
  });

  const normalizedAnswers: QuestionValidationAnswer[] = activeQuestions.map((q, idx) => {
    const raw = answerById.get(q.id) || rawAnswers[idx] || {};
    const v = String(raw.verdict || '').toLowerCase().trim();
    const verdict: ValidationVerdict = v === 'yes' ? 'yes' : v === 'partial' ? 'partial' : 'no';
    const rawSec = String(raw.evidenceSection || 'none').toLowerCase().trim();
    const evidenceSection = (
      validSections.has(rawSec) ? rawSec : 'none'
    ) as QuestionValidationAnswer['evidenceSection'];
    const reqFields = effectiveFieldsByQuestion.get(q.id) || [];
    const missingRequestedSections =
      reqFields.length > 0 ? reqFields.filter((f) => sectionContent[f].length === 0) : [];

    return {
      questionId: q.id,
      questionCode: q.code,
      questionTextSnapshot: q.text.trim(),
      verdict,
      justification:
        String(raw.justification || '').trim() ||
        'Unable to generate a detailed justification for this question.',
      evidenceQuote: String(raw.evidenceQuote || '').trim(),
      evidenceSection,
      missingRequestedSections:
        missingRequestedSections.length > 0 ? missingRequestedSections : undefined,
    };
  });

  let coherence: CoherenceEvaluation | undefined;
  if (activeCriteria.length > 0) {
    const rawCoh = (parsed.coherence || {}) as Record<string, unknown>;
    const rawDims = Array.isArray(rawCoh.dimensions)
      ? (rawCoh.dimensions as Array<Record<string, unknown>>)
      : [];
    const dimById = new Map<string, Record<string, unknown>>();
    rawDims.forEach((d) => {
      const id = String(d?.criterionId || '').trim();
      if (id) dimById.set(id, d);
    });

    const parseStatus = (val: unknown): CoherenceStatus => {
      const s = String(val || '').toLowerCase().trim();
      if (s === 'coherent') return 'coherent';
      if (s === 'partial') return 'partial';
      return 'incoherent';
    };

    const dimensions: CoherenceDimensionResult[] = activeCriteria.map((c, idx) => {
      const raw = dimById.get(c.id) || rawDims[idx] || {};
      const rawSec = String(raw.evidenceSection || 'none').toLowerCase().trim();
      return {
        criterionId: c.id,
        code: c.code,
        label: c.label,
        status: parseStatus(raw.status),
        justification:
          String(raw.justification || '').trim() ||
          'Unable to verify this coherence dimension from available sections.',
        evidenceQuote: String(raw.evidenceQuote || '').trim(),
        evidenceSection: (validSections.has(rawSec)
          ? rawSec
          : 'none') as CoherenceDimensionResult['evidenceSection'],
      };
    });

    const rawGaps = Array.isArray(rawCoh.coherenceGaps)
      ? (rawCoh.coherenceGaps as unknown[])
        .map((g) => String(g || '').trim())
        .filter(Boolean)
      : [];

    coherence = {
      overallStatus: parseStatus(rawCoh.overallStatus),
      overallSummary:
        String(rawCoh.overallSummary || '').trim() ||
        'Coherence audit completed across the available article sections.',
      dimensions,
      coherenceGaps: rawGaps,
    };
  }

  return {
    answers: normalizedAnswers,
    coherence,
    fieldsEvaluated: populatedAllKeys,
    modelUsed,
  };
}

// ============================================================================
// Base / Anchor PDF Framework Extraction (Generalist Synthesis Studio)
// ============================================================================
export async function extractFrameworkFromBasePdf(
  input: {
    filename: string;
    documentText: string;
    researchTopic?: string;
    researchObjective?: string;
  },
  options?: GeminiExecutionOptions
): Promise<Omit<BaseDocumentSpec, 'id' | 'uploadedAt'>> {
  const excerpt = input.documentText.trim().slice(0, 26000);
  if (excerpt.length < 100) {
    throw new Error('Base document text is too short to extract a conceptual framework.');
  }

  const systemInstruction = `You are a senior research methodologist. Given a foundational/anchor academic paper (PDF text), extract its conceptual framework so a researcher can use it to structure a systematic review and compare new literature against it.
Output strictly in crisp academic English:
- title: The paper's clean title.
- summary: Concise 2-4 sentence summary of the paper's core framework, taxonomy, or research model.
- extractedDimensions: 4 to 10 key analytical themes/dimensions identified in the anchor paper.
- suggestedColumns: 4 to 7 comparative evidence table columns tailored to compare new studies against this anchor paper (each with label + concise description).
- suggestedBuckets: 3 to 6 framework buckets or quadrants (e.g., taxonomy categories, 4 quadrants, or lifecycle axes) with title + subtitle.
- suggestedQuestions: 3 to 5 screening/validation research questions (code Q1..Qn, text, criteria) to check whether candidate papers rigorously address and extend this topic.`;

  const prompt = `${input.researchTopic ? `Project Topic: ${input.researchTopic}\n` : ''}${input.researchObjective ? `Project Objective: ${input.researchObjective}\n` : ''
    }Filename: ${input.filename}

ANCHOR PAPER TEXT EXCERPT:
${excerpt}

Extract the structured conceptual framework JSON.`;

  const { parsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            summary: { type: Type.STRING },
            extractedDimensions: { type: Type.ARRAY, items: { type: Type.STRING } },
            suggestedColumns: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  description: { type: Type.STRING },
                },
                required: ['label', 'description'],
              },
            },
            suggestedBuckets: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  subtitle: { type: Type.STRING },
                },
                required: ['title', 'subtitle'],
              },
            },
            suggestedQuestions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING },
                  text: { type: Type.STRING },
                  criteria: { type: Type.STRING },
                },
                required: ['code', 'text', 'criteria'],
              },
            },
          },
          required: [
            'title',
            'summary',
            'extractedDimensions',
            'suggestedColumns',
            'suggestedBuckets',
            'suggestedQuestions',
          ],
        },
      },
    },
    (obj) => typeof obj.title === 'string' && Array.isArray(obj.suggestedColumns),
    options
  );

  return {
    filename: input.filename,
    title: String(parsed.title || input.filename).trim(),
    summary: String(parsed.summary || '').trim(),
    extractedDimensions: Array.isArray(parsed.extractedDimensions)
      ? (parsed.extractedDimensions as unknown[]).map((d) => String(d).trim()).filter(Boolean)
      : [],
    suggestedColumns: Array.isArray(parsed.suggestedColumns)
      ? (parsed.suggestedColumns as Array<Record<string, unknown>>)
        .map((c) => ({
          label: String(c.label || '').trim(),
          description: String(c.description || '').trim(),
        }))
        .filter((c) => c.label.length > 0)
      : [],
    suggestedBuckets: Array.isArray(parsed.suggestedBuckets)
      ? (parsed.suggestedBuckets as Array<Record<string, unknown>>)
        .map((b) => ({
          title: String(b.title || '').trim(),
          subtitle: String(b.subtitle || '').trim(),
        }))
        .filter((b) => b.title.length > 0)
      : [],
    suggestedQuestions: Array.isArray(parsed.suggestedQuestions)
      ? (parsed.suggestedQuestions as Array<Record<string, unknown>>)
        .map((q, i) => ({
          code: String(q.code || `Q${i + 1}`).trim(),
          text: String(q.text || '').trim(),
          criteria: String(q.criteria || '').trim(),
        }))
        .filter((q) => q.text.length > 0)
      : [],
  };
}

// ============================================================================
// Dynamic Custom Synthesis View Generator (Comparative Table OR Framework Board)
// ============================================================================
export async function synthesizeCustomView(
  input: {
    projectContext: {
      name: string;
      researchTopic: string;
      researchObjective: string;
    };
    view: CustomSynthesisView;
    articles: ArticleRecord[];
  },
  options?: GeminiExecutionOptions
): Promise<{
  changeSummary: string;
  tableEntries?: SynthesisTableEntry[];
  boardEntries?: SynthesisBoardEntry[];
  modelUsed: ModelUsedLabel;
}> {
  const usableArticles = input.articles.slice(0, 60);
  if (usableArticles.length === 0) {
    throw new Error('Provide at least one article with extracted text or validation results.');
  }

  const articlesDigest = usableArticles
    .map((a) => {
      const parts = [
        `[${a.id}] (Row ${a.rowIndex}) ${a.title} (${a.year || 'n.d.'}, ${a.venue || 'Unknown venue'}, Citations: ${typeof a.citationCount === 'number' ? a.citationCount : 'n/a'
        })`,
      ];
      if (a.abstract) parts.push(`Abstract: ${a.abstract.slice(0, 600)}`);
      if (a.methodologyText) parts.push(`Methodology: ${a.methodologyText.slice(0, 700)}`);
      if (a.resultsText) parts.push(`Results: ${a.resultsText.slice(0, 700)}`);
      if (a.conclusionText) parts.push(`Conclusion: ${a.conclusionText.slice(0, 700)}`);
      if (a.analysis?.summary) parts.push(`Summary: ${a.analysis.summary}`);
      if (a.questionValidation?.coherence) {
        parts.push(
          `Coherence (${a.questionValidation.coherence.overallStatus}): ${a.questionValidation.coherence.overallSummary}`
        );
      }
      if (a.questionValidation?.answers?.length) {
        parts.push(
          `Validation: ${a.questionValidation.answers
            .map((ans) => `${ans.questionCode}=${ans.verdict}`)
            .join(', ')}`
        );
      }
      return parts.join('\n');
    })
    .join('\n\n---\n\n');

  if (input.view.kind === 'table') {
    const columns = input.view.columns || [];
    if (columns.length === 0) {
      throw new Error('Add at least one column to this comparative table before synthesizing.');
    }

    const colSpec = columns
      .map((c) => `- Column ID "${c.id}": ${c.label} (${c.description || 'Extract concisely'})`)
      .join('\n');

    const systemInstruction = `You are a systematic literature review synthesizer. Populate a comparative evidence table strictly in concise academic English based ONLY on the provided articles.
For EACH article provided, extract a crisp, factual cell value for EVERY column ID listed. Never fabricate data—if an article does not report information for a column, write "Not reported". Also write a concise 1-sentence rationale per article and an overall changeSummary (2-3 sentences).`;

    const prompt = `PROJECT: ${input.projectContext.name}
TOPIC: ${input.projectContext.researchTopic || 'General academic research'}
OBJECTIVE: ${input.projectContext.researchObjective || 'Synthesize evidence across studies'}

VIEW: ${input.view.title} — ${input.view.description}
COLUMNS TO POPULATE:
${colSpec}

ARTICLES (${usableArticles.length}):
${articlesDigest}

Return JSON with "changeSummary" and "rows" (one row per articleId with "cellValues" array of {columnId, value}).`;

    const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
      {
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              changeSummary: { type: Type.STRING },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    articleId: { type: Type.STRING },
                    rationale: { type: Type.STRING },
                    cellValues: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          columnId: { type: Type.STRING },
                          value: { type: Type.STRING },
                        },
                        required: ['columnId', 'value'],
                      },
                    },
                  },
                  required: ['articleId', 'rationale', 'cellValues'],
                },
              },
            },
            required: ['changeSummary', 'rows'],
          },
        },
      },
      (obj) => Array.isArray(obj.rows),
      options
    );

    const existingByArticle = new Map(
      (input.view.tableEntries || []).map((e) => [e.articleId || e.code, e])
    );
    const articleById = new Map(usableArticles.map((a) => [a.id, a]));
    const rawRows = Array.isArray(parsed.rows)
      ? (parsed.rows as Array<Record<string, unknown>>)
      : [];

    const tableEntries: SynthesisTableEntry[] = rawRows.map((row, idx) => {
      const artId = String(row.articleId || usableArticles[idx]?.id || `ROW-${idx + 1}`).trim();
      const art = articleById.get(artId);
      const prev = existingByArticle.get(artId);
      const nextCells: Record<string, string> = {};
      const cellArr = Array.isArray(row.cellValues)
        ? (row.cellValues as Array<Record<string, unknown>>)
        : [];
      for (const c of cellArr) {
        const cid = String(c.columnId || '').trim();
        if (cid) nextCells[cid] = String(c.value || '').trim();
      }

      const prevCells = prev?.cells || {};
      const hadPrevious = Boolean(prev && Object.keys(prevCells).length > 0);
      const changed =
        !hadPrevious ||
        columns.some((col) => (prevCells[col.id] || '').trim() !== (nextCells[col.id] || '').trim());

      return {
        id: prev?.id || `row-${artId}`,
        articleId: artId,
        code: art ? `${art.id} (R${art.rowIndex})` : artId,
        title: art?.title || prev?.title || artId,
        cells: hadPrevious ? prevCells : nextCells,
        proposedCells: nextCells,
        hasChanges: changed,
        rationale: String(row.rationale || '').trim(),
        supportingArticleIds: art ? [art.id] : [],
        decision: hadPrevious && changed ? 'pending' : 'accepted',
      };
    });

    return {
      changeSummary: String(parsed.changeSummary || 'Comparative table synthesized in English.').trim(),
      tableEntries,
      modelUsed,
    };
  }

  // Board / Framework synthesis (N buckets or 2x2 quadrants)
  const buckets = input.view.buckets || [];
  if (buckets.length === 0) {
    throw new Error('Add at least one bucket/quadrant to this framework board before synthesizing.');
  }

  const bucketSpec = buckets
    .map((b) => `- Bucket ID "${b.id}": ${b.title} (${b.subtitle || ''})`)
    .join('\n');

  const existingItems = (input.view.boardEntries || [])
    .map((e) => `- [${e.id}] Bucket "${e.bucketId}": ${e.label} (${e.status})`)
    .join('\n');

  const systemInstruction = `You are a systematic review framework synthesizer. Synthesize recurring themes, findings, risks, methods, or insights from the articles into the user's defined framework buckets strictly in academic English.
Every synthesized item MUST cite concrete supportingArticleIds from the provided list (e.g. ["ART-001", "ART-004"]). Keep existing baseline items when still supported ("reinforced"), refine them if evidence expands them ("updated"), and add genuinely novel recurring themes ("new").`;

  const prompt = `PROJECT: ${input.projectContext.name}
TOPIC: ${input.projectContext.researchTopic || 'General academic research'}
OBJECTIVE: ${input.projectContext.researchObjective || 'Synthesize evidence across studies'}

FRAMEWORK BOARD: ${input.view.title} — ${input.view.description}
BUCKETS:
${bucketSpec}

EXISTING ITEMS:
${existingItems || '(None yet — synthesize initial themes directly from the articles.)'}

ARTICLES (${usableArticles.length}):
${articlesDigest}

Return JSON with "changeSummary" and "items" array.`;

  const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            changeSummary: { type: Type.STRING },
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  bucketId: { type: Type.STRING },
                  category: { type: Type.STRING },
                  label: { type: Type.STRING },
                  status: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                  supportingArticleIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['bucketId', 'label', 'status', 'explanation', 'supportingArticleIds'],
              },
            },
          },
          required: ['changeSummary', 'items'],
        },
      },
    },
    (obj) => Array.isArray(obj.items),
    options
  );

  const validBucketIds = new Set(buckets.map((b) => b.id));
  const validArticleIds = new Set(usableArticles.map((a) => a.id));
  const rawItems = Array.isArray(parsed.items)
    ? (parsed.items as Array<Record<string, unknown>>)
    : [];

  const boardEntries: SynthesisBoardEntry[] = rawItems
    .map((it, idx) => {
      const rawBucket = String(it.bucketId || '').trim();
      const bucketId = validBucketIds.has(rawBucket) ? rawBucket : buckets[0].id;
      const rawStatus = String(it.status || 'new').toLowerCase().trim();
      const status: SynthesisBoardEntry['status'] =
        rawStatus === 'baseline' ||
          rawStatus === 'reinforced' ||
          rawStatus === 'updated' ||
          rawStatus === 'new'
          ? rawStatus
          : 'new';
      const supporting = Array.isArray(it.supportingArticleIds)
        ? (it.supportingArticleIds as unknown[])
          .map((id) => String(id).trim())
          .filter((id) => validArticleIds.has(id))
        : [];
      return {
        id: `bitem-${Date.now()}-${idx}`,
        bucketId,
        category: String(it.category || '').trim() || undefined,
        label: String(it.label || '').trim(),
        status,
        explanation: String(it.explanation || '').trim(),
        supportingArticleIds: Array.from(new Set(supporting)),
        accepted: true,
      };
    })
    .filter((e) => e.label.length > 0);

  return {
    changeSummary: String(parsed.changeSummary || 'Framework board synthesized in English.').trim(),
    boardEntries,
    modelUsed,
  };
}

