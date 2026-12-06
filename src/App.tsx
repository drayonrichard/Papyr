import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  ListChecks,
  LayoutGrid,
  Table2,
  Download,
  Menu,
  X,
  AlertCircle,
  Trash2,
  RefreshCw,
  Globe,
} from 'lucide-react';
import type {
  AppSection,
  ArticleAnalysis,
  ArticleRecord,
  AugmentationRow,
  BatchConcurrency,
  GeminiModelId,
  ResearchWorkspaceState,
  TetradItem,
  TetradQuadrant,
  ValidationFieldKey,
  ValidationQuestion,
} from './types';
import { BASELINE_AUGMENTATION_TABLE, BASELINE_TETRAD } from './data/baseline';
import {
  computeValidationSignature,
  createDefaultValidationQuestions,
  DEFAULT_VALIDATION_FIELDS,
  getEffectiveQuestionFields,
  LEGACY_PT_DEFAULT_Q1_TEXT,
  LEGACY_PT_DEFAULT_Q2_TEXT,
} from './data/validationDefaults';
import { useI18n } from './i18n/I18nContext';
import {
  initLocalSession,
  safeFetchJson,
  SESSION_ACTIVE_EVENT,
  SESSION_EXPIRED_EVENT,
  type LocalProviderStatus,
} from './utils/safeFetch';
import { ImportView } from './components/ImportView';
import { ArticlesView, type ArticlesSubTab } from './components/ArticlesView';
import { ArticleDrawer } from './components/ArticleDrawer';
import { TetradView } from './components/TetradView';
import { AugmentationTableView } from './components/AugmentationTableView';
import { ExportView } from './components/ExportView';

const STORAGE_KEY = 'sinteze_sdlc_workspace_v1';

function createInitialWorkspace(): ResearchWorkspaceState {
  return {
    sourceLabel: '',
    selectedModel: 'gemini-4-hydrogen',
    allowModelFallback: true,
    batchConcurrency: 2,
    articles: [],
    tetrad: BASELINE_TETRAD.map((it) => ({ ...it, supportingArticleIds: [] })),
    augmentationTable: BASELINE_AUGMENTATION_TABLE.map((r) => ({
      ...r,
      supportingArticleIds: [],
    })),
    validationQuestions: createDefaultValidationQuestions(),
    validationDefaultFields: [...DEFAULT_VALIDATION_FIELDS],
    validationAutoScrape: true,
  };
}

function normalizeBatchConcurrency(raw?: unknown): BatchConcurrency {
  if (raw === 1 || raw === 2 || raw === 3) return raw;
  return 2;
}

function migrateSavedAugmentationTable(savedRows: AugmentationRow[]): AugmentationRow[] {
  const baselineByCode = new Map(BASELINE_AUGMENTATION_TABLE.map((r) => [r.code, r]));
  return savedRows.map((row) => {
    const base = baselineByCode.get(row.code);
    if (!base) return row;
    const repairedOriginalChallenge = row.originalChallenge.includes('reliable, tractable, and modifiable')
      ? base.originalChallenge
      : row.originalChallenge;
    const repairedProposedChallenge = row.proposedChallenge.includes('reliable, tractable, and modifiable')
      ? base.originalChallenge
      : row.proposedChallenge;
    return {
      ...row,
      tetradSource: row.tetradSource || base.tetradSource,
      originalChallenge: repairedOriginalChallenge,
      proposedChallenge: repairedProposedChallenge,
    };
  });
}

function restoreEnglishAnalysis(analysis?: ArticleAnalysis): ArticleAnalysis | undefined {
  if (!analysis) return undefined;
  if (!analysis.originalEnglish) {
    if (!analysis.translationModelUsed) return analysis;
    const { translationModelUsed: _removed, ...rest } = analysis;
    return rest;
  }
  const orig = analysis.originalEnglish;
  const { translationModelUsed: _removed, ...rest } = analysis;
  return {
    ...rest,
    summary: orig.summary || analysis.summary,
    keyPoints: orig.keyPoints?.length ? orig.keyPoints : analysis.keyPoints,
    classification: orig.classification || analysis.classification,
    tetradSignals: orig.tetradSignals?.length ? orig.tetradSignals : analysis.tetradSignals,
    tableSignals: orig.tableSignals?.length ? orig.tableSignals : analysis.tableSignals,
    coherenceWarning: orig.coherenceWarning,
    originalEnglish: orig,
  };
}

function migrateDefaultValidationQuestions(questions: ValidationQuestion[]): ValidationQuestion[] {
  const englishDefaults = createDefaultValidationQuestions();
  const defById = new Map(englishDefaults.map((q) => [q.id, q]));
  return questions.map((q) => {
    if (q.id === 'q-default-1' && q.text.trim() === LEGACY_PT_DEFAULT_Q1_TEXT) {
      const en = defById.get('q-default-1')!;
      return { ...q, text: en.text, criteria: en.criteria };
    }
    if (q.id === 'q-default-2' && q.text.trim() === LEGACY_PT_DEFAULT_Q2_TEXT) {
      const en = defById.get('q-default-2')!;
      return { ...q, text: en.text, criteria: en.criteria };
    }
    return q;
  });
}

function loadSavedWorkspace(): ResearchWorkspaceState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialWorkspace();
    const parsed = JSON.parse(raw) as Partial<ResearchWorkspaceState>;
    const articles = Array.isArray(parsed.articles)
      ? parsed.articles.map((a) => {
          const restoredAnalysis = restoreEnglishAnalysis(a.analysis);
          const rawStatus = a.scrapeStatus as string;
          const normalizedStatus: ArticleRecord['scrapeStatus'] =
            rawStatus === 'uploading_pdf'
              ? a.conclusionText
                ? 'pending'
                : 'paywall'
              : rawStatus === 'translating'
              ? restoredAnalysis
                ? 'completed'
                : 'pending'
              : rawStatus === 'scraping' || rawStatus === 'analyzing'
              ? 'pending'
              : a.scrapeStatus;
          return {
            ...a,
            analysis: restoredAnalysis,
            scrapeStatus: normalizedStatus,
            questionValidation:
              a.questionValidation?.status === 'validating'
                ? { ...a.questionValidation, status: 'idle' as const }
                : a.questionValidation,
          };
        })
      : [];
    const selectedModel: GeminiModelId =
      parsed.selectedModel === 'gemini-3.1-flash-lite'
        ? 'gemini-3.1-flash-lite'
        : 'gemini-4-hydrogen';
    return {
      sourceLabel: typeof parsed.sourceLabel === 'string' ? parsed.sourceLabel : '',
      spreadsheetId: parsed.spreadsheetId,
      selectedSheet: parsed.selectedSheet,
      selectedModel,
      allowModelFallback: parsed.allowModelFallback !== false,
      batchConcurrency: normalizeBatchConcurrency(parsed.batchConcurrency),
      articles,
      tetrad:
        Array.isArray(parsed.tetrad) && parsed.tetrad.length > 0
          ? parsed.tetrad
          : createInitialWorkspace().tetrad,
      augmentationTable:
        Array.isArray(parsed.augmentationTable) && parsed.augmentationTable.length > 0
          ? migrateSavedAugmentationTable(parsed.augmentationTable)
          : createInitialWorkspace().augmentationTable,
      lastSynthesizedAt: parsed.lastSynthesizedAt,
      tetradChangeSummary: parsed.tetradChangeSummary,
      tableChangeSummary: parsed.tableChangeSummary,
      validationQuestions: Array.isArray(parsed.validationQuestions)
        ? migrateDefaultValidationQuestions(parsed.validationQuestions)
        : createDefaultValidationQuestions(),
      validationDefaultFields: Array.isArray(parsed.validationDefaultFields)
        ? parsed.validationDefaultFields
        : [...DEFAULT_VALIDATION_FIELDS],
      validationAutoScrape: parsed.validationAutoScrape !== false,
    };
  } catch {
    return createInitialWorkspace();
  }
}

