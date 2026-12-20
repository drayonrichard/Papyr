import * as cheerio from 'cheerio';
import { convert as convertPdfToMarkdownCore, MAX_FILE_SIZE as PDF2MD_MAX_FILE_SIZE } from '@pdf2md/core';
import { convertPdfWithLocalDocling } from './doclingClient.ts';
import { postProcessScientificMarkdown } from './markdownPostProcess.ts';
import {
  injectGridlessTables,
  type NativeTextItem,
  type NativeVectorRect,
  type RebuiltTable,
} from './nativeTables.ts';
import { injectNativeFigures } from './nativeFigures.ts';
import { reconstructNativeMathOnPage } from './nativeMath.ts';
import {
  buildArxivHtmlUrl,
  convertArxivLaTeXmlToMarkdown,
  extractArxivId,
} from './arxivHtmlConverter.ts';
import {
  assertSafePublicUrl,
  buildDoiUrl,
  normalizeDoi,
  ssrfSafeFetch,
  type SsrfFetchResponse,
} from './ssrfGuard.ts';

export { assertSafePublicUrl };

let nativeTableRebuildEnabled = true;
let nativeMathRebuildEnabled = true;
/** Test hook: turns the gridless table rebuild off/on to compare against the plain @pdf2md/core output. */
export function __setNativeTableRebuildForTests(enabled: boolean): void {
  nativeTableRebuildEnabled = enabled;
}
/** Test hook: turns the 2D native math reconstructor off/on. */
export function __setNativeMathRebuildForTests(enabled: boolean): void {
  nativeMathRebuildEnabled = enabled;
}
import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import type {
  ContentSource,
  MarkdownSourceMode,
  PdfExtractionDiagnostics,
  PdfIntegrityStatus,
  PdfVisualPageReason,
  PdfVisualPageSignal,
} from '../src/types.ts';

import {
  extractHalDocumentInfo,
  isDirectPdfEndpointUrl,
  normalizeKnownOaPdfHref,
} from '../src/utils/oaUrlNormalizer.ts';

const FETCH_TIMEOUT_MS = 16000;
const FETCH_PDF_TIMEOUT_MS = 45000;
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024; // 80 MB (supports large ML/PDE/vision papers)
export const INLINE_PDF_BASE64_MAX_BYTES = 18 * 1024 * 1024; // 18 MB raw (~24 MB base64, safely under 32 MB HTTP/1.1 proxy limits)
const MAX_REDIRECTS = 5;

const SCHOLARLY_RETRY_USER_AGENT =
  'Papyr-AcademicClient/1.0 (Systematic Literature Review; +https://github.com/drayonrichard/Papyr)';
const BROWSER_RETRY_USER_AGENT =
  'Mozilla/5.0 (compatible; Papyr-AcademicBot/1.0; +https://github.com/drayonrichard/Papyr)';

async function safeFetchSingle(
  initialUrl: string,
  acceptHeader: string,
  customUserAgent?: string,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{ response: SsrfFetchResponse; finalUrl: string; buffer: Buffer; contentType: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: acceptHeader,
        'Accept-Language': 'en-US,en;q=0.9,pt-BR;q=0.8',
      };
      // Only send User-Agent when explicitly requested on retry
      if (customUserAgent) {
        headers['User-Agent'] = customUserAgent;
      }

      const response = await ssrfSafeFetch(safeUrl, {
        method: 'GET',
        signal: controller.signal,
        headers,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Redirecionamento sem destino (HTTP ${response.status}).`);
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > MAX_DOWNLOAD_BYTES) {
        const sizeMb = (Number(contentLengthHeader) / (1024 * 1024)).toFixed(1);
        throw new Error(`Arquivo excede o limite de 80 MB (${sizeMb} MB).`);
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
              throw new Error('Conteúdo excede o limite de 80 MB.');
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

function isPdfBuffer(buffer: Buffer): boolean {
  return buffer.byteLength >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

function shouldRetryWithUserAgent(
  res: { response: SsrfFetchResponse; buffer: Buffer; contentType: string },
  expectPdf: boolean
): boolean {
  const status = res.response.status;
  if (status === 401 || status === 403 || status === 406 || status === 429) {
    return true;
  }
  if (expectPdf && res.response.ok && !isPdfBuffer(res.buffer)) {
    // e.g. anti-bot HTML challenge returned instead of the expected PDF binary
    return res.contentType.includes('text/html') || res.buffer.byteLength === 0;
  }
  return false;
}

/**
 * Progressive SSRF-safe HTTP fetch:
 * 1. First attempt omits custom User-Agent (clean request — avoids browser anti-bot challenges like HAL Anubis).
 * 2. Only on failure (401/403/406/429, network error, or HTML challenge when expecting PDF) retries with
 *    a clean scholarly User-Agent, and then a browser-compatible User-Agent if still blocked.
 */
export async function safeFetch(
  initialUrl: string,
  acceptHeader = 'text/html,application/xhtml+xml,application/pdf,*/*;q=0.8',
  opts?: { expectPdf?: boolean }
): Promise<{ response: SsrfFetchResponse; finalUrl: string; buffer: Buffer; contentType: string }> {
  const expectPdf = Boolean(opts?.expectPdf || isDirectPdfEndpointUrl(initialUrl));
  const uaSequence: Array<string | undefined> = [
    undefined,
    SCHOLARLY_RETRY_USER_AGENT,
    BROWSER_RETRY_USER_AGENT,
  ];

  const timeoutMs = expectPdf ? FETCH_PDF_TIMEOUT_MS : FETCH_TIMEOUT_MS;
  let lastResult: { response: SsrfFetchResponse; finalUrl: string; buffer: Buffer; contentType: string } | null = null;
  let lastError: unknown = null;

  for (let i = 0; i < uaSequence.length; i++) {
    try {
      const result = await safeFetchSingle(initialUrl, acceptHeader, uaSequence[i], timeoutMs);
      lastResult = result;
      if (!shouldRetryWithUserAgent(result, expectPdf)) {
        return result;
      }
    } catch (err) {
      lastError = err;
      // Do not retry SSRF / size-limit security errors
      const msg = err instanceof Error ? err.message : '';
      const causeCode = (err as { cause?: { code?: string } } | null)?.cause?.code;
      if (
        causeCode === 'EADDRNOTAVAIL' ||
        msg.includes('privado') ||
        msg.includes('interno') ||
        msg.includes('Protocolo') ||
        msg.includes('Apenas URLs') ||
        msg.includes('não permitid') ||
        msg.includes('bloquead') ||
        msg.includes('URL inválida') ||
        msg.includes('excede o limite')
      ) {
        throw err;
      }
    }
  }

  if (lastResult) return lastResult;
  throw lastError instanceof Error ? lastError : new Error('Falha ao baixar recurso remoto.');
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
    if (/^Publication\s+date:\s+[A-Z][a-z]+\s+20\d{2}/i.test(line)) return false;
    return true;
  });

  return filteredLines
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isStructuralMarkdownBlockLine(trimmedLine: string): boolean {
  if (!trimmedLine) return false;
  return (
    /^#{1,6}\s+/.test(trimmedLine) ||
    /^(?:[-*•●▪◦]|\d{1,3}[\.\)]|\([a-z0-9]{1,3}\))\s+/i.test(trimmedLine) ||
    /^\|/.test(trimmedLine) ||
    /^(?:\$\$|```|>|<[A-Za-z/])/.test(trimmedLine)
  );
}

/**
 * Normalizes extracted section prose by:
 * 1. Stripping inline publisher contact/license footnotes (e.g. ACM page-1 bottom block).
 * 2. Repairing hyphenated words across single/double line breaks and spaced hyphens ("multi - step" -> "multi-step").
 * 3. Removing spurious spaces before punctuation ("( title , abstract ) ," -> "(title, abstract),").
 * 4. Reflowing artificial PDF column line wraps (\n and mid-sentence \n\n) into clean, compact paragraphs
 *    while preserving Markdown headings, lists, tables, and math/code blocks.
 */
// Aligned with the 15 MB Express JSON body ceiling so full monographs, surveys, and
// 300+ page technical reports are never truncated while keeping an explicit static bound.
const MAX_SECTION_CHARS = 15 * 1024 * 1024;
const MAX_SECTION_LINES = 500_000;

