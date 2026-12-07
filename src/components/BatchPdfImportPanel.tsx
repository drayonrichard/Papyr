import React, { useRef, useState } from 'react';
import { Upload, FileText, CheckCircle2, AlertCircle, RefreshCw, AlertTriangle } from 'lucide-react';
import type {
  ArticleRecord,
  GeminiModelId,
  MarkdownSourceMode,
  PdfExtractionDiagnostics,
} from '../types';
import { safeFetchJson } from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';

export interface ExtractedPdfUploadResult {
  filename: string;
  pdfFile?: File;
  pdfSizeBytes?: number;
  rawText?: string;
  rawTextLength?: number;
  rawMarkdown?: string;
  rawMarkdownLength?: number;
  pageMarkdowns?: string[];
  markdownSource?: MarkdownSourceMode;
  diagnostics?: PdfExtractionDiagnostics;
  conclusionText: string;
  introductionText?: string;
  methodologyText?: string;
  resultsText?: string;
  resumeText?: string;
  inferredTitle?: string;
  inferredAbstract?: string;
  inferredDoi?: string;
  note?: string;
}

interface BatchPdfImportPanelProps {
  existingArticles: ArticleRecord[];
  selectedModel: GeminiModelId;
  allowModelFallback: boolean;
  rawOnly?: boolean;
  onApplyBatchPdfResults: (items: ExtractedPdfUploadResult[]) =>
    | { matchedCount: number; createdCount: number }
    | Promise<{ matchedCount: number; createdCount: number }>;
}

interface PdfJobItem {
  id: string;
  filename: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  inferredTitle?: string;
  detailLine?: string;
  hasEncodingWarning?: boolean;
  error?: string;
}