const NAV_ITEMS: Array<{
  id: AppSection;
  labelPt: string;
  labelEn: string;
  breadcrumbPt: string;
  breadcrumbEn: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'import',
    labelPt: 'Importar Planilha',
    labelEn: 'Import Sheet',
    breadcrumbPt: 'Importar Planilha',
    breadcrumbEn: 'Import Spreadsheet',
    icon: FileSpreadsheet,
  },
  {
    id: 'articles',
    labelPt: 'Artigos e Conclusões',
    labelEn: 'Articles & Conclusions',
    breadcrumbPt: 'Artigos e Conclusões',
    breadcrumbEn: 'Articles & Conclusions',
    icon: ListChecks,
  },
  {
    id: 'tetrad',
    labelPt: 'Tétrade SDLC',
    labelEn: 'SDLC Tetrad',
    breadcrumbPt: 'Tétrade de McLuhan',
    breadcrumbEn: "McLuhan's Tetrad",
    icon: LayoutGrid,
  },
  {
    id: 'table',
    labelPt: 'Tabela A1–A10',
    labelEn: 'Table A1–A10',
    breadcrumbPt: 'Tabela de Aumento A1–A10',
    breadcrumbEn: 'Augmentation Table A1–A10',
    icon: Table2,
  },
  {
    id: 'export',
    labelPt: 'Exportar',
    labelEn: 'Export',
    breadcrumbPt: 'Exportar CSV e Markdown',
    breadcrumbEn: 'Export CSV & Markdown',
    icon: Download,
  },
];

