export type UiLanguage = 'pt' | 'en';

export type AppSection = 'import' | 'articles' | 'tetrad' | 'table' | 'export';

export type ScrapeStatus =
  | 'pending'
  | 'uploading_pdf'
  | 'scraping'
  | 'analyzing'
  | 'completed'
  | 'paywall'
  | 'error';

export type GeminiModelId = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export type BatchConcurrency = 1 | 2 | 3;

export type ContentSource =
  | 'none'
  | 'direct_html'
  | 'direct_pdf'
  | 'openalex_oa'
  | 'arxiv'
  | 'manual_pdf'
  | 'manual_text'
  | 'abstract_only';

export type TetradQuadrant = 'enhances' | 'reverses' | 'retrieves' | 'obsolesces';

export type DiscussionScope = 'single_task' | 'broader_discussion' | 'out_of_scope';

export type AiSeParadigm = 'AI4SE' | 'SE4AI' | 'Both' | 'Other';

export type ValidationFieldKey =
  | 'title'
  | 'abstract'
  | 'keywords'
  | 'resume'
  | 'conclusion'
  | 'methodology';

export type ValidationVerdict = 'yes' | 'partial' | 'no';

export interface ValidationQuestion {
  id: string;
  code: string;
  text: string;
  criteria?: string;
  enabled: boolean;
  fieldsOverride?: ValidationFieldKey[];
}

export interface QuestionValidationAnswer {
  questionId: string;
  questionCode: string;
  questionTextSnapshot: string;
  verdict: ValidationVerdict;
  justification: string;
  evidenceQuote: string;
  evidenceSection: ValidationFieldKey | 'multiple' | 'none';
  missingRequestedSections?: ValidationFieldKey[];
}

export interface ArticleQuestionValidation {
  status: 'idle' | 'validating' | 'completed' | 'error';
  answers: QuestionValidationAnswer[];
  fieldsEvaluated: ValidationFieldKey[];
  questionsSignature: string;
  modelUsed?: string;
  validatedAt?: string;
  errorNote?: string;
}

export interface ArticleClassification {
  // 1st PDF Screening Protocol (Q1, Q2, Single Statements/Tasks vs. Broader Discussion)
  q1Pass: boolean;
  q1Justification: string;
  q2Pass: boolean;
  q2Justification: string;
  discussionScope: DiscussionScope;

  // Legacy optional fields retained solely for backward-compatible reading of saved localStorage sessions
  paradigm?: AiSeParadigm;
  technicalThreats?: string[];
  nfrFocus?: string[];
  humanElementDimensions?: string[];
  primaryTheme?: string;
  rationale?: string;
}

export interface ArticleTetradSignal {
  quadrant: TetradQuadrant;
  category?: string;
  item: string;
  relation: 'reinforces' | 'expands' | 'new';
  evidence: string;
}

export interface ArticleTableSignal {
  code: string; // e.g. 'A1'..'A10' or 'NEW'
  suggestedTitle?: string;
  challengeEvidence: string;
  opportunityEvidence: string;
  requiresTextUpdate: boolean;
}

export interface ArticleEnglishSnapshot {
  summary: string;
  keyPoints: string[];
  classification?: ArticleClassification;
  tetradSignals: ArticleTetradSignal[];
  tableSignals: ArticleTableSignal[];
  coherenceWarning?: string;
}

export interface ArticleAnalysis {
  summary: string;
  keyPoints: string[];
  sdlcPhases: string[];
  evidenceQuotes: string[];
  tetradSignals: ArticleTetradSignal[];
  tableSignals: ArticleTableSignal[];
  classification?: ArticleClassification;
  originalEnglish?: ArticleEnglishSnapshot;
  coherenceWarning?: string;
  modelUsed?: string;
  translationModelUsed?: string;
  analyzedAt: string;
}

export interface ArticleRecord {
  id: string;
  rowIndex: number;
  title: string;
  authors: string;
  year: string;
  venue: string;
  abstract: string;
  keywords: string;
  doi: string;
  url: string;
  scrapeStatus: ScrapeStatus;
  contentSource: ContentSource;
  resolvedUrl?: string;
  conclusionText: string;
  methodologyText?: string;
  resumeText?: string;
  scrapeNote?: string;
  analysis?: ArticleAnalysis;
  questionValidation?: ArticleQuestionValidation;
  inSample: boolean;
  manuallyVerified: boolean;
  reviewerNote: string;
}

export type TetradItemStatus = 'baseline' | 'reinforced' | 'updated' | 'new';

export interface TetradItem {
  id: string;
  quadrant: TetradQuadrant;
  category?: string; // Used primarily in Enhances (Requirements, Implementation, etc.)
  label: string;
  originalLabel?: string;
  baselineRefs?: string; // e.g. "[7, 39, 84]"
  status: TetradItemStatus;
  changeExplanation?: string;
  supportingArticleIds: string[];
  accepted: boolean;
}

export type TableDecision = 'unchanged' | 'pending' | 'accepted' | 'kept_original' | 'edited';

export interface AugmentationRow {
  code: string; // A1..A10 or A11+
  form: string;
  tetradSource?: string; // Table 9 verbatim mapping to McLuhan's tetrad
  isNew?: boolean;
  originalChallenge: string;
  originalOpportunity: string;
  proposedChallenge: string;
  proposedOpportunity: string;
  hasChanges: boolean;
  changeRationale: string;
  supportingArticleIds: string[];
  decision: TableDecision;
}

export interface SheetColumnMapping {
  title: number;
  authors: number;
  year: number;
  venue: number;
  abstract: number;
  keywords: number;
  doi: number;
  url: number;
}

export interface SheetTabOption {
  name: string;
  gid?: string;
}

export interface IndexedSheetRow {
  rowNumber: number; // 1-based spreadsheet row number (data starts at row 2)
  cells: string[];
}

export type ColumnFilterOperator = 'in' | 'contains' | 'not_empty' | 'empty';

export interface ColumnFilterRule {
  id: string;
  columnIndex: number;
  operator: ColumnFilterOperator;
  selectedValues: string[];
  query: string;
}

export interface SpreadsheetInfo {
  spreadsheetId: string;
  title: string;
  tabs: SheetTabOption[];
  selectedTab: SheetTabOption;
}

export interface ResearchWorkspaceState {
  sourceLabel: string;
  spreadsheetId?: string;
  selectedSheet?: string;
  selectedModel?: GeminiModelId;
  allowModelFallback?: boolean;
  batchConcurrency?: BatchConcurrency;
  articles: ArticleRecord[];
  tetrad: TetradItem[];
  augmentationTable: AugmentationRow[];
  lastSynthesizedAt?: string;
  tetradChangeSummary?: string;
  tableChangeSummary?: string;
  validationQuestions?: ValidationQuestion[];
  validationDefaultFields?: ValidationFieldKey[];
  validationAutoScrape?: boolean;
}
