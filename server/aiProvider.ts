import type { ArticleAnalysis, ArticleRecord, QuestionValidationAnswer, ValidationFieldKey } from '../src/types.ts';
import {
  analyzeArticleConclusionEnglish,
  extractConclusionFromPdfWithGemini,
  extractMissingSectionsFromMarkdownWithGemini,
  synthesizeTetradAndTable,
  validateArticleQuestions,
  type GeminiExecutionOptions,
  type MissingSectionsAiInput,
  type MissingSectionsAiResult,
  type ModelUsedLabel,
  type StructuredSynthesisContext,
  type SynthesisResponse,
  type ValidateArticleQuestionsInput,
} from './gemini.ts';
import { getCredentialSource } from './credentialStore.ts';
import {
  AI_PROVIDER_IDS,
  getActiveProviderConfig,
  getMissingFields,
  getProviderDisplayName,
  isAIEnabled,
  isProviderConfigured,
  type AIProviderId,
} from './llmProviders.ts';

export type { AIProviderId };

export type AuthMode = 'server_env' | 'local_file' | 'unconfigured';

export interface AIProviderStatus {
  activeProvider: AIProviderId;
  activeProviderLabel: string;
  activeModel: string;
  defaultModel: string;
  aiEnabled: boolean;
  configured: boolean;
  missingFields: string[];
  authMode: AuthMode;
  supportedProviders: AIProviderId[];
}

export interface AIProviderAdapter {
  readonly id: AIProviderId;
  isConfigured(): boolean;
  extractConclusionFromPdf(pdfBase64: string, options?: GeminiExecutionOptions): Promise<string>;
  extractMissingSectionsFromMarkdown(
    input: MissingSectionsAiInput,
    options?: GeminiExecutionOptions
  ): Promise<MissingSectionsAiResult>;
  analyzeArticleConclusion(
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
  ): Promise<ArticleAnalysis>;
  synthesizeTetradAndTable(
    analyzedArticles: ArticleRecord[],
    options?: GeminiExecutionOptions & StructuredSynthesisContext
  ): Promise<SynthesisResponse>;
  validateArticleQuestions(
    input: ValidateArticleQuestionsInput,
    options?: GeminiExecutionOptions
  ): Promise<{
    answers: QuestionValidationAnswer[];
    fieldsEvaluated: ValidationFieldKey[];
    modelUsed: ModelUsedLabel;
  }>;
}

function resolveAuthMode(provider: AIProviderId, configured: boolean): AuthMode {
  if (!configured) return 'unconfigured';
  if (provider === 'none') {
    const src = getCredentialSource('AI_PROVIDER');
    if (src === 'env') return 'server_env';
    if (src === 'file') return 'local_file';
    return 'local_file';
  }
  const primaryKeyName =
    provider === 'gemini'
      ? 'GEMINI_API_KEY'
      : provider === 'vertex'
      ? getCredentialSource('VERTEX_API_KEY') !== 'none'
        ? 'VERTEX_API_KEY'
        : 'VERTEX_PROJECT'
      : provider === 'openai'
      ? 'OPENAI_API_KEY'
      : provider === 'anthropic'
      ? 'ANTHROPIC_API_KEY'
      : 'OPENAI_COMPAT_BASE_URL';
  const src = getCredentialSource(primaryKeyName);
  if (src === 'env') return 'server_env';
  if (src === 'file') return 'local_file';
  return 'unconfigured';
}

/**
 * Dynamic server-side AI adapter.
 * Routes all operations through server/gemini.ts -> server/llmProviders.ts using
 * the active provider configured in process.env or the local 0600 credentials file.
 */
export function getActiveAIProvider(): AIProviderAdapter {
  const cfg = getActiveProviderConfig();
  return {
    id: cfg.id,
    isConfigured: () => isAIEnabled(getActiveProviderConfig()),
    extractConclusionFromPdf: extractConclusionFromPdfWithGemini,
    extractMissingSectionsFromMarkdown: extractMissingSectionsFromMarkdownWithGemini,
    analyzeArticleConclusion: analyzeArticleConclusionEnglish,
    synthesizeTetradAndTable,
    validateArticleQuestions,
  };
}

export function getAIProviderStatus(): AIProviderStatus {
  const cfg = getActiveProviderConfig();
  const missingFields = getMissingFields(cfg);
  const configured = isProviderConfigured(cfg);
  const aiEnabled = isAIEnabled(cfg);
  return {
    activeProvider: cfg.id,
    activeProviderLabel: getProviderDisplayName(cfg.id),
    activeModel: cfg.model,
    defaultModel: cfg.model,
    aiEnabled,
    configured,
    missingFields,
    authMode: resolveAuthMode(cfg.id, configured),
    supportedProviders: [...AI_PROVIDER_IDS],
  };
}
