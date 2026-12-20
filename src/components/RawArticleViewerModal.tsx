import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  ChevronDown,
  ListTree,
  MoreHorizontal,
  X,
  ZoomIn,
  ZoomOut,
  FileText,
  Download,
  Copy,
  Check,
  Search,
  AlertTriangle,
  CheckCircle2,
  FileDown,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
} from 'lucide-react';
import type { ArticleRecord, RawArticleRecord } from '../types';
import { getRawArticle } from '../utils/projectDb';
import { sanitizeFilenameSlug, triggerBlobDownload } from '../utils/zipBuilder';
import { useI18n } from '../i18n/I18nContext';
import { MarkdownReader } from './MarkdownReader';
import {
  DEFAULT_READER_PREFS,
  extractOutline,
  isNoiseHeading,
  READER_PREFS_STORAGE_KEY,
  READER_ZOOM_MAX,
  READER_ZOOM_MIN,
  READER_ZOOM_STEP,
  sanitizeReaderPrefs,
  type OutlineEntry,
  type ReaderPrefs,
  type ReaderWidth,
} from '../utils/readerOutline';

function loadReaderPrefs(): ReaderPrefs {
  try {
    const raw = window.localStorage.getItem(READER_PREFS_STORAGE_KEY);
    return raw ? sanitizeReaderPrefs(JSON.parse(raw)) : DEFAULT_READER_PREFS;
  } catch {
    return DEFAULT_READER_PREFS;
  }
}

interface RawArticleViewerModalProps {
  projectId: string;
  article: ArticleRecord | null;
  aiEnabled?: boolean;
  onClose: () => void;
  onRefineVisualPagesWithAi?: (
    article: ArticleRecord,
    pageNumbers?: number[]
  ) => Promise<RawArticleRecord | null>;
  onRefineMarkdownWithAi?: (article: ArticleRecord) => Promise<RawArticleRecord | null>;
  onSaveEditedMarkdown?: (
    article: ArticleRecord,
    nextMarkdown: string
  ) => Promise<RawArticleRecord | null>;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const RawArticleViewerModal: React.FC<RawArticleViewerModalProps> = ({
  projectId,
  article,
  aiEnabled = true,
  onClose,
  onRefineVisualPagesWithAi,
  onRefineMarkdownWithAi,
  onSaveEditedMarkdown,
}) => {
  const { pick } = useI18n();
  const [loading, setLoading] = useState(false);
  const [rawRecord, setRawRecord] = useState<RawArticleRecord | null>(null);
  const [activeTab, setActiveTab] = useState<'pdf' | 'markdown'>('pdf');
  const [markdownViewMode, setMarkdownViewMode] = useState<'rendered' | 'source' | 'edit'>('rendered');
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [selectedRefinePages, setSelectedRefinePages] = useState<number[]>([]);
  const [pdfObjectUrl, setPdfObjectUrl] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [copied, setCopied] = useState(false);
  const [refiningMode, setRefiningMode] = useState<'none' | 'visual_pages' | 'full_pdf'>('none');
  const [refineError, setRefineError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadReaderPrefs());
  const [toolsOpen, setToolsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [readerOutline, setReaderOutline] = useState<OutlineEntry[]>([]);
  const [jumpTo, setJumpTo] = useState<{ id: string; nonce: number } | null>(null);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 1024);

  useEffect(() => {
    try {
      window.localStorage.setItem(READER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // private mode or storage disabled: preferences just are not remembered
    }
  }, [prefs]);

  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs((prev) => sanitizeReaderPrefs({ ...prev, ...patch }));
  }, []);