export function normalizeAcademicSectionText(rawSection: string): string {
  if (typeof rawSection !== 'string' || !rawSection) return '';

  const boundedSection = rawSection.slice(0, MAX_SECTION_CHARS);
  const cleaned = sanitizeAcademicText(boundedSection)
    // Remove inline ACM/IEEE page-1 author contact & license blocks embedded mid-section
    .replace(
      /\bAuthors['’]\s+Contact\s+Information:[\s\S]*?(?:Creative\s+Commons[^\n]*|owner\/author\(s\)\.|https?:\/\/doi\.org\/[^\s\n]+)/gi,
      ''
    )
    .replace(
      /\bPermission\s+to\s+make\s+digital\s+or\s+hard\s+copies[\s\S]*?https?:\/\/doi\.org\/[^\s\n]+/gi,
      ''
    )
    // Repair hyphenated line wraps even across blank lines ("trans-\n\nforming" -> "transforming")
    .replace(/([A-Za-zÀ-ÿ]{2,})\s*-\s*\n+\s*([a-zà-ÿ]{2,})/g, '$1$2')
    // Repair spaced intra-word hyphens ("multi - step" -> "multi-step")
    .replace(/\b([A-Za-zÀ-ÿ]{2,})[ \t]+-[ \t]+([a-zà-ÿ]{2,})\b/g, '$1-$2');

  const rawLines = cleaned.split('\n').slice(0, MAX_SECTION_LINES);
  const rawLineLimit = Math.min(rawLines.length, MAX_SECTION_LINES);

  // Precompute next non-empty trimmed line in O(N) to avoid quadratic scans over blank lines
  const nextNonEmptyByIndex = new Array<string>(rawLineLimit);
  let nextNonEmptySeen = '';
  for (let i = rawLineLimit - 1; i >= 0; i--) {
    nextNonEmptyByIndex[i] = nextNonEmptySeen;
    const t = rawLines[i].trim();
    if (t) nextNonEmptySeen = t;
  }

  // Pass 1: Filter out empty lines that artificially split a single wrapped sentence
  const compactLines: string[] = [];
  let inCodeOrMathFence = false;
  let lastNonEmptyLine = '';

  for (let i = 0; i < rawLineLimit; i++) {
    const trimmed = rawLines[i].trim();
    if (/^(?:```|\$\$)/.test(trimmed)) {
      inCodeOrMathFence = !inCodeOrMathFence;
      compactLines.push(trimmed);
      lastNonEmptyLine = trimmed;
      continue;
    }
    if (inCodeOrMathFence) {
      compactLines.push(rawLines[i]);
      if (trimmed) lastNonEmptyLine = trimmed;
      continue;
    }

    if (!trimmed) {
      const prevNonEmpty = lastNonEmptyLine;
      const nextNonEmpty = nextNonEmptyByIndex[i] || '';

      if (
        prevNonEmpty &&
        nextNonEmpty &&
        !isStructuralMarkdownBlockLine(prevNonEmpty) &&
        !isStructuralMarkdownBlockLine(nextNonEmpty)
      ) {
        const prevEndsMidSentence = !/[.!?:;”"')\]]$/.test(prevNonEmpty);
        const nextStartsMidSentence = /^[a-zà-ÿ,.;:)\]}]/.test(nextNonEmpty);
        if (prevEndsMidSentence || nextStartsMidSentence) {
          // Skip artificial blank line emitted between wrapped PDF column lines
          continue;
        }
      }

      if (compactLines.length > 0 && compactLines[compactLines.length - 1] !== '') {
        compactLines.push('');
      }
      continue;
    }

    // Normalize horizontal spacing and punctuation spacing on prose lines
    const normalizedLine = /^\|/.test(trimmed)
      ? trimmed
      : trimmed
          .replace(/[ \t]{2,}/g, ' ')
          .replace(/[ \t]+([,.;:!?)\]}])/g, '$1')
          .replace(/([(\[{])[ \t]+/g, '$1');

    compactLines.push(normalizedLine);
    lastNonEmptyLine = normalizedLine;
  }

  // Pass 2: Reflow consecutive wrapped prose lines into continuous paragraphs
  const reflowed: string[] = [];
  inCodeOrMathFence = false;
  const compactLimit = Math.min(compactLines.length, MAX_SECTION_LINES);

  for (let i = 0; i < compactLimit; i++) {
    const line = compactLines[i];
    if (/^(?:```|\$\$)/.test(line)) {
      inCodeOrMathFence = !inCodeOrMathFence;
      reflowed.push(line);
      continue;
    }
    if (inCodeOrMathFence) {
      reflowed.push(line);
      continue;
    }

    if (line === '') {
      if (reflowed.length > 0 && reflowed[reflowed.length - 1] !== '') {
        reflowed.push('');
      }
      continue;
    }

    if (reflowed.length === 0) {
      reflowed.push(line);
      continue;
    }

    const prev = reflowed[reflowed.length - 1];
    if (
      prev !== '' &&
      !isStructuralMarkdownBlockLine(prev) &&
      !isStructuralMarkdownBlockLine(line)
    ) {
      // Check if previous line looks like a short paragraph-ending line followed by a new capitalized sentence
      const isParagraphBreak =
        /[.!?:;”"']$/.test(prev) && prev.length < 62 && /^[A-ZÀ-Ý“"']/.test(line);
      if (isParagraphBreak) {
        reflowed.push('');
        reflowed.push(line);
      } else {
        reflowed[reflowed.length - 1] = `${prev} ${line}`.replace(/[ \t]{2,}/g, ' ');
      }
    } else {
      reflowed.push(line);
    }
  }

  return reflowed
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanWhitespace(text: string): string {
  return sanitizeAcademicText(text);
}

export type AcademicSectionCategory =
  | 'abstract'
  | 'introduction'
  | 'methodology'
  | 'results'
  | 'conclusion'
  | 'terminal'
  | 'other';

export interface ParsedMarkdownHeading {
  lineIndex: number;
  startOffset: number;
  endOffset: number;
  rawLine: string;
  hashCount: number;
  sectionNumber: string;
  topNumber: number | null;
  depth: number;
  coreTitle: string;
  category: AcademicSectionCategory;
}

export interface ExtractedAcademicSections {
  introductionText: string;
  methodologyText: string;
  resultsText: string;
  resumeText: string;
  conclusionText: string;
  matchedIntroductionHeading: boolean;
  matchedMethodologyHeading: boolean;
  matchedResultsHeading: boolean;
  matchedConclusionHeading: boolean;
  detectedHeadings: string[];
}

function isFalsePositiveHeadingLine(_rawLine: string, strippedText: string): boolean {
  const trimmed = strippedText.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 130) return true;

  // Reject prompt/template placeholders (e.g. "## { ABSTRACT }", "### Title : \"{ TITLE }\"")
  if (/[{}]/.test(trimmed) || /"\s*\{\s*[A-Z_]+\s*\}\s*"/i.test(trimmed)) {
    return true;
  }

  // Reject bibliography entries starting with a 4-digit publication year (e.g. "## 2023. Refining ChatGPT...")
  if (/^(?:19|20)\d{2}[\.\s,:;-]/.test(trimmed)) {
    return true;
  }

  // Reject figure/table/algorithm/listing captions so they stay inside their parent section
  if (
    /^(?:table|tab\.|figure|fig\.|tabela|figura|algorithm|algoritmo|listing|quadro)\s+[0-9A-Z]+[\.\s:-]/i.test(
      trimmed
    )
  ) {
    return true;
  }

  // Reject numbered footnotes accidentally promoted to headings
  // (e.g. "## 1 The “software crisis” term was coined in the 1968 NATO SE Conference [158]"
  //  or "## 3 It is the publicly available IDE developed by Microsoft")
  if (
    /^[0-9]{1,2}\s+[A-ZÀ-Ú“"']/.test(trimmed) &&
    (trimmed.length > 68 ||
      /\[\d+\]/.test(trimmed) ||
      /^[0-9]{1,2}\s+(?:it\s+is\b|the\s+[“"']|this\s+is\b|we\s+refer\b|see\s+http)/i.test(
        trimmed
      ) ||
      /\b(?:was\s+coined|developed\s+by|publicly\s+available|accessed\s+on)\b/i.test(trimmed))
  ) {
    return true;
  }

  // Reject lines with URLs
  if (/https?:\/\/|www\./i.test(trimmed)) {
    return true;
  }

  return false;
}

function classifyHeadingCategory(
  coreTitle: string,
  sectionNumber: string
): AcademicSectionCategory {
  const normalized = coreTitle
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const numNorm = sectionNumber.trim();

  // Appendix numbering like "A", "B", "A.1", "B.4"
  if (/^[A-Z](?:\.[0-9]+)+$/i.test(numNorm) && !/^[IVX]+$/i.test(numNorm)) {
    return 'terminal';
  }

  // Terminal sections: References, Bibliography, Appendices, Acknowledgments, Declarations
  if (
    /^(?:references|bibliography|works\s+cited|refer[êe]ncias(?:\s+bibliogr[áa]ficas)?|appendix|appendices|ap[êe]ndices?|supplementary\s+materials?|online\s+appendix|acknowledg(?:e)?ments?|agradecimentos|funding|data\s+availability|code\s+availability|ethics\s+statement|conflict\s+of\s+interest|competing\s+interests|author\s+contributions?|biographies)(?:\b|\s*[:—–.-])/i.test(
      normalized
    )
  ) {
    return 'terminal';
  }

  // Abstract / Executive Summary
  if (
    /^(?:abstract|resumo(?:\s+executivo)?|executive\s+summary|paper\s+summary)(?:\b|\s*[:—–.-])/i.test(
      normalized
    )
  ) {
    return 'abstract';
  }

  // Conclusion (must allow colons/subtitles like "Conclusion: What Is Next?", "Conclusions and Future Work")
  if (
    /^(?:conclusions?(?:\s+(?:and|&)\s+(?:future\s+(?:work|directions?|research|perspectives?)|discussion|limitations?|outlook|roadmap|implications?|recommendations?))?|concluding\s+remarks?|final\s+remarks?|summary\s+(?:and|&)\s+(?:conclusions?|future\s+work|outlook)|discussion\s+(?:and|&)\s+conclusions?|conclus(?:ão|ões)(?:\s+e\s+trabalhos?\s+futuros?)?|considera[çc][õo]es\s+finais)(?:\b|\s*[:—–.-])/i.test(
      normalized
    )
  ) {
    return 'conclusion';
  }

  // Introduction
  if (
    /^(?:introduction|introdu[çc][ãa]o|background\s+(?:and|&)\s+motivation|motivation\s+(?:and|&)\s+objectives?|problem\s+statement|context\s+(?:and|&)\s+motivation)(?:\b|\s*[:—–.-])/i.test(
      normalized
    )
  ) {
    return 'introduction';
  }

  // Methodology / Study Design / Experimental Setup
  if (
    /^(?:(?:research\s+|study\s+|evaluation\s+|experimental\s+|empirical\s+|proposed\s+|our\s+|systematic\s+)?(?:methodolog(?:y|ies)|methods?|research\s+design|study\s+design|experimental\s+setup|experimental\s+design|empirical\s+study(?:\s+design)?|materials?\s+(?:and|&)\s+methods?|approach|proposed\s+framework|research\s+protocol|review\s+protocol|metodologia|m[eé]todos?(?:\s+de\s+pesquisa)?|procedimentos?\s+metodol[oó]gicos?))(?:\b|\s*[:—–.-])/i.test(
      normalized
    )
  ) {
    return 'methodology';
  }

  // Results / Findings / Evaluation / Discussion / Roadmap
  if (
    /^(?:(?:experimental\s+|empirical\s+|evaluation\s+|study\s+|main\s+|quantitative\s+|qualitative\s+|preliminary\s+)?(?:results?(?:\s+(?:and|&)\s+(?:analysis|discussion|findings|evaluation))?|(?:key\s+|empirical\s+|main\s+)?findings|evaluation(?:\s+results)?|empirical\s+evaluation|experiments?(?:\s+(?:and|&)\s+results)?|case\s+stud(?:y|ies)(?:\s+results)?|data\s+analysis|discussion(?:\s+(?:and|&)\s+(?:results|implications|threats|future\s+work))?|(?:a\s+)?research\s+roadmap|resultados(?:\s+e\s+discuss[ãa]o)?|discuss[ãa]o|avalia[çc][ãa]o(?:\s+emp[íi]rica)?))(?:\b|\s*[:—–.-])/i.test(
      normalized
    )
  ) {
    return 'results';
  }

  return 'other';
}

export function parseMarkdownStructuralHeadings(rawText: string): ParsedMarkdownHeading[] {
  const lines = rawText.split('\n');
  const headings: ParsedMarkdownHeading[] = [];
  let offset = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1; // +1 for '\n'

    const trimmedLine = line.trim();
    if (!trimmedLine) continue;

    // 1. Check explicit Markdown heading (# .. ######)
    const mdMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(trimmedLine);
    let hashCount = 0;
    let candidateText = '';

    if (mdMatch) {
      hashCount = mdMatch[1].length;
      candidateText = mdMatch[2].replace(/\*+/g, '').trim();
    } else {
      // 2. Also support standalone plain-text academic headings (e.g. "6. Conclusion: What Is Next?" or "REFERENCES")
      const prevBlank = i === 0 || lines[i - 1].trim().length === 0;
      if (prevBlank && trimmedLine.length <= 100 && !/[.;]$/.test(trimmedLine)) {
        const plainMatch =
          /^(?:(section\s+[0-9IVX]+|(?:[IVX]{1,4}|[1-9][0-9]?(?:\.[0-9]+)*|[A-Z](?:\.[0-9]+)+))\s*[\.\):-]?\s+([A-ZÀ-Ú].+)|(Abstract|Introduction|Related\s+Work|Background|Methodology|Methods|Research\s+Design|Experimental\s+Setup|Results(?:\s+and\s+Discussion)?|Findings|Evaluation|Discussion|Conclusion(?:s)?(?:\s*:.*|\s+and\s+Future\s+Work)?|Concluding\s+Remarks|References|Bibliography|Appendix(?:\s+[A-Z0-9]+)?|Appendices|Resumo|Introdu[çc][ãa]o|Metodologia|Resultados|Discuss[ãa]o|Conclus(?:ão|ões)|Refer[êe]ncias))$/i.exec(
            trimmedLine.replace(/^\*+|\*+$/g, '').trim()
          );
        if (plainMatch) {
          candidateText = trimmedLine.replace(/^\*+|\*+$/g, '').trim();
        }
      }
    }

    if (!candidateText) continue;
    if (isFalsePositiveHeadingLine(trimmedLine, candidateText)) continue;

    // Extract optional section number prefix: e.g. "6   Conclusion: What Is Next?", "IV. Methodology", "5.2.1 Algorithmic Bias", "B.4 Prompts..."
    let sectionNumber = '';
    let coreTitle = candidateText;

    const numMatch =
      /^(?:section\s+)?((?:[IVX]{1,4}|[1-9][0-9]?(?:\.[0-9]+)*|[A-Z](?:\.[0-9]+)+))\s*(?:[\.\):-]|\s{1,})\s*(.+)$/i.exec(
        candidateText
      );
    if (numMatch) {
      const potentialNum = numMatch[1];
      const potentialRest = numMatch[2].trim();
      // Ensure single capital letter like "A Research Roadmap" is NOT treated as Appendix A unless followed by "." or digit
      const isArticleWordA =
        /^[AI]$/i.test(potentialNum) &&
        !/^[\.\):-]/.test(candidateText.slice(potentialNum.length).trim());
      if (!isArticleWordA && potentialRest.length >= 2) {
        sectionNumber = potentialNum;
        coreTitle = potentialRest;
      }
    }

    // Also handle "Appendix A: ..." or "Appendix B.4 ..."
    if (/^appendix\s+[A-Z0-9]/i.test(coreTitle)) {
      sectionNumber = coreTitle.split(/\s+/)[1] || 'Appendix';
    }

    const category = classifyHeadingCategory(coreTitle, sectionNumber);

    // If it was an unhashed plain line and classified as 'other' without clear top-level numbering, skip to avoid prose lines
    if (hashCount === 0 && category === 'other' && !/^[0-9]{1,2}$|^[IVX]{1,4}$/.test(sectionNumber)) {
      continue;
    }

    // Determine structural hierarchy depth (1 = main section, 2 = subsection X.Y, 3 = X.Y.Z)
    let depth = 1;
    let topNumber: number | null = null;
    if (sectionNumber) {
      if (/^[0-9]+(?:\.[0-9]+)*$/.test(sectionNumber)) {
        const parts = sectionNumber.split('.');
        depth = parts.length;
        topNumber = Number(parts[0]);
      } else if (/^[IVX]{1,4}$/i.test(sectionNumber)) {
        depth = 1;
      } else if (/^[A-Z](?:\.[0-9]+)+$/i.test(sectionNumber)) {
        depth = 1; // Appendix headings act as top-level terminal boundaries
      }
    } else if (hashCount > 0) {
      // Unnumbered markdown heading: # or ## is top-level (depth 1), ### is depth 2, #### is depth 3
      depth = hashCount <= 2 ? 1 : hashCount - 1;
    }

    headings.push({
      lineIndex: i,
      startOffset: lineStart,
      endOffset: lineEnd,
      rawLine: trimmedLine,
      hashCount,
      sectionNumber,
      topNumber,
      depth,
      coreTitle,
      category,
    });
  }

  return headings;
}

/**
 * Structural Markdown (.md) section parser.
 * Extracts Introduction, Methodology, Results, Resume, and Conclusion strictly bounded by
 * structural headings and terminating before References / Bibliography / Appendices.
 * Never slices raw document tails or appendices when a Conclusion section is absent.
 */
export function extractSectionsFromMarkdown(rawMarkdownOrText: string): ExtractedAcademicSections {
  const text = cleanWhitespace(rawMarkdownOrText);
  if (!text || text.length < 60) {
    return {
      introductionText: '',
      methodologyText: '',
      resultsText: '',
      resumeText: '',
      conclusionText: '',
      matchedIntroductionHeading: false,
      matchedMethodologyHeading: false,
      matchedResultsHeading: false,
      matchedConclusionHeading: false,
      detectedHeadings: [],
    };
  }

  const headings = parseMarkdownStructuralHeadings(text);
  const detectedHeadings = headings.map((h) => h.rawLine);

  // Locate the first terminal boundary (References / Bibliography / Appendix) after the opening 15% of the document
  const firstTerminal = headings.find(
    (h) => h.category === 'terminal' && h.startOffset > text.length * 0.15
  );
  const hardBodyEndOffset = firstTerminal ? firstTerminal.startOffset : text.length;

  const extractSectionByHeadingIndex = (idx: number, maxChars: number): string => {
    const startH = headings[idx];
    let endOffset = hardBodyEndOffset;

    for (let j = idx + 1; j < headings.length; j++) {
      const nextH = headings[j];
      if (nextH.startOffset <= startH.startOffset) continue;

      // Always stop at any terminal section (References, Appendix, etc.)
      if (nextH.category === 'terminal') {
        endOffset = Math.min(endOffset, nextH.startOffset);
        break;
      }

      // Stop if next heading is at the same or higher structural level (e.g. depth 1 -> depth 1)
      if (nextH.depth <= startH.depth) {
        endOffset = Math.min(endOffset, nextH.startOffset);
        break;
      }

      // Also stop if top-level section number increments (e.g. 5.3 -> 6)
      if (
        startH.topNumber !== null &&
        nextH.topNumber !== null &&
        nextH.topNumber > startH.topNumber
      ) {
        endOffset = Math.min(endOffset, nextH.startOffset);
        break;
      }

      // Stop if a subsequent heading explicitly transitions to a later canonical category
      if (
        startH.category !== nextH.category &&
        nextH.category !== 'other' &&
        nextH.depth <= startH.depth + 1
      ) {
        endOffset = Math.min(endOffset, nextH.startOffset);
        break;
      }
    }

    if (endOffset <= startH.startOffset) return '';
    const bodyOnly = text.slice(startH.endOffset, endOffset).trim();
    if (bodyOnly.length < 60) return ''; // Skip Table-of-Contents entries with no prose body
    const normalizedSection = normalizeAcademicSectionText(text.slice(startH.startOffset, endOffset));
    return maxChars > 0 ? normalizedSection.slice(0, maxChars) : normalizedSection;
  };

  const findBestSection = (
    targetCategory: AcademicSectionCategory,
    preferLast: boolean,
    maxChars = 0
  ): { content: string; matched: boolean } => {
    const candidates: number[] = [];
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      if (h.startOffset >= hardBodyEndOffset) break;
      if (h.category === targetCategory) {
        candidates.push(i);
      }
    }

    if (candidates.length === 0) {
      return { content: '', matched: false };
    }

    const ordered = preferLast ? [...candidates].reverse() : candidates;
    for (const idx of ordered) {
      const extracted = extractSectionByHeadingIndex(idx, maxChars);
      if (extracted.length >= 100) {
        return { content: extracted, matched: true };
      }
    }

    return { content: '', matched: false };
  };

  // Extract complete sections without arbitrary 6.5k / 7.5k character truncation
  const introRes = findBestSection('introduction', false);
  const methodRes = findBestSection('methodology', false);
  const resultsRes = findBestSection('results', false);
  const conclusionRes = findBestSection('conclusion', true);
  const abstractRes = findBestSection('abstract', false);

  let resumeText = abstractRes.content;
  if (!resumeText) {
    if (introRes.content) {
      resumeText = introRes.content;
    } else {
      const preBodySlice = text.slice(0, Math.min(hardBodyEndOffset, 8000));
      resumeText = normalizeAcademicSectionText(preBodySlice);
    }
  }

  return {
    introductionText: introRes.content,
    methodologyText: methodRes.content,
    resultsText: resultsRes.content,
    resumeText,
    conclusionText: conclusionRes.content,
    matchedIntroductionHeading: introRes.matched,
    matchedMethodologyHeading: methodRes.matched,
    matchedResultsHeading: resultsRes.matched,
    matchedConclusionHeading: conclusionRes.matched,
    detectedHeadings,
  };
}

