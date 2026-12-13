/**
 * Single source of truth for AI providers, models, pricing tiers,
 * fallback routing, and legacy model ID migrations (shared by server & UI).
 *
 * Models are ordered from cheapest to most expensive per provider.
 * Prices are reference USD per 1M tokens (standard pay-as-you-go tier).
 */

export const AI_PROVIDER_IDS = [
  'gemini',
  'vertex',
  'openai',
  'anthropic',
  'openai_compatible',
  'none',
] as const;

export type AIProviderId = (typeof AI_PROVIDER_IDS)[number];

export type CatalogProviderId = 'gemini' | 'vertex' | 'openai' | 'anthropic';

export type ModelTier = 'budget' | 'balanced' | 'premium' | 'flagship';

export interface CatalogModel {
  id: string;
  provider: CatalogProviderId;
  label: string;
  tier: ModelTier;
  inputPerM?: number;
  outputPerM?: number;
  supportsPdf: boolean;
  isDefault?: boolean;
  /** Automatic overload/rate-limit fallback model ID (currently used by Google providers). */
  fallbackModel?: string;
  notePt?: string;
  noteEn?: string;
}

/** Output price threshold (USD per 1M tokens) above which a model triggers a cost warning. */
export const EXPENSIVE_OUTPUT_THRESHOLD = 15;

/**
 * Retired or legacy model IDs mapped to their active successor.
 * Applied transparently when loading saved projects, backups, or API requests.
 */
export const LEGACY_MODEL_MIGRATIONS: Readonly<Record<string, string>> = {
  // Gemini legacy / retired IDs
  'gemini-4-argon': 'gemini-4-hydrogen',
  'gemini-3.1-flash-lite': 'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite': 'gemini-flash-lite-latest',
  'gemini-3.8-flash': 'gemini-4-hydrogen',
  'gemini-3.1-pro-preview': 'gemini-4-hydrogen',
  'gemini-2.5-flash': 'gemini-flash-lite-latest',
  'gemini-2.5-pro': 'gemini-4-hydrogen',
  // OpenAI retired IDs (Dec 11, 2026 shutdown)
  'gpt-5': 'gpt-6.2-sol',
  'gpt-5-mini': 'gpt-6.1-terra',
  'gpt-5-nano': 'gpt-6-luna',
  'gpt-5.4-mini': 'gpt-6.1-terra',
  'gpt-5.5': 'gpt-6.2-sol',
  'gpt-4.1-mini': 'gpt-6.1-terra',
  'gpt-4.1': 'gpt-6.2-sol',
  // Anthropic retired / deprecated IDs
  'claude-sonnet-4-5': 'claude-sonnet-5-5',
  'claude-opus-4-5': 'claude-opus-5-5',
};

const GEMINI_MODELS: Omit<CatalogModel, 'provider'>[] = [
  {
    id: 'gemini-flash-lite-latest',
    label: 'Gemini Flash-Lite (Latest)',
    tier: 'budget',
    inputPerM: 0.3,
    outputPerM: 2.5,
    supportsPdf: true,
    isDefault: true,
    fallbackModel: 'gemini-4-hydrogen',
    notePt: 'Padrão recomendado — econômico, rápido e sempre atualizado',
    noteEn: 'Recommended default — affordable, fast, and always up to date',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tier: 'balanced',
    inputPerM: 1.5,
    outputPerM: 7.5,
    supportsPdf: true,
    fallbackModel: 'gemini-flash-lite-latest',
    notePt: 'Equilíbrio entre precisão e custo para sínteses detalhadas',
    noteEn: 'Strong balance of accuracy and cost for detailed synthesis',
  },
  {
    id: 'gemini-flash-latest',
    label: 'Gemini Flash (Latest)',
    tier: 'balanced',
    inputPerM: 1.5,
    outputPerM: 7.5,
    supportsPdf: true,
    fallbackModel: 'gemini-flash-lite-latest',
    notePt: 'Alias sempre atualizado da linha Flash',
    noteEn: 'Rolling alias for the Flash line',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    tier: 'premium',
    inputPerM: 3.0,
    outputPerM: 15.0,
    supportsPdf: true,
    fallbackModel: 'gemini-flash-lite-latest',
    notePt: 'Alto raciocínio para sínteses complexas — custo elevado',
    noteEn: 'High-reasoning model for complex synthesis — higher cost',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    tier: 'flagship',
    inputPerM: 4.0,
    outputPerM: 20.0,
    supportsPdf: true,
    fallbackModel: 'gemini-flash-lite-latest',
    notePt: 'Topo de linha Google — máxima profundidade, maior custo',
    noteEn: 'Google flagship — maximum depth, highest cost',
  },
];

