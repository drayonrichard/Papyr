import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  DownloadCloud,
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
  Sparkles,
  FolderPlus,
  FolderKanban,
  HardDrive,
  Lock,
  Pencil,
} from 'lucide-react';
import type {
  AppSection,
  ArticleAnalysis,
  ArticleRecord,
  AugmentationRow,
  BaseDocumentSpec,
  BatchConcurrency,
  CoherenceCriterion,
  CoherenceEvaluation,
  CustomSynthesisView,
  DiscoveredPaper,
  AIModelId,
  MarkdownSourceMode,
  PdfExtractionDiagnostics,
  ProjectDiscoverySession,
  ProjectTemplateKind,
  QuestionValidationAnswer,
  RawArticleRecord,
  ResearchProject,
  ScoringWeights,
  TetradItem,
  TetradQuadrant,
  ValidationFieldKey,
  ValidationQuestion,
} from './types';
import {
  computePaperScore,
  computeValidationSignature,
  createDefaultCoherenceCriteria,
  createDefaultValidationQuestions,
  DEFAULT_SCORING_WEIGHTS,
  DEFAULT_VALIDATION_FIELDS,
  getEffectiveQuestionFields,
} from './data/validationDefaults';
import {
  createResearchProject,
  deleteProjectById,
  getRawArticle,
  isStructuredTetradTemplate,
  loadAllProjects,
  makeRawArticleKey,
  replaceAllProjectsFromRestore,
  saveActiveProjectId,
  saveProject,
  saveRawArticle,
  type FullBackupEnvelope,
} from './utils/projectDb';
import { useI18n } from './i18n/I18nContext';
import {
  initLocalSession,
  safeFetchBinary,
  safeFetchJson,
  SESSION_ACTIVE_EVENT,
  SESSION_EXPIRED_EVENT,
  type LocalProviderStatus,
} from './utils/safeFetch';
import { ImportView } from './components/ImportView';
import {
  DownloadArticlesView,
  isArticleDownloadedValid,
} from './components/DownloadArticlesView';
import { RawArticleViewerModal } from './components/RawArticleViewerModal';
import type { ExtractedPdfUploadResult } from './components/BatchPdfImportPanel';
import { ArticlesView } from './components/ArticlesView';
import { ArticleDrawer } from './components/ArticleDrawer';
import { SynthesisStudioView } from './components/SynthesisStudioView';
import { TetradView } from './components/TetradView';
import { AugmentationTableView } from './components/AugmentationTableView';
import { ExportView } from './components/ExportView';
import { BackupSettingsView } from './components/BackupSettingsView';
import { FirstRunOnboardingView } from './components/FirstRunOnboardingView';
import { ModelPicker } from './components/ModelPicker';
import {
  doesModelBelongToProvider,
  getDefaultModel,
  normalizeStoredModelId,
  type AIProviderId,
} from './data/aiModelCatalog';
import {
  canonicalDoiKey,
  canonicalTitleKey,
  deduplicateArticleRecordsFirstOccurrence,
} from './utils/paperDedup';
import { normalizeKnownOaPdfHref } from './utils/oaUrlNormalizer';
import { enrichCitationsOpenAlexBrowser } from './utils/browserAcademicFallback';
import { base64ToBlob } from './utils/zipBuilder';
import { sleepAbortable } from './utils/batchRunner';

function normalizeBatchConcurrency(raw?: unknown): BatchConcurrency {
  if (raw === 1 || raw === 2 || raw === 3) return raw;
  return 2;
}

function normalizeTitleForMatch(title: string): string {
  return canonicalTitleKey(title);
}

function normalizeDoiForMatch(doi?: string): string {
  return canonicalDoiKey(doi);
}

function formatArtId(n: number): string {
  return `ART-${String(n).padStart(3, '0')}`;
}

function nextArticleNumber(articles: ArticleRecord[]): number {
  let maxNum = 0;
  for (const a of articles) {
    const m = a.id.match(/(\d+)/);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val > maxNum) maxNum = val;
    }
  }
  return maxNum + 1;
}

function sanitizeLoadedProject(proj: ResearchProject): ResearchProject {
  const weights = proj.scoringWeights || DEFAULT_SCORING_WEIGHTS;
  const articles = (proj.articles || []).map((a) => {
    const rawStatus = a.scrapeStatus as string;
    const normalizedStatus: ArticleRecord['scrapeStatus'] =
      rawStatus === 'downloading'
        ? a.rawDownloaded
          ? 'downloaded'
          : 'pending'
        : rawStatus === 'uploading_pdf'
        ? a.rawDownloaded
          ? 'downloaded'
          : a.conclusionText
          ? 'pending'
          : 'paywall'
        : rawStatus === 'scraping' || rawStatus === 'analyzing'
        ? a.rawDownloaded
          ? 'downloaded'
          : 'pending'
        : a.scrapeStatus;

    const cleanArt: ArticleRecord = {
      ...a,
      scrapeStatus: normalizedStatus,
      questionValidation:
        a.questionValidation?.status === 'validating'
          ? { ...a.questionValidation, status: 'idle' as const }
          : a.questionValidation,
    };

    if (
      !cleanArt.scoreBreakdown &&
      (cleanArt.questionValidation?.status === 'completed' ||
        typeof cleanArt.citationCount === 'number')
    ) {
      cleanArt.scoreBreakdown = computePaperScore(cleanArt, weights);
    }
    return cleanArt;
  });

  return {
    ...proj,
    articles,
  };
}

interface NavDef {
  id: AppSection;
  labelPt: string;
  labelEn: string;
  breadcrumbPt: string;
  breadcrumbEn: string;
  icon: React.ComponentType<{ className?: string }>;
  structuredOnly?: boolean;
}

const ALL_NAV_ITEMS: NavDef[] = [
  {
    id: 'import',
    labelPt: '1. Descoberta & Importar',
    labelEn: '1. Discovery & Import',
    breadcrumbPt: '1. Descoberta & Importação',
    breadcrumbEn: '1. Discovery & Import',
    icon: FileSpreadsheet,
  },
  {
    id: 'download',
    labelPt: '2. Baixar Artigos',
    labelEn: '2. Download Articles',
    breadcrumbPt: '2. Baixar Artigos (OA + PDFs)',
    breadcrumbEn: '2. Download Articles (OA + PDFs)',
    icon: DownloadCloud,
  },
  {
    id: 'articles',
    labelPt: '3. Inspecionar & Validar',
    labelEn: '3. Inspect & Validate',
    breadcrumbPt: '3. Inspecionar, Validar & Pontuar',
    breadcrumbEn: '3. Inspect, Validate & Score',
    icon: ListChecks,
  },
  {
    id: 'synthesis',
    labelPt: '4. Estúdio de Síntese',
    labelEn: '4. Synthesis Studio',
    breadcrumbPt: '4. Estúdio de Síntese & PDFs Base',
    breadcrumbEn: '4. Synthesis Studio & Base PDFs',
    icon: Sparkles,
  },
  {
    id: 'tetrad',
    labelPt: 'Tétrade',
    labelEn: 'Tetrad',
    breadcrumbPt: 'Tétrade de McLuhan',
    breadcrumbEn: "McLuhan's Tetrad",
    icon: LayoutGrid,
    structuredOnly: true,
  },
  {
    id: 'table',
    labelPt: 'Tabela Sintetizada',
    labelEn: 'Synthesized Table',
    breadcrumbPt: 'Tabela de Pontos Sintetizados',
    breadcrumbEn: 'Synthesized Points Table',
    icon: Table2,
    structuredOnly: true,
  },
  {
    id: 'export',
    labelPt: 'Exportar Relatório',
    labelEn: 'Export Report',
    breadcrumbPt: 'Exportação de Relatórios & CSV',
    breadcrumbEn: 'Reports & CSV Export',
    icon: Download,
  },
  {
    id: 'backup',
    labelPt: 'Backup & Configurações',
    labelEn: 'Backup & Settings',
    breadcrumbPt: 'Backup Local, Snapshots & Google Drive',
    breadcrumbEn: 'Local Backup, Snapshots & Google Drive',
    icon: HardDrive,
  },
];

const EMPTY_PLACEHOLDER_PROJECT: ResearchProject = createResearchProject({
  id: 'proj-loading',
  name: 'Pesquisa Geral',
  templateKind: 'general',
});