export function extractConclusionFromPlainText(rawText: string): {
  conclusion: string;
  matchedHeading: boolean;
} {
  const res = extractSectionsFromMarkdown(rawText);
  return {
    conclusion: res.conclusionText,
    matchedHeading: res.matchedConclusionHeading,
  };
}

export function extractMethodologyFromPlainText(rawText: string): {
  methodology: string;
  matchedHeading: boolean;
} {
  const res = extractSectionsFromMarkdown(rawText);
  return {
    methodology: res.methodologyText,
    matchedHeading: res.matchedMethodologyHeading,
  };
}

export function extractResumeFromPlainText(rawText: string): {
  resume: string;
  matchedHeading: boolean;
} {
  const res = extractSectionsFromMarkdown(rawText);
  return {
    resume: res.resumeText,
    matchedHeading: Boolean(res.resumeText),
  };
}

export function extractIntroductionFromPlainText(rawText: string): {
  introduction: string;
  matchedHeading: boolean;
} {
  const res = extractSectionsFromMarkdown(rawText);
  return {
    introduction: res.introductionText,
    matchedHeading: res.matchedIntroductionHeading,
  };
}

export function extractResultsFromPlainText(rawText: string): {
  results: string;
  matchedHeading: boolean;
} {
  const res = extractSectionsFromMarkdown(rawText);
  return {
    results: res.resultsText,
    matchedHeading: res.matchedResultsHeading,
  };
}

export function extractPaperMetadataFromPlainText(rawText: string): {
  inferredTitle: string;
  inferredAbstract: string;
  inferredDoi: string;
} {
  const text = cleanWhitespace(rawText);
  const head = text.slice(0, 4500);

  // Extract DOI if present in header/footer
  const doiMatch = head.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
  const inferredDoi = doiMatch?.[1]?.replace(/[.,;)\]]+$/, '') || '';

  // Extract Abstract block
  let inferredAbstract = '';
  const absMatch =
    /(?:^|\n)\s*abstract\s*[:\.\-\n]\s*([\s\S]{80,2600}?)(?=\n\s*(?:(?:[IVX]{1,4}|1)\s*[\.\):-]?\s*introduction|keywords|index\s+terms|ccs\s+concepts|1\s+introduction)\b)/i.exec(
      head
    );
  if (absMatch?.[1]) {
    inferredAbstract = cleanWhitespace(absMatch[1]).slice(0, 2400);
  }

  // Infer Title from the first meaningful non-header lines before Abstract/Authors
  const lines = head
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 8 && !/^https?:\/\//i.test(l) && !/^doi:/i.test(l) && !/^\d+$/.test(l));
  const titleLines: string[] = [];
  for (const line of lines.slice(0, 5)) {
    if (/^(abstract|keywords|ccs concepts|proceedings|acm|ieee|arxiv)/i.test(line)) break;
    if (line.includes('@') || /\b(university|institute|department|laboratory)\b/i.test(line)) break;
    titleLines.push(line);
    if (titleLines.join(' ').length > 110 || titleLines.length >= 2) break;
  }
  const inferredTitle = titleLines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 220);

  return { inferredTitle, inferredAbstract, inferredDoi };
}

