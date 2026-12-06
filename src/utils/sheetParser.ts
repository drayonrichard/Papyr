import type { ArticleRecord, IndexedSheetRow, SheetColumnMapping } from '../types';

export function extractSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (urlMatch?.[1]) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{10,120}$/.test(trimmed)) return trimmed;
  return '';
}

export function extractSpreadsheetGid(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/[#?&]gid=(\d{1,20})/i);
  return match?.[1] || '';
}

export function sanitizeExternalHref(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Handle raw DOI passed without URL scheme
    if (/^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(trimmed)) {
      return `https://doi.org/${trimmed}`;
    }
  }
  return null;
}

export function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > commaCount && tabCount > semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function findHeaderIndex(headers: string[], patterns: RegExp[]): number {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const pattern of patterns) {
    const idx = normalized.findIndex((h) => pattern.test(h));
    if (idx !== -1) return idx;
  }
  return -1;
}

export function detectColumnMapping(headers: string[]): SheetColumnMapping {
  return {
    title: findHeaderIndex(headers, [
      /^document\s*title$/,
      /^article\s*title$/,
      /^title$/,
      /^t[ií]tulo$/,
      /title|t[ií]tulo/,
    ]),
    authors: findHeaderIndex(headers, [/^authors?$/, /^autores?$/, /author|autor/]),
    year: findHeaderIndex(headers, [
      /^publication\s*year$/,
      /^year$/,
      /^ano$/,
      /year|ano/,
    ]),
    venue: findHeaderIndex(headers, [
      /^publication\s*title$/,
      /^source\s*title$/,
      /^booktitle$/,
      /^venue$/,
      /^journal$/,
      /^conference$/,
      /publication\s*title|venue|revista|confer[êe]ncia/,
    ]),
    abstract: findHeaderIndex(headers, [/^abstract$/, /^resumo$/, /abstract|resumo/]),
    keywords: findHeaderIndex(headers, [
      /^author\s*keywords$/,
      /^keywords$/,
      /^ieee\s*terms$/,
      /^palavras[-\s]*chave$/,
      /keyword|terms|palavras/,
    ]),
    doi: findHeaderIndex(headers, [/^doi$/, /doi/]),
    url: findHeaderIndex(headers, [
      /^pdf\s*link$/,
      /^document\s*link$/,
      /^url$/,
      /^link$/,
      /pdf\s*link|link|url|href/,
    ]),
  };
}

function safeCell(row: string[], idx: number): string {
  if (idx < 0 || idx >= row.length) return '';
  return String(row[idx] || '').trim();
}

export function buildArticleRecordsFromIndexedRows(
  indexedRows: IndexedSheetRow[],
  mapping: SheetColumnMapping
): ArticleRecord[] {
  const articles: ArticleRecord[] = [];

  indexedRows.forEach(({ rowNumber, cells }) => {
    const title = safeCell(cells, mapping.title);
    const doi = safeCell(cells, mapping.doi);
    const rawUrl = safeCell(cells, mapping.url);

    if (!title && !doi && !rawUrl) return;

    const effectiveUrl =
      rawUrl ||
      (doi ? `https://doi.org/${doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')}` : '');

    articles.push({
      id: `art-${rowNumber}`,
      rowIndex: rowNumber,
      title: title || `Artigo linha ${rowNumber}`,
      authors: safeCell(cells, mapping.authors),
      year: safeCell(cells, mapping.year),
      venue: safeCell(cells, mapping.venue),
      abstract: safeCell(cells, mapping.abstract),
      keywords: safeCell(cells, mapping.keywords),
      doi,
      url: effectiveUrl,
      scrapeStatus: 'pending',
      contentSource: 'none',
      conclusionText: '',
      inSample: false,
      manuallyVerified: false,
      reviewerNote: '',
    });
  });

  return articles;
}

export function buildArticleRecords(
  rawRows: string[][],
  mapping: SheetColumnMapping
): ArticleRecord[] {
  if (rawRows.length < 2) return [];
  const indexed: IndexedSheetRow[] = rawRows.slice(1).map((cells, idx) => ({
    rowNumber: idx + 2,
    cells,
  }));
  return buildArticleRecordsFromIndexedRows(indexed, mapping);
}