  useEffect(() => {
    if (!article) {
      setRawRecord(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setSearchTerm('');
    setCopied(false);
    setRefineError(null);
    setRefiningMode('none');

    void getRawArticle(projectId, article.id)
      .then((rec) => {
        if (cancelled) return;
        setRawRecord(rec);
        setActiveTab(rec?.hasPdf && rec.pdfBlob ? 'pdf' : 'markdown');
        setMarkdownViewMode('rendered');
        setEditDraft(rec?.rawMarkdown || rec?.rawText || '');
        const flagged = (rec?.diagnostics?.visualPagesDetected || []).map((v) => v.pageNumber);
        setSelectedRefinePages(flagged);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, article?.id]);

  // Manage ephemeral same-origin Blob URL lifecycle cleanly to avoid leaks
  useEffect(() => {
    if (!rawRecord?.hasPdf || !rawRecord.pdfBlob) {
      setPdfObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(rawRecord.pdfBlob);
    setPdfObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [rawRecord]);

  // Close on Escape key
  useEffect(() => {
    if (!article) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [article, onClose]);

  const markdownContent = rawRecord?.rawMarkdown || rawRecord?.rawText || '';
  const outline = useMemo(
    () => extractOutline(rawRecord?.rawMarkdown || rawRecord?.rawText || '').filter((o) => !isNoiseHeading(o.text)),
    [rawRecord]
  );
  const markdownLength = rawRecord?.rawMarkdownLength || rawRecord?.rawTextLength || markdownContent.length;
  const markdownSource =
    rawRecord?.markdownSource || article?.markdownSource || (markdownContent ? 'legacy_text' : undefined);

  const matchCount = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q || !markdownContent) return 0;
    const hay = markdownContent.toLowerCase();
    let count = 0;
    let idx = 0;
    while ((idx = hay.indexOf(q, idx)) !== -1) {
      count++;
      idx += q.length;
    }
    return count;
  }, [searchTerm, markdownContent]);

  const filteredLinesPreview = useMemo(() => {
    if (!markdownContent) return '';
    const q = searchTerm.trim().toLowerCase();
    if (!q) return markdownContent;
    const lines = markdownContent.split('\n');
    const matched: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(q)) {
        const start = Math.max(0, i - 1);
        const end = Math.min(lines.length - 1, i + 1);
        matched.push(lines.slice(start, end + 1).join('\n'));
      }
    }
    return matched.length > 0
      ? matched.join('\n\n────────────────────────\n\n')
      : pick(
          'Nenhuma ocorrência encontrada no documento Markdown.',
          'No matches found in the Markdown document.'
        );
  }, [markdownContent, searchTerm, pick]);

  if (!article) return null;

  const diag = rawRecord?.diagnostics || article.rawDiagnostics;
  const slug = sanitizeFilenameSlug(`${article.id}_${article.title}`, article.id);
  const visualSignals = diag?.visualPagesDetected || [];
  const aiRefinedPages = diag?.aiRefinedPages || [];
  const refining = refiningMode !== 'none';
  const hasUnrefinedVisualPages =
    markdownSource !== 'ai_multimodal' &&
    visualSignals.length > 0 &&
    aiRefinedPages.length < visualSignals.length;
  const needsAiRecovery =
    markdownSource !== 'ai_multimodal' &&
    markdownSource !== 'hybrid_ai' &&
    Boolean(
      diag &&
        (diag.integrityStatus === 'corrupted_encoding' ||
          diag.integrityStatus === 'scanned_or_empty')
    );

  const handleDownloadPdf = () => {
    if (!rawRecord?.pdfBlob) return;
    const filename = rawRecord.pdfFilename || `${slug}.pdf`;
    triggerBlobDownload(rawRecord.pdfBlob, filename);
  };

  const handleDownloadMd = () => {
    if (!markdownContent) return;
    const blob = new Blob([markdownContent], { type: 'text/markdown;charset=utf-8' });
    triggerBlobDownload(blob, `${slug}.md`);
  };

  const handleCopyMarkdown = () => {
    if (!markdownContent || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(markdownContent);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleTriggerVisualPagesRefine = async (explicitPages?: number[]) => {
    if (!onRefineVisualPagesWithAi || !article || refining) return;
    const pagesToRefine =
      explicitPages && explicitPages.length > 0
        ? explicitPages
        : selectedRefinePages.length > 0
        ? selectedRefinePages
        : visualSignals.map((v) => v.pageNumber);
    if (pagesToRefine.length === 0) return;
    setRefineError(null);
    setRefiningMode('visual_pages');
    try {
      const updated = await onRefineVisualPagesWithAi(article, pagesToRefine);
      if (updated) {
        setRawRecord(updated);
        setEditDraft(updated.rawMarkdown || updated.rawText || '');
        setActiveTab('markdown');
        setMarkdownViewMode('rendered');
      }
    } catch (err) {
      setRefineError(
        err instanceof Error
          ? err.message
          : pick(
              'Falha ao refinar páginas selecionadas com IA.',
              'Failed to refine selected pages with AI.'
            )
      );
    } finally {
      setRefiningMode('none');
    }
  };

  const handleSaveManualEdit = async () => {
    if (!onSaveEditedMarkdown || !article || savingEdit) return;
    setSavingEdit(true);
    setRefineError(null);
    try {
      const updated = await onSaveEditedMarkdown(article, editDraft);
      if (updated) {
        setRawRecord(updated);
        setMarkdownViewMode('rendered');
      }
    } catch (err) {
      setRefineError(
        err instanceof Error
          ? err.message
          : pick('Falha ao salvar edição manual do Markdown.', 'Failed to save manual Markdown edit.')
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleRefinePage = (pageNum: number) => {
    setSelectedRefinePages((prev) =>
      prev.includes(pageNum)
        ? prev.filter((p) => p !== pageNum)
        : [...prev, pageNum].sort((a, b) => a - b)
    );
  };

  const handleTriggerFullPdfRefine = async () => {
    if (!onRefineMarkdownWithAi || !article || refining) return;
    setRefineError(null);
    setRefiningMode('full_pdf');
    try {
      const updated = await onRefineMarkdownWithAi(article);
      if (updated) {
        setRawRecord(updated);
        setActiveTab('markdown');
        setMarkdownViewMode('rendered');
      }
    } catch (err) {
      setRefineError(
        err instanceof Error
          ? err.message
          : pick(
              'Falha ao refinar o documento completo para Markdown via IA.',
              'Failed to refine full PDF to Markdown with AI.'
            )
      );
    } finally {
      setRefiningMode('none');
    }
  };

  const sourceOriginLabel =
    markdownSource === 'local_docling'
      ? pick('IBM Docling Local (0 tokens)', 'IBM Docling Local (0 tokens)')
      : markdownSource === 'arxiv_html'
      ? pick('arXiv LaTeX HTML · 0 tokens', 'arXiv LaTeX HTML · 0 tokens')
      : markdownSource === 'hybrid_ai'
      ? pick(
          `Híbrido · ${aiRefinedPages.length}/${diag?.pageCount || '?'} págs via IA`,
          `Hybrid · ${aiRefinedPages.length}/${diag?.pageCount || '?'} AI pages`
        )
      : markdownSource === 'ai_multimodal'
      ? pick('IA Multimodal (Completo)', 'Multimodal AI (Full)')
      : markdownSource === 'local_library'
      ? pick('Biblioteca Local · 0 tokens', 'Local Library · 0 tokens')
      : pick('Texto Legado', 'Legacy Text');

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0F172A]/45 flex items-center justify-center p-0 sm:p-2"
      role="dialog"
      aria-modal="true"
      aria-label={pick('Visualizador do Documento (PDF e Markdown)', 'Document Viewer (PDF & Markdown)')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-[#E2E8F0] sm:rounded-lg w-full max-w-[1800px] h-[100dvh] sm:h-[calc(100dvh-1rem)] flex flex-col overflow-hidden">
        {/* Header: Title + Baixar PDF + Close (single compact row) */}
        <div className="px-4 py-2 border-b border-[#E2E8F0] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm sm:text-[15px] font-semibold text-[#0F172A] truncate" title={article.title}>
              {article.title}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#64748B] font-mono tabular-nums">
              <span>{article.id}</span>
              {rawRecord?.pdfSizeBytes ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatBytes(rawRecord.pdfSizeBytes)}</span>
                </>
              ) : null}
              {markdownContent ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{sourceOriginLabel}</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {rawRecord?.hasPdf && rawRecord.pdfBlob && (
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{pick('Baixar PDF', 'Download PDF')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={pick('Fechar visualizador', 'Close viewer')}
              className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md hover:bg-[#F1F5F9]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mode Tabs + reading controls (one row); metrics are collapsed behind "Detalhes" */}
        <div className="px-4 py-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#E2E8F0]/80">
            <button
              type="button"
              disabled={!rawRecord?.hasPdf || !pdfObjectUrl}
              onClick={() => setActiveTab('pdf')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'pdf'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A] disabled:opacity-40 disabled:cursor-not-allowed'
              }`}
            >
              {pick('PDF Original', 'Original PDF')}
            </button>
            <button
              type="button"
              disabled={!markdownContent}
              onClick={() => setActiveTab('markdown')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'markdown'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A] disabled:opacity-40 disabled:cursor-not-allowed'
              }`}
            >
              {pick('Markdown (.MD)', 'Markdown (.MD)')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
              {diag?.integrityStatus === 'ok' ? (
                <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-[#15803D] font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {pick('Íntegro', 'Intact')}
                </span>
              ) : diag ? (
                <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-[#B45309] font-medium">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {diag.integrityStatus === 'corrupted_encoding'
                    ? `${diag.corruptedGlyphPct}% ${pick('glifos quebrados', 'broken glyphs')}`
                    : diag.integrityStatus === 'scanned_or_empty'
                    ? pick('PDF escaneado', 'Scanned PDF')
                    : pick('Cobertura parcial', 'Partial coverage')}
                </span>
              ) : null}
            {activeTab === 'markdown' && markdownViewMode === 'rendered' && (
              <>
                {outline.length > 1 && (
                  <button
                    type="button"
                    onClick={() => (isNarrow ? setOutlineOpen((v) => !v) : updatePrefs({ showOutline: !prefs.showOutline }))}
                    aria-pressed={isNarrow ? outlineOpen : prefs.showOutline}
                    title={pick('Mostrar/ocultar índice', 'Show/hide outline')}
                    className={`inline-flex items-center gap-1.5 h-7 px-2 text-xs font-medium rounded-md border transition-colors ${
                      (isNarrow ? outlineOpen : prefs.showOutline)
                        ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]'
                        : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <ListTree className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{pick('Índice', 'Outline')}</span>
                  </button>
                )}

                <div className="inline-flex items-center rounded-md border border-[#CBD5E1] bg-white overflow-hidden" role="group" aria-label={pick('Tamanho do texto', 'Text size')}>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ zoom: prefs.zoom - READER_ZOOM_STEP })}
                    disabled={prefs.zoom <= READER_ZOOM_MIN}
                    aria-label={pick('Diminuir texto', 'Decrease text size')}
                    className="h-7 w-7 inline-flex items-center justify-center text-[#475569] hover:bg-[#F1F5F9] disabled:opacity-40"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ zoom: DEFAULT_READER_PREFS.zoom })}
                    title={pick('Restaurar tamanho', 'Reset size')}
                    className="h-7 min-w-[3rem] px-1 text-[11px] font-mono tabular-nums text-[#334155] hover:bg-[#F1F5F9]"
                  >
                    {prefs.zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ zoom: prefs.zoom + READER_ZOOM_STEP })}
                    disabled={prefs.zoom >= READER_ZOOM_MAX}
                    aria-label={pick('Aumentar texto', 'Increase text size')}
                    className="h-7 w-7 inline-flex items-center justify-center text-[#475569] hover:bg-[#F1F5F9] disabled:opacity-40"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>

                <label className="inline-flex items-center gap-1 text-[11px] text-[#475569]">
                  <AlignJustify className="w-3.5 h-3.5" />
                  <span className="sr-only">{pick('Largura do texto', 'Text width')}</span>
                  <select
                    value={prefs.width}
                    onChange={(e) => updatePrefs({ width: e.target.value as ReaderWidth })}
                    className="h-7 rounded-md border border-[#CBD5E1] bg-white px-1.5 text-xs text-[#334155] focus:outline-none focus:border-[#1D4ED8]"
                  >
                    <option value="narrow">{pick('Estreita', 'Narrow')}</option>
                    <option value="normal">{pick('Normal', 'Normal')}</option>
                    <option value="wide">{pick('Larga', 'Wide')}</option>
                    <option value="full">{pick('Tela cheia', 'Full width')}</option>
                  </select>
                </label>
              </>
            )}

            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              aria-expanded={detailsOpen}
              className="inline-flex items-center gap-1 h-7 px-2 text-xs font-medium rounded-md border border-[#CBD5E1] bg-white text-[#475569] hover:bg-[#F8FAFC]"
            >
              {pick('Detalhes', 'Details')}
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${detailsOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>
        </div>

        {detailsOpen && diag && (
          <div className="px-4 py-2 border-b border-[#E2E8F0] bg-white shrink-0">
            {diag && (
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums text-[#475569]">
                <span>
                  {diag.extractedPages}/{diag.pageCount} {pick('pág', 'pages')}
                </span>
                <span aria-hidden="true">·</span>
                <span>{markdownLength.toLocaleString('en-US')} chars</span>
                {typeof diag.headingCount === 'number' && diag.headingCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {diag.headingCount} {pick('títulos', 'headings')}
                    </span>
                  </>
                )}
                {typeof diag.tableRowCount === 'number' && diag.tableRowCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {diag.tableRowCount} {pick('linhas tab.', 'table rows')}
                    </span>
                  </>
                )}
                {typeof diag.formulaCount === 'number' && diag.formulaCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {diag.formulaCount} {pick('fórmulas', 'formulas')}
                    </span>
                  </>
                )}
                {aiRefinedPages.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#1D4ED8]">
                      {pick('IA págs.', 'AI pp.')} {aiRefinedPages.join(', ')}
                    </span>
                  </>
                )}
                {typeof diag.removedSpuriousLinksCount === 'number' &&
                  diag.removedSpuriousLinksCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {diag.removedSpuriousLinksCount}{' '}
                        {pick('links limpos', 'links cleaned')}
                      </span>
                    </>
                  )}
                <span aria-hidden="true">·</span>
                <span>
                  {pick('cobertura', 'coverage')}: {diag.charCoveragePct}%
                </span>
                <span aria-hidden="true">·</span>
                {diag.integrityStatus === 'ok' ? (
                  <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {pick('Íntegro', 'Intact')}
                  </span>
                ) : diag.integrityStatus === 'corrupted_encoding' ? (
                  <span className="inline-flex items-center gap-1 text-[#B45309] font-medium">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {diag.corruptedGlyphPct}% {pick('glifos quebrados', 'broken glyphs')}
                  </span>
                ) : diag.integrityStatus === 'scanned_or_empty' ? (
                  <span className="inline-flex items-center gap-1 text-[#B45309] font-medium">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {pick('PDF escaneado', 'Scanned PDF')}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[#B91C1C] font-medium">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {pick('Cobertura parcial', 'Partial coverage')}
                  </span>
                )}
              </div>
            )}
  
          </div>
        )}

        {/* Visual / Corrupted Pages Selective AI Banner */}
        {(needsAiRecovery || hasUnrefinedVisualPages) && (
          <div className="px-5 py-2.5 bg-[#FFFBEB] border-b border-[#FDE68A] flex flex-wrap items-center justify-between gap-3 text-xs text-[#92400E] shrink-0">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309]" />
              <span>
                {needsAiRecovery
                  ? pick(
                      `Este PDF possui páginas com fonte corrompida ou escaneadas (${diag?.corruptedGlyphPct ?? 0}%). Somente as páginas afetadas serão enviadas ao modelo selecionado para reconstrução em Markdown.`,
                      `This PDF has corrupted-font or scanned pages (${diag?.corruptedGlyphPct ?? 0}%). Only affected pages will be sent to the selected model for Markdown recovery.`
                    )
                  : pick(
                      `Detectadas ${visualSignals.length} página(s) com figuras, tabelas ou fórmulas (págs. ${visualSignals.map((v) => v.pageNumber).join(', ')}). Clique para refinar somente essas páginas com o modelo da barra superior sem enviar o texto completo.`,
                      `Detected ${visualSignals.length} page(s) with figures, tables, or formulas (pp. ${visualSignals.map((v) => v.pageNumber).join(', ')}). Click to refine only those pages with the selected model without sending full prose.`
                    )}
              </span>
            </div>
            {onRefineVisualPagesWithAi && rawRecord?.hasPdf && rawRecord.pdfBlob && (
              <button
                type="button"
                disabled={refining || !aiEnabled}
                onClick={() => void handleTriggerVisualPagesRefine()}
                title={
                  !aiEnabled
                    ? pick('Configure um provedor de IA nas Configurações para usar o refinamento opcional.', 'Configure an AI provider in Settings to use optional refinement.')
                    : undefined
                }
                className="inline-flex items-center gap-1.5 h-7 px-3 text-xs font-medium text-[#92400E] bg-white border border-[#F59E0B]/60 rounded-md hover:bg-[#FEF3C7] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {refiningMode === 'visual_pages' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {pick('Refinando páginas...', 'Refining pages...')}
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    {pick(
                      `Refinar ${visualSignals.length || ''} Pág(s) Visuais (IA)`.trim(),
                      `Refine ${visualSignals.length || ''} Visual Page(s) (AI)`.trim()
                    )}
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {refineError && (
          <div className="px-5 py-2.5 bg-[#FEF2F2] border-b border-[#FECACA] flex items-center justify-between gap-2 text-xs text-[#991B1B] shrink-0">
            <span className="truncate">{refineError}</span>
            <button
              type="button"
              onClick={() => setRefineError(null)}
              className="text-xs font-medium underline shrink-0"
            >
              {pick('Fechar', 'Dismiss')}
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col bg-white">
          {loading ? (
            <div className="flex-1 flex items-center justify-center text-xs text-[#64748B]">
              {pick('Carregando arquivo salvo localmente...', 'Loading locally saved file...')}
            </div>
          ) : !rawRecord ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[#64748B]">
              <FileText className="w-6 h-6 text-[#94A3B8]" />
              <p className="font-medium text-[#334155]">
                {pick(
                  'Arquivo não encontrado no armazenamento local deste navegador.',
                  'File not found in this browser local storage.'
                )}
              </p>
              <p className="max-w-md">
                {pick(
                  'Clique em Baixar OA ou Enviar PDF na etapa 2. Baixar Artigos para arquivar o PDF original e gerar o Markdown (.md).',
                  'Click Fetch OA or Upload PDF in Stage 2 to archive the original PDF and generate Markdown (.md).'
                )}
              </p>
            </div>
          ) : activeTab === 'pdf' && pdfObjectUrl ? (
            <iframe
              // FitH fills the width of the window and hides the thumbnail pane, which is what makes a PDF readable
              // on a laptop screen. Chrome and Edge honor these open parameters; other viewers simply ignore them.
              src={`${pdfObjectUrl}#view=FitH&navpanes=0&pagemode=none`}
              title={article.title}
              className="flex-1 w-full min-h-0 border-0 bg-[#F1F5F9]"
            />
          ) : (
            <div className="flex-1 min-h-0 flex flex-col">
              {/* Markdown Tab Toolbar: Rendered/Source toggle + Search + Optional AI Refine + Copy + Download .MD */}
              <div className="px-4 py-1.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 bg-white shrink-0">
                <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                  <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md bg-[#F1F5F9] border border-[#E2E8F0] shrink-0">
                    <button
                      type="button"
                      onClick={() => setMarkdownViewMode('rendered')}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                        markdownViewMode === 'rendered'
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {pick('Renderizado', 'Rendered')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMarkdownViewMode('source')}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                        markdownViewMode === 'source'
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {pick('Código .MD', '.MD Source')}
                    </button>
                  </div>

                  {markdownViewMode === 'source' && (
                    <div className="flex items-center gap-2 flex-1 min-w-[200px] max-w-md relative">
                      <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder={pick(
                          'Buscar termo no documento .md...',
                          'Search inside .md document...'
                        )}
                        className="w-full h-8 pl-8 pr-3 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
                      />
                      {searchTerm.trim() && (
                        <span className="text-[11px] font-mono tabular-nums text-[#475569] whitespace-nowrap">
                          {matchCount} {pick('ocorrências', 'matches')}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {onSaveEditedMarkdown && (
                    <button
                      type="button"
                      onClick={() => {
                        if (markdownViewMode === 'edit') {
                          setMarkdownViewMode('rendered');
                        } else {
                          setEditDraft(markdownContent);
                          setMarkdownViewMode('edit');
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        markdownViewMode === 'edit'
                          ? 'bg-[#0F172A] text-white border-[#0F172A]'
                          : 'bg-white text-[#334155] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      {markdownViewMode === 'edit'
                        ? pick('Ver Preview', 'Preview')
                        : pick('Editar .MD (Local)', 'Edit .MD (Local)')}
                    </button>
                  )}

                  {toolsOpen && (
                    <>
                      {onRefineVisualPagesWithAi &&
                        rawRecord?.hasPdf &&
                        rawRecord.pdfBlob && (
                          <button
                            type="button"
                            disabled={refining || !aiEnabled || selectedRefinePages.length === 0}
                            onClick={() => void handleTriggerVisualPagesRefine(selectedRefinePages)}
                            title={
                              !aiEnabled
                                ? pick('Ative um provedor de IA nas Configurações para usar o refinamento opcional.', 'Enable an AI provider in Settings to use optional refinement.')
                                : pick(
                                    `Envia somente as páginas selecionadas (${selectedRefinePages.join(', ') || 'nenhuma'}) + rascunho local para a IA`,
                                    `Sends ONLY the selected pages (${selectedRefinePages.join(', ') || 'none'}) + local draft to AI`
                                  )
                            }
                            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                          >
                            {refiningMode === 'visual_pages' ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                {pick('Refinando págs...', 'Refining pp...')}
                              </>
                            ) : (
                              <>
                                <RefreshCw className="w-3.5 h-3.5" />
                                {pick(
                                  `Refinar ${selectedRefinePages.length} Pág(s) (IA)`,
                                  `Refine ${selectedRefinePages.length} Page(s) (AI)`
                                )}
                              </>
                            )}
                          </button>
                        )}
    
                      {onRefineMarkdownWithAi && rawRecord?.hasPdf && rawRecord.pdfBlob && (
                        <button
                          type="button"
                          disabled={refining || !aiEnabled}
                          onClick={handleTriggerFullPdfRefine}
                          title={pick(
                            'Opcional: envia o PDF inteiro ao modelo selecionado para transcrição integral',
                            'Optional: sends the full PDF to the selected model for complete transcription'
                          )}
                          className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-[#475569] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          {refiningMode === 'full_pdf' ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                              {pick('Refinando PDF...', 'Refining PDF...')}
                            </>
                          ) : (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
                              {pick('PDF Completo (IA)', 'Full PDF (AI)')}
                            </>
                          )}
                        </button>
                      )}
    
                    </>
                  )}

                  {(onRefineVisualPagesWithAi || onRefineMarkdownWithAi) && rawRecord?.hasPdf && rawRecord.pdfBlob && (
                    <button
                      type="button"
                      onClick={() => setToolsOpen((v) => !v)}
                      aria-expanded={toolsOpen}
                      title={pick('Refino por IA e seleção de páginas', 'AI refinement and page selection')}
                      className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        toolsOpen
                          ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]'
                          : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                      {pick('Refino IA', 'AI refine')}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCopyMarkdown}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap shrink-0"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#15803D]" />
                        {pick('Copiado', 'Copied')}
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        {pick('Copiar .MD', 'Copy .MD')}
                      </>
                    )}
                  </button>

                  {markdownContent && (
                    <button
                      type="button"
                      onClick={handleDownloadMd}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
                    >
                      <FileDown className="w-3.5 h-3.5 text-[#475569]" />
                      {pick('Baixar .MD (Auditoria)', 'Download .MD (Audit)')}
                    </button>
                  )}
                </div>
              </div>

              {/* Optional per-page selector strip for targeted AI refinement */}
              {toolsOpen && rawRecord?.hasPdf && rawRecord.pdfBlob && (diag?.pageCount || 0) > 0 && (
                <div className="px-4 py-1.5 border-b border-[#F1F5F9] bg-[#F8FAFC] flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                  <span className="font-medium text-[#475569] mr-1">
                    {pick('Páginas para refino opcional:', 'Pages for optional refine:')}
                  </span>
                  {Array.from({ length: Math.min(diag?.pageCount || 0, 40) }, (_, i) => i + 1).map(
                    (p) => {
                      const isFlagged = visualSignals.some((s) => s.pageNumber === p);
                      const isSelected = selectedRefinePages.includes(p);
                      const isRefined = aiRefinedPages.includes(p);
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => toggleRefinePage(p)}
                          title={
                            isFlagged
                              ? pick('Fórmula/tabela/figura detectada nesta página', 'Formula/table/figure detected on this page')
                              : pick('Clique para incluir/remover esta página no refino opcional', 'Click to toggle this page for optional refinement')
                          }
                          className={`px-2 py-0.5 rounded border font-mono transition-colors ${
                            isSelected
                              ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                              : isRefined
                              ? 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]'
                              : isFlagged
                              ? 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]'
                              : 'bg-white text-[#64748B] border-[#E2E8F0] hover:border-[#CBD5E1]'
                          }`}
                        >
                          {p}
                          {isFlagged ? '★' : ''}
                        </button>
                      );
                    }
                  )}
                  {(diag?.invalidFormulaCount || 0) > 0 && (
                    <span className="ml-auto text-[11px] font-medium text-[#B45309]">
                      {pick(
                        `${diag?.invalidFormulaCount} fórmula(s) com alerta KaTeX`,
                        `${diag?.invalidFormulaCount} formula(s) with KaTeX warning`
                      )}
                    </span>
                  )}
                </div>
              )}

              {/* Markdown Content Area */}
              {markdownViewMode === 'edit' ? (
                <div className="flex-1 min-h-0 flex flex-col p-4 gap-3 bg-[#F8FAFC]">
                  <div className="flex items-center justify-between gap-2 text-xs text-[#475569]">
                    <span>
                      {pick(
                        'Edite o Markdown diretamente (0 tokens). Use $...$ para fórmulas inline e $$ em linhas próprias para equações em bloco.',
                        'Edit Markdown directly (0 tokens). Use $...$ for inline math and $$ on own lines for block equations.'
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={() => void handleSaveManualEdit()}
                      className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-semibold text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingEdit
                        ? pick('Salvando...', 'Saving...')
                        : pick('Salvar .MD Local', 'Save Local .MD')}
                    </button>
                  </div>
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    spellCheck={false}
                    className="flex-1 w-full p-4 font-mono text-xs leading-relaxed text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md resize-none focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              ) : markdownViewMode === 'rendered' ? (
                <MarkdownReader
                  markdown={markdownContent}
                  prefs={prefs}
                  pdfBlob={rawRecord?.pdfBlob}
                  outline={readerOutline}
                  onOutlineChange={setReaderOutline}
                  activeHeadingId={activeHeadingId}
                  onActiveHeadingChange={setActiveHeadingId}
                  jumpTo={jumpTo}
                  onJump={(id) => setJumpTo({ id, nonce: Date.now() })}
                  outlineOpen={outlineOpen}
                  onCloseOutline={() => setOutlineOpen(false)}
                  isNarrow={isNarrow}
                />
              ) : (
                <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-5 bg-[#F8FAFC]/50">
                  <pre
                    style={{ fontSize: `${Math.round(12 * (prefs.zoom / 100))}px` }}
                    className="mx-auto max-w-5xl whitespace-pre-wrap break-words font-mono leading-relaxed text-[#0F172A]"
                  >
                    {filteredLinesPreview}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