export function extractConclusionFromHtml(html: string): {
  conclusion: string;
  methodology: string;
  introduction: string;
  results: string;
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
  const introductionPattern =
    /^(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?(introduction|introdu[çc][ãa]o|motivation|objectives?)/i;
  const resultsPattern =
    /^(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?((?:experimental\s+|empirical\s+|evaluation\s+)?results?(?:\s+and\s+discussion)?|findings|evaluation|data\s+analysis|resultados)/i;
  const resumePattern =
    /^(?:(?:[IVX]{1,4}|[0-9]{1,2}(?:\.[0-9]+)?)\s*[\.\):-]?\s+)?(resumo(?:\s+executivo)?|executive\s+summary|overview|summary(?:\s+of\s+(?:findings|contributions))?|introduction|introdu[çc][ãa]o)/i;

  let conclusion = extractHtmlSectionByPattern(conclusionPattern, 7000);
  let methodology = extractHtmlSectionByPattern(methodologyPattern, 7500);
  let introduction = extractHtmlSectionByPattern(introductionPattern, 6500);
  let results = extractHtmlSectionByPattern(resultsPattern, 7500);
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
    if (introduction.length < 140) {
      const plainIntro = extractIntroductionFromPlainText(bodyText);
      if (plainIntro.matchedHeading && plainIntro.introduction.length >= 140) {
        introduction = plainIntro.introduction;
      }
    }
    if (results.length < 140) {
      const plainRes = extractResultsFromPlainText(bodyText);
      if (plainRes.matchedHeading && plainRes.results.length >= 140) {
        results = plainRes.results;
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
    return { conclusion, methodology, introduction, results, resume, isLikelyPaywall: false };
  }

  return {
    conclusion: '',
    methodology: hasPaywallSignal ? '' : methodology,
    introduction: hasPaywallSignal ? '' : introduction,
    results: hasPaywallSignal ? '' : results,
    resume: hasPaywallSignal ? '' : resume,
    isLikelyPaywall: hasPaywallSignal || bodyText.length < 3500,
  };
}

export function computeMarkdownStructureStats(markdown: string): {
  headingCount: number;
  tableRowCount: number;
  formulaCount: number;
} {
  const headingCount = (markdown.match(/^#{1,6}\s+\S/gm) || []).length;
  const tableRowCount = (markdown.match(/^\|.+\|\s*$/gm) || []).filter(
    (line) => !/^\|[\s:-]+(?:\|[\s:-]+)+\|\s*$/.test(line)
  ).length;
  const blockFormulas = (markdown.match(/\$\$[\s\S]+?\$\$/g) || []).length;
  const strippedBlocks = markdown.replace(/\$\$[\s\S]+?\$\$/g, '');
  const inlineFormulas = (strippedBlocks.match(/(?<!\\)\$(?!\s)([^$\n]{1,160}?)(?<!\s)\$/g) || []).length;
  return {
    headingCount,
    tableRowCount,
    formulaCount: blockFormulas + inlineFormulas,
  };
}

function stripMarkdownSyntaxForParity(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\(#papyr-figure:[^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)]+\)/g, '$1')
    .replace(/\\(?:begin|end)\{[a-zA-Z*]+\}/g, ' ')
    .replace(/\\(?:mathcal|mathbb|mathbf|hat|tilde|bar|vec|dot|qquad|quad|text)\b/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\|[\s:-]+(?:\|[\s:-]+)+\|\s*$/gm, '')
    .replace(/^```[^\n]*$/gm, '');
}

const STANDALONE_A_WORDS = new Set([
  'STUDY', 'SURVEY', 'REVIEW', 'SYSTEMATIC', 'NEW', 'NOVEL', 'FRAMEWORK', 'METHOD',
  'MODEL', 'COMPARATIVE', 'COMPREHENSIVE', 'DEEP', 'LARGE', 'EMPIRICAL', 'UNIFIED',
  'BENCHMARK', 'CASE', 'META', 'THE', 'IN', 'OF', 'FOR', 'TO', 'ON', 'AND',
]);

/**
 * Repairs IEEE/LaTeX fake Small-Caps splits emitted by `@pdf2md/core` (e.g.
 * "D ATA S OURCES C ONSULTED IN THE I NTEGRATIVE R EVIEW" -> "DATA SOURCES CONSULTED IN THE INTEGRATIVE REVIEW",
 * "J AN. 2024 – A PR. 2026" -> "JAN. 2024 – APR. 2026").
 */
export function repairSplitSmallCaps(text: string): string {
  if (!text) return text;
  return text
    .split('\n')
    .map((line) => {
      const splitMatches = line.match(/(?<![A-Za-zÀ-ÿ])([A-Z]) ([A-Z]{2,}\.?)\b/g);
      if (!splitMatches || splitMatches.length < 2) return line;
      return line.replace(
        /(?<![A-Za-zÀ-ÿ])([A-Z]) ([A-Z]{2,}\.?)(?=$|[\s,.;:)\]}–-])/g,
        (full, initial: string, rest: string) => {
          const cleanRest = rest.replace(/\.$/, '');
          if (initial === 'A' && !rest.endsWith('.') && STANDALONE_A_WORDS.has(cleanRest)) {
            return full;
          }
          return `${initial}${rest}`;
        }
      );
    })
    .join('\n');
}

/**
 * Strips 100% of Markdown hyperlinks (`[text](url)`, `[text](#anchor)`, `<https://...>`,
 * reference links `[text][id]`) while preserving readable plain text, citations (`[1]`, `[67, 103]`),
 * and Markdown images (`![alt](src)`).
 */
export function stripAllMarkdownLinks(markdown: string): {
  markdown: string;
  removedCount: number;
} {
  let removedCount = 0;

  /**
   * Balanced-bracket Markdown link unwrapper.
   * Handles nested academic citations inside link labels such as:
   *   [automated patching [67, 103], and](https://openai.com/sora)
   *   [[7] OpenAI. Sora. Retrieved from [https://openai.com/sora](https://openai.com/sora)](https://arxiv.org/...)
   * and converts EVERY `[label](target)` (any protocol, relative path, or #anchor) into plain `label`.
   */
  const unwrapLinksRec = (input: string): string => {
    let out = '';
    let i = 0;
    const n = input.length;

    while (i < n) {
      // Preserve Markdown images ![alt](src) untouched
      if (input[i] === '!' && input[i + 1] === '[') {
        out += '![';
        i += 2;
        continue;
      }

      if (input[i] === '[') {
        // Scan forward for matching balanced ']' within the same paragraph (no double newline)
        let depth = 1;
        let j = i + 1;
        let foundClose = -1;
        while (j < n) {
          if (input[j] === '\n' && input[j + 1] === '\n') {
            break;
          }
          if (input[j] === '[') {
            depth++;
          } else if (input[j] === ']') {
            depth--;
            if (depth === 0) {
              foundClose = j;
              break;
            }
          }
          j++;
        }

        if (foundClose !== -1 && input[foundClose + 1] === '(') {
          // Parse balanced '(target ...)'
          let pDepth = 1;
          let k = foundClose + 2;
          let foundParenClose = -1;
          while (k < n) {
            if (input[k] === '\n') break;
            if (input[k] === '(') {
              pDepth++;
            } else if (input[k] === ')') {
              pDepth--;
              if (pDepth === 0) {
                foundParenClose = k;
                break;
              }
            }
            k++;
          }

          if (foundParenClose !== -1) {
            const rawAnchor = input.slice(i + 1, foundClose);
            const rawTarget = input.slice(foundClose + 2, foundParenClose).trim();
            const targetToken = rawTarget.split(/\s+/)[0] || '';
            const looksLikeLinkTarget =
              /^(?:https?:\/\/|mailto:|ftp:\/\/|www\.|#|\/|\.\.?\/)/i.test(targetToken) ||
              /\.(?:pdf|html?|php|aspx?|org|com|edu|gov|io|ai|net)\b/i.test(targetToken);

            if (looksLikeLinkTarget) {
              const sanitizedAnchor = unwrapLinksRec(rawAnchor);
              removedCount++;
              out += sanitizedAnchor;
              i = foundParenClose + 1;
              continue;
            }
          }
        }
      }

      out += input[i];
      i++;
    }

    return out;
  };

  // 1. Unwrap all inline [label](target) links (including nested citation brackets)
  let result = unwrapLinksRec(markdown);

  // 2. Unwrap Markdown angle-bracket autolinks <https://...> / <mailto:...> -> plain text
  result = result.replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/gi, (_m, inner: string) => {
    removedCount++;
    return inner.replace(/^mailto:/i, '');
  });

  // 3. Remove reference-style link definitions ("[ref]: https://...") and unwrap "[text][ref]"
  const refIds = new Set<string>();
  result = result.replace(
    /^[ \t]{0,3}\[([^\]]+)\]:[ \t]+(?:<)?(?:https?:\/\/|mailto:|#)[^\s>]+(?:>)?(?:[ \t]+["'(][^"'\n)]*["')])?[ \t]*$/gim,
    (_m, id: string) => {
      refIds.add(id.trim().toLowerCase());
      removedCount++;
      return '';
    }
  );
  if (refIds.size > 0) {
    result = result.replace(/(?<!!)\[([^\]]+)\]\[([^\]]*)\]/g, (full, label: string, refId: string) => {
      const key = (refId || label).trim().toLowerCase();
      if (refIds.has(key)) {
        removedCount++;
        return label;
      }
      return full;
    });
  }

  return { markdown: result, removedCount };
}

/** Backwards-compatible alias that removes 100% of Markdown hyperlinks keeping clean plain text. */
export const sanitizeMisalignedMarkdownLinks = stripAllMarkdownLinks;

/**
 * Normalizes LaTeX math delimiters emitted by LLMs (`\(...\)` -> `$...$`, `\[...\]` -> `$$...$$`)
 * outside fenced code blocks so KaTeX renders every inline and display equation reliably.
 */
export function normalizeLatexDelimiters(markdown: string): string {
  const segments = markdown.split(/(```[\s\S]*?```)/g);
  return segments
    .map((seg, idx) => {
      // Keep fenced code blocks untouched
      if (idx % 2 === 1) return seg;
      return seg
        // Display math \[ ... \] -> $$\n...\n$$
        .replace(/\\\[([\s\S]*?)\\\]/g, (_m, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
        // Inline math \( ... \) -> $...$
        .replace(/\\\(([^\n]*?)\\\)/g, (_m, expr: string) => `$${expr.trim()}$`);
    })
    .join('');
}

function cleanConvertedMarkdown(rawMd: string): {
  markdown: string;
  removedSpuriousLinksCount: number;
} {
  const { markdown: sanitized, removedCount } = stripAllMarkdownLinks(rawMd);
  const cleaned = sanitized
    .replace(/\x00/g, '')
    .replace(/\r\n/g, '\n')
    // Repair soft hyphenation across line breaks outside table rows
    .replace(/([A-Za-zÀ-ÿ]{3,})-\n([a-zà-ÿ]{2,})/g, '$1$2')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  return { markdown: cleaned, removedSpuriousLinksCount: removedCount };
}

export function assemblePageMarkdowns(pageMarkdowns: string[]): string {
  return pageMarkdowns
    .map((p) => String(p || '').trim())
    .filter((p) => p.length > 0)
    .join('\n\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

function formatPlainTextAsStructuredMarkdown(pageTexts: string[]): {
  markdown: string;
  pageMarkdowns: string[];
} {
  const formatSinglePage = (pageRaw: string): string => {
    const cleanedPage = pageRaw.replace(/\x00/g, '').replace(/\r\n/g, '\n').trimEnd();
    const lines = cleanedPage.split('\n');
    const out: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed) {
        out.push('');
        continue;
      }

      // Normalize common bullet markers to Markdown unordered lists without losing content
      if (/^[•●▪▫◦▸►]\s+/.test(trimmed)) {
        out.push(`- ${trimmed.replace(/^[•●▪▫◦▸►]\s+/, '')}`);
        continue;
      }

      // Promote numbered academic section headers (e.g., "1. Introdução", "2.1 Metodologia", "3 Results")
      const numberedMatch = trimmed.match(/^(\d+(?:\.\d+){0,2})\.?\s+([A-ZÀ-Ÿ][^\n]{2,110})$/);
      if (
        numberedMatch &&
        !/[.;]$/.test(trimmed) &&
        trimmed.split(/\s+/).length <= 14
      ) {
        const depth = numberedMatch[1].split('.').length;
        const prefix = depth === 1 ? '##' : depth === 2 ? '###' : '####';
        out.push(`${prefix} ${trimmed}`);
        continue;
      }

      // Promote canonical standalone academic section headers (PT/EN)
      if (
        trimmed.length <= 80 &&
        !/[.;]$/.test(trimmed) &&
        /^(?:Abstract|Resumo|Introduction|Introdução|Background|Related Work|Trabalhos Relacionados|Methodology|Methods|Metodologia|Método|Results|Resultados|Evaluation|Avaliação|Discussion|Discussão|Limitations|Threats to Validity|Ameaças à Validade|Conclusion|Conclusions|Conclusão|Conclusões|Future Work|Trabalhos Futuros|References|Referências|Referências Bibliográficas|Appendix|Apêndice|Acknowledgments|Agradecimentos)\b/i.test(
          trimmed
        ) &&
        trimmed.split(/\s+/).length <= 8
      ) {
        out.push(`## ${trimmed}`);
        continue;
      }

      out.push(rawLine);
    }

    return cleanConvertedMarkdown(out.join('\n')).markdown;
  };

  const pageMarkdowns = pageTexts.map(formatSinglePage);
  return {
    markdown: assemblePageMarkdowns(pageMarkdowns),
    pageMarkdowns,
  };
}

/**
 * Slices strictly the requested 1-indexed page numbers from a PDF buffer into a compact mini-PDF.
 * Used to send ONLY visual/table/formula/corrupted pages to Gemini Multimodal (zero prose waste).
 */
export async function slicePdfPages(buffer: Buffer, pageNumbers: number[]): Promise<{
  pdfBuffer: Buffer;
  includedPages: number[];
}> {
  const sourceDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const totalPages = sourceDoc.getPageCount();
  const uniqueValid = Array.from(
    new Set(
      pageNumbers
        .map((n) => Math.floor(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= totalPages)
    )
  ).sort((a, b) => a - b);

  if (uniqueValid.length === 0) {
    throw new Error('Nenhuma página válida selecionada para recorte do PDF.');
  }

  const slicedDoc = await PDFDocument.create();
  const copiedPages = await slicedDoc.copyPages(
    sourceDoc,
    uniqueValid.map((p) => p - 1)
  );
  for (const page of copiedPages) {
    slicedDoc.addPage(page);
  }
  const bytes = await slicedDoc.save();
  return {
    pdfBuffer: Buffer.from(bytes),
    includedPages: uniqueValid,
  };
}

function isLikelyReferencesOnlyPage(pageText: string): boolean {
  const citationMatches = pageText.match(/(?:^|\n)\s*(?:\[\d{1,3}\]|\d{1,3}\.\s+[A-Z])/g) || [];
  const yearMatches = pageText.match(/\b(?:19|20)\d{2}\b/g) || [];
  const hasFigureOrTableCaption =
    /\b(?:Fig(?:ure|\.)|Figura|Table|Tabela|Algorithm|Algoritmo)\s*[IVX\d]+\s*[:.—-]/i.test(
      pageText
    );
  if (hasFigureOrTableCaption) return false;
  return citationMatches.length >= 6 || (citationMatches.length >= 4 && yearMatches.length >= 10);
}

const PDF_MATH_FONT_REGEX =
  /(?:cmmi|cmsy|cmex|msam|msbm|stix|xits|math|symbol|cambriamath|mtex|mtsy|euclid|eusm|eufm|txsy|txmi|pxsy|pxmi|wasy|stmary|rsfs|dsrom|bbold|lasy|lmmath|asana)/i;

function detectVisualReasonsForPage(input: {
  pageNumber: number;
  pageText: string;
  pageNonWsChars: number;
  imageOpsCount: number;
  constructPathCount: number;
  formXObjectCount: number;
  hasMathFont?: boolean;
}): PdfVisualPageSignal | null {
  const {
    pageNumber,
    pageText,
    pageNonWsChars,
    imageOpsCount,
    constructPathCount,
    formXObjectCount,
    hasMathFont,
  } = input;

  const reasons: PdfVisualPageReason[] = [];

  // 1. Corrupted font encoding (ACM/IEEE PUA glyphs or replacement chars)
  const corruptedCount = (pageText.match(/[\uE000-\uF8FF\uFFFD]/g) || []).length;
  const corruptedPct = pageNonWsChars > 0 ? (corruptedCount / pageNonWsChars) * 100 : 0;
  if (corruptedPct >= 1.5 && corruptedCount >= 10) {
    reasons.push('corrupted');
  }

  // 2. Scanned or empty page
  if (pageNonWsChars < 40 && (imageOpsCount >= 1 || pageNonWsChars === 0)) {
    reasons.push('scanned');
  }

  // Never waste AI tokens on bibliography-only pages unless corrupted/scanned
  const refsOnly = isLikelyReferencesOnlyPage(pageText);
  if (refsOnly && reasons.length === 0) {
    return null;
  }

  // 3. Figures, charts, diagrams, or embedded raster/vector graphics (broadened to never miss figures)
  const hasFigureCaption =
    /\b(?:Fig(?:ure|s)?\.?|Figura|Chart|Gr[áa]fico|Diagram|Diagrama|Plot|Algorithm|Algoritmo)\s*[IVX\d]+(?:\s*[:.—\-)a-z]|(?:\s|$))/i.test(
      pageText
    );
  const hasMeaningfulGraphic =
    (hasFigureCaption && (imageOpsCount >= 1 || constructPathCount >= 8 || formXObjectCount >= 1)) ||
    (!refsOnly && pageNumber > 1 && imageOpsCount >= 1) ||
    (!refsOnly && pageNumber === 1 && imageOpsCount >= 2) ||
    (!refsOnly && (constructPathCount >= 45 || formXObjectCount >= 3));
  if (hasMeaningfulGraphic) {
    reasons.push('figure');
  }

  // 4. Complex academic tables / dense numeric data grids
  const hasTableCaption =
    /\b(?:Table|Tabela|Tab\.)\s*[IVX\d]+(?:\s*[:.—\-)]|(?:\s+[A-Z]))/i.test(pageText);
  const numericDenseLines = pageText
    .split('\n')
    .filter((line) => (line.match(/\b\d+(?:[.,]\d+)?%?\b/g) || []).length >= 4 && line.trim().length <= 160)
    .length;
  if (hasTableCaption || (!refsOnly && numericDenseLines >= 5)) {
    reasons.push('table');
  }

  // 5. Mathematical formulas, calculations, and equations (comprehensive: EVERY formula page is flagged)
  const mathOpMatches =
    pageText.match(
      /[∑∫∬∭∮∂√∛≈≠≤≥±×÷∞∈∉∀∃∇∏⊂⊃⊆⊇∪∩⇒⇔→←↔∝⊕⊗⊥∥∠λθαβγδεζηθικμνξπρστφχψωΔΣΩΦΨΛΓΠΘΞ]/g
    ) || [];
  const hasExplicitEqLabel =
    /\b(?:Eq(?:uation|s)?\.?|F[óo]rmula)\s*\(?\d+(?:\.\d+)?\)?/i.test(pageText);
  const hasNumberedEq =
    /\(\d{1,2}\)\s*$/m.test(pageText) &&
    (/[=≤≥≈∑∫√±×÷+\-*/^]/.test(pageText) ||
      /\b(?:arg\s*min|arg\s*max|softmax|log\s*p|Pr\(|min_|max_)\b/i.test(pageText));
  const hasAlgebraicEquation =
    /(?:^|[\s(])[A-Za-z][A-Za-z0-9_']{0,6}\s*\([^()\n]{1,24}\)\s*[=≈≤≥]/.test(pageText) ||
    /(?:^|\n)\s*[A-Za-z][A-Za-z0-9_']{0,8}\s*=\s*[^\n]{2,}[+\-*/^∑∫√]/.test(pageText) ||
    /\b(?:arg\s*min|arg\s*max|softmax|sigmoid|exp\(|log\(|ln\(|sin\(|cos\(|Var\(|Cov\(|RMSE|MAE|MSE|p\s*[<≤]\s*0\.\d+|O\([nmk]\s*(?:log|\^|\*|\+))/i.test(
      pageText
    );
  if (
    Boolean(hasMathFont) ||
    mathOpMatches.length >= 1 ||
    hasExplicitEqLabel ||
    hasNumberedEq ||
    hasAlgebraicEquation
  ) {
    reasons.push('formula');
  }

  if (reasons.length === 0) return null;

  return {
    pageNumber,
    reasons,
    imageOpsCount: imageOpsCount > 0 ? imageOpsCount : undefined,
  };
}

export function computeTextIntegrityDiagnostics(input: {
  pageCount: number;
  extractedPages: number;
  pdfStreamNonWsChars: number;
  rawText: string;
  visualPagesDetected?: PdfVisualPageSignal[];
  aiRefinedPages?: number[];
  removedSpuriousLinksCount?: number;
  identityMatchScore?: number;
}): PdfExtractionDiagnostics {
  const comparableText = stripMarkdownSyntaxForParity(input.rawText);
  const extractedNonWsChars = comparableText.replace(/\s+/g, '').length;
  const rawCoveragePct =
    input.pdfStreamNonWsChars > 0
      ? (extractedNonWsChars / input.pdfStreamNonWsChars) * 100
      : extractedNonWsChars > 0
      ? 100
      : 0;
  const charCoveragePct = Number(Math.min(100, rawCoveragePct).toFixed(2));

  const corruptedMatches = input.rawText.match(/[\uE000-\uF8FF\uFFFD]/g) || [];
  const corruptedGlyphCount = corruptedMatches.length;
  const corruptedGlyphPct =
    extractedNonWsChars > 0
      ? Number(((corruptedGlyphCount / extractedNonWsChars) * 100).toFixed(2))
      : 0;

  let integrityStatus: PdfIntegrityStatus = 'ok';
  if (extractedNonWsChars < Math.max(80, input.pageCount * 30)) {
    integrityStatus = 'scanned_or_empty';
  } else if (input.pdfStreamNonWsChars > 100 && charCoveragePct < 98) {
    integrityStatus = 'truncated';
  } else if (corruptedGlyphPct >= 1.5) {
    integrityStatus = 'corrupted_encoding';
  }

  const structure = computeMarkdownStructureStats(input.rawText);

  return {
    pageCount: input.pageCount,
    extractedPages: input.extractedPages,
    pdfStreamNonWsChars: input.pdfStreamNonWsChars,
    extractedNonWsChars,
    charCoveragePct,
    corruptedGlyphCount,
    corruptedGlyphPct,
    integrityStatus,
    headingCount: structure.headingCount,
    tableRowCount: structure.tableRowCount,
    formulaCount: structure.formulaCount,
    visualPagesDetected: input.visualPagesDetected,
    aiRefinedPages: input.aiRefinedPages,
    removedSpuriousLinksCount: input.removedSpuriousLinksCount,
    identityMatchScore: input.identityMatchScore,
  };
}

/**
 * Converts a PDF buffer into complete, zero-token structured Markdown (.md) page-by-page using
 * @pdf2md/core, sanitizes misaligned annotation links, inspects every page for visual/table/formula
 * complexity (0 tokens), and enforces exact PDF-stream character-parity with automatic zero-truncation
 * fallback via unpdf.
 */
export async function extractRawPdfWithDiagnostics(buffer: Buffer): Promise<{
  rawText: string;
  rawTextLength: number;
  rawMarkdown: string;
  rawMarkdownLength: number;
  pageMarkdowns: string[];
  markdownSource: MarkdownSourceMode;
  diagnostics: PdfExtractionDiagnostics;
  inferredTitle: string;
  inferredAbstract: string;
  inferredDoi: string;
}> {
  if (buffer.byteLength < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('Arquivo PDF inválido: cabeçalho %PDF- não encontrado.');
  }

  // 1. Primary zero-token library conversion: @pdf2md/core with per-page chunking
  // IMPORTANT: Run @pdf2md/core BEFORE unpdf so unpdf's global pdfjsWorker does not shadow pdfjs-dist init.
  let candidateMarkdown = '';
  let candidatePageMarkdowns: string[] = [];
  const rawPdf2MdByPage = new Map<number, string>();
  let removedSpuriousLinksCount = 0;

  if (buffer.byteLength <= PDF2MD_MAX_FILE_SIZE) {
    try {
      const arrayBuffer: ArrayBuffer = new Uint8Array(buffer).buffer;
      const converted = await convertPdfToMarkdownCore(arrayBuffer, {
        includeMetadata: false,
        chunkBy: 'page',
      });
      if (Array.isArray(converted.chunks) && converted.chunks.length > 0) {
        converted.chunks.forEach((c, idx) => {
          const res = cleanConvertedMarkdown(c.markdown || '');
          removedSpuriousLinksCount += res.removedSpuriousLinksCount;
          const chunkPageNum =
            typeof c.pageStart === 'number' && Number.isFinite(c.pageStart) && c.pageStart >= 1
              ? Math.floor(c.pageStart)
              : idx + 1;
          const prev = rawPdf2MdByPage.get(chunkPageNum);
          rawPdf2MdByPage.set(
            chunkPageNum,
            prev ? `${prev}\n\n${res.markdown}`.trim() : res.markdown
          );
        });
      } else if (converted.markdown && converted.markdown.trim().length > 0) {
        const res = cleanConvertedMarkdown(converted.markdown);
        removedSpuriousLinksCount = res.removedSpuriousLinksCount;
        candidateMarkdown = res.markdown;
      }
    } catch {
      // Fall through to zero-truncation unpdf fallback below
    }
  }

  // 2. Compute exact PDF stream ground-truth non-whitespace char count, page count, math fonts & visual complexity
  const pdfjs = await getResolvedPDFJS();
  const pdfProxy = await getDocumentProxy(new Uint8Array(buffer), {
    fontExtraProperties: true,
  } as never);
  let pdfStreamNonWsChars = 0;
  let extractedPages = 0;
  const pageCount = pdfProxy.numPages;
  const visualPagesDetected: PdfVisualPageSignal[] = [];
  const unpdfPageTexts: string[] = [];
  const nativeItemsByPage = new Map<number, NativeTextItem[]>();
  const mathFontKeysByPage = new Map<number, Set<string>>();
  const pageDimensionsByPage = new Map<number, { width: number; height: number }>();
  const vectorRectsByPage = new Map<number, NativeVectorRect[]>();
  const imageRectsByPage = new Map<number, NativeVectorRect[]>();

  const mulMatrix = (m1: number[], m2: number[]): number[] => [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];

  const applyPt = (m: number[], x: number, y: number): [number, number] => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ];

  const rectFromCtm = (
    m: number[],
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    vpHeight: number
  ): NativeVectorRect | null => {
    const pts = [
      applyPt(m, rx, ry),
      applyPt(m, rx + rw, ry),
      applyPt(m, rx, ry + rh),
      applyPt(m, rx + rw, ry + rh),
    ];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => vpHeight - p[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const width = x1 - x0;
    const rawHeight = y1 - y0;
    if (!Number.isFinite(width) || !Number.isFinite(rawHeight) || width <= 0 || rawHeight < 0) return null;
    const isHorizontalRule = rawHeight <= 3.0 && width >= 40;
    if (!isHorizontalRule && rawHeight <= 0) return null;
    return {
      x: x0,
      y: y0,
      width,
      height: isHorizontalRule ? Math.max(rawHeight, 1) : rawHeight,
      isHorizontalRule,
    };
  };

  for (let p = 1; p <= pageCount; p++) {
    const page = await pdfProxy.getPage(p);
    const tc = await page.getTextContent();
    const pageViewport = page.getViewport({ scale: 1 });
    pageDimensionsByPage.set(p, { width: pageViewport.width, height: pageViewport.height });
    const pageNativeItems: NativeTextItem[] = [];
    for (const raw of tc.items) {
      if (!('str' in raw) || typeof raw.str !== 'string' || raw.str.trim().length === 0) continue;
      const exactFontSize = Math.abs(raw.transform[3]) || raw.height || 10;
      pageNativeItems.push({
        str: raw.str,
        x: raw.transform[4],
        y: pageViewport.height - raw.transform[5],
        width: raw.width,
        height: raw.height || exactFontSize,
        fontSize: exactFontSize,
        fontKey: raw.fontName,
      });
    }
    nativeItemsByPage.set(p, pageNativeItems);
    let pageStr = '';
    const pageFontNames = new Set<string>();
    for (const item of tc.items) {
      if ('fontName' in item && typeof item.fontName === 'string' && item.fontName) {
        pageFontNames.add(item.fontName);
      }
      if ('str' in item && typeof item.str === 'string') {
        const str = item.str;
        if (str.length > 0) {
          if (
            pageStr.length > 0 &&
            !/[\s(\[{-]$/.test(pageStr) &&
            !/^[\s,.;:!?)\]}]/.test(str)
          ) {
            pageStr += ' ';
          }
          pageStr += str;
        }
        if ('hasEOL' in item && item.hasEOL && !pageStr.endsWith('\n')) {
          pageStr += '\n';
        }
      }
    }
    unpdfPageTexts.push(pageStr.replace(/\x00/g, '').trimEnd());

    // Detect mathematical font families declared on this page (catches LaTeX/Word math even with plain ASCII glyphs)
    let hasMathFont = false;
    const stylesObj = (tc as unknown as { styles?: Record<string, { fontFamily?: string }> }).styles;
    if (stylesObj && typeof stylesObj === 'object') {
      for (const [fontKey, styleVal] of Object.entries(stylesObj)) {
        const family = typeof styleVal?.fontFamily === 'string' ? styleVal.fontFamily : '';
        if (PDF_MATH_FONT_REGEX.test(fontKey) || PDF_MATH_FONT_REGEX.test(family)) {
          hasMathFont = true;
          const keys = mathFontKeysByPage.get(p) ?? new Set<string>();
          keys.add(fontKey);
          mathFontKeysByPage.set(p, keys);
        }
      }
    }
    if (!hasMathFont) {
      for (const fname of pageFontNames) {
        if (PDF_MATH_FONT_REGEX.test(fname)) {
          hasMathFont = true;
          break;
        }
      }
    }

    const pageNonWs = pageStr.replace(/\s+/g, '').length;
    if (pageNonWs > 0) extractedPages++;
    pdfStreamNonWsChars += pageNonWs;

    // Inspect PDF drawing/image/font operators for this page (0 tokens)
    let imageOpsCount = 0;
    let constructPathCount = 0;
    let formXObjectCount = 0;
    const pageVectorRects: NativeVectorRect[] = [];
    const pageImageRects: NativeVectorRect[] = [];
    try {
      const opList = await page.getOperatorList();
      const fnArray = opList?.fnArray || [];
      const argsArray = opList?.argsArray || [];
      const ops = pdfjs.OPS;
      let ctm: number[] = [1, 0, 0, 1, 0, 0];
      const ctmStack: number[][] = [];

      for (let i = 0; i < fnArray.length; i++) {
        const fn = fnArray[i];
        if (fn === ops.save) {
          ctmStack.push([...ctm]);
        } else if (fn === ops.restore) {
          const prev = ctmStack.pop();
          if (prev) ctm = prev;
        } else if (fn === ops.transform) {
          const m = argsArray[i];
          if (Array.isArray(m) && m.length === 6) {
            ctm = mulMatrix(ctm, m as number[]);
          }
        } else if (
          fn === ops.paintImageXObject ||
          fn === ops.paintInlineImageXObject ||
          fn === ops.paintImageMaskXObject
        ) {
          imageOpsCount++;
          const imgRect = rectFromCtm(ctm, 0, 0, 1, 1, pageViewport.height);
          if (imgRect && imgRect.width >= 20 && imgRect.height >= 16) {
            pageImageRects.push(imgRect);
          }
        } else if (fn === ops.constructPath) {
          constructPathCount++;
          // pdfjs-dist v6.5+ emits constructPath(op, data, minMax) where minMax is Float32Array[minX, minY, maxX, maxY] in user space
          const minMax = argsArray[i]?.[2];
          if (minMax && typeof minMax.length === 'number' && minMax.length >= 4) {
            const minX = Number(minMax[0]);
            const minY = Number(minMax[1]);
            const maxX = Number(minMax[2]);
            const maxY = Number(minMax[3]);
            const rect = rectFromCtm(ctm, minX, minY, maxX - minX, maxY - minY, pageViewport.height);
            if (rect && (rect.isHorizontalRule || (rect.width >= 24 && rect.height >= 10))) {
              pageVectorRects.push(rect);
            }
          } else {
            // Fallback for legacy PDF.js [subOps[], coords[]] operator lists
            const subOps = argsArray[i]?.[0];
            const coords = argsArray[i]?.[1];
            if (Array.isArray(subOps) && Array.isArray(coords)) {
              let ci = 0;
              for (const sub of subOps) {
                if (sub === ops.moveTo || sub === ops.lineTo) {
                  ci += 2;
                } else if (sub === ops.curveTo) {
                  ci += 6;
                } else if (sub === ops.curveTo2 || sub === ops.curveTo3) {
                  ci += 4;
                } else if (sub === ops.rectangle) {
                  const rx = Number(coords[ci]);
                  const ry = Number(coords[ci + 1]);
                  const rw = Number(coords[ci + 2]);
                  const rh = Number(coords[ci + 3]);
                  ci += 4;
                  const rect = rectFromCtm(ctm, rx, ry, rw, rh, pageViewport.height);
                  if (rect && (rect.isHorizontalRule || (rect.width >= 24 && rect.height >= 10))) {
                    pageVectorRects.push(rect);
                  }
                }
              }
            }
          }
        } else if (fn === ops.paintFormXObjectBegin) {
          formXObjectCount++;
          ctmStack.push([...ctm]);
          const m = argsArray[i]?.[0];
          if (Array.isArray(m) && m.length === 6) {
            ctm = mulMatrix(ctm, m as number[]);
          }
        } else if (fn === ops.paintFormXObjectEnd) {
          const prev = ctmStack.pop();
          if (prev) ctm = prev;
        } else if (!hasMathFont && fn === ops.setFont) {
          const fontArg = argsArray[i]?.[0];
          if (typeof fontArg === 'string' && PDF_MATH_FONT_REGEX.test(fontArg)) {
            hasMathFont = true;
          }
        }
      }

      // Enrich NativeTextItems with real PostScript BaseFont names resolved in page.commonObjs
      const commonObjs = (page as unknown as { commonObjs?: { has?: (k: string) => boolean; get?: (k: string) => unknown } }).commonObjs;
      if (commonObjs && typeof commonObjs.get === 'function') {
        const fontMetaCache = new Map<string, { baseFontName: string; isBold: boolean; isItalic: boolean }>();
        for (const fk of pageFontNames) {
          try {
            if (typeof commonObjs.has === 'function' && !commonObjs.has(fk)) continue;
            const obj = commonObjs.get(fk) as { name?: string; bold?: boolean; italic?: boolean } | null;
            if (!obj || typeof obj !== 'object') continue;
            const rawName = typeof obj.name === 'string' ? obj.name : '';
            const baseFontName = rawName.replace(/^[A-Z]{6}\+/, '');
            if (baseFontName) {
              fontMetaCache.set(fk, {
                baseFontName,
                isBold: Boolean(obj.bold) || /(?:bold|cmbx|lmbx|\-bd\b)/i.test(baseFontName),
                isItalic: Boolean(obj.italic) || /(?:italic|oblique|cmmi|cmti|sl\d)/i.test(baseFontName),
              });
              if (PDF_MATH_FONT_REGEX.test(baseFontName)) {
                hasMathFont = true;
                const keys = mathFontKeysByPage.get(p) ?? new Set<string>();
                keys.add(fk);
                mathFontKeysByPage.set(p, keys);
              }
            }
          } catch {
            // Font object not resolved; ignore cleanly
          }
        }
        if (fontMetaCache.size > 0) {
          for (const ni of pageNativeItems) {
            if (!ni.fontKey) continue;
            const meta = fontMetaCache.get(ni.fontKey);
            if (meta) {
              ni.baseFontName = meta.baseFontName;
              ni.isBold = meta.isBold;
              ni.isItalic = meta.isItalic;
            }
          }
        }
      }
    } catch {
      // Operator inspection is best-effort; text heuristics still run
    }
    vectorRectsByPage.set(p, pageVectorRects);
    imageRectsByPage.set(p, pageImageRects);

    const signal = detectVisualReasonsForPage({
      pageNumber: p,
      pageText: pageStr,
      pageNonWsChars: pageNonWs,
      imageOpsCount,
      constructPathCount,
      formXObjectCount,
      hasMathFont,
    });
    if (signal) {
      visualPagesDetected.push(signal);
    }
  }

  // Build exact 1-to-1 physical page array [0 .. pageCount - 1] from @pdf2md/core chunks
  // (guarantees mergedPages[p - 1] ALWAYS corresponds to physical PDF page p with zero page drift!)
  if (rawPdf2MdByPage.size > 0 && pageCount > 0) {
    const alignedPages: string[] = [];
    for (let p = 1; p <= pageCount; p++) {
      const fromCore = rawPdf2MdByPage.get(p);
      if (fromCore !== undefined) {
        alignedPages.push(fromCore);
      } else {
        // Page was skipped by @pdf2md/core (e.g. image-only or sparse math page) — fill slot deterministically
        const fallbackSingle = formatPlainTextAsStructuredMarkdown([unpdfPageTexts[p - 1] || ''])
          .pageMarkdowns[0] || '';
        alignedPages.push(fallbackSingle);
      }
    }
    candidatePageMarkdowns = alignedPages;
    candidateMarkdown = assemblePageMarkdowns(alignedPages);
  }

  let diagnostics = computeTextIntegrityDiagnostics({
    pageCount,
    extractedPages,
    pdfStreamNonWsChars,
    rawText: candidateMarkdown,
    visualPagesDetected,
    removedSpuriousLinksCount,
  });

  // 3. Zero-truncation safety net: if @pdf2md/core dropped text (< 98% parity), failed on >15MB PDF,
  // or didn't produce exact 1-to-1 per-page alignment, build structured Markdown from unpdfPageTexts.
  const shouldFallbackToVerbatim =
    !candidateMarkdown ||
    (pdfStreamNonWsChars >= 100 && diagnostics.charCoveragePct < 98) ||
    candidatePageMarkdowns.length !== pageCount;

  if (shouldFallbackToVerbatim) {
    const formatted = formatPlainTextAsStructuredMarkdown(unpdfPageTexts);
    const fallbackDiag = computeTextIntegrityDiagnostics({
      pageCount,
      extractedPages: Math.max(
        extractedPages,
        unpdfPageTexts.filter((t) => t.trim().length > 0).length
      ),
      pdfStreamNonWsChars,
      rawText: formatted.markdown,
      visualPagesDetected,
      removedSpuriousLinksCount,
    });
    if (
      !candidateMarkdown ||
      candidatePageMarkdowns.length !== pageCount ||
      fallbackDiag.charCoveragePct > diagnostics.charCoveragePct + 1
    ) {
      candidateMarkdown = formatted.markdown;
      candidatePageMarkdowns = formatted.pageMarkdowns;
      diagnostics = fallbackDiag;
    }
  }

  const meta = extractPaperMetadataFromPlainText(candidateMarkdown);

  // 4. Optional Level-1 local engine: IBM Docling (docling-serve on 127.0.0.1:5001, 0 tokens).
  // Transparently skipped in <1.2s when not installed/running.
  let finalMarkdown = candidateMarkdown;
  let finalPageMarkdowns = candidatePageMarkdowns;
  let finalSource: MarkdownSourceMode = 'local_library';
  let localEngine: 'node_native' | 'docling' = 'node_native';

  const doclingRes = await convertPdfWithLocalDocling(buffer, pageCount);
  if (doclingRes && doclingRes.markdown.trim().length > 0) {
    let doclingRemovedLinks = 0;
    const cleanedDoclingPages = doclingRes.pageMarkdowns.map((pg) => {
      const stripped = stripAllMarkdownLinks(pg);
      doclingRemovedLinks += stripped.removedCount;
      return stripped.markdown;
    });
    const doclingMarkdown = assemblePageMarkdowns(cleanedDoclingPages);
    const doclingDiag = computeTextIntegrityDiagnostics({
      pageCount,
      extractedPages: cleanedDoclingPages.filter((t) => t.trim().length > 0).length,
      pdfStreamNonWsChars,
      rawText: doclingMarkdown,
    });
    // Docling replaces the native result only when it does not lose text or encoding quality;
    // the tolerance absorbs table pipes and LaTeX rewriting that change the character count.
    const DOCLING_COVERAGE_TOLERANCE_PCT = 5;
    const coverageOk =
      pdfStreamNonWsChars < 100 ||
      doclingDiag.charCoveragePct >= diagnostics.charCoveragePct - DOCLING_COVERAGE_TOLERANCE_PCT;
    const encodingOk = doclingDiag.corruptedGlyphPct <= diagnostics.corruptedGlyphPct + 0.5;
    const notEmptied = doclingDiag.integrityStatus !== 'scanned_or_empty' ||
      diagnostics.integrityStatus === 'scanned_or_empty';
    if (coverageOk && encodingOk && notEmptied) {
      removedSpuriousLinksCount += doclingRemovedLinks;
      finalPageMarkdowns = cleanedDoclingPages;
      finalMarkdown = doclingMarkdown;
      finalSource = 'local_docling';
      localEngine = 'docling';
    }
  }

  // 4b. Native engine only: repair fake Small-Caps, rebuild gridless tables (1-col & 2-col),
  // extract figure crop anchors / PRISMA vector boxes, and reconstruct 2D KaTeX math.
  let nativeTablesRebuilt = 0;
  let nativeFiguresExtracted = 0;
  let nativeMathRebuilt = 0;
  if (localEngine === 'node_native') {
    finalPageMarkdowns = finalPageMarkdowns.map((pg, idx) => {
      const pageNum = idx + 1;
      const items = nativeItemsByPage.get(pageNum) ?? [];
      const dims = pageDimensionsByPage.get(pageNum) ?? { width: 612, height: 792 };
      const vectorRects = vectorRectsByPage.get(pageNum) ?? [];
      const imageRects = imageRectsByPage.get(pageNum) ?? [];
      const horizontalRules = vectorRects.filter((r) => r.isHorizontalRule);
      const horizontalRulesY = horizontalRules.map((r) => r.y);

      let nextPg = pg;
      let pageTables: RebuiltTable[] = [];

      if (nativeTableRebuildEnabled) {
        try {
          const rebuilt = injectGridlessTables(nextPg, items, {
            mathFontKeys: mathFontKeysByPage.get(pageNum),
            pageWidth: dims.width,
            horizontalRulesY,
            horizontalRules,
          });
          nativeTablesRebuilt += rebuilt.injected;
          pageTables = rebuilt.tables;
          nextPg = rebuilt.markdown;
        } catch {
          // Keep current page Markdown on table error
        }
      }

      let pageFigures: Array<{ yTop: number; yBottom: number; xLeft: number; xRight: number }> = [];
      try {
        const figRes = injectNativeFigures(nextPg, {
          pageNumber: pageNum,
          pageWidth: dims.width,
          pageHeight: dims.height,
          items,
          vectorRects,
          imageRects,
          tables: pageTables,
        });
        nativeFiguresExtracted += figRes.injected;
        pageFigures = figRes.figures;
        nextPg = figRes.markdown;
      } catch {
        // Keep current page Markdown on figure error
      }

      if (nativeMathRebuildEnabled) {
        try {
          const mathRes = reconstructNativeMathOnPage(nextPg, items, {
            pageWidth: dims.width,
            tables: pageTables,
            excludedRegions: pageFigures,
            vectorRects,
          });
          if (mathRes.applied) {
            nativeMathRebuilt += mathRes.rebuiltFormulas;
            nextPg = mathRes.markdown;
          }
        } catch {
          // Keep current page Markdown on math error
        }
      }

      // Repair split IEEE Small-Caps AFTER token matching for tables/figures/math so coordinates and tokens stay aligned.
      return repairSplitSmallCaps(nextPg);
    });
  }

  // 5. Deterministic GFM table repair & KaTeX formula validation on every page
  let totalValidFormulas = 0;
  let totalInvalidFormulas = 0;
  finalPageMarkdowns = finalPageMarkdowns.map((pg) => {
    const rep = postProcessScientificMarkdown(pg);
    totalValidFormulas += rep.validFormulas;
    totalInvalidFormulas += rep.invalidFormulas;
    return rep.markdown;
  });
  finalMarkdown = assemblePageMarkdowns(finalPageMarkdowns);

  const finalDiagnostics: PdfExtractionDiagnostics = {
    ...computeTextIntegrityDiagnostics({
      pageCount,
      extractedPages: Math.max(
        extractedPages,
        finalPageMarkdowns.filter((t) => t.trim().length > 0).length
      ),
      pdfStreamNonWsChars,
      rawText: finalMarkdown,
      visualPagesDetected,
      removedSpuriousLinksCount,
    }),
    formulaCount: Math.max(diagnostics.formulaCount || 0, totalValidFormulas + totalInvalidFormulas),
    invalidFormulaCount: totalInvalidFormulas,
    localEngine,
    nativeTablesRebuilt,
    nativeMathRebuilt,
    nativeFiguresExtracted,
  };

  return {
    rawText: finalMarkdown,
    rawTextLength: finalMarkdown.length,
    rawMarkdown: finalMarkdown,
    rawMarkdownLength: finalMarkdown.length,
    pageMarkdowns: finalPageMarkdowns,
    markdownSource: finalSource,
    diagnostics: finalDiagnostics,
    inferredTitle: meta.inferredTitle,
    inferredAbstract: meta.inferredAbstract,
    inferredDoi: meta.inferredDoi,
  };
}

/**
 * Returns the main paper body from a Markdown (.md) document, strictly cutting off
 * References, Bibliography, and Appendices so AI fallbacks never see or copy appendix text.
 */
export function pruneMarkdownBeforeTerminalSections(rawMarkdownOrText: string): {
  prunedBody: string;
  detectedHeadings: string[];
} {
  const text = cleanWhitespace(rawMarkdownOrText);
  const headings = parseMarkdownStructuralHeadings(text);
  const detectedHeadings = headings.map((h) => h.rawLine);
  const firstTerminal = headings.find(
    (h) => h.category === 'terminal' && h.startOffset > text.length * 0.15
  );
  const prunedBody = firstTerminal ? text.slice(0, firstTerminal.startOffset).trim() : text;
  return { prunedBody, detectedHeadings };
}

/**
 * Deterministic on-demand section segmentation for Stage 3 (Inspect & Validate).
 * Runs locally on the already-downloaded 100% Markdown (.md) without re-fetching from the web.
 */
export function extractSectionsFromPlainText(rawText: string): ExtractedAcademicSections {
  return extractSectionsFromMarkdown(rawText);
}

export async function extractConclusionFromPdfBuffer(buffer: Buffer): Promise<{
  conclusion: string;
  methodology: string;
  introduction: string;
  results: string;
  resume: string;
  inferredTitle: string;
  inferredAbstract: string;
  inferredDoi: string;
  fullTextExcerpt: string;
  rawText: string;
  diagnostics: PdfExtractionDiagnostics;
  matchedHeading: boolean;
  fullTextLength: number;
}> {
  const raw = await extractRawPdfWithDiagnostics(buffer);
  const sections = extractSectionsFromMarkdown(raw.rawMarkdown || raw.rawText);
  return {
    conclusion: sections.conclusionText,
    methodology: sections.methodologyText,
    introduction: sections.introductionText,
    results: sections.resultsText,
    resume: sections.resumeText,
    inferredTitle: raw.inferredTitle,
    inferredAbstract: raw.inferredAbstract,
    inferredDoi: raw.inferredDoi,
    fullTextExcerpt: cleanWhitespace(raw.rawMarkdown || raw.rawText),
    rawText: raw.rawMarkdown || raw.rawText,
    diagnostics: raw.diagnostics,
    matchedHeading: sections.matchedConclusionHeading,
    fullTextLength: raw.rawTextLength,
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

interface ExtractedDocPayload {
  conclusion: string;
  methodology: string;
  introduction: string;
  results: string;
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
          introduction: pdfRes.introduction,
          results: pdfRes.results,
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
          introduction: htmlRes.introduction,
          results: htmlRes.results,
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
  introductionText?: string;
  methodologyText?: string;
  resultsText?: string;
  resumeText?: string;
  resolvedUrl?: string;
  note: string;
}

export async function scrapeArticleConclusion(input: {
  title: string;
  doi?: string;
  url?: string;
}): Promise<ScrapeResult> {
  const normalizedDoi = normalizeDoi(input.doi);
  const userUrlCandidate =
    input.url && /^https?:\/\//i.test(input.url.trim()) ? input.url.trim() : null;
  const doiCandidate = normalizedDoi ? buildDoiUrl(normalizedDoi) : null;

  const formatDirectResult = (direct: ExtractedDocPayload): ScrapeResult => ({
    status: 'extracted',
    contentSource: direct.source,
    conclusionText: direct.conclusion,
    introductionText: direct.introduction || undefined,
    methodologyText: direct.methodology || undefined,
    resultsText: direct.results || undefined,
    resumeText: direct.resume || undefined,
    resolvedUrl: direct.resolvedUrl,
    note:
      direct.source === 'direct_pdf'
        ? 'Structured sections (Introduction, Methodology, Results, Conclusion) extracted directly from linked PDF.'
        : 'Structured sections extracted directly from the article HTML page.',
  });

  // Layer 1a: Direct user-supplied URL attempt (validated by SSRF guard + pinned socket lookup)
  if (userUrlCandidate) {
    const direct = await tryFetchAndExtract(userUrlCandidate, 'direct_html');
    if (direct) {
      return formatDirectResult(direct);
    }
  }

  // Layer 1b: Canonical DOI attempt (constant host https://doi.org/ with validated DOI path)
  if (doiCandidate && doiCandidate !== userUrlCandidate) {
    const direct = await tryFetchAndExtract(doiCandidate, 'direct_html');
    if (direct) {
      return formatDirectResult(direct);
    }
  }

  // Layer 2: OpenAlex Open-Access fallback
  const oaResult = await tryOpenAlexLookup(normalizedDoi, input.title);
  if (oaResult) {
    return {
      status: 'extracted',
      contentSource: 'openalex_oa',
      conclusionText: oaResult.conclusion,
      introductionText: oaResult.introduction || undefined,
      methodologyText: oaResult.methodology || undefined,
      resultsText: oaResult.results || undefined,
      resumeText: oaResult.resume || undefined,
      resolvedUrl: oaResult.resolvedUrl,
      note: 'Open-access version found via OpenAlex and structured sections extracted automatically.',
    };
  }

  // Layer 3: arXiv Preprint fallback
  const arxivResult = await tryArxivLookup(input.title);
  if (arxivResult) {
    return {
      status: 'extracted',
      contentSource: 'arxiv',
      conclusionText: arxivResult.conclusion,
      introductionText: arxivResult.introduction || undefined,
      methodologyText: arxivResult.methodology || undefined,
      resultsText: arxivResult.results || undefined,
      resumeText: arxivResult.resume || undefined,
      resolvedUrl: arxivResult.resolvedUrl,
      note: 'Matching preprint found on arXiv and structured sections extracted automatically.',
    };
  }

  return {
    status: 'paywall',
    contentSource: 'none',
    conclusionText: '',
    note: 'Paywalled on publisher site and no open-access full text found via OpenAlex/arXiv. Upload the local PDF or paste sections in the article drawer.',
  };
}

// ============================================================================
// Pure Raw Article Download (Stage 2: Original PDF + 100% Full Raw Text, 0 AI)
// ============================================================================

export interface RawDownloadResult {
  status: 'downloaded' | 'paywall' | 'error';
  contentSource: ContentSource;
  resolvedUrl?: string;
  rejectedMismatch?: boolean;
  hasPdf: boolean;
  pdfBase64?: string;
  /** Internal raw PDF buffer (stripped before JSON serialization; used for chunked streaming when > 18 MB). */
  pdfBuffer?: Buffer;
  pdfFilename?: string;
  pdfSizeBytes?: number;
  rawText: string;
  rawTextLength: number;
  rawMarkdown?: string;
  rawMarkdownLength?: number;
  pageMarkdowns?: string[];
  markdownSource?: MarkdownSourceMode;
  diagnostics?: PdfExtractionDiagnostics;
  note: string;
}

const IDENTITY_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'over',
  'under',
  'about',
  'between',
  'through',
  'using',
  'via',
  'towards',
  'toward',
  'their',
  'when',
  'where',
  'what',
  'which',
  'para',
  'como',
  'sobre',
  'entre',
  'pelo',
  'pela',
  'pelos',
  'pelas',
  'uma',
  'com',
  'por',
  'dos',
  'das',
]);

function normalizeForIdentity(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/([a-z]{3,})-\s+([a-z]{2,})/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Extracts strictly the Page-1 Title Block (top region BEFORE Abstract / Resumo / 1. Introduction)
 * so title verification NEVER false-positives on domain keywords mentioned in the Abstract or body.
 */
export function extractPageOneTitleBlock(firstPageText: string): string {
  const raw = String(firstPageText || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';

  // Cut strictly before Abstract / Resumo / Keywords / 1. Introduction
  const bodyBoundary = raw.search(
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:abstract|resumo|keywords|index\s+terms|ccs\s+concepts|1\.?\s+introduction|1\.?\s+introdu[cç][aã]o)\b/i
  );
  const preAbstract =
    bodyBoundary >= 20 ? raw.slice(0, bodyBoundary) : raw.slice(0, 950);

  // Strip Markdown heading hashes and trim to compact header window
  return preAbstract
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 950);
}

/**
 * Verifies that a downloaded PDF's Page-1 Title Block (or Page-1 header DOI) actually matches
 * the requested article. Prevents same-domain false positives (where an unrelated paper mentions
 * similar terms in its Abstract/Introduction) as well as OpenAlex/sidebar mis-mappings.
 */
export function verifyPdfMatchesArticle(input: {
  expectedTitle?: string;
  expectedDoi?: string;
  firstPagesText: string;
  inferredTitle?: string;
  finalUrl?: string;
  isAuthoritativeDirectSource: boolean;
  isScannedOrCorrupted: boolean;
}): {
  matched: boolean;
  score: number;
  reason: string;
} {
  const expectedTitle = (input.expectedTitle || '').trim();
  const expectedDoi = normalizeDoi(input.expectedDoi).toLowerCase();
  const pageOneHeaderRegion = (input.firstPagesText || '').slice(0, 1600).toLowerCase();
  const urlLower = (input.finalUrl || '').toLowerCase();

  if (expectedTitle.length < 8 && !expectedDoi) {
    return { matched: true, score: 1, reason: 'no_expected_metadata' };
  }

  // 1. Exact DOI or exact arXiv ID presence strictly in Page-1 header/metadata (not cited in body/references)
  if (expectedDoi) {
    if (pageOneHeaderRegion.includes(expectedDoi)) {
      return { matched: true, score: 1, reason: 'exact_doi_in_page1_header' };
    }
    const arxivDoiMatch = expectedDoi.match(/^10\.48550\/arxiv\.([a-z0-9.\-/]+)$/i);
    if (arxivDoiMatch?.[1]) {
      const arxivId = arxivDoiMatch[1].toLowerCase();
      if (pageOneHeaderRegion.includes(arxivId) || urlLower.includes(arxivId)) {
        return { matched: true, score: 1, reason: 'exact_arxiv_id_match' };
      }
    }
  }

  // 2. If the PDF is physically scanned/corrupted (unreadable glyphs), only accept authoritative direct sources
  if (input.isScannedOrCorrupted) {
    if (input.isAuthoritativeDirectSource) {
      return { matched: true, score: 0.75, reason: 'authoritative_source_corrupted_pdf' };
    }
    return { matched: false, score: 0, reason: 'unverifiable_corrupted_pdf_from_indirect_source' };
  }

  // 3. Strict Page-1 Title Block comparison (NEVER search Abstract/Introduction/Page 2!)
  const titleBlock = extractPageOneTitleBlock(input.firstPagesText);
  const normalizedTitleBlock = normalizeForIdentity(titleBlock);
  const normalizedTitle = normalizeForIdentity(expectedTitle);
  const titleTokens = normalizedTitle
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !IDENTITY_STOPWORDS.has(w));

  if (titleTokens.length === 0) {
    return { matched: true, score: 1, reason: 'short_title_skip' };
  }

  // Exact contiguous title substring in Page-1 title block -> immediate 100% match
  if (normalizedTitle.length >= 16 && normalizedTitleBlock.includes(normalizedTitle)) {
    return { matched: true, score: 1, reason: 'exact_title_in_page1_block' };
  }

  const blockTokens = new Set(normalizedTitleBlock.split(/\s+/));
  let matchedTokens = 0;
  for (const tok of titleTokens) {
    if (blockTokens.has(tok)) {
      matchedTokens++;
      continue;
    }
    // Tolerate singular/plural on longer words (>=6 chars) strictly as whole-word stem match
    if (tok.length >= 6) {
      const stem = tok.slice(0, tok.length - 1);
      for (const bt of blockTokens) {
        if (bt.startsWith(stem) && Math.abs(bt.length - tok.length) <= 2) {
          matchedTokens++;
          break;
        }
      }
    }
  }

  const tokenCoverage = matchedTokens / titleTokens.length;
  const headerSim = input.inferredTitle
    ? titleSimilarity(expectedTitle, input.inferredTitle)
    : 0;

  // Also verify ordered bigram continuity or tight inferred-title similarity so scattered words don't fool us
  const requiredCoverage = titleTokens.length <= 3 ? 1.0 : 0.75;
  const matched =
    tokenCoverage >= requiredCoverage ||
    headerSim >= 0.72 ||
    (tokenCoverage >= 0.65 && headerSim >= 0.58);
  const score = Number(Math.max(tokenCoverage, headerSim).toFixed(3));

  return {
    matched,
    score,
    reason: matched
      ? `title_block_match_${Math.round(score * 100)}pct`
      : `title_block_mismatch_${Math.round(score * 100)}pct`,
  };
}

function trimEdgeFilenamePunctuation(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && (value[start] === '-' || value[start] === '_' || value[start] === '.')) {
    start++;
  }
  while (end > start && (value[end - 1] === '-' || value[end - 1] === '_' || value[end - 1] === '.')) {
    end--;
  }
  return value.slice(start, end);
}

export function makeSafePdfFilename(title: string, finalUrl: string): string {
  const sanitized = String(title || '')
    .slice(0, 256)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-');
  const fromTitle = trimEdgeFilenamePunctuation(sanitized).slice(0, 64);
  if (fromTitle.length >= 4) return `${fromTitle}.pdf`;
  try {
    const u = new URL(finalUrl);
    const tail = (u.pathname.split('/').filter(Boolean).pop() || 'article').slice(0, 128);
    const cleanTail = trimEdgeFilenamePunctuation(tail.replace(/[^a-zA-Z0-9._-]+/g, '-')).slice(0, 64) || 'article';
    return cleanTail.toLowerCase().endsWith('.pdf') ? cleanTail : `${cleanTail}.pdf`;
  } catch {
    return 'article.pdf';
  }
}

/**
 * Derives direct PDF URLs from known academic landing page URLs or DOIs
 * (e.g. arXiv /abs/ -> /pdf/<id>.pdf, DOI 10.48550/arXiv.<id>, OpenReview, ACL Anthology, HAL, bioRxiv/medRxiv, PMC).
 */
export function deriveDirectPdfUrls(rawUrl?: string, doi?: string): string[] {
  const results: string[] = [];
  const pushUnique = (u: string) => {
    const trimmed = u.trim();
    if (trimmed && /^https?:\/\//i.test(trimmed) && !results.includes(trimmed)) {
      results.push(trimmed);
    }
  };

  const normalizedDoi = normalizeDoi(doi);
  if (normalizedDoi) {
    const arxivDoiMatch = normalizedDoi.match(/^10\.48550\/arxiv\.([a-z0-9.\-/]+)$/i);
    if (arxivDoiMatch?.[1]) {
      const id = arxivDoiMatch[1].replace(/\.pdf$/i, '');
      pushUnique(`https://arxiv.org/pdf/${id}.pdf`);
    }
  }

  if (rawUrl && /^https?:\/\//i.test(rawUrl.trim())) {
    const trimmed = rawUrl.trim();
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      const pathname = parsed.pathname;

      // Shared canonical OA PDF normalization (arXiv, OpenReview, ACL, HAL institutional portals, bioRxiv/medRxiv, PMC, Europe PMC)
      const canonicalOa = normalizeKnownOaPdfHref(trimmed);
      if (canonicalOa && canonicalOa !== trimmed) {
        pushUnique(canonicalOa);
      }

      // HAL institutional & central portals: also add versionless /document & hal.science mirror
      const halInfo = extractHalDocumentInfo(trimmed);
      if (halInfo) {
        pushUnique(`${halInfo.origin}/${halInfo.halId}/document`);
        if (halInfo.baseHalId !== halInfo.halId) {
          pushUnique(`${halInfo.origin}/${halInfo.baseHalId}/document`);
        }
        pushUnique(`https://hal.science/${halInfo.halId}/document`);
      }

      // arXiv: /abs/<id>, /html/<id>, /pdf/<id> (with or without .pdf)
      if (host === 'arxiv.org' || host.endsWith('.arxiv.org')) {
        const match = pathname.match(/^\/(?:abs|html|pdf|format)\/([^?#]+?)(?:\.pdf)?\/?$/i);
        if (match?.[1]) {
          pushUnique(`https://arxiv.org/pdf/${match[1]}.pdf`);
        }
      }

      // OpenReview: /forum?id=<id> -> /pdf?id=<id>
      if (host === 'openreview.net' || host.endsWith('.openreview.net')) {
        const id = parsed.searchParams.get('id');
        if (id && /^\/(?:forum|pdf)/i.test(pathname)) {
          pushUnique(`https://openreview.net/pdf?id=${encodeURIComponent(id)}`);
        }
      }

      // ACL Anthology: /2024.acl-long.123/ -> /2024.acl-long.123.pdf
      if (host === 'aclanthology.org' || host === 'www.aclanthology.org') {
        const cleanPath = pathname.replace(/\/+$/, '');
        if (cleanPath.length > 1 && !cleanPath.toLowerCase().endsWith('.pdf')) {
          pushUnique(`https://aclanthology.org${cleanPath}.pdf`);
        }
      }

      // bioRxiv / medRxiv: /content/10.1101/... -> .full.pdf
      if (host.endsWith('biorxiv.org') || host.endsWith('medrxiv.org')) {
        const cleanPath = pathname.replace(/\/+$/, '');
        if (cleanPath.startsWith('/content/') && !cleanPath.toLowerCase().endsWith('.pdf')) {
          pushUnique(`${parsed.origin}${cleanPath}.full.pdf`);
        }
      }

      // PubMed Central: /articles/PMC12345/ -> /articles/PMC12345/pdf/
      if (host === 'pmc.ncbi.nlm.nih.gov' || host === 'www.ncbi.nlm.nih.gov') {
        const pmcMatch = pathname.match(/\/articles\/(PMC\d+)\/?$/i);
        if (pmcMatch?.[1]) {
          pushUnique(`https://pmc.ncbi.nlm.nih.gov/articles/${pmcMatch[1]}/pdf/`);
        }
      }

      // Europe PMC: /article/PMC/PMC12345 -> direct PDF endpoint
      if (host === 'europepmc.org' || host === 'www.europepmc.org') {
        const epmcMatch = pathname.match(/\/articles?(?:\/pmc)?\/(PMC\d+)\/?$/i);
        if (epmcMatch?.[1]) {
          pushUnique(`https://europepmc.org/backend/ptpmcrender.fcgi?accid=${epmcMatch[1]}&blobtype=pdf`);
        }
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return results;
}

/**
 * Discovers authoritative direct PDF download URLs embedded in an academic landing page's HTML
 * (<meta name="citation_pdf_url">, <link type="application/pdf">, and official same-article PDF
 * download buttons). Deliberately ignores arbitrary sidebar/related/reference <a href="...pdf"> links.
 */
export function extractPdfLinksFromHtml(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const discovered: string[] = [];

  let baseParsed: URL | null = null;
  try {
    baseParsed = new URL(baseUrl);
  } catch {
    baseParsed = null;
  }

  const addCandidate = (raw?: string | null) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || /^javascript:/i.test(trimmed)) return;
    try {
      const resolved = new URL(trimmed, baseUrl).toString();
      if (!/^https?:\/\//i.test(resolved)) return;
      for (const normalized of deriveDirectPdfUrls(resolved)) {
        if (!discovered.includes(normalized)) discovered.push(normalized);
      }
      if (!discovered.includes(resolved)) discovered.push(resolved);
    } catch {
      // Ignore invalid relative URLs
    }
  };

  // 1. Authoritative paper-level PDF meta tags (arXiv, OpenReview, Springer, ACM, IEEE, PMLR, ACL, HAL, Zenodo)
  $(
    'meta[name="citation_pdf_url"], meta[name="bepress_citation_pdf_url"], meta[name="eprints.document_url"]'
  ).each((_, el) => {
    addCandidate($(el).attr('content'));
  });
  $('meta[name="DC.Identifier.URI"], meta[name="dc.identifier"]').each((_, el) => {
    const content = $(el).attr('content') || '';
    if (/\.pdf($|\?)/i.test(content) || /\/pdf\//i.test(content)) {
      addCandidate(content);
    }
  });

  // 2. Alternate application/pdf link tags
  $('link[type="application/pdf"]').each((_, el) => {
    addCandidate($(el).attr('href'));
  });

  // 3. Explicit official paper download buttons (never sidebar/related-paper anchors)
  $(
    'a.download-pdf[href], a.abs-button.download-pdf[href], a[data-test="pdf-link"][href], a[aria-label*="Download PDF" i][href]'
  ).each((_, el) => {
    addCandidate($(el).attr('href'));
  });

  // 4. Same-origin anchor ONLY when it shares the same paper identifier slug as baseUrl
  if (discovered.length === 0 && baseParsed) {
    const baseSegments = baseParsed.pathname
      .split('/')
      .filter((s) => s.length >= 4 && !/^(?:abs|article|articles|paper|papers|doi|content|forum|html)$/i.test(s));
    const paperSlug = baseSegments[baseSegments.length - 1]?.replace(/\.(?:html?|php|aspx)$/i, '').toLowerCase() || '';

    if (paperSlug.length >= 5) {
      $('a[href]').each((_, el) => {
        if (discovered.length >= 3) return;
        const href = ($(el).attr('href') || '').trim();
        if (!href) return;
        try {
          const resolved = new URL(href, baseUrl);
          if (resolved.hostname.toLowerCase() !== baseParsed!.hostname.toLowerCase()) return;
          const isPdfShape =
            /\.pdf($|\?|#)/i.test(resolved.pathname) ||
            /\/pdf\//i.test(resolved.pathname) ||
            /\/pdf\?id=/i.test(`${resolved.pathname}${resolved.search}`);
          const sharesId =
            resolved.pathname.toLowerCase().includes(paperSlug) ||
            resolved.search.toLowerCase().includes(paperSlug);
          if (isPdfShape && sharesId) {
            addCandidate(resolved.toString());
          }
        } catch {
          // Ignore malformed href
        }
      });
    }
  }

  return discovered.slice(0, 5);
}

interface RawFetchContext {
  expectedTitle: string;
  expectedDoi?: string;
  isAuthoritativeDirectSource: boolean;
  onMismatchRejected?: (rejectedUrl: string, reason: string) => void;
  onOversizedRejected?: (oversizedUrl: string, reason: string) => void;
}

async function tryFetchRawDocument(
  url: string,
  sourceHint: ContentSource,
  ctx: RawFetchContext,
  allowHtmlPdfDiscovery = true
): Promise<RawDownloadResult | null> {
  try {
    const { response, finalUrl, buffer, contentType } = await safeFetch(
      url,
      'application/pdf,text/html,application/xhtml+xml,*/*;q=0.8'
    );
    if (!response.ok || buffer.byteLength === 0) return null;

    const isPdf =
      buffer.byteLength >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';

    if (isPdf) {
      const parsed = await extractRawPdfWithDiagnostics(buffer);

      // Strict PDF Identity Guard: verify strictly against Page 1 (Title Block / Page-1 header DOI)
      const firstPageSample =
        parsed.pageMarkdowns.length > 0 && parsed.pageMarkdowns[0].trim().length > 0
          ? parsed.pageMarkdowns[0]
          : parsed.rawMarkdown.slice(0, 2200);
      const isScannedOrCorrupted =
        parsed.diagnostics.integrityStatus === 'corrupted_encoding' ||
        parsed.diagnostics.integrityStatus === 'scanned_or_empty';

      const identity = verifyPdfMatchesArticle({
        expectedTitle: ctx.expectedTitle,
        expectedDoi: ctx.expectedDoi,
        firstPagesText: firstPageSample,
        inferredTitle: parsed.inferredTitle,
        finalUrl,
        isAuthoritativeDirectSource: ctx.isAuthoritativeDirectSource,
        isScannedOrCorrupted,
      });

      if (!identity.matched) {
        ctx.onMismatchRejected?.(finalUrl, identity.reason);
        return null;
      }

      let source: ContentSource = sourceHint === 'direct_html' ? 'direct_pdf' : sourceHint;
      try {
        const parsedHost = new URL(finalUrl).hostname.toLowerCase();
        if (parsedHost === 'arxiv.org' || parsedHost.endsWith('.arxiv.org')) {
          source = 'arxiv';
        }
      } catch {
        // Keep inferred source
      }

      // Bonus 0-token ground-truth LaTeX path for arXiv papers: probe official arxiv.org/html/<id>
      // while keeping the downloaded original PDF binary intact.
      let finalRawText = parsed.rawText;
      let finalRawMarkdown = parsed.rawMarkdown;
      let finalPageMarkdowns = parsed.pageMarkdowns;
      let finalMarkdownSource = parsed.markdownSource;
      let finalDiagnostics = {
        ...parsed.diagnostics,
        identityMatchScore: identity.score,
      };

      if (parsed.diagnostics.localEngine !== 'docling') {
        const arxivId = extractArxivId({
          url: finalUrl,
          doi: ctx.expectedDoi,
          firstPageText: parsed.pageMarkdowns[0] || parsed.rawMarkdown.slice(0, 1500),
        });
        const arxivHtmlUrl = arxivId ? buildArxivHtmlUrl(arxivId) : null;
        if (arxivHtmlUrl) {
          try {
            const htmlFetch = await safeFetch(arxivHtmlUrl, 'text/html,application/xhtml+xml');
            if (htmlFetch.response.ok && htmlFetch.contentType.includes('text/html')) {
              const convertedHtml = convertArxivLaTeXmlToMarkdown(htmlFetch.buffer.toString('utf-8'));
              if (convertedHtml && convertedHtml.markdown.length >= 400) {
                const htmlAlphaLen = convertedHtml.markdown.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length;
                const pdfAlphaLen = parsed.rawMarkdown.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length;
                const coverageOk = pdfAlphaLen < 200 || htmlAlphaLen >= pdfAlphaLen * 0.92;
                // Anti-regression guard: never replace native PDF Markdown if arXiv HTML drops GFM tables
                const nativeGfmTableCount = (parsed.rawMarkdown.match(/^\|[\s:-]+(?:\|[\s:-]+)+\|\s*$/gm) || []).length;
                const tablesOk = convertedHtml.tableCount >= nativeGfmTableCount;
                if (coverageOk && tablesOk) {
                  finalRawText = convertedHtml.markdown;
                  finalRawMarkdown = convertedHtml.markdown;
                  finalMarkdownSource = 'arxiv_html';
                  finalDiagnostics = {
                    ...finalDiagnostics,
                    localEngine: 'arxiv_html',
                    formulaCount: Math.max(finalDiagnostics.formulaCount || 0, convertedHtml.formulaCount),
                    invalidFormulaCount: convertedHtml.invalidFormulaCount,
                  };
                }
              }
            }
          } catch {
            // arXiv HTML5 unavailable or 404: keep native PDF Markdown transparently
          }
        }
      }

      const visualCount = finalDiagnostics.visualPagesDetected?.length ?? 0;
      const statusNote =
        finalMarkdownSource === 'arxiv_html'
          ? `PDF original + LaTeX oficial via arXiv HTML5 (${finalDiagnostics.pageCount} pág · ${finalRawMarkdown.length.toLocaleString('en-US')} chars · ${finalDiagnostics.formulaCount || 0} fórmulas · 0 tokens).`
          : finalDiagnostics.integrityStatus === 'corrupted_encoding'
          ? `PDF original salvo (${finalDiagnostics.pageCount} pág). Detectados ${finalDiagnostics.corruptedGlyphPct}% de glifos com codificação customizada — páginas sinalizadas para recuperação automática via IA.`
          : finalDiagnostics.integrityStatus === 'scanned_or_empty'
          ? `PDF original salvo (${finalDiagnostics.pageCount} pág), aparentemente escaneado sem camada de texto — páginas sinalizadas para leitura multimodal via IA.`
          : visualCount > 0
          ? `PDF original + Markdown (.md) local (${finalDiagnostics.pageCount} pág · ${visualCount} pág(s) com figuras/tabelas/fórmulas detectadas para refino seletivo com IA).`
          : `PDF original + Markdown (.md) estrutural gerados localmente (${finalDiagnostics.pageCount} pág · ${finalRawMarkdown.length.toLocaleString('en-US')} chars · ${finalDiagnostics.charCoveragePct}% íntegro · 0 tokens).`;

      const inlineBase64 =
        buffer.byteLength <= INLINE_PDF_BASE64_MAX_BYTES
          ? buffer.toString('base64')
          : undefined;

      return {
        status: 'downloaded',
        contentSource: source,
        resolvedUrl: finalUrl,
        hasPdf: true,
        pdfBase64: inlineBase64,
        pdfBuffer: buffer,
        pdfFilename: makeSafePdfFilename(ctx.expectedTitle, finalUrl),
        pdfSizeBytes: buffer.byteLength,
        rawText: finalRawText,
        rawTextLength: finalRawText.length,
        rawMarkdown: finalRawMarkdown,
        rawMarkdownLength: finalRawMarkdown.length,
        pageMarkdowns: finalPageMarkdowns,
        markdownSource: finalMarkdownSource,
        diagnostics: finalDiagnostics,
        note: statusNote,
      };
    }

    // Never save HTML landing/abstract pages as full-text articles.
    // Instead, follow only authoritative citation_pdf_url / official PDF download links.
    if (
      allowHtmlPdfDiscovery &&
      (contentType.includes('text/html') || contentType.includes('application/xhtml'))
    ) {
      const html = buffer.toString('utf-8');
      const discoveredPdfUrls = extractPdfLinksFromHtml(html, finalUrl);
      for (const pdfCandidate of discoveredPdfUrls.slice(0, 4)) {
        if (pdfCandidate === url || pdfCandidate === finalUrl) continue;
        const pdfRes = await tryFetchRawDocument(pdfCandidate, sourceHint, ctx, false);
        if (pdfRes) return pdfRes;
      }
    }

    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('excede o limite')) {
      ctx.onOversizedRejected?.(url, msg);
    }
    return null;
  }
}

async function tryOpenAlexRawLookup(
  doi: string,
  title: string,
  onMismatchRejected?: (rejectedUrl: string, reason: string) => void
): Promise<RawDownloadResult | null> {
  const pdfUrls: string[] = [];
  const landingUrls: string[] = [];

  try {
    let work: Record<string, unknown> | null = null;
    if (doi) {
      const apiUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
      const { response, buffer } = await safeFetch(apiUrl, 'application/json');
      if (response.ok) {
        const candidate = JSON.parse(buffer.toString('utf-8')) as Record<string, unknown>;
        const candidateTitle = typeof candidate.title === 'string' ? candidate.title : '';
        // Guard against corrupted DOI->work mappings in OpenAlex when a title is known
        if (!title || title.trim().length < 12 || !candidateTitle || titleSimilarity(title, candidateTitle) >= 0.72) {
          work = candidate;
        }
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

    const addUrl = (target: string[], val: unknown) => {
      if (typeof val !== 'string' || !/^https?:\/\//i.test(val.trim())) return;
      const trimmed = val.trim();
      for (const derived of deriveDirectPdfUrls(trimmed)) {
        if (!pdfUrls.includes(derived)) pdfUrls.push(derived);
      }
      if (!target.includes(trimmed)) {
        target.push(trimmed);
      }
    };

    const bestOa = work.best_oa_location as Record<string, unknown> | undefined;
    const primaryLoc = work.primary_location as Record<string, unknown> | undefined;
    const openAccess = work.open_access as Record<string, unknown> | undefined;
    const locations = Array.isArray(work.locations)
      ? (work.locations as Array<Record<string, unknown>>)
      : [];

    // Prioritize direct PDF links first so we preserve the original PDF binary whenever available
    addUrl(pdfUrls, bestOa?.pdf_url);
    addUrl(pdfUrls, primaryLoc?.pdf_url);
    for (const loc of locations) {
      if (loc.is_oa) addUrl(pdfUrls, loc.pdf_url);
    }

    addUrl(landingUrls, openAccess?.oa_url);
    addUrl(landingUrls, bestOa?.landing_page_url);
    for (const loc of locations) {
      if (loc.is_oa) addUrl(landingUrls, loc.landing_page_url);
    }
  } catch {
    return null;
  }

  const tried = new Set<string>();
  for (const candidate of [...pdfUrls.slice(0, 4), ...landingUrls.slice(0, 3)]) {
    if (tried.has(candidate)) continue;
    tried.add(candidate);
    const res = await tryFetchRawDocument(
      candidate,
      'openalex_oa',
      {
        expectedTitle: title,
        expectedDoi: doi,
        isAuthoritativeDirectSource: false,
        onMismatchRejected,
      },
      true
    );
    if (res) return res;
  }

  return null;
}

async function tryArxivRawLookup(
  title: string,
  doi: string,
  onMismatchRejected?: (rejectedUrl: string, reason: string) => void
): Promise<RawDownloadResult | null> {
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
      if (titleSimilarity(title, entryTitle) >= 0.85) {
        const idMatch = entryId.match(/arxiv\.org\/abs\/([^\s?#]+)/i);
        if (idMatch?.[1]) matchedArxivId = idMatch[1];
      }
    });

    if (!matchedArxivId) return null;

    // Fetch authentic arXiv PDF binary only (never fall back to abstract HTML)
    const pdfRes = await tryFetchRawDocument(
      `https://arxiv.org/pdf/${matchedArxivId}.pdf`,
      'arxiv',
      {
        expectedTitle: title,
        expectedDoi: doi,
        isAuthoritativeDirectSource: false,
        onMismatchRejected,
      },
      false
    );
    if (pdfRes) return pdfRes;

    return null;
  } catch {
    return null;
  }
}

/**
 * Official CCSD/HAL API lookup fallback: resolves exact `fileMain_s` and `files_s` PDF URLs
 * for any HAL document ID (e.g. hal-05841227) when a direct portal URL needs resolution.
 */
async function tryHalApiRawLookup(
  halId: string,
  title: string,
  doi: string,
  onMismatchRejected?: (rejectedUrl: string, reason: string) => void
): Promise<RawDownloadResult | null> {
  const cleanId = halId.trim().replace(/v\d+$/i, '');
  if (!cleanId) return null;
  try {
    const apiUrl = `https://api.archives-ouvertes.fr/search/?q=halId_s:${encodeURIComponent(
      cleanId
    )}&fl=halId_s,fileMain_s,files_s,uri_s&wt=json`;
    const { response, buffer } = await safeFetch(apiUrl, 'application/json');
    if (!response.ok) return null;
    const data = JSON.parse(buffer.toString('utf-8')) as {
      response?: {
        docs?: Array<{
          fileMain_s?: string;
          files_s?: string[];
          uri_s?: string;
        }>;
      };
    };
    const doc = data.response?.docs?.[0];
    if (!doc) return null;

    const candidates: string[] = [];
    const addCandidate = (u?: string) => {
      if (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) && !candidates.includes(u.trim())) {
        candidates.push(u.trim());
      }
    };
    addCandidate(doc.fileMain_s);
    if (Array.isArray(doc.files_s)) {
      for (const f of doc.files_s) addCandidate(f);
    }

    for (const candidate of candidates.slice(0, 4)) {
      const pdfRes = await tryFetchRawDocument(
        candidate,
        'direct_pdf',
        {
          expectedTitle: title,
          expectedDoi: doi,
          isAuthoritativeDirectSource: true,
          onMismatchRejected,
        },
        false
      );
      if (pdfRes) return pdfRes;
    }
    return null;
  } catch {
    return null;
  }
}

export async function downloadRawArticle(input: {
  title: string;
  doi?: string;
  url?: string;
  resolvedUrl?: string;
}): Promise<RawDownloadResult> {
  const normalizedDoi = normalizeDoi(input.doi);
  const directPdfCandidates: string[] = [];
  const landingCandidates: string[] = [];
  const rejectedMismatches: Array<{ url: string; reason: string }> = [];
  const oversizedRejections: Array<{ url: string; reason: string }> = [];

  const onMismatchRejected = (url: string, reason: string) => {
    rejectedMismatches.push({ url, reason });
    console.warn(`[PDF Identity Guard] Rejected mismatched PDF (${reason}): ${url} for "${input.title}"`);
  };
  const onOversizedRejected = (url: string, reason: string) => {
    oversizedRejections.push({ url, reason });
    console.warn(`[PDF Size Limit] ${reason}: ${url} for "${input.title}"`);
  };

  const pushUnique = (target: string[], u?: string) => {
    if (!u) return;
    const trimmed = u.trim();
    if (/^https?:\/\//i.test(trimmed) && !target.includes(trimmed)) {
      target.push(trimmed);
    }
  };

  // Step 1: Derive direct PDF URLs from the article's original url/DOI first
  for (const derived of deriveDirectPdfUrls(input.url, normalizedDoi)) {
    pushUnique(directPdfCandidates, derived);
  }
  if (input.url) {
    if (isDirectPdfEndpointUrl(input.url)) {
      pushUnique(directPdfCandidates, input.url);
    } else {
      pushUnique(landingCandidates, input.url);
    }
  }
  if (normalizedDoi) {
    const doiUrl = buildDoiUrl(normalizedDoi);
    if (doiUrl) {
      pushUnique(landingCandidates, doiUrl);
    }
  }

  // Secondary fallback: resolvedUrl (e.g. OA PDF link from Discovery, such as .../document)
  // Always validated by the Page-1 Title-Block Identity Guard before acceptance.
  const secondaryResolvedCandidates: string[] = [];
  if (input.resolvedUrl && input.resolvedUrl !== input.url) {
    for (const derived of deriveDirectPdfUrls(input.resolvedUrl)) {
      pushUnique(secondaryResolvedCandidates, derived);
    }
    pushUnique(secondaryResolvedCandidates, input.resolvedUrl);
  }

  // Prioritize known same-host /document or direct PDF resolvedUrl right after derived direct PDFs
  const sameHostDirectResolved: string[] = [];
  const otherResolved: string[] = [];
  let inputHost = '';
  try {
    if (input.url) inputHost = new URL(input.url).hostname.toLowerCase();
  } catch {
    inputHost = '';
  }
  for (const u of secondaryResolvedCandidates) {
    let candHost = '';
    try {
      candHost = new URL(u).hostname.toLowerCase();
    } catch {
      candHost = '';
    }
    if (isDirectPdfEndpointUrl(u) && inputHost && candHost === inputHost) {
      sameHostDirectResolved.push(u);
    } else {
      otherResolved.push(u);
    }
  }

  const tried = new Set<string>();
  for (const url of [...directPdfCandidates, ...sameHostDirectResolved, ...landingCandidates]) {
    if (tried.has(url)) continue;
    tried.add(url);
    const direct = await tryFetchRawDocument(
      url,
      'direct_pdf',
      {
        expectedTitle: input.title,
        expectedDoi: normalizedDoi,
        isAuthoritativeDirectSource: true,
        onMismatchRejected,
        onOversizedRejected,
      },
      true
    );
    if (direct) return direct;
  }

  for (const url of otherResolved) {
    if (tried.has(url)) continue;
    tried.add(url);
    const secondary = await tryFetchRawDocument(
      url,
      'direct_pdf',
      {
        expectedTitle: input.title,
        expectedDoi: normalizedDoi,
        isAuthoritativeDirectSource: false,
        onMismatchRejected,
        onOversizedRejected,
      },
      true
    );
    if (secondary) return secondary;
  }

  // HAL API official fallback when URL/resolvedUrl references a HAL document ID
  const halInfo =
    (input.url ? extractHalDocumentInfo(input.url) : null) ||
    (input.resolvedUrl ? extractHalDocumentInfo(input.resolvedUrl) : null);
  if (halInfo) {
    const halApiRes = await tryHalApiRawLookup(
      halInfo.baseHalId,
      input.title,
      normalizedDoi,
      onMismatchRejected
    );
    if (halApiRes) return halApiRes;
  }

  const oaResult = await tryOpenAlexRawLookup(normalizedDoi, input.title, onMismatchRejected);
  if (oaResult) return oaResult;

  const arxivResult = await tryArxivRawLookup(input.title, normalizedDoi, onMismatchRejected);
  if (arxivResult) return arxivResult;

  const mismatchNote =
    rejectedMismatches.length > 0
      ? `Os ${rejectedMismatches.length} link(s) automático(s) encontrados apontavam para outro documento (título/DOI divergente) e foram bloqueados por segurança. Envie o PDF correto manualmente nesta etapa.`
      : oversizedRejections.length > 0
      ? `O PDF encontrado (${oversizedRejections[0].reason}) excede o limite de download automático (80 MB). Baixe diretamente pelo link OA e envie manualmente se desejar.`
      : 'Nenhum PDF Open Access disponível (link aponta apenas para página de resumo ou paywall). Envie o arquivo PDF manualmente nesta etapa.';

  return {
    status: 'paywall',
    contentSource: 'none',
    rejectedMismatch: rejectedMismatches.length > 0,
    hasPdf: false,
    rawText: '',
    rawTextLength: 0,
    note: mismatchNote,
  };
}
