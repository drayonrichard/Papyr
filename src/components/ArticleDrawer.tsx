import React, { useRef, useState, useEffect } from 'react';
import {
  X,
  ExternalLink,
  Upload,
  RefreshCw,
  Check,
  AlertCircle,
  AlertTriangle,
  FileText,
  Sparkles,
  CheckCircle2,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import type { ArticleRecord, DiscussionScope, ValidationVerdict } from '../types';
import { sanitizeExternalHref } from '../utils/sheetParser';
import {
  INVARIANT_SECTION_LABELS,
  formatContentSourceLabel,
  formatEvidenceSectionLabel,
  formatVerdictLabel,
  useI18n,
} from '../i18n/I18nContext';

interface ArticleDrawerProps {
  article: ArticleRecord | null;
  onClose: () => void;
  onUpdateArticle: (id: string, patch: Partial<ArticleRecord>) => void;
  onUploadManualPdf: (article: ArticleRecord, file: File) => void;
  onScrapeAndAnalyze: (article: ArticleRecord) => Promise<void>;
  onAnalyzeOnly: (
    article: ArticleRecord,
    conclusionOverride?: string,
    useAbstract?: boolean
  ) => Promise<void>;
  onValidateQuestions?: (article: ArticleRecord) => Promise<void>;
  hasActiveValidationQuestions?: boolean;
}

export const ArticleDrawer: React.FC<ArticleDrawerProps> = ({
  article,
  onClose,
  onUpdateArticle,
  onUploadManualPdf,
  onScrapeAndAnalyze,
  onAnalyzeOnly,
  onValidateQuestions,
  hasActiveValidationQuestions = false,
}) => {
  const { lang, pick } = useI18n();
  const [draftConclusion, setDraftConclusion] = useState('');
  const [draftMethodology, setDraftMethodology] = useState('');
  const [draftResume, setDraftResume] = useState('');
  const [showExtraSections, setShowExtraSections] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const openArticleIdRef = useRef<string | null>(null);
  openArticleIdRef.current = article?.id ?? null;

  useEffect(() => {
    if (article) {
      setDraftConclusion(article.conclusionText || '');
      setDraftMethodology(article.methodologyText || '');
      setDraftResume(article.resumeText || '');
      setDrawerError(null);
    }
  }, [article?.id, article?.conclusionText, article?.methodologyText, article?.resumeText]);

  if (!article) return null;

  const safeOriginalUrl = sanitizeExternalHref(article.url || article.doi);
  const safeResolvedUrl = sanitizeExternalHref(article.resolvedUrl);
  const isUploadingPdf = article.scrapeStatus === 'uploading_pdf';
  const isBusy =
    article.scrapeStatus === 'uploading_pdf' ||
    article.scrapeStatus === 'scraping' ||
    article.scrapeStatus === 'analyzing';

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

  const handleUploadPdf = (file?: File) => {
    if (!file) return;
    setDrawerError(null);
    if (pdfInputRef.current) pdfInputRef.current.value = '';
    onUploadManualPdf(article, file);
  };

  const handleRunManualAnalysis = async () => {
    const targetId = article.id;
    setDrawerError(null);
    const trimmed = draftConclusion.trim();
    if (trimmed.length < 40) {
      setDrawerError(
        pick(
          'Cole pelo menos 40 caracteres da seção de conclusão antes de analisar.',
          'Paste at least 40 characters of the conclusion section before analyzing.'
        )
      );
      return;
    }
    try {
      onUpdateArticle(targetId, {
        conclusionText: trimmed,
        contentSource:
          article.contentSource === 'none' || article.contentSource === 'abstract_only'
            ? 'manual_text'
            : article.contentSource,
        scrapeNote: 'Conclusion entered/edited manually by the researcher.',
      });
      await onAnalyzeOnly(article, trimmed);
    } catch (err) {
      if (openArticleIdRef.current === targetId) {
        setDrawerError(
          err instanceof Error
            ? err.message
            : pick('Erro ao analisar conclusão.', 'Failed to analyze conclusion.')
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

  const handleRetryScrape = async () => {
    setDrawerError(null);
    await onScrapeAndAnalyze(article);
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
          {/* Quick Links & Retry */}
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

            <button
              type="button"
              disabled={isBusy}
              onClick={handleRetryScrape}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
              {pick('Raspar e Analisar', 'Scrape & Analyze')}
            </button>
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

          {/* Paywall / Manual Conclusion Input */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {pick('Texto da Conclusão', 'Conclusion Text')}
              </h3>
              <div className="flex items-center gap-2">
                <input
                  ref={pdfInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => handleUploadPdf(e.target.files?.[0])}
                />
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => pdfInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] border border-[#BFDBFE] bg-[#EFF6FF] rounded-md hover:bg-[#DBEAFE] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {isUploadingPdf
                    ? pick('Lendo PDF...', 'Reading PDF...')
                    : pick('Enviar PDF Local', 'Upload Local PDF')}
                </button>
              </div>
            </div>

            <textarea
              rows={7}
              value={draftConclusion}
              onChange={(e) => setDraftConclusion(e.target.value)}
              placeholder={pick(
                'A conclusão raspada aparecerá aqui. Caso o artigo esteja atrás de paywall, envie o PDF acima ou cole o texto da seção Conclusion diretamente aqui...',
                'The scraped conclusion will appear here. If the paper is behind a paywall, upload the PDF above or paste the Conclusion section directly here...'
              )}
              className="w-full p-3 text-xs leading-relaxed text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />

            {/* Optional Methodology & Resume Sections for the Question Validator (section names stay in English) */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowExtraSections((prev) => !prev)}
                className="text-xs font-medium text-[#475569] hover:text-[#1D4ED8] transition-colors"
              >
                {showExtraSections
                  ? pick(
                      'Ocultar seções Methodology e Resume',
                      'Hide Methodology and Resume sections'
                    )
                  : pick(
                      `Editar/inspecionar Methodology e Resume (${
                        draftMethodology.trim() ? 'Methodology ✓' : 'Methodology vazio'
                      } · ${draftResume.trim() ? 'Resume ✓' : 'Resume vazio'})`,
                      `Edit/inspect Methodology & Resume (${
                        draftMethodology.trim() ? 'Methodology ✓' : 'Methodology empty'
                      } · ${draftResume.trim() ? 'Resume ✓' : 'Resume empty'})`
                    )}
              </button>

              {showExtraSections && (
                <div className="mt-2.5 space-y-3 pt-3 border-t border-[#E2E8F0]">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#334155]">
                      Methodology{' '}
                      <span className="font-normal text-[#64748B]">
                        {pick('(extraída ou colada)', '(extracted or pasted)')}
                      </span>
                    </label>
                    <textarea
                      rows={4}
                      value={draftMethodology}
                      onChange={(e) => setDraftMethodology(e.target.value)}
                      onBlur={() =>
                        onUpdateArticle(article.id, {
                          methodologyText: draftMethodology.trim() || undefined,
                        })
                      }
                      placeholder={pick(
                        'Seção Methodology extraída do PDF/HTML ou colada manualmente para o Validador de Perguntas...',
                        'Methodology section extracted from PDF/HTML or pasted manually for the Question Validator...'
                      )}
                      className="w-full p-2.5 text-xs leading-relaxed text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#334155]">
                      Resume{' '}
                      <span className="font-normal text-[#64748B]">
                        {pick('(extraída ou colada)', '(extracted or pasted)')}
                      </span>
                    </label>
                    <textarea
                      rows={4}
                      value={draftResume}
                      onChange={(e) => setDraftResume(e.target.value)}
                      onBlur={() =>
                        onUpdateArticle(article.id, {
                          resumeText: draftResume.trim() || undefined,
                        })
                      }
                      placeholder={pick(
                        'Seção Resume / visão geral extraída do PDF/HTML ou colada manualmente...',
                        'Resume / executive overview extracted from PDF/HTML or pasted manually...'
                      )}
                      className="w-full p-2.5 text-xs leading-relaxed text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy || draftConclusion.trim().length < 40}
                  onClick={handleRunManualAnalysis}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {article.scrapeStatus === 'analyzing'
                    ? pick('Analisando (EN)...', 'Analyzing (EN)...')
                    : pick('Analisar e Classificar', 'Analyze & Classify')}
                </button>
                {article.abstract && article.scrapeStatus === 'paywall' && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleAnalyzeWithAbstractFallback}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    {pick('Usar Abstract da Planilha', 'Use Sheet Abstract')}
                  </button>
                )}
              </div>
              <span className="text-xs font-mono tabular-nums text-[#64748B]">
                {draftConclusion.length} {pick('caracteres', 'characters')}
              </span>
            </div>
          </section>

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
                    {pick('Impacto na Tabela A1–A10', 'Impact on Table A1–A10')}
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

          {/* Generic Question Validator Results Block (article section names remain strictly in English) */}
          {(article.questionValidation || hasActiveValidationQuestions) && (
            <section className="pt-5 border-t border-[#E2E8F0] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    {pick('Validação de Perguntas Personalizadas', 'Custom Question Validation')}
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
                      onUpdateArticle(article.id, {
                        conclusionText: draftConclusion.trim(),
                        methodologyText: draftMethodology.trim() || undefined,
                        resumeText: draftResume.trim() || undefined,
                      });
                      void onValidateQuestions({
                        ...article,
                        conclusionText: draftConclusion.trim(),
                        methodologyText: draftMethodology.trim() || undefined,
                        resumeText: draftResume.trim() || undefined,
                      });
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
                      : article.questionValidation?.answers?.length
                      ? pick('Revalidar Perguntas', 'Revalidate Questions')
                      : pick('Validar Perguntas', 'Validate Questions')}
                  </button>
                )}
              </div>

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
                <p className="text-xs text-[#64748B]">
                  {pick(
                    'Este artigo ainda não foi avaliado no Validador de Perguntas.',
                    'This article has not been evaluated in the Question Validator yet.'
                  )}
                </p>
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
