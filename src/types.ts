export type UiLanguage = 'pt' | 'en';

export type AppSection =
  | 'import'
  | 'download'
  | 'articles'
  | 'synthesis'
  | 'tetrad'
  | 'table'
  | 'export'
  | 'backup';

export type ProjectTemplateKind = 'general' | 'structured_tetrad' | 'amalfitano_sdlc';

export type ScrapeStatus =
  | 'pending'
  | 'downloading'
  | 'downloaded'
  | 'uploading_pdf'
  | 'scraping'
  | 'analyzing'
  | 'completed'
  | 'paywall'
  | 'error';

export type PdfIntegrityStatus =
  | 'ok'
  | 'corrupted_encoding'
  | 'scanned_or_empty'
  | 'truncated';

export type MarkdownSourceMode =
  | 'local_library'
  | 'local_docling'
  | 'arxiv_html'
  | 'hybrid_ai'
  | 'ai_multimodal'
  | 'legacy_text';

export type PdfVisualPageReason = 'figure' | 'table' | 'formula' | 'corrupted' | 'scanned';

export interface PdfVisualPageSignal {
  pageNumber: number; // 1-indexed
  reasons: PdfVisualPageReason[];
  imageOpsCount?: number;
}

export interface PdfExtractionDiagnostics {
  pageCount: number;
  extractedPages: number;
  pdfStreamNonWsChars: number;
  extractedNonWsChars: number;
  charCoveragePct: number;
  corruptedGlyphCount: number;
  corruptedGlyphPct: number;
  integrityStatus: PdfIntegrityStatus;
  headingCount?: number;
  tableRowCount?: number;
  formulaCount?: number;
  invalidFormulaCount?: number;
  localEngine?: 'node_native' | 'docling' | 'arxiv_html';
  /** Tables the native engine rebuilt from text positions (gridless tables @pdf2md/core left as plain lines). */
  nativeTablesRebuilt?: number;
  /** Math blocks / inline expressions reconstructed by server/nativeMath.ts. */
  nativeMathRebuilt?: number;
  /** Figures / vector diagrams extracted with crop anchors by server/nativeFigures.ts. */
  nativeFiguresExtracted?: number;
  visualPagesDetected?: PdfVisualPageSignal[];
  aiRefinedPages?: number[];
  removedSpuriousLinksCount?: number;
  identityMatchScore?: number;
}

export interface RawArticleRecord {
  key: string; // `${projectId}::${articleId}`
  projectId: string;
  articleId: string;
  hasPdf: boolean;
  pdfBlob?: Blob;
  pdfFilename?: string;
  pdfSizeBytes?: number;
  rawText: string;
  rawTextLength: number;
  rawMarkdown?: string;
  rawMarkdownLength?: number;
  pageMarkdowns?: string[];
  markdownSource?: MarkdownSourceMode;
  source: ContentSource;
  resolvedUrl?: string;
  diagnostics?: PdfExtractionDiagnostics;
  downloadedAt: string;
}

export type AIModelId = string;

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

export type SearchProviderId =
  | 'openalex'
  | 'crossref'
  | 'semantic_scholar'
  | 'core'
  | 'openaire'
  | 'hal'
  | 'arxiv';

export type ProviderStatusReason =
  | 'auth_required'
  | 'blocked'
  | 'rate_limited'
  | 'error';

export interface SearchProvidersAuthStatus {
  semantic_scholar: boolean;
  core: boolean;
  openalex: boolean;
  politeEmail: boolean;
}

export interface ProviderVerificationResult {
  provider: 'semantic_scholar' | 'core' | 'openalex';
  configured: boolean;
  valid: boolean;
  httpStatus?: number;
  reason?: 'missing_key' | 'invalid_key' | 'rate_limited' | 'network_error';
  message: string;
  authStatus: SearchProvidersAuthStatus;
}

export type PublisherFilter = 'all' | 'acm' | 'ieee' | 'acm_ieee';

export type SearchSortMode = 'recent' | 'cited' | 'relevance';

export type SnowballSourceId =
  | 'crossref'
  | 'openalex'
  | 'opencitations'
  | 'semantic_scholar';

