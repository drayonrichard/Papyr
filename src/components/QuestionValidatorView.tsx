import React, { useMemo, useRef, useState } from 'react';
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
  Upload,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  ArticleRecord,
  BatchConcurrency,
  GeminiModelId,
  ValidationFieldKey,
  ValidationQuestion,
  ValidationVerdict,
} from '../types';
import {
  computeValidationSignature,
  createDefaultValidationQuestions,
  getEffectiveQuestionFields,
  VALIDATION_FIELD_OPTIONS,
} from '../data/validationDefaults';
import {
  formatEvidenceSectionLabel,
  formatVerdictLabel,
  INVARIANT_SECTION_LABELS,
  useI18n,
} from '../i18n/I18nContext';

interface QuestionValidatorViewProps {
  articles: ArticleRecord[];
  sourceLabel: string;
  selectedModel: GeminiModelId;
  allowModelFallback: boolean;
  batchConcurrency: BatchConcurrency;
  onChangeModel: (model: GeminiModelId) => void;
  onChangeAllowFallback: (allow: boolean) => void;
  onChangeBatchConcurrency: (concurrency: BatchConcurrency) => void;
  questions: ValidationQuestion[];
  defaultFields: ValidationFieldKey[];
  autoScrape: boolean;
  onChangeQuestions: (next: ValidationQuestion[]) => void;
  onChangeDefaultFields: (next: ValidationFieldKey[]) => void;
  onChangeAutoScrape: (next: boolean) => void;
  isValidatingBatch: boolean;
  validationProgress: {
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
    downgradedToSingle: boolean;
    effectiveConcurrency: BatchConcurrency;
  };
  manualPdfStatus: {
    active: number;
    queued: number;
    downgradedToSingle: boolean;
  };
  onStartValidationBatch: (ids: string[]) => void;
  onStopValidationBatch: () => void;
  onValidateSingle: (article: ArticleRecord) => void;
  onUploadManualPdf: (article: ArticleRecord, file: File) => void;
  onSelectArticle: (id: string) => void;
}

type OutcomeFilter = 'all' | 'all_yes' | 'has_partial' | 'has_no' | 'outdated' | 'unvalidated';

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
  if ((article.resumeText || article.analysis?.summary || '').trim()) fields.push('resume');
  if (article.conclusionText.trim()) fields.push('conclusion');
  if ((article.methodologyText || '').trim()) fields.push('methodology');
  return fields;
}