const OPENAI_MODELS: CatalogModel[] = [
  {
    id: 'gpt-6-luna',
    provider: 'openai',
    label: 'GPT-6 Luna',
    tier: 'budget',
    inputPerM: 0.1,
    outputPerM: 0.5,
    supportsPdf: false,
    isDefault: true,
    notePt: 'Padrão recomendado OpenAI — mais econômico da família GPT-6 para alto volume',
    noteEn: 'Recommended OpenAI default — most affordable GPT-6 model for high volume',
  },
  {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    label: 'GPT-6.1 Terra',
    tier: 'balanced',
    inputPerM: 1.0,
    outputPerM: 5.0,
    supportsPdf: false,
    notePt: 'Intermediário rápido da família GPT-6',
    noteEn: 'Fast mid-tier GPT-6 model',
  },
  {
    id: 'gpt-6.2-sol',
    provider: 'openai',
    label: 'GPT-6.2 Sol',
    tier: 'balanced',
    inputPerM: 2.0,
    outputPerM: 10.0,
    supportsPdf: false,
    notePt: 'Equilíbrio entre raciocínio detalhado e custo',
    noteEn: 'Balanced detailed reasoning and cost',
  },
  {
    id: 'gpt-5.4',
    provider: 'openai',
    label: 'GPT-5.4',
    tier: 'premium',
    inputPerM: 2.5,
    outputPerM: 15.0,
    supportsPdf: false,
    notePt: 'Alta capacidade analítica — custo elevado em lotes grandes',
    noteEn: 'High analytical capability — costly for large batches',
  },
  {
    id: 'gpt-6.3-astra',
    provider: 'openai',
    label: 'GPT-6.3 Astra',
    tier: 'flagship',
    inputPerM: 8.0,
    outputPerM: 40.0,
    supportsPdf: false,
    notePt: 'Topo de linha OpenAI — custo máximo por token',
    noteEn: 'OpenAI flagship — maximum token cost',
  },
];

const ANTHROPIC_MODELS: CatalogModel[] = [
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    label: 'Claude Haiku 5.5',
    tier: 'budget',
    inputPerM: 0.1,
    outputPerM: 0.5,
    supportsPdf: true,
    isDefault: true,
    notePt: 'Padrão recomendado Anthropic — mais econômico, rápido e com suporte nativo a PDF',
    noteEn: 'Recommended Anthropic default — most affordable, fast, with native PDF support',
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    label: 'Claude Sonnet 5.5',
    tier: 'balanced',
    inputPerM: 2.0,
    outputPerM: 10.0,
    supportsPdf: true,
    notePt: 'Excelente equilíbrio entre precisão e custo para análise científica',
    noteEn: 'Strong balance of accuracy and cost for scientific analysis',
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    label: 'Claude Opus 5.5',
    tier: 'premium',
    inputPerM: 4.0,
    outputPerM: 20.0,
    supportsPdf: true,
    notePt: 'Raciocínio profundo para síntese complexa — custo elevado',
    noteEn: 'Deep reasoning for complex synthesis — high cost',
  },
  {
    id: 'claude-fable-5-2',
    provider: 'anthropic',
    label: 'Claude Fable 5.2',
    tier: 'flagship',
    inputPerM: 8.0,
    outputPerM: 40.0,
    supportsPdf: true,
    notePt: 'Topo de linha Anthropic — raciocínio máximo, custo muito alto',
    noteEn: 'Anthropic flagship — maximum reasoning, very high cost',
  },
];

export const MODEL_CATALOG: readonly CatalogModel[] = [
  ...GEMINI_MODELS.map((m) => ({ ...m, provider: 'gemini' as const })),
  ...OPENAI_MODELS,
  ...ANTHROPIC_MODELS,
];

export const ALL_GEMINI_CATALOG_IDS: readonly string[] = GEMINI_MODELS.map((m) => m.id);

