/**
 * Shared Open-Access repository PDF URL normalizer (used by Discovery import, Stage 2 table links,
 * and server-side direct PDF derivation).
 *
 * Covers:
 * - All HAL portals (hal.science, *.hal.science, hal.*.fr institutional portals like
 *   hal.sorbonne-universite.fr / hal.inria.fr, *.archives-ouvertes.fr, and collection paths) -> /document
 * - arXiv, OpenReview, ACL Anthology, bioRxiv/medRxiv, PubMed Central, Europe PMC
 */

const HAL_DOCUMENT_ID_SEGMENT_RE =
  /^([a-z]{2,14}-\d{5,10})(v\d+)?$/i;

export function isHalPortalHost(hostRaw: string): boolean {
  const host = hostRaw.trim().toLowerCase();
  if (!host) return false;
  return (
    host === 'hal.science' ||
    host.endsWith('.hal.science') ||
    host === 'archives-ouvertes.fr' ||
    host.endsWith('.archives-ouvertes.fr') ||
    /^hal(?:-[a-z0-9-]+)?\.[a-z0-9.-]+$/i.test(host) ||
    host.startsWith('hal.') ||
    host.startsWith('medihal.')
  );
}

export interface ParsedHalUrl {
  origin: string;
  halId: string;
  baseHalId: string;
  alreadyDocument: boolean;
}

/**
 * Extracts a HAL document identifier from institutional/central HAL URLs, including:
 * - https://hal.sorbonne-universite.fr/hal-05841227v1
 * - https://hal.sorbonne-universite.fr/hal-05841227v1/document
 * - https://hal.science/LIP6/hal-05841227v1
 * - https://hal-cnrs.archives-ouvertes.fr/halshs-01234567
 * - https://theses.hal.science/tel-01234567v2
 */
export function extractHalDocumentInfo(rawUrl: string): ParsedHalUrl | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (!isHalPortalHost(parsed.hostname)) return null;

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return null;

    // Look for the HAL identifier segment (either first segment or after a collection slug)
    for (let i = 0; i < Math.min(segments.length, 3); i++) {
      const seg = segments[i];
      const match = seg.match(HAL_DOCUMENT_ID_SEGMENT_RE);
      if (match) {
        const baseHalId = match[1];
        const halId = match[0];
        const tail = segments.slice(i + 1).map((s) => s.toLowerCase());
        // Already pointing to /file/<name>.pdf -> leave untouched
        if (tail[0] === 'file') return null;
        const alreadyDocument = tail.length === 1 && tail[0] === 'document';
        if (tail.length === 0 || alreadyDocument) {
          return {
            origin: parsed.origin,
            halId,
            baseHalId,
            alreadyDocument,
          };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function isDirectPdfEndpointUrl(rawUrl: string): boolean {
  const u = rawUrl.trim();
  if (!u) return false;
  return (
    /\.pdf(?:$|\?|#)/i.test(u) ||
    /\/pdf(?:\/|\?|$)/i.test(u) ||
    /\/document(?:\/|\?|$)/i.test(u) ||
    /[?&]blobtype=pdf\b/i.test(u)
  );
}

/**
 * Normalizes a known Open-Access landing page URL into its direct PDF endpoint URL.
 * Returns the original URL untouched if it does not match a known deterministic OA repository rule.
 */
export function normalizeKnownOaPdfHref(rawHref: string): string {
  const trimmed = (rawHref || '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;

    // 1. All HAL institutional & central portals -> /<halId>/document
    const halInfo = extractHalDocumentInfo(trimmed);
    if (halInfo) {
      return `${halInfo.origin}/${halInfo.halId}/document`;
    }

    // 2. arXiv: /abs/, /html/, /format/, /pdf/<id> -> /pdf/<id>.pdf
    if (host === 'arxiv.org' || host.endsWith('.arxiv.org')) {
      const match = pathname.match(/^\/(?:abs|html|pdf|format)\/([^?#]+?)(?:\.pdf)?\/?$/i);
      if (match?.[1]) {
        return `https://arxiv.org/pdf/${match[1]}.pdf`;
      }
    }

    // 3. OpenReview: /forum?id=<id> -> /pdf?id=<id>
    if (host === 'openreview.net' || host.endsWith('.openreview.net')) {
      const id = parsed.searchParams.get('id');
      if (id && /^\/(?:forum|pdf)/i.test(pathname)) {
        return `https://openreview.net/pdf?id=${encodeURIComponent(id)}`;
      }
    }

    // 4. ACL Anthology: /2024.acl-long.123/ -> /2024.acl-long.123.pdf
    if (host === 'aclanthology.org' || host === 'www.aclanthology.org') {
      const cleanPath = pathname.replace(/\/+$/, '');
      if (
        cleanPath.length > 1 &&
        !cleanPath.toLowerCase().endsWith('.pdf') &&
        /^\/(?:\d{4}\.[a-z0-9-]+|[A-Z]\d{2}-\d{4})/i.test(cleanPath)
      ) {
        return `https://aclanthology.org${cleanPath}.pdf`;
      }
    }

    // 5. bioRxiv / medRxiv: /content/10.1101/... -> .full.pdf
    if (host.endsWith('biorxiv.org') || host.endsWith('medrxiv.org')) {
      const cleanPath = pathname.replace(/\/+$/, '');
      if (cleanPath.startsWith('/content/') && !cleanPath.toLowerCase().endsWith('.pdf')) {
        return `${parsed.origin}${cleanPath}.full.pdf`;
      }
    }

    // 6. PubMed Central: /articles/PMC12345/ -> /articles/PMC12345/pdf/
    if (host === 'pmc.ncbi.nlm.nih.gov' || host === 'www.ncbi.nlm.nih.gov') {
      const pmcMatch = pathname.match(/\/articles\/(PMC\d+)\/?$/i);
      if (pmcMatch?.[1]) {
        return `https://pmc.ncbi.nlm.nih.gov/articles/${pmcMatch[1]}/pdf/`;
      }
    }

    // 7. Europe PMC: /article/PMC/PMC12345 or /articles/PMC12345 -> direct PDF render endpoint
    if (host === 'europepmc.org' || host === 'www.europepmc.org') {
      const epmcMatch = pathname.match(/\/articles?(?:\/pmc)?\/(PMC\d+)\/?$/i);
      if (epmcMatch?.[1]) {
        return `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${epmcMatch[1]}&blobtype=pdf`;
      }
    }
  } catch {
    // Return untouched if URL cannot be parsed
  }

  return trimmed;
}
