import React, { useMemo, useState } from 'react';
import {
  Play,
  Square,
  Search,
  Plus,
  Trash2,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  MinusCircle,
  XCircle,
  AlertTriangle,
  Eye,
  RefreshCw,
  ShieldCheck,
  Award,
  Sparkles,
  ArrowUpDown,
  Shuffle,
  Check,
  ClipboardCheck,
  Loader2,
  ListChecks,
} from 'lucide-react';
import type {
  ArticleRecord,
  BatchConcurrency,
  CoherenceCriterion,
  GeminiModelId,
  ProjectTemplateKind,
  ScoringWeights,
  ValidationFieldKey,
  ValidationQuestion,
  ValidationVerdict,
} from '../types';
import {
  computeValidationSignature,
  createDefaultCoherenceCriteria,
  createDefaultValidationQuestions,
  DEFAULT_SCORING_WEIGHTS,
  getEffectiveQuestionFields,
  VALIDATION_FIELD_OPTIONS,
} from '../data/validationDefaults';
import {
  formatCoherenceStatusLabel,
  formatEvidenceSectionLabel,
  formatVerdictLabel,
  INVARIANT_SECTION_LABELS,
  useI18n,
} from '../i18n/I18nContext';
import { isStructuredTetradTemplate } from '../utils/projectDb';

interface QuestionValidatorViewProps {
  projectTemplateKind: ProjectTemplateKind;
  articles: ArticleRecord[];
  sourceLabel: string;
  researchTopic?: string;
  researchObjective?: string;
  onChangeResearchContext?: (patch: { researchTopic?: string; researchObjective?: string }) => void;
  selectedModel: GeminiModelId;
  allowModelFallback: boolean;
  batchConcurrency: BatchConcurrency;
  onChangeModel: (model: GeminiModelId) => void;
  onChangeAllowFallback: (allow: boolean) => void;
  onChangeBatchConcurrency: (concurrency: BatchConcurrency) => void;
  isSynthesizing?: boolean;
  onGenerateSample?: (percentage: number) => void;
  onRunSynthesis?: () => void;
  onOpenSynthesisStudio?: () => void;
  onGoToDownload?: () => void;
  onOpenRawViewer?: (article: ArticleRecord) => void;
  questions: ValidationQuestion[];
  coherenceCriteria: CoherenceCriterion[];
  scoringWeights: ScoringWeights;
  defaultFields: ValidationFieldKey[];
  autoScrape: boolean;
  onChangeQuestions: (next: ValidationQuestion[]) => void;
  onChangeCoherenceCriteria: (next: CoherenceCriterion[]) => void;
  onChangeScoringWeights: (next: ScoringWeights) => void;
  onChangeDefaultFields: (next: ValidationFieldKey[]) => void;
  onChangeAutoScrape: (next: boolean) => void;
  isEnrichingCitations?: boolean;
  onEnrichCitations?: () => void;
  isValidatingBatch: boolean;
  validationProgress: {
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
    downgradedToSingle: boolean;
    effectiveConcurrency: BatchConcurrency;
  };
  onStartValidationBatch: (ids: string[]) => void;
  onStopValidationBatch: () => void;
  onValidateSingle: (article: ArticleRecord) => void;
  onSelectArticle: (id: string) => void;
}

type OutcomeFilter =
  | 'all'
  | 'all_yes'
  | 'coherent'
  | 'has_partial'
  | 'has_no'
  | 'sample'
  | 'outdated'
  | 'unvalidated';

type ConfigTab = 'questions' | 'coherence' | 'scoring';
type ValidatorSort = 'row' | 'score_desc' | 'citations_desc';

const VERDICT_STYLE: Record<
  ValidationVerdict,
  { className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  yes: { className: 'text-[#15803D] font-medium', icon: CheckCircle2 },
  partial: { className: 'text-[#B45309] font-medium', icon: MinusCircle },
  no: { className: 'text-[#B91C1C] font-medium', icon: XCircle },
};

function getAvailableArticleFields(article: ArticleRecord): ValidationFieldKey[] {
  const fields: ValidationFieldKey[] = [];
  if (article.title.trim()) fields.push('title');
  if (article.abstract.trim()) fields.push('abstract');
  if (article.keywords.trim()) fields.push('keywords');
  if ((article.introductionText || '').trim()) fields.push('introduction');
  if ((article.methodologyText || '').trim()) fields.push('methodology');
  if ((article.resultsText || '').trim()) fields.push('results');
  if ((article.resumeText || article.analysis?.summary || '').trim()) fields.push('resume');
  if (article.conclusionText.trim()) fields.push('conclusion');
  return fields;
}

