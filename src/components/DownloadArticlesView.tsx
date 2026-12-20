import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  DownloadCloud,
  ExternalLink,
  Eye,
  FileArchive,
  FileText,
  FileUp,
  AlertTriangle,
  Lock,
  RefreshCw,
  Search,
  Square,
} from 'lucide-react';
import type { AIModelId, ArticleRecord } from '../types';
import { useI18n } from '../i18n/I18nContext';
import { sanitizeExternalHref } from '../utils/sheetParser';
import { isDirectPdfEndpointUrl, normalizeKnownOaPdfHref } from '../utils/oaUrlNormalizer';
import { getRawArticlesForProject } from '../utils/projectDb';
import {
  buildZipBlob,
  sanitizeFilenameSlug,
  triggerBlobDownload,
  type ZipInputEntry,
} from '../utils/zipBuilder';
import {
  BatchPdfImportPanel,
  type ExtractedPdfUploadResult,
} from './BatchPdfImportPanel';
import { PdfEngineChip } from './PdfEngineChip';

interface DownloadArticlesViewProps {
  projectId: string;
  projectName: string;
  articles: ArticleRecord[];
  sourceLabel: string;
  selectedModel: AIModelId;
  allowModelFallback: boolean;
  isRawBatchRunning: boolean;
  rawBatchProgress: {
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
  };
  stage3Unlocked: boolean;
  onStartRawDownloadBatch: (ids: string[]) => void;
  onStopRawDownloadBatch: () => void;
  onDownloadRawSingle: (article: ArticleRecord) => void;
  onUploadRawManualPdf: (article: ArticleRecord, file: File) => void;
  onApplyRawBatchPdfResults: (items: ExtractedPdfUploadResult[]) => Promise<{
    matchedCount: number;
    createdCount: number;
  }>;
  onOpenRawViewer: (article: ArticleRecord) => void;
  onGoToValidateStep: () => void;
  onGoToImportStep: () => void;
  onOpenPdfEngineSettings: () => void;
}

type StatusFilter = 'all' | 'pending' | 'downloaded' | 'needs_pdf';

export function isArticleDownloadedValid(a: ArticleRecord): boolean {
  if (a.rawDownloaded) return true;
  // Backward compatibility for legacy projects with full text already extracted before v2
  if (
    a.contentSource === 'manual_pdf' ||
    a.contentSource === 'direct_pdf' ||
    a.contentSource === 'openalex_oa' ||
    a.contentSource === 'arxiv' ||
    a.contentSource === 'direct_html' ||
    a.contentSource === 'manual_text'
  ) {
    return true;
  }
  return Boolean(
    a.conclusionText?.trim() ||
      a.introductionText?.trim() ||
      a.methodologyText?.trim() ||
      a.resultsText?.trim()
  );
}

function resolveBestArticleUrl(a: ArticleRecord): {
  href: string;
  isOa: boolean;
} {
  const oa = sanitizeExternalHref(a.resolvedUrl);
  if (oa) {
    const normalizedOa = normalizeKnownOaPdfHref(oa);
    return { href: normalizedOa, isOa: true };
  }
  const direct = sanitizeExternalHref(a.url);
  if (direct) {
    const normalized = normalizeKnownOaPdfHref(direct);
    return {
      href: normalized,
      isOa: normalized !== direct || isDirectPdfEndpointUrl(normalized),
    };
  }
  if (a.doi?.trim()) {
    const arxivDoi = a.doi.trim().match(/10\.48550\/arxiv\.([a-z0-9.\-/]+)/i);
    if (arxivDoi?.[1]) {
      return {
        href: `https://arxiv.org/pdf/${arxivDoi[1].replace(/\.pdf$/i, '')}.pdf`,
        isOa: true,
      };
    }
    const doiHref = sanitizeExternalHref(
      a.doi.startsWith('http') ? a.doi : `https://doi.org/${a.doi.trim()}`
    );
    if (doiHref) return { href: doiHref, isOa: false };
  }
  return { href: '', isOa: false };
}

function formatCompactChars(len?: number): string {
  if (!len || len <= 0) return '0 chars';
  if (len >= 1000) return `${(len / 1000).toFixed(1)}k chars`;
  return `${len} chars`;
}

