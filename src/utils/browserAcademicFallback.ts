import type {
  AcademicSearchParams,
  AcademicSearchResponse,
  DiscoveredPaper,
  ProviderSearchStatus,
  SearchProviderId,
  SnowballSearchResponse,
  SnowballSourceId,
} from '../types';
import {
  buildPaperKey,
  canonicalTitleKey,
  cleanDoiValue,
  deduplicatePapersFirstOccurrence,
  sortDiscoveredPapers,
} from './paperDedup';

const BROWSER_TIMEOUT_MS = 14000;
// Only OpenAlex sends Access-Control-Allow-Origin: * on public unauthenticated endpoints.
// Semantic Scholar (without API key) omits CORS on 429 and requires a verified server key.
const BROWSER_ELIGIBLE_PROVIDERS = new Set<SearchProviderId>(['openalex']);

function stripTags(text?: string | null): string {
  if (!text) return '';
  return String(text)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function reconstructAbstract(invertedIndex?: Record<string, number[]> | null): string {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const words: string[] = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && pos >= 0 && pos < 5000) {
        words[pos] = word;
      }
    }
  }
  return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function matchesVenueFilter(paper: DiscoveredPaper, venueQuery?: string): boolean {
  const trimmed = (venueQuery || '').trim().toLowerCase();
  if (!trimmed) return true;
  return paper.venue.toLowerCase().includes(trimmed);
}

async function browserFetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), BROWSER_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'GET',
      mode: 'cors',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

