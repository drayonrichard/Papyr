import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';
import { extractText } from 'unpdf';
import type { ContentSource } from '../src/types.ts';

const FETCH_TIMEOUT_MS = 16000;
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_REDIRECTS = 5;

const USER_AGENT =
  'Mozilla/5.0 (compatible; SintezeSDLC-AcademicBot/1.0; +https://openalex.org)';

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice(7);
    if (net.isIPv4(v4)) return isPrivateOrReservedIPv4(v4);
  }
  return false;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL inválida.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas URLs http ou https são permitidas.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Endereço de destino não permitido.');
  }

  if (net.isIPv4(host)) {
    if (isPrivateOrReservedIPv4(host)) {
      throw new Error('Endereço IP privado ou reservado bloqueado.');
    }
    return parsed;
  }

  if (net.isIPv6(host)) {
    if (isPrivateOrReservedIPv6(host)) {
      throw new Error('Endereço IPv6 privado ou reservado bloqueado.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (!records.length) {
    throw new Error('Não foi possível resolver o domínio.');
  }

  for (const record of records) {
    if (
      (record.family === 4 && isPrivateOrReservedIPv4(record.address)) ||
      (record.family === 6 && isPrivateOrReservedIPv6(record.address))
    ) {
      throw new Error('O destino resolve para um endereço interno não permitido.');
    }
  }

  return parsed;
}

async function safeFetch(
  initialUrl: string,
  acceptHeader = 'text/html,application/xhtml+xml,application/pdf,*/*;q=0.8'
): Promise<{ response: Response; finalUrl: string; buffer: Buffer; contentType: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: acceptHeader,
          'Accept-Language': 'en-US,en;q=0.9,pt-BR;q=0.8',
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Redirecionamento sem destino (HTTP ${response.status}).`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > MAX_DOWNLOAD_BYTES) {
        throw new Error('Arquivo excede o limite de 15 MB.');
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > MAX_DOWNLOAD_BYTES) {
              reader.cancel().catch(() => {});
              throw new Error('Conteúdo excede o limite de 15 MB.');
            }
            chunks.push(value);
          }
        }
      }

      const buffer = Buffer.concat(chunks);
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      return { response, finalUrl: currentUrl, buffer, contentType };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Limite de redirecionamentos excedido.');
}

function sanitizeAcademicText(text: string): string {
  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Replace common PDF ligatures and broken soft-hyphens / replacement glyphs
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\u00AD/g, '')
    .replace(/\uFFFD/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
    // Repair line-break hyphenation across wrapped PDF columns (e.g. "trans-\nforming" -> "transforming")
    .replace(/([A-Za-z]{2,})-\s*\n\s*([a-z]{2,})/g, '$1$2');

  // Remove repetitive academic running headers, footers, copyright lines, and standalone page numbers
  const filteredLines = normalized.split('\n').filter((rawLine) => {
    const line = rawLine.trim();
    if (!line) return true;
    if (/^\d{1,4}$/.test(line)) return false;
    if (/^\d{1,4}:\d{1,4}\s+[A-Z]\.\s+[\w-]+(?:\s+et\s+al\.)?\.?$/i.test(line)) return false;
    if (/^ACM\s+Transactions\s+on\s+Software\s+Engineering/i.test(line)) return false;
    if (/^IEEE\s+Transactions\s+on\s+Software\s+Engineering/i.test(line)) return false;
    if (/^©\s*20\d{2}\s+(?:Copyright\s+held\s+by|IEEE|ACM)/i.test(line)) return false;
    if (/^ACM\s+\d{4}-\d{4}\/20\d{2}/i.test(line)) return false;
    if (/^Authorized\s+licensed\s+use\s+limited\s+to:/i.test(line)) return false;
    if (/^Downloaded\s+on\s+[A-Z][a-z]+\s+\d+/i.test(line)) return false;
    return true;
  });

  return filteredLines
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanWhitespace(text: string): string {
  return sanitizeAcademicText(text);
}

export function extractConclusionFromPlainText(rawText: string): {
  conclusion: string;
  matchedHeading: boolean;
} {
  const text = cleanWhitespace(rawText);
  if (!text || text.length < 80) {
    return { conclusion: '', matchedHeading: false };
  }

  const headingRegex =
    /(?:^|\n)\s*(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?(conclusions?(?:\s+and\s+(?:future\s+work|discussion|limitations|outlook))?|concluding\s+remarks|discussion\s+and\s+conclusions?|summary\s+and\s+conclusions?|final\s+remarks|conclus(?:ão|ões)(?:\s+e\s+trabalhos\s+futuros)?)\s*(?:\n|:|\s{2,})/gi;

  let lastMatchIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(text)) !== null) {
    // Prefer headings that appear in the second half of the document (avoiding Table of Contents)
    if (match.index > text.length * 0.25 || lastMatchIndex === -1) {
      lastMatchIndex = match.index;
    }
  }

  if (lastMatchIndex !== -1) {
    let slice = text.slice(lastMatchIndex);
    const endRegex =
      /\n\s*(?:(?:[IVX]{1,4}|[0-9]{1,2})\s*[\.\):-]?\s+)?(references|bibliography|acknowledg(?:e)?ments?|appendix|appendices|biographies|funding|ethics\s+statement|data\s+availability|conflict\s+of\s+interest|referências)\b/i;
    const endMatch = endRegex.exec(slice.slice(30));
    if (endMatch && endMatch.index > 80) {
      slice = slice.slice(0, endMatch.index + 30);
    }

    const cleaned = cleanWhitespace(slice).slice(0, 7000);
    if (cleaned.length >= 120) {
      return { conclusion: cleaned, matchedHeading: true };
    }
  }

  // Fallback: locate References section and grab the final ~3200 chars before References
  const refMatch = /\n\s*(references|bibliography|referências)\s*\n/i.exec(text);
  if (refMatch && refMatch.index > 500) {
    const beforeRefs = text.slice(Math.max(0, refMatch.index - 3200), refMatch.index);
    return { conclusion: cleanWhitespace(beforeRefs), matchedHeading: false };
  }

  // Last fallback for short full-text docs
  if (text.length > 400) {
    return {
      conclusion: cleanWhitespace(text.slice(Math.max(0, text.length - 3000))),
      matchedHeading: false,
    };
  }

  return { conclusion: text, matchedHeading: false };
}

export function extractMethodologyFromPlainText(rawText: string): {
  methodology: string;
  matchedHeading: boolean;
} {
  const text = cleanWhitespace(rawText);
  if (!text || text.length < 120) {
    return { methodology: '', matchedHeading: false };
  }

  const headingRegex =
    /(?:^|\n)\s*(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?((?:research\s+|study\s+|evaluation\s+|experimental\s+|empirical\s+)?methodolog(?:y|ies)|(?:research\s+|study\s+|proposed\s+)?methods?|(?:research\s+|study\s+|experimental\s+)design|experimental\s+setup|empirical\s+study(?:\s+design)?|(?:our\s+|proposed\s+)?approach|metodologia|m[eé]todos?(?:\s+de\s+pesquisa)?|procedimentos?\s+metodol[oó]gicos?)\s*(?:\n|:|\s{2,})/gi;

  let chosenIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(text)) !== null) {
    // Skip very early Table-of-Contents matches when a body heading exists in the first 75% of the paper
    if (match.index > text.length * 0.06 && match.index < text.length * 0.8) {
      chosenIndex = match.index;
      break;
    }
    if (chosenIndex === -1 && match.index < text.length * 0.85) {
      chosenIndex = match.index;
    }
  }

  if (chosenIndex === -1) {
    return { methodology: '', matchedHeading: false };
  }

  let slice = text.slice(chosenIndex);
  const endRegex =
    /\n\s*(?:(?:[IVX]{1,4}|[0-9]{1,2})\s*[\.\):-]?\s+)?((?:experimental\s+|empirical\s+)?results?(?:\s+and\s+discussion)?|findings|evaluation\s+results|discussion|threats?\s+to\s+validity|limitations|conclusions?|concluding\s+remarks|related\s+work|references|bibliography|resultados|discuss[ãa]o|conclus(?:ão|ões)|refer[êe]ncias)\s*(?:\n|:|\s{2,})/i;
  const endMatch = endRegex.exec(slice.slice(40));
  if (endMatch && endMatch.index > 120) {
    slice = slice.slice(0, endMatch.index + 40);
  }

  const cleaned = cleanWhitespace(slice).slice(0, 7500);
  if (cleaned.length >= 120) {
    return { methodology: cleaned, matchedHeading: true };
  }
  return { methodology: '', matchedHeading: false };
}

export function extractResumeFromPlainText(rawText: string): {
  resume: string;
  matchedHeading: boolean;
} {
  const text = cleanWhitespace(rawText);
  if (!text || text.length < 120) {
    return { resume: '', matchedHeading: false };
  }

  const headingRegex =
    /(?:^|\n)\s*(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?(resumo(?:\s+executivo)?|executive\s+summary|paper\s+summary|overview(?:\s+of\s+(?:the\s+)?(?:paper|study|work))?|summary(?:\s+of\s+(?:findings|contributions))?|introduction|introdu[çc][ãa]o)\s*(?:\n|:|\s{2,})/gi;

  let chosenIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(text)) !== null) {
    if (match.index < text.length * 0.45) {
      chosenIndex = match.index;
      break;
    }
  }

  if (chosenIndex !== -1) {
    let slice = text.slice(chosenIndex);
    const endRegex =
      /\n\s*(?:(?:[IVX]{1,4}|[0-9]{1,2})\s*[\.\):-]?\s+)?(background|related\s+work|literature\s+review|preliminaries|methodolog(?:y|ies)|methods?|research\s+design|approach|trabalhos\s+relacionados|metodologia|fundamenta[çc][ãa]o)\s*(?:\n|:|\s{2,})/i;
    const endMatch = endRegex.exec(slice.slice(40));
    if (endMatch && endMatch.index > 120) {
      slice = slice.slice(0, endMatch.index + 40);
    }
    const cleaned = cleanWhitespace(slice).slice(0, 4500);
    if (cleaned.length >= 120) {
      return { resume: cleaned, matchedHeading: true };
    }
  }

  return {
    resume: cleanWhitespace(text.slice(0, 3200)),
    matchedHeading: false,
  };
}

export function extractConclusionFromHtml(html: string): {
  conclusion: string;
  methodology: string;
  resume: string;
  isLikelyPaywall: boolean;
} {
  const $ = cheerio.load(html);
  $('script, style, nav, footer, header, aside, noscript, iframe, svg').remove();

  const bodyText = cleanWhitespace($('body').text());
  const lowerBody = bodyText.toLowerCase();

  const paywallIndicators = [
    'sign in to continue reading',
    'institutional sign in',
    'purchase pdf',
    'buy this article',
    'access through your institution',
    'subscribe to read',
    'enable javascript and cookies to continue',
    'checking your browser before accessing',
    'just a moment...',
  ];

  const hasPaywallSignal = paywallIndicators.some((ind) => lowerBody.includes(ind));

  const extractHtmlSectionByPattern = (pattern: RegExp, maxLen: number): string => {
    let extracted = '';
    $('h1, h2, h3, h4, section, div.ltx_section').each((_, el) => {
      if (extracted.length >= 200) return;
      const tag = el.tagName?.toLowerCase();

      if (tag === 'section' || $(el).hasClass('ltx_section')) {
        const firstHeading = $(el).children('h1, h2, h3, h4').first().text().trim();
        if (pattern.test(firstHeading)) {
          const text = cleanWhitespace($(el).text());
          if (text.length >= 150) {
            extracted = text.slice(0, maxLen);
          }
        }
        return;
      }

      const headingText = $(el).text().trim();
      if (pattern.test(headingText)) {
        const parentSection = $(el).closest('section, article, div.ltx_section');
        if (parentSection.length && parentSection.is('section, div.ltx_section')) {
          const text = cleanWhitespace(parentSection.text());
          if (text.length >= 150) {
            extracted = text.slice(0, maxLen);
            return;
          }
        }

        const paragraphs: string[] = [headingText];
        let next = $(el).next();
        while (next.length && !next.is('h1, h2, h3, h4')) {
          const chunk = cleanWhitespace(next.text());
          if (chunk) paragraphs.push(chunk);
          if (paragraphs.join('\n\n').length > maxLen - 400) break;
          next = next.next();
        }
        const joined = cleanWhitespace(paragraphs.join('\n\n'));
        if (joined.length >= 160) {
          extracted = joined.slice(0, maxLen);
        }
      }
    });
    return extracted;
  };

  // 1. Try explicit heading nodes in HTML (works great for arXiv HTML, PMC, ACM Open, SpringerOpen)
  const conclusionPattern =
    /^(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?(conclusions?(?:\s+and\s+(?:future\s+work|discussion|limitations|outlook))?|concluding\s+remarks|discussion\s+and\s+conclusions?|summary\s+and\s+conclusions?|final\s+remarks|conclus(?:ão|ões))/i;
  const methodologyPattern =
    /^(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?((?:research\s+|study\s+|evaluation\s+|experimental\s+|empirical\s+)?methodolog(?:y|ies)|(?:research\s+|study\s+|proposed\s+)?methods?|(?:research\s+|study\s+|experimental\s+)design|experimental\s+setup|empirical\s+study(?:\s+design)?|(?:our\s+|proposed\s+)?approach|metodologia|m[eé]todos?(?:\s+de\s+pesquisa)?)/i;
  const resumePattern =
    /^(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?(resumo(?:\s+executivo)?|executive\s+summary|overview|summary(?:\s+of\s+(?:findings|contributions))?|introduction|introdu[çc][ãa]o)/i;

  let conclusion = extractHtmlSectionByPattern(conclusionPattern, 7000);
  let methodology = extractHtmlSectionByPattern(methodologyPattern, 7500);
  let resume = extractHtmlSectionByPattern(resumePattern, 4500);

  if (bodyText.length > 4000) {
    if (conclusion.length < 160) {
      const plainConc = extractConclusionFromPlainText(bodyText);
      if (plainConc.matchedHeading && plainConc.conclusion.length >= 160) {
        conclusion = plainConc.conclusion;
      }
    }
    if (methodology.length < 140) {
      const plainMeth = extractMethodologyFromPlainText(bodyText);
      if (plainMeth.matchedHeading && plainMeth.methodology.length >= 140) {
        methodology = plainMeth.methodology;
      }
    }
    if (resume.length < 140) {
      const plainRes = extractResumeFromPlainText(bodyText);
      if (plainRes.resume.length >= 140) {
        resume = plainRes.resume;
      }
    }
  }

  if (conclusion.length >= 160) {
    return { conclusion, methodology, resume, isLikelyPaywall: false };
  }

  return {
    conclusion: '',
    methodology: hasPaywallSignal ? '' : methodology,
    resume: hasPaywallSignal ? '' : resume,
    isLikelyPaywall: hasPaywallSignal || bodyText.length < 3500,
  };
}

export async function extractConclusionFromPdfBuffer(buffer: Buffer): Promise<{
  conclusion: string;
  methodology: string;
  resume: string;
  matchedHeading: boolean;
  fullTextLength: number;
}> {
  const result = await extractText(new Uint8Array(buffer), { mergePages: true });
  const rawText = Array.isArray(result.text) ? result.text.join('\n\n') : String(result.text || '');
  const extracted = extractConclusionFromPlainText(rawText);
  const extractedMethodology = extractMethodologyFromPlainText(rawText);
  const extractedResume = extractResumeFromPlainText(rawText);
  return {
    conclusion: extracted.conclusion,
    methodology: extractedMethodology.methodology,
    resume: extractedResume.resume,
    matchedHeading: extracted.matchedHeading,
    fullTextLength: rawText.length,
  };
}

const TITLE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'using', 'based',
  'study', 'empirical', 'analysis', 'towards', 'toward', 'software', 'engineering',
  'large', 'language', 'models', 'model', 'code', 'generative',
]);

function normalizeTitleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

function titleSimilarity(a: string, b: string): number {
  const setA = normalizeTitleTokens(a);
  const setB = normalizeTitleTokens(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let overlap = 0;
  for (const token of setA) {
    if (setB.has(token)) overlap++;
  }
  // Exact normalized string check
  const normA = Array.from(setA).join(' ');
  const normB = Array.from(setB).join(' ');
  if (normA === normB) return 1;

  // Require distinctive (non-generic) token overlap when titles have distinctive words
  const distinctA = Array.from(setA).filter((t) => !TITLE_STOPWORDS.has(t));
  const distinctB = new Set(Array.from(setB).filter((t) => !TITLE_STOPWORDS.has(t)));
  if (distinctA.length >= 2) {
    const distinctOverlap = distinctA.filter((t) => distinctB.has(t)).length;
    if (distinctOverlap / distinctA.length < 0.65) {
      return 0;
    }
  }

  // Dice similarity penalizes partial matches with extra unrelated words
  return (2 * overlap) / (setA.size + setB.size);
}

function cleanDoi(doi?: string): string {
  if (!doi) return '';
  return doi
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
}

interface ExtractedDocPayload {
  conclusion: string;
  methodology: string;
  resume: string;
  source: ContentSource;
  resolvedUrl: string;
}

async function tryFetchAndExtract(
  url: string,
  sourceHint: ContentSource
): Promise<ExtractedDocPayload | null> {
  try {
    const { response, finalUrl, buffer, contentType } = await safeFetch(url);
    if (!response.ok) return null;

    const isPdf =
      contentType.includes('application/pdf') ||
      finalUrl.toLowerCase().endsWith('.pdf') ||
      buffer.subarray(0, 5).toString('ascii') === '%PDF-';

    if (isPdf) {
      const pdfRes = await extractConclusionFromPdfBuffer(buffer);
      if (pdfRes.conclusion.length >= 120) {
        return {
          conclusion: pdfRes.conclusion,
          methodology: pdfRes.methodology,
          resume: pdfRes.resume,
          source: sourceHint === 'direct_html' ? 'direct_pdf' : sourceHint,
          resolvedUrl: finalUrl,
        };
      }
      return null;
    }

    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      const html = buffer.toString('utf-8');
      const htmlRes = extractConclusionFromHtml(html);
      if (htmlRes.conclusion.length >= 160) {
        return {
          conclusion: htmlRes.conclusion,
          methodology: htmlRes.methodology,
          resume: htmlRes.resume,
          source: sourceHint,
          resolvedUrl: finalUrl,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

async function tryOpenAlexLookup(
  doi: string,
  title: string
): Promise<ExtractedDocPayload | null> {
  const candidateUrls: string[] = [];

  try {
    let work: Record<string, unknown> | null = null;
    if (doi) {
      const apiUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
      const { response, buffer } = await safeFetch(apiUrl, 'application/json');
      if (response.ok) {
        work = JSON.parse(buffer.toString('utf-8'));
      }
    }

    if (!work && title.trim().length > 8) {
      const searchUrl = `https://api.openalex.org/works?search=${encodeURIComponent(title.trim())}&per-page=3`;
      const { response, buffer } = await safeFetch(searchUrl, 'application/json');
      if (response.ok) {
        const data = JSON.parse(buffer.toString('utf-8')) as {
          results?: Array<Record<string, unknown>>;
        };
        const best = (data.results || []).find(
          (item) => typeof item.title === 'string' && titleSimilarity(title, item.title) >= 0.82
        );
        if (best) work = best;
      }
    }

    if (!work) return null;

    const addIfValid = (val: unknown) => {
      if (typeof val === 'string' && /^https?:\/\//i.test(val) && !candidateUrls.includes(val)) {
        candidateUrls.push(val);
      }
    };

    const bestOa = work.best_oa_location as Record<string, unknown> | undefined;
    const primaryLoc = work.primary_location as Record<string, unknown> | undefined;
    const openAccess = work.open_access as Record<string, unknown> | undefined;
    const locations = Array.isArray(work.locations)
      ? (work.locations as Array<Record<string, unknown>>)
      : [];

    addIfValid(bestOa?.pdf_url);
    addIfValid(bestOa?.landing_page_url);
    addIfValid(openAccess?.oa_url);
    addIfValid(primaryLoc?.pdf_url);
    for (const loc of locations) {
      if (loc.is_oa) {
        addIfValid(loc.pdf_url);
        addIfValid(loc.landing_page_url);
      }
    }
  } catch {
    return null;
  }

  for (const oaUrl of candidateUrls.slice(0, 4)) {
    const extracted = await tryFetchAndExtract(oaUrl, 'openalex_oa');
    if (extracted) return extracted;
  }

  return null;
}

