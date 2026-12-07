import React, { useMemo, useState } from 'react';
import {
  Download,
  Copy,
  Check,
  FileSpreadsheet,
  FileText,
  Table2,
  HardDrive,
} from 'lucide-react';
import type { CustomSynthesisView, ResearchProject } from '../types';
import {
  downloadTextFile,
  generateArticlesCsv,
  generateCustomViewCsv,
  generateSynthesisMarkdown,
  generateValidationMatrixCsv,
} from '../utils/exporters';
import { isStructuredTetradTemplate } from '../utils/projectDb';
import { useI18n } from '../i18n/I18nContext';

interface ExportViewProps {
  project: ResearchProject;
  onOpenBackup: () => void;
}

export const ExportView: React.FC<ExportViewProps> = ({ project, onOpenBackup }) => {
  const { pick } = useI18n();
  const [copied, setCopied] = useState(false);

  const validatedArticles = useMemo(
    () =>
      project.articles.filter(
        (a) => a.questionValidation?.status === 'completed' || Boolean(a.analysis)
      ),
    [project.articles]
  );

  const [exportScope, setExportScope] = useState<'validated_only' | 'all'>(() =>
    validatedArticles.length > 0 && validatedArticles.length < project.articles.length
      ? 'validated_only'
      : 'all'
  );

  const scopedArticles = useMemo(
    () =>
      exportScope === 'validated_only' && validatedArticles.length > 0
        ? validatedArticles
        : project.articles,
    [exportScope, validatedArticles, project.articles]
  );

  const scopedProject = useMemo<ResearchProject>(
    () => ({
      ...project,
      articles: scopedArticles,
    }),
    [project, scopedArticles]
  );

  const markdownPreview = useMemo(() => generateSynthesisMarkdown(scopedProject), [scopedProject]);
  const isStructured = isStructuredTetradTemplate(project.templateKind);

  const validatedCount = validatedArticles.length;
  const coherentCount = project.articles.filter(
    (a) => a.questionValidation?.coherence?.overallStatus === 'coherent'
  ).length;
  const analyzedCount = project.articles.filter((a) => Boolean(a.analysis)).length;
  const structuredItemsCount = project.tetrad.length + project.augmentationTable.length;
  const populatedCustomViews = useMemo(
    () =>
      (project.customViews || []).filter(
        (v) =>
          (v.kind === 'table' && (v.tableEntries || []).length > 0) ||
          (v.kind === 'board' && (v.boardEntries || []).length > 0)
      ),
    [project.customViews]
  );

  const slug =
    project.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'papyr-research';
  const dateSlug = new Date().toISOString().slice(0, 10);

  const handleDownloadCsv = () => {
    const csv = generateArticlesCsv(scopedArticles);
    const scopeSuffix =
      exportScope === 'validated_only' && validatedArticles.length > 0 ? '-validated' : '';
    downloadTextFile(
      csv,
      `${slug}-articles${scopeSuffix}-${dateSlug}.csv`,
      'text/csv;charset=utf-8'
    );
  };

  const handleDownloadValidationCsv = () => {
    const csv = generateValidationMatrixCsv(
      scopedArticles,
      project.validationQuestions || [],
      project.coherenceCriteria || []
    );
    const scopeSuffix =
      exportScope === 'validated_only' && validatedArticles.length > 0 ? '-validated' : '';
    downloadTextFile(
      csv,
      `${slug}-validator-coherence${scopeSuffix}-${dateSlug}.csv`,
      'text/csv;charset=utf-8'
    );
  };

  const handleDownloadCustomViewCsv = (view: CustomSynthesisView) => {
    const csv = generateCustomViewCsv(view);
    const viewSlug = view.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28);
    downloadTextFile(csv, `${slug}-${viewSlug}-${dateSlug}.csv`, 'text/csv;charset=utf-8');
  };

  const handleDownloadMarkdown = () => {
    const scopeSuffix =
      exportScope === 'validated_only' && validatedArticles.length > 0 ? '-validated' : '';
    downloadTextFile(
      markdownPreview,
      `${slug}-report${scopeSuffix}-${dateSlug}.md`,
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Exportação de Relatórios & Dados', 'Reports & Data Export')}
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-2xl">
            {pick(
              'Exporte planilhas CSV, visões customizadas e o relatório científico completo em inglês acadêmico do projeto ativo.',
              'Export CSV spreadsheets, custom synthesis views, and the complete academic English report for the active project.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start md:self-auto">
          <div
            className="inline-flex items-center p-1 bg-[#F1F5F9] border border-[#E2E8F0] rounded-lg"
            role="group"
            aria-label={pick('Escopo dos artigos exportados', 'Exported articles scope')}
          >
            <button
              type="button"
              onClick={() => setExportScope('validated_only')}
              disabled={validatedArticles.length === 0}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap disabled:opacity-40 ${
                exportScope === 'validated_only' && validatedArticles.length > 0
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {pick('Apenas Validados', 'Validated Only')}{' '}
              <span className="font-mono tabular-nums text-[#1D4ED8] ml-0.5">
                ({validatedArticles.length})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setExportScope('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                exportScope === 'all' || validatedArticles.length === 0
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {pick('Todos os Artigos', 'All Articles')}{' '}
              <span className="font-mono tabular-nums text-[#64748B] ml-0.5">
                ({project.articles.length})
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenBackup}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] hover:text-[#0F172A] transition-colors whitespace-nowrap"
          >
            <HardDrive className="w-3.5 h-3.5 text-[#1D4ED8]" />
            {pick('Backup & Google Drive', 'Backup & Google Drive')}
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Artigos no Escopo Exportado', 'Articles in Export Scope')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {scopedArticles.length}
            <span className="text-sm font-normal text-[#64748B]">
              {' '}
              / {project.articles.length}
            </span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Validados (Perguntas + Coerência)', 'Validated (Questions + Coherence)')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#1D4ED8]">
            {validatedCount}
            <span className="text-sm font-normal text-[#64748B]">
              {' '}
              ({coherentCount} {pick('coerentes', 'coherent')})
            </span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {pick('Visões Customizadas Prontas', 'Populated Custom Views')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#15803D]">
            {populatedCustomViews.length}
            <span className="text-sm font-normal text-[#64748B]">
              {' '}
              / {(project.customViews || []).length}
            </span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#475569]">
            {isStructured
              ? pick('Itens na Tétrade + Tabela', 'Tetrad + Table Items')
              : pick('Conclusões Analisadas (IA)', 'Analyzed Conclusions (AI)')}
          </p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {isStructured ? structuredItemsCount : analyzedCount}
          </p>
        </div>
      </div>

      {/* Two Export Action Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center gap-2.5 text-[#0F172A]">
              <FileSpreadsheet className="w-5 h-5 text-[#15803D]" />
              <h2 className="text-base font-semibold">
                {pick('Planilhas CSV (em Inglês)', 'CSV Spreadsheets (English)')}
              </h2>
            </div>
            <p className="mt-2 text-sm text-[#475569] leading-relaxed">
              {pick(
                'Inclui citações, pontuação composta (0–100), status de coerência científica, todas as seções extraídas (Introduction, Methodology, Results, Conclusion) e a matriz detalhada do Validador.',
                'Includes citations, composite score (0–100), scientific coherence audit, extracted sections (Introduction, Methodology, Results, Conclusion), and the full Validator matrix.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={scopedArticles.length === 0}
              onClick={handleDownloadCsv}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              {pick(
                `CSV Completo (${scopedArticles.length} ${scopedArticles.length === 1 ? 'linha' : 'linhas'})`,
                `Full CSV (${scopedArticles.length} ${scopedArticles.length === 1 ? 'row' : 'rows'})`
              )}
            </button>
            <button
              type="button"
              disabled={scopedArticles.length === 0}
              onClick={handleDownloadValidationCsv}
              className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4 text-[#15803D]" />
              {pick(
                `CSV Validador + Coerência (${scopedArticles.length})`,
                `Validator + Coherence CSV (${scopedArticles.length})`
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
                'Documento estruturado em inglês acadêmico com ranking de pontuação composta, auditoria de coerência, todas as visões sintetizadas e apêndice de evidências por artigo.',
                'Academic English synthesis report with composite paper rankings, scientific coherence audit, all synthesized views, and per-article evidence appendix.'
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
              onClick={() => void handleCopyMarkdown()}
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

      {/* Custom Synthesis Views CSV Exports */}
      {populatedCustomViews.length > 0 && (
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
            <Table2 className="w-4 h-4 text-[#1D4ED8]" />
            {pick('Exportar Visões do Estúdio de Síntese (CSV)', 'Export Synthesis Studio Views (CSV)')}
          </div>
          <div className="flex flex-wrap gap-2">
            {populatedCustomViews.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => handleDownloadCustomViewCsv(v)}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-[#15803D]" />
                {v.title} (.csv)
              </button>
            ))}
          </div>
        </section>
      )}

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