export interface DiscoveredPaper {
  key: string;
  title: string;
  authors: string;
  year: string;
  publishedDate?: string;
  venue: string;
  doi: string;
  url: string;
  oaPdfUrl?: string;
  abstract: string;
  keywords?: string;
  citationCount?: number;
  referenceCount?: number;
  providers: SearchProviderId[];
  sourceDatabase: SearchProviderId;
  snowballSource?: SnowballSourceId;
}

export interface SnowballSearchResponse {
  papers: DiscoveredPaper[];
  provider: SearchProviderId;
  providersUsed: SnowballSourceId[];
  totalFound: number;
  resolvedSeedDoi?: string;
  openalexFallbackRecommended?: boolean;
}

export interface ProviderSearchStatus {
  provider: SearchProviderId;
  count: number;
  pagesFetched?: number;
  fromCache?: boolean;
  fallbackRecommended?: boolean;
  viaBrowserFallback?: boolean;
  statusReason?: ProviderStatusReason;
  durationMs: number;
  retries: number;
  warning?: string;
  error?: string;
}

export interface AcademicSearchParams {
  query: string;
  providers: SearchProviderId[];
  publisher: PublisherFilter;
  yearFrom?: number;
  yearTo?: number;
  venue?: string;
  openAccessOnly?: boolean;
  sortBy: SearchSortMode;
  maxPerProvider?: number;
  maxTotalPapers?: number;
}

export interface AcademicSearchResponse {
  papers: DiscoveredPaper[];
  providerStatuses: ProviderSearchStatus[];
  rawByProvider?: Partial<Record<SearchProviderId, unknown>>;
  rawTotalCount?: number;
  duplicatesRemoved?: number;
  citationsEnrichedCount?: number;
  fetchedAt: string;
}

export interface CachedSearchEntry {
  cacheKey: string;
  params: AcademicSearchParams;
  response: AcademicSearchResponse;
  savedAt: string;
  sizeBytes: number;
}

export interface ProjectDiscoverySession {
  params: AcademicSearchParams;
  response: AcademicSearchResponse;
  savedAt: string;
}

export type TetradQuadrant = 'enhances' | 'reverses' | 'retrieves' | 'obsolesces';

export type DiscussionScope = 'single_task' | 'broader_discussion' | 'out_of_scope';

export type AiSeParadigm = 'AI4SE' | 'SE4AI' | 'Both' | 'Other';

export type ValidationFieldKey =
  | 'title'
  | 'abstract'
  | 'keywords'
  | 'introduction'
  | 'methodology'
  | 'results'
  | 'resume'
  | 'conclusion';

export type ValidationVerdict = 'yes' | 'partial' | 'no';

export type CoherenceStatus = 'coherent' | 'partial' | 'incoherent';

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

export interface CoherenceCriterion {
  id: string;
  code: string;
  label: string;
  description: string;
  enabled: boolean;
}

export interface CoherenceDimensionResult {
  criterionId: string;
  code: string;
  label: string;
  status: CoherenceStatus;
  justification: string;
  evidenceQuote: string;
  evidenceSection: ValidationFieldKey | 'multiple' | 'none';
}

export interface CoherenceEvaluation {
  overallStatus: CoherenceStatus;
  overallSummary: string;
  dimensions: CoherenceDimensionResult[];
  coherenceGaps: string[];
}

export interface ScoringWeights {
  questionsWeight: number; // 0..100
  coherenceWeight: number; // 0..100
  citationsWeight: number; // 0..100
}

export interface PaperScoreBreakdown {
  totalScore: number; // 0..100
  questionsScore: number | null; // 0..100
  coherenceScore: number | null; // 0..100
  citationScore: number | null; // 0..100
  citationCountUsed: number | null;
  effectiveWeights: ScoringWeights;
  computedAt: string;
}

export interface ArticleQuestionValidation {
  status: 'idle' | 'validating' | 'completed' | 'error';
  answers: QuestionValidationAnswer[];
  coherence?: CoherenceEvaluation;
  fieldsEvaluated: ValidationFieldKey[];
  questionsSignature: string;
  modelUsed?: string;
  validatedAt?: string;
  errorNote?: string;
}

