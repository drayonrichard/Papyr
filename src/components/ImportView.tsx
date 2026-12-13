import React, { useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Upload,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Filter,
  Plus,
  X,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Link2,
  Search,
  Files,
} from 'lucide-react';
import type {
  ArticleRecord,
  ColumnFilterOperator,
  ColumnFilterRule,
  DiscoveredPaper,
  AIModelId,
  IndexedSheetRow,
  ProjectDiscoverySession,
  SheetColumnMapping,
  SheetTabOption,
  SpreadsheetInfo,
} from '../types';
import {
  buildArticleRecordsFromIndexedRows,
  detectColumnMapping,
  extractSpreadsheetGid,
  extractSpreadsheetId,
  parseCsvText,
} from '../utils/sheetParser';
import { safeFetchJson } from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';
import { getDefaultModel } from '../data/aiModelCatalog';
import { DiscoverySearchPanel } from './DiscoverySearchPanel';
import {
  BatchPdfImportPanel,
  type ExtractedPdfUploadResult,
} from './BatchPdfImportPanel';

interface ImportViewProps {
  projectId: string;
  existingCount: number;
  existingArticles?: ArticleRecord[];
  defaultTopic?: string;
  initialDiscoverySession?: ProjectDiscoverySession;
  onPersistDiscoverySession?: (session: ProjectDiscoverySession) => void;
  onGoToDownloadStep?: () => void;
  selectedModel?: AIModelId;
  allowModelFallback?: boolean;
  defaultTab?: 'discovery' | 'public_sheets' | 'csv' | 'batch_pdf';
  onImportArticles: (
    articles: ArticleRecord[],
    sourceLabel: string,
    meta?: { spreadsheetId?: string; selectedSheet?: string }
  ) => void;
  onAddDiscoveredPapers?: (
    papers: DiscoveredPaper[],
    mode: 'append' | 'replace',
    label: string
  ) => void;
  onApplyBatchPdfResults?: (items: ExtractedPdfUploadResult[]) =>
    | {
        matchedCount: number;
        createdCount: number;
      }
    | Promise<{
        matchedCount: number;
        createdCount: number;
      }>;
}

type ImportMode = 'discovery' | 'public_sheets' | 'csv' | 'batch_pdf';

const MAPPING_FIELDS: Array<{
  key: keyof SheetColumnMapping;
  labelPt: string;
  labelEn: string;
  required?: boolean;
}> = [
  { key: 'title', labelPt: 'Título do Artigo', labelEn: 'Article Title', required: true },
  { key: 'authors', labelPt: 'Autores', labelEn: 'Authors' },
  { key: 'year', labelPt: 'Ano', labelEn: 'Year' },
  {
    key: 'venue',
    labelPt: 'Veículo (Conferência / Journal)',
    labelEn: 'Venue (Conference / Journal)',
  },
  { key: 'abstract', labelPt: 'Abstract (Contexto)', labelEn: 'Abstract (Context)' },
  { key: 'keywords', labelPt: 'Palavras-chave', labelEn: 'Keywords' },
  { key: 'doi', labelPt: 'DOI', labelEn: 'DOI' },
  { key: 'url', labelPt: 'Link / PDF Link', labelEn: 'Link / PDF Link' },
];