export function isAIProviderId(value: unknown): value is AIProviderId {
  return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

/**
 * Sanitizes and migrates a stored/requested model ID.
 * Returns '' if empty or invalid (contains control chars, whitespace, or >128 chars).
 */
export function normalizeStoredModelId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().replace(/^models\/(?=gemini-)/i, '');
  if (!clean || clean.length > 128 || /[\u0000-\u001f\u007f\s]/.test(clean)) {
    return '';
  }
  return LEGACY_MODEL_MIGRATIONS[clean] || clean;
}

export function getModelsForProvider(provider: AIProviderId): CatalogModel[] {
  if (provider === 'gemini' || provider === 'vertex') {
    return GEMINI_MODELS.map((m) => ({ ...m, provider }));
  }
  if (provider === 'openai') return [...OPENAI_MODELS];
  if (provider === 'anthropic') return [...ANTHROPIC_MODELS];
  return [];
}

export function findCatalogModel(provider: AIProviderId, modelId: string): CatalogModel | undefined {
  const clean = normalizeStoredModelId(modelId);
  if (!clean) return undefined;
  return getModelsForProvider(provider).find((m) => m.id === clean);
}

export function getDefaultModel(provider: AIProviderId): string {
  const models = getModelsForProvider(provider);
  const explicit = models.find((m) => m.isDefault);
  if (explicit) return explicit.id;
  if (models.length > 0) return models[0].id;
  return '';
}

export function getFallbackModel(provider: AIProviderId, modelId: string): string {
  const entry = findCatalogModel(provider, modelId);
  if (entry?.fallbackModel) return entry.fallbackModel;
  return getDefaultModel(provider);
}

export function getRecommendedBalancedModel(provider: AIProviderId): CatalogModel | undefined {
  const models = getModelsForProvider(provider);
  return (
    models.find((m) => m.isDefault && !isCatalogModelExpensive(m)) ||
    models.find((m) => m.tier === 'balanced' && !isCatalogModelExpensive(m)) ||
    models.find((m) => m.tier === 'budget')
  );
}

export function isCatalogModelExpensive(model: CatalogModel | undefined): boolean {
  if (!model) return false;
  if (model.tier === 'premium' || model.tier === 'flagship') return true;
  if (typeof model.outputPerM === 'number' && model.outputPerM >= EXPENSIVE_OUTPUT_THRESHOLD) {
    return true;
  }
  return false;
}

export function isExpensiveModel(provider: AIProviderId, modelId: string): boolean {
  if (provider === 'openai_compatible' || provider === 'none') return false;
  const entry = findCatalogModel(provider, modelId);
  if (entry) return isCatalogModelExpensive(entry);
  const lower = (modelId || '').toLowerCase();
  if (
    lower.includes('opus') ||
    lower.includes('fable') ||
    lower.includes('astra') ||
    lower.includes('carbon') ||
    lower.includes('neon')
  ) {
    return true;
  }
  return false;
}

/**
 * Rough estimate of cost (USD) for analyzing a single academic article
 * (~8,000 input tokens + ~1,500 output tokens on average in Papyr).
 */
export function estimateArticleCostUsd(model: CatalogModel | undefined): number | null {
  if (!model || typeof model.inputPerM !== 'number' || typeof model.outputPerM !== 'number') {
    return null;
  }
  const avgInputTokens = 8_000;
  const avgOutputTokens = 1_500;
  return (avgInputTokens / 1_000_000) * model.inputPerM + (avgOutputTokens / 1_000_000) * model.outputPerM;
}

/**
 * Checks whether a model ID plausibly belongs to the given provider.
 */
export function doesModelBelongToProvider(provider: AIProviderId, modelId: string): boolean {
  const clean = normalizeStoredModelId(modelId);
  if (!clean) return false;
  if (provider === 'none') return false;
  if (provider === 'openai_compatible') {
    return !/^(gemini-|claude-|gpt-[56]|gpt-4)/i.test(clean);
  }
  if (findCatalogModel(provider, clean)) return true;
  const lower = clean.toLowerCase();
  if (provider === 'gemini' || provider === 'vertex') {
    return lower.startsWith('gemini-') || lower.startsWith('models/gemini-');
  }
  if (provider === 'openai') {
    return lower.startsWith('gpt-') || /^o[1-9]/.test(lower) || lower.startsWith('chatgpt-');
  }
  if (provider === 'anthropic') {
    return lower.startsWith('claude-');
  }
  return false;
}
