import React, { useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  Search,
  Shuffle,
  Sparkles,
  FileSpreadsheet,
  RefreshCw,
  Eye,
  Check,
  RotateCcw,
  AlertTriangle,
  Upload,
} from 'lucide-react';
import type {
  ArticleRecord,
  BatchConcurrency,
  DiscussionScope,
  GeminiModelId,
  ValidationFieldKey,
  ValidationQuestion,
} from '../types';
import { QuestionValidatorView } from './QuestionValidatorView';
import {
  formatContentSourceLabel,
  formatScopeLabel,
  formatScrapeStatusLabel,
  useI18n,
} from '../i18n/I18nContext';

export type ArticlesSubTab = 'conclusions' | 'validator';

interface ArticlesViewProps {
  activeSubTab: ArticlesSubTab;
  onChangeSubTab: (tab: ArticlesSubTab) => void;
  articles: ArticleRecord[];
  sourceLabel: string;
  selectedModel: GeminiModelId;
  allowModelFallback: boolean;
  batchConcurrency: BatchConcurrency;
  onChangeModel: (model: GeminiModelId) => void;
  onChangeAllowFallback: (allow: boolean) => void;
  onChangeBatchConcurrency: (concurrency: BatchConcurrency) => void;
  isBatchRunning: boolean;
  batchProgress: {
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
  isSynthesizing: boolean;
  onStartBatch: (ids: string[]) => void;
  onStopBatch: () => void;
  onSelectArticle: (id: string) => void;
  onScrapeSingle: (article: ArticleRecord) => void;
  onUploadManualPdf: (article: ArticleRecord, file: File) => void;
  onGenerateSample: (percentage: number) => void;
  onRunSynthesis: () => void;
  onGoToImport: () => void;
  // Generic Question Validator props
  validationQuestions: ValidationQuestion[];
  validationDefaultFields: ValidationFieldKey[];
  validationAutoScrape: boolean;
  onChangeValidationQuestions: (next: ValidationQuestion[]) => void;
  onChangeValidationDefaultFields: (next: ValidationFieldKey[]) => void;
  onChangeValidationAutoScrape: (next: boolean) => void;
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
}

type StatusFilter = 'all' | 'completed' | 'paywall' | 'error' | 'pending' | 'sample';
type ScopeFilter = 'all' | DiscussionScope;

const STATUS_COLOR: Record<ArticleRecord['scrapeStatus'], string> = {
  pending: 'text-[#64748B]',
  uploading_pdf: 'text-[#1D4ED8] font-medium',
  scraping: 'text-[#1D4ED8] font-medium',
  analyzing: 'text-[#1D4ED8] font-medium',
  completed: 'text-[#15803D] font-medium',
  paywall: 'text-[#B45309] font-medium',
  error: 'text-[#B91C1C] font-medium',
};

export const ArticlesView: React.FC<ArticlesViewProps> = ({
  activeSubTab,
  onChangeSubTab,
  articles,
  sourceLabel,
  selectedModel,
  allowModelFallback,
  batchConcurrency,
  onChangeModel,
  onChangeAllowFallback,
  onChangeBatchConcurrency,
  isBatchRunning,
  batchProgress,
  manualPdfStatus,
  isSynthesizing,
  onStartBatch,
  onStopBatch,
  onSelectArticle,
  onScrapeSingle,
  onUploadManualPdf,
  onGenerateSample,
  onRunSynthesis,
  onGoToImport,
  validationQuestions,
  validationDefaultFields,
  validationAutoScrape,
  onChangeValidationQuestions,
  onChangeValidationDefaultFields,
  onChangeValidationAutoScrape,
  isValidatingBatch,
  validationProgress,
  onStartValidationBatch,
  onStopValidationBatch,
  onValidateSingle,
}) => {
  const { lang, pick } = useI18n();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const rowPdfInputRef = useRef<HTMLInputElement>(null);
  const pdfTargetArticleRef = useRef<ArticleRecord | null>(null);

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

  const stats = useMemo(() => {
    const completed = articles.filter((a) => a.scrapeStatus === 'completed').length;
    const paywall = articles.filter((a) => a.scrapeStatus === 'paywall').length;
    const errors = articles.filter((a) => a.scrapeStatus === 'error').length;
    const pending = articles.filter(
      (a) => a.scrapeStatus === 'pending' || a.scrapeStatus === 'error'
    ).length;
    const sampled = articles.filter((a) => a.inSample).length;
    const verified = articles.filter((a) => a.manuallyVerified).length;
    const classified = articles.filter((a) => Boolean(a.analysis?.classification)).length;
    return {
      total: articles.length,
      completed,
      paywall,
      errors,
      pending,
      sampled,
      verified,
      classified,
    };
  }, [articles]);

  const filteredArticles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return articles.filter((a) => {
      if (filter === 'completed' && a.scrapeStatus !== 'completed') return false;
      if (filter === 'paywall' && a.scrapeStatus !== 'paywall') return false;
      if (filter === 'error' && a.scrapeStatus !== 'error') return false;
      if (filter === 'pending' && a.scrapeStatus !== 'pending' && a.scrapeStatus !== 'error') {
        return false;
      }
      if (filter === 'sample' && !a.inSample) return false;

      if (scopeFilter !== 'all') {
        if (a.analysis?.classification?.discussionScope !== scopeFilter) return false;
      }

      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.authors.toLowerCase().includes(q) ||
        a.doi.toLowerCase().includes(q) ||
        a.venue.toLowerCase().includes(q) ||
        (a.analysis?.summary || '').toLowerCase().includes(q) ||
        (a.analysis?.classification?.q1Justification || '').toLowerCase().includes(q) ||
        (a.analysis?.classification?.q2Justification || '').toLowerCase().includes(q)
      );
    });
  }, [articles, filter, scopeFilter, search]);

  if (articles.length === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-6 py-16 text-center max-w-2xl mx-auto mt-8">
        <FileSpreadsheet className="w-8 h-8 text-[#64748B] mx-auto" />
        <h2 className="mt-4 text-lg font-semibold text-[#0F172A]">
          {pick('Nenhum artigo carregado ainda', 'No articles loaded yet')}
        </h2>
        <p className="mt-1.5 text-sm text-[#475569] max-w-md mx-auto">
          {pick(
            'Conecte sua planilha do Google Sheets ou importe um CSV da IEEE/ACM para iniciar a raspagem automática das conclusões.',
            'Connect your Google Sheets spreadsheet or import a CSV from IEEE/ACM to start extracting and analyzing conclusions.'
          )}
        </p>
        <button
          type="button"
          onClick={onGoToImport}
          className="mt-6 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
        >
          {pick('Ir para Importar Planilha', 'Go to Import Spreadsheet')}
        </button>
      </div>
    );
  }

  const allVisibleSelected =
    filteredArticles.length > 0 && filteredArticles.every((a) => selectedIds.has(a.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const next = new Set(selectedIds);
      filteredArticles.forEach((a) => next.delete(a.id));
      setSelectedIds(next);
    } else {
      const next = new Set(selectedIds);
      filteredArticles.forEach((a) => next.add(a.id));
      setSelectedIds(next);
    }
  };

  const toggleRow = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const handleBatchClick = () => {
    if (selectedIds.size > 0) {
      onStartBatch(Array.from(selectedIds));
      return;
    }
    const pendingIds = articles
      .filter((a) => a.scrapeStatus === 'pending' || a.scrapeStatus === 'error')
      .map((a) => a.id);
    onStartBatch(pendingIds.length > 0 ? pendingIds : articles.map((a) => a.id));
  };

  const handleRetryErrorsClick = () => {
    const errorIds = articles.filter((a) => a.scrapeStatus === 'error').map((a) => a.id);
    if (errorIds.length > 0) {
      onStartBatch(errorIds);
    }
  };

  const validatedCount = articles.filter((a) => a.questionValidation?.status === 'completed').length;
  const activeQuestionsCount = validationQuestions.filter(
    (q) => q.enabled && q.text.trim().length > 0
  ).length;

  const subTabBar = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3">
      <div
        role="tablist"
        aria-label={pick('Modos de análise dos artigos', 'Article analysis modes')}
        className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'conclusions'}
          onClick={() => onChangeSubTab('conclusions')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
            activeSubTab === 'conclusions'
              ? 'bg-white text-[#0F172A] shadow-xs'
              : 'text-[#475569] hover:text-[#0F172A]'
          }`}
        >
          {pick('Conclusões (Tétrade e Tabela)', 'Conclusions (Tetrad & Table)')} ·{' '}
          {stats.completed}/{stats.total}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'validator'}
          onClick={() => onChangeSubTab('validator')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
            activeSubTab === 'validator'
              ? 'bg-white text-[#1D4ED8] shadow-xs'
              : 'text-[#475569] hover:text-[#0F172A]'
          }`}
        >
          {pick('Validador de Perguntas', 'Question Validator')} ({activeQuestionsCount}Q) ·{' '}
          {validatedCount}/{stats.total}
        </button>
      </div>
    </div>
  );

  if (activeSubTab === 'validator') {
    return (
      <div className="space-y-5">
        {subTabBar}
        <QuestionValidatorView
          articles={articles}
          sourceLabel={sourceLabel}
          selectedModel={selectedModel}
          allowModelFallback={allowModelFallback}
          batchConcurrency={batchConcurrency}
          onChangeModel={onChangeModel}
          onChangeAllowFallback={onChangeAllowFallback}
          onChangeBatchConcurrency={onChangeBatchConcurrency}
          questions={validationQuestions}
          defaultFields={validationDefaultFields}
          autoScrape={validationAutoScrape}
          onChangeQuestions={onChangeValidationQuestions}
          onChangeDefaultFields={onChangeValidationDefaultFields}
          onChangeAutoScrape={onChangeValidationAutoScrape}
          isValidatingBatch={isValidatingBatch}
          validationProgress={validationProgress}
          manualPdfStatus={manualPdfStatus}
          onStartValidationBatch={onStartValidationBatch}
          onStopValidationBatch={onStopValidationBatch}
          onValidateSingle={onValidateSingle}
          onUploadManualPdf={onUploadManualPdf}
          onSelectArticle={onSelectArticle}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {subTabBar}

      {/* Shared hidden file picker for instant per-row PDF upload */}
      <input
        ref={rowPdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={handleRowPdfSelected}
      />

      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Artigos, Triagem e Conclusões', 'Articles, Screening & Conclusions')}
          </h1>
          <p className="mt-1 text-xs text-[#475569]">
            {pick('Origem:', 'Source:')}{' '}
            <span className="font-medium text-[#0F172A]">{sourceLabel}</span> ·{' '}
            {pick(
              'Análise direta em inglês acadêmico (Triagem 1º PDF + Sinais da Tétrade e Tabela A1–A10)',
              'Direct academic English analysis (1st PDF Screening + Tetrad & Table A1–A10 signals)'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isBatchRunning ? (
            <button
              type="button"
              onClick={onStopBatch}
              className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5" />
              {pick('Pausar Fila', 'Pause Queue')} ({batchProgress.done}/{batchProgress.total})
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleBatchClick}
                className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {selectedIds.size > 0
                  ? pick(
                      `Analisar Selecionados (${selectedIds.size})`,
                      `Analyze Selected (${selectedIds.size})`
                    )
                  : stats.pending > 0
                  ? pick(
                      `Processar Pendentes (${stats.pending})`,
                      `Process Pending (${stats.pending})`
                    )
                  : pick('Reprocessar Todos', 'Reprocess All')}
              </button>

              {stats.errors > 0 && (
                <button
                  type="button"
                  onClick={handleRetryErrorsClick}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-md hover:bg-[#FEE2E2] transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {pick(`Reprocessar Erros (${stats.errors})`, `Retry Errors (${stats.errors})`)}
                </button>
              )}
            </>
          )}

          <button
            type="button"
            disabled={isBatchRunning || stats.completed === 0}
            onClick={() => onGenerateSample(20)}
            className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Shuffle className="w-3.5 h-3.5 text-[#475569]" />
            {pick('Sortear Amostra (20%)', 'Draw Sample (20%)')}
          </button>

          <button
            type="button"
            disabled={isBatchRunning || isSynthesizing || stats.completed === 0}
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
        </div>
      </div>

      {/* Model Selector, Adaptive Parallelism & Resilience Control Bar */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 space-y-2.5">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label htmlFor="gemini-model-select" className="font-medium text-[#0F172A] whitespace-nowrap">
              {pick('Modelo de IA:', 'AI Model:')}
            </label>
            <select
              id="gemini-model-select"
              value={selectedModel}
              disabled={isBatchRunning}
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
                aria-label={pick('Paralelismo do lote', 'Batch parallelism')}
                className="inline-flex items-center gap-0.5 rounded-md bg-[#F1F5F9] border border-[#E2E8F0] p-0.5"
              >
                {(
                  [
                    { value: 1 as BatchConcurrency, label: pick('1x (Desativado)', '1x (Off)') },
                    { value: 2 as BatchConcurrency, label: pick('2x (Padrão)', '2x (Default)') },
                    { value: 3 as BatchConcurrency, label: pick('3x (Rápido)', '3x (Fast)') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={isBatchRunning}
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

          <p className="text-xs text-[#64748B] whitespace-nowrap">
            {pick(
              'Reduz para 1x automaticamente se houver erro · Retry (até 4x)',
              'Auto-downgrades to 1x on error · Retry (up to 4x)'
            )}
          </p>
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
              'Alternar para Flash Lite automaticamente se erro 503 persistir após retentativas',
              'Automatically fall back to Flash Lite if HTTP 503 persists after retries'
            )}
          </span>
        </label>
      </div>

      {/* Single-elevation KPI Strip */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">{pick('Total de Artigos', 'Total Articles')}</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {stats.total}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Analisados e Classificados', 'Analyzed & Screened')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
            {stats.completed}
            {stats.classified > 0 && (
              <span className="text-xs font-normal text-[#64748B] ml-1.5">
                ({stats.classified} {pick('triados', 'screened')})
              </span>
            )}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">{pick('Paywall / Erros', 'Paywall / Errors')}</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#B45309]">
            {stats.paywall}
            {stats.errors > 0 && (
              <span className="text-sm font-medium text-[#B91C1C] ml-2">
                · {stats.errors}{' '}
                {pick(
                  `erro${stats.errors > 1 ? 's' : ''}`,
                  `error${stats.errors > 1 ? 's' : ''}`
                )}
              </span>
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
          </p>
        </div>
      </div>

      {/* Active Batch Progress Bar */}
      {isBatchRunning && (
        <div className="bg-white border border-[#BFDBFE] rounded-lg px-5 py-3.5 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#1D4ED8] tabular-nums">
                {pick(
                  `Processando lote (${batchProgress.done} de ${batchProgress.total}) · ${batchProgress.activeCount} em andamento · Modo:`,
                  `Processing batch (${batchProgress.done} of ${batchProgress.total}) · ${batchProgress.activeCount} active · Mode:`
                )}{' '}
                <span className="font-mono">{batchProgress.effectiveConcurrency}x</span> ·{' '}
                {pick('Modelo:', 'Model:')} <span className="font-mono">{selectedModel}</span>
              </p>
              <p className="mt-0.5 text-xs text-[#475569] truncate">
                {pick('Último iniciado:', 'Last started:')} {batchProgress.currentTitle}
              </p>
            </div>
            <div className="w-full sm:w-56 h-2 bg-[#E2E8F0] rounded-full overflow-hidden shrink-0">
              <div
                className="h-full bg-[#1D4ED8] transition-all duration-200"
                style={{
                  width: `${
                    batchProgress.total > 0
                      ? Math.round((batchProgress.done / batchProgress.total) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>

          {batchProgress.downgradedToSingle && (
            <div className="flex items-center gap-2 pt-2 border-t border-[#FDE68A] text-xs text-[#92400E]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#B45309]" />
              <span>
                {pick(
                  'Erro detectado durante o lote — execução reduzida automaticamente para 1 artigo por vez para maior estabilidade.',
                  'API error detected during batch — automatically reduced to 1 article at a time for stability.'
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Background Manual PDF Queue Status Bar */}
      {(manualPdfStatus.active > 0 || manualPdfStatus.queued > 0) && (
        <div className="bg-white border border-[#BFDBFE] rounded-lg px-5 py-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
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
                'Você pode continuar enviando PDFs em outros artigos sem aguardar',
                'You can keep uploading PDFs for other articles without waiting'
              )}
            </p>
          </div>
          {manualPdfStatus.downgradedToSingle && (
            <div className="flex items-center gap-2 pt-2 border-t border-[#FDE68A] text-xs text-[#92400E]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#B45309]" />
              <span>
                {pick(
                  'Erro de API detectado — fila de PDFs manuais ajustada para 1 artigo por vez.',
                  'API error detected — manual PDF queue reduced to 1 article at a time.'
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Search, Classification Selectors & Segmented Status Filter */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={pick(
                  'Filtrar por título, autor, tema ou achado...',
                  'Filter by title, author, topic, or finding...'
                )}
                className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <select
              aria-label={pick('Filtrar por escopo do 1º PDF', 'Filter by 1st PDF scope')}
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as ScopeFilter)}
              className="h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#334155] focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">
                {pick('Triagem 1º PDF: Todos', '1st PDF Screening: All')}
              </option>
              <option value="broader_discussion">Broader Discussion</option>
              <option value="single_task">Single Task</option>
              <option value="out_of_scope">{pick('Fora do Escopo', 'Out of Scope')}</option>
            </select>
          </div>

          <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1 overflow-x-auto">
            {(
              [
                { id: 'all', label: pick(`Todos (${stats.total})`, `All (${stats.total})`) },
                {
                  id: 'completed',
                  label: pick(`Concluídos (${stats.completed})`, `Completed (${stats.completed})`),
                },
                { id: 'paywall', label: `Paywall (${stats.paywall})` },
                ...(stats.errors > 0
                  ? [
                      {
                        id: 'error' as StatusFilter,
                        label: pick(`Erros (${stats.errors})`, `Errors (${stats.errors})`),
                      },
                    ]
                  : []),
                {
                  id: 'pending',
                  label: pick(`Pendentes (${stats.pending})`, `Pending (${stats.pending})`),
                },
                {
                  id: 'sample',
                  label: pick(`Amostra (${stats.sampled})`, `Sample (${stats.sampled})`),
                },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  filter === tab.id
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* High-density Articles Data Table */}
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
                <th className="py-3 px-2 w-14 font-mono">#</th>
                <th className="py-3 px-3">
                  {pick('Artigo e Principais Achados', 'Article & Key Findings')}
                </th>
                <th className="py-3 px-3 whitespace-nowrap">
                  {pick('Triagem (1º PDF)', 'Screening (1st PDF)')}
                </th>
                <th className="py-3 px-3 whitespace-nowrap">{pick('Origem', 'Source')}</th>
                <th className="py-3 px-3 whitespace-nowrap">Status</th>
                <th className="py-3 px-3 whitespace-nowrap">{pick('Amostra', 'Sample')}</th>
                <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                  {pick('Ações', 'Actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-xs">
              {filteredArticles.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 px-4 text-center text-[#64748B]">
                    {pick(
                      'Nenhum artigo corresponde aos filtros atuais.',
                      'No articles match the current filters.'
                    )}
                  </td>
                </tr>
              ) : (
                filteredArticles.map((article) => {
                  const statusClassName = STATUS_COLOR[article.scrapeStatus];
                  const isBusy =
                    article.scrapeStatus === 'uploading_pdf' ||
                    article.scrapeStatus === 'scraping' ||
                    article.scrapeStatus === 'analyzing';
                  const cls = article.analysis?.classification;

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
                      <td className="py-3 px-3 max-w-lg">
                        <button
                          type="button"
                          onClick={() => onSelectArticle(article.id)}
                          className="text-left font-medium text-sm text-[#0F172A] hover:text-[#1D4ED8] transition-colors leading-snug"
                        >
                          {article.title}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B]">
                          {article.authors && (
                            <span className="truncate max-w-[240px]">{article.authors}</span>
                          )}
                          {article.year && (
                            <>
                              {article.authors && <span aria-hidden="true">·</span>}
                              <span className="font-mono tabular-nums">{article.year}</span>
                            </>
                          )}
                          {article.venue && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[200px]">{article.venue}</span>
                            </>
                          )}
                        </div>
                        {article.analysis?.summary && (
                          <p className="mt-1.5 text-xs text-[#334155] line-clamp-2 leading-relaxed">
                            {article.analysis.summary}
                          </p>
                        )}
                        {article.scrapeStatus === 'error' && article.scrapeNote && (
                          <p className="mt-1.5 text-xs text-[#B91C1C] line-clamp-2">
                            {article.scrapeNote}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 max-w-[200px]">
                        {cls ? (
                          <div className="space-y-0.5">
                            <p
                              className={`text-xs font-medium ${
                                cls.discussionScope === 'broader_discussion'
                                  ? 'text-[#1D4ED8]'
                                  : cls.discussionScope === 'out_of_scope'
                                  ? 'text-[#64748B]'
                                  : 'text-[#0F172A]'
                              }`}
                            >
                              {formatScopeLabel(cls.discussionScope, lang)}
                            </p>
                            <div className="text-xs text-[#64748B] tabular-nums">
                              Q1: {cls.q1Pass ? pick('Sim', 'Yes') : pick('Não', 'No')} · Q2:{' '}
                              {cls.q2Pass ? pick('Sim', 'Yes') : pick('Não', 'No')}
                            </div>
                            {article.analysis?.coherenceWarning && (
                              <p
                                className="inline-flex items-center gap-1 text-xs text-[#B45309] font-medium"
                                title={article.analysis.coherenceWarning}
                              >
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                {pick('Revisar coerência', 'Check coherence')}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#94A3B8]">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-[#475569]">
                        {article.contentSource === 'none'
                          ? '—'
                          : formatContentSourceLabel(article.contentSource, lang)}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className={statusClassName}>
                          {formatScrapeStatusLabel(article.scrapeStatus, lang)}
                        </span>
                      </td>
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
                        <div className="inline-flex items-center gap-2">
                          {article.scrapeStatus === 'paywall' && (
                            <button
                              type="button"
                              onClick={() => handleTriggerRowPdf(article)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE] transition-colors whitespace-nowrap shrink-0"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              {pick('Enviar PDF', 'Upload PDF')}
                            </button>
                          )}
                          {article.scrapeStatus === 'error' && (
                            <button
                              type="button"
                              onClick={() => handleTriggerRowPdf(article)}
                              title={pick(
                                'Enviar PDF local para este artigo',
                                'Upload a local PDF for this article'
                              )}
                              className="p-1.5 text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE] transition-colors shrink-0"
                            >
                              <Upload className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectArticle(article.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded hover:bg-white transition-colors whitespace-nowrap shrink-0"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#64748B]" />
                            {pick('Inspecionar', 'Inspect')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || isBatchRunning}
                            onClick={() => onScrapeSingle(article)}
                            title={pick(
                              'Raspar e analisar este artigo',
                              'Scrape and analyze this article'
                            )}
                            className="p-1.5 text-[#475569] border border-[#CBD5E1] rounded hover:bg-white hover:text-[#1D4ED8] disabled:opacity-40 transition-colors shrink-0"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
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
