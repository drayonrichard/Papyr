import React, { useRef, useState, useEffect } from 'react';
import {
  X,
  ExternalLink,
  Download,
  RefreshCw,
  Check,
  AlertCircle,
  AlertTriangle,
  FileText,
  Sparkles,
  CheckCircle2,
  MinusCircle,
  XCircle,
  ShieldCheck,
  Award,
  Eye,
} from 'lucide-react';
import type { ArticleRecord, DiscussionScope, ValidationVerdict } from '../types';
import { sanitizeExternalHref } from '../utils/sheetParser';
import {
  INVARIANT_SECTION_LABELS,
  formatCoherenceStatusLabel,
  formatContentSourceLabel,
  formatEvidenceSectionLabel,
  formatVerdictLabel,
  useI18n,
} from '../i18n/I18nContext';

interface ArticleDrawerProps {
  article: ArticleRecord | null;
  onClose: () => void;
  onUpdateArticle: (id: string, patch: Partial<ArticleRecord>) => void;
  onScrapeAndAnalyze: (article: ArticleRecord) => Promise<void>;
  onAnalyzeOnly: (
    article: ArticleRecord,
    conclusionOverride?: string,
    useAbstract?: boolean
  ) => Promise<void>;
  onValidateQuestions?: (article: ArticleRecord) => Promise<void>;
  hasActiveValidationQuestions?: boolean;
  onOpenRawViewer?: (article: ArticleRecord) => void;
  onExtractSectionsFromRaw?: (article: ArticleRecord) => Promise<void>;
  onGoToDownload?: () => void;
}