function mapOpenAlexWork(w: Record<string, unknown>): DiscoveredPaper | null {
  const title = stripTags(String(w.title || w.display_name || ''));
  if (!title) return null;
  const doi = cleanDoiValue(typeof w.doi === 'string' ? w.doi : '');
  const authorships = Array.isArray(w.authorships)
    ? (w.authorships as Array<{ author?: { display_name?: string } }>)
    : [];
  const authors = authorships
    .map((a) => a.author?.display_name)
    .filter(Boolean)
    .slice(0, 8)
    .join(', ');
  const primaryLoc = w.primary_location as
    | { source?: { display_name?: string }; landing_page_url?: string; pdf_url?: string }
    | undefined;
  const bestOa = w.best_oa_location as
    | { pdf_url?: string; landing_page_url?: string }
    | undefined;
  const openAccess = w.open_access as { oa_url?: string } | undefined;

  const concepts = Array.isArray(w.keywords)
    ? (w.keywords as Array<{ display_name?: string }>)
        .map((k) => k.display_name)
        .filter(Boolean)
        .slice(0, 8)
        .join('; ')
    : '';

  const refCount =
    typeof w.referenced_works_count === 'number'
      ? w.referenced_works_count
      : Array.isArray(w.referenced_works)
      ? w.referenced_works.length
      : undefined;

  return {
    key: buildPaperKey(title, doi),
    title,
    authors,
    year: w.publication_year ? String(w.publication_year) : '',
    publishedDate: typeof w.publication_date === 'string' ? w.publication_date : undefined,
    venue: primaryLoc?.source?.display_name || '',
    doi,
    url: doi
      ? `https://doi.org/${doi}`
      : primaryLoc?.landing_page_url || bestOa?.landing_page_url || String(w.id || ''),
    oaPdfUrl: (() => {
      const raw = bestOa?.pdf_url || primaryLoc?.pdf_url || openAccess?.oa_url;
      if (!raw) return undefined;
      return raw
        .replace(
          /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|html)\/([^?#]+?)(?:\.pdf)?\/?$/i,
          'https://arxiv.org/pdf/$1.pdf'
        )
        .replace(
          /^https?:\/\/(?:www\.)?openreview\.net\/forum\?id=([^&#]+)/i,
          'https://openreview.net/pdf?id=$1'
        );
    })(),
    abstract: reconstructAbstract(
      w.abstract_inverted_index as Record<string, number[]> | undefined
    ),
    keywords: concepts,
    citationCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined,
    referenceCount: refCount,
    providers: ['openalex'],
    sourceDatabase: 'openalex',
  };
}

/**
 * Computes the effective per-provider target count matching server pagination scaling.
 */
function computeEffectivePerProviderTarget(params: AcademicSearchParams): number {
  const maxTotal = Math.min(Math.max(params.maxTotalPapers || 250, 10), 1000);
  const requestedPerProvider = Math.min(Math.max(params.maxPerProvider || 50, 10), 500);
  const activeProvidersCount = Math.max(1, params.providers.length);
  return Math.min(
    500,
    Math.min(
      maxTotal,
      Math.max(requestedPerProvider, Math.ceil((maxTotal * 1.8) / activeProvidersCount))
    )
  );
}

/**
 * Multi-page OpenAlex browser-IP fallback (up to 5 pages x 200 items, capped at 500 papers).
 */
export async function fetchOpenAlexBrowser(
  params: AcademicSearchParams,
  targetCountOverride?: number
): Promise<{ papers: DiscoveredPaper[]; pagesFetched: number }> {
  const target = Math.min(
    500,
    Math.max(10, targetCountOverride ?? computeEffectivePerProviderTarget(params))
  );
  const filters: string[] = [];

  if (params.yearFrom) filters.push(`from_publication_date:${params.yearFrom}-01-01`);
  if (params.yearTo) filters.push(`to_publication_date:${params.yearTo}-12-31`);
  if (params.openAccessOnly) filters.push('is_oa:true');
  if (params.publisher === 'acm') {
    filters.push('primary_location.source.host_organization:https://openalex.org/P4310319798');
  } else if (params.publisher === 'ieee') {
    filters.push('primary_location.source.host_organization:https://openalex.org/P4310319808');
  } else if (params.publisher === 'acm_ieee') {
    filters.push(
      'primary_location.source.host_organization:https://openalex.org/P4310319798|https://openalex.org/P4310319808'
    );
  }

  const sortParam =
    params.sortBy === 'recent'
      ? 'publication_date:desc'
      : params.sortBy === 'cited'
      ? 'cited_by_count:desc'
      : 'relevance_score:desc';

  const collected: DiscoveredPaper[] = [];
  const maxPages = Math.min(5, Math.ceil(target / 200) + (params.venue ? 1 : 0));
  let pagesFetched = 0;

  for (let page = 1; page <= maxPages && collected.length < target; page++) {
    const remaining = target - collected.length;
    const perPage = Math.min(200, Math.max(25, params.venue ? Math.min(200, remaining * 2) : remaining));

    const qs = new URLSearchParams({
      search: params.query.trim(),
      'per-page': String(perPage),
      page: String(page),
      sort: sortParam,
    });
    if (filters.length > 0) qs.set('filter', filters.join(','));

    try {
      const res = await browserFetchWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
      if (!res.ok) {
        if (page === 1) {
          throw new Error(`OpenAlex browser HTTP ${res.status}`);
        }
        break;
      }

      const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const results = Array.isArray(json.results) ? json.results : [];
      pagesFetched += 1;

      if (results.length === 0) break;

      const mapped = results
        .map(mapOpenAlexWork)
        .filter((p): p is DiscoveredPaper => Boolean(p))
        .filter((p) => matchesVenueFilter(p, params.venue));

      collected.push(...mapped);
      if (results.length < perPage) break;
    } catch (err) {
      if (page === 1) throw err;
      break;
    }
  }

  return {
    papers: collected.slice(0, target),
    pagesFetched: Math.max(pagesFetched, 1),
  };
}

export function getFallbackEligibleProviders(
  statuses: ProviderSearchStatus[]
): SearchProviderId[] {
  return statuses
    .filter(
      (st) =>
        BROWSER_ELIGIBLE_PROVIDERS.has(st.provider) &&
        (st.fallbackRecommended || Boolean(st.error))
    )
    .map((st) => st.provider);
}

/**
 * Automatic post-search citation validation & enrichment via OpenAlex browser CORS.
 * Enriches papers missing citationCount (especially from arXiv, HAL, and OpenAIRE) using
 * batched DOI lookups (45 DOIs/request) plus title fallback for DOI-less preprints.
 */
export async function enrichDiscoveredPapersCitationsBrowser(
  papers: DiscoveredPaper[]
): Promise<{ papers: DiscoveredPaper[]; enrichedCount: number }> {
  const needsCitations = papers.filter((p) => typeof p.citationCount !== 'number');
  if (needsCitations.length === 0) {
    return { papers, enrichedCount: 0 };
  }

  const updatesByKey = new Map<
    string,
    {
      citationCount?: number;
      referenceCount?: number;
      oaPdfUrl?: string;
      doi?: string;
    }
  >();

  const withDoi: Array<{ key: string; doi: string }> = [];
  const titleOnly: Array<{ key: string; title: string }> = [];

  for (const paper of needsCitations) {
    const cleaned = cleanDoiValue(paper.doi);
    if (cleaned) {
      withDoi.push({ key: paper.key, doi: cleaned });
    } else if (paper.title && paper.title.trim().length > 10) {
      titleOnly.push({ key: paper.key, title: paper.title.trim() });
    }
  }

  // Up to 450 DOIs (10 chunks x 45 DOIs), processed 3 chunks concurrently
  const CHUNK_SIZE = 45;
  const doiChunks: Array<Array<{ key: string; doi: string }>> = [];
  for (let i = 0; i < Math.min(withDoi.length, 450); i += CHUNK_SIZE) {
    doiChunks.push(withDoi.slice(i, i + CHUNK_SIZE));
  }

  const runDoiChunk = async (chunk: Array<{ key: string; doi: string }>) => {
    const filter = `doi:${chunk.map((c) => `https://doi.org/${c.doi}`).join('|')}`;
    const qs = new URLSearchParams({
      filter,
      'per-page': String(CHUNK_SIZE),
      select: 'doi,cited_by_count,referenced_works_count,best_oa_location,primary_location',
    });
    try {
      const res = await browserFetchWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const byDoi = new Map<string, Record<string, unknown>>();
      for (const w of json.results || []) {
        const wDoi = cleanDoiValue(typeof w.doi === 'string' ? w.doi : '').toLowerCase();
        if (wDoi) byDoi.set(wDoi, w);
      }

      for (const item of chunk) {
        const w = byDoi.get(item.doi.toLowerCase());
        if (!w) continue;
        const bestOa = w.best_oa_location as { pdf_url?: string } | undefined;
        const primaryLoc = w.primary_location as { pdf_url?: string } | undefined;
        updatesByKey.set(item.key, {
          citationCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined,
          referenceCount:
            typeof w.referenced_works_count === 'number' ? w.referenced_works_count : undefined,
          oaPdfUrl: bestOa?.pdf_url || primaryLoc?.pdf_url || undefined,
        });
      }
    } catch {
      // Non-fatal: continue remaining chunks
    }
  };

  for (let i = 0; i < doiChunks.length; i += 3) {
    await Promise.all(doiChunks.slice(i, i + 3).map(runDoiChunk));
  }

  // Up to 15 DOI-less papers (e.g., arXiv/HAL preprints) via exact-title match
  const titleTargets = titleOnly.slice(0, 15);
  const runTitleLookup = async (item: { key: string; title: string }) => {
    const qs = new URLSearchParams({
      search: item.title,
      'per-page': '2',
      select: 'title,doi,cited_by_count,referenced_works_count,best_oa_location,primary_location',
    });
    try {
      const res = await browserFetchWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const normTarget = canonicalTitleKey(item.title);
      const match = (json.results || []).find((w) => {
        const wTitle = canonicalTitleKey(String(w.title || ''));
        return (
          wTitle &&
          (wTitle === normTarget ||
            (normTarget.length >= 25 &&
              (wTitle.includes(normTarget.slice(0, 40)) ||
                normTarget.includes(wTitle.slice(0, 40)))))
        );
      });
      if (!match) return;
      const bestOa = match.best_oa_location as { pdf_url?: string } | undefined;
      const primaryLoc = match.primary_location as { pdf_url?: string } | undefined;
      updatesByKey.set(item.key, {
        citationCount: typeof match.cited_by_count === 'number' ? match.cited_by_count : undefined,
        referenceCount:
          typeof match.referenced_works_count === 'number'
            ? match.referenced_works_count
            : undefined,
        oaPdfUrl: bestOa?.pdf_url || primaryLoc?.pdf_url || undefined,
        doi: cleanDoiValue(typeof match.doi === 'string' ? match.doi : '') || undefined,
      });
    } catch {
      // Skip failing item
    }
  };

  for (let i = 0; i < titleTargets.length; i += 3) {
    await Promise.all(titleTargets.slice(i, i + 3).map(runTitleLookup));
  }

  let enrichedCount = 0;
  const updatedPapers = papers.map((paper) => {
    const upd = updatesByKey.get(paper.key);
    if (!upd) return paper;
    const gainedCitation =
      typeof paper.citationCount !== 'number' && typeof upd.citationCount === 'number';
    if (gainedCitation) enrichedCount += 1;
    return {
      ...paper,
      citationCount:
        typeof paper.citationCount === 'number' ? paper.citationCount : upd.citationCount,
      referenceCount:
        typeof paper.referenceCount === 'number' ? paper.referenceCount : upd.referenceCount,
      oaPdfUrl: paper.oaPdfUrl || upd.oaPdfUrl,
      doi: paper.doi || upd.doi || '',
    };
  });

  return { papers: updatedPapers, enrichedCount };
}

/**
 * Runs multi-page browser-IP CORS fallbacks (OpenAlex) when needed, performs unified strict
 * first-occurrence Set deduplication across ALL pages & providers, caps to maxTotalPapers,
 * and runs automatic post-search citation enrichment on papers missing citationCount.
 */
export async function runBrowserFallbacksAndConsolidate(
  params: AcademicSearchParams,
  serverResponse: AcademicSearchResponse,
  onProgress?: (message: string) => void
): Promise<AcademicSearchResponse> {
  const maxTotal = Math.min(Math.max(params.maxTotalPapers || 250, 10), 1000);
  const toRecover = getFallbackEligibleProviders(serverResponse.providerStatuses);

  const recoveredPapers: DiscoveredPaper[] = [];
  const updatedStatusByProvider = new Map<SearchProviderId, ProviderSearchStatus>(
    serverResponse.providerStatuses.map((st) => [st.provider, { ...st }])
  );

  if (toRecover.length > 0) {
    onProgress?.(
      `Consultando ${toRecover.join(', ')} pelo IP do navegador (paginação automática) e limpando duplicatas...`
    );

    await Promise.all(
      toRecover.map(async (provider) => {
        const started = Date.now();
        try {
          let fetchedPapers: DiscoveredPaper[] = [];
          let pagesFetched = 1;
          if (provider === 'openalex') {
            const out = await fetchOpenAlexBrowser(params);
            fetchedPapers = out.papers;
            pagesFetched = out.pagesFetched;
          }

          recoveredPapers.push(...fetchedPapers);
          updatedStatusByProvider.set(provider, {
            provider,
            count: fetchedPapers.length,
            durationMs: Date.now() - started,
            retries: 0,
            pagesFetched,
            viaBrowserFallback: true,
            fallbackRecommended: false,
            statusReason: undefined,
            error: undefined,
          });
        } catch (err) {
          const prev = updatedStatusByProvider.get(provider);
          updatedStatusByProvider.set(provider, {
            provider,
            count: 0,
            durationMs: Date.now() - started,
            retries: prev?.retries ?? 0,
            fallbackRecommended: false,
            viaBrowserFallback: false,
            statusReason: prev?.statusReason || 'rate_limited',
            error:
              err instanceof Error
                ? err.message
                : prev?.error || 'Browser fallback blocked or unavailable.',
          });
        }
      })
    );
  }

  // Always run unified strict first-occurrence Set deduplication BEFORE slicing or citation enrichment
  const combined = [...serverResponse.papers, ...recoveredPapers];
  const { uniquePapers } = deduplicatePapersFirstOccurrence(combined);
  const sortedUnique = sortDiscoveredPapers(uniquePapers, params.sortBy);
  let finalPapers = sortedUnique.slice(0, maxTotal);

  const serverRaw = serverResponse.rawTotalCount ?? serverResponse.papers.length;
  const totalRaw = serverRaw + recoveredPapers.length;
  const totalDuplicatesRemoved = Math.max(
    serverResponse.duplicatesRemoved ?? 0,
    Math.max(0, totalRaw - uniquePapers.length)
  );

  // Automatic post-search citation validation & enrichment pass
  let totalCitationsEnriched = serverResponse.citationsEnrichedCount ?? 0;
  const missingCitCount = finalPapers.filter((p) => typeof p.citationCount !== 'number').length;

  if (missingCitCount > 0) {
    onProgress?.(
      `Validando e enriquecendo citações de ${missingCitCount} artigos únicos via OpenAlex...`
    );
    const enriched = await enrichDiscoveredPapersCitationsBrowser(finalPapers);
    finalPapers = enriched.papers;
    totalCitationsEnriched += enriched.enrichedCount;

    if (params.sortBy === 'cited' && enriched.enrichedCount > 0) {
      finalPapers = sortDiscoveredPapers(finalPapers, 'cited');
    }
  }

  return {
    ...serverResponse,
    papers: finalPapers,
    providerStatuses: serverResponse.providerStatuses.map(
      (orig) => updatedStatusByProvider.get(orig.provider) || orig
    ),
    rawTotalCount: totalRaw,
    duplicatesRemoved: totalDuplicatesRemoved,
    citationsEnrichedCount: totalCitationsEnriched,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Browser-IP OpenAlex Snowballing using native cites/cited_by filters and DOI -> title fallback.
 */
export async function fetchSnowballBrowser(input: {
  doi?: string;
  title?: string;
  direction: 'references' | 'citations';
  limit?: number;
}): Promise<{ papers: DiscoveredPaper[]; provider: SearchProviderId }> {
  const limit = Math.min(Math.max(input.limit || 100, 10), 100);
  const doi = cleanDoiValue(input.doi);
  const title = (input.title || '').trim();

  let workId = '';
  let referencedIds: string[] = [];

  if (doi) {
    try {
      const qs = new URLSearchParams({
        filter: `doi:https://doi.org/${doi}`,
        'per-page': '1',
        select: 'id,referenced_works',
      });
      const res = await browserFetchWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
      if (res.ok) {
        const json = (await res.json()) as {
          results?: Array<{ id?: string; referenced_works?: string[] }>;
        };
        const first = json.results?.[0];
        if (first?.id) {
          workId = first.id;
          referencedIds = Array.isArray(first.referenced_works) ? first.referenced_works : [];
        }
      }
    } catch {
      // Fall through to title lookup
    }
  }

  // Always fall back to title lookup if DOI didn't match in OpenAlex
  if (!workId && title.length >= 6) {
    try {
      const qs = new URLSearchParams({
        search: title,
        'per-page': '3',
        select: 'id,title,referenced_works',
      });
      const res = await browserFetchWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
      if (res.ok) {
        const json = (await res.json()) as {
          results?: Array<{ id?: string; title?: string; referenced_works?: string[] }>;
        };
        const normTarget = canonicalTitleKey(title);
        const best =
          (json.results || []).find((w) => {
            const wt = canonicalTitleKey(w.title || '');
            return (
              wt &&
              (wt === normTarget ||
                (normTarget.length >= 20 &&
                  (wt.includes(normTarget.slice(0, 35)) || normTarget.includes(wt.slice(0, 35)))))
            );
          }) || json.results?.[0];
        if (best?.id) {
          workId = best.id;
          referencedIds = Array.isArray(best.referenced_works) ? best.referenced_works : [];
        }
      }
    } catch {
      // Ignore
    }
  }

  if (!workId) return { papers: [], provider: 'openalex' };

  const shortWorkId = workId.replace(/^https?:\/\/openalex\.org\//i, '');
  const filterExpr =
    input.direction === 'citations' ? `cites:${shortWorkId}` : `cited_by:${shortWorkId}`;

  const qs = new URLSearchParams({
    filter: filterExpr,
    'per-page': String(limit),
    sort: 'cited_by_count:desc',
  });

  let raw: DiscoveredPaper[] = [];
  try {
    const res = await browserFetchWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
    if (res.ok) {
      const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
      raw = (json.results || [])
        .map((w): DiscoveredPaper | null => {
          const mapped = mapOpenAlexWork(w);
          return mapped ? { ...mapped, snowballSource: 'openalex' } : null;
        })
        .filter((x): x is DiscoveredPaper => x !== null);
    }
  } catch {
    // Try chunked referenced_works fallback below if references
  }

  // Fallback for references if cited_by returned empty but referenced_works array is populated
  if (raw.length === 0 && input.direction === 'references' && referencedIds.length > 0) {
    const batchIds = referencedIds
      .slice(0, Math.min(limit, 50))
      .map((id) => id.replace(/^https?:\/\/openalex\.org\//i, ''));
    try {
      const fallbackQs = new URLSearchParams({
        filter: `openalex:${batchIds.join('|')}`,
        'per-page': String(batchIds.length),
        sort: 'cited_by_count:desc',
      });
      const res = await browserFetchWithTimeout(
        `https://api.openalex.org/works?${fallbackQs.toString()}`
      );
      if (res.ok) {
        const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
        raw = (json.results || [])
          .map((w): DiscoveredPaper | null => {
            const mapped = mapOpenAlexWork(w);
            return mapped ? { ...mapped, snowballSource: 'openalex' } : null;
          })
          .filter((x): x is DiscoveredPaper => x !== null);
      }
    } catch {
      // Ignore
    }
  }

  const { uniquePapers } = deduplicatePapersFirstOccurrence(raw);
  return { papers: uniquePapers, provider: 'openalex' };
}

/**
 * Consolidates server Snowballing results with browser-IP OpenAlex CORS fallback,
 * batch DOI citation/PDF enrichment, and automatic OpenAlex title resolution for
 * DOI-less Crossref references (keeping all unresolved items clearly preserved).
 */
export async function consolidateSnowballWithBrowserOpenAlex(
  input: {
    doi?: string;
    title?: string;
    direction: 'references' | 'citations';
    limit?: number;
  },
  serverResponse: SnowballSearchResponse | null,
  onProgress?: (msg: string) => void
): Promise<SnowballSearchResponse> {
  const limit = Math.min(Math.max(input.limit || 100, 10), 100);
  const effectiveDoi = cleanDoiValue(serverResponse?.resolvedSeedDoi || input.doi);
  const providersUsed = new Set<SnowballSourceId>(serverResponse?.providersUsed || []);

  let browserOpenAlexPapers: DiscoveredPaper[] = [];
  const shouldFetchOpenAlexBrowser =
    !serverResponse ||
    Boolean(serverResponse.openalexFallbackRecommended) ||
    !providersUsed.has('openalex');

  if (shouldFetchOpenAlexBrowser) {
    onProgress?.('Consultando OpenAlex pelo IP do navegador para completar referências e citações...');
    try {
      const oaRes = await fetchSnowballBrowser({
        doi: effectiveDoi || undefined,
        title: input.title,
        direction: input.direction,
        limit,
      });
      browserOpenAlexPapers = oaRes.papers;
      if (browserOpenAlexPapers.length > 0) {
        providersUsed.add('openalex');
      }
    } catch {
      // Continue with server papers
    }
  }

  // Merge: prefer Semantic Scholar & OpenAlex (richest metadata), then Crossref/OpenCitations
  const serverPapers = serverResponse?.papers || [];
  const serverHighPriority = serverPapers.filter(
    (p) => p.snowballSource === 'semantic_scholar' || p.snowballSource === 'openalex'
  );
  const serverOther = serverPapers.filter(
    (p) => p.snowballSource !== 'semantic_scholar' && p.snowballSource !== 'openalex'
  );

  const initialCombined = [...serverHighPriority, ...browserOpenAlexPapers, ...serverOther];
  let { uniquePapers } = deduplicatePapersFirstOccurrence(initialCombined);
  uniquePapers = uniquePapers.slice(0, limit);

  // Batch-enrich DOI items missing citations/OA PDF & attempt OpenAlex title resolution for DOI-less Crossref refs
  const doiItemsNeedingEnrichment = uniquePapers.filter(
    (p) => p.doi && (typeof p.citationCount !== 'number' || !p.oaPdfUrl)
  );
  const noDoiRefs = uniquePapers.filter((p) => !p.doi && p.title.trim().length >= 12);

  if (doiItemsNeedingEnrichment.length > 0 || noDoiRefs.length > 0) {
    onProgress?.(
      noDoiRefs.length > 0
        ? 'Resolvendo referências sem DOI e enriquecendo citações via OpenAlex...'
        : 'Enriquecendo citações e links OA via OpenAlex...'
    );

    const updatesByKey = new Map<string, Partial<DiscoveredPaper>>();

    // 1. Batch DOI enrichment (up to 90 DOIs = 2 chunks of 45)
    const CHUNK_SIZE = 45;
    for (let i = 0; i < Math.min(doiItemsNeedingEnrichment.length, 90); i += CHUNK_SIZE) {
      const chunk = doiItemsNeedingEnrichment.slice(i, i + CHUNK_SIZE);
      const filter = `doi:${chunk.map((c) => `https://doi.org/${c.doi}`).join('|')}`;
      try {
        const qs = new URLSearchParams({
          filter,
          'per-page': String(CHUNK_SIZE),
          select: 'doi,cited_by_count,best_oa_location,primary_location',
        });
        const res = await browserFetchWithTimeout(
          `https://api.openalex.org/works?${qs.toString()}`
        );
        if (!res.ok) continue;
        const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
        const byDoi = new Map<string, Record<string, unknown>>();
        for (const w of json.results || []) {
          const wDoi = cleanDoiValue(typeof w.doi === 'string' ? w.doi : '').toLowerCase();
          if (wDoi) byDoi.set(wDoi, w);
        }
        for (const item of chunk) {
          const w = byDoi.get(item.doi.toLowerCase());
          if (!w) continue;
          const bestOa = w.best_oa_location as { pdf_url?: string } | undefined;
          const primaryLoc = w.primary_location as { pdf_url?: string } | undefined;
          updatesByKey.set(item.key, {
            citationCount:
              typeof w.cited_by_count === 'number' ? w.cited_by_count : item.citationCount,
            oaPdfUrl: item.oaPdfUrl || bestOa?.pdf_url || primaryLoc?.pdf_url || undefined,
          });
        }
      } catch {
        // Non-fatal
      }
    }

    // 2. Attempt OpenAlex title resolution for up to 15 DOI-less Crossref references (3 concurrent)
    const titleTargets = noDoiRefs.slice(0, 15);
    const resolveNoDoiRef = async (paper: DiscoveredPaper) => {
      try {
        const qs = new URLSearchParams({
          search: paper.title.slice(0, 160),
          'per-page': '2',
        });
        const res = await browserFetchWithTimeout(
          `https://api.openalex.org/works?${qs.toString()}`
        );
        if (!res.ok) return;
        const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
        const normTarget = canonicalTitleKey(paper.title);
        const match = (json.results || []).find((w) => {
          const wt = canonicalTitleKey(String(w.title || w.display_name || ''));
          return (
            wt &&
            (wt === normTarget ||
              (normTarget.length >= 22 &&
                (wt.includes(normTarget.slice(0, 38)) || normTarget.includes(wt.slice(0, 38)))))
          );
        });
        if (!match) return;
        const mapped = mapOpenAlexWork(match);
        if (!mapped) return;
        updatesByKey.set(paper.key, {
          doi: mapped.doi || '',
          url: mapped.url || (mapped.doi ? `https://doi.org/${mapped.doi}` : ''),
          oaPdfUrl: mapped.oaPdfUrl,
          authors: paper.authors || mapped.authors,
          year: paper.year || mapped.year,
          venue: paper.venue || mapped.venue,
          abstract: paper.abstract || mapped.abstract,
          citationCount:
            typeof mapped.citationCount === 'number' ? mapped.citationCount : paper.citationCount,
          snowballSource: mapped.doi ? 'openalex' : paper.snowballSource,
        });
        if (mapped.doi) providersUsed.add('openalex');
      } catch {
        // Leave unresolved reference intact
      }
    };

    for (let i = 0; i < titleTargets.length; i += 3) {
      await Promise.all(titleTargets.slice(i, i + 3).map(resolveNoDoiRef));
    }

    if (updatesByKey.size > 0) {
      const upgraded = uniquePapers.map((p) => {
        const upd = updatesByKey.get(p.key);
        if (!upd) return p;
        const nextDoi = upd.doi ?? p.doi;
        return {
          ...p,
          ...upd,
          key: buildPaperKey(p.title, nextDoi),
        };
      });
      uniquePapers = deduplicatePapersFirstOccurrence(upgraded).uniquePapers.slice(0, limit);
    }
  }

  const primaryProvider: SearchProviderId = providersUsed.has('semantic_scholar')
    ? 'semantic_scholar'
    : providersUsed.has('openalex')
    ? 'openalex'
    : 'crossref';

  return {
    papers: uniquePapers,
    provider: primaryProvider,
    providersUsed: Array.from(providersUsed),
    totalFound: uniquePapers.length,
    resolvedSeedDoi: effectiveDoi || undefined,
    openalexFallbackRecommended: false,
  };
}

/**
 * Browser-IP fallback for batch OpenAlex citation enrichment on project articles.
 */
export async function enrichCitationsOpenAlexBrowser(
  items: Array<{ id: string; doi?: string; title?: string }>
): Promise<
  Array<{
    id: string;
    citationCount?: number;
    referenceCount?: number;
    oaPdfUrl?: string;
    doi?: string;
    venue?: string;
    year?: string;
  }>
> {
  const results = new Map<
    string,
    {
      id: string;
      citationCount?: number;
      referenceCount?: number;
      oaPdfUrl?: string;
      doi?: string;
      venue?: string;
      year?: string;
    }
  >();

  const withDoi: Array<{ id: string; doi: string }> = [];
  const titleOnly: Array<{ id: string; title: string }> = [];

  for (const item of items) {
    const cleaned = cleanDoiValue(item.doi);
    if (cleaned) withDoi.push({ id: item.id, doi: cleaned });
    else if (item.title && item.title.trim().length > 8) {
      titleOnly.push({ id: item.id, title: item.title.trim() });
    }
  }

  const CHUNK_SIZE = 45;
  for (let i = 0; i < withDoi.length; i += CHUNK_SIZE) {
    const chunk = withDoi.slice(i, i + CHUNK_SIZE);
    const filter = `doi:${chunk.map((c) => `https://doi.org/${c.doi}`).join('|')}`;
    try {
      const res = await browserFetchWithTimeout(
        `https://api.openalex.org/works?filter=${encodeURIComponent(
          filter
        )}&per-page=${CHUNK_SIZE}`
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const byDoi = new Map<string, Record<string, unknown>>();
      for (const w of json.results || []) {
        const wDoi = cleanDoiValue(typeof w.doi === 'string' ? w.doi : '').toLowerCase();
        if (wDoi) byDoi.set(wDoi, w);
      }

      for (const item of chunk) {
        const w = byDoi.get(item.doi.toLowerCase());
        if (!w) continue;
        const bestOa = w.best_oa_location as { pdf_url?: string } | undefined;
        const primaryLoc = w.primary_location as
          | { source?: { display_name?: string }; pdf_url?: string }
          | undefined;
        results.set(item.id, {
          id: item.id,
          citationCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined,
          referenceCount: Array.isArray(w.referenced_works) ? w.referenced_works.length : undefined,
          oaPdfUrl: bestOa?.pdf_url || primaryLoc?.pdf_url || undefined,
          doi: item.doi,
          venue: primaryLoc?.source?.display_name || undefined,
          year: w.publication_year ? String(w.publication_year) : undefined,
        });
      }
    } catch {
      // Continue remaining chunks
    }
  }

  for (const item of titleOnly.slice(0, 12)) {
    try {
      const res = await browserFetchWithTimeout(
        `https://api.openalex.org/works?search=${encodeURIComponent(item.title)}&per-page=2`
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const normTarget = canonicalTitleKey(item.title);
      const match = (json.results || []).find((w) => {
        const wTitle = canonicalTitleKey(String(w.title || ''));
        return wTitle && (wTitle === normTarget || wTitle.includes(normTarget.slice(0, 40)));
      });
      if (match) {
        const bestOa = match.best_oa_location as { pdf_url?: string } | undefined;
        const primaryLoc = match.primary_location as
          | { source?: { display_name?: string }; pdf_url?: string }
          | undefined;
        results.set(item.id, {
          id: item.id,
          citationCount: typeof match.cited_by_count === 'number' ? match.cited_by_count : undefined,
          referenceCount: Array.isArray(match.referenced_works)
            ? match.referenced_works.length
            : undefined,
          oaPdfUrl: bestOa?.pdf_url || primaryLoc?.pdf_url || undefined,
          doi: cleanDoiValue(typeof match.doi === 'string' ? match.doi : '') || undefined,
          venue: primaryLoc?.source?.display_name || undefined,
          year: match.publication_year ? String(match.publication_year) : undefined,
        });
      }
    } catch {
      // Skip failing item
    }
  }

  return Array.from(results.values());
}