export const QuestionValidatorView: React.FC<QuestionValidatorViewProps> = ({
  articles,
  sourceLabel,
  selectedModel,
  allowModelFallback,
  batchConcurrency,
  onChangeModel,
  onChangeAllowFallback,
  onChangeBatchConcurrency,
  questions,
  defaultFields,
  autoScrape,
  onChangeQuestions,
  onChangeDefaultFields,
  onChangeAutoScrape,
  isValidatingBatch,
  validationProgress,
  manualPdfStatus,
  onStartValidationBatch,
  onStopValidationBatch,
  onValidateSingle,
  onUploadManualPdf,
  onSelectArticle,
}) => {
  const { lang, pick } = useI18n();
  const [configExpanded, setConfigExpanded] = useState(true);
  const [expandedOverrideIds, setExpandedOverrideIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [questionFilterId, setQuestionFilterId] = useState<string>('all');
  const [questionVerdictFilter, setQuestionVerdictFilter] = useState<'all' | ValidationVerdict>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const rowPdfInputRef = useRef<HTMLInputElement>(null);
  const pdfTargetArticleRef = useRef<ArticleRecord | null>(null);

  const activeQuestions = useMemo(
    () => questions.filter((q) => q.enabled && q.text.trim().length > 0),
    [questions]
  );

  const currentSignature = useMemo(
    () => computeValidationSignature(questions, defaultFields),
    [questions, defaultFields]
  );

  const handleTriggerRowPdf = (article: ArticleRecord) => {
    pdfTargetArticleRef.current = article;
    rowPdfInputRef.current?.click();
  };

  const handleRowPdfSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = pdfTargetArticleRef.current;
    e.target.value = '';
    pdfTargetArticleRef.current = null;
    if (file && target) {
      onUploadManualPdf(target, file);
    }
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
    let allYes = 0;
    let hasPartial = 0;
    let hasNo = 0;
    let outdated = 0;
    let unvalidated = 0;
    let errors = 0;

    for (const a of articles) {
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
      allYes,
      hasPartial,
      hasNo,
      outdated,
      unvalidated,
      errors,
    };
  }, [articles, currentSignature]);

  const filteredArticles = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    return articles.filter((a) => {
      const v = a.questionValidation;
      const isCompleted = v?.status === 'completed';
      const answers = v?.answers || [];
      const isOutdated = isCompleted && v.questionsSignature !== currentSignature;

      if (outcomeFilter === 'all_yes') {
        if (!isCompleted || answers.length === 0 || !answers.every((ans) => ans.verdict === 'yes')) {
          return false;
        }
      } else if (outcomeFilter === 'has_partial') {
        if (!isCompleted || !answers.some((ans) => ans.verdict === 'partial')) return false;
      } else if (outcomeFilter === 'has_no') {
        if (!isCompleted || !answers.some((ans) => ans.verdict === 'no')) return false;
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
        answers.some(
          (ans) =>
            ans.justification.toLowerCase().includes(qLower) ||
            ans.evidenceQuote.toLowerCase().includes(qLower)
        )
      );
    });
  }, [articles, outcomeFilter, questionFilterId, questionVerdictFilter, search, currentSignature]);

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
    if (activeQuestions.length === 0) return;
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

  const needsFullTextSelection = useMemo(() => {
    const checkList = (fields: ValidationFieldKey[]) =>
      fields.length === 0 ||
      fields.includes('resume') ||
      fields.includes('conclusion') ||
      fields.includes('methodology');
    if (checkList(defaultFields)) return true;
    return activeQuestions.some((q) => checkList(getEffectiveQuestionFields(q, defaultFields)));
  }, [defaultFields, activeQuestions]);

  const pendingOrOutdatedCount = stats.unvalidated + stats.outdated;

  return (
    <div className="space-y-5">
      {/* Shared hidden file picker for instant per-row PDF upload */}
      <input
        ref={rowPdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={handleRowPdfSelected}
      />

      {/* Header + Primary Validation Actions */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Validador Genérico de Perguntas', 'Generic Question Validator')}
          </h1>
          <p className="mt-1 text-xs text-[#475569]">
            {pick('Origem:', 'Source:')}{' '}
            <span className="font-medium text-[#0F172A]">{sourceLabel}</span> ·{' '}
            {pick(
              'Avalia artigos importados sob perguntas customizadas em inglês (Sim / Parcial / Não + justificativa + trecho citado) sem alterar a Tétrade e Tabela',
              'Evaluates imported articles against custom research questions in English (Yes / Partial / No + justification + cited excerpt) independently of the Tetrad & Table'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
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
              disabled={activeQuestions.length === 0 || articles.length === 0}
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

          <button
            type="button"
            onClick={() => setConfigExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#475569]" />
            {configExpanded
              ? pick('Recolher Perguntas', 'Hide Questions')
              : pick(
                  `Configurar Perguntas (${activeQuestions.length})`,
                  `Configure Questions (${activeQuestions.length})`
                )}
            {configExpanded ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#64748B]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
            )}
          </button>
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
              <option value="gemini-4-hydrogen">
                {pick(
                  'Gemini 4 Hydrogen — Padrão (mais profundo)',
                  'Gemini 4 Hydrogen — Default (deeper analysis)'
                )}
              </option>
              <option value="gemini-3.1-flash-lite">
                {pick(
                  'Gemini 3.1 Flash Lite — Rápido (alta disponibilidade contra 503)',
                  'Gemini 3.1 Flash Lite — Fast (high availability against 503)'
                )}
              </option>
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

      {/* Collapsible Question Builder & 0..6 Section Scope Selector */}
      {configExpanded && (
        <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
          {/* Section Scope Picker (0 or many of Title, Abstract, Keywords, Resume, Conclusion, Methodology — ALWAYS IN ENGLISH) */}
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

            {needsFullTextSelection && (
              <label className="inline-flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none pt-1">
                <input
                  type="checkbox"
                  checked={autoScrape}
                  disabled={isValidatingBatch}
                  onChange={(e) => onChangeAutoScrape(e.target.checked)}
                  className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                <span>
                  {pick(
                    'Raspar automaticamente artigos ainda pendentes para obter ',
                    'Automatically scrape pending articles to extract '
                  )}
                  <strong className="font-medium text-[#0F172A]">
                    Resume, Conclusion &amp; Methodology
                  </strong>
                  {pick(' antes de validar', ' before validating')}
                </span>
              </label>
            )}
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
        </section>
      )}

      {/* Single-elevation 4-Column KPI Strip */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">{pick('Artigos Validados', 'Validated Articles')}</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {stats.validated}
            <span className="text-sm font-normal text-[#64748B]"> / {stats.total}</span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Aprovados em Todas (Sim)', 'Passed All (Yes)')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
            {stats.allYes}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Com Resposta Parcial', 'With Partial Answer')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#B45309]">
            {stats.hasPartial}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Com Não / Desatualizados', 'With No / Outdated')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#B91C1C]">
            {stats.hasNo}
            {stats.outdated > 0 && (
              <span className="text-xs font-medium text-[#B45309] ml-2">
                · {stats.outdated} {pick('desat.', 'outdated')}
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

      {/* Background Manual PDF Queue Status Bar */}
      {(manualPdfStatus.active > 0 || manualPdfStatus.queued > 0) && (
        <div className="bg-white border border-[#BFDBFE] rounded-lg px-5 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium text-[#1D4ED8] tabular-nums">
            {pick(
              `PDFs manuais em segundo plano · ${manualPdfStatus.active} em andamento${
                manualPdfStatus.queued > 0 ? ` · ${manualPdfStatus.queued} na fila` : ''
              }`,
              `Manual PDFs in background · ${manualPdfStatus.active} processing${
                manualPdfStatus.queued > 0 ? ` · ${manualPdfStatus.queued} queued` : ''
              }`
            )}
          </p>
          <p className="text-[#475569]">
            {pick(
              'Extraindo Conclusion, Methodology e Resume em segundo plano',
              'Extracting Conclusion, Methodology, and Resume in the background'
            )}
          </p>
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
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1 overflow-x-auto">
          {(
            [
              { id: 'all', label: pick(`Todos (${stats.total})`, `All (${stats.total})`) },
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
                <th className="py-3 px-3 min-w-[280px]">
                  {pick('Artigo e Seções Disponíveis', 'Article & Available Sections')}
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
                <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                  {pick('Ações', 'Actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-xs">
              {filteredArticles.length === 0 ? (
                <tr>
                  <td
                    colSpan={4 + activeQuestions.length}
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
                    !article.conclusionText.trim() && !(article.methodologyText || '').trim();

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
                            {availFields.length > 0
                              ? availFields.map((f) => INVARIANT_SECTION_LABELS[f]).join(', ')
                              : pick('Sem texto', 'No text')}
                          </span>
                        </div>
                        {isValidatingRow && (
                          <p className="mt-1 text-xs font-medium text-[#1D4ED8]">
                            {article.scrapeStatus === 'uploading_pdf'
                              ? pick('Extraindo seções do PDF...', 'Extracting sections from PDF...')
                              : pick('Validando perguntas com IA...', 'Validating questions with AI...')}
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

                      <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {(article.scrapeStatus === 'paywall' || missingFullText) && (
                            <button
                              type="button"
                              onClick={() => handleTriggerRowPdf(article)}
                              title={pick(
                                'Enviar PDF local para extrair Resume, Methodology e Conclusion',
                                'Upload a local PDF to extract Resume, Methodology, and Conclusion'
                              )}
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE] transition-colors whitespace-nowrap shrink-0"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              PDF
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectArticle(article.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded hover:bg-white transition-colors whitespace-nowrap shrink-0"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#64748B]" />
                            {pick('Evidências', 'Evidence')}
                          </button>
                          <button
                            type="button"
                            disabled={isValidatingRow || isValidatingBatch || activeQuestions.length === 0}
                            onClick={() => onValidateSingle(article)}
                            title={pick('Validar este artigo agora', 'Validate this article now')}
                            className="p-1.5 text-[#475569] border border-[#CBD5E1] rounded hover:bg-white hover:text-[#1D4ED8] disabled:opacity-40 transition-colors shrink-0"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${isValidatingRow ? 'animate-spin' : ''}`}
                            />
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