export const ArticleDrawer: React.FC<ArticleDrawerProps> = ({
  article,
  onClose,
  onUpdateArticle,
  onScrapeAndAnalyze,
  onAnalyzeOnly,
  onValidateQuestions,
  hasActiveValidationQuestions = false,
  onOpenRawViewer,
  onExtractSectionsFromRaw,
  onGoToDownload,
}) => {
  const { lang, pick } = useI18n();
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const openArticleIdRef = useRef<string | null>(null);
  openArticleIdRef.current = article?.id ?? null;

  useEffect(() => {
    if (article) {
      setDrawerError(null);
    }
  }, [article?.id]);

  if (!article) return null;

  const safeOriginalUrl = sanitizeExternalHref(article.url || article.doi);
  const safeResolvedUrl = sanitizeExternalHref(article.resolvedUrl);
  const isBusy =
    article.scrapeStatus === 'downloading' ||
    article.scrapeStatus === 'uploading_pdf' ||
    article.scrapeStatus === 'scraping' ||
    article.scrapeStatus === 'analyzing' ||
    article.questionValidation?.status === 'validating';

  const scopeFullLabels: Record<DiscussionScope, string> = {
    broader_discussion: pick(
      'Broader Discussion (Discussão Abrangente)',
      'Broader Discussion'
    ),
    single_task: pick(
      'Single Statements or Tasks (Tarefa Pontual)',
      'Single Statements or Tasks'
    ),
    out_of_scope: pick(
      'Fora do Escopo (Reprovado na Triagem)',
      'Out of Scope (Failed Screening)'
    ),
  };

  const handleRunAnalysisFromSaved = async () => {
    const targetId = article.id;
    setDrawerError(null);
    try {
      await onScrapeAndAnalyze(article);
    } catch (err) {
      if (openArticleIdRef.current === targetId) {
        setDrawerError(
          err instanceof Error
            ? err.message
            : pick('Erro ao analisar artigo.', 'Failed to analyze article.')
        );
      }
    }
  };

  const handleAnalyzeWithAbstractFallback = async () => {
    const targetId = article.id;
    setDrawerError(null);
    if (!article.abstract || article.abstract.trim().length < 40) {
      setDrawerError(
        pick(
          'Este artigo não possui Abstract suficiente na planilha.',
          'This article does not have a sufficiently long Abstract in the spreadsheet.'
        )
      );
      return;
    }
    try {
      onUpdateArticle(targetId, {
        conclusionText: article.abstract,
        contentSource: 'abstract_only',
        scrapeNote: 'Analyzed using spreadsheet Abstract due to full-text unavailability.',
      });
      await onAnalyzeOnly(article, article.abstract, true);
    } catch (err) {
      if (openArticleIdRef.current === targetId) {
        setDrawerError(
          err instanceof Error
            ? err.message
            : pick('Erro ao analisar Abstract.', 'Failed to analyze Abstract.')
        );
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0F172A]/30">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 w-full max-w-2xl bg-white h-full border-l border-[#E2E8F0] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B] font-mono tabular-nums">
              <span>{article.id}</span>
              <span aria-hidden="true">·</span>
              <span>
                {pick('Linha', 'Row')} {article.rowIndex}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatContentSourceLabel(article.contentSource, lang)}</span>
              {typeof article.citationCount === 'number' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {article.citationCount} {pick('citações', 'citations')}
                  </span>
                </>
              )}
              {article.scoreBreakdown && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-[#1D4ED8]">
                    Score {article.scoreBreakdown.totalScore}/100
                  </span>
                </>
              )}
            </div>
            <h2 className="mt-1 text-base font-semibold text-[#0F172A] leading-snug">
              {article.title}
            </h2>
            <p className="mt-1 text-xs text-[#475569] truncate">
              {[article.authors, article.year, article.venue].filter(Boolean).join(' · ') ||
                pick('Metadados mínimos', 'Minimal metadata')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={pick('Fechar painel do artigo', 'Close article drawer')}
            className="p-2 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded-md transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Quick Links & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0]">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              {safeOriginalUrl && (
                <a
                  href={safeOriginalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-[#1D4ED8] hover:underline font-medium"
                >
                  {pick('Abrir fonte original', 'Open original source')}
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {safeResolvedUrl && safeResolvedUrl !== safeOriginalUrl && (
                <a
                  href={safeResolvedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-[#15803D] hover:underline font-medium"
                >
                  {pick('Abrir versão Open-Access', 'Open Open-Access version')}
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {article.doi && (
                <span className="font-mono text-[#64748B]">DOI: {article.doi}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={handleRunAnalysisFromSaved}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Sparkles className={`w-3.5 h-3.5 ${article.scrapeStatus === 'analyzing' ? 'animate-spin' : ''}`} />
                {article.scrapeStatus === 'analyzing'
                  ? pick('Analisando (EN)...', 'Analyzing (EN)...')
                  : pick('Analisar e Classificar', 'Analyze & Classify')}
              </button>
              {article.abstract && article.scrapeStatus === 'paywall' && !article.rawDownloaded && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleAnalyzeWithAbstractFallback}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  {pick('Usar Abstract da Planilha', 'Use Sheet Abstract')}
                </button>
              )}
            </div>
          </div>

          {article.scrapeNote && (
            <div
              className={`p-3.5 rounded-md text-xs border ${
                article.scrapeStatus === 'paywall'
                  ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                  : article.scrapeStatus === 'error'
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                  : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]'
              }`}
            >
              {article.scrapeNote}
            </div>
          )}

          {drawerError && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{drawerError}</span>
            </div>
          )}

          {/* Compact Saved File Card with View PDF/.MD action */}
          <div className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <p className="font-semibold text-[#0F172A]">
                  {article.rawDownloaded
                    ? pick(
                        'Arquivo .MD / PDF salvo localmente (Etapa 2)',
                        'Structured .MD / PDF saved locally (Stage 2)'
                      )
                    : pick(
                        'Arquivo PDF / .MD ainda não baixado na Etapa 2',
                        'PDF / .MD file not yet downloaded in Stage 2'
                      )}
                </p>
                {article.rawDownloaded ? (
                  <p className="text-[#475569] font-mono tabular-nums">
                    {article.rawHasPdf
                      ? `PDF ${
                          article.rawPdfBytes
                            ? `(${(article.rawPdfBytes / 1024).toFixed(0)} KB)`
                            : ''
                        } + .MD`
                      : pick('Markdown (.md)', 'Markdown (.md)')}
                    {typeof (article.rawMarkdownLength ?? article.rawTextLength) === 'number' &&
                    (article.rawMarkdownLength ?? article.rawTextLength ?? 0) > 0
                      ? ` · ${(article.rawMarkdownLength ?? article.rawTextLength ?? 0).toLocaleString()} chars`
                      : ''}
                    {article.rawDiagnostics?.pageCount
                      ? ` · ${article.rawDiagnostics.pageCount}p`
                      : ''}
                    {typeof article.rawDiagnostics?.headingCount === 'number'
                      ? ` · ${article.rawDiagnostics.headingCount} ${pick('títulos', 'headings')}`
                      : ''}
                  </p>
                ) : (
                  <p className="text-[#64748B]">
                    {pick(
                      'Baixe ou envie o PDF deste artigo na Etapa 2 para visualizar o PDF/.MD e extrair as seções automaticamente durante a validação.',
                      'Download or upload this paper’s PDF in Stage 2 to inspect the PDF/.MD and automatically extract sections during validation.'
                    )}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {article.rawDownloaded && onOpenRawViewer && (
                  <button
                    type="button"
                    onClick={() => onOpenRawViewer(article)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Eye className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    {pick('Ver PDF/.MD', 'View PDF/.MD')}
                  </button>
                )}
                {!article.rawDownloaded && onGoToDownload && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onGoToDownload();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] border border-[#BFDBFE] bg-[#EFF6FF] rounded-md hover:bg-[#DBEAFE] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {pick('Ir para 2. Baixar Artigos', 'Go to 2. Download Articles')}
                  </button>
                )}
              </div>
            </div>

            {article.rawDownloaded &&
              (article.rawDiagnostics?.integrityStatus === 'corrupted_encoding' ||
                article.rawDiagnostics?.integrityStatus === 'scanned_or_empty') &&
              article.markdownSource !== 'hybrid_ai' &&
              article.markdownSource !== 'ai_multimodal' && (
                <div className="flex items-start gap-2 pt-2 border-t border-[#FDE68A] text-[#92400E]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#B45309]" />
                  <span>
                    {article.rawDiagnostics.integrityStatus === 'corrupted_encoding'
                      ? pick(
                          `Camada de texto do PDF com fonte/encoding corrompido (${article.rawDiagnostics.corruptedGlyphCount} glifos inválidos). Durante a validação, o PDF original preservado será refinado para .MD automaticamente.`,
                          `PDF text layer has corrupted font encoding (${article.rawDiagnostics.corruptedGlyphCount} broken glyphs). During validation, the preserved original PDF will be refined into .MD automatically.`
                        )
                      : pick(
                          'PDF escaneado ou sem camada de texto extraível. Durante a validação, o PDF original preservado será refinado para .MD automaticamente.',
                          'Scanned PDF or empty text layer. During validation, the preserved original PDF will be refined into .MD automatically.'
                        )}
                  </span>
                </div>
              )}
          </div>

          {/* AI Extraction & Classification Output (strictly in English) */}
          {article.analysis && (
            <section className="pt-5 border-t border-[#E2E8F0] space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    {pick('Síntese e Classificação da IA (EN)', 'AI Synthesis & Classification')}
                  </h3>
                  {article.analysis.modelUsed && (
                    <p className="mt-0.5 text-xs text-[#64748B] font-mono">
                      {pick('Modelo:', 'Model:')} {article.analysis.modelUsed}
                    </p>
                  )}
                </div>
              </div>

              {/* Coherence Warning if conclusion appears mismatched */}
              {article.analysis.coherenceWarning && (
                <div className="flex items-start gap-2.5 p-3.5 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      {pick('Alerta de coerência do texto raspado', 'Scraped text coherence warning')}
                    </p>
                    <p className="mt-0.5 leading-relaxed">{article.analysis.coherenceWarning}</p>
                  </div>
                </div>
              )}

              {/* 1st PDF Screening Protocol Block */}
              {article.analysis.classification && (
                <div className="p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-3.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2.5 border-b border-[#E2E8F0]">
                    <h4 className="text-xs font-semibold text-[#0F172A]">
                      {pick('Triagem do Protocolo (1º PDF)', 'Protocol Screening (1st PDF)')}
                    </h4>
                    <span className="text-xs font-medium text-[#1D4ED8]">
                      {scopeFullLabels[article.analysis.classification.discussionScope]}
                    </span>
                  </div>

                  {/* Screening Q1 & Q2 */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1">
                      <p className="font-medium text-[#0F172A]">
                        {pick(
                          'Q1 (Papel/implicações de GenAI no SDLC): ',
                          'Q1 (Role/implications of GenAI in SDLC): '
                        )}
                        <span
                          className={
                            article.analysis.classification.q1Pass
                              ? 'text-[#15803D]'
                              : 'text-[#B91C1C]'
                          }
                        >
                          {article.analysis.classification.q1Pass
                            ? pick('Aprovado', 'Pass')
                            : pick('Reprovado', 'Fail')}
                        </span>
                      </p>
                      <p className="text-[#475569] leading-relaxed">
                        {article.analysis.classification.q1Justification}
                      </p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium text-[#0F172A]">
                        {pick(
                          'Q2 (Ferramenta de apoio ao processo SDLC): ',
                          'Q2 (Tool supporting SDLC processes): '
                        )}
                        <span
                          className={
                            article.analysis.classification.q2Pass
                              ? 'text-[#15803D]'
                              : 'text-[#B91C1C]'
                          }
                        >
                          {article.analysis.classification.q2Pass
                            ? pick('Aprovado', 'Pass')
                            : pick('Reprovado', 'Fail')}
                        </span>
                      </p>
                      <p className="text-[#475569] leading-relaxed">
                        {article.analysis.classification.q2Justification}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Summary */}
              <div>
                <h4 className="text-xs font-semibold text-[#475569] mb-1.5">
                  {pick('Resumo da Conclusão (Inglês)', 'Conclusion Summary')}
                </h4>
                <p className="text-sm leading-relaxed text-[#334155]">{article.analysis.summary}</p>
              </div>

              {article.analysis.keyPoints.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-[#475569] mb-2">
                    {pick('Pontos Principais da Conclusão', 'Key Conclusion Points')}
                  </h4>
                  <ul className="space-y-1.5 text-sm text-[#0F172A] list-disc pl-5">
                    {article.analysis.keyPoints.map((pt, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {pt}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {article.analysis.sdlcPhases.length > 0 && (
                <div className="text-xs text-[#475569]">
                  <span className="font-semibold text-[#0F172A]">
                    {pick('Fases do SDLC: ', 'SDLC Phases: ')}
                  </span>
                  {article.analysis.sdlcPhases.join(' · ')}
                </div>
              )}

              {article.analysis.tetradSignals.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-[#475569] mb-2">
                    {pick('Sinais Identificados para a Tétrade', 'Identified Tetrad Signals')}
                  </h4>
                  <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                    {article.analysis.tetradSignals.map((sig, idx) => (
                      <div key={idx} className="p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0F172A]">{sig.item}</span>
                          <span className="font-mono text-[#475569] whitespace-nowrap">
                            {sig.quadrant} ·{' '}
                            {sig.relation === 'new'
                              ? pick('Novo', 'New')
                              : sig.relation === 'expands'
                              ? pick('Amplia', 'Expands')
                              : pick('Reforça', 'Reinforces')}
                          </span>
                        </div>
                        <p className="text-[#475569] leading-relaxed">{sig.evidence}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {article.analysis.tableSignals.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-[#475569] mb-2">
                    {pick('Impacto na Tabela Sintetizada', 'Impact on Synthesized Table')}
                  </h4>
                  <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                    {article.analysis.tableSignals.map((sig, idx) => (
                      <div key={idx} className="p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-[#0F172A]">
                            {sig.code}
                            {sig.suggestedTitle ? ` — ${sig.suggestedTitle}` : ''}
                          </span>
                          <span
                            className={
                              sig.requiresTextUpdate
                                ? 'text-[#1D4ED8] font-medium'
                                : 'text-[#64748B]'
                            }
                          >
                            {sig.requiresTextUpdate
                              ? pick('Sugere atualizar texto', 'Suggests text update')
                              : pick('Mantém texto base', 'Keeps baseline text')}
                          </span>
                        </div>
                        {sig.challengeEvidence && (
                          <p className="text-[#334155]">
                            <span className="font-medium">Challenge:</span> {sig.challengeEvidence}
                          </p>
                        )}
                        {sig.opportunityEvidence && (
                          <p className="text-[#334155]">
                            <span className="font-medium">Opportunity:</span>{' '}
                            {sig.opportunityEvidence}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {article.analysis.evidenceQuotes.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-[#475569] mb-2">
                    {pick('Trechos Literais da Conclusão', 'Verbatim Conclusion Quotes')}
                  </h4>
                  <div className="space-y-2">
                    {article.analysis.evidenceQuotes.map((quote, idx) => (
                      <blockquote
                        key={idx}
                        className="p-3 text-xs italic text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md leading-relaxed"
                      >
                        "{quote}"
                      </blockquote>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Unified Validator Results: Paper Score + Scientific Coherence + Custom Questions */}
          {(article.questionValidation || article.scoreBreakdown || hasActiveValidationQuestions) && (
            <section className="pt-5 border-t border-[#E2E8F0] space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    {pick(
                      'Validador Unificado: Perguntas, Coerência e Pontuação',
                      'Unified Validator: Questions, Coherence & Score'
                    )}
                  </h3>
                  {article.questionValidation?.fieldsEvaluated &&
                    article.questionValidation.fieldsEvaluated.length > 0 && (
                      <p className="mt-0.5 text-[11px] text-[#64748B]">
                        {pick('Seções consultadas:', 'Sections evaluated:')}{' '}
                        {article.questionValidation.fieldsEvaluated
                          .map((f) => INVARIANT_SECTION_LABELS[f])
                          .join(' · ')}
                        {article.questionValidation.modelUsed
                          ? ` · ${article.questionValidation.modelUsed}`
                          : ''}
                      </p>
                    )}
                </div>
                {onValidateQuestions && hasActiveValidationQuestions && (
                  <button
                    type="button"
                    disabled={article.questionValidation?.status === 'validating'}
                    onClick={() => {
                      void onValidateQuestions(article);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        article.questionValidation?.status === 'validating' ? 'animate-spin' : ''
                      }`}
                    />
                    {article.questionValidation?.status === 'validating'
                      ? pick('Validando...', 'Validating...')
                      : article.questionValidation?.answers?.length ||
                        article.questionValidation?.coherence
                      ? pick('Revalidar Artigo', 'Revalidate Paper')
                      : pick('Validar Artigo', 'Validate Paper')}
                  </button>
                )}
              </div>

              {/* Transparent 0-100 Composite Paper Score Card */}
              {article.scoreBreakdown && (
                <div className="p-3.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <p className="text-[#64748B] flex items-center gap-1">
                      <Award className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      {pick('Score Final', 'Composite Score')}
                    </p>
                    <p className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-[#1D4ED8]">
                      {article.scoreBreakdown.totalScore}
                      <span className="text-xs font-normal text-[#64748B]">/100</span>
                    </p>
                  </div>
                  <div>
                    <p className="text-[#64748B]">
                      {pick('Perguntas', 'Questions')} ({article.scoreBreakdown.effectiveWeights.questionsWeight}%)
                    </p>
                    <p className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[#0F172A]">
                      {article.scoreBreakdown.questionsScore !== null
                        ? `${article.scoreBreakdown.questionsScore}/100`
                        : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#64748B]">
                      {pick('Coerência', 'Coherence')} ({article.scoreBreakdown.effectiveWeights.coherenceWeight}%)
                    </p>
                    <p className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[#0F172A]">
                      {article.scoreBreakdown.coherenceScore !== null
                        ? `${article.scoreBreakdown.coherenceScore}/100`
                        : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#64748B]">
                      {pick('Citações', 'Citations')} ({article.scoreBreakdown.effectiveWeights.citationsWeight}%)
                    </p>
                    <p className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[#0F172A]">
                      {article.scoreBreakdown.citationScore !== null
                        ? `${article.scoreBreakdown.citationScore}/100 (${article.scoreBreakdown.citationCountUsed ?? 0})`
                        : '—'}
                    </p>
                  </div>
                </div>
              )}

              {/* Scientific Coherence Evaluation */}
              {article.questionValidation?.coherence && (
                <div className="border border-[#E2E8F0] rounded-md divide-y divide-[#E2E8F0]">
                  <div className="p-3.5 bg-[#F8FAFC] flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
                        {pick('Auditoria de Coerência Científica', 'Scientific Coherence Audit')}
                      </p>
                      <p className="mt-1 text-xs text-[#334155] leading-relaxed">
                        {article.questionValidation.coherence.overallSummary}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                        article.questionValidation.coherence.overallStatus === 'coherent'
                          ? 'text-[#15803D]'
                          : article.questionValidation.coherence.overallStatus === 'partial'
                          ? 'text-[#B45309]'
                          : 'text-[#B91C1C]'
                      }`}
                    >
                      {formatCoherenceStatusLabel(
                        article.questionValidation.coherence.overallStatus,
                        lang
                      )}
                    </span>
                  </div>

                  {article.questionValidation.coherence.dimensions.map((dim) => (
                    <div key={dim.criterionId} className="p-3 text-xs space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-medium text-[#0F172A]">
                          <span className="font-mono font-semibold mr-1.5">{dim.code}</span>
                          {dim.label}
                        </span>
                        <span
                          className={`font-semibold whitespace-nowrap shrink-0 ${
                            dim.status === 'coherent'
                              ? 'text-[#15803D]'
                              : dim.status === 'partial'
                              ? 'text-[#B45309]'
                              : 'text-[#B91C1C]'
                          }`}
                        >
                          {formatCoherenceStatusLabel(dim.status, lang)}
                        </span>
                      </div>
                      <p className="text-[#475569] leading-relaxed">{dim.justification}</p>
                      {dim.evidenceQuote && (
                        <blockquote className="p-2 text-[11px] italic text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded">
                          "{dim.evidenceQuote}"
                          {dim.evidenceSection && dim.evidenceSection !== 'none' && (
                            <span className="not-italic text-[#64748B] ml-1">
                              — {formatEvidenceSectionLabel(dim.evidenceSection, lang)}
                            </span>
                          )}
                        </blockquote>
                      )}
                    </div>
                  ))}

                  {article.questionValidation.coherence.coherenceGaps.length > 0 && (
                    <div className="p-3 bg-[#FFFBEB] text-xs space-y-1">
                      <p className="font-semibold text-[#92400E]">
                        {pick('Lacunas de coerência identificadas:', 'Identified coherence gaps:')}
                      </p>
                      <ul className="list-disc pl-4 text-[#92400E] space-y-0.5">
                        {article.questionValidation.coherence.coherenceGaps.map((gap, i) => (
                          <li key={i}>{gap}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {article.questionValidation?.status === 'error' &&
                article.questionValidation.errorNote && (
                  <div className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
                    {article.questionValidation.errorNote}
                  </div>
                )}

              {article.questionValidation?.answers &&
              article.questionValidation.answers.length > 0 ? (
                <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                  {article.questionValidation.answers.map((ans) => {
                    const verdictMeta: Record<
                      ValidationVerdict,
                      {
                        cls: string;
                        Icon: React.ComponentType<{ className?: string }>;
                      }
                    > = {
                      yes: { cls: 'text-[#15803D] font-semibold', Icon: CheckCircle2 },
                      partial: { cls: 'text-[#B45309] font-semibold', Icon: MinusCircle },
                      no: { cls: 'text-[#B91C1C] font-semibold', Icon: XCircle },
                    };
                    const meta = verdictMeta[ans.verdict];
                    const VerdictIcon = meta.Icon;

                    return (
                      <div key={ans.questionId} className="p-3.5 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-[#0F172A] mr-1.5">
                              {ans.questionCode}
                            </span>
                            <span className="font-medium text-[#0F172A]">
                              {ans.questionTextSnapshot}
                            </span>
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${meta.cls}`}
                          >
                            <VerdictIcon className="w-3.5 h-3.5" />
                            {formatVerdictLabel(ans.verdict, lang)}
                          </span>
                        </div>

                        <p className="text-[#334155] leading-relaxed">{ans.justification}</p>

                        {ans.evidenceQuote && (
                          <blockquote className="p-2.5 text-xs italic text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded leading-relaxed">
                            "{ans.evidenceQuote}"
                            {ans.evidenceSection && ans.evidenceSection !== 'none' && (
                              <span className="not-italic text-[11px] text-[#64748B] ml-1.5">
                                — {formatEvidenceSectionLabel(ans.evidenceSection, lang)}
                              </span>
                            )}
                          </blockquote>
                        )}

                        {ans.missingRequestedSections &&
                          ans.missingRequestedSections.length > 0 && (
                            <p className="text-[11px] text-[#B45309]">
                              {pick(
                                'Seções solicitadas ausentes neste artigo:',
                                'Requested sections missing in this article:'
                              )}{' '}
                              {ans.missingRequestedSections
                                .map((s) => INVARIANT_SECTION_LABELS[s])
                                .join(', ')}
                            </p>
                          )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                !article.questionValidation?.coherence && (
                  <p className="text-xs text-[#64748B]">
                    {pick(
                      'Este artigo ainda não foi avaliado no Validador Unificado.',
                      'This article has not been evaluated in the Unified Validator yet.'
                    )}
                  </p>
                )
              )}
            </section>
          )}

          {/* Manual Sampling Verification */}
          <section className="pt-5 border-t border-[#E2E8F0] space-y-3">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {pick('Inspeção Manual por Amostragem', 'Manual Sampling Verification')}
            </h3>
            <div className="flex flex-wrap items-center gap-5 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#334155]">
                <input
                  type="checkbox"
                  checked={article.inSample}
                  onChange={(e) =>
                    onUpdateArticle(article.id, { inSample: e.target.checked })
                  }
                  className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                {pick('Incluir na amostra de auditoria', 'Include in audit sample')}
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer text-[#334155]">
                <input
                  type="checkbox"
                  checked={article.manuallyVerified}
                  onChange={(e) =>
                    onUpdateArticle(article.id, {
                      manuallyVerified: e.target.checked,
                      inSample: e.target.checked ? true : article.inSample,
                    })
                  }
                  className="rounded border-[#CBD5E1] text-[#15803D] focus:ring-[#15803D]"
                />
                <span className="inline-flex items-center gap-1">
                  <Check className="w-3.5 h-3.5 text-[#15803D]" />
                  {pick('Verificado manualmente', 'Manually verified')}
                </span>
              </label>
            </div>

            <textarea
              rows={2}
              value={article.reviewerNote}
              onChange={(e) =>
                onUpdateArticle(article.id, { reviewerNote: e.target.value })
              }
              placeholder={pick(
                'Nota opcional do pesquisador sobre a confiabilidade da extração deste artigo...',
                'Optional researcher note on the extraction reliability of this article...'
              )}
              className="w-full p-2.5 text-xs text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
          </section>
        </div>
      </aside>
    </div>
  );
};
