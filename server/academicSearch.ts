import crypto from 'node:crypto';
import { getCredential } from './credentialStore.ts';
import * as cheerio from 'cheerio';
import type {
  AcademicSearchParams,
  AcademicSearchResponse,
  DiscoveredPaper,
  ProviderSearchStatus,
  ProviderStatusReason,
  ProviderVerificationResult,
  PublisherFilter,
  SearchProviderId,
  SearchProvidersAuthStatus,
  SnowballSearchResponse,
  SnowballSourceId,
} from '../src/types.ts';
import {
  buildPaperKey,
  canonicalTitleKey,
  cleanDoiValue,
  deduplicatePapersFirstOccurrence,
  sortDiscoveredPapers,
} from '../src/utils/paperDedup.ts';

const REQUEST_TIMEOUT_MS = 14000;
const VERIFY_TIMEOUT_MS = 8000;
const MAX_RETRIES = 2;
const KEY_VERIFY_TTL_MS = 5 * 60 * 1000;

type VerifiableProviderId = 'semantic_scholar' | 'core' | 'openalex';

interface KeyVerificationCacheEntry {
  keyHash: string;
  valid: boolean;
  httpStatus?: number;
  reason?: ProviderVerificationResult['reason'];
  message: string;
  checkedAt: number;
}

const keyVerificationCache = new Map<VerifiableProviderId, KeyVerificationCacheEntry>();

class ProviderStatusError extends Error {
  readonly statusReason: ProviderStatusReason;
  readonly fallbackRecommended: boolean;
  readonly httpStatus?: number;

  constructor(
    message: string,
    opts: {
      statusReason: ProviderStatusReason;
      fallbackRecommended?: boolean;
      httpStatus?: number;
    }
  ) {
    super(message);
    this.name = 'ProviderStatusError';
    this.statusReason = opts.statusReason;
    this.fallbackRecommended = Boolean(opts.fallbackRecommended);
    this.httpStatus = opts.httpStatus;
  }
}

interface AdapterResult {
  papers: DiscoveredPaper[];
  raw: unknown;
  retries: number;
  pagesFetched: number;
  warning?: string;
}

const SEARCH_STOPWORDS = new Set([
  'and',
  'or',
  'not',
  'the',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'about',
  'over',
  'under',
  'between',
  'through',
  'using',
  'via',
  'in',
  'of',
  'on',
  'to',
  'by',
  'at',
  'as',
  'is',
  'are',
  'be',
  'an',
  'de',
  'da',
  'do',
  'dos',
  'das',
  'em',
  'para',
  'com',
  'por',
  'uma',
  'um',
  'os',
  'as',
  'na',
  'no',
  'ou',
  'e',
]);

const GENERIC_METHOD_TERMS = new Set([
  'empirical',
  'study',
  'studies',
  'survey',
  'review',
  'systematic',
  'analysis',
  'evaluation',
  'approach',
  'method',
  'framework',
  'paper',
  'article',
  'research',
]);

function getPoliteEmail(): string {
  const configured = getCredential('ACADEMIC_API_EMAIL');
  return configured || 'papyr-research@example.org';
}

function getOpenAlexApiKey(): string {
  return getCredential('OPENALEX_API_KEY');
}

function getSemanticScholarApiKey(): string {
  return getCredential('SEMANTIC_SCHOLAR_API_KEY');
}

function getCoreApiKey(): string {
  return getCredential('CORE_API_KEY');
}

const PROCESS_KEY_CACHE_SALT = crypto.randomBytes(16);
const keyFingerprintMemo = new Map<string, string>();

export function clearProviderVerificationCache(): void {
  keyVerificationCache.clear();
  keyFingerprintMemo.clear();
}

function isLikelyPlaceholderKey(val: string): boolean {
  if (!val || val.length < 8) return true;
  const lower = val.toLowerCase();
  return (
    lower.includes('your_key') ||
    lower.includes('your-key') ||
    lower.includes('api_key_here') ||
    lower.includes('placeholder') ||
    lower.includes('changeme') ||
    lower.includes('example') ||
    /^<.*>$/.test(lower)
  );
}

function fingerprintProviderKey(val: string): string {
  if (!val) return 'empty';
  const memoized = keyFingerprintMemo.get(val);
  if (memoized) return memoized;
  const derived = crypto.scryptSync(val, PROCESS_KEY_CACHE_SALT, 16).toString('hex');
  if (keyFingerprintMemo.size >= 12) {
    keyFingerprintMemo.clear();
  }
  keyFingerprintMemo.set(val, derived);
  return derived;
}

function getRawKeyForProvider(provider: VerifiableProviderId): string {
  if (provider === 'semantic_scholar') return getSemanticScholarApiKey();
  if (provider === 'core') return getCoreApiKey();
  return getOpenAlexApiKey();
}

function markProviderKeyInvalid(provider: VerifiableProviderId, httpStatus: number, message: string): void {
  const raw = getRawKeyForProvider(provider);
  keyVerificationCache.set(provider, {
    keyHash: fingerprintProviderKey(raw),
    valid: false,
    httpStatus,
    reason: 'invalid_key',
    message,
    checkedAt: Date.now(),
  });
}

function getPoliteUserAgent(): string {
  return `Papyr/2.0 (Academic Literature Synthesis; +https://github.com/drayonrichard/Papyr; mailto:${getPoliteEmail()})`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(seconds * 1000, 1000), 5000);
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) return Math.min(delta, 5000);
  }
  return null;
}

/**
 * Performs a real lightweight upstream probe using the server-side API key.
 * Only marks the provider as valid when the upstream API accepts the key with HTTP 200.
 */
async function probeProviderKeyInternal(
  provider: VerifiableProviderId,
  forceRefresh = false
): Promise<KeyVerificationCacheEntry> {
  const rawKey = getRawKeyForProvider(provider);
  const keyHash = fingerprintProviderKey(rawKey);
  const envName =
    provider === 'semantic_scholar'
      ? 'SEMANTIC_SCHOLAR_API_KEY'
      : provider === 'core'
      ? 'CORE_API_KEY'
      : 'OPENALEX_API_KEY';

  if (!rawKey || isLikelyPlaceholderKey(rawKey)) {
    const entry: KeyVerificationCacheEntry = {
      keyHash,
      valid: false,
      reason: 'missing_key',
      message: `Variável ${envName} não configurada ou inválida no servidor.`,
      checkedAt: Date.now(),
    };
    keyVerificationCache.set(provider, entry);
    return entry;
  }

  const cached = keyVerificationCache.get(provider);
  if (
    !forceRefresh &&
    cached &&
    cached.keyHash === keyHash &&
    Date.now() - cached.checkedAt < KEY_VERIFY_TTL_MS
  ) {
    return cached;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS);

  try {
    let url = '';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': getPoliteUserAgent(),
    };

    if (provider === 'semantic_scholar') {
      url = 'https://api.semanticscholar.org/graph/v1/paper/search?query=software&limit=1&fields=title';
      headers['x-api-key'] = rawKey;
    } else if (provider === 'core') {
      url = 'https://api.core.ac.uk/v3/search/works?q=software&limit=1';
      headers.Authorization = `Bearer ${rawKey}`;
    } else {
      const qs = new URLSearchParams({
        search: 'software',
        'per-page': '1',
        mailto: getPoliteEmail(),
        api_key: rawKey,
      });
      url = `https://api.openalex.org/works?${qs.toString()}`;
    }

    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers,
    });
    clearTimeout(timer);

    if (res.status === 200) {
      const entry: KeyVerificationCacheEntry = {
        keyHash,
        valid: true,
        httpStatus: 200,
        message: 'Chave validada com sucesso junto à API oficial.',
        checkedAt: Date.now(),
      };
      keyVerificationCache.set(provider, entry);
      return entry;
    }

    if (res.status === 401 || res.status === 403) {
      const entry: KeyVerificationCacheEntry = {
        keyHash,
        valid: false,
        httpStatus: res.status,
        reason: 'invalid_key',
        message: `Chave rejeitada pela API oficial (HTTP ${res.status}). Verifique o valor de ${envName}.`,
        checkedAt: Date.now(),
      };
      keyVerificationCache.set(provider, entry);
      return entry;
    }

    if (res.status === 429) {
      const entry: KeyVerificationCacheEntry = {
        keyHash,
        valid: false,
        httpStatus: 429,
        reason: 'rate_limited',
        message: `A API retornou limite de requisições (HTTP 429). Confirme se ${envName} está ativa e tente novamente.`,
        checkedAt: Date.now(),
      };
      keyVerificationCache.set(provider, entry);
      return entry;
    }

    const entry: KeyVerificationCacheEntry = {
      keyHash,
      valid: false,
      httpStatus: res.status,
      reason: 'network_error',
      message: `Falha na validação upstream (HTTP ${res.status}).`,
      checkedAt: Date.now(),
    };
    keyVerificationCache.set(provider, entry);
    return entry;
  } catch {
    clearTimeout(timer);
    const entry: KeyVerificationCacheEntry = {
      keyHash,
      valid: false,
      reason: 'network_error',
      message: 'Tempo esgotado ou erro de rede ao validar a chave no provedor.',
      checkedAt: Date.now(),
    };
    keyVerificationCache.set(provider, entry);
    return entry;
  }
}

export async function getVerifiedProvidersAuthStatus(
  forceRefresh = false
): Promise<SearchProvidersAuthStatus> {
  const [s2, core, oa] = await Promise.all([
    probeProviderKeyInternal('semantic_scholar', forceRefresh),
    probeProviderKeyInternal('core', forceRefresh),
    probeProviderKeyInternal('openalex', forceRefresh),
  ]);

  return {
    semantic_scholar: s2.valid,
    core: core.valid,
    openalex: oa.valid,
    politeEmail: Boolean(getCredential('ACADEMIC_API_EMAIL')),
  };
}

export async function verifyProviderApiKey(
  provider: VerifiableProviderId,
  forceRefresh = true
): Promise<ProviderVerificationResult> {
  const rawKey = getRawKeyForProvider(provider);
  const configured = Boolean(rawKey) && !isLikelyPlaceholderKey(rawKey);
  const probe = await probeProviderKeyInternal(provider, forceRefresh);
  const authStatus = await getVerifiedProvidersAuthStatus(false);

  return {
    provider,
    configured,
    valid: probe.valid,
    httpStatus: probe.httpStatus,
    reason: probe.reason,
    message: probe.message,
    authStatus,
  };
}

/**
 * Shared resilient HTTP fetcher respecting Retry-After and exponential backoff (2s -> 4s -> 8s)
 * on HTTP 429 Too Many Requests and 503 Service Unavailable.
 */
async function fetchWithBackoff(
  url: string,
  headers: Record<string, string> = {},
  options: { fastFail429?: boolean; maxRetries?: number } = {}
): Promise<{ response: Response; retries: number }> {
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  let retries = 0;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': getPoliteUserAgent(),
          ...headers,
        },
      });
      clearTimeout(timer);

      if (response.status === 429 && options.fastFail429) {
        return { response, retries };
      }

      if ((response.status === 429 || response.status === 503) && attempt < maxRetries) {
        retries++;
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const baseBackoff = 2000 * Math.pow(2, attempt);
        const jitter = Math.floor(Math.random() * 350);
        await sleep(retryAfterMs ?? baseBackoff + jitter);
        continue;
      }

      return { response, retries };
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < maxRetries) {
        retries++;
        const baseBackoff = 2000 * Math.pow(2, attempt);
        await sleep(baseBackoff);
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Upstream request failed after retries.');
}

