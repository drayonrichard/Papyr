import { GoogleGenAI, Type, type GenerateContentParameters, type GenerateContentResponse } from '@google/genai';
import type {
  ArticleAnalysis,
  ArticleClassification,
  ArticleEnglishSnapshot,
  ArticleRecord,
  AugmentationRow,
  DiscussionScope,
  GeminiModelId,
  QuestionValidationAnswer,
  TetradItem,
  TetradQuadrant,
  ValidationFieldKey,
  ValidationQuestion,
  ValidationVerdict,
} from '../src/types.ts';
import { BASELINE_AUGMENTATION_TABLE, BASELINE_TETRAD } from '../src/data/baseline.ts';

export const VALID_GEMINI_MODELS: readonly GeminiModelId[] = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

export const DEFAULT_GEMINI_MODEL: GeminiModelId = 'gemini-4-hydrogen';
export const FALLBACK_GEMINI_MODEL: GeminiModelId = 'gemini-3.1-flash-lite';

export interface GeminiExecutionOptions {
  model?: GeminiModelId;
  allowFallback?: boolean;
}

export function normalizeGeminiModel(raw?: unknown): GeminiModelId {
  if (typeof raw === 'string' && (VALID_GEMINI_MODELS as readonly string[]).includes(raw)) {
    return raw as GeminiModelId;
  }
  return DEFAULT_GEMINI_MODEL;
}

class InvalidGeminiJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidGeminiJsonError';
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chave da API Gemini não encontrada no servidor. Verifique a configuração em Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function formatFriendlyGeminiError(err: unknown, modelTried: GeminiModelId): string {
  if (err instanceof InvalidGeminiJsonError) {
    return `O modelo ${modelTried} retornou uma resposta estruturada incompleta ou inválida após múltiplas tentativas. Clique em "Reprocessar Erros" ou alterne o modelo na barra superior.`;
  }

  const status = getErrorStatusCode(err);
  const raw = getErrorText(err).toLowerCase();

  if (status === 503 || raw.includes('unavailable') || raw.includes('high demand') || raw.includes('overloaded')) {
    return `O modelo ${modelTried} está temporariamente sobrecarregado (erro 503 — alta demanda) após múltiplas tentativas. Selecione "Gemini 3.1 Flash Lite" na barra superior ou clique em "Reprocessar Erros" em instantes.`;
  }
  if (status === 429 || raw.includes('resource_exhausted') || raw.includes('quota') || raw.includes('rate limit')) {
    return `Limite temporário de requisições da API Gemini atingido (429) no modelo ${modelTried}. Aguarde alguns segundos e clique em "Reprocessar Erros" ou alterne o modelo na barra superior.`;
  }
  if (status === 401 || status === 403 || raw.includes('api_key_invalid') || raw.includes('permission_denied')) {
    return 'Erro de autenticação ou permissão na API Gemini. Verifique a chave configurada em Settings > Secrets.';
  }
  if (status === 404 || raw.includes('not_found')) {
    return `Modelo ${modelTried} indisponível no momento (404). Tente alternar para outro modelo na barra superior.`;
  }
  if (
    raw.includes('etimedout') ||
    raw.includes('econnreset') ||
    raw.includes('deadline exceeded') ||
    raw.includes('fetch failed') ||
    raw.includes('socket hang up')
  ) {
    return `Tempo limite ou falha de conexão com a API Gemini (${modelTried}). Clique em "Reprocessar Erros" para tentar novamente.`;
  }
  if (raw.includes('json') || raw.includes('syntaxerror') || raw.includes('unexpected token')) {
    return `O modelo ${modelTried} retornou um formato JSON inválido. Clique em "Reprocessar Erros" ou alterne para outro modelo na barra superior.`;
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

  return 'Falha temporária na comunicação com a API Gemini. Clique em "Reprocessar Erros" para tentar novamente.';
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
): Promise<{ response: GenerateContentResponse; modelUsed: GeminiModelId }> {
  const ai = getGeminiClient();
  const primaryModel = normalizeGeminiModel(options?.model);
  const allowFallback = options?.allowFallback !== false;

  const modelQueue: Array<{ model: GeminiModelId; maxAttempts: number }> = [
    { model: primaryModel, maxAttempts: 4 },
  ];
  if (allowFallback && primaryModel !== FALLBACK_GEMINI_MODEL) {
    modelQueue.push({ model: FALLBACK_GEMINI_MODEL, maxAttempts: 3 });
  }

  let lastError: unknown;
  let lastModel: GeminiModelId = primaryModel;

  for (const stage of modelQueue) {
    lastModel = stage.model;
    for (let attempt = 1; attempt <= stage.maxAttempts; attempt++) {
      try {
        const response = await ai.models.generateContent({
          ...params,
          model: stage.model,
        });
        return { response, modelUsed: stage.model };
      } catch (err) {
        lastError = err;
        const retryable = isRetryableGeminiError(err);
        if (!retryable) {
          throw new Error(formatFriendlyGeminiError(err, stage.model));
        }
        if (attempt < stage.maxAttempts) {
          const baseDelay = 1800 * Math.pow(2, attempt - 1);
          const jitter = Math.floor(Math.random() * 600);
          await sleep(baseDelay + jitter);
        }
      }
    }
  }

  throw new Error(formatFriendlyGeminiError(lastError, lastModel));
}

async function generateStructuredJsonWithRetry(
  params: Omit<GenerateContentParameters, 'model'>,
  validate: (parsed: Record<string, unknown>) => boolean,
  options?: GeminiExecutionOptions
): Promise<{ parsed: Record<string, unknown>; modelUsed: GeminiModelId }> {
  const ai = getGeminiClient();
  const primaryModel = normalizeGeminiModel(options?.model);
  const allowFallback = options?.allowFallback !== false;

  const modelQueue: Array<{ model: GeminiModelId; maxAttempts: number }> = [
    { model: primaryModel, maxAttempts: 4 },
  ];
  if (allowFallback && primaryModel !== FALLBACK_GEMINI_MODEL) {
    modelQueue.push({ model: FALLBACK_GEMINI_MODEL, maxAttempts: 3 });
  }

  let lastError: unknown;
  let lastModel: GeminiModelId = primaryModel;

  for (const stage of modelQueue) {
    lastModel = stage.model;
    for (let attempt = 1; attempt <= stage.maxAttempts; attempt++) {
      try {
        const response = await ai.models.generateContent({
          ...params,
          model: stage.model,
        });
        const parsed = extractAndParseJsonObject(response.text);
        if (!parsed || !validate(parsed)) {
          throw new InvalidGeminiJsonError('JSON estruturado incompleto ou inválido retornado pelo modelo.');
        }
        return { parsed, modelUsed: stage.model };
      } catch (err) {
        lastError = err;
        const retryable = isRetryableGeminiError(err);
        if (!retryable) {
          throw new Error(formatFriendlyGeminiError(err, stage.model));
        }
        if (attempt < stage.maxAttempts) {
          const baseDelay = err instanceof InvalidGeminiJsonError ? 900 * attempt : 1800 * Math.pow(2, attempt - 1);
          const jitter = Math.floor(Math.random() * 500);
          await sleep(baseDelay + jitter);
        }
      }
    }
  }

  throw new Error(formatFriendlyGeminiError(lastError, lastModel));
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
${article.conclusionText.slice(0, 8500)}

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
  modelUsed?: GeminiModelId;
}

export async function synthesizeTetradAndTable(
  analyzedArticles: ArticleRecord[],
  options?: GeminiExecutionOptions
): Promise<SynthesisResponse> {
  const compactEvidence = analyzedArticles
    .filter((a) => a.analysis)
    .map((a) => ({
      id: a.id,
      title: a.title,
      year: a.year,
      classification: a.analysis!.classification
        ? {
            q1Pass: a.analysis!.classification.q1Pass,
            q2Pass: a.analysis!.classification.q2Pass,
            discussionScope: a.analysis!.classification.discussionScope,
          }
        : undefined,
      summary: a.analysis!.originalEnglish?.summary || a.analysis!.summary,
      keyPoints: a.analysis!.originalEnglish?.keyPoints || a.analysis!.keyPoints,
      tetradSignals: a.analysis!.originalEnglish?.tetradSignals || a.analysis!.tetradSignals,
      tableSignals: a.analysis!.originalEnglish?.tableSignals || a.analysis!.tableSignals,
    }));

  const prompt = `You are a senior Software Engineering researcher consolidating the findings of a systematic literature review update on "GenAI Copilots in SDLC" (grounded in Amalfitano et al., ACM TOSEM, Table 8 and Table 9).

WRITE ALL TEXT FIELDS STRICTLY IN CLEAR, RIGOROUS ACADEMIC ENGLISH.

EXACT OBJECTIVES:
1. **Update McLuhan's Tetrad**: Compare the conclusions of the new papers against the baseline Tetrad (prioritize evidence from articles that passed Q1 and Q2).
   - For baseline items supported by new articles, mark "reinforced" (if the concept remains unchanged with additional evidence) or "updated" (if its scope/label expanded).
   - If a genuinely new effect emerges in the Tetrad, add it to "newTetradItems" and CLEARLY EXPLAIN in concise academic English what changed and why.
   - Use ONLY article IDs present in the provided list under "supportingArticleIds".
2. **Update Table 8 (A1–A10) respecting Table 9's Tetrad mapping**: Evaluate each row from A1 to A10 while preserving alignment with its origin in McLuhan's Tetrad (Table 9).
   - Crucial rule: Only revise Challenge/Opportunity texts when new evidence genuinely warrants an update; rows may remain unchanged.
   - If new articles do NOT justify altering the Challenge/Opportunity wording of a row, set "hasChanges": false, preserve the EXACT original wording in "proposedChallenge" and "proposedOpportunity", and explain in "changeRationale" (in clear academic English) why the original text was kept (noting any reinforcing articles).
   - If solid evidence warrants updating the text, set "hasChanges": true, propose concise updated academic English text matching the style of the baseline table, and explain in "changeRationale" (in clear academic English) exactly what changed, how it connects to the Tetrad (Table 9), and which articles support it.
   - Only add entries to "newTableRows" (A11, A12...) if a clearly distinct, recurring new form of GenAI augmentation appears across conclusions, specifying its originating Tetrad quadrant/item in "tetradSource".

=== BASELINE TETRAD (with mandatory IDs) ===
${formatBaselineTetradForPrompt(BASELINE_TETRAD)}

=== BASELINE TABLE A1–A10 (TABLE 8 + TABLE 9 TETRAD SOURCE) ===
${formatBaselineTableForPrompt(BASELINE_AUGMENTATION_TABLE)}

=== ANALYZED ARTICLES (${compactEvidence.length}) ===
${JSON.stringify(compactEvidence, null, 2).slice(0, 65000)}`;

  const { parsed, modelUsed } = await generateStructuredJsonWithRetry(
    {
      contents: prompt,
      config: {
        systemInstruction:
          'You are a senior Software Engineering researcher consolidating systematic review evidence into McLuhan\'s Tetrad and Tables 8 and 9 of Amalfitano et al. (ACM TOSEM). Write every explanation, rationale, summary, and proposed update strictly in clear academic English, returning strictly valid JSON matching the schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            tetradChangeSummary: {
              type: Type.STRING,
              description:
                'Clear academic English synthesis explaining all modifications or newly emerged effects in the Tetrad.',
            },
            existingTetradUpdates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING, description: 'Exact baseline Tetrad ID (e.g. tet-enh-1)' },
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
                    description: 'Category (e.g. Requirements, Agentic Workflows, Testing & Quality Assurance)',
                  },
                  label: {
                    type: Type.STRING,
                    description: 'Concise English label matching the style of the original Tetrad',
                  },
                  changeExplanation: {
                    type: Type.STRING,
                    description: 'Clear academic English explanation of what is new and why it updates the Tetrad.',
                  },
                  supportingArticleIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['quadrant', 'label', 'changeExplanation', 'supportingArticleIds'],
              },
            },
            tableChangeSummary: {
              type: Type.STRING,
              description: 'Academic English summary of updates (or retention) across Table A1–A10.',
            },
            tableUpdates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING, description: 'A1 through A10' },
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
                  code: { type: Type.STRING, description: 'e.g. A11' },
                  form: { type: Type.STRING },
                  tetradSource: {
                    type: Type.STRING,
                    description: 'McLuhan Tetrad quadrant and item originating this new row (Table 9 style).',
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
  'resume',
  'conclusion',
  'methodology',
];

