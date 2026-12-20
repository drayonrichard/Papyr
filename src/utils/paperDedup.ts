import type {
  DiscoveredPaper,
  SearchProviderId,
  SearchSortMode,
} from '../types.ts';

/**
 * Deterministic provider priority order used before first-occurrence deduplication.
 * Higher-metadata providers come first so when duplicates are discarded, the cleanest
 * record is kept as the first occurrence.
 */
export const PROVIDER_PRIORITY_ORDER: SearchProviderId[] = [
  'openalex',
  'crossref',
  'semantic_scholar',
  'core',
  'openaire',
  'hal',
  'arxiv',
];

const PROVIDER_RANK: Record<SearchProviderId, number> = {
  openalex: 0,
  crossref: 1,
  semantic_scholar: 2,
  core: 3,
  openaire: 4,
  hal: 5,
  arxiv: 6,
};

const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
};

export function decodeCommonEntities(text: string): string {
  return text.replace(/&(?:amp|quot|#39|apos|lt|gt|nbsp);/gi, (match) => {
    return HTML_ENTITY_MAP[match.toLowerCase()] ?? match;
  });
}

export function cleanDoiValue(raw?: string | null): string {
  if (!raw) return '';
  const stripped = String(raw)
    .slice(0, 2048)
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:[ \t]*/i, '');
  let end = stripped.length;
  while (end > 0) {
    const ch = stripped[end - 1];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '.' || ch === ';' || ch === ',') {
      end--;
    } else {
      break;
    }
  }
  return stripped.slice(0, end).trim();
}

export function canonicalDoiKey(doi?: string | null): string {
  return cleanDoiValue(doi).toLowerCase();
}

export function canonicalTitleKey(title?: string | null): string {
  if (!title) return '';
  return decodeCommonEntities(String(title))
    .replace(/<[^>]+>/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildPaperKey(title: string, doi?: string | null): string {
  const normDoi = canonicalDoiKey(doi);
  if (normDoi) return `doi:${normDoi}`;
  return `title:${canonicalTitleKey(title)}`;
}

/**
 * Strict Set-based deduplication across all discovered papers BEFORE any import or PDF download.
 * Orders inputs deterministically by provider quality, then keeps ONLY the first occurrence
 * for any canonical Title or canonical DOI (discarding all subsequent duplicates).
 */
export function deduplicatePapersFirstOccurrence(papers: DiscoveredPaper[]): {
  uniquePapers: DiscoveredPaper[];
  rawCount: number;
  duplicatesRemoved: number;
} {
  const rawCount = papers.length;
  if (rawCount === 0) {
    return { uniquePapers: [], rawCount: 0, duplicatesRemoved: 0 };
  }

  // Stable sort by deterministic provider priority so the best source becomes the first occurrence
  const prioritized = papers
    .map((paper, idx) => ({
      paper,
      idx,
      rank: PROVIDER_RANK[paper.sourceDatabase] ?? 99,
    }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx));

  const seenTitles = new Set<string>();
  const seenDois = new Set<string>();
  const uniquePapers: DiscoveredPaper[] = [];
  let duplicatesRemoved = 0;

  for (const { paper } of prioritized) {
    const normTitle = canonicalTitleKey(paper.title);
    const normDoi = canonicalDoiKey(paper.doi);

    if (!normTitle && !normDoi) {
      duplicatesRemoved += 1;
      continue;
    }

    if ((normTitle && seenTitles.has(normTitle)) || (normDoi && seenDois.has(normDoi))) {
      duplicatesRemoved += 1;
      continue;
    }

    if (normTitle) seenTitles.add(normTitle);
    if (normDoi) seenDois.add(normDoi);
    uniquePapers.push(paper);
  }

  return { uniquePapers, rawCount, duplicatesRemoved };
}

/**
 * Shared sort order for discovered papers (used on both server and client after browser fallback).
 */
export function sortDiscoveredPapers(
  papers: DiscoveredPaper[],
  sortBy: SearchSortMode
): DiscoveredPaper[] {
  const copy = [...papers];
  copy.sort((a, b) => {
    if (sortBy === 'cited') {
      const diff = (b.citationCount ?? -1) - (a.citationCount ?? -1);
      if (diff !== 0) return diff;
    }
    if (sortBy === 'recent') {
      const dateA = a.publishedDate || (a.year ? `${a.year}-01-01` : '0000-01-01');
      const dateB = b.publishedDate || (b.year ? `${b.year}-01-01` : '0000-01-01');
      if (dateB !== dateA) return dateB.localeCompare(dateA);
    }
    // Tie-breaker: prefer records with abstract, then citations, then provider priority
    const absDiff = (b.abstract ? 1 : 0) - (a.abstract ? 1 : 0);
    if (absDiff !== 0) return absDiff;
    const citeDiff = (b.citationCount ?? 0) - (a.citationCount ?? 0);
    if (citeDiff !== 0) return citeDiff;
    return (PROVIDER_RANK[a.sourceDatabase] ?? 99) - (PROVIDER_RANK[b.sourceDatabase] ?? 99);
  });
  return copy;
}

/**
 * Generic first-occurrence Set deduplicator for ArticleRecord imports and pre-download queues.
 * Guarantees no duplicate canonical Title or DOI enters the project or gets scraped/downloaded twice.
 */
export function deduplicateArticleRecordsFirstOccurrence<
  T extends { title?: string | null; doi?: string | null }
>(
  items: T[],
  existing: Array<{ title?: string | null; doi?: string | null }> = []
): { unique: T[]; duplicatesRemoved: number } {
  const seenTitles = new Set<string>();
  const seenDois = new Set<string>();

  for (const ex of existing) {
    const t = canonicalTitleKey(ex.title);
    const d = canonicalDoiKey(ex.doi);
    if (t) seenTitles.add(t);
    if (d) seenDois.add(d);
  }

  const unique: T[] = [];
  let duplicatesRemoved = 0;

  for (const item of items) {
    const t = canonicalTitleKey(item.title);
    const d = canonicalDoiKey(item.doi);
    if ((t && seenTitles.has(t)) || (d && seenDois.has(d))) {
      duplicatesRemoved += 1;
      continue;
    }
    if (t) seenTitles.add(t);
    if (d) seenDois.add(d);
    unique.push(item);
  }

  return { unique, duplicatesRemoved };
}