function stripXmlTags(text?: string | null): string {
  if (!text) return '';
  return String(text)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safePublicHref(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return '';
}

function extractKeywords(rawQuery: string, limit = 6, dropGenericMethod = false): string[] {
  const tokens = rawQuery
    .replace(/["'()\[\]{}:;,?!]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}-]/gu, '').toLowerCase())
    .filter((t) => t.length >= 2 && !SEARCH_STOPWORDS.has(t));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const t of tokens) {
    if (!seen.has(t)) {
      seen.add(t);
      unique.push(t);
    }
  }

  if (dropGenericMethod) {
    const domainOnly = unique.filter((t) => !GENERIC_METHOD_TERMS.has(t));
    if (domainOnly.length >= 2) {
      return domainOnly.slice(0, limit);
    }
  }

  return unique.slice(0, limit);
}

function reconstructOpenAlexAbstract(invertedIndex?: Record<string, number[]> | null): string {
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

function extractUrlHostname(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function matchesPublisher(paper: DiscoveredPaper, publisher: PublisherFilter): boolean {
  if (publisher === 'all') return true;
  const doi = paper.doi.toLowerCase();
  const venue = paper.venue.toLowerCase();
  const host = extractUrlHostname(paper.url);

  const isAcm =
    doi.startsWith('10.1145/') ||
    venue.includes('acm') ||
    venue.includes('tosem') ||
    venue.includes('fse') ||
    venue.includes('icse') ||
    venue.includes('chi ') ||
    host === 'dl.acm.org' ||
    host.endsWith('.acm.org');

  const isIeee =
    doi.startsWith('10.1109/') ||
    venue.includes('ieee') ||
    venue.includes('tse') ||
    venue.includes('icse') ||
    venue.includes('ase ') ||
    host === 'ieeexplore.ieee.org' ||
    host.endsWith('.ieee.org');

  if (publisher === 'acm') return isAcm;
  if (publisher === 'ieee') return isIeee;
  return isAcm || isIeee;
}

function matchesVenueFilter(paper: DiscoveredPaper, venueQuery?: string): boolean {
  const trimmed = (venueQuery || '').trim().toLowerCase();
  if (!trimmed) return true;
  return paper.venue.toLowerCase().includes(trimmed);
}

function matchesYearRange(yearStr: string, yearFrom?: number, yearTo?: number): boolean {
  const num = Number(yearStr);
  if (!Number.isFinite(num) || num === 0) return true;
  if (yearFrom && num < yearFrom) return false;
  if (yearTo && num > yearTo) return false;
  return true;
}

function appendOpenAlexAuthParams(qs: URLSearchParams): void {
  qs.set('mailto', getPoliteEmail());
  const apiKey = getOpenAlexApiKey();
  if (apiKey && !isLikelyPlaceholderKey(apiKey)) {
    qs.set('api_key', apiKey);
  }
}

// ============================================================================
// 1. OpenAlex Adapter (Multi-page up to 5 pages x 200 = 1000, Browser Fallback on 429)
// ============================================================================
async function searchOpenAlex(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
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

  const hasApiKey = Boolean(getOpenAlexApiKey()) && !isLikelyPlaceholderKey(getOpenAlexApiKey());
  const maxPages = Math.min(Math.ceil(targetCount / 200), 5);
  const collected: DiscoveredPaper[] = [];
  let totalRetries = 0;
  let pagesFetched = 0;

  for (let page = 1; page <= maxPages; page++) {
    const remaining = targetCount - collected.length;
    if (remaining <= 0) break;
    const perPage = Math.min(Math.max(remaining, 10), 200);

    const qs = new URLSearchParams({
      search: params.query.trim(),
      'per-page': String(perPage),
      page: String(page),
      sort: sortParam,
    });
    appendOpenAlexAuthParams(qs);
    if (filters.length > 0) qs.set('filter', filters.join(','));

    const url = `https://api.openalex.org/works?${qs.toString()}`;
    const { response, retries } = await fetchWithBackoff(
      url,
      { Accept: 'application/json' },
      { fastFail429: !hasApiKey }
    );
    totalRetries += retries;

    if (response.status === 429 || response.status === 403) {
      if (page === 1) {
        if (response.status === 403 && hasApiKey) {
          markProviderKeyInvalid('openalex', 403, 'OpenAlex HTTP 403 (chave rejeitada).');
        }
        throw new ProviderStatusError(
          `OpenAlex HTTP ${response.status} on shared server IP (browser fallback eligible).`,
          { statusReason: 'rate_limited', fallbackRecommended: true, httpStatus: response.status }
        );
      }
      break;
    }
    if (!response.ok) {
      if (page === 1) throw new Error(`OpenAlex HTTP ${response.status}`);
      break;
    }

    pagesFetched += 1;
    const json = (await response.json()) as { results?: Array<Record<string, unknown>> };
    const results = Array.isArray(json.results) ? json.results : [];
    if (results.length === 0) break;

    const mapped = results
      .map((w): DiscoveredPaper | null => {
        const title = stripXmlTags(String(w.title || w.display_name || ''));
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

        const rawOaCandidate =
          safePublicHref(bestOa?.pdf_url) ||
          safePublicHref(primaryLoc?.pdf_url) ||
          safePublicHref(openAccess?.oa_url) ||
          undefined;
        const oaPdfUrl = rawOaCandidate
          ? rawOaCandidate
              .replace(
                /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|html)\/([^?#]+?)(?:\.pdf)?\/?$/i,
                'https://arxiv.org/pdf/$1.pdf'
              )
              .replace(
                /^https?:\/\/(?:www\.)?openreview\.net\/forum\?id=([^&#]+)/i,
                'https://openreview.net/pdf?id=$1'
              )
          : undefined;

        const abstract = reconstructOpenAlexAbstract(
          w.abstract_inverted_index as Record<string, number[]> | undefined
        );
        const concepts = Array.isArray(w.keywords)
          ? (w.keywords as Array<{ display_name?: string }>)
              .map((k) => k.display_name)
              .filter(Boolean)
              .slice(0, 8)
              .join('; ')
          : '';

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
            : safePublicHref(primaryLoc?.landing_page_url) ||
              safePublicHref(bestOa?.landing_page_url) ||
              safePublicHref(String(w.id || '')),
          oaPdfUrl,
          abstract,
          keywords: concepts,
          citationCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined,
          referenceCount: Array.isArray(w.referenced_works) ? w.referenced_works.length : undefined,
          providers: ['openalex'],
          sourceDatabase: 'openalex',
        };
      })
      .filter((p): p is DiscoveredPaper => Boolean(p))
      .filter((p) => matchesVenueFilter(p, params.venue));

    collected.push(...mapped);
    if (results.length < perPage) break;
  }

  return {
    papers: collected.slice(0, targetCount),
    raw: { count: collected.length, pagesFetched },
    retries: totalRetries,
    pagesFetched,
  };
}

// ============================================================================
// 2. Crossref Adapter (Multi-page cursor=* pagination, DOI prefix 10.1145/10.1109)
// ============================================================================
async function fetchCrossrefPaginated(
  params: AcademicSearchParams,
  targetCount: number,
  doiPrefix?: string
): Promise<AdapterResult> {
  const filters: string[] = [];
  const todayIso = new Date().toISOString().slice(0, 10);
  const currentYear = new Date().getFullYear();

  if (doiPrefix) filters.push(`prefix:${doiPrefix}`);
  if (params.yearFrom) {
    filters.push(`from-pub-date:${params.yearFrom}-01-01`);
  } else if (params.sortBy === 'recent') {
    filters.push(`from-pub-date:${Math.max(2020, currentYear - 4)}-01-01`);
  }

  const cappedEndDate =
    params.yearTo && params.yearTo < currentYear ? `${params.yearTo}-12-31` : todayIso;
  filters.push(`until-pub-date:${cappedEndDate}`);

  const sort = params.sortBy === 'cited' ? 'is-referenced-by-count' : 'relevance';
  const maxPages = Math.min(Math.ceil(targetCount / 200), 5);
  const collected: DiscoveredPaper[] = [];
  let cursor: string | undefined = '*';
  let totalRetries = 0;
  let pagesFetched = 0;

  for (let page = 1; page <= maxPages && cursor; page++) {
    const remaining = targetCount - collected.length;
    if (remaining <= 0) break;
    const rows = Math.min(Math.max(remaining, 10), 200);

    const qs = new URLSearchParams({
      query: params.query.trim(),
      rows: String(rows),
      sort,
      order: 'desc',
      cursor,
      mailto: getPoliteEmail(),
    });
    if (filters.length > 0) qs.set('filter', filters.join(','));

    const url = `https://api.crossref.org/works?${qs.toString()}`;
    const { response, retries } = await fetchWithBackoff(url, { Accept: 'application/json' });
    totalRetries += retries;

    if (!response.ok) {
      if (page === 1) throw new Error(`Crossref HTTP ${response.status}`);
      break;
    }

    pagesFetched += 1;
    const json = (await response.json()) as {
      message?: { items?: Array<Record<string, unknown>>; 'next-cursor'?: string };
    };
    const items = Array.isArray(json.message?.items) ? json.message!.items! : [];
    if (items.length === 0) break;

    const mapped = items
      .map((item): DiscoveredPaper | null => {
        const titles = Array.isArray(item.title) ? (item.title as string[]) : [];
        const title = stripXmlTags(titles[0] || '');
        if (!title) return null;

        const doi = cleanDoiValue(typeof item.DOI === 'string' ? item.DOI : '');
        const authorList = Array.isArray(item.author)
          ? (item.author as Array<{ given?: string; family?: string; name?: string }>)
          : [];
        const authors = authorList
          .map((a) => a.name || [a.given, a.family].filter(Boolean).join(' ').trim())
          .filter(Boolean)
          .slice(0, 8)
          .join(', ');

        const published = (item.published ||
          item['published-online'] ||
          item['published-print'] ||
          item.issued ||
          item.created) as { 'date-parts'?: number[][] } | undefined;
        const parts = published?.['date-parts']?.[0] || [];
        const year = parts[0] ? String(parts[0]) : '';
        const publishedDate =
          parts.length >= 3
            ? `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`
            : parts.length === 2
            ? `${parts[0]}-${String(parts[1]).padStart(2, '0')}-01`
            : year
            ? `${year}-01-01`
            : undefined;

        const containers = Array.isArray(item['container-title'])
          ? (item['container-title'] as string[])
          : [];
        const venue = stripXmlTags(containers[0] || String(item.publisher || ''));

        const links = Array.isArray(item.link)
          ? (item.link as Array<{ URL?: string; 'content-type'?: string }>)
          : [];
        const pdfLink = safePublicHref(
          links.find((l) => (l['content-type'] || '').toLowerCase().includes('pdf'))?.URL
        );

        return {
          key: buildPaperKey(title, doi),
          title,
          authors,
          year,
          publishedDate,
          venue,
          doi,
          url: doi ? `https://doi.org/${doi}` : safePublicHref(String(item.URL || '')),
          oaPdfUrl: pdfLink || undefined,
          abstract: stripXmlTags(typeof item.abstract === 'string' ? item.abstract : ''),
          citationCount:
            typeof item['is-referenced-by-count'] === 'number'
              ? item['is-referenced-by-count']
              : undefined,
          referenceCount:
            typeof item['references-count'] === 'number' ? item['references-count'] : undefined,
          providers: ['crossref'],
          sourceDatabase: 'crossref',
        };
      })
      .filter((p): p is DiscoveredPaper => Boolean(p))
      .filter((p) => matchesVenueFilter(p, params.venue))
      .filter((p) => (!params.openAccessOnly ? true : Boolean(p.oaPdfUrl)));

    collected.push(...mapped);

    const nextCursor = json.message?.['next-cursor'];
    if (!nextCursor || nextCursor === cursor || items.length < rows) break;
    cursor = nextCursor;
  }

  return {
    papers: collected.slice(0, targetCount),
    raw: { count: collected.length, doiPrefix: doiPrefix || 'all', pagesFetched },
    retries: totalRetries,
    pagesFetched,
  };
}

async function searchCrossref(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
  if (params.publisher === 'acm') return fetchCrossrefPaginated(params, targetCount, '10.1145');
  if (params.publisher === 'ieee') return fetchCrossrefPaginated(params, targetCount, '10.1109');
  if (params.publisher === 'acm_ieee') {
    const half = Math.max(25, Math.ceil(targetCount / 2));
    const [acm, ieee] = await Promise.all([
      fetchCrossrefPaginated(params, half, '10.1145'),
      fetchCrossrefPaginated(params, half, '10.1109'),
    ]);
    return {
      papers: [...acm.papers, ...ieee.papers].slice(0, targetCount),
      raw: { acm: acm.raw, ieee: ieee.raw },
      retries: acm.retries + ieee.retries,
      pagesFetched: acm.pagesFetched + ieee.pagesFetched,
    };
  }
  return fetchCrossrefPaginated(params, targetCount);
}

// ============================================================================
// 3. Semantic Scholar Adapter (Requires validated SEMANTIC_SCHOLAR_API_KEY, multi-page offset)
// ============================================================================
async function searchSemanticScholar(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
  const s2Key = getSemanticScholarApiKey();
  if (!s2Key || isLikelyPlaceholderKey(s2Key)) {
    throw new ProviderStatusError(
      'Semantic Scholar requires a valid SEMANTIC_SCHOLAR_API_KEY configured on the server.',
      { statusReason: 'auth_required', fallbackRecommended: false }
    );
  }

  const fields =
    'paperId,title,authors,year,publicationDate,venue,externalIds,abstract,citationCount,referenceCount,openAccessPdf,url';
  const maxPages = Math.min(Math.ceil(targetCount / 100), 5);
  const collected: DiscoveredPaper[] = [];
  let totalRetries = 0;
  let pagesFetched = 0;

  for (let page = 0; page < maxPages; page++) {
    const remaining = targetCount - collected.length;
    if (remaining <= 0) break;
    const limit = Math.min(Math.max(remaining, 10), 100);
    const offset = page * 100;

    const qs = new URLSearchParams({
      query: params.query.trim(),
      limit: String(limit),
      offset: String(offset),
      fields,
    });

    if (params.yearFrom || params.yearTo) {
      const start = params.yearFrom || 1990;
      const end = params.yearTo || new Date().getFullYear();
      qs.set('year', `${start}-${end}`);
    }
    if (params.openAccessOnly) qs.set('openAccessPdf', '');
    if (params.venue && params.venue.trim()) qs.set('venue', params.venue.trim());

    const url = `https://api.semanticscholar.org/graph/v1/paper/search?${qs.toString()}`;
    const { response, retries } = await fetchWithBackoff(url, {
      Accept: 'application/json',
      'x-api-key': s2Key,
    });
    totalRetries += retries;

    if (response.status === 401 || response.status === 403) {
      markProviderKeyInvalid(
        'semantic_scholar',
        response.status,
        `Chave rejeitada pelo Semantic Scholar (HTTP ${response.status}).`
      );
      if (page === 0) {
        throw new ProviderStatusError(
          `Semantic Scholar HTTP ${response.status} (invalid API key).`,
          { statusReason: 'auth_required', fallbackRecommended: false, httpStatus: response.status }
        );
      }
      break;
    }
    if (response.status === 429) {
      if (page === 0) {
        throw new ProviderStatusError('Semantic Scholar HTTP 429 rate limit exceeded.', {
          statusReason: 'rate_limited',
          fallbackRecommended: false,
          httpStatus: 429,
        });
      }
      break;
    }
    if (!response.ok) {
      if (page === 0) throw new Error(`Semantic Scholar HTTP ${response.status}`);
      break;
    }

    pagesFetched += 1;
    const json = (await response.json()) as { data?: Array<Record<string, unknown>> };
    const items = Array.isArray(json.data) ? json.data : [];
    if (items.length === 0) break;

    const mapped = items
      .map((item): DiscoveredPaper | null => {
        const title = stripXmlTags(String(item.title || ''));
        if (!title) return null;

        const extIds = (item.externalIds || {}) as Record<string, string | undefined>;
        const doi = cleanDoiValue(extIds.DOI);
        const arxivId = extIds.ArXiv;
        const authorList = Array.isArray(item.authors)
          ? (item.authors as Array<{ name?: string }>)
          : [];
        const authors = authorList
          .map((a) => a.name)
          .filter(Boolean)
          .slice(0, 8)
          .join(', ');
        const oaPdf = safePublicHref((item.openAccessPdf as { url?: string } | null)?.url);

        return {
          key: buildPaperKey(title, doi),
          title,
          authors,
          year: item.year ? String(item.year) : '',
          publishedDate:
            typeof item.publicationDate === 'string' ? item.publicationDate : undefined,
          venue: typeof item.venue === 'string' ? item.venue : '',
          doi,
          url: doi
            ? `https://doi.org/${doi}`
            : arxivId
            ? `https://arxiv.org/abs/${arxivId}`
            : safePublicHref(String(item.url || '')),
          oaPdfUrl: oaPdf || (arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : undefined),
          abstract: stripXmlTags(typeof item.abstract === 'string' ? item.abstract : ''),
          citationCount: typeof item.citationCount === 'number' ? item.citationCount : undefined,
          referenceCount: typeof item.referenceCount === 'number' ? item.referenceCount : undefined,
          providers: ['semantic_scholar'],
          sourceDatabase: 'semantic_scholar',
        };
      })
      .filter((p): p is DiscoveredPaper => Boolean(p))
      .filter((p) => matchesPublisher(p, params.publisher))
      .filter((p) => matchesVenueFilter(p, params.venue));

    collected.push(...mapped);
    if (items.length < limit) break;
  }

  return {
    papers: collected.slice(0, targetCount),
    raw: { count: collected.length, pagesFetched },
    retries: totalRetries,
    pagesFetched,
  };
}

// ============================================================================
// 4. CORE API v3 Adapter (Requires validated CORE_API_KEY, multi-page offset)
// ============================================================================
async function searchCore(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
  const coreKey = getCoreApiKey();
  if (!coreKey || isLikelyPlaceholderKey(coreKey)) {
    throw new ProviderStatusError(
      'CORE API v3 requires a valid CORE_API_KEY configured on the server.',
      { statusReason: 'auth_required', fallbackRecommended: false }
    );
  }

  const currentYear = new Date().getFullYear();
  const clauses: string[] = [`(${params.query.trim()})`];
  if (params.yearFrom) clauses.push(`yearPublished>=${params.yearFrom}`);
  if (params.yearTo) clauses.push(`yearPublished<=${Math.min(params.yearTo, currentYear)}`);
  const qExpr = clauses.join(' AND ');

  const maxPages = Math.min(Math.ceil(targetCount / 100), 5);
  const collected: DiscoveredPaper[] = [];
  let totalRetries = 0;
  let pagesFetched = 0;

  for (let page = 0; page < maxPages; page++) {
    const remaining = targetCount - collected.length;
    if (remaining <= 0) break;
    const limit = Math.min(Math.max(remaining, 10), 100);
    const offset = page * 100;

    const qs = new URLSearchParams({
      q: qExpr,
      limit: String(limit),
      offset: String(offset),
    });

    const url = `https://api.core.ac.uk/v3/search/works?${qs.toString()}`;
    const { response, retries } = await fetchWithBackoff(url, {
      Accept: 'application/json',
      Authorization: `Bearer ${coreKey}`,
    });
    totalRetries += retries;

    if (response.status === 401 || response.status === 403) {
      markProviderKeyInvalid(
        'core',
        response.status,
        `Chave rejeitada pelo CORE (HTTP ${response.status}).`
      );
      if (page === 0) {
        throw new ProviderStatusError(`CORE HTTP ${response.status} (invalid API key).`, {
          statusReason: 'auth_required',
          fallbackRecommended: false,
          httpStatus: response.status,
        });
      }
      break;
    }
    if (response.status === 429) {
      if (page === 0) {
        throw new ProviderStatusError('CORE API HTTP 429 rate limit exceeded.', {
          statusReason: 'rate_limited',
          fallbackRecommended: false,
          httpStatus: 429,
        });
      }
      break;
    }
    if (!response.ok) {
      if (page === 0) throw new Error(`CORE HTTP ${response.status}`);
      break;
    }

    pagesFetched += 1;
    const json = (await response.json()) as {
      totalHits?: number;
      results?: Array<Record<string, unknown>>;
    };
    const items = Array.isArray(json.results) ? json.results : [];
    if (items.length === 0) break;

    const mapped = items
      .map((item): DiscoveredPaper | null => {
        const title = stripXmlTags(String(item.title || ''));
        if (!title) return null;

        const doi = cleanDoiValue(typeof item.doi === 'string' ? item.doi : '');
        const authorList = Array.isArray(item.authors)
          ? (item.authors as Array<{ name?: string }>)
          : [];
        const authors = authorList
          .map((a) => a.name)
          .filter(Boolean)
          .slice(0, 8)
          .join(', ');

        const pubDateRaw = typeof item.publishedDate === 'string' ? item.publishedDate.trim() : '';
        const publishedDate = pubDateRaw.length >= 10 ? pubDateRaw.slice(0, 10) : undefined;
        const year = item.yearPublished
          ? String(item.yearPublished)
          : publishedDate
          ? publishedDate.slice(0, 4)
          : '';

        const journals = Array.isArray(item.journals)
          ? (item.journals as Array<{ title?: string }>)
          : [];
        const venue = stripXmlTags(
          journals[0]?.title || (typeof item.publisher === 'string' ? item.publisher : '')
        );

        const sourceUrls = Array.isArray(item.sourceFulltextUrls)
          ? (item.sourceFulltextUrls as unknown[])
              .map((u) => safePublicHref(String(u || '')))
              .filter(Boolean)
          : [];
        const downloadUrl = safePublicHref(
          typeof item.downloadUrl === 'string' ? item.downloadUrl : ''
        );
        const oaPdfUrl = downloadUrl || sourceUrls[0] || undefined;

        return {
          key: buildPaperKey(title, doi),
          title,
          authors,
          year,
          publishedDate,
          venue,
          doi,
          url: doi ? `https://doi.org/${doi}` : oaPdfUrl || '',
          oaPdfUrl,
          abstract: stripXmlTags(typeof item.abstract === 'string' ? item.abstract : ''),
          citationCount: typeof item.citationCount === 'number' ? item.citationCount : undefined,
          providers: ['core'],
          sourceDatabase: 'core',
        };
      })
      .filter((p): p is DiscoveredPaper => Boolean(p))
      .filter((p) => matchesYearRange(p.year, params.yearFrom, params.yearTo))
      .filter((p) => matchesPublisher(p, params.publisher))
      .filter((p) => matchesVenueFilter(p, params.venue))
      .filter((p) => (!params.openAccessOnly ? true : Boolean(p.oaPdfUrl)));

    collected.push(...mapped);
    if (items.length < limit) break;
  }

  return {
    papers: collected.slice(0, targetCount),
    raw: { count: collected.length, pagesFetched },
    retries: totalRetries,
    pagesFetched,
  };
}

// ============================================================================
// 5. OpenAIRE Graph API v2 Adapter (Multi-page + automatic relaxed keyword retry when < 5)
// ============================================================================
async function fetchOpenAirePage(
  searchQuery: string,
  params: AcademicSearchParams,
  page: number,
  pageSize: number
): Promise<{ papers: DiscoveredPaper[]; rawCount: number; numFound: number; retries: number }> {
  const currentYear = new Date().getFullYear();

  const qs = new URLSearchParams({
    search: searchQuery,
    type: 'publication',
    pageSize: String(pageSize),
    page: String(page),
  });

  if (params.yearFrom) qs.set('fromPublicationDate', `${params.yearFrom}-01-01`);
  if (params.yearTo) {
    qs.set('toPublicationDate', `${Math.min(params.yearTo, currentYear)}-12-31`);
  }
  if (params.openAccessOnly) qs.set('bestAccessRight', 'OPEN');

  const url = `https://api.openaire.eu/graph/v2/researchProducts?${qs.toString()}`;
  const { response, retries } = await fetchWithBackoff(url, { Accept: 'application/json' });
  if (!response.ok) {
    throw new Error(`OpenAIRE HTTP ${response.status}`);
  }

  const json = (await response.json()) as {
    header?: { numFound?: number };
    results?: Array<Record<string, unknown>>;
  };
  const items = Array.isArray(json.results) ? json.results : [];

  const papers: DiscoveredPaper[] = items
    .map((item): DiscoveredPaper | null => {
      const title = stripXmlTags(String(item.mainTitle || ''));
      if (!title) return null;

      const topPids = Array.isArray(item.pids)
        ? (item.pids as Array<{ scheme?: string; value?: string }>)
        : [];
      let rawDoi = topPids.find((p) => (p.scheme || '').toLowerCase() === 'doi')?.value || '';

      const instances = Array.isArray(item.instances)
        ? (item.instances as Array<{
            urls?: string[];
            accessright?: { code?: string; label?: string };
            pids?: Array<{ scheme?: string; value?: string }>;
          }>)
        : [];

      if (!rawDoi) {
        for (const inst of instances) {
          const hit = (inst.pids || []).find((p) => (p.scheme || '').toLowerCase() === 'doi');
          if (hit?.value) {
            rawDoi = hit.value;
            break;
          }
        }
      }
      const doi = cleanDoiValue(rawDoi);

      const authorList = Array.isArray(item.authors)
        ? (item.authors as Array<{ fullName?: string; name?: string; surname?: string }>)
        : [];
      const authors = authorList
        .map((a) => a.fullName || [a.name, a.surname].filter(Boolean).join(' ').trim())
        .filter(Boolean)
        .slice(0, 8)
        .join(', ');

      const pubDateRaw = typeof item.publicationDate === 'string' ? item.publicationDate.trim() : '';
      const publishedDate = pubDateRaw.length >= 10 ? pubDateRaw.slice(0, 10) : undefined;
      const year = pubDateRaw.length >= 4 ? pubDateRaw.slice(0, 4) : '';

      const container = item.container as { name?: string } | undefined;
      const venue = stripXmlTags(
        container?.name || (typeof item.publisher === 'string' ? item.publisher : '')
      );

      const descriptions = Array.isArray(item.descriptions)
        ? (item.descriptions as unknown[]).map((d) => stripXmlTags(String(d || ''))).filter(Boolean)
        : [];
      const abstract = descriptions.find((d) => d.length >= 40) || descriptions[0] || '';

      let oaPdfUrl: string | undefined;
      let fallbackUrl = '';
      for (const inst of instances) {
        const urls = Array.isArray(inst.urls)
          ? inst.urls.map((u) => safePublicHref(String(u || ''))).filter(Boolean)
          : [];
        if (!fallbackUrl && urls[0]) fallbackUrl = urls[0];
        const pdfCandidate = urls.find((u) => /\.pdf($|\?)/i.test(u) || /arxiv\.org\/pdf\//i.test(u));
        if (pdfCandidate) {
          oaPdfUrl = pdfCandidate;
          break;
        }
        const isOpen = (inst.accessright?.code || '').toUpperCase() === 'OPEN';
        if (isOpen && !oaPdfUrl && urls[0]) {
          oaPdfUrl = urls[0]
            .replace(
              /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|html)\/([^?#]+?)(?:\.pdf)?\/?$/i,
              'https://arxiv.org/pdf/$1.pdf'
            )
            .replace(
              /^https?:\/\/(?:www\.)?openreview\.net\/forum\?id=([^&#]+)/i,
              'https://openreview.net/pdf?id=$1'
            );
        }
      }

      const indicators = item.indicators as
        | { citationImpact?: { citationCount?: number } }
        | undefined;
      const citationCount =
        typeof indicators?.citationImpact?.citationCount === 'number'
          ? indicators.citationImpact.citationCount
          : undefined;

      const subjects = Array.isArray(item.subjects)
        ? (item.subjects as Array<{ subject?: { value?: string } }>)
            .map((s) => s.subject?.value)
            .filter(Boolean)
            .slice(0, 8)
            .join('; ')
        : '';

      return {
        key: buildPaperKey(title, doi),
        title,
        authors,
        year,
        publishedDate,
        venue,
        doi,
        url: doi ? `https://doi.org/${doi}` : fallbackUrl,
        oaPdfUrl,
        abstract,
        keywords: subjects || undefined,
        citationCount,
        providers: ['openaire'],
        sourceDatabase: 'openaire',
      };
    })
    .filter((p): p is DiscoveredPaper => Boolean(p))
    .filter((p) => matchesYearRange(p.year, params.yearFrom, params.yearTo))
    .filter((p) => matchesPublisher(p, params.publisher))
    .filter((p) => matchesVenueFilter(p, params.venue))
    .filter((p) => (!params.openAccessOnly ? true : Boolean(p.oaPdfUrl)));

  return { papers, rawCount: items.length, numFound: json.header?.numFound ?? items.length, retries };
}

async function searchOpenAire(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
  const firstPageSize = Math.min(Math.max(targetCount, 10), 100);
  let activeQuery = params.query.trim();
  const first = await fetchOpenAirePage(activeQuery, params, 1, firstPageSize);
  let totalRetries = first.retries;
  let pagesFetched = 1;
  let combined = [...first.papers];
  let lastRawCount = first.rawCount;
  let usedRelaxedQuery: string | undefined;

  if (combined.length < 5) {
    const coreTokens = extractKeywords(params.query, 4, true);
    const candidates: string[] = [];
    if (coreTokens.length >= 3) candidates.push(coreTokens.slice(0, 3).join(' '));
    if (coreTokens.length >= 4) candidates.push(coreTokens.slice(1, 4).join(' '));
    else if (coreTokens.length === 2) candidates.push(coreTokens.join(' '));

    const originalNorm = activeQuery.toLowerCase().replace(/\s+/g, ' ');
    for (const candidate of candidates) {
      if (!candidate || candidate.toLowerCase() === originalNorm) continue;
      const retryRes = await fetchOpenAirePage(candidate, params, 1, firstPageSize);
      totalRetries += retryRes.retries;
      pagesFetched += 1;
      if (retryRes.papers.length > 0) {
        combined = deduplicatePapersFirstOccurrence([...combined, ...retryRes.papers]).uniquePapers;
        activeQuery = candidate;
        lastRawCount = retryRes.rawCount;
        usedRelaxedQuery = candidate;
      }
      if (combined.length >= 5) break;
    }
  }

  // Paginate subsequent pages when targetCount > 100
  const maxPages = Math.min(Math.ceil(targetCount / 100), 5);
  for (let page = 2; page <= maxPages; page++) {
    if (combined.length >= targetCount || lastRawCount < firstPageSize) break;
    const remaining = targetCount - combined.length;
    const pageSize = Math.min(Math.max(remaining, 10), 100);
    try {
      const next = await fetchOpenAirePage(activeQuery, params, page, pageSize);
      totalRetries += next.retries;
      pagesFetched += 1;
      lastRawCount = next.rawCount;
      if (next.papers.length === 0) break;
      combined = deduplicatePapersFirstOccurrence([...combined, ...next.papers]).uniquePapers;
    } catch {
      break;
    }
  }

  return {
    papers: combined.slice(0, targetCount),
    raw: {
      count: combined.length,
      strictCount: first.papers.length,
      relaxedQuery: usedRelaxedQuery,
      pagesFetched,
    },
    retries: totalRetries,
    pagesFetched,
    warning: usedRelaxedQuery
      ? `OpenAIRE broadened strict query (< 5 results) using core keywords "${usedRelaxedQuery}".`
      : undefined,
  };
}

// ============================================================================
// 6. HAL Open Archive Adapter (Multi-page start=0,100.. + relaxed keyword retry)
// ============================================================================
async function fetchHalPage(
  queryStr: string,
  params: AcademicSearchParams,
  start: number,
  rows: number
): Promise<{ papers: DiscoveredPaper[]; rawCount: number; numFound: number; retries: number }> {
  const currentYear = new Date().getFullYear();

  const qs = new URLSearchParams({
    q: queryStr,
    wt: 'json',
    rows: String(rows),
    start: String(start),
    fl: 'title_s,authFullName_s,producedDate_s,producedDateY_i,doiId_s,uri_s,abstract_s,fileMain_s,journalTitle_s,conferenceTitle_s,keyword_s',
  });

  if (params.yearFrom || params.yearTo) {
    const fromY = params.yearFrom || 1990;
    const toY = Math.min(params.yearTo || currentYear, currentYear);
    qs.set('fq', `producedDateY_i:[${fromY} TO ${toY}]`);
  }
  if (params.sortBy === 'recent') qs.set('sort', 'producedDate_tdate desc');

  const url = `https://api.archives-ouvertes.fr/search/?${qs.toString()}`;
  const { response, retries } = await fetchWithBackoff(url, { Accept: 'application/json' });
  if (!response.ok) {
    throw new Error(`HAL HTTP ${response.status}`);
  }

  const json = (await response.json()) as {
    response?: { numFound?: number; docs?: Array<Record<string, unknown>> };
  };
  const docs = Array.isArray(json.response?.docs) ? json.response!.docs! : [];

  const papers: DiscoveredPaper[] = docs
    .map((doc): DiscoveredPaper | null => {
      const rawTitle = Array.isArray(doc.title_s)
        ? String(doc.title_s[0] || '')
        : String(doc.title_s || '');
      const title = stripXmlTags(rawTitle);
      if (!title) return null;

      const doi = cleanDoiValue(typeof doc.doiId_s === 'string' ? doc.doiId_s : '');
      const authors = Array.isArray(doc.authFullName_s)
        ? (doc.authFullName_s as unknown[])
            .map((a) => String(a || '').trim())
            .filter(Boolean)
            .slice(0, 8)
            .join(', ')
        : '';

      const pubDateRaw = typeof doc.producedDate_s === 'string' ? doc.producedDate_s.trim() : '';
      const publishedDate = pubDateRaw.length >= 10 ? pubDateRaw.slice(0, 10) : undefined;
      const year = doc.producedDateY_i
        ? String(doc.producedDateY_i)
        : pubDateRaw.length >= 4
        ? pubDateRaw.slice(0, 4)
        : '';

      const venue = stripXmlTags(
        (typeof doc.journalTitle_s === 'string' && doc.journalTitle_s) ||
          (typeof doc.conferenceTitle_s === 'string' && doc.conferenceTitle_s) ||
          'HAL Open Archive'
      );

      const oaPdfUrl =
        safePublicHref(typeof doc.fileMain_s === 'string' ? doc.fileMain_s : '') || undefined;
      const uri = safePublicHref(typeof doc.uri_s === 'string' ? doc.uri_s : '');

      const rawAbstract = Array.isArray(doc.abstract_s)
        ? String(doc.abstract_s[0] || '')
        : typeof doc.abstract_s === 'string'
        ? doc.abstract_s
        : '';

      const keywords = Array.isArray(doc.keyword_s)
        ? (doc.keyword_s as unknown[])
            .map((k) => String(k || '').trim())
            .filter(Boolean)
            .slice(0, 8)
            .join('; ')
        : undefined;

      return {
        key: buildPaperKey(title, doi),
        title,
        authors,
        year,
        publishedDate,
        venue,
        doi,
        url: doi ? `https://doi.org/${doi}` : uri,
        oaPdfUrl,
        abstract: stripXmlTags(rawAbstract),
        keywords,
        providers: ['hal'],
        sourceDatabase: 'hal',
      };
    })
    .filter((p): p is DiscoveredPaper => Boolean(p))
    .filter((p) => matchesYearRange(p.year, params.yearFrom, params.yearTo))
    .filter((p) => matchesPublisher(p, params.publisher))
    .filter((p) => matchesVenueFilter(p, params.venue))
    .filter((p) => (!params.openAccessOnly ? true : Boolean(p.oaPdfUrl)));

  return { papers, rawCount: docs.length, numFound: json.response?.numFound ?? docs.length, retries };
}

async function searchHal(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
  const firstRows = Math.min(Math.max(targetCount, 10), 100);
  let activeQuery = params.query.trim();
  const first = await fetchHalPage(activeQuery, params, 0, firstRows);
  let totalRetries = first.retries;
  let pagesFetched = 1;
  let combined = [...first.papers];
  let lastRawCount = first.rawCount;
  let usedRelaxedQuery: string | undefined;

  if (combined.length < 5) {
    const coreTokens = extractKeywords(params.query, 5, true);
    const candidates: string[] = [];
    if (coreTokens.length >= 3) candidates.push(coreTokens.slice(0, 3).join(' '));
    if (coreTokens.length >= 4) candidates.push(coreTokens.slice(1, 4).join(' '));
    if (coreTokens.length >= 5) candidates.push(coreTokens.slice(2, 5).join(' '));
    if (coreTokens.length >= 2) candidates.push(coreTokens.slice(0, 2).join(' '));

    const originalNorm = activeQuery.toLowerCase().replace(/\s+/g, ' ');
    const tried = new Set<string>([originalNorm]);
    for (const candidate of candidates) {
      const norm = candidate.toLowerCase();
      if (!norm || tried.has(norm)) continue;
      tried.add(norm);
      const second = await fetchHalPage(candidate, params, 0, firstRows);
      totalRetries += second.retries;
      pagesFetched += 1;
      if (second.papers.length > 0) {
        combined = deduplicatePapersFirstOccurrence([...combined, ...second.papers]).uniquePapers;
        activeQuery = candidate;
        lastRawCount = second.rawCount;
        usedRelaxedQuery = candidate;
      }
      if (combined.length >= 5) break;
    }
  }

  const maxPages = Math.min(Math.ceil(targetCount / 100), 5);
  for (let page = 1; page < maxPages; page++) {
    if (combined.length >= targetCount || lastRawCount < firstRows) break;
    const remaining = targetCount - combined.length;
    const rows = Math.min(Math.max(remaining, 10), 100);
    try {
      const next = await fetchHalPage(activeQuery, params, page * 100, rows);
      totalRetries += next.retries;
      pagesFetched += 1;
      lastRawCount = next.rawCount;
      if (next.papers.length === 0) break;
      combined = deduplicatePapersFirstOccurrence([...combined, ...next.papers]).uniquePapers;
    } catch {
      break;
    }
  }

  return {
    papers: combined.slice(0, targetCount),
    raw: { count: combined.length, numFound: first.numFound, relaxedQuery: usedRelaxedQuery, pagesFetched },
    retries: totalRetries,
    pagesFetched,
    warning: usedRelaxedQuery
      ? `HAL broadened strict query (< 5 results) using core keywords "${usedRelaxedQuery}".`
      : undefined,
  };
}

// ============================================================================
// 7. arXiv Adapter (Literal [ ] submittedDate brackets + multi-page start=0,100..)
// ============================================================================
function buildArxivUrl(
  tokens: string[],
  joiner: '+AND+' | '+OR+',
  params: AcademicSearchParams,
  start: number,
  maxResults: number,
  sortBy: string
): string {
  const clause =
    tokens.length > 0
      ? tokens.map((t) => `all:${encodeURIComponent(t)}`).join(joiner)
      : `all:${encodeURIComponent(params.query.trim())}`;

  let searchQueryParam = tokens.length > 1 ? `(${clause})` : clause;
  if (params.yearFrom || params.yearTo) {
    const fromY = params.yearFrom || 2000;
    const toY = params.yearTo || new Date().getFullYear();
    searchQueryParam = `${searchQueryParam}+AND+submittedDate:[${fromY}01010000+TO+${toY}12312359]`;
  }

  return `https://export.arxiv.org/api/query?search_query=${searchQueryParam}&start=${start}&max_results=${maxResults}&sortBy=${encodeURIComponent(
    sortBy
  )}&sortOrder=descending`;
}

function parseArxivAtomEntries(xml: string): DiscoveredPaper[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const parsed: DiscoveredPaper[] = [];

  $('entry').each((_, el) => {
    const title = stripXmlTags($(el).find('title').first().text());
    if (!title) return;
    const idUrl = $(el).find('id').first().text().trim();
    const arxivMatch = idUrl.match(/arxiv\.org\/abs\/([^\s?#]+)/i);
    const arxivId = arxivMatch?.[1] || '';

    const authors = $(el)
      .find('author > name')
      .map((__, a) => $(a).text().trim())
      .get()
      .filter(Boolean)
      .slice(0, 8)
      .join(', ');

    const publishedRaw = $(el).find('published').first().text().trim();
    const publishedDate = publishedRaw ? publishedRaw.slice(0, 10) : undefined;
    const year = publishedDate ? publishedDate.slice(0, 4) : '';
    const abstract = stripXmlTags($(el).find('summary').first().text());
    const doi = cleanDoiValue($(el).find('arxiv\\:doi, doi').first().text());
    const primaryCat = $(el).find('arxiv\\:primary_category, primary_category').attr('term') || '';
    const venue = primaryCat ? `arXiv (${primaryCat})` : 'arXiv';

    parsed.push({
      key: buildPaperKey(title, doi),
      title,
      authors,
      year,
      publishedDate,
      venue,
      doi,
      url: doi ? `https://doi.org/${doi}` : safePublicHref(idUrl),
      oaPdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : undefined,
      abstract,
      providers: ['arxiv'],
      sourceDatabase: 'arxiv',
    });
  });

  return parsed;
}

async function searchArxiv(
  params: AcademicSearchParams,
  targetCount: number
): Promise<AdapterResult> {
  const firstPageSize = Math.min(Math.max(targetCount, 10), 100);
  const sortBy = params.sortBy === 'relevance' ? 'relevance' : 'submittedDate';
  let activeTokens = extractKeywords(params.query, 6, false);

  const strictUrl = buildArxivUrl(activeTokens, '+AND+', params, 0, firstPageSize, sortBy);
  const firstRes = await fetchWithBackoff(strictUrl, {
    Accept: 'application/atom+xml,text/xml',
  });
  if (!firstRes.response.ok) {
    throw new Error(`arXiv HTTP ${firstRes.response.status}`);
  }

  let totalRetries = firstRes.retries;
  let pagesFetched = 1;
  let rawParsed = parseArxivAtomEntries(await firstRes.response.text());
  let usedRelaxedQuery = false;

  if (rawParsed.length === 0 && activeTokens.length > 2) {
    const relaxedTokens = extractKeywords(params.query, 3, true);
    const relaxedUrl = buildArxivUrl(relaxedTokens, '+AND+', params, 0, firstPageSize, sortBy);
    const secondRes = await fetchWithBackoff(relaxedUrl, {
      Accept: 'application/atom+xml,text/xml',
    });
    totalRetries += secondRes.retries;
    pagesFetched += 1;
    if (secondRes.response.ok) {
      rawParsed = parseArxivAtomEntries(await secondRes.response.text());
      if (rawParsed.length > 0) {
        activeTokens = relaxedTokens;
        usedRelaxedQuery = true;
      }
    }
  }

  const allRaw = [...rawParsed];
  let lastPageRawCount = rawParsed.length;
  const maxPages = Math.min(Math.ceil(targetCount / 100), 4);

  for (let page = 1; page < maxPages; page++) {
    if (allRaw.length >= targetCount || lastPageRawCount < firstPageSize) break;
    await sleep(350);
    const remaining = targetCount - allRaw.length;
    const pageSize = Math.min(Math.max(remaining, 10), 100);
    try {
      const nextUrl = buildArxivUrl(activeTokens, '+AND+', params, page * 100, pageSize, sortBy);
      const nextRes = await fetchWithBackoff(nextUrl, {
        Accept: 'application/atom+xml,text/xml',
      });
      totalRetries += nextRes.retries;
      pagesFetched += 1;
      if (!nextRes.response.ok) break;
      const entries = parseArxivAtomEntries(await nextRes.response.text());
      lastPageRawCount = entries.length;
      if (entries.length === 0) break;
      allRaw.push(...entries);
    } catch {
      break;
    }
  }

  const papers = allRaw
    .filter((p) => matchesYearRange(p.year, params.yearFrom, params.yearTo))
    .filter((p) => matchesPublisher(p, params.publisher))
    .filter((p) => matchesVenueFilter(p, params.venue))
    .slice(0, targetCount);

  let warning: string | undefined;
  if (allRaw.length > 0 && papers.length === 0 && params.publisher !== 'all') {
    warning =
      'arXiv preprints filtered out by ACM/IEEE publisher filter. Switch publisher to "All" to include arXiv.';
  }

  return {
    papers,
    raw: { count: papers.length, rawEntries: allRaw.length, sortBy, usedRelaxedQuery, pagesFetched },
    retries: totalRetries,
    pagesFetched,
    warning,
  };
}

// ============================================================================
// Unified Multi-Aggregator Search + Multi-Page Pagination + Strict First-Occurrence Set Dedup
// ============================================================================
export async function searchAcademicPapers(
  params: AcademicSearchParams
): Promise<AcademicSearchResponse> {
  const selectedProviders: SearchProviderId[] =
    params.providers && params.providers.length > 0
      ? params.providers
      : ['openalex', 'crossref', 'openaire', 'hal', 'arxiv'];

  const maxTotalPapers = Math.min(Math.max(params.maxTotalPapers || 250, 10), 1000);
  const requestedPerProvider = Math.min(Math.max(params.maxPerProvider || 50, 10), 500);
  // Scale per-provider target to cover uneven provider yields (up to 1,000 unique total) without over-fetching on small caps (10/25)
  const scaledTarget = Math.min(
    500,
    Math.min(
      maxTotalPapers,
      Math.max(
        requestedPerProvider,
        Math.ceil((maxTotalPapers * 1.8) / Math.max(1, selectedProviders.length))
      )
    )
  );

  const providerStatuses: ProviderSearchStatus[] = [];
  const rawByProvider: Partial<Record<SearchProviderId, unknown>> = {};
  const allCollected: DiscoveredPaper[] = [];

  await Promise.all(
    selectedProviders.map(async (provider) => {
      const started = Date.now();
      try {
        let res: AdapterResult;
        if (provider === 'openalex') res = await searchOpenAlex(params, scaledTarget);
        else if (provider === 'crossref') res = await searchCrossref(params, scaledTarget);
        else if (provider === 'semantic_scholar') {
          res = await searchSemanticScholar(params, scaledTarget);
        } else if (provider === 'core') res = await searchCore(params, scaledTarget);
        else if (provider === 'openaire') res = await searchOpenAire(params, scaledTarget);
        else if (provider === 'hal') res = await searchHal(params, scaledTarget);
        else res = await searchArxiv(params, scaledTarget);

        rawByProvider[provider] = res.raw;
        allCollected.push(...res.papers);
        providerStatuses.push({
          provider,
          count: res.papers.length,
          pagesFetched: res.pagesFetched,
          durationMs: Date.now() - started,
          retries: res.retries,
          warning: res.warning,
        });
      } catch (err) {
        if (err instanceof ProviderStatusError) {
          providerStatuses.push({
            provider,
            count: 0,
            durationMs: Date.now() - started,
            retries: 0,
            fallbackRecommended: err.fallbackRecommended || undefined,
            statusReason: err.statusReason,
            error: err.message,
          });
        } else {
          providerStatuses.push({
            provider,
            count: 0,
            durationMs: Date.now() - started,
            retries: 0,
            statusReason: 'error',
            error: err instanceof Error ? err.message : 'Provider request failed.',
          });
        }
      }
    })
  );

  // Strict two-phase pipeline: gather ALL paginated results first, then remove duplicates via Set
  // keeping ONLY the first occurrence in deterministic provider quality order.
  const { uniquePapers, rawCount, duplicatesRemoved } =
    deduplicatePapersFirstOccurrence(allCollected);
  let finalPapers = sortDiscoveredPapers(uniquePapers, params.sortBy);

  const hasBrowserFallbackPending = providerStatuses.some((st) => st.fallbackRecommended);
  if (!hasBrowserFallbackPending && finalPapers.length > maxTotalPapers) {
    finalPapers = finalPapers.slice(0, maxTotalPapers);
  }

  // If OpenAlex server key is configured and working, enrich missing citations right here
  let citationsEnrichedCount = 0;
  const openAlexWorkedOnServer = providerStatuses.some(
    (st) => st.provider === 'openalex' && !st.error && st.count > 0
  );
  if (openAlexWorkedOnServer) {
    const missing = finalPapers.filter((p) => typeof p.citationCount !== 'number' && p.doi);
    if (missing.length > 0) {
      const enriched = await enrichCitationsBatch(
        missing.slice(0, 180).map((p) => ({ id: p.key, doi: p.doi, title: p.title }))
      );
      const byKey = new Map(enriched.map((e) => [e.id, e]));
      finalPapers = finalPapers.map((p) => {
        const hit = byKey.get(p.key);
        if (!hit || typeof hit.citationCount !== 'number') return p;
        citationsEnrichedCount += 1;
        return {
          ...p,
          citationCount: hit.citationCount,
          referenceCount: p.referenceCount ?? hit.referenceCount,
          oaPdfUrl: p.oaPdfUrl || hit.oaPdfUrl,
        };
      });
      if (params.sortBy === 'cited') {
        finalPapers = sortDiscoveredPapers(finalPapers, 'cited');
      }
    }
  }

  return {
    papers: finalPapers,
    providerStatuses,
    rawByProvider,
    rawTotalCount: rawCount,
    duplicatesRemoved,
    citationsEnrichedCount,
    fetchedAt: new Date().toISOString(),
  };
}

// ============================================================================
// Snowballing Multi-Source (Crossref + OpenAlex + OpenCitations + Semantic Scholar)
// ============================================================================
function extractYearFromText(text?: string | null): string {
  if (!text) return '';
  const m = String(text).match(/\b(19\d{2}|20\d{2})\b/);
  return m ? m[1] : '';
}

function parseUnstructuredReference(raw: string): {
  title: string;
  authors: string;
  year: string;
} {
  const cleaned = stripXmlTags(raw).replace(/\s+/g, ' ').trim();
  const year = extractYearFromText(cleaned);

  // Try quoted title first: "Title of Paper" or “Title of Paper”
  const quoted = cleaned.match(/["“]([^"”]{10,240})["”]/);
  if (quoted && quoted[1]) {
    const title = quoted[1].replace(/[.,;:\s]+$/, '').trim();
    const beforeQuote = cleaned.slice(0, quoted.index).replace(/[.,;:\s]+$/, '').trim();
    return {
      title,
      authors: beforeQuote.slice(0, 140),
      year,
    };
  }

  // Try APA/IEEE style: Authors (2023). Title of Paper. Venue...
  const afterYear = cleaned.match(/\(?(?:19|20)\d{2}[a-z]?\)?[.,:\s]+([^.]{12,240})/);
  if (afterYear && afterYear[1]) {
    const title = afterYear[1].replace(/[.,;:\s]+$/, '').trim();
    const authorsPart = cleaned.slice(0, afterYear.index).replace(/[.,;:\s]+$/, '').trim();
    return {
      title,
      authors: authorsPart.slice(0, 140),
      year,
    };
  }

  return {
    title: cleaned.slice(0, 220),
    authors: '',
    year,
  };
}

function mapCrossrefItemToSnowballPaper(
  item: Record<string, unknown>,
  snowballSource: SnowballSourceId = 'crossref'
): DiscoveredPaper | null {
  const rawTitles = Array.isArray(item.title) ? (item.title as string[]) : [];
  const title = stripXmlTags(rawTitles[0] || '');
  if (!title) return null;

  const doi = cleanDoiValue(typeof item.DOI === 'string' ? item.DOI : '');
  const rawAuthors = Array.isArray(item.author)
    ? (item.author as Array<{ given?: string; family?: string; name?: string }>)
    : [];
  const authors = rawAuthors
    .map((a) => a.name || [a.given, a.family].filter(Boolean).join(' ').trim())
    .filter(Boolean)
    .slice(0, 8)
    .join(', ');

  const dateObj = (item.published ||
    item['published-online'] ||
    item['published-print'] ||
    item.issued ||
    item.created) as { 'date-parts'?: number[][] } | undefined;
  const parts = dateObj?.['date-parts']?.[0] || [];
  const year = parts[0] ? String(parts[0]) : '';
  const publishedDate =
    parts.length >= 3
      ? `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`
      : parts.length === 2
      ? `${parts[0]}-${String(parts[1]).padStart(2, '0')}-01`
      : year
      ? `${year}-01-01`
      : undefined;

  const containerTitles = Array.isArray(item['container-title'])
    ? (item['container-title'] as string[])
    : [];
  const venue = stripXmlTags(containerTitles[0] || '');
  const links = Array.isArray(item.link)
    ? (item.link as Array<{ URL?: string; 'content-type'?: string }>)
    : [];
  const pdfLink = links.find((l) => (l['content-type'] || '').toLowerCase().includes('pdf'))?.URL;
  const citationCount =
    typeof item['is-referenced-by-count'] === 'number'
      ? (item['is-referenced-by-count'] as number)
      : undefined;

  return {
    key: buildPaperKey(title, doi),
    title,
    authors,
    year,
    publishedDate,
    venue,
    doi,
    url: doi ? `https://doi.org/${doi}` : safePublicHref(String(item.URL || '')),
    oaPdfUrl: safePublicHref(pdfLink) || undefined,
    abstract: stripXmlTags(typeof item.abstract === 'string' ? item.abstract : ''),
    citationCount,
    providers: ['crossref'] as SearchProviderId[],
    sourceDatabase: 'crossref',
    snowballSource,
  };
}

async function fetchCrossrefWorksByDois(
  dois: string[],
  snowballSource: SnowballSourceId = 'crossref'
): Promise<Map<string, DiscoveredPaper>> {
  const resultMap = new Map<string, DiscoveredPaper>();
  const uniqueDois = Array.from(
    new Set(dois.map((d) => cleanDoiValue(d)).filter(Boolean))
  ).slice(0, 100);
  if (uniqueDois.length === 0) return resultMap;

  const CHUNK_SIZE = 35;
  const chunks: string[][] = [];
  for (let i = 0; i < uniqueDois.length; i += CHUNK_SIZE) {
    chunks.push(uniqueDois.slice(i, i + CHUNK_SIZE));
  }

  const politeEmail = getPoliteEmail();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': politeEmail
      ? `Papyr/1.0 (+https://github.com/drayonrichard/Papyr; mailto:${politeEmail})`
      : 'Papyr/1.0 (+https://github.com/drayonrichard/Papyr)',
  };

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const qs = new URLSearchParams({
          filter: chunk.map((d) => `doi:${d}`).join(','),
          rows: String(chunk.length),
        });
        if (politeEmail) qs.set('mailto', politeEmail);
        const { response } = await fetchWithBackoff(
          `https://api.crossref.org/works?${qs.toString()}`,
          headers,
          { fastFail429: true }
        );
        if (!response.ok) return;
        const json = (await response.json()) as {
          message?: { items?: Array<Record<string, unknown>> };
        };
        for (const item of json.message?.items || []) {
          const mapped = mapCrossrefItemToSnowballPaper(item, snowballSource);
          if (mapped && mapped.doi) {
            resultMap.set(mapped.doi.toLowerCase(), mapped);
          }
        }
      } catch {
        // Non-fatal: partial batch metadata is fine
      }
    })
  );

  return resultMap;
}

async function resolveSeedDoiFromCrossrefTitle(title: string): Promise<string> {
  const trimmed = title.trim();
  if (trimmed.length < 8) return '';
  try {
    const politeEmail = getPoliteEmail();
    const qs = new URLSearchParams({
      'query.bibliographic': trimmed,
      rows: '3',
    });
    if (politeEmail) qs.set('mailto', politeEmail);
    const { response } = await fetchWithBackoff(
      `https://api.crossref.org/works?${qs.toString()}`,
      {
        Accept: 'application/json',
        'User-Agent': politeEmail
          ? `Papyr/1.0 (+https://github.com/drayonrichard/Papyr; mailto:${politeEmail})`
          : 'Papyr/1.0 (+https://github.com/drayonrichard/Papyr)',
      },
      { fastFail429: true }
    );
    if (!response.ok) return '';
    const json = (await response.json()) as {
      message?: { items?: Array<{ title?: string[]; DOI?: string }> };
    };
    const normTarget = canonicalTitleKey(trimmed);
    for (const item of json.message?.items || []) {
      const candidateTitle = canonicalTitleKey(item.title?.[0] || '');
      const candidateDoi = cleanDoiValue(item.DOI);
      if (
        candidateDoi &&
        candidateTitle &&
        (candidateTitle === normTarget ||
          (normTarget.length >= 25 &&
            (candidateTitle.includes(normTarget.slice(0, 40)) ||
              normTarget.includes(candidateTitle.slice(0, 40)))))
      ) {
        return candidateDoi;
      }
    }
  } catch {
    // Ignore fallback failure
  }
  return '';
}

function mapOpenAlexSnowballWork(w: Record<string, unknown>): DiscoveredPaper | null {
  const title = stripXmlTags(String(w.title || w.display_name || ''));
  if (!title) return null;
  const pDoi = cleanDoiValue(typeof w.doi === 'string' ? w.doi : '');
  const authorships = Array.isArray(w.authorships)
    ? (w.authorships as Array<{ author?: { display_name?: string } }>)
    : [];
  const primaryLoc = w.primary_location as
    | { source?: { display_name?: string }; landing_page_url?: string; pdf_url?: string }
    | undefined;
  const bestOa = w.best_oa_location as { pdf_url?: string; landing_page_url?: string } | undefined;

  return {
    key: buildPaperKey(title, pDoi),
    title,
    authors: authorships
      .map((a) => a.author?.display_name)
      .filter(Boolean)
      .slice(0, 8)
      .join(', '),
    year: w.publication_year ? String(w.publication_year) : '',
    publishedDate: typeof w.publication_date === 'string' ? w.publication_date : undefined,
    venue: primaryLoc?.source?.display_name || '',
    doi: pDoi,
    url: pDoi
      ? `https://doi.org/${pDoi}`
      : safePublicHref(primaryLoc?.landing_page_url) ||
        safePublicHref(bestOa?.landing_page_url) ||
        safePublicHref(String(w.id || '')),
    oaPdfUrl: safePublicHref(bestOa?.pdf_url) || safePublicHref(primaryLoc?.pdf_url) || undefined,
    abstract: reconstructOpenAlexAbstract(
      w.abstract_inverted_index as Record<string, number[]> | undefined
    ),
    citationCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined,
    providers: ['openalex'] as SearchProviderId[],
    sourceDatabase: 'openalex',
    snowballSource: 'openalex',
  };
}

export async function fetchSnowballPapers(input: {
  doi?: string;
  title?: string;
  direction: 'references' | 'citations';
  limit?: number;
}): Promise<SnowballSearchResponse> {
  const limit = Math.min(Math.max(input.limit || 100, 10), 100);
  let seedDoi = cleanDoiValue(input.doi);
  const seedTitle = (input.title || '').trim();

  // If seed paper lacks a DOI (e.g. arXiv/HAL preprint), try discovering its Crossref DOI by title
  if (!seedDoi && seedTitle.length >= 8) {
    seedDoi = await resolveSeedDoiFromCrossrefTitle(seedTitle);
  }

  const providersUsed = new Set<SnowballSourceId>();
  let openalexFallbackRecommended = false;

  // 1. Semantic Scholar (only when verified/non-placeholder key exists)
  const s2Promise = (async (): Promise<DiscoveredPaper[]> => {
    const s2Key = getSemanticScholarApiKey();
    if (!seedDoi || !s2Key || isLikelyPlaceholderKey(s2Key)) return [];
    try {
      const edgeField = input.direction === 'references' ? 'citedPaper' : 'citingPaper';
      const fields =
        'title,authors,year,publicationDate,venue,externalIds,abstract,citationCount,openAccessPdf,url';
      const url = `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(
        seedDoi
      )}/${input.direction}?fields=${encodeURIComponent(fields)}&limit=${limit}`;

      const { response } = await fetchWithBackoff(
        url,
        { Accept: 'application/json', 'x-api-key': s2Key },
        { fastFail429: true }
      );
      if (response.status === 401 || response.status === 403) {
        markProviderKeyInvalid(
          'semantic_scholar',
          response.status,
          `Chave rejeitada pela API oficial (HTTP ${response.status}).`
        );
        return [];
      }
      if (!response.ok) return [];
      const json = (await response.json()) as {
        data?: Array<Record<string, Record<string, unknown>>>;
      };
      const rows = Array.isArray(json.data) ? json.data : [];
      const mapped = rows
        .map((row): DiscoveredPaper | null => {
          const p = row[edgeField];
          if (!p || typeof p.title !== 'string' || !p.title.trim()) return null;
          const ext = (p.externalIds || {}) as Record<string, string | undefined>;
          const pDoi = cleanDoiValue(ext.DOI);
          const authorList = Array.isArray(p.authors)
            ? (p.authors as Array<{ name?: string }>)
            : [];
          const oaPdf = safePublicHref((p.openAccessPdf as { url?: string } | null)?.url);
          const cleanTitle = stripXmlTags(p.title);
          return {
            key: buildPaperKey(cleanTitle, pDoi),
            title: cleanTitle,
            authors: authorList.map((a) => a.name).filter(Boolean).slice(0, 8).join(', '),
            year: p.year ? String(p.year) : '',
            publishedDate: typeof p.publicationDate === 'string' ? p.publicationDate : undefined,
            venue: typeof p.venue === 'string' ? p.venue : '',
            doi: pDoi,
            url: pDoi ? `https://doi.org/${pDoi}` : safePublicHref(String(p.url || '')),
            oaPdfUrl: oaPdf || undefined,
            abstract: stripXmlTags(typeof p.abstract === 'string' ? p.abstract : ''),
            citationCount: typeof p.citationCount === 'number' ? p.citationCount : undefined,
            providers: ['semantic_scholar'] as SearchProviderId[],
            sourceDatabase: 'semantic_scholar',
            snowballSource: 'semantic_scholar',
          };
        })
        .filter((x): x is DiscoveredPaper => x !== null);
      if (mapped.length > 0) providersUsed.add('semantic_scholar');
      return mapped;
    } catch {
      return [];
    }
  })();

  // 2. OpenAlex Server (DOI -> Title fallback, native cited_by / cites filter)
  const openAlexPromise = (async (): Promise<DiscoveredPaper[]> => {
    const oaKey = getOpenAlexApiKey();
    const hasOaKey = Boolean(oaKey) && !isLikelyPlaceholderKey(oaKey);

    try {
      let workId = '';

      if (seedDoi) {
        const qs = new URLSearchParams({
          filter: `doi:https://doi.org/${seedDoi}`,
          'per-page': '1',
          select: 'id,doi',
        });
        appendOpenAlexAuthParams(qs);
        const { response } = await fetchWithBackoff(
          `https://api.openalex.org/works?${qs.toString()}`,
          { Accept: 'application/json' },
          { fastFail429: !hasOaKey }
        );
        if (response.status === 429) {
          openalexFallbackRecommended = true;
          return [];
        }
        if (response.ok) {
          const json = (await response.json()) as { results?: Array<{ id?: string }> };
          workId = json.results?.[0]?.id || '';
        }
      }

      // Always fall back to title search if DOI lookup failed or returned nothing
      if (!workId && seedTitle.length >= 6) {
        const qs = new URLSearchParams({
          search: seedTitle,
          'per-page': '3',
          select: 'id,title',
        });
        appendOpenAlexAuthParams(qs);
        const { response } = await fetchWithBackoff(
          `https://api.openalex.org/works?${qs.toString()}`,
          { Accept: 'application/json' },
          { fastFail429: !hasOaKey }
        );
        if (response.status === 429) {
          openalexFallbackRecommended = true;
          return [];
        }
        if (response.ok) {
          const json = (await response.json()) as {
            results?: Array<{ id?: string; title?: string }>;
          };
          const normTarget = canonicalTitleKey(seedTitle);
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
          workId = best?.id || '';
        }
      }

      if (!workId) return [];

      const shortWorkId = workId.replace(/^https?:\/\/openalex\.org\//i, '');
      const filterExpr =
        input.direction === 'citations' ? `cites:${shortWorkId}` : `cited_by:${shortWorkId}`;

      const qs = new URLSearchParams({
        filter: filterExpr,
        'per-page': String(limit),
        sort: 'cited_by_count:desc',
      });
      appendOpenAlexAuthParams(qs);

      const { response } = await fetchWithBackoff(
        `https://api.openalex.org/works?${qs.toString()}`,
        { Accept: 'application/json' },
        { fastFail429: !hasOaKey }
      );
      if (response.status === 429) {
        openalexFallbackRecommended = true;
        return [];
      }
      if (!response.ok) return [];

      const json = (await response.json()) as { results?: Array<Record<string, unknown>> };
      const mapped = (json.results || [])
        .map(mapOpenAlexSnowballWork)
        .filter((x): x is DiscoveredPaper => x !== null);
      if (mapped.length > 0) providersUsed.add('openalex');
      return mapped;
    } catch {
      openalexFallbackRecommended = true;
      return [];
    }
  })();

  // 3. Crossref official publisher reference list (Backward references)
  const crossrefRefsPromise = (async (): Promise<{
    resolved: DiscoveredPaper[];
    rawNoDoi: DiscoveredPaper[];
    refDoisFound: Set<string>;
  }> => {
    const empty = { resolved: [], rawNoDoi: [], refDoisFound: new Set<string>() };
    if (input.direction !== 'references' || !seedDoi) return empty;
    try {
      const politeEmail = getPoliteEmail();
      const qs = new URLSearchParams();
      if (politeEmail) qs.set('mailto', politeEmail);
      const url = `https://api.crossref.org/works/${encodeURIComponent(seedDoi)}${
        qs.toString() ? `?${qs.toString()}` : ''
      }`;
      const { response } = await fetchWithBackoff(
        url,
        {
          Accept: 'application/json',
          'User-Agent': politeEmail
            ? `Papyr/1.0 (+https://github.com/drayonrichard/Papyr; mailto:${politeEmail})`
            : 'Papyr/1.0 (+https://github.com/drayonrichard/Papyr)',
        },
        { fastFail429: true }
      );
      if (!response.ok) return empty;
      const json = (await response.json()) as {
        message?: { reference?: Array<Record<string, unknown>> };
      };
      const rawRefs = Array.isArray(json.message?.reference) ? json.message!.reference! : [];
      if (rawRefs.length === 0) return empty;

      const slicedRefs = rawRefs.slice(0, limit);
      const refDois: string[] = [];
      const refDoisFound = new Set<string>();
      for (const r of slicedRefs) {
        const d = cleanDoiValue(typeof r.DOI === 'string' ? r.DOI : '');
        if (d) {
          refDois.push(d);
          refDoisFound.add(d.toLowerCase());
        }
      }

      // Batch-fetch rich metadata for Crossref reference DOIs
      const resolvedByDoi = await fetchCrossrefWorksByDois(refDois, 'crossref');

      const resolved: DiscoveredPaper[] = [];
      const rawNoDoi: DiscoveredPaper[] = [];

      for (const r of slicedRefs) {
        const refDoi = cleanDoiValue(typeof r.DOI === 'string' ? r.DOI : '');
        if (refDoi) {
          const full = resolvedByDoi.get(refDoi.toLowerCase());
          if (full) {
            resolved.push(full);
            continue;
          }
          // Fallback if Crossref batch didn't return this DOI
          const fallbackTitle = stripXmlTags(
            String(
              r['article-title'] ||
                r['volume-title'] ||
                r['series-title'] ||
                (typeof r.unstructured === 'string'
                  ? parseUnstructuredReference(r.unstructured).title
                  : '') ||
                `DOI: ${refDoi}`
            )
          );
          if (fallbackTitle) {
            resolved.push({
              key: buildPaperKey(fallbackTitle, refDoi),
              title: fallbackTitle,
              authors: stripXmlTags(typeof r.author === 'string' ? r.author : ''),
              year: extractYearFromText(
                typeof r.year === 'string'
                  ? r.year
                  : typeof r.unstructured === 'string'
                  ? r.unstructured
                  : ''
              ),
              venue: stripXmlTags(
                String(r['journal-title'] || r['volume-title'] || '')
              ),
              doi: refDoi,
              url: `https://doi.org/${refDoi}`,
              abstract: '',
              providers: ['crossref'],
              sourceDatabase: 'crossref',
              snowballSource: 'crossref',
            });
          }
          continue;
        }

        // Reference without DOI: extract structured fields or parse unstructured text
        const structuredTitle = stripXmlTags(
          String(r['article-title'] || r['volume-title'] || r['series-title'] || '')
        );
        const parsedUnstructured =
          typeof r.unstructured === 'string' && r.unstructured.trim()
            ? parseUnstructuredReference(r.unstructured)
            : null;
        const title = structuredTitle || parsedUnstructured?.title || '';
        if (!title || title.length < 4) continue;

        const authors =
          stripXmlTags(typeof r.author === 'string' ? r.author : '') ||
          parsedUnstructured?.authors ||
          '';
        const year =
          extractYearFromText(typeof r.year === 'string' ? r.year : '') ||
          parsedUnstructured?.year ||
          '';
        const venue = stripXmlTags(
          String(r['journal-title'] || (structuredTitle ? r['volume-title'] || '' : ''))
        );

        rawNoDoi.push({
          key: buildPaperKey(title, ''),
          title,
          authors,
          year,
          venue,
          doi: '',
          url: '',
          abstract: '',
          providers: ['crossref'],
          sourceDatabase: 'crossref',
          snowballSource: 'crossref',
        });
      }

      if (resolved.length > 0 || rawNoDoi.length > 0) {
        providersUsed.add('crossref');
      }
      return { resolved, rawNoDoi, refDoisFound };
    } catch {
      return empty;
    }
  })();

  // 4. OpenCitations COCI v2 (both Backward references & Forward citations)
  const openCitationsPromise = (async (): Promise<string[]> => {
    if (!seedDoi) return [];
    try {
      const endpoint =
        input.direction === 'references'
          ? `https://opencitations.net/index/api/v2/references/doi:${encodeURIComponent(seedDoi)}`
          : `https://opencitations.net/index/api/v2/citations/doi:${encodeURIComponent(seedDoi)}`;

      const { response } = await fetchWithBackoff(
        endpoint,
        { Accept: 'application/json' },
        { fastFail429: true }
      );
      if (!response.ok) return [];
      const rows = (await response.json()) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows) || rows.length === 0) return [];

      const field = input.direction === 'references' ? 'cited' : 'citing';
      const dois: string[] = [];
      const seen = new Set<string>();
      for (const row of rows) {
        const val = typeof row[field] === 'string' ? (row[field] as string) : '';
        const match = val.match(/\bdoi:(10\.[^\s;]+)/i);
        const cleaned = cleanDoiValue(match?.[1] || '');
        if (cleaned && !seen.has(cleaned.toLowerCase())) {
          seen.add(cleaned.toLowerCase());
          dois.push(cleaned);
          if (dois.length >= limit) break;
        }
      }
      return dois;
    } catch {
      return [];
    }
  })();

  const [s2Papers, oaPapers, crResult, ocDois] = await Promise.all([
    s2Promise,
    openAlexPromise,
    crossrefRefsPromise,
    openCitationsPromise,
  ]);

  // Resolve any OpenCitations DOIs not already covered by S2 / OpenAlex / Crossref
  const alreadyKnownDois = new Set<string>();
  for (const p of [...s2Papers, ...oaPapers, ...crResult.resolved]) {
    if (p.doi) alreadyKnownDois.add(p.doi.toLowerCase());
  }
  const newOcDois = ocDois
    .filter((d) => !alreadyKnownDois.has(d.toLowerCase()))
    .slice(0, limit);

  let ocPapers: DiscoveredPaper[] = [];
  if (newOcDois.length > 0) {
    const resolvedOc = await fetchCrossrefWorksByDois(newOcDois, 'opencitations');
    ocPapers = newOcDois.map((doi): DiscoveredPaper => {
      const found = resolvedOc.get(doi.toLowerCase());
      if (found) return found;
      return {
        key: buildPaperKey(`DOI: ${doi}`, doi),
        title: `DOI: ${doi}`,
        authors: '',
        year: '',
        venue: '',
        doi,
        url: `https://doi.org/${doi}`,
        abstract: '',
        providers: ['crossref'],
        sourceDatabase: 'crossref',
        snowballSource: 'opencitations',
      };
    });
    if (ocPapers.length > 0) providersUsed.add('opencitations');
  } else if (ocDois.length > 0) {
    providersUsed.add('opencitations');
  }

  // Merge in richness priority order and run strict first-occurrence Set dedup
  const merged = [
    ...s2Papers,
    ...oaPapers,
    ...crResult.resolved,
    ...ocPapers,
    ...crResult.rawNoDoi,
  ];
  const { uniquePapers } = deduplicatePapersFirstOccurrence(merged);
  const capped = uniquePapers.slice(0, limit);

  const primaryProvider: SearchProviderId = providersUsed.has('semantic_scholar')
    ? 'semantic_scholar'
    : providersUsed.has('openalex')
    ? 'openalex'
    : 'crossref';

  return {
    papers: capped,
    provider: primaryProvider,
    providersUsed: Array.from(providersUsed),
    totalFound: capped.length,
    resolvedSeedDoi: seedDoi || undefined,
    openalexFallbackRecommended,
  };
}

// ============================================================================
// Batch Citation & Metadata Enrichment (OpenAlex batch DOI lookup up to 45/call)
// ============================================================================
export interface CitationEnrichmentItem {
  id: string;
  doi?: string;
  title?: string;
}

export interface CitationEnrichmentResult {
  id: string;
  citationCount?: number;
  referenceCount?: number;
  oaPdfUrl?: string;
  doi?: string;
  venue?: string;
  year?: string;
}

export async function enrichCitationsBatch(
  items: CitationEnrichmentItem[]
): Promise<CitationEnrichmentResult[]> {
  const results = new Map<string, CitationEnrichmentResult>();
  const withDoi: Array<{ id: string; doi: string }> = [];
  const titleOnly: Array<{ id: string; title: string }> = [];
  const oaKey = getOpenAlexApiKey();
  const hasOaKey = Boolean(oaKey) && !isLikelyPlaceholderKey(oaKey);

  for (const item of items) {
    const cleaned = cleanDoiValue(item.doi);
    if (cleaned) {
      withDoi.push({ id: item.id, doi: cleaned });
    } else if (item.title && item.title.trim().length > 8) {
      titleOnly.push({ id: item.id, title: item.title.trim() });
    }
  }

  const CHUNK_SIZE = 45;
  for (let i = 0; i < withDoi.length; i += CHUNK_SIZE) {
    const chunk = withDoi.slice(i, i + CHUNK_SIZE);
    const filter = `doi:${chunk.map((c) => `https://doi.org/${c.doi}`).join('|')}`;
    const qs = new URLSearchParams({ filter, 'per-page': String(CHUNK_SIZE) });
    appendOpenAlexAuthParams(qs);
    const url = `https://api.openalex.org/works?${qs.toString()}`;

    try {
      const { response } = await fetchWithBackoff(
        url,
        { Accept: 'application/json' },
        { fastFail429: !hasOaKey }
      );
      if (response.status === 429) break;
      if (!response.ok) continue;
      const json = (await response.json()) as { results?: Array<Record<string, unknown>> };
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
          oaPdfUrl:
            safePublicHref(bestOa?.pdf_url) || safePublicHref(primaryLoc?.pdf_url) || undefined,
          doi: item.doi,
          venue: primaryLoc?.source?.display_name || undefined,
          year: w.publication_year ? String(w.publication_year) : undefined,
        });
      }
    } catch {
      // Continue remaining chunks
    }
  }

  for (const item of titleOnly.slice(0, 15)) {
    try {
      const qs = new URLSearchParams({ search: item.title, 'per-page': '2' });
      appendOpenAlexAuthParams(qs);
      const url = `https://api.openalex.org/works?${qs.toString()}`;
      const { response } = await fetchWithBackoff(
        url,
        { Accept: 'application/json' },
        { fastFail429: !hasOaKey }
      );
      if (response.status === 429) break;
      if (!response.ok) continue;
      const json = (await response.json()) as { results?: Array<Record<string, unknown>> };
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
          oaPdfUrl:
            safePublicHref(bestOa?.pdf_url) || safePublicHref(primaryLoc?.pdf_url) || undefined,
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

export { matchesPublisher as __matchesPublisherForTests };
