/**
 * Optional local-only client for IBM Docling (`docling-serve`, MIT license).
 *
 * Security:
 *   - Strictly limited to loopback addresses (`127.0.0.1`, `localhost`, `::1`)
 *     to prevent SSRF. Never accepts arbitrary remote hosts.
 *   - Short health probe with 15s cache so PDF extraction never stalls when
 *     Docling is not installed or not running.
 */
import { getCredential } from './credentialStore.ts';
import { doclingManager, readDoclingState } from './doclingManager.ts';
import { isLoopbackHostname } from './localSecurity.ts';

const DEFAULT_DOCLING_ORIGIN = 'http://127.0.0.1:5001';
const HEALTH_TIMEOUT_MS = 1_200;
const CONVERT_TIMEOUT_MS = 90_000;
const HEALTH_CACHE_TTL_MS = 15_000;
export const DOCLING_PAGE_BREAK_PLACEHOLDER = '<!-- PAPYR_PAGE_BREAK -->';

let healthCache: { baseUrl: string; ok: boolean; checkedAt: number } | null = null;

export function resolveLocalDoclingBaseUrl(override?: string): string | null {
  const raw = (override ?? getCredential('DOCLING_BASE_URL') ?? '').trim();
  const candidate = raw || DEFAULT_DOCLING_ORIGIN;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!isLoopbackHostname(parsed.hostname)) return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

export function __resetDoclingHealthCacheForTests(): void {
  healthCache = null;
}

export interface DoclingEndpoint {
  baseUrl: string;
  apiKey?: string;
}

/**
 * Decides which Docling server (if any) may be used.
 *  - an explicit `baseUrlOverride` always wins (tests and the manual "check" action);
 *  - otherwise Docling is used ONLY when the user opted in and a server is actually available:
 *    the managed server (with its per-run API key) or the user's own loopback server.
 */
export function resolveDoclingEndpoint(
  opts: { baseUrlOverride?: string; ignoreOptIn?: boolean } = {}
): DoclingEndpoint | null {
  if (opts.baseUrlOverride !== undefined) {
    const base = resolveLocalDoclingBaseUrl(opts.baseUrlOverride);
    return base ? { baseUrl: base } : null;
  }
  const state = readDoclingState();
  if (!opts.ignoreOptIn && !state.enabled) return null;
  if (state.mode === 'managed') {
    const managed = doclingManager.getManagedEndpoint();
    if (managed) return managed;
    if (!opts.ignoreOptIn) return null;
  }
  const base = resolveLocalDoclingBaseUrl();
  return base ? { baseUrl: base } : null;
}

export async function probeDoclingServer(
  opts: { baseUrlOverride?: string; forceRefresh?: boolean; ignoreOptIn?: boolean } = {}
): Promise<{ available: boolean; baseUrl: string | null }> {
  const endpoint = resolveDoclingEndpoint(opts);
  if (!endpoint) return { available: false, baseUrl: null };
  const baseUrl = endpoint.baseUrl;

  if (
    !opts.forceRefresh &&
    healthCache &&
    healthCache.baseUrl === baseUrl &&
    Date.now() - healthCache.checkedAt < HEALTH_CACHE_TTL_MS
  ) {
    return { available: healthCache.ok, baseUrl };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    // `/ready` (not `/health`) also requires the models to be loaded, so "available" means usable.
    const res = await fetch(`${baseUrl}/ready`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(endpoint.apiKey ? { 'X-Api-Key': endpoint.apiKey } : {}),
      },
      signal: controller.signal,
    });
    const ok = res.ok;
    healthCache = { baseUrl, ok, checkedAt: Date.now() };
    return { available: ok, baseUrl };
  } catch {
    healthCache = { baseUrl, ok: false, checkedAt: Date.now() };
    return { available: false, baseUrl };
  } finally {
    clearTimeout(timer);
  }
}

export interface DoclingConversionResult {
  markdown: string;
  pageMarkdowns: string[];
  baseUrl: string;
}

/**
 * Converts a PDF buffer using a local `docling-serve` instance with
 * TableFormer (`do_table_structure=true`) and formula enrichment (`do_formula_enrichment=true`).
 * Returns `null` if Docling is unavailable or fails, allowing transparent fallback.
 */
export async function convertPdfWithLocalDocling(
  pdfBuffer: Buffer,
  expectedPageCount: number,
  opts: { baseUrlOverride?: string; filename?: string; signal?: AbortSignal } = {}
): Promise<DoclingConversionResult | null> {
  const endpoint = resolveDoclingEndpoint({ baseUrlOverride: opts.baseUrlOverride });
  if (!endpoint) return null;
  const probe = await probeDoclingServer({ baseUrlOverride: opts.baseUrlOverride });
  if (!probe.available || !probe.baseUrl) return null;

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), CONVERT_TIMEOUT_MS);

  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(pdfBuffer)], { type: 'application/pdf' });
    form.append('files', blob, opts.filename || 'paper.pdf');
    form.append('to_formats', 'md');
    form.append('do_table_structure', 'true');
    form.append('do_formula_enrichment', 'true');
    form.append('page_break_placeholder', DOCLING_PAGE_BREAK_PLACEHOLDER);

    const res = await fetch(`${probe.baseUrl}/v1/convert/file`, {
      method: 'POST',
      body: form,
      headers: endpoint.apiKey ? { 'X-Api-Key': endpoint.apiKey } : undefined,
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const payload = (await res.json().catch(() => null)) as {
      document?: { md_content?: string };
      md_content?: string;
    } | null;
    const rawMd = String(payload?.document?.md_content || payload?.md_content || '').trim();
    if (!rawMd || rawMd.length < 20) return null;

    const rawPages = rawMd
      .split(DOCLING_PAGE_BREAK_PLACEHOLDER)
      .map((p) => p.trim());

    let pageMarkdowns: string[];
    if (expectedPageCount > 0 && rawPages.length === expectedPageCount) {
      pageMarkdowns = rawPages;
    } else if (expectedPageCount > 0 && rawPages.length > expectedPageCount) {
      pageMarkdowns = [
        ...rawPages.slice(0, expectedPageCount - 1),
        rawPages.slice(expectedPageCount - 1).join('\n\n'),
      ];
    } else if (expectedPageCount > 0 && rawPages.length < expectedPageCount) {
      pageMarkdowns = [
        ...rawPages,
        ...Array(expectedPageCount - rawPages.length).fill(''),
      ];
    } else {
      pageMarkdowns = rawPages;
    }

    return {
      markdown: rawMd.replaceAll(DOCLING_PAGE_BREAK_PLACEHOLDER, '\n\n').trim(),
      pageMarkdowns,
      baseUrl: probe.baseUrl,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}