export const ImportView: React.FC<ImportViewProps> = ({
  projectId,
  existingCount,
  existingArticles = [],
  defaultTopic = '',
  initialDiscoverySession,
  onPersistDiscoverySession,
  onGoToDownloadStep,
  selectedModel = getDefaultModel('gemini'),
  allowModelFallback = true,
  defaultTab = 'discovery',
  onImportArticles,
  onAddDiscoveredPapers,
  onApplyBatchPdfResults,
}) => {
  const { pick } = useI18n();
  const [mode, setMode] = useState<ImportMode>(defaultTab);
  const [sheetInput, setSheetInput] = useState('');
  const [manualTabInput, setManualTabInput] = useState('');
  const [sheetInfo, setSheetInfo] = useState<SpreadsheetInfo | null>(null);
  const [rawRows, setRawRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<SheetColumnMapping>({
    title: -1,
    authors: -1,
    year: -1,
    venue: -1,
    abstract: -1,
    keywords: -1,
    doi: -1,
    url: -1,
  });
  const [sourceLabel, setSourceLabel] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  // Row range (1-based real spreadsheet row numbers; row 1 is header, data starts at row 2)
  const [startRow, setStartRow] = useState<number>(2);
  const [endRow, setEndRow] = useState<number>(2);

  // Dynamic column filters
  const [columnFilters, setColumnFilters] = useState<ColumnFilterRule[]>([]);
  const [valueSearchByFilter, setValueSearchByFilter] = useState<Record<string, string>>({});

  const fileInputRef = useRef<HTMLInputElement>(null);

  const headers = useMemo(() => rawRows[0] || [], [rawRows]);
  const totalDataRows = Math.max(0, rawRows.length - 1);
  const maxSpreadsheetRow = Math.max(2, rawRows.length);

  // Indexed rows preserving exact Google Sheets row numbers (2..N)
  const allIndexedRows = useMemo<IndexedSheetRow[]>(() => {
    if (rawRows.length < 2) return [];
    return rawRows.slice(1).map((cells, idx) => ({
      rowNumber: idx + 2,
      cells,
    }));
  }, [rawRows]);

  // Distinct value counts per column for categorical filtering
  const columnDistinctValues = useMemo(() => {
    const map = new Map<number, Array<{ value: string; count: number }>>();
    if (allIndexedRows.length === 0) return map;

    headers.forEach((_, colIdx) => {
      const counts = new Map<string, number>();
      for (const row of allIndexedRows) {
        const val = String(row.cells[colIdx] ?? '').trim();
        const key = val || '(Vazio)';
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      const sorted = Array.from(counts.entries())
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
      map.set(colIdx, sorted);
    });
    return map;
  }, [allIndexedRows, headers]);

  // Apply BOTH row range and column filters
  const rangedRows = useMemo(() => {
    const safeStart = Math.max(2, Math.min(startRow || 2, maxSpreadsheetRow));
    const safeEnd = Math.max(safeStart, Math.min(endRow || maxSpreadsheetRow, maxSpreadsheetRow));
    return allIndexedRows.filter(
      (r) => r.rowNumber >= safeStart && r.rowNumber <= safeEnd
    );
  }, [allIndexedRows, startRow, endRow, maxSpreadsheetRow]);

  const filteredIndexedRows = useMemo(() => {
    if (columnFilters.length === 0) return rangedRows;

    return rangedRows.filter((row) => {
      for (const rule of columnFilters) {
        if (rule.columnIndex < 0) continue;
        const cellVal = String(row.cells[rule.columnIndex] ?? '').trim();

        if (rule.operator === 'not_empty') {
          if (!cellVal) return false;
        } else if (rule.operator === 'empty') {
          if (cellVal.length > 0) return false;
        } else if (rule.operator === 'contains') {
          const q = rule.query.trim().toLowerCase();
          if (q && !cellVal.toLowerCase().includes(q)) return false;
        } else if (rule.operator === 'in') {
          if (rule.selectedValues.length > 0) {
            const normalized = cellVal || '(Vazio)';
            if (!rule.selectedValues.includes(normalized)) return false;
          }
        }
      }
      return true;
    });
  }, [rangedRows, columnFilters]);

  const previewRows = useMemo(() => filteredIndexedRows.slice(0, 8), [filteredIndexedRows]);

  const applyLoadedRows = (values: string[][], label: string) => {
    setRawRows(values);
    setMapping(detectColumnMapping(values[0]));
    setSourceLabel(label);
    setStartRow(2);
    setEndRow(Math.max(2, values.length));
    setColumnFilters([]);
    setValueSearchByFilter({});
  };

  const loadPublicTabValues = async (
    spreadsheetId: string,
    tab: SheetTabOption,
    docTitle: string
  ) => {
    setIsLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ spreadsheetId });
      if (tab.gid) params.set('gid', tab.gid);
      else if (tab.name) params.set('sheetName', tab.name);

      const res = await safeFetchJson<{ values?: string[][]; error?: string }>(
        `/api/sheets/public/values?${params.toString()}`
      );
      if (!res.ok || !res.data) {
        throw new Error(res.error || 'Não foi possível ler os dados desta subplanilha.');
      }
      const values: string[][] = Array.isArray(res.data.values) ? res.data.values : [];
      if (values.length < 2) {
        throw new Error('A subplanilha selecionada não possui cabeçalho e linhas de dados.');
      }
      applyLoadedRows(values, `${docTitle} · ${tab.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao ler subplanilha compartilhada.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadSpreadsheet = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const spreadsheetId = extractSpreadsheetId(sheetInput);
    const urlGid = extractSpreadsheetGid(sheetInput);
    if (!spreadsheetId) {
      setError(
        'Link ou ID inválido. Cole a URL completa do Google Sheets (ex.: https://docs.google.com/spreadsheets/d/.../edit) ou o ID.'
      );
      return;
    }

    setIsLoading(true);
    setSheetInfo(null);
    setRawRows([]);

    try {
      const params = new URLSearchParams({ spreadsheetId });
      if (urlGid) params.set('gid', urlGid);

      const res = await safeFetchJson<{
        title?: string;
        tabs?: SheetTabOption[];
        error?: string;
      }>(`/api/sheets/public/metadata?${params.toString()}`);
      if (!res.ok || !res.data) {
        throw new Error(res.error || 'Não foi possível consultar a planilha compartilhada.');
      }

      const tabs: SheetTabOption[] =
        Array.isArray(res.data.tabs) && res.data.tabs.length > 0
          ? res.data.tabs
          : [{ name: 'Subplanilha principal', gid: urlGid || '0' }];

      const initialTab =
        (urlGid ? tabs.find((t) => t.gid === urlGid) : undefined) || tabs[0];

      const info: SpreadsheetInfo = {
        spreadsheetId,
        title: res.data.title || 'Planilha Google Sheets',
        tabs,
        selectedTab: initialTab,
      };
      setSheetInfo(info);
      await loadPublicTabValues(spreadsheetId, initialTab, info.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar a planilha.');
      setIsLoading(false);
    }
  };

  const handleSelectSubsheet = async (tab: SheetTabOption) => {
    if (!sheetInfo || isLoading) return;
    setSheetInfo({ ...sheetInfo, selectedTab: tab });
    await loadPublicTabValues(sheetInfo.spreadsheetId, tab, sheetInfo.title);
  };

  const handleLoadManualTabName = async (e: React.FormEvent) => {
    e.preventDefault();
    const tabName = manualTabInput.trim();
    if (!sheetInfo || !tabName) return;
    const customTab: SheetTabOption = { name: tabName };
    const exists = sheetInfo.tabs.some(
      (t) => t.name.toLowerCase() === tabName.toLowerCase()
    );
    const updatedTabs = exists ? sheetInfo.tabs : [...sheetInfo.tabs, customTab];
    setSheetInfo({ ...sheetInfo, tabs: updatedTabs, selectedTab: customTab });
    setManualTabInput('');
    await loadPublicTabValues(sheetInfo.spreadsheetId, customTab, sheetInfo.title);
  };

  const handleCsvFileChange = async (file?: File) => {
    if (!file) return;
    setError(null);
    setIsLoading(true);
    try {
      const text = await file.text();
      const parsed = parseCsvText(text);
      if (parsed.length < 2) {
        throw new Error('O arquivo CSV precisa ter cabeçalho na primeira linha e ao menos um artigo.');
      }
      setSheetInfo(null);
      applyLoadedRows(parsed, file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao interpretar arquivo CSV.');
    } finally {
      setIsLoading(false);
    }
  };

  // Column Filter Handlers
  const handleAddColumnFilter = () => {
    if (headers.length === 0) return;
    // Prefer picking a categorical column with <= 30 unique values that isn't filtered yet
    const usedCols = new Set(columnFilters.map((f) => f.columnIndex));
    let defaultCol = headers.findIndex((_, idx) => {
      if (usedCols.has(idx)) return false;
      const distinct = columnDistinctValues.get(idx)?.length || 0;
      return distinct > 1 && distinct <= 30;
    });
    if (defaultCol === -1) {
      defaultCol = headers.findIndex((_, idx) => !usedCols.has(idx));
    }
    if (defaultCol === -1) defaultCol = 0;

    const distinctCount = columnDistinctValues.get(defaultCol)?.length || 0;
    const defaultOp: ColumnFilterOperator = distinctCount <= 40 ? 'in' : 'contains';

    setColumnFilters((prev) => [
      ...prev,
      {
        id: `flt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        columnIndex: defaultCol,
        operator: defaultOp,
        selectedValues: [],
        query: '',
      },
    ]);
  };

  const handleUpdateFilter = (id: string, patch: Partial<ColumnFilterRule>) => {
    setColumnFilters((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...patch } : f))
    );
  };

  const handleToggleFilterValue = (id: string, value: string) => {
    setColumnFilters((prev) =>
      prev.map((f) => {
        if (f.id !== id) return f;
        const exists = f.selectedValues.includes(value);
        return {
          ...f,
          selectedValues: exists
            ? f.selectedValues.filter((v) => v !== value)
            : [...f.selectedValues, value],
        };
      })
    );
  };

  const handleRemoveFilter = (id: string) => {
    setColumnFilters((prev) => prev.filter((f) => f.id !== id));
  };

  const applyRangePreset = (count: number | 'all') => {
    setStartRow(2);
    if (count === 'all') {
      setEndRow(maxSpreadsheetRow);
    } else {
      setEndRow(Math.min(maxSpreadsheetRow, 1 + count));
    }
  };

  const handleConfirmImport = () => {
    setError(null);
    if (mapping.title < 0 && mapping.url < 0 && mapping.doi < 0) {
      setError('Mapeie pelo menos a coluna de Título, DOI ou Link para importar os artigos.');
      return;
    }
    const records = buildArticleRecordsFromIndexedRows(filteredIndexedRows, mapping);
    if (records.length === 0) {
      setError(
        'Nenhuma linha válida corresponde ao intervalo e filtros atuais. Ajuste o range ou limpe os filtros.'
      );
      return;
    }

    const rangeTag =
      startRow > 2 || endRow < maxSpreadsheetRow
        ? ` · Linhas ${startRow}–${endRow}`
        : '';
    const filterTag =
      columnFilters.length > 0
        ? ` · ${columnFilters.length} filtro${columnFilters.length > 1 ? 's' : ''}`
        : '';

    onImportArticles(
      records,
      `${sourceLabel || 'Planilha Importada'}${rangeTag}${filterTag}`,
      sheetInfo
        ? {
            spreadsheetId: sheetInfo.spreadsheetId,
            selectedSheet: sheetInfo.selectedTab.name,
          }
        : undefined
    );
  };

  return (
    <div className="space-y-6">
      {/* Page Title & 4-Mode Segmented Control */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Descoberta e Importação de Artigos', 'Paper Discovery & Import')}
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-2xl">
            {pick(
              'Busque artigos em 5 agregadores abertos sem bloqueios da ACM/IEEE, conecte planilhas do Google Sheets/CSV ou envie PDFs em lote para extração completa.',
              'Search papers across 5 open aggregators without ACM/IEEE blocks, connect Google Sheets/CSV spreadsheets, or batch-upload local PDFs for full-section extraction.'
            )}
          </p>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1 self-start overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => {
              setMode('discovery');
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'discovery'
                ? 'bg-white text-[#1D4ED8] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            {pick('Busca Aberta (Multi-API)', 'Open Search (Multi-API)')}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('public_sheets');
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'public_sheets'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            {pick('Google Sheets', 'Google Sheets')}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('csv');
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'csv'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            {pick('CSV Local', 'Local CSV')}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('batch_pdf');
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'batch_pdf'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Files className="w-3.5 h-3.5" />
            {pick('PDFs em Lote', 'Batch PDFs')}
          </button>
        </div>
      </div>

      {/* Step 1: Source Connection Card — keep DiscoverySearchPanel mounted via CSS hidden */}
      <div className={mode === 'discovery' ? '' : 'hidden'}>
        <DiscoverySearchPanel
          projectId={projectId}
          existingArticles={existingArticles}
          defaultTopic={defaultTopic}
          initialSession={initialDiscoverySession}
          onPersistDiscoverySession={onPersistDiscoverySession}
          onGoToDownloadStep={onGoToDownloadStep}
          onAddDiscoveredPapers={(papers, addMode, label) => {
            if (onAddDiscoveredPapers) {
              onAddDiscoveredPapers(papers, addMode, label);
            }
          }}
        />
      </div>

      {mode === 'batch_pdf' ? (
        <BatchPdfImportPanel
          existingArticles={existingArticles}
          selectedModel={selectedModel}
          allowModelFallback={allowModelFallback}
          onApplyBatchPdfResults={(items) =>
            onApplyBatchPdfResults
              ? onApplyBatchPdfResults(items)
              : { matchedCount: 0, createdCount: 0 }
          }
        />
      ) : mode === 'csv' ? (
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {pick(
              'Importar arquivo CSV exportado da IEEE Xplore ou ACM DL',
              'Import CSV file exported from IEEE Xplore or ACM DL'
            )}
          </h2>
          <p className="mt-1 text-sm text-[#475569]">
            {pick('Aceita arquivos ', 'Accepts ')}
            <span className="font-mono">.csv</span>
            {pick(' ou ', ' or ')}
            <span className="font-mono">.tsv</span>
            {pick(
              ' com suporte a filtros de coluna e range de linhas após o carregamento.',
              ' files with column filters and row range selection after loading.'
            )}
          </p>

          <div className="mt-4 flex flex-col items-center justify-center border border-dashed border-[#CBD5E1] rounded-lg bg-[#F8FAFC] px-6 py-10 text-center">
            <Upload className="w-6 h-6 text-[#475569]" />
            <p className="mt-3 text-sm font-medium text-[#0F172A]">
              {pick(
                'Selecione o arquivo CSV da busca sistemática',
                'Select your systematic search CSV file'
              )}
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              {pick(
                'Detecta automaticamente Document Title, Authors, Abstract, Author Keywords, DOI e PDF Link.',
                'Automatically detects Document Title, Authors, Abstract, Author Keywords, DOI, and PDF Link.'
              )}
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,text/csv"
              className="hidden"
              onChange={(e) => handleCsvFileChange(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
            >
              {pick('Selecionar Arquivo CSV', 'Select CSV File')}
            </button>
          </div>
        </section>
      ) : mode === 'public_sheets' ? (
        <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
          {/* Spreadsheet URL Input */}
          <form onSubmit={handleLoadSpreadsheet} className="p-6 space-y-4">
            <div>
              <label
                htmlFor="sheets-url-input"
                className="block text-sm font-semibold text-[#0F172A] mb-1"
              >
                {pick(
                  '1. Cole o link compartilhado da planilha do Google Sheets',
                  '1. Paste the shared Google Sheets link'
                )}
              </label>
              <p className="text-xs text-[#64748B] mb-2.5">
                {pick(
                  'Não exige login nem credenciais. Funciona com qualquer planilha definida como "Qualquer pessoa com o link (Leitor)".',
                  'No login or credentials required. Works with any spreadsheet set to "Anyone with the link (Viewer)".'
                )}
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  id="sheets-url-input"
                  type="text"
                  value={sheetInput}
                  onChange={(e) => setSheetInput(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/1AbC.../edit#gid=0"
                  disabled={isLoading}
                  className="flex-1 h-10 px-3.5 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8] disabled:bg-[#F8FAFC] disabled:text-[#94A3B8]"
                />
                <button
                  type="submit"
                  disabled={isLoading || !sheetInput.trim()}
                  className="inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                >
                  {isLoading ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4" />
                  )}
                  {pick('Consultar Planilha', 'Load Spreadsheet')}
                </button>
              </div>
            </div>

            {/* Collapsible Quick Setup Guide */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setGuideOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:underline"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                {pick(
                  'Como liberar acesso à planilha ou resolver o Erro 403',
                  'How to share your spreadsheet or fix HTTP 403 access errors'
                )}
                {guideOpen ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>

              {guideOpen && (
                <div className="mt-3 p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] grid grid-cols-1 md:grid-cols-2 gap-5 text-xs text-[#334155] leading-relaxed">
                  <div className="space-y-1.5">
                    <p className="font-semibold text-[#0F172A]">
                      {pick('Opção A — Link compartilhado', 'Option A — Shared link')}
                    </p>
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>
                        {pick('Abra a planilha no Google Sheets.', 'Open the sheet in Google Sheets.')}
                      </li>
                      <li>
                        {pick(
                          'Clique em Compartilhar (canto superior direito).',
                          'Click Share in the top-right corner.'
                        )}
                      </li>
                      <li>
                        {pick(
                          'Em Acesso geral, mude para Qualquer pessoa com o link (Leitor).',
                          'Under General access, set it to Anyone with the link (Viewer).'
                        )}
                      </li>
                      <li>
                        {pick(
                          'Copie o link e cole no campo acima.',
                          'Copy the link and paste it into the field above.'
                        )}
                      </li>
                    </ol>
                  </div>

                  <div className="space-y-1.5">
                    <p className="font-semibold text-[#0F172A]">
                      {pick(
                        'Opção B — Planilha privada via CSV local',
                        'Option B — Private sheet via local CSV'
                      )}
                    </p>
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>
                        {pick(
                          'No Google Sheets, abra a aba desejada e clique em Arquivo → Fazer download → Valores separados por vírgulas (.csv).',
                          'In Google Sheets, open the desired tab and click File → Download → Comma Separated Values (.csv).'
                        )}
                      </li>
                      <li>
                        {pick(
                          'Mude para a aba CSV Local acima.',
                          'Switch to the Local CSV tab above.'
                        )}
                      </li>
                      <li>
                        {pick(
                          'Selecione o arquivo baixado (os dados ficam apenas no seu navegador).',
                          'Select the downloaded file (data stays locally in your browser).'
                        )}
                      </li>
                    </ol>
                  </div>
                </div>
              )}
            </div>
          </form>

          {/* Step 2: Subplanilha (Tabs) Selector Buttons */}
          {sheetInfo && (
            <div className="p-6 space-y-4 bg-[#F8FAFC]/50">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm text-[#0F172A]">
                  <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
                  <span className="font-semibold">{sheetInfo.title}</span>
                  <span className="text-xs text-[#64748B]" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#475569]">
                    {sheetInfo.tabs.length}{' '}
                    {pick(
                      sheetInfo.tabs.length === 1
                        ? 'subplanilha encontrada'
                        : 'subplanilhas encontradas',
                      sheetInfo.tabs.length === 1 ? 'sub-sheet found' : 'sub-sheets found'
                    )}
                  </span>
                </div>

                <form onSubmit={handleLoadManualTabName} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={manualTabInput}
                    onChange={(e) => setManualTabInput(e.target.value)}
                    placeholder={pick(
                      'Abrir outra aba pelo nome...',
                      'Open another tab by name...'
                    )}
                    className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#1D4ED8] w-48"
                  />
                  <button
                    type="submit"
                    disabled={!manualTabInput.trim() || isLoading}
                    className="h-8 px-2.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 whitespace-nowrap"
                  >
                    {pick('Abrir aba', 'Open tab')}
                  </button>
                </form>
              </div>

              <div>
                <p className="text-xs font-medium text-[#475569] mb-2">
                  {pick(
                    'Selecione qual subplanilha deseja carregar:',
                    'Select which sub-sheet to load:'
                  )}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {sheetInfo.tabs.map((tab) => {
                    const isSelected =
                      tab.gid && sheetInfo.selectedTab.gid
                        ? tab.gid === sheetInfo.selectedTab.gid
                        : tab.name === sheetInfo.selectedTab.name;
                    return (
                      <button
                        key={`${tab.gid || ''}-${tab.name}`}
                        type="button"
                        disabled={isLoading}
                        onClick={() => handleSelectSubsheet(tab)}
                        className={`inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                          isSelected
                            ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                            : 'bg-white text-[#0F172A] border-[#CBD5E1] hover:border-[#94A3B8] hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <span>{tab.name}</span>
                        {tab.gid && (
                          <span
                            className={`font-mono text-[11px] ${
                              isSelected ? 'text-[#DBEAFE]' : 'text-[#94A3B8]'
                            }`}
                          >
                            gid:{tab.gid}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <p>{error}</p>
        </div>
      )}

      {isLoading && rawRows.length === 0 && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-3">
          <div className="h-4 w-56 bg-[#E2E8F0] rounded animate-pulse" />
          <div className="h-10 w-full bg-[#F1F5F9] rounded animate-pulse" />
          <div className="h-10 w-full bg-[#F1F5F9] rounded animate-pulse" />
          <div className="h-10 w-full bg-[#F1F5F9] rounded animate-pulse" />
        </div>
      )}

      {/* Step 3 & 4: Row Range + Column Filters + Column Mapping + Live Filtered Preview */}
      {(mode === 'public_sheets' || mode === 'csv') && rawRows.length > 1 && (
        <>
          {/* Range & Column Filters Section */}
          <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
            <div className="p-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {pick(
                    'Recorte de Linhas e Filtros por Coluna',
                    'Row Range & Column Filters'
                  )}
                </h2>
                <p className="mt-1 text-xs text-[#475569]">
                  {pick(
                    'Defina um intervalo exato de linhas (numeração real do Google Sheets) e combine filtros pelas colunas desta subplanilha antes de importar para análise.',
                    'Set an exact row range (matching real Google Sheets row numbers) and combine column filters before importing for analysis.'
                  )}
                </p>
              </div>

              <div className="text-xs font-mono tabular-nums text-[#0F172A] shrink-0">
                <span className="font-semibold text-[#1D4ED8]">{filteredIndexedRows.length}</span>{' '}
                {pick('selecionados de', 'selected of')}{' '}
                <span className="font-medium">{totalDataRows}</span>{' '}
                {pick('linhas totais', 'total rows')}
              </div>
            </div>

            {/* Row Range Controls */}
            <div className="p-6 flex flex-col gap-4 lg:flex-row lg:items-end justify-between">
              <div className="flex flex-wrap items-end gap-4">
                <div>
                  <label
                    htmlFor="range-start-row"
                    className="block text-xs font-medium text-[#334155] mb-1.5"
                  >
                    {pick('Da linha (mín. 2)', 'From row (min. 2)')}
                  </label>
                  <input
                    id="range-start-row"
                    type="number"
                    min={2}
                    max={maxSpreadsheetRow}
                    value={startRow}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (!Number.isNaN(val)) {
                        setStartRow(val);
                        if (val > endRow) setEndRow(val);
                      }
                    }}
                    className="w-28 h-9 px-3 text-xs font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="range-end-row"
                    className="block text-xs font-medium text-[#334155] mb-1.5"
                  >
                    {pick(
                      `Até a linha (máx. ${maxSpreadsheetRow})`,
                      `To row (max. ${maxSpreadsheetRow})`
                    )}
                  </label>
                  <input
                    id="range-end-row"
                    type="number"
                    min={Math.max(2, startRow)}
                    max={maxSpreadsheetRow}
                    value={endRow}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (!Number.isNaN(val)) setEndRow(val);
                    }}
                    className="w-28 h-9 px-3 text-xs font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
                  <button
                    type="button"
                    onClick={() => applyRangePreset('all')}
                    className="h-8 px-2.5 text-xs font-medium text-[#334155] bg-[#F8FAFC] border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] whitespace-nowrap"
                  >
                    {pick(`Todas (${totalDataRows})`, `All (${totalDataRows})`)}
                  </button>
                  {totalDataRows > 10 && (
                    <button
                      type="button"
                      onClick={() => applyRangePreset(10)}
                      className="h-8 px-2.5 text-xs font-medium text-[#334155] bg-[#F8FAFC] border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] whitespace-nowrap"
                    >
                      {pick('Primeiras 10', 'First 10')}
                    </button>
                  )}
                  {totalDataRows > 25 && (
                    <button
                      type="button"
                      onClick={() => applyRangePreset(25)}
                      className="h-8 px-2.5 text-xs font-medium text-[#334155] bg-[#F8FAFC] border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] whitespace-nowrap"
                    >
                      {pick('Primeiras 25', 'First 25')}
                    </button>
                  )}
                  {totalDataRows > 50 && (
                    <button
                      type="button"
                      onClick={() => applyRangePreset(50)}
                      className="h-8 px-2.5 text-xs font-medium text-[#334155] bg-[#F8FAFC] border border-[#CBD5E1] rounded hover:bg-[#F1F5F9] whitespace-nowrap"
                    >
                      {pick('Primeiras 50', 'First 50')}
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {columnFilters.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setColumnFilters([])}
                    className="h-9 px-3 text-xs font-medium text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
                  >
                    {pick('Limpar filtros', 'Clear filters')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAddColumnFilter}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {pick('Adicionar Filtro de Coluna', 'Add Column Filter')}
                </button>
              </div>
            </div>

            {/* Active Column Filters List */}
            {columnFilters.length > 0 && (
              <div className="p-6 space-y-4 bg-[#F8FAFC]/60">
                {columnFilters.map((rule) => {
                  const distinct = columnDistinctValues.get(rule.columnIndex) || [];
                  const valQuery = (valueSearchByFilter[rule.id] || '').trim().toLowerCase();
                  const visibleDistinct = valQuery
                    ? distinct.filter((d) => d.value.toLowerCase().includes(valQuery))
                    : distinct;

                  return (
                    <div
                      key={rule.id}
                      className="p-4 bg-white border border-[#E2E8F0] rounded-md space-y-3"
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 text-xs font-medium text-[#475569]">
                          <Filter className="w-3.5 h-3.5 text-[#1D4ED8]" />
                          <span>{pick('Coluna:', 'Column:')}</span>
                        </div>

                        <select
                          value={rule.columnIndex}
                          onChange={(e) => {
                            const nextCol = Number(e.target.value);
                            const nextDistinct = columnDistinctValues.get(nextCol)?.length || 0;
                            handleUpdateFilter(rule.id, {
                              columnIndex: nextCol,
                              operator: nextDistinct <= 40 ? 'in' : 'contains',
                              selectedValues: [],
                              query: '',
                            });
                          }}
                          className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8] max-w-xs"
                        >
                          {headers.map((h, idx) => (
                            <option key={`${idx}-${h}`} value={idx}>
                              {h || pick(`Coluna ${idx + 1}`, `Column ${idx + 1}`)}
                            </option>
                          ))}
                        </select>

                        <select
                          value={rule.operator}
                          onChange={(e) =>
                            handleUpdateFilter(rule.id, {
                              operator: e.target.value as ColumnFilterOperator,
                              selectedValues: [],
                              query: '',
                            })
                          }
                          className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value="in">
                            {pick(
                              `Valores da coluna (${distinct.length})`,
                              `Column values (${distinct.length})`
                            )}
                          </option>
                          <option value="contains">{pick('Contém texto', 'Contains text')}</option>
                          <option value="not_empty">{pick('Não vazio', 'Not empty')}</option>
                          <option value="empty">{pick('Vazio', 'Empty')}</option>
                        </select>

                        {rule.operator === 'contains' && (
                          <input
                            type="text"
                            value={rule.query}
                            onChange={(e) =>
                              handleUpdateFilter(rule.id, { query: e.target.value })
                            }
                            placeholder={pick(
                              'Digite o texto para filtrar...',
                              'Type text to filter...'
                            )}
                            className="flex-1 min-w-[200px] h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                          />
                        )}

                        <button
                          type="button"
                          onClick={() => handleRemoveFilter(rule.id)}
                          aria-label={pick('Remover filtro', 'Remove filter')}
                          className="ml-auto inline-flex items-center gap-1 px-2 py-1 text-xs text-[#64748B] hover:text-[#B91C1C]"
                        >
                          <X className="w-3.5 h-3.5" />
                          {pick('Remover', 'Remove')}
                        </button>
                      </div>

                      {rule.operator === 'in' && (
                        <div className="space-y-2 pt-1">
                          {distinct.length > 10 && (
                            <input
                              type="text"
                              value={valueSearchByFilter[rule.id] || ''}
                              onChange={(e) =>
                                setValueSearchByFilter((prev) => ({
                                  ...prev,
                                  [rule.id]: e.target.value,
                                }))
                              }
                              placeholder={pick(
                                'Buscar valor dentro desta coluna...',
                                'Search values in this column...'
                              )}
                              className="w-full max-w-xs h-8 px-2.5 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
                            />
                          )}

                          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                            {visibleDistinct.slice(0, 80).map((opt) => {
                              const checked = rule.selectedValues.includes(opt.value);
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() => handleToggleFilterValue(rule.id, opt.value)}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border transition-colors max-w-[260px] ${
                                    checked
                                      ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                                      : 'bg-[#F8FAFC] text-[#334155] border-[#CBD5E1] hover:border-[#94A3B8]'
                                  }`}
                                >
                                  <span className="truncate">{opt.value}</span>
                                  <span
                                    className={`font-mono tabular-nums text-[11px] shrink-0 ${
                                      checked ? 'text-[#DBEAFE]' : 'text-[#64748B]'
                                    }`}
                                  >
                                    {opt.count}
                                  </span>
                                </button>
                              );
                            })}
                            {visibleDistinct.length > 80 && (
                              <span className="text-xs text-[#64748B] self-center px-2">
                                {pick(
                                  `+${visibleDistinct.length - 80} valores (use "Contém texto" para buscas específicas)`,
                                  `+${visibleDistinct.length - 80} more values (use "Contains text" for specific matches)`
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Column Mapping & Filtered Preview */}
          <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
            <div className="p-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {pick(
                    'Mapeamento de Colunas e Pré-visualização',
                    'Column Mapping & Preview'
                  )}
                </h2>
                <p className="mt-1 text-xs text-[#475569]">
                  {sourceLabel} · {pick('Linhas', 'Rows')}{' '}
                  <span className="font-mono tabular-nums text-[#0F172A]">
                    {startRow}–{endRow}
                  </span>{' '}
                  ·{' '}
                  <span className="font-mono tabular-nums font-semibold text-[#1D4ED8]">
                    {filteredIndexedRows.length}
                  </span>{' '}
                  {pick('artigos prontos para importar', 'articles ready to import')}
                </p>
              </div>

              <button
                type="button"
                disabled={filteredIndexedRows.length === 0}
                onClick={handleConfirmImport}
                className="inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                {existingCount > 0
                  ? pick(
                      `Substituir e Importar ${filteredIndexedRows.length} Artigos`,
                      `Replace & Import ${filteredIndexedRows.length} Articles`
                    )
                  : pick(
                      `Importar ${filteredIndexedRows.length} Artigos para a Fila`,
                      `Import ${filteredIndexedRows.length} Articles to Queue`
                    )}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {MAPPING_FIELDS.map((field) => (
                <div key={field.key}>
                  <label
                    htmlFor={`map-${field.key}`}
                    className="block text-xs font-medium text-[#334155] mb-1.5"
                  >
                    {pick(field.labelPt, field.labelEn)}
                    {field.required ? ' *' : ''}
                  </label>
                  <select
                    id={`map-${field.key}`}
                    value={mapping[field.key]}
                    onChange={(e) =>
                      setMapping((prev) => ({ ...prev, [field.key]: Number(e.target.value) }))
                    }
                    className="w-full h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  >
                    <option value={-1}>{pick('Não mapear', 'Do not map')}</option>
                    {headers.map((header, idx) => (
                      <option key={`${idx}-${header}`} value={idx}>
                        {header || pick(`Coluna ${idx + 1}`, `Column ${idx + 1}`)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="p-6">
              <h3 className="text-xs font-semibold text-[#475569] mb-3">
                {pick(
                  `Pré-visualização das primeiras ${previewRows.length} linhas filtradas (numeração real da planilha)`,
                  `Preview of the first ${previewRows.length} filtered rows (real spreadsheet row numbers)`
                )}
              </h3>
              <div className="overflow-x-auto border border-[#E2E8F0] rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                      <th className="py-2.5 px-3 font-mono font-medium whitespace-nowrap w-16">
                        {pick('Linha', 'Row')}
                      </th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">
                        {pick('Título', 'Title')}
                      </th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">
                        {pick('Ano', 'Year')}
                      </th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">DOI</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">Link</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {previewRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 px-4 text-center text-[#64748B]">
                          {pick(
                            'Nenhuma linha corresponde ao intervalo e filtros selecionados.',
                            'No rows match the selected range and filters.'
                          )}
                        </td>
                      </tr>
                    ) : (
                      previewRows.map(({ rowNumber, cells }) => (
                        <tr key={rowNumber} className="hover:bg-[#F8FAFC]">
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                            #{rowNumber}
                          </td>
                          <td className="py-2.5 px-3 text-[#0F172A] max-w-md truncate">
                            {mapping.title >= 0 ? cells[mapping.title] || '—' : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[#475569] whitespace-nowrap">
                            {mapping.year >= 0 ? cells[mapping.year] || '—' : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[#475569] max-w-[180px] truncate">
                            {mapping.doi >= 0 ? cells[mapping.doi] || '—' : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[#475569] max-w-[200px] truncate">
                            {mapping.url >= 0 ? cells[mapping.url] || '—' : '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