export const QuestionValidatorView: React.FC<QuestionValidatorViewProps> = ({
  projectTemplateKind,
  articles,
  sourceLabel,
  researchTopic = '',
  researchObjective = '',
  onChangeResearchContext,
  selectedModel,
  allowModelFallback,
  batchConcurrency,
  onChangeModel,
  onChangeAllowFallback,
  onChangeBatchConcurrency,
  isSynthesizing = false,
  onGenerateSample,
  onRunSynthesis,
  onOpenSynthesisStudio,
  onGoToDownload,
  onOpenRawViewer,
  questions,
  coherenceCriteria,
  scoringWeights,
  defaultFields,
  autoScrape,
  onChangeQuestions,
  onChangeCoherenceCriteria,
  onChangeScoringWeights,
  onChangeDefaultFields,
  onChangeAutoScrape,
  isEnrichingCitations = false,
  onEnrichCitations,
  isValidatingBatch,
  validationProgress,
  onStartValidationBatch,
  onStopValidationBatch,
  onValidateSingle,
  onSelectArticle,
}) => {
  const { lang, pick } = useI18n();
  const [configExpanded, setConfigExpanded] = useState(true);
  const [configTab, setConfigTab] = useState<ConfigTab>('questions');
  const [expandedOverrideIds, setExpandedOverrideIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [sortMode, setSortMode] = useState<ValidatorSort>('score_desc');
  const [questionFilterId, setQuestionFilterId] = useState<string>('all');
  const [questionVerdictFilter, setQuestionVerdictFilter] = useState<'all' | ValidationVerdict>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const activeQuestions = useMemo(
    () => questions.filter((q) => q.enabled && q.text.trim().length > 0),
    [questions]
  );

  const activeCriteria = useMemo(
    () => coherenceCriteria.filter((c) => c.enabled && c.label.trim().length > 0),
    [coherenceCriteria]
  );

  const currentSignature = useMemo(
    () => computeValidationSignature(questions, defaultFields, coherenceCriteria),
    [questions, defaultFields, coherenceCriteria]
  );

  const handleSelectPageTab = (tab: ConfigTab) => {
    setConfigTab(tab);
    setConfigExpanded(true);
  };

  const handleAddCriterion = () => {
    const nextNum = coherenceCriteria.length + 1;
    onChangeCoherenceCriteria([
      ...coherenceCriteria,
      {
        id: `coh-custom-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        code: `C${nextNum}`,
        label: '',
        description: '',
        enabled: true,
      },
    ]);
  };

  const handleUpdateCriterion = (id: string, patch: Partial<CoherenceCriterion>) => {
    onChangeCoherenceCriteria(
      coherenceCriteria.map((c) => (c.id === id ? { ...c, ...patch } : c))
    );
  };

  const handleRemoveCriterion = (id: string) => {
    onChangeCoherenceCriteria(coherenceCriteria.filter((c) => c.id !== id));
  };

  const toggleDefaultField = (key: ValidationFieldKey) => {
    if (defaultFields.includes(key)) {
      onChangeDefaultFields(defaultFields.filter((f) => f !== key));
    } else {
      const next = VALIDATION_FIELD_OPTIONS.map((o) => o.key).filter(
        (k) => k === key || defaultFields.includes(k)
      );
      onChangeDefaultFields(next);
    }
  };

  const handleAddQuestion = () => {
    const nextNumber = questions.length + 1;
    const existingCodes = new Set(questions.map((q) => q.code.trim().toUpperCase()));
    let candidate = `Q${nextNumber}`;
    let counter = nextNumber;
    while (existingCodes.has(candidate)) {
      counter += 1;
      candidate = `Q${counter}`;
    }
    const newQuestion: ValidationQuestion = {
      id: `q-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: candidate,
      text: '',
      criteria: '',
      enabled: true,
    };
    onChangeQuestions([...questions, newQuestion]);
    setConfigExpanded(true);
  };

  const handleUpdateQuestion = (id: string, patch: Partial<ValidationQuestion>) => {
    onChangeQuestions(questions.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  };

  const handleRemoveQuestion = (id: string) => {
    onChangeQuestions(questions.filter((q) => q.id !== id));
    if (questionFilterId === id) {
      setQuestionFilterId('all');
      setQuestionVerdictFilter('all');
    }
  };

  const handleToggleOverrideField = (q: ValidationQuestion, fieldKey: ValidationFieldKey) => {
    const current = Array.isArray(q.fieldsOverride) ? q.fieldsOverride : [];
    const next = current.includes(fieldKey)
      ? current.filter((f) => f !== fieldKey)
      : VALIDATION_FIELD_OPTIONS.map((o) => o.key).filter(
          (k) => k === fieldKey || current.includes(k)
        );
    handleUpdateQuestion(q.id, { fieldsOverride: next.length > 0 ? next : undefined });
  };

  const toggleOverridePanel = (id: string) => {
    const next = new Set(expandedOverrideIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedOverrideIds(next);
  };

  const stats = useMemo(() => {
    let validated = 0;
    let analyzed = 0;
    let allYes = 0;
    let coherentCount = 0;
    let hasPartial = 0;
    let hasNo = 0;
    let outdated = 0;
    let unvalidated = 0;
    let errors = 0;
    let scoreSum = 0;
    let scoredCount = 0;
    let sampled = 0;
    let verified = 0;

    for (const a of articles) {
      if (a.analysis) analyzed++;
      if (a.inSample) sampled++;
      if (a.manuallyVerified) verified++;
      if (a.scoreBreakdown) {
        scoreSum += a.scoreBreakdown.totalScore;
        scoredCount++;
      }
      const v = a.questionValidation;
      if (!v || v.status === 'idle') {
        unvalidated++;
        continue;
      }
      if (v.status === 'error') {
        errors++;
        unvalidated++;
        continue;
      }
      if (v.status === 'completed') {
        validated++;
        if (v.questionsSignature !== currentSignature) {
          outdated++;
        }
        if (v.coherence?.overallStatus === 'coherent') {
          coherentCount++;
        }
        const answers = v.answers || [];
        if (answers.length > 0) {
          if (answers.every((ans) => ans.verdict === 'yes')) allYes++;
          if (answers.some((ans) => ans.verdict === 'partial')) hasPartial++;
          if (answers.some((ans) => ans.verdict === 'no')) hasNo++;
        }
      }
    }

    return {
      total: articles.length,
      validated,
      analyzed,
      allYes,
      coherentCount,
      hasPartial,
      hasNo,
      outdated,
      unvalidated,
      errors,
      sampled,
      verified,
      avgScore: scoredCount > 0 ? Math.round(scoreSum / scoredCount) : null,
    };
  }, [articles, currentSignature]);

  const filteredArticles = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    const list = articles.filter((a) => {
      const v = a.questionValidation;
      const isCompleted = v?.status === 'completed';
      const answers = v?.answers || [];
      const isOutdated = isCompleted && v.questionsSignature !== currentSignature;

      if (outcomeFilter === 'all_yes') {
        if (!isCompleted || answers.length === 0 || !answers.every((ans) => ans.verdict === 'yes')) {
          return false;
        }
      } else if (outcomeFilter === 'coherent') {
        if (!isCompleted || v?.coherence?.overallStatus !== 'coherent') return false;
      } else if (outcomeFilter === 'has_partial') {
        if (!isCompleted || !answers.some((ans) => ans.verdict === 'partial')) return false;
      } else if (outcomeFilter === 'has_no') {
        if (!isCompleted || !answers.some((ans) => ans.verdict === 'no')) return false;
      } else if (outcomeFilter === 'sample') {
        if (!a.inSample) return false;
      } else if (outcomeFilter === 'outdated') {
        if (!isOutdated) return false;
      } else if (outcomeFilter === 'unvalidated') {
        if (isCompleted) return false;
      }

      if (questionFilterId !== 'all' && questionVerdictFilter !== 'all') {
        const matchAns = answers.find((ans) => ans.questionId === questionFilterId);
        if (!matchAns || matchAns.verdict !== questionVerdictFilter) return false;
      }

      if (!qLower) return true;
      return (
        a.title.toLowerCase().includes(qLower) ||
        a.authors.toLowerCase().includes(qLower) ||
        a.venue.toLowerCase().includes(qLower) ||
        (v?.coherence?.overallSummary || '').toLowerCase().includes(qLower) ||
        answers.some(
          (ans) =>
            ans.justification.toLowerCase().includes(qLower) ||
            ans.evidenceQuote.toLowerCase().includes(qLower)
        )
      );
    });

    const sorted = [...list];
    if (sortMode === 'score_desc') {
      sorted.sort((a, b) => (b.scoreBreakdown?.totalScore ?? -1) - (a.scoreBreakdown?.totalScore ?? -1));
    } else if (sortMode === 'citations_desc') {
      sorted.sort((a, b) => (b.citationCount ?? -1) - (a.citationCount ?? -1));
    } else {
      sorted.sort((a, b) => a.rowIndex - b.rowIndex);
    }
    return sorted;
  }, [
    articles,
    outcomeFilter,
    questionFilterId,
    questionVerdictFilter,
    search,
    currentSignature,
    sortMode,
  ]);

  const allVisibleSelected =
    filteredArticles.length > 0 && filteredArticles.every((a) => selectedIds.has(a.id));

  const toggleSelectAllVisible = () => {
    const next = new Set(selectedIds);
    if (allVisibleSelected) {
      filteredArticles.forEach((a) => next.delete(a.id));
    } else {
      filteredArticles.forEach((a) => next.add(a.id));
    }
    setSelectedIds(next);
  };

  const toggleRow = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const handleRunBatchClick = () => {
    if (activeQuestions.length === 0 && activeCriteria.length === 0) return;
    if (selectedIds.size > 0) {
      onStartValidationBatch(Array.from(selectedIds));
      return;
    }
    const targetIds = articles
      .filter((a) => {
        const v = a.questionValidation;
        if (!v || v.status !== 'completed') return true;
        return v.questionsSignature !== currentSignature;
      })
      .map((a) => a.id);

    onStartValidationBatch(targetIds.length > 0 ? targetIds : articles.map((a) => a.id));
  };

  const pendingOrOutdatedCount = stats.unvalidated + stats.outdated;

  const canDrawSample = stats.validated > 0 || stats.analyzed > 0;

  return (
    <div className="space-y-5">
      {/* Header + Primary Validation, Sampling & Synthesis Actions */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Inspecionar, Validar & Pontuar', 'Inspect, Validate & Score')}
          </h1>
          <p className="mt-1 text-xs text-[#475569]">
            {pick('Origem:', 'Source:')}{' '}
            <span className="font-medium text-[#0F172A]">{sourceLabel}</span> ·{' '}
            {pick(
              'Configure perguntas, coerência científica e pesos nas abas abaixo e inspecione ou valide os artigos diretamente na tabela.',
              'Configure questions, scientific coherence, and scoring weights in the tabs below, and inspect or validate articles directly in the table.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onEnrichCitations && (
            <button
              type="button"
              disabled={isEnrichingCitations || articles.length === 0}
              onClick={onEnrichCitations}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles
                className={`w-3.5 h-3.5 text-[#1D4ED8] ${isEnrichingCitations ? 'animate-spin' : ''}`}
              />
              {isEnrichingCitations
                ? pick('Buscando Citações...', 'Fetching Citations...')
                : pick('Atualizar Citações', 'Enrich Citations')}
            </button>
          )}

          {onGenerateSample && (
            <button
              type="button"
              disabled={isValidatingBatch || !canDrawSample}
              onClick={() => onGenerateSample(20)}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Shuffle className="w-3.5 h-3.5 text-[#475569]" />
              {pick('Sortear Amostra (20%)', 'Draw Sample (20%)')}
            </button>
          )}

          {isStructuredTetradTemplate(projectTemplateKind)
            ? onRunSynthesis && (
                <button
                  type="button"
                  disabled={isValidatingBatch || isSynthesizing || !canDrawSample}
                  onClick={onRunSynthesis}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {isSynthesizing ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {isSynthesizing
                    ? pick('Sintetizando...', 'Synthesizing...')
                    : pick('Atualizar Tétrade e Tabela', 'Update Tetrad & Table')}
                </button>
              )
            : onOpenSynthesisStudio && (
                <button
                  type="button"
                  disabled={isValidatingBatch || !canDrawSample}
                  aria-disabled={isValidatingBatch || !canDrawSample}
                  title={
                    !canDrawSample
                      ? pick(
                          'Valide pelo menos 1 artigo para liberar o Estúdio de Síntese.',
                          'Validate at least 1 article to unlock the Synthesis Studio.'
                        )
                      : undefined
                  }
                  onClick={() => {
                    if (canDrawSample && !isValidatingBatch) onOpenSynthesisStudio();
                  }}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {pick('Abrir Estúdio de Síntese', 'Open Synthesis Studio')}
                </button>
              )}

          {isValidatingBatch ? (
            <button
              type="button"
              onClick={onStopValidationBatch}
              className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5" />
              {pick('Pausar Validação', 'Pause Validation')} ({validationProgress.done}/
              {validationProgress.total})
            </button>
          ) : (
            <button
              type="button"
              disabled={
                (activeQuestions.length === 0 && activeCriteria.length === 0) ||
                articles.length === 0
              }
              onClick={handleRunBatchClick}
              className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              {selectedIds.size > 0
                ? pick(
                    `Validar Selecionados (${selectedIds.size})`,
                    `Validate Selected (${selectedIds.size})`
                  )
                : pendingOrOutdatedCount > 0
                ? pick(
                    `Validar Pendentes (${pendingOrOutdatedCount})`,
                    `Validate Pending (${pendingOrOutdatedCount})`
                  )
                : pick('Revalidar Todos', 'Revalidate All')}
            </button>
          )}
        </div>
      </div>

      {/* Model, Parallelism & Resilience Control Bar */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 space-y-2.5">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label htmlFor="validator-model-select" className="font-medium text-[#0F172A] whitespace-nowrap">
              {pick('Modelo de IA:', 'AI Model:')}
            </label>
            <select
              id="validator-model-select"
              value={selectedModel}
              disabled={isValidatingBatch}
              onChange={(e) => onChangeModel(e.target.value as GeminiModelId)}
              className="h-8 px-2.5 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8] disabled:opacity-60"
            >
              <optgroup label="Gemini">
                <option value="gemini-4-neon">
                  {pick('Gemini 4 Neon', 'Gemini 4 Neon')}
                </option>
                <option value="gemini-4-hydrogen">
                  {pick('Gemini 4 Hydrogen (Padrão)', 'Gemini 4 Hydrogen (Default)')}
                </option>
                <option value="gemini-4-argon">
                  {pick('Gemini 4 Argon', 'Gemini 4 Argon')}
                </option>
                <option value="gemini-3.5-flash-lite">
                  {pick('Gemini 3.5 Flash Lite', 'Gemini 3.5 Flash Lite')}
                </option>
                <option value="gemini-flash-latest">
                  {pick('Gemini Flash Latest', 'Gemini Flash Latest')}
                </option>
                <option value="gemini-flash-lite-latest">
                  {pick('Gemini Flash-Lite Latest', 'Gemini Flash-Lite Latest')}
                </option>
              </optgroup>
            </select>

            <span className="hidden sm:inline text-[#CBD5E1]" aria-hidden="true">
              |
            </span>

            <div className="inline-flex items-center gap-2">
              <span className="font-medium text-[#0F172A] whitespace-nowrap">
                {pick('Paralelismo:', 'Parallelism:')}
              </span>
              <div
                role="group"
                aria-label={pick('Paralelismo da validação', 'Validation parallelism')}
                className="inline-flex items-center gap-0.5 rounded-md bg-[#F1F5F9] border border-[#E2E8F0] p-0.5"
              >
                {(
                  [
                    { value: 1 as BatchConcurrency, label: '1x' },
                    { value: 2 as BatchConcurrency, label: pick('2x (Padrão)', '2x (Default)') },
                    { value: 3 as BatchConcurrency, label: pick('3x (Rápido)', '3x (Fast)') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={isValidatingBatch}
                    onClick={() => onChangeBatchConcurrency(opt.value)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                      batchConcurrency === opt.value
                        ? 'bg-white text-[#1D4ED8] shadow-xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allowModelFallback}
              onChange={(e) => onChangeAllowFallback(e.target.checked)}
              className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>
              {pick(
                'Fallback automático para Flash Lite em caso de 503',
                'Automatically fall back to Flash Lite on HTTP 503'
              )}
            </span>
          </label>
        </div>
      </div>

      {/* Prominent Top-Level Page Tabs (Questions, Scientific Coherence, Scoring & Citations) */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="border-b-2 border-[#E2E8F0] bg-[#FFFFFF] flex flex-wrap items-stretch justify-between gap-2 px-2 sm:px-3">
          <div
            role="tablist"
            aria-label={pick('Critérios de validação e pontuação', 'Validation and scoring criteria')}
            className="flex items-stretch overflow-x-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={configTab === 'questions'}
              onClick={() => handleSelectPageTab('questions')}
              className={`inline-flex items-center gap-2.5 px-5 py-3.5 text-sm border-b-[3px] -mb-[2px] transition-colors whitespace-nowrap shrink-0 ${
                configTab === 'questions'
                  ? 'border-[#1D4ED8] bg-[#EFF6FF]/60 text-[#1D4ED8] font-semibold'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] font-medium'
              }`}
            >
              <ListChecks className="w-4 h-4 shrink-0" />
              <span>{pick('Perguntas & Seções', 'Questions & Sections')}</span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  configTab === 'questions' ? 'text-[#1D4ED8]' : 'text-[#64748B]'
                }`}
              >
                ({activeQuestions.length})
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={configTab === 'coherence'}
              onClick={() => handleSelectPageTab('coherence')}
              className={`inline-flex items-center gap-2.5 px-5 py-3.5 text-sm border-b-[3px] -mb-[2px] transition-colors whitespace-nowrap shrink-0 ${
                configTab === 'coherence'
                  ? 'border-[#1D4ED8] bg-[#EFF6FF]/60 text-[#1D4ED8] font-semibold'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] font-medium'
              }`}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{pick('Coerência Científica', 'Scientific Coherence')}</span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  configTab === 'coherence' ? 'text-[#1D4ED8]' : 'text-[#64748B]'
                }`}
              >
                ({activeCriteria.length})
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={configTab === 'scoring'}
              onClick={() => handleSelectPageTab('scoring')}
              className={`inline-flex items-center gap-2.5 px-5 py-3.5 text-sm border-b-[3px] -mb-[2px] transition-colors whitespace-nowrap shrink-0 ${
                configTab === 'scoring'
                  ? 'border-[#1D4ED8] bg-[#EFF6FF]/60 text-[#1D4ED8] font-semibold'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] font-medium'
              }`}
            >
              <Award className="w-4 h-4 shrink-0" />
              <span>{pick('Pontuação & Citações', 'Scoring & Citations')}</span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  configTab === 'scoring' ? 'text-[#1D4ED8]' : 'text-[#64748B]'
                }`}
              >
                {scoringWeights.questionsWeight}/{scoringWeights.coherenceWeight}/
                {scoringWeights.citationsWeight}%
              </span>
            </button>
          </div>

          <div className="flex items-center py-2 pr-1">
            <button
              type="button"
              onClick={() => setConfigExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {configExpanded
                ? pick('Recolher painel', 'Collapse panel')
                : pick('Expandir painel', 'Expand panel')}
              {configExpanded ? (
                <ChevronUp className="w-3.5 h-3.5 text-[#64748B]" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
              )}
            </button>
          </div>
        </div>

        {configExpanded && (
          <div className="divide-y divide-[#E2E8F0]">

          {configTab === 'coherence' && (
            <div className="p-5 space-y-4">
              {onChangeResearchContext && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pb-4 border-b border-[#E2E8F0]">
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1">
                      {pick('Tema / Escopo da Pesquisa Inicial', 'Initial Research Topic / Scope')}
                    </label>
                    <input
                      type="text"
                      value={researchTopic}
                      onChange={(e) => onChangeResearchContext({ researchTopic: e.target.value })}
                      placeholder={pick(
                        'Ex.: GenAI copilots aplicados a desenvolvimento de software...',
                        'e.g., GenAI copilots applied to software engineering...'
                      )}
                      className="w-full h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1">
                      {pick('Objetivo Científico Esperado', 'Expected Scientific Objective')}
                    </label>
                    <input
                      type="text"
                      value={researchObjective}
                      onChange={(e) =>
                        onChangeResearchContext({ researchObjective: e.target.value })
                      }
                      placeholder={pick(
                        'Ex.: Exigir explicação de como a ferramenta foi usada, dados empíricos e metodologia coerente...',
                        'e.g., Require clear tool usage protocol, empirical data, and coherent methodology...'
                      )}
                      className="w-full h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    {pick(
                      `Critérios de Coerência Científica (${activeCriteria.length} ativos)`,
                      `Scientific Coherence Criteria (${activeCriteria.length} active)`
                    )}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#475569]">
                    {pick(
                      'Audita a interligação lógica do artigo inteiro (Introduction → Methodology → Results → Conclusion), validando como ferramentas/métodos foram usados e se há dados empíricos coerentes.',
                      'Audits the logical chain across the entire paper (Introduction → Methodology → Results → Conclusion), verifying how tools/methods were applied and whether empirical data supports claims.'
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isValidatingBatch}
                    onClick={() => onChangeCoherenceCriteria(createDefaultCoherenceCriteria())}
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {pick('Restaurar C1–C4', 'Reset C1–C4')}
                  </button>
                  <button
                    type="button"
                    disabled={isValidatingBatch}
                    onClick={handleAddCriterion}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {pick('Novo Critério', 'Add Criterion')}
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                {coherenceCriteria.map((c) => (
                  <div
                    key={c.id}
                    className={`p-3.5 flex flex-col md:flex-row md:items-start gap-2.5 ${
                      c.enabled ? 'bg-white' : 'bg-[#F8FAFC] opacity-75'
                    }`}
                  >
                    <div className="flex items-center gap-2 shrink-0 pt-1">
                      <input
                        type="checkbox"
                        checked={c.enabled}
                        disabled={isValidatingBatch}
                        onChange={(e) => handleUpdateCriterion(c.id, { enabled: e.target.checked })}
                        className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                      />
                      <input
                        type="text"
                        value={c.code}
                        disabled={isValidatingBatch}
                        onChange={(e) =>
                          handleUpdateCriterion(c.id, { code: e.target.value.slice(0, 8) })
                        }
                        className="w-14 h-8 px-2 text-xs font-mono font-semibold text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded"
                      />
                    </div>
                    <div className="flex-1 space-y-2 min-w-0">
                      <input
                        type="text"
                        value={c.label}
                        disabled={isValidatingBatch}
                        onChange={(e) => handleUpdateCriterion(c.id, { label: e.target.value })}
                        placeholder={pick(
                          'Nome da dimensão (ex.: Transparência de uso da ferramenta)...',
                          'Dimension name (e.g., Tool usage transparency)...'
                        )}
                        className="w-full h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded"
                      />
                      <input
                        type="text"
                        value={c.description}
                        disabled={isValidatingBatch}
                        onChange={(e) =>
                          handleUpdateCriterion(c.id, { description: e.target.value })
                        }
                        placeholder={pick(
                          'O que a IA deve verificar no texto completo para aprovar esta coerência...',
                          'What the reviewer must verify in the full text to pass this coherence check...'
                        )}
                        className="w-full h-8 px-3 text-xs text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={isValidatingBatch}
                      onClick={() => handleRemoveCriterion(c.id)}
                      className="h-8 w-8 inline-flex items-center justify-center text-[#64748B] hover:text-[#B91C1C] border border-[#CBD5E1] rounded hover:bg-[#FEF2F2] shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {configTab === 'scoring' && (
            <div className="p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    {pick(
                      'Pesos da Pontuação Composta do Artigo (0–100)',
                      'Composite Paper Score Weights (0–100)'
                    )}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#475569]">
                    {pick(
                      'Combina aprovação nas perguntas, coerência científica e impacto de citações normalizado pelo ano de publicação. Recalcula instantaneamente para todos os artigos.',
                      'Blends question verdicts, scientific coherence, and year-normalized citation impact. Recalculates live across all papers.'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeScoringWeights({ ...DEFAULT_SCORING_WEIGHTS })}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  40 / 40 / 20
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(
                  [
                    {
                      key: 'questionsWeight' as const,
                      labelPt: 'Aderência às Perguntas',
                      labelEn: 'Questions Fit',
                      val: scoringWeights.questionsWeight,
                    },
                    {
                      key: 'coherenceWeight' as const,
                      labelPt: 'Coerência Científica',
                      labelEn: 'Scientific Coherence',
                      val: scoringWeights.coherenceWeight,
                    },
                    {
                      key: 'citationsWeight' as const,
                      labelPt: 'Impacto de Citações (Ano)',
                      labelEn: 'Citation Impact (Year-Norm)',
                      val: scoringWeights.citationsWeight,
                    },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.key}
                    className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#0F172A]">
                        {pick(item.labelPt, item.labelEn)}
                      </span>
                      <span className="font-mono font-semibold text-[#1D4ED8] tabular-nums">
                        {item.val}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={item.val}
                      onChange={(e) =>
                        onChangeScoringWeights({
                          ...scoringWeights,
                          [item.key]: Number(e.target.value),
                        })
                      }
                      className="w-full accent-[#1D4ED8]"
                    />
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[#64748B]">
                {pick(
                  'Os pesos são normalizados automaticamente para 100% entre os componentes disponíveis de cada artigo (se citações estiverem ausentes, clique em "Atualizar Citações" acima).',
                  'Weights automatically normalize to 100% across available components per article (click "Enrich Citations" above to pull missing citation counts via OpenAlex).'
                )}
              </p>
            </div>
          )}

          {/* Section Scope Picker (8 English sections — ALWAYS IN ENGLISH) */}
          {configTab === 'questions' && (
            <>
              <div className="p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#0F172A]">
                  {pick(
                    '1. Seções do artigo analisadas (escolha nenhuma ou várias)',
                    '1. Article sections analyzed (select none or multiple)'
                  )}
                </h2>
                <p className="mt-0.5 text-xs text-[#475569]">
                  {defaultFields.length === 0
                    ? pick(
                        'Nenhuma seção marcada: o validador usará automaticamente todo o conteúdo disponível de cada artigo.',
                        'No sections selected: the validator will automatically evaluate all available content in each article.'
                      )
                    : pick(
                        `Restrito às seções marcadas: ${defaultFields
                          .map((k) => INVARIANT_SECTION_LABELS[k])
                          .join(' · ')}.`,
                        `Restricted to selected sections: ${defaultFields
                          .map((k) => INVARIANT_SECTION_LABELS[k])
                          .join(' · ')}.`
                      )}
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs shrink-0">
                <button
                  type="button"
                  disabled={isValidatingBatch}
                  onClick={() => onChangeDefaultFields(VALIDATION_FIELD_OPTIONS.map((o) => o.key))}
                  className="text-[#1D4ED8] hover:underline disabled:opacity-50 whitespace-nowrap"
                >
                  {pick('Marcar todos', 'Select all')}
                </button>
                <span className="text-[#CBD5E1]" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  disabled={isValidatingBatch}
                  onClick={() => onChangeDefaultFields([])}
                  className="text-[#475569] hover:text-[#0F172A] hover:underline disabled:opacity-50 whitespace-nowrap"
                >
                  {pick('Limpar (nenhum)', 'Clear (none)')}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {VALIDATION_FIELD_OPTIONS.map((field) => {
                const checked = defaultFields.includes(field.key);
                return (
                  <button
                    key={field.key}
                    type="button"
                    disabled={isValidatingBatch}
                    onClick={() => toggleDefaultField(field.key)}
                    title={pick(field.hintPt, field.hintEn)}
                    className={`inline-flex items-center gap-2 h-8 px-3 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                      checked
                        ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                        : 'bg-white border-[#CBD5E1] text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-3.5 h-3.5 rounded-xs border flex items-center justify-center text-[10px] ${
                        checked
                          ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                          : 'border-[#94A3B8] bg-white'
                      }`}
                    >
                      {checked ? '✓' : ''}
                    </span>
                    {field.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Dynamic Questions Editor (Q1, Q2, Qn...) */}
          <div className="p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#0F172A]">
                  {pick(
                    `2. Perguntas de Validação (${activeQuestions.length} ativa${
                      activeQuestions.length === 1 ? '' : 's'
                    } de ${questions.length})`,
                    `2. Validation Questions (${activeQuestions.length} active of ${questions.length})`
                  )}
                </h2>
                <p className="mt-0.5 text-xs text-[#475569]">
                  {pick(
                    'Edite Q1 e Q2 ou adicione quantas perguntas genéricas precisar. Cada pergunta recebe veredito Sim / Parcial / Não, justificativa em inglês e citação literal.',
                    'Edit Q1 and Q2 or add as many custom questions as needed. Each question receives a Yes / Partial / No verdict, English justification, and verbatim quote.'
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isValidatingBatch}
                  onClick={() => onChangeQuestions(createDefaultValidationQuestions())}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] hover:text-[#0F172A] disabled:opacity-50 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {pick('Restaurar Q1/Q2', 'Reset Q1/Q2')}
                </button>
                <button
                  type="button"
                  disabled={isValidatingBatch}
                  onClick={handleAddQuestion}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {pick('Adicionar pergunta', 'Add question')}
                </button>
              </div>
            </div>

            {questions.length === 0 ? (
              <div className="py-8 text-center border border-dashed border-[#CBD5E1] rounded-md">
                <p className="text-xs text-[#64748B]">
                  {pick(
                    'Nenhuma pergunta configurada. Adicione uma pergunta ou restaure os modelos Q1/Q2.',
                    'No questions configured. Add a question or restore the default Q1/Q2 templates.'
                  )}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                {questions.map((q) => {
                  const hasOverride =
                    Array.isArray(q.fieldsOverride) && q.fieldsOverride.length > 0;
                  const isOverrideOpen = expandedOverrideIds.has(q.id);
                  return (
                    <div
                      key={q.id}
                      className={`p-3.5 space-y-2.5 ${q.enabled ? 'bg-white' : 'bg-[#F8FAFC] opacity-75'}`}
                    >
                      <div className="flex flex-col md:flex-row md:items-start gap-2.5">
                        <div className="flex items-center gap-2 shrink-0 pt-1">
                          <input
                            type="checkbox"
                            aria-label={pick(`Ativar pergunta ${q.code}`, `Enable question ${q.code}`)}
                            checked={q.enabled}
                            disabled={isValidatingBatch}
                            onChange={(e) =>
                              handleUpdateQuestion(q.id, { enabled: e.target.checked })
                            }
                            className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                          />
                          <input
                            type="text"
                            aria-label={pick('Código da pergunta', 'Question code')}
                            value={q.code}
                            disabled={isValidatingBatch}
                            onChange={(e) =>
                              handleUpdateQuestion(q.id, { code: e.target.value.slice(0, 12) })
                            }
                            className="w-16 h-8 px-2 text-xs font-mono font-semibold text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded focus:outline-none focus:border-[#1D4ED8]"
                          />
                        </div>

                        <div className="flex-1 space-y-2 min-w-0">
                          <input
                            type="text"
                            value={q.text}
                            disabled={isValidatingBatch}
                            onChange={(e) => handleUpdateQuestion(q.id, { text: e.target.value })}
                            placeholder={pick(
                              'Digite a pergunta que o artigo deve responder (ex.: Does the study provide an empirical evaluation with real developers?)...',
                              'Enter the question the article must answer (e.g. Does the study provide an empirical evaluation with real developers?)...'
                            )}
                            className="w-full h-8 px-3 text-xs text-[#0F172A] bg-white border border-[#CBD5E1] rounded focus:outline-none focus:border-[#1D4ED8]"
                          />
                          <input
                            type="text"
                            value={q.criteria || ''}
                            disabled={isValidatingBatch}
                            onChange={(e) =>
                              handleUpdateQuestion(q.id, { criteria: e.target.value })
                            }
                            placeholder={pick(
                              'Critério opcional (ex.: Yes if controlled experiment; Partial if preliminary case study)...',
                              'Optional acceptance criteria (e.g. Yes if controlled experiment; Partial if preliminary case study)...'
                            )}
                            className="w-full h-8 px-3 text-xs text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded focus:outline-none focus:border-[#1D4ED8]"
                          />
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isValidatingBatch}
                            onClick={() => toggleOverridePanel(q.id)}
                            title={pick(
                              'Definir seções específicas apenas para esta pergunta',
                              'Set specific article sections for this question only'
                            )}
                            className={`h-8 px-2.5 text-xs font-medium border rounded transition-colors whitespace-nowrap ${
                              hasOverride
                                ? 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]'
                                : 'text-[#475569] bg-white border-[#CBD5E1] hover:bg-[#F8FAFC]'
                            }`}
                          >
                            {hasOverride
                              ? pick(
                                  `Seções (${q.fieldsOverride!.length})`,
                                  `Sections (${q.fieldsOverride!.length})`
                                )
                              : pick('Seções padrão', 'Default sections')}
                          </button>
                          <button
                            type="button"
                            disabled={isValidatingBatch}
                            onClick={() => handleRemoveQuestion(q.id)}
                            title={pick(`Remover ${q.code}`, `Remove ${q.code}`)}
                            className="h-8 w-8 inline-flex items-center justify-center text-[#64748B] hover:text-[#B91C1C] border border-[#CBD5E1] rounded hover:bg-[#FEF2F2] disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {isOverrideOpen && (
                        <div className="pt-2 pl-0 md:pl-24 flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-[#475569]">
                            {pick('Seções exclusivas para', 'Custom sections for')}{' '}
                            <strong className="font-mono">{q.code}</strong>:
                          </span>
                          {VALIDATION_FIELD_OPTIONS.map((field) => {
                            const active = (q.fieldsOverride || []).includes(field.key);
                            return (
                              <button
                                key={field.key}
                                type="button"
                                disabled={isValidatingBatch}
                                onClick={() => handleToggleOverrideField(q, field.key)}
                                className={`px-2 py-1 rounded border text-xs transition-colors whitespace-nowrap ${
                                  active
                                    ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8] font-medium'
                                    : 'bg-white border-[#CBD5E1] text-[#64748B] hover:text-[#0F172A]'
                                }`}
                              >
                                {field.label}
                              </button>
                            );
                          })}
                          {hasOverride && (
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateQuestion(q.id, { fieldsOverride: undefined })
                              }
                              className="text-[#64748B] hover:text-[#0F172A] underline ml-1"
                            >
                              {pick('Voltar ao padrão', 'Use default')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
            </>
          )}
          </div>
        )}
      </section>

      {/* Single-elevation 4-Column KPI Strip */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">{pick('Artigos Validados', 'Validated Articles')}</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {stats.validated}
            <span className="text-sm font-normal text-[#64748B]"> / {stats.total}</span>
            {stats.outdated > 0 && (
              <span className="text-xs font-medium text-[#B45309] ml-2">
                · {stats.outdated} {pick('desat.', 'outdated')}
              </span>
            )}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Coerência Aprovada', 'Scientifically Coherent')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
            {stats.coherentCount}
            <span className="text-xs font-normal text-[#64748B] ml-1.5">
              · {stats.allYes} {pick('todas Sim', 'all Yes')}
            </span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Score Médio do Projeto', 'Average Paper Score')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#1D4ED8]">
            {stats.avgScore !== null ? stats.avgScore : '—'}
            {stats.avgScore !== null && (
              <span className="text-sm font-normal text-[#64748B]"> / 100</span>
            )}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Amostragem Verificada', 'Verified Sample')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {stats.verified}
            <span className="text-sm font-normal text-[#64748B]"> / {stats.sampled}</span>
            {stats.hasNo > 0 && (
              <span className="text-xs font-normal text-[#B91C1C] ml-2">
                · {stats.hasNo} {pick('com Não', 'with No')}
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Active Validation Batch Progress */}
      {isValidatingBatch && (
        <div className="bg-white border border-[#BFDBFE] rounded-lg px-5 py-3.5 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#1D4ED8] tabular-nums">
                {pick(
                  `Validando perguntas (${validationProgress.done} de ${validationProgress.total}) · ${validationProgress.activeCount} em andamento · Modo:`,
                  `Validating questions (${validationProgress.done} of ${validationProgress.total}) · ${validationProgress.activeCount} active · Mode:`
                )}{' '}
                <span className="font-mono">{validationProgress.effectiveConcurrency}x</span>
              </p>
              <p className="mt-0.5 text-xs text-[#475569] truncate">
                {pick('Último iniciado:', 'Last started:')} {validationProgress.currentTitle}
              </p>
            </div>
            <div className="w-full sm:w-56 h-2 bg-[#E2E8F0] rounded-full overflow-hidden shrink-0">
              <div
                className="h-full bg-[#1D4ED8] transition-all duration-200"
                style={{
                  width: `${
                    validationProgress.total > 0
                      ? Math.round((validationProgress.done / validationProgress.total) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>
          {validationProgress.downgradedToSingle && (
            <div className="flex items-center gap-2 pt-2 border-t border-[#FDE68A] text-xs text-[#92400E]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#B45309]" />
              <span>
                {pick(
                  'Erro de API detectado — validação reduzida automaticamente para 1 artigo por vez.',
                  'API error detected — validation automatically reduced to 1 article at a time.'
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={pick(
                'Buscar artigo, justificativa ou trecho citado...',
                'Search article, justification, or cited excerpt...'
              )}
              className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          {activeQuestions.length > 0 && (
            <div className="inline-flex items-center gap-1.5">
              <select
                aria-label={pick('Filtrar por pergunta específica', 'Filter by specific question')}
                value={questionFilterId}
                onChange={(e) => {
                  setQuestionFilterId(e.target.value);
                  if (e.target.value === 'all') setQuestionVerdictFilter('all');
                }}
                className="h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#334155] focus:outline-none focus:border-[#1D4ED8]"
              >
                <option value="all">{pick('Filtrar por pergunta', 'Filter by question')}</option>
                {activeQuestions.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.code}
                  </option>
                ))}
              </select>

              {questionFilterId !== 'all' && (
                <select
                  aria-label={pick('Veredito da pergunta selecionada', 'Selected question verdict')}
                  value={questionVerdictFilter}
                  onChange={(e) =>
                    setQuestionVerdictFilter(e.target.value as 'all' | ValidationVerdict)
                  }
                  className="h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#334155] focus:outline-none focus:border-[#1D4ED8]"
                >
                  <option value="all">{pick('Qualquer veredito', 'Any verdict')}</option>
                  <option value="yes">{pick('Sim', 'Yes')}</option>
                  <option value="partial">{pick('Parcial', 'Partial')}</option>
                  <option value="no">{pick('Não', 'No')}</option>
                </select>
              )}
            </div>
          )}
          <div className="inline-flex items-center gap-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 text-[#64748B]" />
            <select
              aria-label={pick('Ordenar artigos', 'Sort articles')}
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as ValidatorSort)}
              className="h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#334155] focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="score_desc">{pick('Maior Score', 'Highest Score')}</option>
              <option value="citations_desc">{pick('Mais Citados', 'Most Cited')}</option>
              <option value="row">{pick('Ordem Original (#)', 'Original Order (#)')}</option>
            </select>
          </div>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1 overflow-x-auto">
          {(
            [
              { id: 'all', label: pick(`Todos (${stats.total})`, `All (${stats.total})`) },
              {
                id: 'coherent',
                label: pick(
                  `Coerentes (${stats.coherentCount})`,
                  `Coherent (${stats.coherentCount})`
                ),
              },
              {
                id: 'all_yes',
                label: pick(`Aprovados (${stats.allYes})`, `All Yes (${stats.allYes})`),
              },
              {
                id: 'has_partial',
                label: pick(`Parciais (${stats.hasPartial})`, `Partial (${stats.hasPartial})`),
              },
              {
                id: 'has_no',
                label: pick(`Com Não (${stats.hasNo})`, `With No (${stats.hasNo})`),
              },
              {
                id: 'sample',
                label: pick(`Amostra (${stats.sampled})`, `Sample (${stats.sampled})`),
              },
              ...(stats.outdated > 0
                ? [
                    {
                      id: 'outdated' as OutcomeFilter,
                      label: pick(
                        `Desatualizados (${stats.outdated})`,
                        `Outdated (${stats.outdated})`
                      ),
                    },
                  ]
                : []),
              {
                id: 'unvalidated',
                label: pick(`Pendentes (${stats.unvalidated})`, `Pending (${stats.unvalidated})`),
              },
            ] as Array<{ id: OutcomeFilter; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setOutcomeFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                outcomeFilter === tab.id
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Validation Matrix Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs font-medium text-[#475569]">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    aria-label={pick(
                      'Selecionar todos os artigos visíveis',
                      'Select all visible articles'
                    )}
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                </th>
                <th className="py-3 px-2 w-12 font-mono">#</th>
                <th className="py-3 px-3 min-w-[260px]">
                  {pick('Artigo e Seções Disponíveis', 'Article & Available Sections')}
                </th>
                <th className="py-3 px-3 whitespace-nowrap">{pick('Score', 'Score')}</th>
                <th className="py-3 px-3 min-w-[170px] max-w-[220px]">
                  {pick('Coerência Científica', 'Scientific Coherence')}
                </th>
                {activeQuestions.map((q) => (
                  <th
                    key={q.id}
                    className="py-3 px-3 min-w-[165px] max-w-[240px]"
                    title={q.text}
                  >
                    <span className="font-mono font-semibold text-[#0F172A]">{q.code}</span>
                    <span className="block text-[11px] font-normal text-[#64748B] truncate max-w-[200px]">
                      {q.text}
                    </span>
                  </th>
                ))}
                <th className="py-3 px-3 whitespace-nowrap">
                  {pick('Amostra', 'Sample')}
                </th>
                <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                  {pick('Ações', 'Actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-xs">
              {filteredArticles.length === 0 ? (
                <tr>
                  <td
                    colSpan={7 + activeQuestions.length}
                    className="py-10 px-4 text-center text-[#64748B]"
                  >
                    {pick(
                      'Nenhum artigo corresponde aos filtros atuais.',
                      'No articles match the current filters.'
                    )}
                  </td>
                </tr>
              ) : (
                filteredArticles.map((article) => {
                  const val = article.questionValidation;
                  const isValidatingRow =
                    val?.status === 'validating' || article.scrapeStatus === 'uploading_pdf';
                  const isOutdated =
                    val?.status === 'completed' && val.questionsSignature !== currentSignature;
                  const availFields = getAvailableArticleFields(article);
                  const missingFullText =
                    !article.rawDownloaded &&
                    !article.conclusionText.trim() &&
                    !(article.methodologyText || '').trim();

                  return (
                    <tr
                      key={article.id}
                      className="hover:bg-[#F8FAFC] transition-colors align-top"
                    >
                      <td className="py-3 pl-4 pr-2">
                        <input
                          type="checkbox"
                          aria-label={pick(
                            `Selecionar ${article.title}`,
                            `Select ${article.title}`
                          )}
                          checked={selectedIds.has(article.id)}
                          onChange={() => toggleRow(article.id)}
                          className="mt-0.5 rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                        />
                      </td>
                      <td className="py-3 px-2 font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                        {article.rowIndex}
                      </td>
                      <td className="py-3 px-3 max-w-md">
                        <button
                          type="button"
                          onClick={() => onSelectArticle(article.id)}
                          className="text-left font-medium text-sm text-[#0F172A] hover:text-[#1D4ED8] transition-colors leading-snug"
                        >
                          {article.title}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#64748B]">
                          {article.year && (
                            <>
                              <span className="font-mono tabular-nums">{article.year}</span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span>
                            {pick('Disponível:', 'Available:')}{' '}
                            {[
                              ...(article.rawDownloaded ? [pick('PDF/.MD', 'PDF/.MD')] : []),
                              ...availFields.map((f) => INVARIANT_SECTION_LABELS[f]),
                            ].join(', ') || pick('Sem texto', 'No text')}
                          </span>
                          {missingFullText && onGoToDownload && (
                            <>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                onClick={onGoToDownload}
                                className="text-[#1D4ED8] hover:underline font-medium"
                              >
                                {pick('Baixar PDF na Etapa 2', 'Download PDF in Stage 2')}
                              </button>
                            </>
                          )}
                        </div>
                        {isValidatingRow && (
                          <p className="mt-1 text-xs font-medium text-[#1D4ED8]">
                            {pick('Validando artigo com IA...', 'Validating article with AI...')}
                          </p>
                        )}
                        {isOutdated && !isValidatingRow && (
                          <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-[#B45309] font-medium">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            {pick(
                              'Perguntas ou seções alteradas — revalidar recomendado',
                              'Questions or sections changed — revalidation recommended'
                            )}
                          </p>
                        )}
                        {val?.status === 'error' && val.errorNote && (
                          <p className="mt-1 text-xs text-[#B91C1C] line-clamp-2">
                            {val.errorNote}
                          </p>
                        )}
                      </td>

                      {/* Composite Paper Score & Citations */}
                      <td className="py-3 px-3 whitespace-nowrap">
                        {article.scoreBreakdown ? (
                          <button
                            type="button"
                            onClick={() => onSelectArticle(article.id)}
                            className="text-left"
                          >
                            <span
                              className={`font-mono text-sm font-semibold tabular-nums ${
                                article.scoreBreakdown.totalScore >= 75
                                  ? 'text-[#15803D]'
                                  : article.scoreBreakdown.totalScore >= 45
                                  ? 'text-[#B45309]'
                                  : 'text-[#B91C1C]'
                              }`}
                            >
                              {article.scoreBreakdown.totalScore}
                            </span>
                            <span className="text-[11px] text-[#64748B]">/100</span>
                            <span className="block text-[11px] font-mono tabular-nums text-[#64748B]">
                              {typeof article.citationCount === 'number'
                                ? `${article.citationCount} cit.`
                                : 'cit. —'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                            {typeof article.citationCount === 'number'
                              ? `${article.citationCount} cit.`
                              : '—'}
                          </span>
                        )}
                      </td>

                      {/* Scientific Coherence Cell */}
                      <td className="py-3 px-3 max-w-[220px]">
                        {val?.coherence ? (
                          <button
                            type="button"
                            onClick={() => onSelectArticle(article.id)}
                            className="text-left group space-y-1 w-full"
                          >
                            <span
                              className={`text-xs font-semibold ${
                                val.coherence.overallStatus === 'coherent'
                                  ? 'text-[#15803D]'
                                  : val.coherence.overallStatus === 'partial'
                                  ? 'text-[#B45309]'
                                  : 'text-[#B91C1C]'
                              }`}
                            >
                              {formatCoherenceStatusLabel(val.coherence.overallStatus, lang)}
                            </span>
                            <p className="text-[11px] text-[#475569] line-clamp-2 group-hover:text-[#0F172A] leading-relaxed">
                              {val.coherence.overallSummary}
                            </p>
                          </button>
                        ) : (
                          <span className="text-[#94A3B8]">{isValidatingRow ? '...' : '—'}</span>
                        )}
                      </td>

                      {activeQuestions.map((q) => {
                        const ans = val?.answers?.find((a) => a.questionId === q.id);
                        if (!ans) {
                          return (
                            <td key={q.id} className="py-3 px-3 text-[#94A3B8]">
                              {isValidatingRow ? '...' : '—'}
                            </td>
                          );
                        }
                        const style = VERDICT_STYLE[ans.verdict];
                        const Icon = style.icon;
                        return (
                          <td key={q.id} className="py-3 px-3 max-w-[240px]">
                            <button
                              type="button"
                              onClick={() => onSelectArticle(article.id)}
                              className="text-left group space-y-1 w-full"
                            >
                              <div className="flex items-center gap-1.5">
                                <Icon className={`w-3.5 h-3.5 shrink-0 ${style.className}`} />
                                <span className={style.className}>
                                  {formatVerdictLabel(ans.verdict, lang)}
                                </span>
                                {ans.evidenceSection && ans.evidenceSection !== 'none' && (
                                  <span className="text-[11px] text-[#64748B] truncate">
                                    · {formatEvidenceSectionLabel(ans.evidenceSection, lang)}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-[#475569] line-clamp-2 group-hover:text-[#0F172A] leading-relaxed">
                                {ans.justification}
                              </p>
                            </button>
                          </td>
                        );
                      })}

                      {/* Sample & Manual Verification Cell */}
                      <td className="py-3 px-3 whitespace-nowrap">
                        {article.manuallyVerified ? (
                          <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                            <Check className="w-3.5 h-3.5" />
                            {pick('Verificado', 'Verified')}
                          </span>
                        ) : article.inSample ? (
                          <span className="text-[#1D4ED8] font-medium">
                            {pick('Na amostra', 'In sample')}
                          </span>
                        ) : (
                          <span className="text-[#94A3B8]">—</span>
                        )}
                      </td>

                      <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {article.rawDownloaded && onOpenRawViewer && (
                            <button
                              type="button"
                              onClick={() => onOpenRawViewer(article)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0"
                            >
                              <Eye className="w-3.5 h-3.5 text-[#1D4ED8]" />
                              {pick('Ver PDF/.MD', 'View PDF/.MD')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectArticle(article.id)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded hover:bg-white transition-colors whitespace-nowrap shrink-0"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#64748B]" />
                            {pick('Inspecionar', 'Inspect')}
                          </button>
                          <button
                            type="button"
                            disabled={
                              isValidatingRow ||
                              isValidatingBatch ||
                              (activeQuestions.length === 0 && activeCriteria.length === 0)
                            }
                            onClick={() => onValidateSingle(article)}
                            title={pick('Validar este artigo agora', 'Validate this article now')}
                            aria-label={pick('Validar este artigo agora', 'Validate this article now')}
                            className="p-1.5 text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE] disabled:opacity-40 transition-colors shrink-0"
                          >
                            {isValidatingRow ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ClipboardCheck className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
