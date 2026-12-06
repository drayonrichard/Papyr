import type { ArticleAnalysis, ArticleRecord, GeminiModelId, QuestionValidationAnswer, ValidationFieldKey } from '../src/types.ts';
import {
  analyzeArticleConclusionEnglish,
  extractConclusionFromPdfWithGemini,
  synthesizeTetradAndTable,
  validateArticleQuestions,
  type GeminiExecutionOptions,
  type SynthesisResponse,
  type ValidateArticleQuestionsInput,
} from './gemini.ts';

export type AIProviderId = 'gemini' | 'openai' | 'anthropic' | 'local-mcp';

export interface AIProviderStatus {
  activeProvider: AIProviderId;
  configured: boolean;
  authMode: 'server_env';
  supportedFutureProviders: Exclude<AIProviderId, 'gemini'>[];
}

export interface AIProviderAdapter {
  readonly id: AIProviderId;
  isConfigured(): boolean;
  extractConclusionFromPdf(pdfBase64: string, options?: GeminiExecutionOptions): Promise<string>;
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
    options?: GeminiExecutionOptions
  ): Promise<SynthesisResponse>;
  validateArticleQuestions(
    input: ValidateArticleQuestionsInput,
    options?: GeminiExecutionOptions
  ): Promise<{
    answers: QuestionValidationAnswer[];
    fieldsEvaluated: ValidationFieldKey[];
    modelUsed: GeminiModelId;
  }>;
}

/**
 * Active server-side Gemini adapter.
 * Credentials are read strictly from process.env.GEMINI_API_KEY on the server
 * and are never exposed to client bundles or browser storage.
 */
const geminiProviderAdapter: AIProviderAdapter = {
  id: 'gemini',
  isConfigured: () => Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0),
  extractConclusionFromPdf: extractConclusionFromPdfWithGemini,
  analyzeArticleConclusion: analyzeArticleConclusionEnglish,
  synthesizeTetradAndTable,
  validateArticleQuestions,
};

/**
 * #TODO (Multi-Provider Extensibility — OpenAI & Anthropic):
 * Future server-side adapters should implement `AIProviderAdapter` and read their
 * respective keys strictly from server-side environment variables:
 *   - OpenAIAdapter:    process.env.OPENAI_API_KEY (e.g. gpt-4.1 / o4-mini)
 *   - AnthropicAdapter: process.env.ANTHROPIC_API_KEY (e.g. claude-sonnet-4)
 * Keep all provider credentials exclusively on the server; never collect or store
 * raw API keys in browser localStorage/sessionStorage or frontend bundles.
 *
 * #TODO (Local MCP / Local Auth Gateway — Architecture Note):
 * Validated idea: using a local Model Context Protocol (MCP) server (communicating
 * over stdio or 127.0.0.1 with a local auth token) is a strong future pattern for
 * offline/downloaded multi-provider workflows. An `McpLocalProviderAdapter` could
 * delegate structured analysis & synthesis tool calls to the user's local MCP host,
 * keeping OAuth/API credentials for Gemini, OpenAI, or Anthropic centralized inside
 * one local daemon instead of duplicating secrets per app.
 */
const SUPPORTED_FUTURE_PROVIDERS: Exclude<AIProviderId, 'gemini'>[] = [
  'openai',
  'anthropic',
  'local-mcp',
];

export function getActiveAIProvider(): AIProviderAdapter {
  // #TODO: Select adapter dynamically via server-side process.env.AI_PROVIDER once
  // OpenAI, Anthropic, or local MCP adapters are implemented.
  return geminiProviderAdapter;
}

export function getAIProviderStatus(): AIProviderStatus {
  const active = getActiveAIProvider();
  return {
    activeProvider: active.id,
    configured: active.isConfigured(),
    authMode: 'server_env',
    supportedFutureProviders: [...SUPPORTED_FUTURE_PROVIDERS],
  };
}