export const DownloadArticlesView: React.FC<DownloadArticlesViewProps> = ({
  projectId,
  projectName,
  articles,
  sourceLabel,
  selectedModel,
  allowModelFallback,
  isRawBatchRunning,
  rawBatchProgress,
  stage3Unlocked,
  onStartRawDownloadBatch,
  onStopRawDownloadBatch,
  onDownloadRawSingle,
  onUploadRawManualPdf,
  onApplyRawBatchPdfResults,
  onOpenRawViewer,
  onGoToValidateStep,
  onGoToImportStep,
  onOpenPdfEngineSettings,
}) => {
  const { pick } = useI18n();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [zipFeedback, setZipFeedback] = useState<string | null>(null);
  const singlePdfInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<ArticleRecord | null>(null);

  const stats = useMemo(() => {
    let downloaded = 0;
    let withPdf = 0;
    let pending = 0;
    let needsPdf = 0;

    for (const a of articles) {
      if (isArticleDownloadedValid(a)) {
        downloaded += 1;
        if (a.rawHasPdf) withPdf += 1;
      } else if (a.scrapeStatus === 'paywall' || a.scrapeStatus === 'error') {
        needsPdf += 1;
      } else {
        pending += 1;
      }
    }

    return {
      total: articles.length,
      downloaded,
      withPdf,
      pending,
      needsPdf,
    };
  }, [articles]);

  const filteredArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return articles.filter((a) => {
      const dl = isArticleDownloadedValid(a);
      const needsPdf = !dl && (a.scrapeStatus === 'paywall' || a.scrapeStatus === 'error');
      const isPending = !dl && !needsPdf;

      if (statusFilter === 'downloaded' && !dl) return false;
      if (statusFilter === 'pending' && !isPending) return false;
      if (statusFilter === 'needs_pdf' && !needsPdf) return false;

      if (!q) return true;
      return (
        a.id.toLowerCase().includes(q) ||
        a.title.toLowerCase().includes(q) ||
        a.authors.toLowerCase().includes(q) ||
        a.venue.toLowerCase().includes(q) ||
        a.doi.toLowerCase().includes(q)
      );
    });
  }, [articles, statusFilter, searchQuery]);

  const pendingDownloadIds = useMemo(
    () =>
      articles
        .filter((a) => !isArticleDownloadedValid(a) && a.scrapeStatus !== 'downloading')
        .map((a) => a.id),
    [articles]
  );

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

  const triggerSinglePdfPicker = (article: ArticleRecord) => {
    uploadTargetRef.current = article;
    if (singlePdfInputRef.current) {
      singlePdfInputRef.current.value = '';
      singlePdfInputRef.current.click();
    }
  };

  const handleSinglePdfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = uploadTargetRef.current;
    if (file && target) {
      onUploadRawManualPdf(target, file);
    }
    uploadTargetRef.current = null;
  };

  const handleRunBatchClick = () => {
    if (selectedIds.size > 0) {
      onStartRawDownloadBatch(Array.from(selectedIds));
      setSelectedIds(new Set());
      return;
    }
    if (pendingDownloadIds.length > 0) {
      onStartRawDownloadBatch(pendingDownloadIds);
    }
  };

  const handleExportZip = async () => {
    setIsExportingZip(true);
    setZipFeedback(null);
    try {
      const allRaw = await getRawArticlesForProject(projectId);
      const selectedFilter = selectedIds.size > 0 ? selectedIds : null;
      const byArticleId = new Map(articles.map((a) => [a.id, a]));
      const targetRecords = allRaw.filter(
        (rec) => !selectedFilter || selectedFilter.has(rec.articleId)
      );

      if (targetRecords.length === 0) {
        setZipFeedback(
          pick(
            'Nenhum arquivo bruto encontrado no navegador para empacotar em ZIP.',
            'No locally saved raw files found to package into a ZIP.'
          )
        );
        return;
      }

      const encoder = new TextEncoder();
      const entries: ZipInputEntry[] = [];
      const csvEscape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const manifestRows: string[] = [
        'article_id,title,has_pdf,markdown_source,pages,ai_refined_pages,chars,headings,table_rows,formulas,coverage_pct,integrity_status',
      ];

      let pdfCount = 0;
      let mdCount = 0;

      for (const rec of targetRecords) {
        const art = byArticleId.get(rec.articleId);
        const title = art?.title || rec.articleId;
        const slug = sanitizeFilenameSlug(`${rec.articleId}_${title}`, rec.articleId);

        if (rec.hasPdf && rec.pdfBlob) {
          const buf = new Uint8Array(await rec.pdfBlob.arrayBuffer());
          entries.push({
            path: `pdfs/${slug}.pdf`,
            data: buf,
          });
          pdfCount += 1;
        }

        const mdBody = rec.rawMarkdown || rec.rawText || '';
        if (mdBody) {
          entries.push({
            path: `markdown/${slug}.md`,
            data: encoder.encode(mdBody),
          });
          mdCount += 1;
        }

        const diag = rec.diagnostics;
        const mdSrc =
          rec.markdownSource === 'hybrid_ai'
            ? 'hibrido_ia_seletivo'
            : rec.markdownSource === 'ai_multimodal'
            ? 'refinado_ia'
            : rec.markdownSource === 'arxiv_html'
            ? 'arxiv_html_latex'
            : rec.markdownSource === 'local_library'
            ? 'biblioteca_local'
            : 'texto_legado';
        manifestRows.push(
          [
            csvEscape(rec.articleId),
            csvEscape(title),
            csvEscape(rec.hasPdf ? 'SIM' : 'NAO'),
            csvEscape(mdSrc),
            csvEscape(diag ? `${diag.extractedPages}/${diag.pageCount}` : ''),
            csvEscape(diag?.aiRefinedPages?.join(';') ?? ''),
            csvEscape(rec.rawMarkdownLength || rec.rawTextLength || mdBody.length),
            csvEscape(diag?.headingCount ?? 0),
            csvEscape(diag?.tableRowCount ?? 0),
            csvEscape(diag?.formulaCount ?? 0),
            csvEscape(diag?.charCoveragePct ?? 100),
            csvEscape(diag?.integrityStatus ?? 'ok'),
          ].join(',')
        );
      }

      entries.push({
        path: 'manifesto.csv',
        data: encoder.encode('\uFEFF' + manifestRows.join('\n')),
      });

      const zipBlob = buildZipBlob(entries);
      const zipName = `${sanitizeFilenameSlug(projectName, 'projeto')}_pdfs_markdown.zip`;
      triggerBlobDownload(zipBlob, zipName);
      setZipFeedback(
        pick(
          `ZIP gerado localmente: ${pdfCount} PDF(s) original(is) + ${mdCount} arquivo(s) Markdown (.md) + manifesto.csv.`,
          `ZIP exported locally: ${pdfCount} original PDF(s) + ${mdCount} Markdown (.md) file(s) + manifesto.csv.`
        )
      );
    } finally {
      setIsExportingZip(false);
    }
  };

  const progressPct =
    rawBatchProgress.total > 0
      ? Math.min(100, Math.round((rawBatchProgress.done / rawBatchProgress.total) * 100))
      : 0;

  return (
    <div className="space-y-6">
      {/* Hidden input for per-row PDF upload */}
      <input
        ref={singlePdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={handleSinglePdfChange}
      />

      {/* Page Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('2. Baixar Artigos (PDF + Markdown .md)', '2. Download Articles (PDF + Markdown .md)')}
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-3xl">
            {pick(
              'Baixe e arquive localmente o PDF original + Markdown estruturado (.md) gerado por biblioteca local sem gastar tokens de IA. A etapa 3 (Inspecionar & Validar) lê o Markdown completo assim que pelo menos 1 artigo estiver baixado.',
              'Download and archive locally each original PDF + structured Markdown (.md) generated by a zero-token local library. Stage 3 (Inspect & Validate) reads the complete Markdown once at least 1 paper is downloaded.'
            )}
          </p>
          <PdfEngineChip className="mt-2" onOpenSettings={onOpenPdfEngineSettings} />
          {sourceLabel && (
            <p className="mt-1 text-xs text-[#64748B] truncate max-w-2xl">
              {pick('Origem atual:', 'Current source:')} {sourceLabel}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onGoToImportStep}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
          >
            {pick('Voltar à Descoberta', 'Back to Discovery')}
          </button>
          <button
            type="button"
            disabled={!stage3Unlocked}
            aria-disabled={!stage3Unlocked}
            title={
              stage3Unlocked
                ? pick('Ir para 3. Inspecionar & Validar', 'Go to 3. Inspect & Validate')
                : pick(
                    'Baixe pelo menos 1 artigo com PDF ou texto íntegro para liberar a Etapa 3.',
                    'Download at least 1 valid paper (PDF or intact full text) to unlock Stage 3.'
                  )
            }
            onClick={() => {
              if (stage3Unlocked) onGoToValidateStep();
            }}
            className={`inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              stage3Unlocked
                ? 'text-white bg-[#1D4ED8] hover:bg-[#1E40AF]'
                : 'bg-[#F1F5F9] text-[#94A3B8] border border-[#E2E8F0] cursor-not-allowed'
            }`}
          >
            {!stage3Unlocked && <Lock className="w-3.5 h-3.5" />}
            {pick('Avançar para 3. Inspecionar & Validar', 'Continue to 3. Inspect & Validate')}
            {stage3Unlocked && <ArrowRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="p-4">
          <p className="text-xs font-medium text-[#64748B]">
            {pick('Artigos no Projeto', 'Project Articles')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#0F172A]">
            {stats.total}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs font-medium text-[#64748B]">
            {pick('Baixados e Íntegros', 'Downloaded & Intact')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
            {stats.downloaded}
          </p>
          {stats.withPdf > 0 && (
            <p className="mt-0.5 text-[11px] font-mono tabular-nums text-[#64748B]">
              {stats.withPdf} {pick('com PDF original', 'with original PDF')}
            </p>
          )}
        </div>
        <div className="p-4">
          <p className="text-xs font-medium text-[#64748B]">
            {pick('Pendentes', 'Pending')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#1D4ED8]">
            {stats.pending}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs font-medium text-[#64748B]">
            {pick('Paywall / Enviar PDF', 'Paywall / Upload PDF')}
          </p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#B45309]">
            {stats.needsPdf}
          </p>
        </div>
      </section>

      {/* Active Batch Progress Banner */}
      {isRawBatchRunning && (
        <section className="bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[#1E3A8A] min-w-0">
              <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-[#1D4ED8]" />
              <span className="font-semibold whitespace-nowrap font-mono tabular-nums">
                {rawBatchProgress.done}/{rawBatchProgress.total} ({progressPct}%)
              </span>
              {rawBatchProgress.currentTitle && (
                <span className="truncate text-[#1E40AF]">
                  · {rawBatchProgress.currentTitle}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onStopRawDownloadBatch}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#991B1B] bg-white border border-[#FECACA] rounded-md hover:bg-[#FEF2F2] whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3 fill-current" />
              {pick('Parar Download', 'Stop Download')}
            </button>
          </div>
          <div className="h-1.5 w-full bg-[#DBEAFE] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#1D4ED8] transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </section>
      )}

      {zipFeedback && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#15803D]" />
          <span>{zipFeedback}</span>
        </div>
      )}

      {/* Main Article Raw Download Table */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        {/* Toolbar */}
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-md bg-[#F1F5F9] p-0.5">
              {(
                [
                  { id: 'all', label: pick(`Todos (${stats.total})`, `All (${stats.total})`) },
                  {
                    id: 'pending',
                    label: pick(`Pendentes (${stats.pending})`, `Pending (${stats.pending})`),
                  },
                  {
                    id: 'downloaded',
                    label: pick(`Baixados (${stats.downloaded})`, `Downloaded (${stats.downloaded})`),
                  },
                  {
                    id: 'needs_pdf',
                    label: pick(
                      `Paywall / Erro (${stats.needsPdf})`,
                      `Paywall / Error (${stats.needsPdf})`
                    ),
                  },
                ] as Array<{ id: StatusFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={pick(
                  'Filtrar por título, autor ou DOI...',
                  'Filter by title, author or DOI...'
                )}
                className="h-8 pl-8 pr-3 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] w-64"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isExportingZip || stats.downloaded === 0}
              onClick={() => void handleExportZip()}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              <FileArchive className="w-3.5 h-3.5" />
              {isExportingZip
                ? pick('Gerando ZIP...', 'Building ZIP...')
                : selectedIds.size > 0
                ? pick(`Exportar ZIP (${selectedIds.size})`, `Export ZIP (${selectedIds.size})`)
                : pick(`Exportar ZIP (${stats.downloaded})`, `Export ZIP (${stats.downloaded})`)}
            </button>

            <button
              type="button"
              disabled={
                isRawBatchRunning ||
                (selectedIds.size === 0 && pendingDownloadIds.length === 0)
              }
              onClick={handleRunBatchClick}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              <DownloadCloud className="w-3.5 h-3.5" />
              {selectedIds.size > 0
                ? pick(
                    `Baixar Selecionados (${selectedIds.size})`,
                    `Download Selected (${selectedIds.size})`
                  )
                : pick(
                    `Baixar Pendentes (${pendingDownloadIds.length})`,
                    `Download Pending (${pendingDownloadIds.length})`
                  )}
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs font-medium text-[#475569]">
                <th className="py-2.5 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    aria-label={pick('Selecionar visíveis', 'Select visible')}
                    className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                  />
                </th>
                <th className="py-2.5 px-3">{pick('Artigo', 'Article')}</th>
                <th className="py-2.5 px-3 whitespace-nowrap">
                  {pick('Arquivo Salvo & Integridade', 'Saved File & Integrity')}
                </th>
                <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                  {pick('Ações', 'Actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-xs">
              {filteredArticles.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-[#64748B]">
                    {pick(
                      'Nenhum artigo corresponde ao filtro selecionado.',
                      'No articles match the selected filter.'
                    )}
                  </td>
                </tr>
              ) : (
                filteredArticles.map((art) => {
                  const busy =
                    art.scrapeStatus === 'downloading' ||
                    art.scrapeStatus === 'uploading_pdf';
                  const downloaded = isArticleDownloadedValid(art);
                  const diag = art.rawDiagnostics;
                  const linkMeta = resolveBestArticleUrl(art);
                  const isAiRefined =
                    art.markdownSource === 'hybrid_ai' ||
                    art.markdownSource === 'ai_multimodal';
                  const hasFontAlert =
                    !isAiRefined &&
                    (diag?.integrityStatus === 'corrupted_encoding' ||
                      diag?.integrityStatus === 'scanned_or_empty');

                  return (
                    <tr key={art.id} className="hover:bg-[#F8FAFC] align-top">
                      <td className="py-3 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(art.id)}
                          onChange={() => toggleRow(art.id)}
                          aria-label={art.title}
                          className="rounded border-[#CBD5E1] text-[#1D4ED8] mt-0.5"
                        />
                      </td>
                      <td className="py-3 px-3 min-w-[280px] max-w-[540px]">
                        <div className="flex items-start gap-2">
                          <span className="font-mono tabular-nums text-[11px] text-[#64748B] shrink-0 pt-0.5">
                            {art.id}
                          </span>
                          <div className="min-w-0">
                            <p className="font-medium text-[#0F172A] leading-snug">
                              {art.title}
                            </p>
                            <p className="mt-0.5 text-[11px] text-[#64748B] truncate">
                              {art.authors || pick('Autores não informados', 'Unknown authors')}
                              {art.year ? ` · ${art.year}` : ''}
                              {art.venue ? ` · ${art.venue}` : ''}
                            </p>
                            {art.doi && (
                              <p className="mt-0.5 text-[11px] font-mono text-[#64748B] truncate">
                                DOI: {art.doi}
                              </p>
                            )}
                            {art.scrapeNote && (
                              <p className="mt-1 text-[11px] text-[#475569] leading-snug">
                                {art.scrapeNote}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {busy ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#1D4ED8]">
                            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                            {pick('Baixando artigo bruto...', 'Downloading raw paper...')}
                          </span>
                        ) : downloaded ? (
                          <div className="space-y-0.5">
                            <span
                              className={`inline-flex items-center gap-1.5 font-medium ${
                                hasFontAlert ? 'text-[#B45309]' : 'text-[#15803D]'
                              }`}
                            >
                              {hasFontAlert ? (
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              )}
                              {art.rawHasPdf
                                ? hasFontAlert
                                  ? pick('PDF Salvo (Fonte c/ alerta)', 'PDF Saved (Font alert)')
                                  : art.markdownSource === 'hybrid_ai'
                                  ? diag?.aiRefinedPages?.length
                                    ? pick(
                                        `PDF + .MD (Híbrido · ${diag.aiRefinedPages.length}/${diag.pageCount} pág IA)`,
                                        `PDF + .MD (Hybrid · ${diag.aiRefinedPages.length}/${diag.pageCount} AI p)`
                                      )
                                    : pick('PDF + .MD (Híbrido IA)', 'PDF + .MD (Hybrid AI)')
                                  : art.markdownSource === 'ai_multimodal'
                                  ? pick('PDF + .MD (IA)', 'PDF + .MD (AI)')
                                  : pick('PDF + .MD Íntegro', 'PDF + Intact .MD')
                                : art.rawDownloaded
                                ? pick('Markdown (.md) Salvo', 'Markdown (.md) Saved')
                                : pick('Texto Completo (Legado)', 'Full Text (Legacy)')}
                            </span>
                            <p className="text-[11px] font-mono tabular-nums text-[#64748B]">
                              {diag ? `${diag.extractedPages}/${diag.pageCount} ${pick('pág', 'p')} · ` : ''}
                              {formatCompactChars(
                                art.rawMarkdownLength || art.rawTextLength || art.conclusionText?.length
                              )}
                              {diag ? ` · ${diag.charCoveragePct}%` : ''}
                              {diag?.integrityStatus === 'corrupted_encoding' && !isAiRefined
                                ? ` · ${diag.corruptedGlyphPct}% ${pick('glifos quebrados', 'broken glyphs')}`
                                : ''}
                            </p>
                          </div>
                        ) : art.scrapeStatus === 'paywall' ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#B45309]">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            {pick('Paywall · Enviar PDF', 'Paywall · Upload PDF')}
                          </span>
                        ) : art.scrapeStatus === 'error' ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#B91C1C]">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            {pick('Erro · Tentar/PDF', 'Error · Retry/PDF')}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[#64748B]">
                            <FileText className="w-3.5 h-3.5 shrink-0" />
                            {pick('Pendente', 'Pending')}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {art.rawDownloaded && (
                            <button
                              type="button"
                              onClick={() => onOpenRawViewer(art)}
                              className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] whitespace-nowrap"
                            >
                              <Eye className="w-3 h-3" />
                              {pick('Ver PDF/.MD', 'View PDF/.MD')}
                            </button>
                          )}
                          {linkMeta.href && (
                            <a
                              href={linkMeta.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={
                                linkMeta.isOa
                                  ? pick('Abrir PDF Open Access', 'Open Open-Access PDF')
                                  : pick('Abrir link / DOI do artigo', 'Open paper link / DOI')
                              }
                              className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] whitespace-nowrap"
                            >
                              <ExternalLink className="w-3 h-3" />
                              {linkMeta.isOa ? 'OA' : 'Link'}
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={busy || isRawBatchRunning}
                            onClick={() => onDownloadRawSingle(art)}
                            className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE] disabled:opacity-50 whitespace-nowrap"
                          >
                            <DownloadCloud className="w-3 h-3" />
                            {downloaded
                              ? pick('Rebaixar', 'Redownload')
                              : pick('Baixar', 'Download')}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => triggerSinglePdfPicker(art)}
                            className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
                          >
                            <FileUp className="w-3 h-3" />
                            {pick('Enviar PDF', 'Upload PDF')}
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
      </section>

      {/* Integrated Pure-Raw Batch PDF Upload & Matching Section */}
      <BatchPdfImportPanel
        existingArticles={articles}
        selectedModel={selectedModel}
        allowModelFallback={allowModelFallback}
        rawOnly={true}
        onApplyBatchPdfResults={onApplyRawBatchPdfResults}
      />
    </div>
  );
};