async function tryArxivLookup(
  title: string
): Promise<ExtractedDocPayload | null> {
  if (!title || title.trim().length < 10) return null;

  try {
    const cleanQuery = title
      .replace(/[^\w\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const apiUrl = `https://export.arxiv.org/api/query?search_query=ti:${encodeURIComponent(
      `"${cleanQuery}"`
    )}&max_results=3`;

    const { response, buffer } = await safeFetch(apiUrl, 'application/atom+xml,text/xml');
    if (!response.ok) return null;

    const xml = buffer.toString('utf-8');
    const $ = cheerio.load(xml, { xmlMode: true });

    let matchedArxivId = '';
    $('entry').each((_, entry) => {
      if (matchedArxivId) return;
      const entryTitle = cleanWhitespace($(entry).find('title').text());
      const entryId = $(entry).find('id').text().trim();
      if (titleSimilarity(title, entryTitle) >= 0.82) {
        const idMatch = entryId.match(/arxiv\.org\/abs\/([^\s?#]+)/i);
        if (idMatch?.[1]) {
          matchedArxivId = idMatch[1];
        }
      }
    });

    if (!matchedArxivId) return null;

    // Prefer arXiv HTML5 version first (fast and cleanly structured)
    const htmlExtracted = await tryFetchAndExtract(
      `https://arxiv.org/html/${matchedArxivId}`,
      'arxiv'
    );
    if (htmlExtracted) return htmlExtracted;

    // Fallback to arXiv PDF
    const pdfExtracted = await tryFetchAndExtract(
      `https://arxiv.org/pdf/${matchedArxivId}.pdf`,
      'arxiv'
    );
    if (pdfExtracted) return pdfExtracted;

    return null;
  } catch {
    return null;
  }
}

export interface ScrapeResult {
  status: 'extracted' | 'paywall' | 'error';
  contentSource: ContentSource;
  conclusionText: string;
  methodologyText?: string;
  resumeText?: string;
  resolvedUrl?: string;
  note: string;
}

export async function scrapeArticleConclusion(input: {
  title: string;
  doi?: string;
  url?: string;
}): Promise<ScrapeResult> {
  const normalizedDoi = cleanDoi(input.doi);
  const directCandidates: string[] = [];

  if (input.url && /^https?:\/\//i.test(input.url.trim())) {
    directCandidates.push(input.url.trim());
  }
  if (normalizedDoi) {
    const doiUrl = `https://doi.org/${normalizedDoi}`;
    if (!directCandidates.includes(doiUrl)) {
      directCandidates.push(doiUrl);
    }
  }

  // Layer 1: Direct URL / DOI attempt
  for (const url of directCandidates) {
    const direct = await tryFetchAndExtract(url, 'direct_html');
    if (direct) {
      return {
        status: 'extracted',
        contentSource: direct.source,
        conclusionText: direct.conclusion,
        methodologyText: direct.methodology || undefined,
        resumeText: direct.resume || undefined,
        resolvedUrl: direct.resolvedUrl,
        note:
          direct.source === 'direct_pdf'
            ? 'Conclusão (e seções auxiliares) extraídas diretamente do PDF vinculado.'
            : 'Conclusão (e seções auxiliares) extraídas diretamente da página HTML do artigo.',
      };
    }
  }

  // Layer 2: OpenAlex Open-Access fallback
  const oaResult = await tryOpenAlexLookup(normalizedDoi, input.title);
  if (oaResult) {
    return {
      status: 'extracted',
      contentSource: 'openalex_oa',
      conclusionText: oaResult.conclusion,
      methodologyText: oaResult.methodology || undefined,
      resumeText: oaResult.resume || undefined,
      resolvedUrl: oaResult.resolvedUrl,
      note: 'Versão de acesso aberto localizada via OpenAlex e seções extraídas automaticamente.',
    };
  }

  // Layer 3: arXiv Preprint fallback
  const arxivResult = await tryArxivLookup(input.title);
  if (arxivResult) {
    return {
      status: 'extracted',
      contentSource: 'arxiv',
      conclusionText: arxivResult.conclusion,
      methodologyText: arxivResult.methodology || undefined,
      resumeText: arxivResult.resume || undefined,
      resolvedUrl: arxivResult.resolvedUrl,
      note: 'Preprint correspondente localizado no arXiv e seções extraídas automaticamente.',
    };
  }

  return {
    status: 'paywall',
    contentSource: 'none',
    conclusionText: '',
    note: 'Acesso restrito (paywall) na IEEE/ACM e nenhuma versão aberta encontrada no OpenAlex/arXiv. Envie o PDF local ou cole os trechos no painel deste artigo.',
  };
}