export const BatchPdfImportPanel: React.FC<BatchPdfImportPanelProps> = ({
  existingArticles,
  selectedModel,
  allowModelFallback,
  rawOnly = true,
  onApplyBatchPdfResults,
}) => {
  const { pick } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [jobs, setJobs] = useState<PdfJobItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [summaryMsg, setSummaryMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const processFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (files.length === 0) return;

    const initialJobs: PdfJobItem[] = files.map((f, idx) => ({
      id: `pdfjob-${Date.now()}-${idx}`,
      filename: f.name,
      status: 'queued',
    }));
    setJobs(initialJobs);
    setSummaryMsg(null);
    setIsRunning(true);

    const extractedList: ExtractedPdfUploadResult[] = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < files.length) {
        const idx = cursor++;
        const file = files[idx];
        const jobId = initialJobs[idx].id;

        setJobs((prev) =>
          prev.map((j) => (j.id === jobId ? { ...j, status: 'processing' } : j))
        );

        try {
          const form = new FormData();
          form.append('pdf', file);

          if (rawOnly) {
            const res = await safeFetchJson<{
              rawText?: string;
              rawTextLength?: number;
              rawMarkdown?: string;
              rawMarkdownLength?: number;
              pageMarkdowns?: string[];
              markdownSource?: MarkdownSourceMode;
              diagnostics?: PdfExtractionDiagnostics;
              inferredTitle?: string;
              inferredAbstract?: string;
              inferredDoi?: string;
              pdfSizeBytes?: number;
              note?: string;
              error?: string;
            }>('/api/articles/parse-raw-pdf', {
              method: 'POST',
              body: form,
            });

            if (!res.ok || !res.data) {
              throw new Error(res.error || 'Falha ao ler arquivo PDF.');
            }

            const diag = res.data.diagnostics;
            const mdContent = res.data.rawMarkdown || res.data.rawText || '';
            const mdLen = res.data.rawMarkdownLength ?? res.data.rawTextLength ?? mdContent.length;
            const visualCount = diag?.visualPagesDetected?.length ?? 0;
            const detailLine = diag
              ? `${diag.extractedPages}/${diag.pageCount} ${pick('pág', 'pages')} · ${mdLen.toLocaleString('en-US')} chars (.md) · ${diag.charCoveragePct}%${
                  visualCount > 0
                    ? ` · ${visualCount} ${pick('pág(s) visuais -> IA', 'visual page(s) -> AI')}`
                    : ''
                }`
              : `${mdLen.toLocaleString('en-US')} chars (.md)`;

            extractedList.push({
              filename: file.name,
              pdfFile: file,
              pdfSizeBytes: res.data.pdfSizeBytes ?? file.size,
              rawText: mdContent,
              rawTextLength: mdLen,
              rawMarkdown: mdContent,
              rawMarkdownLength: mdLen,
              pageMarkdowns: res.data.pageMarkdowns,
              markdownSource: res.data.markdownSource || 'local_library',
              diagnostics: diag,
              conclusionText: '',
              inferredTitle: res.data.inferredTitle,
              inferredAbstract: res.data.inferredAbstract,
              inferredDoi: res.data.inferredDoi,
              note: res.data.note,
            });

            setJobs((prev) =>
              prev.map((j) =>
                j.id === jobId
                  ? {
                      ...j,
                      status: 'done',
                      inferredTitle: res.data?.inferredTitle || file.name,
                      detailLine,
                      hasEncodingWarning:
                        diag?.integrityStatus === 'corrupted_encoding' ||
                        diag?.integrityStatus === 'scanned_or_empty',
                    }
                  : j
              )
            );
          } else {
            form.append('model', selectedModel);
            form.append('allowFallback', String(allowModelFallback));

            const res = await safeFetchJson<{
              conclusionText?: string;
              introductionText?: string;
              methodologyText?: string;
              resultsText?: string;
              resumeText?: string;
              inferredTitle?: string;
              inferredAbstract?: string;
              inferredDoi?: string;
              diagnostics?: PdfExtractionDiagnostics;
              note?: string;
              error?: string;
            }>('/api/articles/upload-pdf', {
              method: 'POST',
              body: form,
            });

            if (!res.ok || !res.data) {
              throw new Error(res.error || 'Failed to parse PDF.');
            }

            const sections: string[] = [];
            if (res.data.introductionText) sections.push('Introduction');
            if (res.data.methodologyText) sections.push('Methodology');
            if (res.data.resultsText) sections.push('Results');
            if (res.data.conclusionText) sections.push('Conclusion');
            if (res.data.resumeText) sections.push('Resume');

            extractedList.push({
              filename: file.name,
              pdfFile: file,
              pdfSizeBytes: file.size,
              diagnostics: res.data.diagnostics,
              conclusionText: res.data.conclusionText || '',
              introductionText: res.data.introductionText,
              methodologyText: res.data.methodologyText,
              resultsText: res.data.resultsText,
              resumeText: res.data.resumeText,
              inferredTitle: res.data.inferredTitle,
              inferredAbstract: res.data.inferredAbstract,
              inferredDoi: res.data.inferredDoi,
              note: res.data.note,
            });

            setJobs((prev) =>
              prev.map((j) =>
                j.id === jobId
                  ? {
                      ...j,
                      status: 'done',
                      inferredTitle: res.data?.inferredTitle || file.name,
                      detailLine: sections.join(' · '),
                    }
                  : j
              )
            );
          }
        } catch (err) {
          setJobs((prev) =>
            prev.map((j) =>
              j.id === jobId
                ? {
                    ...j,
                    status: 'error',
                    error: err instanceof Error ? err.message : 'PDF extraction error',
                  }
                : j
            )
          );
        }
      }
    };

    await Promise.all([worker(), worker()]);

    if (extractedList.length > 0) {
      const { matchedCount, createdCount } = await onApplyBatchPdfResults(extractedList);
      setSummaryMsg(
        pick(
          `Concluído sem tratamento/IA: ${matchedCount} PDF(s) original(is) vinculado(s) a artigos existentes e ${createdCount} novo(s) artigo(s) salvo(s) no projeto.`,
          `Completed (raw only, 0 AI): ${matchedCount} original PDF(s) matched to existing articles and ${createdCount} new article(s) saved.`
        )
      );
    }
    setIsRunning(false);
  };

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
      <div>
        <h2 className="text-base font-semibold text-[#0F172A]">
          {pick(
            'Upload de PDFs em Lote (PDF Original + Texto Bruto Integral)',
            'Batch Local PDF Upload (Original PDF + 100% Raw Full Text)'
          )}
        </h2>
        <p className="mt-1 text-xs text-[#475569]">
          {pick(
            `Arraste vários arquivos .pdf de uma vez. O sistema preserva o PDF original e extrai 100% do texto bruto (sem cortes e sem IA), vinculando automaticamente aos ${existingArticles.length} artigos do projeto por DOI/Título ou criando novos registros.`,
            `Drop multiple .pdf files at once. Preserves each original PDF binary and extracts 100% of raw text (zero truncation, zero AI), auto-matching against your ${existingArticles.length} project articles by DOI/Title or creating new records.`
          )}
        </p>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!isRunning && e.dataTransfer.files?.length) {
            void processFiles(e.dataTransfer.files);
          }
        }}
        className={`flex flex-col items-center justify-center border border-dashed rounded-lg px-6 py-10 text-center transition-colors ${
          isDragging
            ? 'border-[#1D4ED8] bg-[#EFF6FF]/60'
            : 'border-[#CBD5E1] bg-[#F8FAFC]'
        }`}
      >
        <Upload className="w-6 h-6 text-[#475569]" />
        <p className="mt-3 text-sm font-medium text-[#0F172A]">
          {pick(
            'Arraste vários arquivos PDF aqui ou clique para selecionar',
            'Drag and drop multiple PDF files here or click to browse'
          )}
        </p>
        <p className="mt-1 text-xs text-[#64748B]">
          {pick(
            'Ideal para artigos baixados via acesso institucional da ACM DL ou IEEE Xplore (até 20 MB por PDF).',
            'Ideal for papers downloaded via institutional ACM DL or IEEE Xplore access (up to 20 MB per PDF).'
          )}
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void processFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <button
          type="button"
          disabled={isRunning}
          onClick={() => inputRef.current?.click()}
          className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
        >
          {isRunning ? (
            <RefreshCw className="w-4 h-4 animate-spin" />
          ) : (
            <FileText className="w-4 h-4" />
          )}
          {isRunning
            ? pick('Salvando PDFs e verificando integridade...', 'Saving PDFs & verifying integrity...')
            : pick('Selecionar Múltiplos PDFs', 'Select Multiple PDFs')}
        </button>
      </div>

      {summaryMsg && (
        <div className="flex items-center gap-2 p-3.5 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{summaryMsg}</span>
        </div>
      )}

      {jobs.length > 0 && (
        <div className="border border-[#E2E8F0] rounded-md divide-y divide-[#E2E8F0]">
          {jobs.map((job) => (
            <div key={job.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <p className="font-medium text-[#0F172A] truncate">{job.inferredTitle || job.filename}</p>
                <p className="text-[11px] font-mono tabular-nums text-[#64748B] truncate">
                  {job.filename}
                  {job.detailLine ? ` · ${job.detailLine}` : ''}
                </p>
                {job.error && <p className="text-[11px] text-[#B91C1C] mt-0.5">{job.error}</p>}
              </div>
              <span className="shrink-0 font-mono text-[11px]">
                {job.status === 'queued' && (
                  <span className="text-[#64748B]">{pick('Na fila', 'Queued')}</span>
                )}
                {job.status === 'processing' && (
                  <span className="inline-flex items-center gap-1 text-[#1D4ED8]">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    {pick('Lendo...', 'Reading...')}
                  </span>
                )}
                {job.status === 'done' && (
                  <span
                    className={`inline-flex items-center gap-1 ${
                      job.hasEncodingWarning ? 'text-[#B45309]' : 'text-[#15803D]'
                    }`}
                  >
                    {job.hasEncodingWarning ? (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {job.hasEncodingWarning
                      ? pick('PDF Salvo (Alerta Fonte)', 'PDF Saved (Font Alert)')
                      : 'OK'}
                  </span>
                )}
                {job.status === 'error' && (
                  <span className="inline-flex items-center gap-1 text-[#B91C1C]">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {pick('Erro', 'Error')}
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