const VALIDATION_FIELD_PROMPT_LABELS: Record<ValidationFieldKey, string> = {
  title: 'Title',
  abstract: 'Abstract',
  keywords: 'Keywords',
  resume: 'Resume / Overview',
  conclusion: 'Conclusion',
  methodology: 'Methodology',
};

export interface ValidateArticleQuestionsInput {
  article: {
    title?: string;
    abstract?: string;
    keywords?: string;
    resumeText?: string;
    conclusionText?: string;
    methodologyText?: string;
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
  modelUsed: GeminiModelId;
}> {
  const activeQuestions = input.questions.filter((q) => q.enabled && q.text.trim().length > 0);
  if (activeQuestions.length === 0) {
    throw new Error('Ative ou cadastre pelo menos uma pergunta antes de validar.');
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
    title: String(input.article.title || '').trim().slice(0, 1000),
    abstract: String(input.article.abstract || '').trim().slice(0, 5000),
    keywords: String(input.article.keywords || '').trim().slice(0, 1500),
    resume: String(input.article.resumeText || '').trim().slice(0, 5000),
    conclusion: String(input.article.conclusionText || '').trim().slice(0, 7500),
    methodology: String(input.article.methodologyText || '').trim().slice(0, 7500),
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
      modelUsed: normalizeGeminiModel(options?.model),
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
