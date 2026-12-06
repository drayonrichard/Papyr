import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Copy,
  Check,
  FileSpreadsheet,
  FileText,
  Upload,
  ShieldCheck,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import type { ResearchWorkspaceState } from '../types';
import {
  downloadTextFile,
  generateArticlesCsv,
  generateSynthesisMarkdown,
  generateValidationMatrixCsv,
  generateWorkspaceBackupJson,
  parseAndValidateWorkspaceBackup,
  type ParsedBackupResult,
} from '../utils/exporters';
import type { LocalProviderStatus } from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';

interface ExportViewProps {
  state: ResearchWorkspaceState;
  providerStatus: LocalProviderStatus | null;
  localSessionActive: boolean;
  isRenewingSession: boolean;
  onRenewLocalSession: () => Promise<void>;
  onRestoreWorkspace: (workspace: ResearchWorkspaceState) => void;
}

export const ExportView: React.FC<ExportViewProps> = ({
  state,
  providerStatus,
  localSessionActive,
  isRenewingSession,
  onRenewLocalSession,
  onRestoreWorkspace,
}) => {
  const { pick } = useI18n();
  const [copied, setCopied] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<ParsedBackupResult | null>(null);
  const [backupFileName, setBackupFileName] = useState('');
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  const markdownPreview = useMemo(() => generateSynthesisMarkdown(state), [state]);

  const analyzedCount = state.articles.filter((a) => a.analysis).length;
  const verifiedSample = state.articles.filter((a) => a.manuallyVerified).length;
  const sampledCount = state.articles.filter((a) => a.inSample).length;
  const tetradModified = state.tetrad.filter(
    (it) => it.accepted && (it.status === 'new' || it.status === 'updated')
  ).length;
  const tableModified = state.augmentationTable.filter(
    (r) => r.decision === 'accepted' || r.decision === 'edited'
  ).length;

  const validatedQuestionsCount = state.articles.filter(
    (a) => a.questionValidation?.status === 'completed'
  ).length;

  const dateSlug = new Date().toISOString().slice(0, 10);

  const handleDownloadCsv = () => {
    const csv = generateArticlesCsv(state.articles);
    downloadTextFile(csv, `sinteze-sdlc-articles-${dateSlug}.csv`, 'text/csv;charset=utf-8');
  };

  const handleDownloadValidationCsv = () => {
    const csv = generateValidationMatrixCsv(
      state.articles,
      state.validationQuestions || []
    );
    downloadTextFile(
      csv,
      `sinteze-sdlc-question-validator-${dateSlug}.csv`,
      'text/csv;charset=utf-8'
    );
  };

  const handleDownloadMarkdown = () => {
    downloadTextFile(
      markdownPreview,
      `sinteze-sdlc-report-${dateSlug}.md`,
      'text/markdown;charset=utf-8'
    );
  };

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(markdownPreview);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadBackupJson = () => {
    setBackupError(null);
    const json = generateWorkspaceBackupJson(state);
    downloadTextFile(
      json,
      `sinteze-sdlc-session-${dateSlug}.json`,
      'application/json;charset=utf-8'
    );
    setBackupNotice(
      pick(
        'Backup da sessão exportado em JSON (sem chaves ou credenciais).',
        'Session backup exported to JSON (no keys or credentials included).'
      )
    );
  };

  const handleSelectBackupFile = async (file?: File) => {
    if (!file) return;
    setBackupError(null);
    setBackupNotice(null);
    setPendingBackup(null);

    try {
      const text = await file.text();
      const parsed = parseAndValidateWorkspaceBackup(text);
      if (!parsed.ok) {
        setBackupError(parsed.error);
        return;
      }
      setBackupFileName(file.name);
      setPendingBackup(parsed);
    } catch {
      setBackupError(
        pick('Não foi possível ler o arquivo JSON selecionado.', 'Could not read the selected JSON file.')
      );
    } finally {
      if (backupInputRef.current) {
        backupInputRef.current.value = '';
      }
    }
  };

  const handleConfirmRestoreBackup = () => {
    if (!pendingBackup) return;
    onRestoreWorkspace(pendingBackup.workspace);
    setBackupNotice(
      pick(
        `Sessão restaurada de ${backupFileName} (${pendingBackup.stats.totalArticles} artigos).`,
        `Session restored from ${backupFileName} (${pendingBackup.stats.totalArticles} articles).`
      )
    );
    setPendingBackup(null);
    setBackupFileName('');
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
          {pick('Exportar Resultados e Sessão Local', 'Export Results & Local Session')}
        </h1>
        <p className="mt-1 text-sm text-[#475569] max-w-2xl">
          {pick(
            'Baixe as planilhas consolidadas em CSV (protegidas contra injeção de fórmulas), o relatório científico em Markdown ou faça backup e restauração completa da sessão offline em JSON.',
            'Download consolidated CSV spreadsheets (protected against formula injection), the scientific Markdown report, or back up and restore your complete offline session as JSON.'
          )}
        </p>
      </div>

      {/* Summary Readiness Strip */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Artigos Analisados', 'Analyzed Articles')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {analyzedCount}
            <span className="text-sm font-normal text-[#64748B]"> / {state.articles.length}</span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Amostra Verificada', 'Verified Sample')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {verifiedSample}
            <span className="text-sm font-normal text-[#64748B]"> / {sampledCount}</span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Itens Novos/Alterados na Tétrade', 'New/Updated Tetrad Items')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#15803D]">
            {tetradModified}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Linhas Atualizadas na Tabela', 'Updated Table Rows')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#1D4ED8]">
            {tableModified}
          </p>
        </div>
      </div>

      {/* Local Session Backup & AI Provider Boundary */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 text-[#0F172A]">
              <ShieldCheck className="w-5 h-5 text-[#1D4ED8] shrink-0" />
              <h2 className="text-base font-semibold">
                {pick('Sessão Local e Backup Offline (.json)', 'Local Session & Offline Backup (.json)')}
              </h2>
            </div>
            <p className="text-sm text-[#475569] leading-relaxed max-w-2xl">
              {pick(
                'Seus dados de pesquisa ficam salvos apenas neste navegador. O backup em JSON inclui artigos, análises, Tétrade, Tabela A1–A10 e perguntas do validador, sem jamais gravar chaves de API ou tokens.',
                'Your research data stays stored only in this browser. The JSON backup includes articles, analyses, Tetrad, Table A1–A10, and validator questions, never storing API keys or tokens.'
              )}
            </p>
            <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B]">
              <span className="font-medium text-[#334155]">
                {pick('Provedor IA (servidor):', 'AI Provider (server):')}
              </span>
              <span className={providerStatus?.configured ? 'text-[#15803D] font-medium' : 'text-[#B45309] font-medium'}>
                {providerStatus
                  ? providerStatus.configured
                    ? pick('Gemini configurado via .env', 'Gemini configured via .env')
                    : pick('Gemini sem chave configurada no servidor', 'Gemini key not configured on server')
                  : pick('Verificando servidor...', 'Checking server...')}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {localSessionActive
                  ? pick('Sessão local em memória ativa', 'In-memory local session active')
                  : pick('Sessão local aguardando renovação', 'Local session awaiting renewal')}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {pick(
                  'Futuro (#TODO): OpenAI, Anthropic e MCP local',
                  'Planned (#TODO): OpenAI, Anthropic & local MCP'
                )}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleDownloadBackupJson}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              {pick('Exportar Backup (.json)', 'Export Backup (.json)')}
            </button>

            <input
              ref={backupInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => handleSelectBackupFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4 text-[#475569]" />
              {pick('Restaurar Backup (.json)', 'Restore Backup (.json)')}
            </button>

            <button
              type="button"
              onClick={onRenewLocalSession}
              disabled={isRenewingSession}
              className="inline-flex items-center gap-1.5 h-10 px-3.5 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] hover:text-[#0F172A] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRenewingSession ? 'animate-spin' : ''}`} />
              {pick('Renovar Sessão', 'Renew Session')}
            </button>
          </div>
        </div>

        {/* Inline Backup Validation Error */}
        {backupError && (
          <div className="px-6 py-3.5 bg-[#FEF2F2] text-xs text-[#991B1B] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{backupError}</span>
          </div>
        )}

        {/* Inline Backup Notice */}
        {backupNotice && !pendingBackup && (
          <div className="px-6 py-3.5 bg-[#F0FDF4] text-xs text-[#166534] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{backupNotice}</span>
          </div>
        )}

        {/* Explicit Confirmation Bar Before Overwriting Current Session */}
        {pendingBackup && (
          <div className="px-6 py-4 bg-[#FFFBEB] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 text-xs text-[#92400E]">
              <p className="font-semibold text-[#78350F]">
                {pick(
                  `Confirmar restauração de "${backupFileName}"?`,
                  `Confirm restoring "${backupFileName}"?`
                )}
              </p>
              <p className="font-mono tabular-nums">
                {pendingBackup.stats.totalArticles} {pick('artigos', 'articles')} ·{' '}
                {pendingBackup.stats.analyzedArticles} {pick('analisados', 'analyzed')} ·{' '}
                {pendingBackup.stats.validatedArticles} {pick('validados', 'validated')} ·{' '}
                {pendingBackup.stats.questionsCount} {pick('perguntas', 'questions')}
              </p>
              <p>
                {pick(
                  'Esta ação substituirá a sessão atual neste navegador. Exporte um backup antes se quiser manter o estado atual.',
                  'This will replace your current browser session. Export a backup first if you want to keep the current state.'
                )}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleConfirmRestoreBackup}
                className="h-9 px-3.5 text-xs font-medium text-white bg-[#B45309] rounded-md hover:bg-[#92400E] transition-colors whitespace-nowrap"
              >
                {pick('Confirmar Restauração', 'Confirm Restore')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingBackup(null);
                  setBackupFileName('');
                }}
                className="h-9 px-3 text-xs font-medium text-[#78350F] bg-white border border-[#FCD34D] rounded-md hover:bg-[#FEF3C7] transition-colors whitespace-nowrap"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Two Export Action Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center gap-2.5 text-[#0F172A]">
              <FileSpreadsheet className="w-5 h-5 text-[#15803D]" />
              <h2 className="text-base font-semibold">
                {pick('Planilha Consolidada (CSV em Inglês)', 'Consolidated Spreadsheet (CSV)')}
              </h2>
            </div>
            <p className="mt-2 text-sm text-[#475569] leading-relaxed">
              {pick(
                'Contém todas as linhas importadas com origem da raspagem, texto da conclusão, resumo em inglês, pontos principais, fases do SDLC, sinais na Tétrade, impactos na Tabela A1–A10 e status de auditoria.',
                'Contains all imported rows with scraping source, conclusion text, English summary, key takeaways, SDLC phases, Tetrad signals, Table A1–A10 impacts, and sampling audit status.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={state.articles.length === 0}
              onClick={handleDownloadCsv}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              {pick(
                `Baixar CSV (${state.articles.length} linhas)`,
                `Download CSV (${state.articles.length} rows)`
              )}
            </button>
            <button
              type="button"
              disabled={state.articles.length === 0 || (state.validationQuestions || []).length === 0}
              onClick={handleDownloadValidationCsv}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4 text-[#15803D]" />
              {pick(
                `CSV Validador (${validatedQuestionsCount} validados)`,
                `Validator CSV (${validatedQuestionsCount} validated)`
              )}
            </button>
          </div>
        </section>

        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center gap-2.5 text-[#0F172A]">
              <FileText className="w-5 h-5 text-[#1D4ED8]" />
              <h2 className="text-base font-semibold">
                {pick('Relatório Científico (Markdown em Inglês)', 'Scientific Report (Markdown)')}
              </h2>
            </div>
            <p className="mt-2 text-sm text-[#475569] leading-relaxed">
              {pick(
                'Documento em inglês pronto para incorporar ao artigo: resumo da amostra, Tétrade atualizada nos 4 quadrantes, explicação das modificações, Tabela A1–A10 em Markdown e apêndice de conclusões.',
                'English document ready to incorporate into your paper: sample overview, updated 4-quadrant Tetrad, modification explanations, Table A1–A10 in Markdown, and article conclusions appendix.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              {pick('Baixar Relatório .md', 'Download .md Report')}
            </button>
            <button
              type="button"
              onClick={handleCopyMarkdown}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-[#15803D]" />
                  {pick('Copiado', 'Copied')}
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 text-[#64748B]" />
                  {pick('Copiar Markdown', 'Copy Markdown')}
                </>
              )}
            </button>
          </div>
        </section>
      </div>

      {/* Live Markdown Preview */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#334155]">
            {pick(
              'Pré-visualização do Relatório Markdown (Inglês)',
              'Markdown Report Preview (English)'
            )}
          </h3>
          <span className="text-xs font-mono tabular-nums text-[#64748B]">
            {markdownPreview.length} {pick('caracteres', 'characters')}
          </span>
        </div>
        <pre className="p-5 text-xs font-mono leading-relaxed text-[#1E293B] bg-[#F8FAFC] overflow-x-auto max-h-[460px] overflow-y-auto whitespace-pre-wrap">
          {markdownPreview}
        </pre>
      </section>
    </div>
  );
};