export default function App() {
  const { lang, setLang, pick } = useI18n();
  const [workspace, setWorkspace] = useState<ResearchWorkspaceState>(() => loadSavedWorkspace());
  const [activeSection, setActiveSection] = useState<AppSection>(() =>
    loadSavedWorkspace().articles.length > 0 ? 'articles' : 'import'
  );
  const [articlesSubTab, setArticlesSubTab] = useState<ArticlesSubTab>('conclusions');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Article inspection drawer
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);

  // Batch queue & synthesis state
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
    downgradedToSingle: boolean;
    effectiveConcurrency: BatchConcurrency;
  }>({
    done: 0,
    total: 0,
    activeCount: 0,
    currentTitle: '',
    downgradedToSingle: false,
    effectiveConcurrency: 2,
  });
  const cancelBatchRef = useRef(false);

  // Generic Question Validator batch state
  const [isValidatingBatch, setIsValidatingBatch] = useState(false);
  const [validationProgress, setValidationProgress] = useState<{
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
    downgradedToSingle: boolean;
    effectiveConcurrency: BatchConcurrency;
  }>({
    done: 0,
    total: 0,
    activeCount: 0,
    currentTitle: '',
    downgradedToSingle: false,
    effectiveConcurrency: 2,
  });
  const cancelValidationBatchRef = useRef(false);

  const workspaceSessionRef = useRef(0);
  const manualPdfQueueRef = useRef<
    Array<{ article: ArticleRecord; file: File; session: number; triggerValidator: boolean }>
  >([]);
  const manualPdfActiveIdsRef = useRef<Set<string>>(new Set());
  const manualPdfActiveWorkersRef = useRef(0);
  const manualPdfEffectiveLimitRef = useRef<BatchConcurrency>(2);
  const manualPdfDowngradedRef = useRef(false);
  const [manualPdfStatus, setManualPdfStatus] = useState({
    active: 0,
    queued: 0,
    downgradedToSingle: false,
  });
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [providerStatus, setProviderStatus] = useState<LocalProviderStatus | null>(null);
  const [localSessionActive, setLocalSessionActive] = useState(false);
  const [isRenewingSession, setIsRenewingSession] = useState(false);

  const selectedModel: GeminiModelId = workspace.selectedModel || 'gemini-4-hydrogen';
  const allowModelFallback: boolean = workspace.allowModelFallback !== false;
  const batchConcurrency: BatchConcurrency = normalizeBatchConcurrency(workspace.batchConcurrency);
  const validationQuestions: ValidationQuestion[] =
    workspace.validationQuestions ?? createDefaultValidationQuestions();
  const validationDefaultFields: ValidationFieldKey[] =
    workspace.validationDefaultFields ?? DEFAULT_VALIDATION_FIELDS;
  const validationAutoScrape: boolean = workspace.validationAutoScrape !== false;

  const selectedModelRef = useRef<GeminiModelId>(selectedModel);
  const allowFallbackRef = useRef<boolean>(allowModelFallback);
  const batchConcurrencyRef = useRef<BatchConcurrency>(batchConcurrency);
  const validationQuestionsRef = useRef<ValidationQuestion[]>(validationQuestions);
  const validationDefaultFieldsRef = useRef<ValidationFieldKey[]>(validationDefaultFields);
  const validationAutoScrapeRef = useRef<boolean>(validationAutoScrape);
  const articlesSubTabRef = useRef<ArticlesSubTab>(articlesSubTab);
  selectedModelRef.current = selectedModel;
  allowFallbackRef.current = allowModelFallback;
  batchConcurrencyRef.current = batchConcurrency;
  validationQuestionsRef.current = validationQuestions;
  validationDefaultFieldsRef.current = validationDefaultFields;
  validationAutoScrapeRef.current = validationAutoScrape;
  articlesSubTabRef.current = articlesSubTab;

  const handleModelChange = (model: GeminiModelId) => {
    setWorkspace((prev) => ({ ...prev, selectedModel: model }));
  };

  const handleAllowFallbackChange = (allow: boolean) => {
    setWorkspace((prev) => ({ ...prev, allowModelFallback: allow }));
  };

  const handleBatchConcurrencyChange = (concurrency: BatchConcurrency) => {
    setWorkspace((prev) => ({ ...prev, batchConcurrency: concurrency }));
  };

  const handleValidationQuestionsChange = (next: ValidationQuestion[]) => {
    setWorkspace((prev) => ({ ...prev, validationQuestions: next }));
  };

  const handleValidationDefaultFieldsChange = (next: ValidationFieldKey[]) => {
    setWorkspace((prev) => ({ ...prev, validationDefaultFields: next }));
  };

  const handleValidationAutoScrapeChange = (next: boolean) => {
    setWorkspace((prev) => ({ ...prev, validationAutoScrape: next }));
  };

  useEffect(() => {
    const onExpired = () => {
      setSessionExpired(true);
      cancelBatchRef.current = true;
      cancelValidationBatchRef.current = true;
    };
    const onActive = () => {
      setSessionExpired(false);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    window.addEventListener(SESSION_ACTIVE_EVENT, onActive);
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
      window.removeEventListener(SESSION_ACTIVE_EVENT, onActive);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void initLocalSession(false).then((res) => {
      if (!active) return;
      setLocalSessionActive(res.sessionActive);
      if (res.provider) {
        setProviderStatus(res.provider);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
    } catch {
      // Ignore quota errors on very large sessions
    }
  }, [workspace]);

  const selectedArticle = useMemo(
    () => workspace.articles.find((a) => a.id === selectedArticleId) || null,
    [workspace.articles, selectedArticleId]
  );

  const analyzedCount = useMemo(
    () => workspace.articles.filter((a) => Boolean(a.analysis)).length,
    [workspace.articles]
  );

  const updateArticle = (id: string, patch: Partial<ArticleRecord>) => {
    setWorkspace((prev) => ({
      ...prev,
      articles: prev.articles.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));
  };

  const handleImportArticles = (
    articles: ArticleRecord[],
    sourceLabel: string,
    meta?: { spreadsheetId?: string; selectedSheet?: string }
  ) => {
    cancelBatchRef.current = true;
    workspaceSessionRef.current += 1;
    manualPdfQueueRef.current = [];
    manualPdfActiveIdsRef.current.clear();
    manualPdfDowngradedRef.current = false;
    setManualPdfStatus({ active: 0, queued: 0, downgradedToSingle: false });
    setWorkspace((prev) => ({
      ...createInitialWorkspace(),
      selectedModel: prev.selectedModel || 'gemini-4-hydrogen',
      allowModelFallback: prev.allowModelFallback !== false,
      batchConcurrency: normalizeBatchConcurrency(prev.batchConcurrency),
      sourceLabel,
      spreadsheetId: meta?.spreadsheetId,
      selectedSheet: meta?.selectedSheet,
      articles,
    }));
    setSelectedArticleId(null);
    setGlobalError(null);
    setActiveSection('articles');
  };

  const analyzeArticle = async (
    article: ArticleRecord,
    conclusionOverride?: string,
    useAbstractFallback = false
  ) => {
    const conclusionText = conclusionOverride ?? article.conclusionText;
    updateArticle(article.id, { scrapeStatus: 'analyzing' });

    // Single-pass academic English analysis & 1st PDF screening
    const analyzeResult = await safeFetchJson<{ analysis?: ArticleAnalysis; error?: string }>(
      '/api/articles/analyze',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          article: {
            title: article.title,
            authors: article.authors,
            year: article.year,
            venue: article.venue,
            abstract: article.abstract,
            keywords: article.keywords,
            conclusionText,
            useAbstractFallback,
          },
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
        }),
      }
    );

    if (!analyzeResult.ok || !analyzeResult.data?.analysis) {
      const errMsg =
        analyzeResult.error ||
        pick(
          'Erro ao analisar conclusão com Gemini.',
          'Failed to analyze article conclusion with Gemini.'
        );
      updateArticle(article.id, {
        scrapeStatus: 'error',
        scrapeNote: errMsg,
      });
      throw new Error(errMsg);
    }

    const englishAnalysis = analyzeResult.data.analysis;
    updateArticle(article.id, {
      conclusionText,
      analysis: englishAnalysis,
      scrapeStatus: 'completed',
    });
  };

  const scrapeAndAnalyzeSingle = async (
    article: ArticleRecord,
    forceRescrape = false
  ): Promise<'completed' | 'paywall' | 'error'> => {
    setGlobalError(null);

    try {
      // Smart recovery: if the article already has scraped conclusion text and failed during AI analysis
      if (
        !forceRescrape &&
        article.scrapeStatus === 'error' &&
        article.conclusionText &&
        article.conclusionText.trim().length >= 80
      ) {
        await analyzeArticle(article, article.conclusionText);
        return 'completed';
      }

      updateArticle(article.id, { scrapeStatus: 'scraping', scrapeNote: undefined });

      const scrapeResult = await safeFetchJson<{
        status?: string;
        contentSource?: ArticleRecord['contentSource'];
        resolvedUrl?: string;
        conclusionText?: string;
        methodologyText?: string;
        resumeText?: string;
        note?: string;
        error?: string;
      }>('/api/articles/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: article.title,
          doi: article.doi,
          url: article.url,
        }),
      });

      const scrapeData = scrapeResult.data;
      if (!scrapeResult.ok || !scrapeData || scrapeData.status === 'error') {
        updateArticle(article.id, {
          scrapeStatus: 'error',
          scrapeNote: scrapeData?.note || scrapeResult.error || 'Erro durante a raspagem.',
        });
        return 'error';
      }

      if (scrapeData.status === 'paywall' || !scrapeData.conclusionText) {
        updateArticle(article.id, {
          scrapeStatus: 'paywall',
          contentSource: 'none',
          scrapeNote: scrapeData.note,
        });
        return 'paywall';
      }

      const contentSource = scrapeData.contentSource || 'direct_html';
      updateArticle(article.id, {
        contentSource,
        resolvedUrl: scrapeData.resolvedUrl,
        conclusionText: scrapeData.conclusionText,
        methodologyText: scrapeData.methodologyText || article.methodologyText,
        resumeText: scrapeData.resumeText || article.resumeText,
        scrapeNote: scrapeData.note,
        scrapeStatus: 'analyzing',
      });

      await analyzeArticle(
        {
          ...article,
          conclusionText: scrapeData.conclusionText,
          methodologyText: scrapeData.methodologyText || article.methodologyText,
          resumeText: scrapeData.resumeText || article.resumeText,
          contentSource,
        },
        scrapeData.conclusionText
      );
      return 'completed';
    } catch (err) {
      updateArticle(article.id, {
        scrapeStatus: 'error',
        scrapeNote: err instanceof Error ? err.message : 'Falha ao processar artigo.',
      });
      return 'error';
    }
  };

  const handleStartBatch = async (ids: string[]) => {
    if (ids.length === 0 || isBatchRunning) return;
    setGlobalError(null);
    cancelBatchRef.current = false;
    setIsBatchRunning(true);

    const articleMap = new Map(workspace.articles.map((a) => [a.id, a]));
    const initialLimit: BatchConcurrency = batchConcurrency;
    let effectiveLimit: BatchConcurrency = initialLimit;
    let downgraded = false;
    let nextIndex = 0;
    let doneCount = 0;
    let activeCount = 0;
    let latestTitle = '';

    const syncProgress = () => {
      setBatchProgress({
        done: doneCount,
        total: ids.length,
        activeCount,
        currentTitle: latestTitle,
        downgradedToSingle: downgraded,
        effectiveConcurrency: effectiveLimit,
      });
    };

    syncProgress();

    const workerCount = Math.min(initialLimit, ids.length);
    const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
      (async () => {
        // Stagger initial launches so simultaneous requests do not spike rate limits
        if (workerIdx > 0) {
          await new Promise((resolve) => setTimeout(resolve, workerIdx * 350));
        }

        while (!cancelBatchRef.current) {
          // Adaptive circuit-breaker: if downgraded to 1x, extra workers exit cleanly
          if (workerIdx >= effectiveLimit) break;

          const currentIdx = nextIndex;
          if (currentIdx >= ids.length) break;
          nextIndex += 1;

          const art = articleMap.get(ids[currentIdx]);
          if (!art) {
            doneCount += 1;
            syncProgress();
            continue;
          }

          activeCount += 1;
          latestTitle = art.title;
          syncProgress();

          const outcome = await scrapeAndAnalyzeSingle(art, false);

          activeCount = Math.max(0, activeCount - 1);
          doneCount += 1;

          // Auto-downgrade to 1x sequential mode on real API/network error (paywall is expected, not an error)
          if (outcome === 'error' && effectiveLimit > 1) {
            effectiveLimit = 1;
            downgraded = true;
          }

          syncProgress();

          if (!cancelBatchRef.current && nextIndex < ids.length && workerIdx < effectiveLimit) {
            await new Promise((resolve) =>
              setTimeout(resolve, effectiveLimit === 1 ? 750 : 450)
            );
          }
        }
      })()
    );

    await Promise.all(workers);
    setIsBatchRunning(false);
  };

  const handleStopBatch = () => {
    cancelBatchRef.current = true;
  };

  const syncManualPdfStatus = () => {
    setManualPdfStatus({
      active: manualPdfActiveWorkersRef.current,
      queued: manualPdfQueueRef.current.length,
      downgradedToSingle: manualPdfDowngradedRef.current,
    });
  };

  const validateSingleArticle = async (
    article: ArticleRecord
  ): Promise<'completed' | 'error'> => {
    setGlobalError(null);
    const questions = validationQuestionsRef.current;
    const defaultFields = validationDefaultFieldsRef.current;
    const activeQuestions = questions.filter((q) => q.enabled && q.text.trim().length > 0);
    if (activeQuestions.length === 0) {
      setGlobalError('Cadastre e ative pelo menos uma pergunta no validador antes de executar.');
      return 'error';
    }

    const signature = computeValidationSignature(questions, defaultFields);
    updateArticle(article.id, {
      questionValidation: {
        answers: article.questionValidation?.answers || [],
        fieldsEvaluated: article.questionValidation?.fieldsEvaluated || [],
        questionsSignature: signature,
        modelUsed: article.questionValidation?.modelUsed,
        validatedAt: article.questionValidation?.validatedAt,
        status: 'validating',
        errorNote: undefined,
      },
    });

    try {
      let workingConclusion = article.conclusionText || '';
      let workingMethodology = article.methodologyText || '';
      let workingResume = article.resumeText || '';

      const needsFullText = activeQuestions.some((q) => {
        const eff = getEffectiveQuestionFields(q, defaultFields);
        return (
          eff.length === 0 ||
          eff.includes('resume') ||
          eff.includes('conclusion') ||
          eff.includes('methodology')
        );
      });

      // Optionally scrape full-text sections automatically if not fetched yet
      if (
        validationAutoScrapeRef.current &&
        needsFullText &&
        !workingConclusion.trim() &&
        !workingMethodology.trim() &&
        article.scrapeStatus === 'pending' &&
        (article.url || article.doi || article.title)
      ) {
        const scrapeRes = await safeFetchJson<{
          status?: string;
          contentSource?: ArticleRecord['contentSource'];
          resolvedUrl?: string;
          conclusionText?: string;
          methodologyText?: string;
          resumeText?: string;
          note?: string;
        }>('/api/articles/scrape', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: article.title,
            doi: article.doi,
            url: article.url,
          }),
        });

        if (scrapeRes.ok && scrapeRes.data) {
          if (scrapeRes.data.status === 'extracted') {
            workingConclusion = scrapeRes.data.conclusionText || workingConclusion;
            workingMethodology = scrapeRes.data.methodologyText || workingMethodology;
            workingResume = scrapeRes.data.resumeText || workingResume;
            updateArticle(article.id, {
              contentSource: scrapeRes.data.contentSource || 'direct_html',
              resolvedUrl: scrapeRes.data.resolvedUrl || article.resolvedUrl,
              conclusionText: workingConclusion,
              methodologyText: workingMethodology || undefined,
              resumeText: workingResume || undefined,
              scrapeNote: scrapeRes.data.note || article.scrapeNote,
            });
          } else if (scrapeRes.data.status === 'paywall') {
            updateArticle(article.id, {
              scrapeStatus: 'paywall',
              scrapeNote: scrapeRes.data.note || article.scrapeNote,
            });
          }
        }
      }

      const valRes = await safeFetchJson<{
        answers?: ArticleRecord['questionValidation'] extends infer T
          ? T extends { answers: infer A }
            ? A
            : never
          : never;
        fieldsEvaluated?: ValidationFieldKey[];
        modelUsed?: string;
        error?: string;
      }>('/api/articles/validate-questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          article: {
            title: article.title,
            abstract: article.abstract,
            keywords: article.keywords,
            resumeText: workingResume || article.analysis?.summary || '',
            conclusionText: workingConclusion,
            methodologyText: workingMethodology,
          },
          questions: activeQuestions,
          defaultFields,
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
        }),
      });

      if (!valRes.ok || !valRes.data || !Array.isArray(valRes.data.answers)) {
        throw new Error(valRes.error || 'Falha ao validar perguntas do artigo.');
      }

      updateArticle(article.id, {
        questionValidation: {
          status: 'completed',
          answers: valRes.data.answers,
          fieldsEvaluated: valRes.data.fieldsEvaluated || [],
          questionsSignature: signature,
          modelUsed: valRes.data.modelUsed,
          validatedAt: new Date().toISOString(),
        },
      });
      return 'completed';
    } catch (err) {
      updateArticle(article.id, {
        questionValidation: {
          answers: article.questionValidation?.answers || [],
          fieldsEvaluated: article.questionValidation?.fieldsEvaluated || [],
          questionsSignature: article.questionValidation?.questionsSignature || '',
          modelUsed: article.questionValidation?.modelUsed,
          validatedAt: article.questionValidation?.validatedAt,
          status: 'error',
          errorNote: err instanceof Error ? err.message : 'Erro ao validar perguntas.',
        },
      });
      return 'error';
    }
  };

  const handleStartValidationBatch = async (ids: string[]) => {
    if (ids.length === 0 || isValidatingBatch) return;
    setGlobalError(null);
    cancelValidationBatchRef.current = false;
    setIsValidatingBatch(true);

    const articleMap = new Map(workspace.articles.map((a) => [a.id, a]));
    const initialLimit: BatchConcurrency = batchConcurrency;
    let effectiveLimit: BatchConcurrency = initialLimit;
    let downgraded = false;
    let nextIndex = 0;
    let doneCount = 0;
    let activeCount = 0;
    let latestTitle = '';

    const syncProgress = () => {
      setValidationProgress({
        done: doneCount,
        total: ids.length,
        activeCount,
        currentTitle: latestTitle,
        downgradedToSingle: downgraded,
        effectiveConcurrency: effectiveLimit,
      });
    };

    syncProgress();

    const workerCount = Math.min(initialLimit, ids.length);
    const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
      (async () => {
        if (workerIdx > 0) {
          await new Promise((resolve) => setTimeout(resolve, workerIdx * 350));
        }

        while (!cancelValidationBatchRef.current) {
          if (workerIdx >= effectiveLimit) break;

          const currentIdx = nextIndex;
          if (currentIdx >= ids.length) break;
          nextIndex += 1;

          const art = articleMap.get(ids[currentIdx]);
          if (!art) {
            doneCount += 1;
            syncProgress();
            continue;
          }

          activeCount += 1;
          latestTitle = art.title;
          syncProgress();

          const outcome = await validateSingleArticle(art);

          activeCount = Math.max(0, activeCount - 1);
          doneCount += 1;

          if (outcome === 'error' && effectiveLimit > 1) {
            effectiveLimit = 1;
            downgraded = true;
          }

          syncProgress();

          if (
            !cancelValidationBatchRef.current &&
            nextIndex < ids.length &&
            workerIdx < effectiveLimit
          ) {
            await new Promise((resolve) =>
              setTimeout(resolve, effectiveLimit === 1 ? 750 : 450)
            );
          }
        }
      })()
    );

    await Promise.all(workers);
    setIsValidatingBatch(false);
  };

  const handleStopValidationBatch = () => {
    cancelValidationBatchRef.current = true;
  };

  const processSingleManualPdfJob = async (job: {
    article: ArticleRecord;
    file: File;
    session: number;
    triggerValidator: boolean;
  }): Promise<'completed' | 'error'> => {
    const { article, file, session, triggerValidator } = job;
    if (workspaceSessionRef.current !== session) return 'completed';

    updateArticle(article.id, {
      scrapeStatus: 'uploading_pdf',
      scrapeNote: `Lendo e extraindo seções de "${file.name}"...`,
    });

    try {
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('model', selectedModelRef.current);
      formData.append('allowFallback', String(allowFallbackRef.current));

      const uploadResult = await safeFetchJson<{
        conclusionText?: string;
        methodologyText?: string;
        resumeText?: string;
        note?: string;
        error?: string;
      }>('/api/articles/upload-pdf', {
        method: 'POST',
        body: formData,
      });

      if (workspaceSessionRef.current !== session) return 'completed';

      if (
        !uploadResult.ok ||
        (!uploadResult.data?.conclusionText &&
          !uploadResult.data?.methodologyText &&
          !uploadResult.data?.resumeText)
      ) {
        throw new Error(uploadResult.error || 'Falha ao ler o arquivo PDF.');
      }

      const extractedConclusion = uploadResult.data.conclusionText || article.conclusionText || '';
      const extractedMethodology =
        uploadResult.data.methodologyText || article.methodologyText || undefined;
      const extractedResume = uploadResult.data.resumeText || article.resumeText || undefined;

      const updatedArticle: ArticleRecord = {
        ...article,
        conclusionText: extractedConclusion,
        methodologyText: extractedMethodology,
        resumeText: extractedResume,
        contentSource: 'manual_pdf',
        scrapeNote: uploadResult.data.note,
      };

      if (triggerValidator) {
        updateArticle(article.id, {
          conclusionText: extractedConclusion,
          methodologyText: extractedMethodology,
          resumeText: extractedResume,
          contentSource: 'manual_pdf',
          scrapeNote: uploadResult.data.note,
          scrapeStatus: article.analysis ? 'completed' : 'pending',
        });
        return await validateSingleArticle(updatedArticle);
      }

      updateArticle(article.id, {
        conclusionText: extractedConclusion,
        methodologyText: extractedMethodology,
        resumeText: extractedResume,
        contentSource: 'manual_pdf',
        scrapeNote: uploadResult.data.note,
        scrapeStatus: 'analyzing',
      });

      if (extractedConclusion.trim().length >= 40) {
        await analyzeArticle(updatedArticle, extractedConclusion);
      } else {
        updateArticle(article.id, { scrapeStatus: 'pending' });
      }
      return 'completed';
    } catch (err) {
      if (workspaceSessionRef.current === session) {
        updateArticle(article.id, {
          scrapeStatus: 'error',
          scrapeNote: err instanceof Error ? err.message : 'Erro ao processar PDF manual.',
        });
      }
      return 'error';
    }
  };

  const pumpManualPdfQueue = () => {
    if (manualPdfActiveWorkersRef.current === 0 && manualPdfQueueRef.current.length > 0) {
      manualPdfEffectiveLimitRef.current = batchConcurrencyRef.current;
      manualPdfDowngradedRef.current = false;
    }

    while (
      manualPdfActiveWorkersRef.current < manualPdfEffectiveLimitRef.current &&
      manualPdfQueueRef.current.length > 0
    ) {
      const nextJob = manualPdfQueueRef.current.shift();
      if (!nextJob) break;

      manualPdfActiveWorkersRef.current += 1;
      manualPdfActiveIdsRef.current.add(nextJob.article.id);
      syncManualPdfStatus();

      void (async () => {
        const outcome = await processSingleManualPdfJob(nextJob);
        manualPdfActiveIdsRef.current.delete(nextJob.article.id);
        manualPdfActiveWorkersRef.current = Math.max(0, manualPdfActiveWorkersRef.current - 1);

        if (outcome === 'error' && manualPdfEffectiveLimitRef.current > 1) {
          manualPdfEffectiveLimitRef.current = 1;
          manualPdfDowngradedRef.current = true;
        }

        if (manualPdfActiveWorkersRef.current === 0 && manualPdfQueueRef.current.length === 0) {
          manualPdfDowngradedRef.current = false;
          manualPdfEffectiveLimitRef.current = batchConcurrencyRef.current;
        }

        syncManualPdfStatus();

        if (manualPdfQueueRef.current.length > 0) {
          setTimeout(() => pumpManualPdfQueue(), 300);
        }
      })();
    }
  };

  const handleUploadManualPdf = (article: ArticleRecord, file: File) => {
    setGlobalError(null);
    // Avoid duplicating an upload for the exact same article already being processed
    if (manualPdfActiveIdsRef.current.has(article.id)) return;

    // Replace any pending queued file for this same article
    manualPdfQueueRef.current = manualPdfQueueRef.current.filter(
      (item) => item.article.id !== article.id
    );

    const session = workspaceSessionRef.current;
    const triggerValidator = articlesSubTabRef.current === 'validator';
    manualPdfQueueRef.current.push({ article, file, session, triggerValidator });

    updateArticle(article.id, {
      scrapeStatus: 'uploading_pdf',
      scrapeNote: `PDF "${file.name}" enfileirado para leitura em segundo plano...`,
    });

    syncManualPdfStatus();
    pumpManualPdfQueue();
  };

  const handleGenerateSample = (percentage: number) => {
    const analyzed = workspace.articles.filter((a) => a.analysis);
    if (analyzed.length === 0) return;

    const targetCount = Math.max(1, Math.ceil((analyzed.length * percentage) / 100));
    const shuffled = [...analyzed].sort(() => Math.random() - 0.5);
    const chosenIds = new Set(shuffled.slice(0, targetCount).map((a) => a.id));

    setWorkspace((prev) => ({
      ...prev,
      articles: prev.articles.map((a) => ({
        ...a,
        inSample: a.manuallyVerified ? true : chosenIds.has(a.id),
      })),
    }));
  };

  const handleRunSynthesis = async () => {
    const analyzed = workspace.articles.filter((a) => a.analysis);
    if (analyzed.length === 0) {
      setGlobalError('Analise ao menos um artigo antes de gerar a síntese da Tétrade e Tabela A1–A10.');
      return;
    }

    setGlobalError(null);
    setIsSynthesizing(true);
    try {
      const synResult = await safeFetchJson<{
        synthesis?: {
          tetradChangeSummary?: string;
          existingTetradUpdates?: Array<{
            id: string;
            status: 'reinforced' | 'updated';
            updatedLabel?: string;
            changeExplanation: string;
            supportingArticleIds: string[];
          }>;
          newTetradItems?: Array<Record<string, unknown>>;
          tableChangeSummary?: string;
          tableUpdates?: Array<Record<string, unknown>>;
          newTableRows?: Array<Record<string, unknown>>;
        };
        error?: string;
      }>('/api/synthesis/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          articles: analyzed,
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
        }),
      });
      if (!synResult.ok || !synResult.data?.synthesis) {
        throw new Error(synResult.error || 'Falha ao consolidar Tétrade e Tabela A1–A10.');
      }

      const syn = synResult.data.synthesis;
      const validIds = new Set(analyzed.map((a) => a.id));
      const cleanIds = (arr: unknown): string[] =>
        Array.isArray(arr) ? arr.map(String).filter((id) => validIds.has(id)) : [];

      // Merge Tetrad updates onto baseline while preserving researcher-added items
      const existingMap = new Map<
        string,
        {
          status: 'reinforced' | 'updated';
          updatedLabel?: string;
          changeExplanation: string;
          supportingArticleIds: string[];
        }
      >();
      for (const u of syn.existingTetradUpdates || []) {
        if (u?.id) existingMap.set(String(u.id), u);
      }

      const mergedBaselineTetrad: TetradItem[] = BASELINE_TETRAD.map((baseItem) => {
        const update = existingMap.get(baseItem.id);
        if (!update) {
          return { ...baseItem, status: 'baseline', supportingArticleIds: [], accepted: true };
        }
        const isUpdated = update.status === 'updated' && Boolean(update.updatedLabel);
        return {
          ...baseItem,
          originalLabel: baseItem.label,
          label: isUpdated && update.updatedLabel ? update.updatedLabel : baseItem.label,
          status: isUpdated ? 'updated' : 'reinforced',
          changeExplanation: update.changeExplanation || '',
          supportingArticleIds: cleanIds(update.supportingArticleIds),
          accepted: true,
        };
      });

      const validQuadrants = new Set<TetradQuadrant>([
        'enhances',
        'reverses',
        'retrieves',
        'obsolesces',
      ]);
      const generatedNewTetrad: TetradItem[] = (syn.newTetradItems || [])
        .filter((n: Record<string, unknown>) =>
          validQuadrants.has(String(n.quadrant).toLowerCase() as TetradQuadrant)
        )
        .map((n: Record<string, unknown>, idx: number) => ({
          id: `tet-new-${idx + 1}`,
          quadrant: String(n.quadrant).toLowerCase() as TetradQuadrant,
          category: n.category ? String(n.category) : undefined,
          label: String(n.label || ''),
          status: 'new' as const,
          changeExplanation: String(n.changeExplanation || ''),
          supportingArticleIds: cleanIds(n.supportingArticleIds),
          accepted: true,
        }));

      // Merge Table A1-A10 updates
      const tableUpdateMap = new Map<string, Record<string, unknown>>();
      for (const tu of syn.tableUpdates || []) {
        if (tu?.code) tableUpdateMap.set(String(tu.code).toUpperCase(), tu);
      }

      const mergedTable: AugmentationRow[] = BASELINE_AUGMENTATION_TABLE.map((baseRow) => {
        const upd = tableUpdateMap.get(baseRow.code);
        if (!upd) {
          return { ...baseRow, supportingArticleIds: [], hasChanges: false, decision: 'unchanged' };
        }
        const hasChanges = Boolean(upd.hasChanges);
        return {
          ...baseRow,
          hasChanges,
          proposedChallenge:
            hasChanges && upd.proposedChallenge
              ? String(upd.proposedChallenge)
              : baseRow.originalChallenge,
          proposedOpportunity:
            hasChanges && upd.proposedOpportunity
              ? String(upd.proposedOpportunity)
              : baseRow.originalOpportunity,
          changeRationale: String(upd.changeRationale || ''),
          supportingArticleIds: cleanIds(upd.supportingArticleIds),
          decision: hasChanges ? 'pending' : 'unchanged',
        };
      });

      const addedTableRows: AugmentationRow[] = (syn.newTableRows || []).map(
        (nr: Record<string, unknown>, idx: number) => ({
          code: String(nr.code || `A${11 + idx}`).toUpperCase(),
          form: String(nr.form || 'New GenAI Augmentation Dimension'),
          tetradSource: nr.tetradSource ? String(nr.tetradSource) : undefined,
          isNew: true,
          originalChallenge: '',
          originalOpportunity: '',
          proposedChallenge: String(nr.proposedChallenge || ''),
          proposedOpportunity: String(nr.proposedOpportunity || ''),
          hasChanges: true,
          changeRationale: String(nr.changeRationale || ''),
          supportingArticleIds: cleanIds(nr.supportingArticleIds),
          decision: 'pending',
        })
      );

      setWorkspace((prev) => ({
        ...prev,
        tetrad: [...mergedBaselineTetrad, ...generatedNewTetrad],
        augmentationTable: [...mergedTable, ...addedTableRows],
        tetradChangeSummary: syn.tetradChangeSummary || '',
        tableChangeSummary: syn.tableChangeSummary || '',
        lastSynthesizedAt: new Date().toISOString(),
      }));

      if (activeSection === 'articles') {
        setActiveSection('tetrad');
      }
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'Erro ao atualizar síntese da Tétrade e Tabela.'
      );
    } finally {
      setIsSynthesizing(false);
    }
  };

  const handleToggleTetradAccept = (id: string) => {
    setWorkspace((prev) => ({
      ...prev,
      tetrad: prev.tetrad.map((it) => (it.id === id ? { ...it, accepted: !it.accepted } : it)),
    }));
  };

  const handleUpdateTetradItem = (id: string, patch: Partial<TetradItem>) => {
    setWorkspace((prev) => ({
      ...prev,
      tetrad: prev.tetrad.map((it) => (it.id === id ? { ...it, ...patch } : it)),
    }));
  };

  const handleAddManualTetradItem = (item: Omit<TetradItem, 'id'>) => {
    const id = `tet-manual-${Date.now()}`;
    setWorkspace((prev) => ({
      ...prev,
      tetrad: [...prev.tetrad, { ...item, id }],
    }));
  };

  const handleUpdateTableRow = (code: string, patch: Partial<AugmentationRow>) => {
    setWorkspace((prev) => ({
      ...prev,
      augmentationTable: prev.augmentationTable.map((r) =>
        r.code === code ? { ...r, ...patch } : r
      ),
    }));
  };

  const handleResetWorkspace = () => {
    cancelBatchRef.current = true;
    cancelValidationBatchRef.current = true;
    workspaceSessionRef.current += 1;
    manualPdfQueueRef.current = [];
    manualPdfActiveIdsRef.current.clear();
    manualPdfDowngradedRef.current = false;
    setManualPdfStatus({ active: 0, queued: 0, downgradedToSingle: false });
    setIsBatchRunning(false);
    setIsValidatingBatch(false);
    setSelectedArticleId(null);
    setWorkspace(createInitialWorkspace());
    setConfirmResetOpen(false);
    setActiveSection('import');
  };

  const handleRestoreWorkspace = (restored: ResearchWorkspaceState) => {
    cancelBatchRef.current = true;
    cancelValidationBatchRef.current = true;
    workspaceSessionRef.current += 1;
    manualPdfQueueRef.current = [];
    manualPdfActiveIdsRef.current.clear();
    manualPdfDowngradedRef.current = false;
    setManualPdfStatus({ active: 0, queued: 0, downgradedToSingle: false });
    setIsBatchRunning(false);
    setIsValidatingBatch(false);
    setSelectedArticleId(null);
    setGlobalError(null);
    setWorkspace(restored);
  };

  const handleRenewLocalSession = async () => {
    setIsRenewingSession(true);
    try {
      const res = await initLocalSession(true);
      setLocalSessionActive(res.sessionActive);
      if (res.provider) {
        setProviderStatus(res.provider);
      }
      if (!res.ok && res.error) {
        setGlobalError(res.error);
      }
    } finally {
      setIsRenewingSession(false);
    }
  };

  const currentNav = NAV_ITEMS.find((n) => n.id === activeSection) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#0F172A]/30 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Navigation (256px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-white border-r border-[#E2E8F0] flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 border-b border-[#E2E8F0] flex items-center justify-between">
          <span className="font-display text-base font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
            Sinteze SDLC
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label={pick('Fechar menu lateral', 'Close sidebar')}
            className="p-1.5 text-[#64748B] hover:text-[#0F172A] lg:hidden"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            const countText =
              item.id === 'articles' && workspace.articles.length > 0
                ? `${analyzedCount}/${workspace.articles.length}`
                : item.id === 'tetrad'
                ? String(
                    workspace.tetrad.filter((t) => t.status === 'new' || t.status === 'updated')
                      .length || ''
                  )
                : item.id === 'table'
                ? String(
                    workspace.augmentationTable.filter((r) => r.hasChanges || r.isNew).length || ''
                  )
                : '';

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{pick(item.labelPt, item.labelEn)}</span>
                </span>
                {countText && (
                  <span className="text-xs font-mono tabular-nums text-[#64748B] shrink-0">
                    {countText}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#E2E8F0] space-y-3 text-xs">
          {/* Interface Language Selector (PT default / EN optional) */}
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[#64748B] font-medium whitespace-nowrap">
              <Globe className="w-3.5 h-3.5 shrink-0" />
              {pick('Idioma do menu', 'Interface language')}
            </span>
            <div
              className="inline-flex items-center p-0.5 rounded-md bg-[#F1F5F9] border border-[#E2E8F0]"
              role="group"
              aria-label={pick('Selecionar idioma da interface', 'Select interface language')}
            >
              <button
                type="button"
                onClick={() => setLang('pt')}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  lang === 'pt'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                PT
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  lang === 'en'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                EN
              </button>
            </div>
          </div>

          {workspace.articles.length > 0 && (
            <div>
              {confirmResetOpen ? (
                <div className="p-2.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] space-y-2">
                  <p className="text-[#991B1B] font-medium">
                    {pick('Limpar sessão local?', 'Clear local session?')}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleResetWorkspace}
                      className="px-2.5 py-1 text-white bg-[#B91C1C] rounded text-xs font-medium"
                    >
                      {pick('Limpar', 'Clear')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmResetOpen(false)}
                      className="px-2 py-1 text-[#475569] text-xs"
                    >
                      {pick('Cancelar', 'Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmResetOpen(true)}
                  className="inline-flex items-center gap-1.5 text-[#64748B] hover:text-[#B91C1C] transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {pick('Reiniciar sessão', 'Reset session')}
                </button>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Single-Row Header */}
        <header className="h-14 bg-white border-b border-[#E2E8F0] px-4 sm:px-6 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={pick('Abrir navegação', 'Open navigation')}
              className="p-1.5 text-[#475569] hover:text-[#0F172A] lg:hidden shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#64748B] hidden sm:inline whitespace-nowrap">
                {pick('Pesquisa SDLC', 'SDLC Research')}
              </span>
              <span className="text-[#CBD5E1] hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-[#0F172A] truncate">
                {pick(currentNav.breadcrumbPt, currentNav.breadcrumbEn)}
              </span>
            </div>
          </div>

          <div className="shrink-0">
            {activeSection === 'export' ? (
              <button
                type="button"
                onClick={() => setActiveSection('articles')}
                className="h-9 px-3.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
              >
                {pick('Voltar aos Artigos', 'Back to Articles')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveSection('export')}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                {pick('Exportar Relatório', 'Export Report')}
              </button>
            )}
          </div>
        </header>

        {/* Session Expired Reconnect Banner */}
        {sessionExpired && (
          <div className="mx-4 sm:mx-6 mt-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#FFFBEB] border border-[#FCD34D] text-xs text-[#92400E]">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#B45309]" />
              <span>
                {pick(
                  'A sessão de segurança da janela de visualização expirou. Seus artigos, filtros e análises continuam salvos localmente neste navegador.',
                  'The preview security session expired. Your articles, filters, and analyses remain saved locally in this browser.'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#B45309] text-white font-medium hover:bg-[#92400E] transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {pick('Reconectar sessão', 'Reconnect session')}
            </button>
          </div>
        )}

        {/* Global Error Banner */}
        {globalError && (
          <div className="mx-4 sm:mx-6 mt-4 flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{globalError}</span>
            </div>
            <button
              type="button"
              onClick={() => setGlobalError(null)}
              aria-label={pick('Dispensar aviso', 'Dismiss alert')}
              className="p-1 hover:text-[#7F1D1D]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Viewport Container */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-7">
          {activeSection === 'import' && (
            <ImportView
              existingCount={workspace.articles.length}
              onImportArticles={handleImportArticles}
            />
          )}

          {activeSection === 'articles' && (
            <ArticlesView
              articles={workspace.articles}
              sourceLabel={workspace.sourceLabel}
              activeSubTab={articlesSubTab}
              onChangeSubTab={setArticlesSubTab}
              selectedModel={selectedModel}
              allowModelFallback={allowModelFallback}
              batchConcurrency={batchConcurrency}
              onChangeModel={handleModelChange}
              onChangeAllowFallback={handleAllowFallbackChange}
              onChangeBatchConcurrency={handleBatchConcurrencyChange}
              isBatchRunning={isBatchRunning}
              batchProgress={batchProgress}
              manualPdfStatus={manualPdfStatus}
              isSynthesizing={isSynthesizing}
              onStartBatch={handleStartBatch}
              onStopBatch={handleStopBatch}
              onSelectArticle={setSelectedArticleId}
              onScrapeSingle={(art) => {
                void scrapeAndAnalyzeSingle(art, false);
              }}
              onUploadManualPdf={handleUploadManualPdf}
              onGenerateSample={handleGenerateSample}
              onRunSynthesis={handleRunSynthesis}
              onGoToImport={() => setActiveSection('import')}
              validationQuestions={validationQuestions}
              validationDefaultFields={validationDefaultFields}
              validationAutoScrape={validationAutoScrape}
              onChangeValidationQuestions={handleValidationQuestionsChange}
              onChangeValidationDefaultFields={handleValidationDefaultFieldsChange}
              onChangeValidationAutoScrape={handleValidationAutoScrapeChange}
              isValidatingBatch={isValidatingBatch}
              validationProgress={validationProgress}
              onStartValidationBatch={handleStartValidationBatch}
              onStopValidationBatch={handleStopValidationBatch}
              onValidateSingle={(art) => {
                void validateSingleArticle(art);
              }}
            />
          )}

          {activeSection === 'tetrad' && (
            <TetradView
              tetrad={workspace.tetrad}
              articles={workspace.articles}
              changeSummary={workspace.tetradChangeSummary}
              lastSynthesizedAt={workspace.lastSynthesizedAt}
              isSynthesizing={isSynthesizing}
              onRunSynthesis={handleRunSynthesis}
              onToggleAcceptItem={handleToggleTetradAccept}
              onUpdateItem={handleUpdateTetradItem}
              onAddManualItem={handleAddManualTetradItem}
              onInspectArticle={setSelectedArticleId}
            />
          )}

          {activeSection === 'table' && (
            <AugmentationTableView
              rows={workspace.augmentationTable}
              articles={workspace.articles}
              changeSummary={workspace.tableChangeSummary}
              isSynthesizing={isSynthesizing}
              onRunSynthesis={handleRunSynthesis}
              onUpdateRow={handleUpdateTableRow}
              onInspectArticle={setSelectedArticleId}
            />
          )}

          {activeSection === 'export' && (
            <ExportView
              state={workspace}
              providerStatus={providerStatus}
              localSessionActive={localSessionActive}
              isRenewingSession={isRenewingSession}
              onRenewLocalSession={handleRenewLocalSession}
              onRestoreWorkspace={handleRestoreWorkspace}
            />
          )}
        </main>
      </div>

      {/* Article Inspection & Paywall Fallback Drawer */}
      <ArticleDrawer
        article={selectedArticle}
        onClose={() => setSelectedArticleId(null)}
        onUpdateArticle={updateArticle}
        onUploadManualPdf={handleUploadManualPdf}
        onScrapeAndAnalyze={async (art) => {
          await scrapeAndAnalyzeSingle(art, true);
        }}
        onAnalyzeOnly={analyzeArticle}
        onValidateQuestions={async (art) => {
          await validateSingleArticle(art);
        }}
        hasActiveValidationQuestions={validationQuestions.some(
          (q) => q.enabled && q.text.trim().length > 0
        )}
      />
    </div>
  );
}