export interface ArticleClassification {
  q1Pass: boolean;
  q1Justification: string;
  q2Pass: boolean;
  q2Justification: string;
  discussionScope: DiscussionScope;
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
  code: string;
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
  citationCount?: number;
  referenceCount?: number;
  citationUpdatedAt?: string;
  sourceDatabase?: SearchProviderId | 'dblp' | 'sheet' | 'pdf_upload';
  scrapeStatus: ScrapeStatus;
  contentSource: ContentSource;
  resolvedUrl?: string;
  rawDownloaded?: boolean;
  rawHasPdf?: boolean;
  rawPdfFilename?: string;
  rawPdfBytes?: number;
  rawTextLength?: number;
  rawMarkdownLength?: number;
  markdownSource?: MarkdownSourceMode;
  rawDownloadedAt?: string;
  rawSource?: ContentSource;
  rawDiagnostics?: PdfExtractionDiagnostics;
  introductionText?: string;
  methodologyText?: string;
  resultsText?: string;
  resumeText?: string;
  conclusionText: string;
  scrapeNote?: string;
  analysis?: ArticleAnalysis;
  questionValidation?: ArticleQuestionValidation;
  scoreBreakdown?: PaperScoreBreakdown;
  inSample: boolean;
  manuallyVerified: boolean;
  reviewerNote: string;
}

export type TetradItemStatus = 'baseline' | 'reinforced' | 'updated' | 'new';

export interface TetradItem {
  id: string;
  quadrant: TetradQuadrant;
  category?: string;
  label: string;
  originalLabel?: string;
  baselineRefs?: string;
  status: TetradItemStatus;
  changeExplanation?: string;
  supportingArticleIds: string[];
  accepted: boolean;
}

export type TableDecision = 'unchanged' | 'pending' | 'accepted' | 'kept_original' | 'edited';

export interface AugmentationRow {
  code: string;
  form: string;
  tetradSource?: string;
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

// Base/Anchor PDF & Free-Form Custom Synthesis Studio Models
export interface BaseDocumentSpec {
  id: string;
  filename: string;
  title: string;
  summary: string;
  extractedDimensions: string[];
  suggestedColumns: Array<{ label: string; description: string }>;
  suggestedBuckets: Array<{ title: string; subtitle: string }>;
  suggestedQuestions: Array<{ code: string; text: string; criteria?: string }>;
  uploadedAt: string;
}

export type SynthesisViewKind = 'table' | 'board';

export interface SynthesisTableColumn {
  id: string;
  label: string;
  description: string;
}

export interface SynthesisTableEntry {
  id: string;
  articleId?: string;
  code: string;
  title: string;
  cells: Record<string, string>;
  proposedCells?: Record<string, string>;
  hasChanges: boolean;
  rationale: string;
  supportingArticleIds: string[];
  decision: TableDecision;
}

export interface SynthesisBoardBucket {
  id: string;
  title: string;
  subtitle: string;
}

export interface SynthesisBoardEntry {
  id: string;
  bucketId: string;
  category?: string;
  label: string;
  status: TetradItemStatus;
  explanation: string;
  supportingArticleIds: string[];
  accepted: boolean;
}

export interface CustomSynthesisView {
  id: string;
  title: string;
  description: string;
  kind: SynthesisViewKind;
  columns?: SynthesisTableColumn[];
  tableEntries?: SynthesisTableEntry[];
  buckets?: SynthesisBoardBucket[];
  boardEntries?: SynthesisBoardEntry[];
  changeSummary?: string;
  lastSynthesizedAt?: string;
  createdFromBaseDocId?: string;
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
  citations?: number;
}

export interface SheetTabOption {
  name: string;
  gid?: string;
}

export interface IndexedSheetRow {
  rowNumber: number;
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
  selectedModel?: AIModelId;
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

export interface ResearchProject extends ResearchWorkspaceState {
  id: string;
  name: string;
  description: string;
  researchTopic: string;
  researchObjective: string;
  templateKind: ProjectTemplateKind;
  createdAt: string;
  updatedAt: string;
  baseDocuments: BaseDocumentSpec[];
  coherenceCriteria: CoherenceCriterion[];
  scoringWeights: ScoringWeights;
  customViews: CustomSynthesisView[];
  lastDiscoverySession?: ProjectDiscoverySession;
}

export interface LocalSnapshotRecord {
  id: string;
  label: string;
  createdAt: string;
  projectCount: number;
  articleCount: number;
  compressedBytes: number;
  payloadGzip: ArrayBuffer;
}

export interface DriveBackupFile {
  id: string;
  name: string;
  modifiedTime: string;
  size?: string;
}