export default function App() {
  const { lang, setLang, pick } = useI18n();

  // Multi-project IndexedDB state
  const [dbReady, setDbReady] = useState(false);
  const [projects, setProjects] = useState<ResearchProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [activeSection, setActiveSection] = useState<AppSection>('import');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Project management modals (Create, Edit, Delete)
  const [newProjectModalOpen, setNewProjectModalOpen] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjTopic, setNewProjTopic] = useState('');
  const [newProjObjective, setNewProjObjective] = useState('');
  const [newProjTemplate, setNewProjTemplate] = useState<ProjectTemplateKind>('general');
  const [editProjectModalOpen, setEditProjectModalOpen] = useState(false);
  const [editProjName, setEditProjName] = useState('');
  const [editProjTopic, setEditProjTopic] = useState('');
  const [editProjObjective, setEditProjObjective] = useState('');
  const [confirmDeleteProjectOpen, setConfirmDeleteProjectOpen] = useState(false);

  // Article inspection drawer & Stage 2 raw article viewer modal
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [rawViewerArticleId, setRawViewerArticleId] = useState<string | null>(null);

  // Stage 2 pure raw download queue state (zero AI)
  const [isRawBatchRunning, setIsRawBatchRunning] = useState(false);
  const [rawBatchProgress, setRawBatchProgress] = useState<{
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
  }>({
    done: 0,
    total: 0,
    activeCount: 0,
    currentTitle: '',
  });
  const cancelRawBatchRef = useRef(false);
  const rawBatchAbortRef = useRef<AbortController | null>(null);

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
  const analysisBatchAbortRef = useRef<AbortController | null>(null);

  // Unified Validator batch state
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
  const validationBatchAbortRef = useRef<AbortController | null>(null);

  // Citation enrichment loading state
  const [isEnrichingCitations, setIsEnrichingCitations] = useState(false);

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
  const [providerStatus, setProviderStatus] = useState<LocalProviderStatus | null>(null);
  const [localSessionActive, setLocalSessionActive] = useState(false);
  const [isRenewingSession, setIsRenewingSession] = useState(false);

  // Hydrate projects from IndexedDB on initial mount
  useEffect(() => {
    let mounted = true;
    void loadAllProjects()
      .then(({ projects: loaded, activeProjectId: loadedActiveId }) => {
        if (!mounted) return;
        const cleanProjects = loaded.map(sanitizeLoadedProject);
        setProjects(cleanProjects);
        setActiveProjectId(loadedActiveId);
        const active =
          cleanProjects.find((p) => p.id === loadedActiveId) || cleanProjects[0];
        if (active) {
          const hasAnyDownloaded = active.articles.some((a) => isArticleDownloadedValid(a));
          setActiveSection(
            active.articles.length === 0
              ? 'import'
              : hasAnyDownloaded
              ? 'articles'
              : 'download'
          );
        }
        setDbReady(true);
      })
      .catch((err) => {
        console.error('Failed to load IndexedDB projects:', err);
        if (mounted) setDbReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const activeProject: ResearchProject = useMemo(() => {
    return (
      projects.find((p) => p.id === activeProjectId) ||
      projects[0] ||
      EMPTY_PLACEHOLDER_PROJECT
    );
  }, [projects, activeProjectId]);

  // Debounced persist of activeProject to IndexedDB
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!dbReady || !activeProject || activeProject.id === 'proj-loading') return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void saveProject(activeProject).catch((err) =>
        console.error('IndexedDB saveProject failed:', err)
      );
    }, 280);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [activeProject, dbReady]);

  const updateActiveProject = useCallback(
    (updater: (prev: ResearchProject) => ResearchProject) => {
      setProjects((prevList) =>
        prevList.map((p) =>
          p.id === activeProjectId
            ? { ...updater(p), updatedAt: new Date().toISOString() }
            : p
        )
      );
    },
    [activeProjectId]
  );

  // Derived active provider & project settings + refs for async batch workers
  const activeProvider: AIProviderId = providerStatus?.activeProvider || 'gemini';
  const aiEnabled: boolean = providerStatus ? providerStatus.aiEnabled !== false && activeProvider !== 'none' : true;
  const providerDefaultModel: string =
    normalizeStoredModelId(providerStatus?.defaultModel) ||
    normalizeStoredModelId(providerStatus?.activeModel) ||
    getDefaultModel(activeProvider);
  const normalizedProjectModel: string = normalizeStoredModelId(activeProject.selectedModel);
  const selectedModel: string =
    activeProvider === 'none'
      ? ''
      : normalizedProjectModel &&
        doesModelBelongToProvider(activeProvider, normalizedProjectModel)
      ? normalizedProjectModel
      : providerDefaultModel;
  const allowModelFallback: boolean = activeProject.allowModelFallback !== false;
  const batchConcurrency: BatchConcurrency = normalizeBatchConcurrency(
    activeProject.batchConcurrency
  );
  const validationQuestions: ValidationQuestion[] =
    activeProject.validationQuestions ?? createDefaultValidationQuestions();
  const coherenceCriteria: CoherenceCriterion[] =
    activeProject.coherenceCriteria ?? createDefaultCoherenceCriteria();
  const scoringWeights: ScoringWeights =
    activeProject.scoringWeights ?? DEFAULT_SCORING_WEIGHTS;
  const validationDefaultFields: ValidationFieldKey[] =
    activeProject.validationDefaultFields ?? DEFAULT_VALIDATION_FIELDS;
  const validationAutoScrape: boolean = activeProject.validationAutoScrape !== false;

  const activeProjectRef = useRef(activeProject);
  const aiEnabledRef = useRef<boolean>(aiEnabled);
  const selectedModelRef = useRef<AIModelId>(selectedModel);
  const allowFallbackRef = useRef<boolean>(allowModelFallback);
  const batchConcurrencyRef = useRef<BatchConcurrency>(batchConcurrency);
  const validationQuestionsRef = useRef<ValidationQuestion[]>(validationQuestions);
  const coherenceCriteriaRef = useRef<CoherenceCriterion[]>(coherenceCriteria);
  const scoringWeightsRef = useRef<ScoringWeights>(scoringWeights);
  const validationDefaultFieldsRef = useRef<ValidationFieldKey[]>(validationDefaultFields);
  const validationAutoScrapeRef = useRef<boolean>(validationAutoScrape);

  activeProjectRef.current = activeProject;
  aiEnabledRef.current = aiEnabled;
  selectedModelRef.current = selectedModel;
  allowFallbackRef.current = allowModelFallback;
  batchConcurrencyRef.current = batchConcurrency;
  validationQuestionsRef.current = validationQuestions;
  coherenceCriteriaRef.current = coherenceCriteria;
  scoringWeightsRef.current = scoringWeights;
  validationDefaultFieldsRef.current = validationDefaultFields;
  validationAutoScrapeRef.current = validationAutoScrape;

  // Session lifecycle listeners
  useEffect(() => {
    const onExpired = () => {
      setSessionExpired(true);
      cancelRawBatchRef.current = true;
      rawBatchAbortRef.current?.abort();
      cancelBatchRef.current = true;
      analysisBatchAbortRef.current?.abort();
      cancelValidationBatchRef.current = true;
      validationBatchAbortRef.current?.abort();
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
      if (res.provider) setProviderStatus(res.provider);
    });
    return () => {
      active = false;
    };
  }, []);

  const resetRunningQueues = () => {
    cancelRawBatchRef.current = true;
    rawBatchAbortRef.current?.abort();
    cancelBatchRef.current = true;
    analysisBatchAbortRef.current?.abort();
    cancelValidationBatchRef.current = true;
    validationBatchAbortRef.current?.abort();
    workspaceSessionRef.current += 1;
    manualPdfQueueRef.current = [];
    manualPdfActiveIdsRef.current.clear();
    manualPdfDowngradedRef.current = false;
    setManualPdfStatus({ active: 0, queued: 0, downgradedToSingle: false });
    setIsRawBatchRunning(false);
    setIsBatchRunning(false);
    setIsValidatingBatch(false);
    setSelectedArticleId(null);
    setRawViewerArticleId(null);
  };

  // Switch active project
  const handleSelectProject = (projectId: string) => {
    if (projectId === activeProjectId) return;
    resetRunningQueues();
    setGlobalError(null);
    setActiveProjectId(projectId);
    void saveActiveProjectId(projectId);
    const target = projects.find((p) => p.id === projectId);
    if (target) {
      if (
        !isStructuredTetradTemplate(target.templateKind) &&
        (activeSection === 'tetrad' || activeSection === 'table')
      ) {
        setActiveSection('synthesis');
      }
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newProjName.trim();
    if (!name) return;

    const created = createResearchProject({
      name,
      researchTopic: newProjTopic.trim(),
      researchObjective: newProjObjective.trim(),
      templateKind: newProjTemplate,
    });

    resetRunningQueues();
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    await saveProject(created);
    await saveActiveProjectId(created.id);

    setNewProjName('');
    setNewProjTopic('');
    setNewProjObjective('');
    setNewProjTemplate('general');
    setNewProjectModalOpen(false);
    setActiveSection('import');
  };

  const handleCreateFirstProjectFromOnboarding = async (input: {
    name: string;
    researchTopic: string;
    researchObjective: string;
    templateKind: ProjectTemplateKind;
    selectedModel?: string;
  }) => {
    const created = createResearchProject({
      name: input.name,
      researchTopic: input.researchTopic,
      researchObjective: input.researchObjective,
      templateKind: input.templateKind,
    });
    if (input.selectedModel) {
      created.selectedModel = input.selectedModel;
    }
    resetRunningQueues();
    setProjects([created]);
    setActiveProjectId(created.id);
    await saveProject(created);
    await saveActiveProjectId(created.id);
    setActiveSection('import');
  };

  const openEditProjectModal = () => {
    if (!activeProject || activeProject.id === 'proj-loading') return;
    setEditProjName(activeProject.name);
    setEditProjTopic(activeProject.researchTopic || '');
    setEditProjObjective(activeProject.researchObjective || '');
    setEditProjectModalOpen(true);
  };

  const handleSaveEditedProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = editProjName.trim();
    if (!cleanName || !activeProject || activeProject.id === 'proj-loading') return;
    const updated: ResearchProject = {
      ...activeProject,
      name: cleanName,
      researchTopic: editProjTopic.trim(),
      researchObjective: editProjObjective.trim(),
      updatedAt: new Date().toISOString(),
    };
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    setEditProjectModalOpen(false);
    await saveProject(updated);
  };

  const handleDeleteActiveProject = async () => {
    if (projects.length === 0) return;
    const toDeleteId = activeProject.id;
    const remaining = projects.filter((p) => p.id !== toDeleteId);
    resetRunningQueues();
    setConfirmDeleteProjectOpen(false);
    await deleteProjectById(toDeleteId);

    if (remaining.length === 0) {
      setProjects([]);
      setActiveProjectId('');
      await saveActiveProjectId('');
      return;
    }

    const nextActive = remaining[0];
    setProjects(remaining);
    setActiveProjectId(nextActive.id);
    await saveActiveProjectId(nextActive.id);
    if (
      !isStructuredTetradTemplate(nextActive.templateKind) &&
      (activeSection === 'tetrad' || activeSection === 'table')
    ) {
      setActiveSection('synthesis');
    }
  };

  const handleRestoreAllProjects = async (
    envelope: FullBackupEnvelope,
    _sourceLabel: string
  ) => {
    resetRunningQueues();
    const restored = await replaceAllProjectsFromRestore(
      envelope.projects,
      envelope.activeProjectId
    );
    const clean = restored.projects.map(sanitizeLoadedProject);
    setProjects(clean);
    setActiveProjectId(restored.activeProjectId);
    const nextActive =
      clean.find((p) => p.id === restored.activeProjectId) || clean[0];
    if (
      nextActive &&
      !isStructuredTetradTemplate(nextActive.templateKind) &&
      (activeSection === 'tetrad' || activeSection === 'table')
    ) {
      setActiveSection('synthesis');
    }
  };

  const selectedArticle = useMemo(
    () => activeProject.articles.find((a) => a.id === selectedArticleId) || null,
    [activeProject.articles, selectedArticleId]
  );

  const rawViewerArticle = useMemo(
    () => activeProject.articles.find((a) => a.id === rawViewerArticleId) || null,
    [activeProject.articles, rawViewerArticleId]
  );

  const downloadedValidCount = useMemo(
    () => activeProject.articles.filter((a) => isArticleDownloadedValid(a)).length,
    [activeProject.articles]
  );

  const downloadedAndValidatedCount = useMemo(
    () =>
      activeProject.articles.filter(
        (a) =>
          isArticleDownloadedValid(a) &&
          (a.questionValidation?.status === 'completed' || Boolean(a.analysis))
      ).length,
    [activeProject.articles]
  );

  const hasArticles = activeProject.articles.length > 0;
  const stage3Unlocked = downloadedValidCount >= 1;
  const stage4AndExportUnlocked = downloadedAndValidatedCount >= 1;

  const getSectionLockInfo = useCallback(
    (
      sectionId: AppSection
    ): { locked: boolean; shortHintPt: string; shortHintEn: string; reasonPt: string; reasonEn: string } => {
      if (sectionId === 'import' || sectionId === 'backup') {
        return { locked: false, shortHintPt: '', shortHintEn: '', reasonPt: '', reasonEn: '' };
      }
      if (sectionId === 'download') {
        if (!hasArticles) {
          return {
            locked: true,
            shortHintPt: 'Adicione artigos na Etapa 1',
            shortHintEn: 'Add papers in Stage 1',
            reasonPt:
              'Adicione pelo menos 1 artigo em 1. Descoberta & Importar para liberar o download.',
            reasonEn:
              'Add at least 1 paper in 1. Discovery & Import to unlock downloading.',
          };
        }
        return { locked: false, shortHintPt: '', shortHintEn: '', reasonPt: '', reasonEn: '' };
      }
      if (sectionId === 'articles') {
        if (!hasArticles) {
          return {
            locked: true,
            shortHintPt: 'Adicione e baixe artigos',
            shortHintEn: 'Add & download papers',
            reasonPt:
              'Adicione artigos na Etapa 1 e baixe pelo menos 1 arquivo válido na Etapa 2 para liberar.',
            reasonEn:
              'Add papers in Stage 1 and download at least 1 valid file in Stage 2 to unlock.',
          };
        }
        if (!stage3Unlocked) {
          return {
            locked: true,
            shortHintPt: 'Baixe ≥ 1 artigo na Etapa 2',
            shortHintEn: 'Download ≥ 1 paper in Stage 2',
            reasonPt:
              'Baixe ou envie pelo menos 1 arquivo de artigo válido em 2. Baixar Artigos para liberar a inspeção e validação.',
            reasonEn:
              'Download or upload at least 1 valid article file in 2. Download Articles to unlock inspection and validation.',
          };
        }
        return { locked: false, shortHintPt: '', shortHintEn: '', reasonPt: '', reasonEn: '' };
      }
      // Stage 4: Synthesis Studio, Tetrad, Synthesized Table, Export Report require >= 1 downloaded & validated
      if (!hasArticles) {
        return {
          locked: true,
          shortHintPt: '0/1 baixado e validado',
          shortHintEn: '0/1 downloaded & validated',
          reasonPt:
            'Adicione artigos na Etapa 1, baixe na Etapa 2 e valide pelo menos 1 artigo na Etapa 3 para liberar.',
          reasonEn:
            'Add papers in Stage 1, download in Stage 2, and validate at least 1 paper in Stage 3 to unlock.',
        };
      }
      if (!stage4AndExportUnlocked) {
        return {
          locked: true,
          shortHintPt: `${downloadedAndValidatedCount}/1 baixado e validado`,
          shortHintEn: `${downloadedAndValidatedCount}/1 downloaded & validated`,
          reasonPt: `Necessário ter pelo menos 1 artigo baixado e validado (${downloadedAndValidatedCount}/1 pronto) para liberar Síntese e Exportação.`,
          reasonEn: `Requires at least 1 downloaded and validated article (${downloadedAndValidatedCount}/1 ready) to unlock Synthesis and Export.`,
        };
      }
      return { locked: false, shortHintPt: '', shortHintEn: '', reasonPt: '', reasonEn: '' };
    },
    [hasArticles, stage3Unlocked, stage4AndExportUnlocked, downloadedAndValidatedCount]
  );

  // Guard: if the active project no longer satisfies the prerequisite for the current section, redirect cleanly
  useEffect(() => {
    if (!dbReady) return;
    const lock = getSectionLockInfo(activeSection);
    if (!lock.locked) return;
    if (!hasArticles) {
      setActiveSection('import');
    } else if (!stage3Unlocked) {
      setActiveSection('download');
    } else {
      setActiveSection('articles');
    }
  }, [dbReady, activeProject.id, activeSection, hasArticles, stage3Unlocked, getSectionLockInfo]);

  const handlePersistDiscoverySession = useCallback(
    (session: ProjectDiscoverySession) => {
      updateActiveProject((prev) => ({
        ...prev,
        lastDiscoverySession: session,
      }));
    },
    [updateActiveProject]
  );

  const updateArticle = useCallback(
    (id: string, patch: Partial<ArticleRecord>) => {
      updateActiveProject((prev) => ({
        ...prev,
        articles: prev.articles.map((a) => (a.id === id ? { ...a, ...patch } : a)),
      }));
    },
    [updateActiveProject]
  );

  // Settings handlers
  const handleModelChange = (model: AIModelId) =>
    updateActiveProject((prev) => ({ ...prev, selectedModel: model }));
  const handleAllowFallbackChange = (allow: boolean) =>
    updateActiveProject((prev) => ({ ...prev, allowModelFallback: allow }));
  const handleBatchConcurrencyChange = (concurrency: BatchConcurrency) =>
    updateActiveProject((prev) => ({ ...prev, batchConcurrency: concurrency }));
  const handleValidationQuestionsChange = (next: ValidationQuestion[]) =>
    updateActiveProject((prev) => ({ ...prev, validationQuestions: next }));
  const handleCoherenceCriteriaChange = (next: CoherenceCriterion[]) =>
    updateActiveProject((prev) => ({ ...prev, coherenceCriteria: next }));
  const handleValidationDefaultFieldsChange = (next: ValidationFieldKey[]) =>
    updateActiveProject((prev) => ({ ...prev, validationDefaultFields: next }));
  const handleValidationAutoScrapeChange = (next: boolean) =>
    updateActiveProject((prev) => ({ ...prev, validationAutoScrape: next }));
  const handleChangeResearchContext = (patch: {
    researchTopic?: string;
    researchObjective?: string;
  }) => updateActiveProject((prev) => ({ ...prev, ...patch }));

  const handleChangeScoringWeights = (nextWeights: ScoringWeights) => {
    updateActiveProject((prev) => ({
      ...prev,
      scoringWeights: nextWeights,
      articles: prev.articles.map((a) =>
        a.questionValidation?.status === 'completed' ||
        typeof a.citationCount === 'number'
          ? { ...a, scoreBreakdown: computePaperScore(a, nextWeights) }
          : a
      ),
    }));
  };

  // Spreadsheet / CSV import (strict first-occurrence Set dedup before any scraping/PDF download)
  const handleImportArticles = (
    articles: ArticleRecord[],
    sourceLabel: string,
    meta?: { spreadsheetId?: string; selectedSheet?: string }
  ) => {
    resetRunningQueues();
    const weights = scoringWeightsRef.current;
    const { unique: uniqueIncoming } = deduplicateArticleRecordsFirstOccurrence(articles);
    const scored = uniqueIncoming.map((a) => {
      const normalizedFromResolved = a.resolvedUrl ? normalizeKnownOaPdfHref(a.resolvedUrl) : '';
      const normalizedFromUrl = a.url ? normalizeKnownOaPdfHref(a.url) : '';
      const resolvedUrl =
        normalizedFromResolved ||
        (normalizedFromUrl && normalizedFromUrl !== a.url ? normalizedFromUrl : undefined);
      const base = { ...a, resolvedUrl, sourceDatabase: 'sheet' as const };
      return typeof a.citationCount === 'number'
        ? { ...base, scoreBreakdown: computePaperScore(base, weights) }
        : base;
    });
    updateActiveProject((prev) => ({
      ...prev,
      sourceLabel,
      spreadsheetId: meta?.spreadsheetId,
      selectedSheet: meta?.selectedSheet,
      articles: scored,
    }));
    setGlobalError(null);
    setActiveSection('download');
  };

  // Multi-aggregator Discovery import (strict first-occurrence Set dedup against project + incoming)
  const handleAddDiscoveredPapers = (
    papers: DiscoveredPaper[],
    mode: 'append' | 'replace',
    label: string
  ) => {
    if (papers.length === 0) return;
    const weights = scoringWeightsRef.current;

    updateActiveProject((prev) => {
      const baseList = mode === 'replace' ? [] : [...prev.articles];
      const { unique: uniquePapers } = deduplicateArticleRecordsFirstOccurrence(papers, baseList);

      let nextNum = nextArticleNumber(baseList);
      let nextRow =
        baseList.length > 0 ? Math.max(...baseList.map((a) => a.rowIndex)) + 1 : 2;

      const added: ArticleRecord[] = uniquePapers.map((p) => {
        const normalizedOa = p.oaPdfUrl ? normalizeKnownOaPdfHref(p.oaPdfUrl) : '';
        const normalizedFromUrl = p.url ? normalizeKnownOaPdfHref(p.url) : '';
        const resolvedUrl =
          normalizedOa ||
          (normalizedFromUrl && normalizedFromUrl !== p.url ? normalizedFromUrl : undefined);
        const rec: ArticleRecord = {
          id: formatArtId(nextNum++),
          rowIndex: nextRow++,
          title: p.title,
          authors: p.authors,
          year: p.year,
          venue: p.venue,
          abstract: p.abstract,
          keywords: p.keywords || '',
          doi: p.doi,
          url: p.url,
          resolvedUrl,
          citationCount: p.citationCount,
          referenceCount: p.referenceCount,
          citationUpdatedAt:
            typeof p.citationCount === 'number' ? new Date().toISOString() : undefined,
          sourceDatabase: p.sourceDatabase,
          scrapeStatus: 'pending',
          contentSource: 'none',
          conclusionText: '',
          inSample: false,
          manuallyVerified: false,
          reviewerNote: '',
        };
        if (typeof rec.citationCount === 'number') {
          rec.scoreBreakdown = computePaperScore(rec, weights);
        }
        return rec;
      });

      return {
        ...prev,
        sourceLabel:
          mode === 'replace'
            ? label
            : prev.articles.length > 0
            ? `${prev.sourceLabel} + ${label}`
            : label,
        articles: [...baseList, ...added],
      };
    });

    setGlobalError(null);
  };

  // Batch local PDF upload matcher/creator (persists original PDF binary + raw full text to IndexedDB with 0 AI)
  const handleApplyBatchPdfResults = async (
    items: ExtractedPdfUploadResult[]
  ): Promise<{ matchedCount: number; createdCount: number }> => {
    let matchedCount = 0;
    let createdCount = 0;
    const projId = activeProjectRef.current.id;
    const now = new Date().toISOString();

    const updatedList = [...activeProjectRef.current.articles];
    let nextNum = nextArticleNumber(updatedList);
    let nextRow =
      updatedList.length > 0 ? Math.max(...updatedList.map((a) => a.rowIndex)) + 1 : 2;

    const rawRecordsToPersist: Array<Parameters<typeof saveRawArticle>[0]> = [];

    for (const item of items) {
      const pdfDoi = normalizeDoiForMatch(item.inferredDoi);
      const pdfTitle = normalizeTitleForMatch(
        item.inferredTitle || item.filename.replace(/\.pdf$/i, '')
      );

      const matchIdx = updatedList.findIndex((art) => {
        const artDoi = normalizeDoiForMatch(art.doi);
        if (pdfDoi && artDoi && pdfDoi === artDoi) return true;
        const artTitle = normalizeTitleForMatch(art.title);
        if (pdfTitle.length >= 16 && artTitle.length >= 16) {
          return (
            artTitle === pdfTitle ||
            artTitle.includes(pdfTitle.slice(0, 36)) ||
            pdfTitle.includes(artTitle.slice(0, 36))
          );
        }
        return false;
      });

      const hasRawPayload =
        Boolean(item.pdfFile) ||
        typeof item.rawMarkdown === 'string' ||
        typeof item.rawText === 'string';
      const rawMarkdown = item.rawMarkdown || item.rawText || '';
      const rawMarkdownLength = item.rawMarkdownLength ?? item.rawTextLength ?? rawMarkdown.length;
      const mdSource: MarkdownSourceMode =
        item.markdownSource || (rawMarkdown ? 'local_library' : 'legacy_text');

      if (matchIdx >= 0) {
        const existing = updatedList[matchIdx];
        updatedList[matchIdx] = {
          ...existing,
          abstract: existing.abstract || item.inferredAbstract || '',
          doi: existing.doi || item.inferredDoi || '',
          introductionText: item.introductionText || existing.introductionText,
          methodologyText: item.methodologyText || existing.methodologyText,
          resultsText: item.resultsText || existing.resultsText,
          resumeText: item.resumeText || existing.resumeText,
          conclusionText: item.conclusionText || existing.conclusionText,
          contentSource: 'manual_pdf',
          scrapeStatus: existing.analysis
            ? 'completed'
            : hasRawPayload
            ? 'downloaded'
            : 'pending',
          scrapeNote:
            item.note || `PDF "${item.filename}" + Markdown (.md) salvos localmente (pronto para Etapa 3).`,
          rawDownloaded: hasRawPayload ? true : existing.rawDownloaded,
          rawHasPdf: item.pdfFile ? true : existing.rawHasPdf,
          rawPdfFilename: item.pdfFile ? item.filename : existing.rawPdfFilename,
          rawPdfBytes: item.pdfFile ? item.pdfFile.size : existing.rawPdfBytes,
          rawTextLength: hasRawPayload ? rawMarkdownLength : existing.rawTextLength,
          rawMarkdownLength: hasRawPayload ? rawMarkdownLength : existing.rawMarkdownLength,
          markdownSource: hasRawPayload ? mdSource : existing.markdownSource,
          rawDownloadedAt: hasRawPayload ? now : existing.rawDownloadedAt,
          rawSource: hasRawPayload ? 'manual_pdf' : existing.rawSource,
          rawDiagnostics: item.diagnostics || existing.rawDiagnostics,
        };
        if (hasRawPayload) {
          rawRecordsToPersist.push({
            key: makeRawArticleKey(projId, existing.id),
            projectId: projId,
            articleId: existing.id,
            source: 'manual_pdf',
            hasPdf: Boolean(item.pdfFile),
            pdfFilename: item.filename,
            pdfSizeBytes: item.pdfFile?.size || 0,
            pdfBlob: item.pdfFile,
            rawText: rawMarkdown,
            rawTextLength: rawMarkdownLength,
            rawMarkdown,
            rawMarkdownLength,
            pageMarkdowns: item.pageMarkdowns,
            markdownSource: mdSource,
            diagnostics: item.diagnostics,
            downloadedAt: now,
          });
        }
        matchedCount += 1;
      } else {
        const newId = formatArtId(nextNum++);
        updatedList.push({
          id: newId,
          rowIndex: nextRow++,
          title: item.inferredTitle || item.filename.replace(/\.pdf$/i, ''),
          authors: '',
          year: '',
          venue: '',
          abstract: item.inferredAbstract || '',
          keywords: '',
          doi: item.inferredDoi || '',
          url: '',
          sourceDatabase: 'pdf_upload',
          scrapeStatus: hasRawPayload ? 'downloaded' : 'pending',
          contentSource: 'manual_pdf',
          introductionText: item.introductionText,
          methodologyText: item.methodologyText,
          resultsText: item.resultsText,
          resumeText: item.resumeText,
          conclusionText: item.conclusionText || '',
          scrapeNote:
            item.note || `PDF "${item.filename}" + Markdown (.md) salvos localmente (pronto para Etapa 3).`,
          rawDownloaded: hasRawPayload,
          rawHasPdf: Boolean(item.pdfFile),
          rawPdfFilename: item.pdfFile ? item.filename : undefined,
          rawPdfBytes: item.pdfFile ? item.pdfFile.size : undefined,
          rawTextLength: hasRawPayload ? rawMarkdownLength : undefined,
          rawMarkdownLength: hasRawPayload ? rawMarkdownLength : undefined,
          markdownSource: hasRawPayload ? mdSource : undefined,
          rawDownloadedAt: hasRawPayload ? now : undefined,
          rawSource: hasRawPayload ? 'manual_pdf' : undefined,
          rawDiagnostics: item.diagnostics,
          inSample: false,
          manuallyVerified: false,
          reviewerNote: '',
        });
        if (hasRawPayload) {
          rawRecordsToPersist.push({
            key: makeRawArticleKey(projId, newId),
            projectId: projId,
            articleId: newId,
            source: 'manual_pdf',
            hasPdf: Boolean(item.pdfFile),
            pdfFilename: item.filename,
            pdfSizeBytes: item.pdfFile?.size || 0,
            pdfBlob: item.pdfFile,
            rawText: rawMarkdown,
            rawTextLength: rawMarkdownLength,
            rawMarkdown,
            rawMarkdownLength,
            pageMarkdowns: item.pageMarkdowns,
            markdownSource: mdSource,
            diagnostics: item.diagnostics,
            downloadedAt: now,
          });
        }
        createdCount += 1;
      }
    }

    await Promise.all(rawRecordsToPersist.map((rec) => saveRawArticle(rec)));

    updateActiveProject((prev) => ({
      ...prev,
      sourceLabel:
        prev.articles.length === 0
          ? `Batch PDF (${items.length} arquivos)`
          : prev.sourceLabel,
      articles: updatedList,
    }));

    // 100% Local-First: PDFs are saved with local Markdown (0 AI calls).
    // Users can optionally refine specific pages with AI inside the article viewer.
    return { matchedCount, createdCount };
  };

  // Stage 2: Pure Raw Article Download (ZERO AI, ZERO section slicing)
  const downloadRawSingle = async (
    article: ArticleRecord,
    signal?: AbortSignal
  ): Promise<'downloaded' | 'paywall' | 'error' | 'cancelled'> => {
    setGlobalError(null);
    const projId = activeProjectRef.current.id;
    const prevStatus = article.scrapeStatus;
    updateArticle(article.id, {
      scrapeStatus: 'downloading',
      scrapeNote: pick('Baixando artigo bruto completo...', 'Downloading raw full article...'),
    });

    const restoreOnCancel = () => {
      updateArticle(article.id, {
        scrapeStatus: article.rawDownloaded
          ? article.analysis
            ? 'completed'
            : 'downloaded'
          : prevStatus === 'downloading'
          ? 'pending'
          : prevStatus,
        scrapeNote: pick('Download interrompido pelo usuário.', 'Download stopped by user.'),
      });
      return 'cancelled' as const;
    };

    try {
      const res = await safeFetchJson<{
        status?: 'downloaded' | 'paywall' | 'error';
        contentSource?: ArticleRecord['contentSource'];
        resolvedUrl?: string;
        rejectedMismatch?: boolean;
        hasPdf?: boolean;
        pdfBase64?: string;
        pdfToken?: string;
        pdfFilename?: string;
        pdfSizeBytes?: number;
        pdfBytes?: number;
        rawText?: string;
        rawTextLength?: number;
        rawMarkdown?: string;
        rawMarkdownLength?: number;
        pageMarkdowns?: string[];
        markdownSource?: MarkdownSourceMode;
        diagnostics?: PdfExtractionDiagnostics;
        note?: string;
        error?: string;
      }>('/api/articles/download-raw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          title: article.title,
          doi: article.doi,
          url: article.url,
          resolvedUrl: article.resolvedUrl,
        }),
      });

      if (signal?.aborted) {
        return restoreOnCancel();
      }

      const data = res.data;
      if (!res.ok || !data || data.status === 'error') {
        updateArticle(article.id, {
          scrapeStatus: 'error',
          scrapeNote: data?.note || res.error || 'Erro ao baixar arquivo bruto.',
        });
        return 'error';
      }

      if (data.status === 'paywall') {
        updateArticle(article.id, {
          scrapeStatus: 'paywall',
          // Only clear a stored resolvedUrl when the Identity Guard confirmed a title/DOI mismatch;
          // preserve valid Discovery OA PDF links (e.g. HAL /document) across transient paywall/network misses.
          resolvedUrl: data.rejectedMismatch
            ? undefined
            : data.resolvedUrl || article.resolvedUrl,
          scrapeNote:
            data.note ||
            pick(
              'Artigo protegido por paywall. Envie o PDF local nesta etapa.',
              'Article behind paywall. Upload the local PDF in this stage.'
            ),
        });
        return 'paywall';
      }

      const now = new Date().toISOString();
      const source = data.contentSource || 'direct_pdf';
      let pdfBlob: Blob | undefined;
      if (data.hasPdf && data.pdfBase64) {
        pdfBlob = base64ToBlob(data.pdfBase64, 'application/pdf');
      } else if (data.hasPdf && data.pdfToken && (data.pdfSizeBytes || 0) > 0) {
        // Download large PDF (> 18 MB) in safe 12 MB binary chunks to stay well below proxy limits
        const totalSize = data.pdfSizeBytes!;
        const chunkSize = 12 * 1024 * 1024;
        const parts: ArrayBuffer[] = [];
        for (let offset = 0; offset < totalSize; offset += chunkSize) {
          if (signal?.aborted) {
            return restoreOnCancel();
          }
          const length = Math.min(chunkSize, totalSize - offset);
          const chunkRes = await safeFetchBinary(
            `/api/articles/pdf-chunk/${encodeURIComponent(data.pdfToken)}?offset=${offset}&length=${length}`,
            { signal }
          );
          if (signal?.aborted) {
            return restoreOnCancel();
          }
          if (!chunkRes.ok || !chunkRes.buffer) {
            throw new Error(chunkRes.error || 'Falha ao transferir bloco do PDF grande.');
          }
          parts.push(chunkRes.buffer);
        }
        pdfBlob = new Blob(parts, { type: 'application/pdf' });
      }
      const rawMarkdown = data.rawMarkdown || data.rawText || '';
      const rawMarkdownLength =
        data.rawMarkdownLength ?? data.rawTextLength ?? rawMarkdown.length;
      const mdSource: MarkdownSourceMode = data.markdownSource || 'local_library';

      const savedRawRecord: RawArticleRecord = {
        key: makeRawArticleKey(projId, article.id),
        projectId: projId,
        articleId: article.id,
        source,
        resolvedUrl: data.resolvedUrl || article.resolvedUrl,
        hasPdf: Boolean(pdfBlob),
        pdfFilename: data.pdfFilename,
        pdfSizeBytes: pdfBlob ? pdfBlob.size : 0,
        pdfBlob,
        rawText: rawMarkdown,
        rawTextLength: rawMarkdownLength,
        rawMarkdown,
        rawMarkdownLength,
        pageMarkdowns: data.pageMarkdowns,
        markdownSource: mdSource,
        diagnostics: data.diagnostics,
        downloadedAt: now,
      };

      await saveRawArticle(savedRawRecord);

      updateArticle(article.id, {
        contentSource: source,
        resolvedUrl: data.resolvedUrl || article.resolvedUrl,
        scrapeStatus: article.analysis ? 'completed' : 'downloaded',
        scrapeNote: data.note,
        rawDownloaded: true,
        rawHasPdf: Boolean(pdfBlob),
        rawPdfFilename: data.pdfFilename,
        rawPdfBytes: pdfBlob ? pdfBlob.size : 0,
        rawTextLength: rawMarkdownLength,
        rawMarkdownLength,
        markdownSource: mdSource,
        rawDownloadedAt: now,
        rawSource: source,
        rawDiagnostics: data.diagnostics,
        introductionText: '',
        methodologyText: '',
        resultsText: '',
        resumeText: '',
        conclusionText: '',
      });

      // 100% Local-First: keep local Markdown (0 AI tokens); AI refinement is opt-in via RawArticleViewerModal.
      return 'downloaded';
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return restoreOnCancel();
      }
      updateArticle(article.id, {
        scrapeStatus: 'error',
        scrapeNote: err instanceof Error ? err.message : 'Falha ao baixar artigo bruto.',
      });
      return 'error';
    }
  };

  const handleStartRawDownloadBatch = async (ids: string[]) => {
    if (ids.length === 0 || isRawBatchRunning) return;
    setGlobalError(null);
    cancelRawBatchRef.current = false;
    rawBatchAbortRef.current?.abort();
    const controller = new AbortController();
    rawBatchAbortRef.current = controller;
    setIsRawBatchRunning(true);

    const articleMap = new Map(activeProjectRef.current.articles.map((a) => [a.id, a]));
    const candidateArticles = ids
      .map((id) => articleMap.get(id))
      .filter((a): a is ArticleRecord => Boolean(a));
    const { unique: dedupedArticles } =
      deduplicateArticleRecordsFirstOccurrence(candidateArticles);
    const dedupedIds = dedupedArticles.map((a) => a.id);

    if (dedupedIds.length === 0) {
      setIsRawBatchRunning(false);
      return;
    }

    const limit: BatchConcurrency = batchConcurrencyRef.current;
    let nextIndex = 0;
    let doneCount = 0;
    let activeCount = 0;
    let latestTitle = '';

    const syncProgress = () => {
      setRawBatchProgress({
        done: doneCount,
        total: dedupedIds.length,
        activeCount,
        currentTitle: latestTitle,
      });
    };

    syncProgress();

    const sleepAbortable = (ms: number) =>
      new Promise<void>((resolve) => {
        if (controller.signal.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });

    const workerCount = Math.min(limit, dedupedIds.length);
    const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
      (async () => {
        if (workerIdx > 0) {
          await sleepAbortable(workerIdx * 250);
        }

        while (!cancelRawBatchRef.current && !controller.signal.aborted) {
          const currentIdx = nextIndex;
          if (currentIdx >= dedupedIds.length) break;
          nextIndex += 1;

          const art = articleMap.get(dedupedIds[currentIdx]);
          if (!art) {
            doneCount += 1;
            syncProgress();
            continue;
          }

          activeCount += 1;
          latestTitle = art.title;
          syncProgress();

          await downloadRawSingle(art, controller.signal);

          activeCount = Math.max(0, activeCount - 1);
          doneCount += 1;
          syncProgress();

          if (!cancelRawBatchRef.current && !controller.signal.aborted && nextIndex < dedupedIds.length) {
            await sleepAbortable(250);
          }
        }
      })()
    );

    await Promise.all(workers);
    if (rawBatchAbortRef.current === controller) {
      rawBatchAbortRef.current = null;
    }
    setIsRawBatchRunning(false);
  };

  const handleStopRawDownloadBatch = () => {
    cancelRawBatchRef.current = true;
    rawBatchAbortRef.current?.abort();
    setIsRawBatchRunning(false);
  };

  // Stage 2: Pure Raw Single PDF Upload (ZERO AI, ZERO section slicing)
  const handleUploadRawManualPdf = async (article: ArticleRecord, file: File) => {
    setGlobalError(null);
    const projId = activeProjectRef.current.id;
    updateArticle(article.id, {
      scrapeStatus: 'downloading',
      scrapeNote: pick(
        `Salvando PDF bruto "${file.name}" e verificando integridade...`,
        `Saving raw PDF "${file.name}" and verifying integrity...`
      ),
    });

    try {
      const formData = new FormData();
      formData.append('pdf', file);

      const res = await safeFetchJson<{
        filename?: string;
        pdfBytes?: number;
        rawText?: string;
        rawTextLength?: number;
        rawMarkdown?: string;
        rawMarkdownLength?: number;
        pageMarkdowns?: string[];
        markdownSource?: MarkdownSourceMode;
        diagnostics?: PdfExtractionDiagnostics;
        inferredTitle?: string;
        inferredDoi?: string;
        inferredAbstract?: string;
        note?: string;
        error?: string;
      }>('/api/articles/parse-raw-pdf', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok || !res.data) {
        throw new Error(res.error || 'Falha ao ler PDF bruto.');
      }

      const now = new Date().toISOString();
      const rawMarkdown = res.data.rawMarkdown || res.data.rawText || '';
      const rawMarkdownLength =
        res.data.rawMarkdownLength ?? res.data.rawTextLength ?? rawMarkdown.length;
      const mdSource: MarkdownSourceMode = res.data.markdownSource || 'local_library';

      const savedRawRecord: RawArticleRecord = {
        key: makeRawArticleKey(projId, article.id),
        projectId: projId,
        articleId: article.id,
        source: 'manual_pdf',
        hasPdf: true,
        pdfFilename: file.name,
        pdfSizeBytes: file.size,
        pdfBlob: file,
        rawText: rawMarkdown,
        rawTextLength: rawMarkdownLength,
        rawMarkdown,
        rawMarkdownLength,
        pageMarkdowns: res.data.pageMarkdowns,
        markdownSource: mdSource,
        diagnostics: res.data.diagnostics,
        downloadedAt: now,
      };

      await saveRawArticle(savedRawRecord);

      updateArticle(article.id, {
        abstract: article.abstract || res.data.inferredAbstract || '',
        doi: article.doi || res.data.inferredDoi || '',
        contentSource: 'manual_pdf',
        scrapeStatus: article.analysis ? 'completed' : 'downloaded',
        scrapeNote:
          res.data.note ||
          `PDF "${file.name}" + Markdown (.md) estrutural salvos localmente (pronto para Etapa 3).`,
        rawDownloaded: true,
        rawHasPdf: true,
        rawPdfFilename: file.name,
        rawPdfBytes: file.size,
        rawTextLength: rawMarkdownLength,
        rawMarkdownLength,
        markdownSource: mdSource,
        rawDownloadedAt: now,
        rawSource: 'manual_pdf',
        rawDiagnostics: res.data.diagnostics,
        introductionText: '',
        methodologyText: '',
        resultsText: '',
        resumeText: '',
        conclusionText: '',
      });

      // 100% Local-First: manual PDF upload stays 0-AI; user can optionally refine pages in the viewer.
    } catch (err) {
      updateArticle(article.id, {
        scrapeStatus: 'error',
        scrapeNote: err instanceof Error ? err.message : 'Erro ao salvar PDF bruto.',
      });
    }
  };

  // Opt-In Selective Page-Only Multimodal Refinement (triggered explicitly by user in the viewer)
  const handleRefineArticleVisualPagesWithAi = async (
    article: ArticleRecord,
    opts?: {
      rawOverride?: RawArticleRecord;
      serverPdfToken?: string;
      pageNumbers?: number[];
      signal?: AbortSignal;
    }
  ): Promise<RawArticleRecord | null> => {
    const { rawOverride, serverPdfToken, pageNumbers, signal } = opts || {};
    if (!aiEnabledRef.current) {
      throw new Error(
        pick(
          'Modo sem IA ativo. Configure um provedor em "Backup & Configurações" para refinar fórmulas e figuras via IA.',
          'No AI Mode active. Configure a provider in "Backup & Settings" to refine formulas and figures via AI.'
        )
      );
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const projId = activeProjectRef.current.id;
    const raw = rawOverride || (await getRawArticle(projId, article.id));
    if (!raw || !raw.hasPdf || !raw.pdfBlob) {
      throw new Error(
        pick(
          'Nenhum PDF original encontrado localmente para refinar páginas visuais.',
          'No locally saved original PDF found to refine visual pages.'
        )
      );
    }

    const visualSignals = raw.diagnostics?.visualPagesDetected || [];
    const targetPageNumbers =
      pageNumbers && pageNumbers.length > 0
        ? pageNumbers
        : visualSignals.map((v) => v.pageNumber);

    const formData = new FormData();
    if (serverPdfToken) {
      // Reuse server-cached large PDF buffer to avoid re-uploading > 18 MB over proxy
      formData.append('pdfToken', serverPdfToken);
    } else {
      formData.append('pdf', raw.pdfBlob, raw.pdfFilename || `${article.id}.pdf`);
    }
    formData.append('model', selectedModelRef.current);
    formData.append('allowFallback', String(allowFallbackRef.current));
    if (targetPageNumbers.length > 0) {
      formData.append('pageNumbers', JSON.stringify(targetPageNumbers));
    }
    if (visualSignals.length > 0) {
      formData.append('visualPagesDetected', JSON.stringify(visualSignals));
    }
    if (raw.pageMarkdowns && raw.pageMarkdowns.length > 0) {
      formData.append('pageMarkdowns', JSON.stringify(raw.pageMarkdowns));
    }
    if (typeof raw.diagnostics?.removedSpuriousLinksCount === 'number') {
      formData.append('removedSpuriousLinksCount', String(raw.diagnostics.removedSpuriousLinksCount));
    }
    if (typeof raw.diagnostics?.identityMatchScore === 'number') {
      formData.append('identityMatchScore', String(raw.diagnostics.identityMatchScore));
    }

    const res = await safeFetchJson<{
      rawMarkdown?: string;
      rawMarkdownLength?: number;
      pageMarkdowns?: string[];
      markdownSource?: MarkdownSourceMode;
      diagnostics?: PdfExtractionDiagnostics;
      introductionText?: string;
      methodologyText?: string;
      resultsText?: string;
      resumeText?: string;
      conclusionText?: string;
      note?: string;
      error?: string;
    }>('/api/articles/refine-pdf-pages-ai', {
      method: 'POST',
      body: formData,
      signal,
    });

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (!res.ok || !res.data?.rawMarkdown) {
      throw new Error(
        res.error ||
          pick(
            'Falha ao refinar páginas visuais para Markdown via IA.',
            'Failed to refine visual pages to Markdown via AI.'
          )
      );
    }

    const refinedMd = res.data.rawMarkdown;
    const refinedLen = res.data.rawMarkdownLength ?? refinedMd.length;
    const nextSource: MarkdownSourceMode = res.data.markdownSource || 'hybrid_ai';
    const nextRawRecord: RawArticleRecord = {
      ...raw,
      rawText: refinedMd,
      rawTextLength: refinedLen,
      rawMarkdown: refinedMd,
      rawMarkdownLength: refinedLen,
      pageMarkdowns: res.data.pageMarkdowns || raw.pageMarkdowns,
      markdownSource: nextSource,
      diagnostics: res.data.diagnostics || raw.diagnostics,
    };

    await saveRawArticle(nextRawRecord);

    updateArticle(article.id, {
      rawTextLength: refinedLen,
      rawMarkdownLength: refinedLen,
      markdownSource: nextSource,
      rawDiagnostics: res.data.diagnostics || article.rawDiagnostics,
      introductionText: res.data.introductionText ?? '',
      methodologyText: res.data.methodologyText ?? '',
      resultsText: res.data.resultsText ?? '',
      resumeText: res.data.resumeText ?? '',
      conclusionText: res.data.conclusionText ?? '',
      scrapeNote: res.data.note || article.scrapeNote,
    });

    return nextRawRecord;
  };

  // Direct zero-token local Markdown edit from the viewer modal
  const handleSaveEditedRawMarkdown = async (
    article: ArticleRecord,
    nextMarkdown: string
  ): Promise<RawArticleRecord | null> => {
    const projId = activeProjectRef.current.id;
    const raw = await getRawArticle(projId, article.id);
    if (!raw) return null;
    const cleaned = nextMarkdown.replace(/\r\n/g, '\n');
    const nextRawRecord: RawArticleRecord = {
      ...raw,
      rawText: cleaned,
      rawTextLength: cleaned.length,
      rawMarkdown: cleaned,
      rawMarkdownLength: cleaned.length,
    };
    await saveRawArticle(nextRawRecord);
    updateArticle(article.id, {
      rawTextLength: cleaned.length,
      rawMarkdownLength: cleaned.length,
      scrapeNote: pick(
        'Markdown editado manualmente e salvo localmente (0 tokens).',
        'Markdown edited manually and saved locally (0 tokens).'
      ),
    });
    return nextRawRecord;
  };

  // Optional / Corrupted-Font Multimodal PDF -> Markdown Refinement (cached persistently in IndexedDB)
  const handleRefineArticleMarkdownWithAi = async (
    article: ArticleRecord,
    signal?: AbortSignal
  ): Promise<RawArticleRecord | null> => {
    if (!aiEnabledRef.current) {
      throw new Error(
        pick(
          'Modo sem IA ativo. Configure um provedor em "Backup & Configurações" para converter o PDF via IA.',
          'No AI Mode active. Configure a provider in "Backup & Settings" to convert the PDF via AI.'
        )
      );
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const projId = activeProjectRef.current.id;
    const raw = await getRawArticle(projId, article.id);
    if (!raw || !raw.hasPdf || !raw.pdfBlob) {
      throw new Error(
        pick(
          'Nenhum PDF original encontrado localmente para refinar em Markdown.',
          'No locally saved original PDF found to refine into Markdown.'
        )
      );
    }

    const formData = new FormData();
    formData.append('pdf', raw.pdfBlob, raw.pdfFilename || `${article.id}.pdf`);
    formData.append('model', selectedModelRef.current);
    formData.append('allowFallback', String(allowFallbackRef.current));
    if (raw.diagnostics?.pageCount) {
      formData.append('pageCount', String(raw.diagnostics.pageCount));
    }

    const res = await safeFetchJson<{
      rawMarkdown?: string;
      rawMarkdownLength?: number;
      markdownSource?: MarkdownSourceMode;
      diagnostics?: PdfExtractionDiagnostics;
      introductionText?: string;
      methodologyText?: string;
      resultsText?: string;
      resumeText?: string;
      conclusionText?: string;
      note?: string;
      error?: string;
    }>('/api/articles/pdf-to-markdown-ai', {
      method: 'POST',
      body: formData,
      signal,
    });

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (!res.ok || !res.data?.rawMarkdown) {
      throw new Error(
        res.error ||
          pick(
            'Falha ao refinar o PDF original para Markdown via IA multimodal.',
            'Failed to refine original PDF to Markdown via multimodal AI.'
          )
      );
    }

    const refinedMd = res.data.rawMarkdown;
    const refinedLen = res.data.rawMarkdownLength ?? refinedMd.length;
    const nextRawRecord: RawArticleRecord = {
      ...raw,
      rawText: refinedMd,
      rawTextLength: refinedLen,
      rawMarkdown: refinedMd,
      rawMarkdownLength: refinedLen,
      markdownSource: 'ai_multimodal',
      diagnostics: res.data.diagnostics || raw.diagnostics,
    };

    await saveRawArticle(nextRawRecord);

    updateArticle(article.id, {
      rawTextLength: refinedLen,
      rawMarkdownLength: refinedLen,
      markdownSource: 'ai_multimodal',
      rawDiagnostics: res.data.diagnostics || article.rawDiagnostics,
      introductionText: res.data.introductionText ?? '',
      methodologyText: res.data.methodologyText ?? '',
      resultsText: res.data.resultsText ?? '',
      resumeText: res.data.resumeText ?? '',
      conclusionText: res.data.conclusionText ?? '',
      scrapeNote: res.data.note || article.scrapeNote,
    });

    return nextRawRecord;
  };

  // Stage 3: On-Demand Treatment from Saved Raw Article (.md) (uses preserved original PDF if font encoding is broken)
  const ensureSectionsPreparedFromRaw = async (
    article: ArticleRecord,
    force = false
  ): Promise<{
    introductionText?: string;
    methodologyText?: string;
    resultsText?: string;
    resumeText?: string;
    conclusionText: string;
    prepared: boolean;
  } | null> => {
    const existingConclusion = article.conclusionText?.trim() || '';
    const hasLegacyCorruptedAppendixConclusion =
      /\{\s*(?:TITLE|ABSTRACT|KEYWORDS)\s*\}/i.test(existingConclusion) ||
      /Prompts\s+for\s+GenAI\s+Robots/i.test(existingConclusion);

    const alreadyHasSections = Boolean(
      (existingConclusion && !hasLegacyCorruptedAppendixConclusion) ||
        article.methodologyText?.trim() ||
        article.resultsText?.trim()
    );
    if (!force && alreadyHasSections && !hasLegacyCorruptedAppendixConclusion) {
      return {
        introductionText: article.introductionText,
        methodologyText: article.methodologyText,
        resultsText: article.resultsText,
        resumeText: article.resumeText,
        conclusionText: article.conclusionText || '',
        prepared: false,
      };
    }

    const projId = activeProjectRef.current.id;
    const raw = await getRawArticle(projId, article.id);
    if (!raw) return null;

    const resolveLatestMarkdown = (rec: RawArticleRecord): string => {
      if (rec.rawMarkdown && rec.rawMarkdown.trim().length > 0) {
        return rec.rawMarkdown;
      }
      if (rec.pageMarkdowns && rec.pageMarkdowns.length > 0) {
        return rec.pageMarkdowns
          .map((p) => (p ?? '').trim())
          .filter((p) => p.length > 0)
          .join('\n\n');
      }
      return rec.rawText || '';
    };

    const status = raw.diagnostics?.integrityStatus;
    const needsMultimodalPdf =
      raw.markdownSource !== 'ai_multimodal' &&
      raw.markdownSource !== 'hybrid_ai' &&
      (status === 'corrupted_encoding' || status === 'scanned_or_empty') &&
      raw.hasPdf &&
      Boolean(raw.pdfBlob);

    if (needsMultimodalPdf && raw.pdfBlob && aiEnabledRef.current) {
      const refined =
        (raw.diagnostics?.visualPagesDetected?.length ?? 0) > 0
          ? await handleRefineArticleVisualPagesWithAi(article, { rawOverride: raw })
          : await handleRefineArticleMarkdownWithAi(article);
      if (!refined) return null;
      const sourceText = resolveLatestMarkdown(refined);
      const segRes = await safeFetchJson<{
        introductionText?: string;
        methodologyText?: string;
        resultsText?: string;
        resumeText?: string;
        conclusionText?: string;
        matchedConclusionHeading?: boolean;
        hasExplicitConclusion?: boolean;
        extractionSource?: 'structural_md' | 'ai_fallback';
        note?: string;
        error?: string;
      }>('/api/articles/extract-sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText: sourceText,
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
          useAiFallback: true,
        }),
      });

      const prepared = {
        introductionText: segRes.data?.introductionText ?? '',
        methodologyText: segRes.data?.methodologyText ?? '',
        resultsText: segRes.data?.resultsText ?? '',
        resumeText: segRes.data?.resumeText ?? '',
        conclusionText: segRes.data?.conclusionText ?? '',
        prepared: true,
      };

      updateArticle(article.id, {
        introductionText: prepared.introductionText,
        methodologyText: prepared.methodologyText,
        resultsText: prepared.resultsText,
        resumeText: prepared.resumeText,
        conclusionText: prepared.conclusionText,
        scrapeNote:
          segRes.data?.note ||
          pick(
            'Seções científicas extraídas e substituídas a partir do novo arquivo .md salvo.',
            'Scientific sections extracted and replaced from the newly saved .md file.'
          ),
      });
      return prepared;
    }

    const sourceContent = resolveLatestMarkdown(raw);
    if (sourceContent.trim().length >= 40) {
      const segRes = await safeFetchJson<{
        introductionText?: string;
        methodologyText?: string;
        resultsText?: string;
        resumeText?: string;
        conclusionText?: string;
        matchedConclusionHeading?: boolean;
        hasExplicitConclusion?: boolean;
        extractionSource?: 'structural_md' | 'ai_fallback';
        note?: string;
        error?: string;
      }>('/api/articles/extract-sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText: sourceContent,
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
          useAiFallback: true,
        }),
      });

      if (!segRes.ok || !segRes.data) {
        throw new Error(
          segRes.error ||
            pick(
              'Falha ao extrair seções do arquivo .md salvo.',
              'Failed to extract sections from saved .md file.'
            )
        );
      }

      // Strictly overwrite all sections from the new .md (never keeping stale article.*Text)
      const prepared = {
        introductionText: segRes.data.introductionText ?? '',
        methodologyText: segRes.data.methodologyText ?? '',
        resultsText: segRes.data.resultsText ?? '',
        resumeText: segRes.data.resumeText ?? '',
        conclusionText: segRes.data.conclusionText ?? '',
        prepared: true,
      };

      updateArticle(article.id, {
        introductionText: prepared.introductionText,
        methodologyText: prepared.methodologyText,
        resultsText: prepared.resultsText,
        resumeText: prepared.resumeText,
        conclusionText: prepared.conclusionText,
        scrapeNote:
          segRes.data.note ||
          pick(
            'Seções científicas extraídas e substituídas a partir do arquivo .md salvo na Etapa 2.',
            'Scientific sections extracted and replaced from the .md file saved in Stage 2.'
          ),
      });
      return prepared;
    }

    return null;
  };

  const handleExtractSectionsFromRaw = async (article: ArticleRecord) => {
    setGlobalError(null);
    const prepared = await ensureSectionsPreparedFromRaw(article, true);
    if (!prepared) {
      throw new Error(
        pick(
          'Nenhum arquivo bruto encontrado localmente para este artigo. Baixe-o primeiro na Etapa 2.',
          'No local raw article found for this paper. Download it in Stage 2 first.'
        )
      );
    }
  };

  // Batch OpenAlex Citation Enrichment
  const handleEnrichCitations = async () => {
    const list = activeProjectRef.current.articles;
    if (list.length === 0 || isEnrichingCitations) return;
    setGlobalError(null);
    setIsEnrichingCitations(true);

    try {
      const lookupPayload = list.map((a) => ({ id: a.id, doi: a.doi, title: a.title }));
      const res = await safeFetchJson<{
        enriched?: Array<{
          id: string;
          citationCount?: number;
          referenceCount?: number;
          oaPdfUrl?: string;
          doi?: string;
          venue?: string;
          year?: string;
        }>;
        error?: string;
      }>('/api/articles/enrich-citations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: lookupPayload }),
      });

      let enrichedList = res.ok && Array.isArray(res.data?.enriched) ? res.data.enriched : [];
      if (enrichedList.length === 0 && lookupPayload.length > 0) {
        // Automatic browser-IP fallback when server shared IP hits OpenAlex HTTP 429
        enrichedList = await enrichCitationsOpenAlexBrowser(lookupPayload);
      }

      if (!res.ok && enrichedList.length === 0) {
        throw new Error(
          res.error ||
            pick(
              'Erro ao consultar citações no OpenAlex.',
              'Failed to enrich citations from OpenAlex.'
            )
        );
      }

      const byId = new Map(enrichedList.map((item) => [item.id, item]));
      const now = new Date().toISOString();
      const weights = scoringWeightsRef.current;

      updateActiveProject((prev) => ({
        ...prev,
        articles: prev.articles.map((art) => {
          const hit = byId.get(art.id);
          if (!hit) return art;
          const nextArt: ArticleRecord = {
            ...art,
            citationCount:
              typeof hit.citationCount === 'number' ? hit.citationCount : art.citationCount,
            referenceCount:
              typeof hit.referenceCount === 'number' ? hit.referenceCount : art.referenceCount,
            citationUpdatedAt: now,
            resolvedUrl: art.resolvedUrl || hit.oaPdfUrl,
            doi: art.doi || hit.doi || '',
            venue: art.venue || hit.venue || '',
            year: art.year || hit.year || '',
          };
          nextArt.scoreBreakdown = computePaperScore(nextArt, weights);
          return nextArt;
        }),
      }));
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : pick('Falha ao atualizar citações.', 'Failed to update citations.')
      );
    } finally {
      setIsEnrichingCitations(false);
    }
  };

  // Single-article conclusion analysis (used by Amalfitano workflow and manual inspection)
  const analyzeArticle = async (
    article: ArticleRecord,
    conclusionOverride?: string,
    useAbstractFallback = false,
    signal?: AbortSignal
  ) => {
    if (!aiEnabledRef.current) {
      setGlobalError(
        pick(
          'Modo sem IA ativo. Configure um provedor em "Backup & Configurações › Provedor de IA" para analisar artigos.',
          'No AI Mode active. Configure a provider in "Backup & Settings › AI Provider" to analyze articles.'
        )
      );
      return;
    }
    if (signal?.aborted) return;
    const conclusionText = conclusionOverride ?? article.conclusionText;
    updateArticle(article.id, { scrapeStatus: 'analyzing' });

    const analyzeResult = await safeFetchJson<{ analysis?: ArticleAnalysis; error?: string }>(
      '/api/articles/analyze',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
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

    updateArticle(article.id, {
      conclusionText,
      analysis: analyzeResult.data.analysis,
      scrapeStatus: 'completed',
    });
  };

  const scrapeAndAnalyzeSingle = async (
    article: ArticleRecord,
    forceRescrape = false
  ): Promise<'completed' | 'paywall' | 'error'> => {
    setGlobalError(null);

    try {
      if (
        !forceRescrape &&
        article.conclusionText &&
        article.conclusionText.trim().length >= 80 &&
        (article.scrapeStatus === 'error' ||
          article.scrapeStatus === 'downloaded' ||
          article.scrapeStatus === 'pending')
      ) {
        await analyzeArticle(article, article.conclusionText);
        return 'completed';
      }

      // Stage 3 on-demand treatment: reuse locally saved raw PDF/text from Stage 2 without re-downloading
      if (!forceRescrape && article.rawDownloaded) {
        updateArticle(article.id, { scrapeStatus: 'analyzing' });
        const prepared = await ensureSectionsPreparedFromRaw(article, false);
        if (prepared && prepared.conclusionText.trim().length >= 40) {
          await analyzeArticle(
            {
              ...article,
              introductionText: prepared.introductionText,
              methodologyText: prepared.methodologyText,
              resultsText: prepared.resultsText,
              resumeText: prepared.resumeText,
              conclusionText: prepared.conclusionText,
            },
            prepared.conclusionText
          );
          return 'completed';
        }
      }

      updateArticle(article.id, { scrapeStatus: 'scraping', scrapeNote: undefined });

      const scrapeResult = await safeFetchJson<{
        status?: string;
        contentSource?: ArticleRecord['contentSource'];
        resolvedUrl?: string;
        conclusionText?: string;
        introductionText?: string;
        methodologyText?: string;
        resultsText?: string;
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
        introductionText: scrapeData.introductionText || article.introductionText,
        methodologyText: scrapeData.methodologyText || article.methodologyText,
        resultsText: scrapeData.resultsText || article.resultsText,
        resumeText: scrapeData.resumeText || article.resumeText,
        scrapeNote: scrapeData.note,
        scrapeStatus: 'analyzing',
      });

      await analyzeArticle(
        {
          ...article,
          conclusionText: scrapeData.conclusionText,
          introductionText: scrapeData.introductionText || article.introductionText,
          methodologyText: scrapeData.methodologyText || article.methodologyText,
          resultsText: scrapeData.resultsText || article.resultsText,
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

    const articleMap = new Map(activeProject.articles.map((a) => [a.id, a]));
    // Pre-download Set guard: strip duplicate canonical Title/DOI before scraping or downloading PDFs
    const candidateArticles = ids
      .map((id) => articleMap.get(id))
      .filter((a): a is ArticleRecord => Boolean(a));
    const { unique: dedupedArticles } =
      deduplicateArticleRecordsFirstOccurrence(candidateArticles);
    const dedupedIds = dedupedArticles.map((a) => a.id);

    if (dedupedIds.length === 0) {
      setIsBatchRunning(false);
      return;
    }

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
        total: dedupedIds.length,
        activeCount,
        currentTitle: latestTitle,
        downgradedToSingle: downgraded,
        effectiveConcurrency: effectiveLimit,
      });
    };

    syncProgress();

    const workerCount = Math.min(initialLimit, dedupedIds.length);
    const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
      (async () => {
        if (workerIdx > 0) {
          await new Promise((resolve) => setTimeout(resolve, workerIdx * 350));
        }

        while (!cancelBatchRef.current) {
          if (workerIdx >= effectiveLimit) break;
          const currentIdx = nextIndex;
          if (currentIdx >= dedupedIds.length) break;
          nextIndex += 1;

          const art = articleMap.get(dedupedIds[currentIdx]);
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

          if (outcome === 'error' && effectiveLimit > 1) {
            effectiveLimit = 1;
            downgraded = true;
          }

          syncProgress();

          if (!cancelBatchRef.current && nextIndex < dedupedIds.length && workerIdx < effectiveLimit) {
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
    analysisBatchAbortRef.current?.abort();
    setIsBatchRunning(false);
  };

  // Unified Validator: Questions + Scientific Coherence + Composite Score
  const validateSingleArticle = async (
    article: ArticleRecord,
    signal?: AbortSignal
  ): Promise<'completed' | 'error' | 'cancelled'> => {
    setGlobalError(null);
    if (!aiEnabledRef.current) {
      setGlobalError(
        pick(
          'Modo sem IA ativo. Configure um provedor em "Backup & Configurações › Provedor de IA" para validar artigos.',
          'No AI Mode active. Configure a provider in "Backup & Settings › AI Provider" to validate articles.'
        )
      );
      return 'error';
    }
    if (signal?.aborted) return 'cancelled';
    const questions = validationQuestionsRef.current;
    const criteria = coherenceCriteriaRef.current;
    const defaultFields = validationDefaultFieldsRef.current;
    const activeQuestions = questions.filter((q) => q.enabled && q.text.trim().length > 0);
    const activeCriteria = criteria.filter((c) => c.enabled && c.label.trim().length > 0);

    if (activeQuestions.length === 0 && activeCriteria.length === 0) {
      setGlobalError(
        pick(
          'Ative ao menos uma pergunta ou critério de coerência científica antes de validar.',
          'Enable at least one validation question or scientific coherence criterion first.'
        )
      );
      return 'error';
    }

    const signature = computeValidationSignature(questions, defaultFields, criteria);
    updateArticle(article.id, {
      questionValidation: {
        answers: article.questionValidation?.answers || [],
        coherence: article.questionValidation?.coherence,
        fieldsEvaluated: article.questionValidation?.fieldsEvaluated || [],
        questionsSignature: signature,
        modelUsed: article.questionValidation?.modelUsed,
        validatedAt: article.questionValidation?.validatedAt,
        status: 'validating',
        errorNote: undefined,
      },
    });

    try {
      let workingIntro = article.introductionText || '';
      let workingMethodology = article.methodologyText || '';
      let workingResults = article.resultsText || '';
      let workingResume = article.resumeText || '';
      let workingConclusion = article.conclusionText || '';
      let workingFullMarkdown = '';
      let workingMarkdownSource: MarkdownSourceMode | undefined = article.markdownSource;

      const projId = activeProjectRef.current.id;
      const localRaw = await getRawArticle(projId, article.id);

      // 100% Local-First: validation uses the locally extracted Markdown directly
      // without triggering hidden background PDF AI conversions.
      if (localRaw) {
        workingFullMarkdown = localRaw.rawMarkdown || localRaw.rawText || '';
        workingMarkdownSource = localRaw.markdownSource || workingMarkdownSource;
      }

      const requestedBodySections = new Set<ValidationFieldKey>();
      for (const q of activeQuestions) {
        const eff = getEffectiveQuestionFields(q, defaultFields);
        for (const f of eff) {
          if (
            f === 'introduction' ||
            f === 'methodology' ||
            f === 'results' ||
            f === 'resume' ||
            f === 'conclusion'
          ) {
            requestedBodySections.add(f);
          }
        }
      }

      const hasSelectedBodySections = requestedBodySections.size > 0;
      const missingAnyRequestedSection =
        (requestedBodySections.has('introduction') && !workingIntro.trim()) ||
        (requestedBodySections.has('methodology') && !workingMethodology.trim()) ||
        (requestedBodySections.has('results') && !workingResults.trim()) ||
        (requestedBodySections.has('resume') && !workingResume.trim()) ||
        (requestedBodySections.has('conclusion') && !workingConclusion.trim());
      const hasNoExtractedSectionsYet =
        !workingIntro.trim() &&
        !workingMethodology.trim() &&
        !workingResults.trim() &&
        !workingConclusion.trim();

      const needsFullText =
        activeCriteria.length > 0 ||
        hasSelectedBodySections ||
        activeQuestions.some((q) => getEffectiveQuestionFields(q, defaultFields).length === 0);

      // Hidden automatic section extraction from saved .MD/PDF during validation whenever sections are selected or needed
      if (
        workingFullMarkdown.trim().length >= 40 &&
        (hasSelectedBodySections || (needsFullText && hasNoExtractedSectionsYet))
      ) {
        const prepared = await ensureSectionsPreparedFromRaw(
          article,
          hasSelectedBodySections || missingAnyRequestedSection
        );
        if (prepared) {
          workingIntro = prepared.introductionText ?? '';
          workingMethodology = prepared.methodologyText ?? '';
          workingResults = prepared.resultsText ?? '';
          workingResume = prepared.resumeText ?? '';
          workingConclusion = prepared.conclusionText ?? '';
        }
      }

      if (
        validationAutoScrapeRef.current &&
        needsFullText &&
        !workingFullMarkdown.trim() &&
        (!workingConclusion.trim() || missingAnyRequestedSection) &&
        article.scrapeStatus === 'pending' &&
        (article.url || article.doi || article.title)
      ) {
        const scrapeRes = await safeFetchJson<{
          status?: string;
          contentSource?: ArticleRecord['contentSource'];
          resolvedUrl?: string;
          introductionText?: string;
          methodologyText?: string;
          resultsText?: string;
          resumeText?: string;
          conclusionText?: string;
          note?: string;
        }>('/api/articles/scrape', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            title: article.title,
            doi: article.doi,
            url: article.url,
          }),
        });
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        if (scrapeRes.ok && scrapeRes.data) {
          if (scrapeRes.data.status === 'extracted') {
            workingIntro = scrapeRes.data.introductionText || workingIntro;
            workingMethodology = scrapeRes.data.methodologyText || workingMethodology;
            workingResults = scrapeRes.data.resultsText || workingResults;
            workingResume = scrapeRes.data.resumeText || workingResume;
            workingConclusion = scrapeRes.data.conclusionText || workingConclusion;
            updateArticle(article.id, {
              contentSource: scrapeRes.data.contentSource || 'direct_html',
              resolvedUrl: scrapeRes.data.resolvedUrl || article.resolvedUrl,
              introductionText: workingIntro || undefined,
              methodologyText: workingMethodology || undefined,
              resultsText: workingResults || undefined,
              resumeText: workingResume || undefined,
              conclusionText: workingConclusion,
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

      const proj = activeProjectRef.current;
      const valRes = await safeFetchJson<{
        answers?: QuestionValidationAnswer[];
        coherence?: CoherenceEvaluation;
        fieldsEvaluated?: ValidationFieldKey[];
        modelUsed?: string;
        error?: string;
      }>('/api/articles/validate-unified', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          projectContext: {
            name: proj.name,
            researchTopic: proj.researchTopic,
            researchObjective: proj.researchObjective,
          },
          article: {
            title: article.title,
            abstract: article.abstract,
            keywords: article.keywords,
            introductionText: workingIntro,
            methodologyText: workingMethodology,
            resultsText: workingResults,
            resumeText: workingResume || article.analysis?.summary || '',
            conclusionText: workingConclusion,
            fullMarkdown: workingFullMarkdown,
            markdownSource: workingMarkdownSource,
          },
          questions: activeQuestions,
          coherenceCriteria: activeCriteria,
          defaultFields,
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
        }),
      });

      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (!valRes.ok || !valRes.data) {
        throw new Error(
          valRes.error ||
            pick(
              'Falha ao executar validação unificada do artigo.',
              'Failed to execute unified article validation.'
            )
        );
      }

      const nextValidation = {
        status: 'completed' as const,
        answers: Array.isArray(valRes.data.answers) ? valRes.data.answers : [],
        coherence: valRes.data.coherence,
        fieldsEvaluated: valRes.data.fieldsEvaluated || [],
        questionsSignature: signature,
        modelUsed: valRes.data.modelUsed,
        validatedAt: new Date().toISOString(),
      };

      const updatedForScore: ArticleRecord = {
        ...article,
        questionValidation: nextValidation,
      };
      const scoreBreakdown = computePaperScore(updatedForScore, scoringWeightsRef.current);

      updateArticle(article.id, {
        questionValidation: nextValidation,
        scoreBreakdown,
      });
      return 'completed';
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        updateArticle(article.id, {
          questionValidation: article.questionValidation
            ? {
                ...article.questionValidation,
                status: article.questionValidation.validatedAt ? 'completed' : 'idle',
                errorNote: pick('Validação interrompida pelo usuário.', 'Validation stopped by user.'),
              }
            : undefined,
        });
        return 'cancelled';
      }
      updateArticle(article.id, {
        questionValidation: {
          answers: article.questionValidation?.answers || [],
          coherence: article.questionValidation?.coherence,
          fieldsEvaluated: article.questionValidation?.fieldsEvaluated || [],
          questionsSignature: article.questionValidation?.questionsSignature || '',
          modelUsed: article.questionValidation?.modelUsed,
          validatedAt: article.questionValidation?.validatedAt,
          status: 'error',
          errorNote: err instanceof Error ? err.message : 'Erro ao validar artigo.',
        },
      });
      return 'error';
    }
  };

  const handleStartValidationBatch = async (ids: string[]) => {
    if (ids.length === 0 || isValidatingBatch) return;
    if (!aiEnabledRef.current) {
      setGlobalError(
        pick(
          'Modo sem IA ativo. Configure um provedor em "Backup & Configurações › Provedor de IA" para validar artigos em lote.',
          'No AI Mode active. Configure a provider in "Backup & Settings › AI Provider" to batch-validate articles.'
        )
      );
      return;
    }
    setGlobalError(null);
    cancelValidationBatchRef.current = false;
    validationBatchAbortRef.current?.abort();
    const controller = new AbortController();
    validationBatchAbortRef.current = controller;
    setIsValidatingBatch(true);

    const articleMap = new Map(activeProject.articles.map((a) => [a.id, a]));
    // Pre-download/validation Set guard: strip duplicate canonical Title/DOI before auto-scraping PDFs
    const candidateArticles = ids
      .map((id) => articleMap.get(id))
      .filter((a): a is ArticleRecord => Boolean(a));
    const { unique: dedupedArticles } =
      deduplicateArticleRecordsFirstOccurrence(candidateArticles);
    const dedupedIds = dedupedArticles.map((a) => a.id);

    if (dedupedIds.length === 0) {
      setIsValidatingBatch(false);
      return;
    }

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
        total: dedupedIds.length,
        activeCount,
        currentTitle: latestTitle,
        downgradedToSingle: downgraded,
        effectiveConcurrency: effectiveLimit,
      });
    };

    syncProgress();

    const workerCount = Math.min(initialLimit, dedupedIds.length);
    const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
      (async () => {
        if (workerIdx > 0) {
          await sleepAbortable(workerIdx * 350, controller.signal);
        }

        while (!cancelValidationBatchRef.current && !controller.signal.aborted) {
          if (workerIdx >= effectiveLimit) break;
          const currentIdx = nextIndex;
          if (currentIdx >= dedupedIds.length) break;
          nextIndex += 1;

          const art = articleMap.get(dedupedIds[currentIdx]);
          if (!art) {
            doneCount += 1;
            syncProgress();
            continue;
          }

          activeCount += 1;
          latestTitle = art.title;
          syncProgress();

          const outcome = await validateSingleArticle(art, controller.signal);

          activeCount = Math.max(0, activeCount - 1);
          doneCount += 1;

          if (outcome === 'error' && effectiveLimit > 1) {
            effectiveLimit = 1;
            downgraded = true;
          }

          syncProgress();

          if (
            !cancelValidationBatchRef.current &&
            !controller.signal.aborted &&
            nextIndex < dedupedIds.length &&
            workerIdx < effectiveLimit
          ) {
            const delayMs = outcome === 'error' ? 2200 : effectiveLimit === 1 ? 850 : 500;
            await sleepAbortable(delayMs, controller.signal);
          }
        }
      })()
    );

    await Promise.all(workers);
    if (validationBatchAbortRef.current === controller) {
      validationBatchAbortRef.current = null;
    }
    setIsValidatingBatch(false);
  };

  const handleStopValidationBatch = () => {
    cancelValidationBatchRef.current = true;
    validationBatchAbortRef.current?.abort();
    setIsValidatingBatch(false);
  };

  // Manual single-row PDF upload queue
  const syncManualPdfStatus = () => {
    setManualPdfStatus({
      active: manualPdfActiveWorkersRef.current,
      queued: manualPdfQueueRef.current.length,
      downgradedToSingle: manualPdfDowngradedRef.current,
    });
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
        introductionText?: string;
        methodologyText?: string;
        resultsText?: string;
        resumeText?: string;
        conclusionText?: string;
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
          !uploadResult.data?.resultsText &&
          !uploadResult.data?.introductionText &&
          !uploadResult.data?.resumeText)
      ) {
        throw new Error(uploadResult.error || 'Falha ao ler o arquivo PDF.');
      }

      const extractedIntro = uploadResult.data.introductionText || article.introductionText;
      const extractedMethodology =
        uploadResult.data.methodologyText || article.methodologyText;
      const extractedResults = uploadResult.data.resultsText || article.resultsText;
      const extractedResume = uploadResult.data.resumeText || article.resumeText;
      const extractedConclusion = uploadResult.data.conclusionText || article.conclusionText || '';

      const updatedArticle: ArticleRecord = {
        ...article,
        introductionText: extractedIntro,
        methodologyText: extractedMethodology,
        resultsText: extractedResults,
        resumeText: extractedResume,
        conclusionText: extractedConclusion,
        contentSource: 'manual_pdf',
        scrapeNote: uploadResult.data.note,
      };

      if (triggerValidator) {
        updateArticle(article.id, {
          introductionText: extractedIntro,
          methodologyText: extractedMethodology,
          resultsText: extractedResults,
          resumeText: extractedResume,
          conclusionText: extractedConclusion,
          contentSource: 'manual_pdf',
          scrapeNote: uploadResult.data.note,
          scrapeStatus: article.analysis ? 'completed' : 'pending',
        });
        const valOutcome = await validateSingleArticle(updatedArticle);
        return valOutcome === 'completed' ? 'completed' : 'error';
      }

      updateArticle(article.id, {
        introductionText: extractedIntro,
        methodologyText: extractedMethodology,
        resultsText: extractedResults,
        resumeText: extractedResume,
        conclusionText: extractedConclusion,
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
    if (manualPdfActiveIdsRef.current.has(article.id)) return;
    manualPdfQueueRef.current = manualPdfQueueRef.current.filter(
      (item) => item.article.id !== article.id
    );

    const session = workspaceSessionRef.current;
    const triggerValidator = true;
    manualPdfQueueRef.current.push({ article, file, session, triggerValidator });

    updateArticle(article.id, {
      scrapeStatus: 'uploading_pdf',
      scrapeNote: `PDF "${file.name}" enfileirado para leitura em segundo plano...`,
    });

    syncManualPdfStatus();
    pumpManualPdfQueue();
  };

  const handleGenerateSample = (percentage: number) => {
    const analyzed = activeProject.articles.filter(
      (a) => a.analysis || a.questionValidation?.status === 'completed'
    );
    if (analyzed.length === 0) return;

    const targetCount = Math.max(1, Math.ceil((analyzed.length * percentage) / 100));
    const shuffled = [...analyzed].sort(() => Math.random() - 0.5);
    const chosenIds = new Set(shuffled.slice(0, targetCount).map((a) => a.id));

    updateActiveProject((prev) => ({
      ...prev,
      articles: prev.articles.map((a) => ({
        ...a,
        inSample: a.manuallyVerified ? true : chosenIds.has(a.id),
      })),
    }));
  };

  // Domain-Agnostic Structured Synthesis (McLuhan's Tetrad + Synthesized Points Table)
  const handleRunSynthesis = async () => {
    if (!aiEnabledRef.current) {
      setGlobalError(
        pick(
          'Modo sem IA ativo. Configure um provedor em "Backup & Configurações › Provedor de IA" para executar a síntese.',
          'No AI Mode active. Configure a provider in "Backup & Settings › AI Provider" to run synthesis.'
        )
      );
      return;
    }
    const proj = activeProjectRef.current;
    const eligible = proj.articles.filter(
      (a) =>
        Boolean(a.analysis) ||
        a.questionValidation?.status === 'completed' ||
        a.conclusionText.trim().length >= 60 ||
        a.abstract.trim().length >= 60
    );
    if (eligible.length === 0) {
      setGlobalError(
        pick(
          'Valide, analise ou importe o resumo/conclusão de ao menos um artigo antes de gerar a Tétrade e a Tabela Sintetizada.',
          'Validate, analyze, or import at least one article with an abstract or conclusion before synthesizing the Tetrad and Synthesized Table.'
        )
      );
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
          articles: eligible,
          projectContext: {
            projectName: proj.name,
            researchTopic: proj.researchTopic,
            researchObjective: proj.researchObjective,
          },
          existingTetrad: proj.tetrad,
          existingTable: proj.augmentationTable,
          model: selectedModelRef.current,
          allowFallback: allowFallbackRef.current,
        }),
      });
      if (!synResult.ok || !synResult.data?.synthesis) {
        throw new Error(
          synResult.error ||
            pick(
              'Falha ao consolidar a Tétrade e a Tabela Sintetizada.',
              'Failed to synthesize the Tetrad and Synthesized Table.'
            )
        );
      }

      const syn = synResult.data.synthesis;
      const validIds = new Set(eligible.map((a) => a.id));
      const cleanIds = (arr: unknown): string[] =>
        Array.isArray(arr) ? arr.map(String).filter((id) => validIds.has(id)) : [];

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

      const validQuadrants = new Set<TetradQuadrant>([
        'enhances',
        'reverses',
        'retrieves',
        'obsolesces',
      ]);
      const tableUpdateMap = new Map<string, Record<string, unknown>>();
      for (const tu of syn.tableUpdates || []) {
        if (tu?.code) tableUpdateMap.set(String(tu.code).toUpperCase(), tu);
      }

      const stamp = Date.now();
      updateActiveProject((prev) => {
        const wasCleanTable = prev.augmentationTable.length === 0;
        const mergedExistingTetrad: TetradItem[] = prev.tetrad.map((baseItem) => {
          const update = existingMap.get(baseItem.id);
          if (!update) return baseItem;
          const isUpdated = update.status === 'updated' && Boolean(update.updatedLabel);
          const mergedSupport = Array.from(
            new Set([...baseItem.supportingArticleIds, ...cleanIds(update.supportingArticleIds)])
          );
          return {
            ...baseItem,
            originalLabel: baseItem.originalLabel || baseItem.label,
            label: isUpdated && update.updatedLabel ? update.updatedLabel : baseItem.label,
            status: isUpdated ? 'updated' : 'reinforced',
            changeExplanation: update.changeExplanation || baseItem.changeExplanation || '',
            supportingArticleIds: mergedSupport,
            accepted: true,
          };
        });

        const generatedNewTetrad: TetradItem[] = (syn.newTetradItems || [])
          .filter((n: Record<string, unknown>) =>
            validQuadrants.has(String(n.quadrant).toLowerCase() as TetradQuadrant)
          )
          .map((n: Record<string, unknown>, idx: number) => ({
            id: `tet-syn-${stamp}-${idx + 1}`,
            quadrant: String(n.quadrant).toLowerCase() as TetradQuadrant,
            category: n.category ? String(n.category) : undefined,
            label: String(n.label || '').trim(),
            status: 'new' as const,
            changeExplanation: String(n.changeExplanation || ''),
            supportingArticleIds: cleanIds(n.supportingArticleIds),
            accepted: true,
          }))
          .filter((it) => it.label.length > 0);

        const mergedExistingTable: AugmentationRow[] = prev.augmentationTable.map((baseRow) => {
          const upd = tableUpdateMap.get(baseRow.code.toUpperCase());
          if (!upd) return baseRow;
          const hasChanges = Boolean(upd.hasChanges);
          const mergedSupport = Array.from(
            new Set([...baseRow.supportingArticleIds, ...cleanIds(upd.supportingArticleIds)])
          );
          return {
            ...baseRow,
            hasChanges,
            proposedChallenge:
              hasChanges && upd.proposedChallenge
                ? String(upd.proposedChallenge)
                : baseRow.originalChallenge || baseRow.proposedChallenge,
            proposedOpportunity:
              hasChanges && upd.proposedOpportunity
                ? String(upd.proposedOpportunity)
                : baseRow.originalOpportunity || baseRow.proposedOpportunity,
            changeRationale: String(upd.changeRationale || baseRow.changeRationale || ''),
            supportingArticleIds: mergedSupport,
            decision: hasChanges ? 'pending' : baseRow.decision,
          };
        });

        const usedCodes = new Set(mergedExistingTable.map((r) => r.code.toUpperCase()));
        const usesAPrefix =
          mergedExistingTable.length > 0 &&
          mergedExistingTable.every((r) => /^A\d+$/i.test(r.code));
        const nextPrefix = usesAPrefix ? 'A' : 'P';
        let seq = mergedExistingTable.length + 1;

        const addedTableRows: AugmentationRow[] = (syn.newTableRows || [])
          .map((nr: Record<string, unknown>) => {
            let candidateCode = String(nr.code || '').trim().toUpperCase();
            if (!candidateCode || usedCodes.has(candidateCode)) {
              while (usedCodes.has(`${nextPrefix}${seq}`)) seq += 1;
              candidateCode = `${nextPrefix}${seq++}`;
            }
            usedCodes.add(candidateCode);

            const challenge = String(nr.proposedChallenge || '').trim();
            const opportunity = String(nr.proposedOpportunity || '').trim();

            return {
              code: candidateCode,
              form: String(nr.form || 'Synthesized Dimension').trim(),
              tetradSource: nr.tetradSource ? String(nr.tetradSource) : undefined,
              isNew: true,
              originalChallenge: wasCleanTable ? challenge : '',
              originalOpportunity: wasCleanTable ? opportunity : '',
              proposedChallenge: challenge,
              proposedOpportunity: opportunity,
              hasChanges: !wasCleanTable,
              changeRationale: String(nr.changeRationale || ''),
              supportingArticleIds: cleanIds(nr.supportingArticleIds),
              decision: wasCleanTable ? ('accepted' as const) : ('pending' as const),
            };
          })
          .filter((r) => r.form.length > 0);

        return {
          ...prev,
          tetrad: [...mergedExistingTetrad, ...generatedNewTetrad],
          augmentationTable: [...mergedExistingTable, ...addedTableRows],
          tetradChangeSummary: syn.tetradChangeSummary || prev.tetradChangeSummary || '',
          tableChangeSummary: syn.tableChangeSummary || prev.tableChangeSummary || '',
          lastSynthesizedAt: new Date().toISOString(),
        };
      });

      if (activeSection === 'articles') setActiveSection('tetrad');
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : pick(
              'Erro ao atualizar síntese da Tétrade e Tabela.',
              'Failed to update Tetrad and Synthesized Table.'
            )
      );
    } finally {
      setIsSynthesizing(false);
    }
  };

  const handleToggleTetradAccept = (id: string) =>
    updateActiveProject((prev) => ({
      ...prev,
      tetrad: prev.tetrad.map((it) => (it.id === id ? { ...it, accepted: !it.accepted } : it)),
    }));

  const handleUpdateTetradItem = (id: string, patch: Partial<TetradItem>) =>
    updateActiveProject((prev) => ({
      ...prev,
      tetrad: prev.tetrad.map((it) => (it.id === id ? { ...it, ...patch } : it)),
    }));

  const handleAddManualTetradItem = (item: Omit<TetradItem, 'id'>) =>
    updateActiveProject((prev) => ({
      ...prev,
      tetrad: [...prev.tetrad, { ...item, id: `tet-manual-${Date.now()}` }],
    }));

  const handleDeleteTetradItem = (id: string) =>
    updateActiveProject((prev) => ({
      ...prev,
      tetrad: prev.tetrad.filter((it) => it.id !== id),
    }));

  const handleUpdateTableRow = (code: string, patch: Partial<AugmentationRow>) =>
    updateActiveProject((prev) => ({
      ...prev,
      augmentationTable: prev.augmentationTable.map((r) =>
        r.code === code ? { ...r, ...patch } : r
      ),
    }));

  const handleAddManualTableRow = (row: AugmentationRow) =>
    updateActiveProject((prev) => ({
      ...prev,
      augmentationTable: [...prev.augmentationTable, row],
    }));

  const handleDeleteTableRow = (code: string) =>
    updateActiveProject((prev) => ({
      ...prev,
      augmentationTable: prev.augmentationTable.filter((r) => r.code !== code),
    }));

  // Synthesis Studio handlers
  const handleChangeBaseDocuments = (next: BaseDocumentSpec[]) =>
    updateActiveProject((prev) => ({ ...prev, baseDocuments: next }));

  const handleChangeCustomViews = (next: CustomSynthesisView[]) =>
    updateActiveProject((prev) => ({ ...prev, customViews: next }));

  const handleApplySuggestedQuestions = (
    suggested: Array<{ code: string; text: string; criteria?: string }>
  ) => {
    updateActiveProject((prev) => {
      const existing = prev.validationQuestions || [];
      let nextIdx = existing.length + 1;
      const added: ValidationQuestion[] = suggested.map((s) => ({
        id: `q-base-${Date.now()}-${nextIdx}`,
        code: `Q${nextIdx++}`,
        text: s.text,
        criteria: s.criteria,
        enabled: true,
      }));
      return {
        ...prev,
        validationQuestions: [...existing, ...added],
      };
    });
  };

  const handleRenewLocalSession = async () => {
    setIsRenewingSession(true);
    try {
      const res = await initLocalSession(true);
      setLocalSessionActive(res.sessionActive);
      if (res.provider) setProviderStatus(res.provider);
      if (!res.ok && res.error) setGlobalError(res.error);
    } finally {
      setIsRenewingSession(false);
    }
  };

  const handleVerifyAndUnlockGemini = async (): Promise<{ ok: boolean; configured: boolean }> => {
    setIsRenewingSession(true);
    try {
      const res = await initLocalSession(true);
      setLocalSessionActive(res.sessionActive);
      if (res.provider) setProviderStatus(res.provider);
      return {
        ok: res.ok,
        configured: Boolean(res.provider?.configured),
      };
    } finally {
      setIsRenewingSession(false);
    }
  };

  const isStructuredProject = isStructuredTetradTemplate(activeProject.templateKind);

  const visibleNavItems = useMemo(
    () => ALL_NAV_ITEMS.filter((item) => !item.structuredOnly || isStructuredProject),
    [isStructuredProject]
  );

  const currentNav =
    visibleNavItems.find((n) => n.id === activeSection) || visibleNavItems[0];

  if (!dbReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex items-center justify-center text-xs text-[#64748B]">
        {pick('Inicializando Papyr...', 'Initializing Papyr...')}
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <FirstRunOnboardingView
        providerStatus={providerStatus}
        localSessionActive={localSessionActive}
        isRenewingSession={isRenewingSession}
        onProviderStatusChange={setProviderStatus}
        onVerifyAndUnlockGemini={handleVerifyAndUnlockGemini}
        onCreateFirstProject={handleCreateFirstProjectFromOnboarding}
        onRestoreBackup={handleRestoreAllProjects}
      />
    );
  }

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

      {/* Sidebar Navigation (264px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-66 bg-white border-r border-[#E2E8F0] flex flex-col transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:shrink-0 lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 border-b border-[#E2E8F0] flex items-center justify-between shrink-0">
          <span className="font-display text-base font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
            Papyr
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

        {/* Multi-Project Switcher */}
        <div className="p-3 border-b border-[#E2E8F0] bg-[#F8FAFC]/70 space-y-2 shrink-0">
          <div className="flex items-center justify-between text-[11px] font-medium text-[#64748B]">
            <span className="inline-flex items-center gap-1.5">
              <FolderKanban className="w-3.5 h-3.5 text-[#1D4ED8]" />
              {pick('Projeto Ativo', 'Active Project')}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={openEditProjectModal}
                className="inline-flex items-center gap-1 text-[#475569] hover:text-[#1D4ED8] hover:underline font-medium"
                title={pick('Editar nome e tema do projeto', 'Edit project name and topic')}
              >
                <Pencil className="w-3 h-3" />
                {pick('Editar', 'Edit')}
              </button>
              <button
                type="button"
                onClick={() => setNewProjectModalOpen(true)}
                className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline font-semibold"
              >
                <FolderPlus className="w-3 h-3" />
                {pick('Novo', 'New')}
              </button>
            </div>
          </div>

          <select
            value={activeProject.id}
            onChange={(e) => handleSelectProject(e.target.value)}
            aria-label={pick('Selecionar projeto de pesquisa', 'Select research project')}
            className="w-full h-8 px-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md focus:outline-none focus:border-[#1D4ED8]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.articles.length})
              </option>
            ))}
          </select>

          <div className="flex items-center justify-between text-[11px] text-[#64748B]">
            <span className="truncate">
              {isStructuredProject
                ? pick('Modelo: Síntese Estruturada', 'Template: Structured Synthesis')
                : pick('Modelo: Pesquisa Livre', 'Template: Open Research')}
            </span>
            <button
              type="button"
              onClick={() => setConfirmDeleteProjectOpen(true)}
              className="text-[#94A3B8] hover:text-[#B91C1C] shrink-0"
              title={pick('Excluir projeto atual', 'Delete current project')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            const lockInfo = getSectionLockInfo(item.id);
            const countText =
              item.id === 'download' && activeProject.articles.length > 0
                ? `${downloadedValidCount}/${activeProject.articles.length}`
                : item.id === 'articles' && activeProject.articles.length > 0
                ? `${downloadedAndValidatedCount}/${activeProject.articles.length}`
                : item.id === 'synthesis'
                ? String((activeProject.customViews || []).length || '')
                : item.id === 'tetrad'
                ? String(activeProject.tetrad.length || '')
                : item.id === 'table'
                ? String(activeProject.augmentationTable.length || '')
                : '';

            return (
              <React.Fragment key={item.id}>
                {item.id === 'backup' && (
                  <div className="my-2 border-t border-[#E2E8F0]" aria-hidden="true" />
                )}
                <button
                  type="button"
                  disabled={lockInfo.locked}
                  aria-disabled={lockInfo.locked}
                  title={
                    lockInfo.locked
                      ? pick(lockInfo.reasonPt, lockInfo.reasonEn)
                      : pick(item.labelPt, item.labelEn)
                  }
                  onClick={() => {
                    if (lockInfo.locked) return;
                    setActiveSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium rounded-md transition-colors text-left ${
                    lockInfo.locked
                      ? 'text-[#94A3B8] cursor-not-allowed opacity-85'
                      : isActive
                      ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                  }`}
                >
                  <span className="flex items-start gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="min-w-0 flex flex-col">
                      <span className="truncate">{pick(item.labelPt, item.labelEn)}</span>
                      {lockInfo.locked && (
                        <span className="text-[10px] font-normal text-[#94A3B8] leading-tight truncate">
                          {pick(lockInfo.shortHintPt, lockInfo.shortHintEn)}
                        </span>
                      )}
                    </span>
                  </span>
                  {lockInfo.locked ? (
                    <Lock className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                  ) : countText ? (
                    <span className="text-xs font-mono tabular-nums text-[#64748B] shrink-0">
                      {countText}
                    </span>
                  ) : null}
                </button>
              </React.Fragment>
            );
          })}
        </nav>

        {/* Sidebar Footer: Language Toggle & Creator Credit */}
        <div className="p-4 border-t border-[#E2E8F0] space-y-2.5 text-xs shrink-0 bg-white">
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

          <div className="pt-2 border-t border-[#F1F5F9] text-[11px] text-[#64748B] flex items-center justify-between gap-1">
            <span>{pick('Repositório:', 'Repository:')}</span>
            <a
              href="https://github.com/drayonrichard/Papyr"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-[#1D4ED8] hover:underline truncate"
              title="https://github.com/drayonrichard/Papyr"
            >
              Papyr
            </a>
          </div>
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
              <button
                type="button"
                onClick={openEditProjectModal}
                title={pick('Editar nome do projeto', 'Edit project name')}
                className="hidden sm:inline-flex items-center gap-1.5 text-[#64748B] hover:text-[#1D4ED8] transition-colors max-w-[280px] group"
              >
                <span className="truncate">{activeProject.name}</span>
                <Pencil className="w-3 h-3 shrink-0 opacity-60 group-hover:opacity-100" />
              </button>
              <span className="text-[#CBD5E1] hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-[#0F172A] truncate">
                {pick(currentNav.breadcrumbPt, currentNav.breadcrumbEn)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Compact AI Provider & Model Switcher */}
            <div className="hidden md:flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveSection('backup')}
                title={pick(
                  'Alterar provedor de IA nas Configurações',
                  'Change AI provider in Settings'
                )}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                  activeProvider === 'none'
                    ? 'bg-[#F1F5F9] border-[#CBD5E1] text-[#475569] hover:bg-[#E2E8F0]'
                    : providerStatus?.configured
                    ? 'bg-[#F8FAFC] border-[#CBD5E1] text-[#334155] hover:border-[#1D4ED8] hover:text-[#1D4ED8]'
                    : 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309] hover:bg-[#FEF3C7]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    activeProvider === 'none'
                      ? 'bg-[#94A3B8]'
                      : providerStatus?.configured
                      ? 'bg-[#16A34A]'
                      : 'bg-[#F59E0B]'
                  }`}
                />
                <span>
                  {activeProvider === 'gemini'
                    ? 'Gemini'
                    : activeProvider === 'vertex'
                    ? 'Vertex AI'
                    : activeProvider === 'openai'
                    ? 'OpenAI'
                    : activeProvider === 'anthropic'
                    ? 'Claude'
                    : activeProvider === 'openai_compatible'
                    ? pick('Local', 'Local')
                    : pick('Sem IA', 'No AI')}
                </span>
              </button>
              {activeProvider !== 'none' && (
                <ModelPicker
                  provider={activeProvider}
                  value={selectedModel}
                  onChange={handleModelChange}
                  variant="compact"
                  className="max-w-[230px]"
                />
              )}
            </div>

            {activeSection === 'export' ? (
              <button
                type="button"
                onClick={() => setActiveSection('articles')}
                className="h-9 px-3.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
              >
                {pick('Voltar aos Artigos', 'Back to Articles')}
              </button>
            ) : (() => {
                const exportLock = getSectionLockInfo('export');
                return (
                  <button
                    type="button"
                    disabled={exportLock.locked}
                    aria-disabled={exportLock.locked}
                    title={
                      exportLock.locked
                        ? pick(exportLock.reasonPt, exportLock.reasonEn)
                        : pick('Exportar relatório de pesquisa', 'Export research report')
                    }
                    onClick={() => {
                      if (!exportLock.locked) setActiveSection('export');
                    }}
                    className={`inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      exportLock.locked
                        ? 'bg-[#F1F5F9] text-[#94A3B8] border border-[#E2E8F0] cursor-not-allowed'
                        : 'text-white bg-[#1D4ED8] hover:bg-[#1E40AF]'
                    }`}
                  >
                    {exportLock.locked ? (
                      <Lock className="w-3.5 h-3.5" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    {pick('Exportar Relatório', 'Export Report')}
                  </button>
                );
              })()}
          </div>
        </header>

        {/* Session Expired Reconnect Banner */}
        {sessionExpired && (
          <div className="mx-4 sm:mx-6 mt-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#FFFBEB] border border-[#FCD34D] text-xs text-[#92400E]">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#B45309]" />
              <span>
                {pick(
                  'A sessão de segurança da janela de visualização expirou. Todos os projetos continuam salvos localmente no IndexedDB.',
                  'The preview security session expired. All your projects remain saved locally in IndexedDB.'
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
          {/* Keep ImportView mounted so Discovery search state never disappears on navigation */}
          <div className={activeSection === 'import' ? '' : 'hidden'}>
            <ImportView
              projectId={activeProject.id}
              existingCount={activeProject.articles.length}
              existingArticles={activeProject.articles}
              defaultTopic={activeProject.researchTopic}
              initialDiscoverySession={activeProject.lastDiscoverySession}
              onPersistDiscoverySession={handlePersistDiscoverySession}
              onGoToDownloadStep={() => setActiveSection('download')}
              selectedModel={selectedModel}
              allowModelFallback={allowModelFallback}
              defaultTab="discovery"
              onImportArticles={handleImportArticles}
              onAddDiscoveredPapers={handleAddDiscoveredPapers}
              onApplyBatchPdfResults={handleApplyBatchPdfResults}
            />
          </div>

          {activeSection === 'download' && (
            <DownloadArticlesView
              projectId={activeProject.id}
              projectName={activeProject.name}
              articles={activeProject.articles}
              sourceLabel={activeProject.sourceLabel}
              selectedModel={selectedModel}
              allowModelFallback={allowModelFallback}
              isRawBatchRunning={isRawBatchRunning}
              rawBatchProgress={rawBatchProgress}
              stage3Unlocked={stage3Unlocked}
              onStartRawDownloadBatch={handleStartRawDownloadBatch}
              onStopRawDownloadBatch={handleStopRawDownloadBatch}
              onDownloadRawSingle={(art) => {
                void downloadRawSingle(art);
              }}
              onUploadRawManualPdf={(art, file) => {
                void handleUploadRawManualPdf(art, file);
              }}
              onApplyRawBatchPdfResults={handleApplyBatchPdfResults}
              onOpenRawViewer={(art) => setRawViewerArticleId(art.id)}
              onGoToValidateStep={() => {
                if (!stage3Unlocked) return;
                setActiveSection('articles');
              }}
              onGoToImportStep={() => setActiveSection('import')}
            />
          )}

          {activeSection === 'articles' && (
            <ArticlesView
              projectTemplateKind={activeProject.templateKind}
              researchTopic={activeProject.researchTopic}
              researchObjective={activeProject.researchObjective}
              onChangeResearchContext={handleChangeResearchContext}
              articles={activeProject.articles}
              sourceLabel={activeProject.sourceLabel}
              activeProvider={activeProvider}
              aiEnabled={aiEnabled}
              onOpenAiSettings={() => setActiveSection('backup')}
              selectedModel={selectedModel}
              allowModelFallback={allowModelFallback}
              batchConcurrency={batchConcurrency}
              onChangeModel={handleModelChange}
              onChangeAllowFallback={handleAllowFallbackChange}
              onChangeBatchConcurrency={handleBatchConcurrencyChange}
              isSynthesizing={isSynthesizing}
              onSelectArticle={setSelectedArticleId}
              onGenerateSample={handleGenerateSample}
              onRunSynthesis={handleRunSynthesis}
              onOpenSynthesisStudio={() => {
                if (stage4AndExportUnlocked) setActiveSection('synthesis');
              }}
              onGoToImport={() => setActiveSection('import')}
              onGoToDownload={() => setActiveSection('download')}
              onOpenRawViewer={(art) => setRawViewerArticleId(art.id)}
              validationQuestions={validationQuestions}
              coherenceCriteria={coherenceCriteria}
              scoringWeights={scoringWeights}
              validationDefaultFields={validationDefaultFields}
              validationAutoScrape={validationAutoScrape}
              onChangeValidationQuestions={handleValidationQuestionsChange}
              onChangeCoherenceCriteria={handleCoherenceCriteriaChange}
              onChangeScoringWeights={handleChangeScoringWeights}
              onChangeValidationDefaultFields={handleValidationDefaultFieldsChange}
              onChangeValidationAutoScrape={handleValidationAutoScrapeChange}
              isEnrichingCitations={isEnrichingCitations}
              onEnrichCitations={() => {
                void handleEnrichCitations();
              }}
              isValidatingBatch={isValidatingBatch}
              validationProgress={validationProgress}
              onStartValidationBatch={handleStartValidationBatch}
              onStopValidationBatch={handleStopValidationBatch}
              onValidateSingle={(art) => {
                void validateSingleArticle(art);
              }}
            />
          )}

          {activeSection === 'synthesis' && (
            <SynthesisStudioView
              projectName={activeProject.name}
              researchTopic={activeProject.researchTopic}
              researchObjective={activeProject.researchObjective}
              articles={activeProject.articles}
              baseDocuments={activeProject.baseDocuments || []}
              customViews={activeProject.customViews || []}
              selectedModel={selectedModel}
              allowModelFallback={allowModelFallback}
              onChangeBaseDocuments={handleChangeBaseDocuments}
              onChangeCustomViews={handleChangeCustomViews}
              onApplySuggestedQuestions={handleApplySuggestedQuestions}
              onInspectArticle={setSelectedArticleId}
            />
          )}

          {activeSection === 'tetrad' && isStructuredProject && (
            <TetradView
              researchTopic={activeProject.researchTopic}
              tetrad={activeProject.tetrad}
              articles={activeProject.articles}
              changeSummary={activeProject.tetradChangeSummary}
              lastSynthesizedAt={activeProject.lastSynthesizedAt}
              isSynthesizing={isSynthesizing}
              onRunSynthesis={handleRunSynthesis}
              onToggleAcceptItem={handleToggleTetradAccept}
              onUpdateItem={handleUpdateTetradItem}
              onAddManualItem={handleAddManualTetradItem}
              onDeleteItem={handleDeleteTetradItem}
              onInspectArticle={setSelectedArticleId}
            />
          )}

          {activeSection === 'table' && isStructuredProject && (
            <AugmentationTableView
              researchTopic={activeProject.researchTopic}
              rows={activeProject.augmentationTable}
              articles={activeProject.articles}
              changeSummary={activeProject.tableChangeSummary}
              isSynthesizing={isSynthesizing}
              onRunSynthesis={handleRunSynthesis}
              onUpdateRow={handleUpdateTableRow}
              onAddManualRow={handleAddManualTableRow}
              onDeleteRow={handleDeleteTableRow}
              onInspectArticle={setSelectedArticleId}
            />
          )}

          {activeSection === 'export' && (
            <ExportView
              project={activeProject}
              onOpenBackup={() => setActiveSection('backup')}
            />
          )}

          {activeSection === 'backup' && (
            <BackupSettingsView
              projects={projects}
              activeProjectId={activeProject.id}
              providerStatus={providerStatus}
              localSessionActive={localSessionActive}
              isRenewingSession={isRenewingSession}
              onProviderStatusChange={setProviderStatus}
              onRenewLocalSession={handleRenewLocalSession}
              onRestoreAllProjects={handleRestoreAllProjects}
            />
          )}
        </main>
      </div>

      {/* Article Inspection Drawer */}
      <ArticleDrawer
        article={selectedArticle}
        onClose={() => setSelectedArticleId(null)}
        onUpdateArticle={updateArticle}
        onScrapeAndAnalyze={async (art) => {
          await scrapeAndAnalyzeSingle(art, true);
        }}
        onAnalyzeOnly={analyzeArticle}
        onValidateQuestions={async (art) => {
          await validateSingleArticle(art);
        }}
        hasActiveValidationQuestions={
          validationQuestions.some((q) => q.enabled && q.text.trim().length > 0) ||
          coherenceCriteria.some((c) => c.enabled && c.label.trim().length > 0)
        }
        onOpenRawViewer={(art) => setRawViewerArticleId(art.id)}
        onExtractSectionsFromRaw={handleExtractSectionsFromRaw}
        onGoToDownload={() => setActiveSection('download')}
      />

      {/* Stage 2 In-App Document Viewer Modal (Original PDF + Rendered/Source Markdown .md) */}
      <RawArticleViewerModal
        projectId={activeProject.id}
        article={rawViewerArticle}
        aiEnabled={aiEnabled}
        onClose={() => setRawViewerArticleId(null)}
        onRefineVisualPagesWithAi={(art, pageNumbers) =>
          handleRefineArticleVisualPagesWithAi(art, { pageNumbers })
        }
        onRefineMarkdownWithAi={(art) => handleRefineArticleMarkdownWithAi(art)}
        onSaveEditedMarkdown={handleSaveEditedRawMarkdown}
      />

      {/* New Project Modal */}
      {newProjectModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateProject(e)}
            className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#0F172A]">
                {pick('Novo Projeto de Pesquisa', 'New Research Project')}
              </h3>
              <button
                type="button"
                onClick={() => setNewProjectModalOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Modelo do Projeto', 'Project Template')}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewProjTemplate('general')}
                    className={`p-3 rounded-md border text-left text-xs space-y-0.5 ${
                      newProjTemplate === 'general'
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    <p className="font-semibold">
                      {pick('Pesquisa Livre', 'Open Research')}
                    </p>
                    <p className="text-[11px] opacity-80">
                      {pick(
                        'Visões customizadas e extração de PDFs base',
                        'Custom synthesis views & base PDF extraction'
                      )}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewProjTemplate('structured_tetrad')}
                    className={`p-3 rounded-md border text-left text-xs space-y-0.5 ${
                      isStructuredTetradTemplate(newProjTemplate)
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    <p className="font-semibold">
                      {pick(
                        'Síntese Estruturada (Tétrade + Tabela)',
                        'Structured Synthesis (Tetrad + Table)'
                      )}
                    </p>
                    <p className="text-[11px] opacity-80">
                      {pick(
                        'Inicia limpa e adaptável a qualquer tema',
                        'Starts clean and adapts to any research topic'
                      )}
                    </p>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Nome do Projeto', 'Project Name')}
                </label>
                <input
                  type="text"
                  required
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder={pick(
                    'Ex.: Revisão Sistemática — Agentes LLM em Testes',
                    'e.g. Systematic Review — LLM Agents in Testing'
                  )}
                  className="w-full h-9 px-3 text-sm border border-[#CBD5E1] rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Tema da Pesquisa (usado na coerência científica)', 'Research Topic (used for scientific coherence)')}
                </label>
                <input
                  type="text"
                  value={newProjTopic}
                  onChange={(e) => setNewProjTopic(e.target.value)}
                  placeholder={pick(
                    'Ex.: GenAI copilots empirical evaluations in software testing',
                    'e.g. GenAI copilots empirical evaluations in software testing'
                  )}
                  className="w-full h-9 px-3 text-xs border border-[#CBD5E1] rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Objetivo Científico (opcional)', 'Scientific Objective (optional)')}
                </label>
                <textarea
                  rows={2}
                  value={newProjObjective}
                  onChange={(e) => setNewProjObjective(e.target.value)}
                  placeholder={pick(
                    'Ex.: Validar se os artigos reportam ferramenta, metodologia clara e dados empíricos coerentes com as conclusões.',
                    'e.g. Verify whether papers report tool usage, clear methodology, and empirical data aligned with conclusions.'
                  )}
                  className="w-full p-2.5 text-xs border border-[#CBD5E1] rounded-md"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewProjectModalOpen(false)}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
              <button
                type="submit"
                className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF]"
              >
                {pick('Criar Projeto', 'Create Project')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Project Modal (Rename Project & Update Topic / Objective) */}
      {editProjectModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveEditedProject(e)}
            className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#0F172A]">
                {pick('Editar Projeto de Pesquisa', 'Edit Research Project')}
              </h3>
              <button
                type="button"
                onClick={() => setEditProjectModalOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Nome do Projeto', 'Project Name')}
                </label>
                <input
                  type="text"
                  required
                  value={editProjName}
                  onChange={(e) => setEditProjName(e.target.value)}
                  placeholder={pick(
                    'Ex.: Revisão Sistemática — Agentes LLM em Testes',
                    'e.g. Systematic Review — LLM Agents in Testing'
                  )}
                  className="w-full h-9 px-3 text-sm border border-[#CBD5E1] rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick(
                    'Tema da Pesquisa (usado na coerência científica)',
                    'Research Topic (used for scientific coherence)'
                  )}
                </label>
                <input
                  type="text"
                  value={editProjTopic}
                  onChange={(e) => setEditProjTopic(e.target.value)}
                  placeholder={pick(
                    'Ex.: GenAI copilots empirical evaluations in software testing',
                    'e.g. GenAI copilots empirical evaluations in software testing'
                  )}
                  className="w-full h-9 px-3 text-xs border border-[#CBD5E1] rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Objetivo Científico (opcional)', 'Scientific Objective (optional)')}
                </label>
                <textarea
                  rows={2}
                  value={editProjObjective}
                  onChange={(e) => setEditProjObjective(e.target.value)}
                  placeholder={pick(
                    'Ex.: Validar se os artigos reportam ferramenta, metodologia clara e dados empíricos coerentes com as conclusões.',
                    'e.g. Verify whether papers report tool usage, clear methodology, and empirical data aligned with conclusions.'
                  )}
                  className="w-full p-2.5 text-xs border border-[#CBD5E1] rounded-md"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditProjectModalOpen(false)}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
              <button
                type="submit"
                className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF]"
              >
                {pick('Salvar Alterações', 'Save Changes')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Project Modal */}
      {confirmDeleteProjectOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-sm p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {pick('Excluir projeto de pesquisa?', 'Delete research project?')}
            </h3>
            <p className="text-xs text-[#475569] leading-relaxed">
              {pick(
                `O projeto "${activeProject.name}" (${activeProject.articles.length} artigos) será removido do IndexedDB local. Faça um backup antes se desejar preservá-lo.`,
                `Project "${activeProject.name}" (${activeProject.articles.length} articles) will be removed from local IndexedDB. Export a backup first if you want to keep it.`
              )}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteProjectOpen(false)}
                className="h-8 px-3 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteActiveProject()}
                className="h-8 px-3.5 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B]"
              >
                {pick('Excluir Projeto', 'Delete Project')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
