import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import {
  assertSafePublicUrl,
  extractConclusionFromPdfBuffer,
  extractConclusionFromPlainText,
  scrapeArticleConclusion,
} from './server/scraper.ts';
import { normalizeGeminiModel } from './server/gemini.ts';
import { getActiveAIProvider, getAIProviderStatus } from './server/aiProvider.ts';
import { parseCsvText } from './src/utils/sheetParser.ts';
import type {
  ArticleRecord,
  SheetTabOption,
  ValidationFieldKey,
  ValidationQuestion,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';

app.disable('x-powered-by');
app.use(express.json({ limit: '15mb' }));

// Ephemeral HMAC signing key held strictly in server memory (never written to disk)
const SESSION_SIGNING_KEY = process.env.SESSION_SECRET?.trim()
  ? crypto.createHash('sha256').update(process.env.SESSION_SECRET.trim()).digest()
  : crypto.randomBytes(32);
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CLIENT_HEADER_NAME = 'x-requested-with';
const CLIENT_HEADER_VALUE = 'SintezeSDLC';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB max PDF
  fileFilter: (_req, file, cb) => {
    const isPdf =
      file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      cb(null, true);
    } else {
      cb(new Error('Envie apenas arquivos no formato PDF (.pdf).'));
    }
  },
});

const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{10,120}$/;
const GID_REGEX = /^\d{1,20}$/;
const MAX_GOOGLE_REDIRECTS = 5;
const MAX_SYNTHESIS_ARTICLES = 300;
const MAX_VALIDATION_QUESTIONS = 30;

/**
 * The AI Studio container reverse proxy (Nginx) intercepts HTTP 403, 502, 503, and 504
 * responses and replaces their JSON body with an HTTP 200 HTML page (/forbidden.html or /warmup.html).
 * Remap those codes to non-intercepted HTTP error statuses so /api/* callers always receive valid JSON.
 */
function safeApiErrorStatus(status: number): number {
  if (status === 403) return 422;
  if (status === 502 || status === 503 || status === 504) return 500;
  if (status < 400 || status >= 600) return 500;
  return status;
}

// Baseline defensive HTTP headers (X-Frame-Options intentionally omitted for iframe preview compatibility)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
});

app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function parseAllowedExtraHosts(): Set<string> {
  const hosts = new Set<string>();
  const rawList = [process.env.ALLOWED_ORIGINS || '', process.env.APP_URL || '']
    .join(',')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const entry of rawList) {
    try {
      const parsed = new URL(entry);
      if (parsed.host) hosts.add(parsed.host.toLowerCase());
    } catch {
      if (/^[a-z0-9.-]+(?::\d+)?$/i.test(entry)) {
        hosts.add(entry.toLowerCase());
      }
    }
  }
  return hosts;
}

function getExpectedRequestHosts(req: express.Request): Set<string> {
  const expected = parseAllowedExtraHosts();
  const rawHost = String(req.headers.host || '').trim().toLowerCase();
  if (rawHost) expected.add(rawHost);
  const rawForwarded = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (rawForwarded) expected.add(rawForwarded);
  return expected;
}

function isSameOriginRequest(req: express.Request): boolean {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') {
    return false;
  }

  const expectedHosts = getExpectedRequestHosts(req);
  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return expectedHosts.has(originHost);
    } catch {
      return false;
    }
  }

  const referer = String(req.headers.referer || '').trim();
  if (referer) {
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      return expectedHosts.has(refererHost);
    } catch {
      return false;
    }
  }

  return true;
}

function hasValidClientHeader(req: express.Request): boolean {
  return String(req.headers[CLIENT_HEADER_NAME] || '').trim() === CLIENT_HEADER_VALUE;
}

function mintLocalSessionToken(): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(16).toString('base64url');
  const payload = `v1.${expiresAt}.${nonce}`;
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

function verifyLocalSessionToken(token: string | null): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  const providedBuf = Buffer.from(parts[3]);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function extractBearerToken(req: express.Request): string | null {
  const header = String(req.headers.authorization || '').trim();
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 20 ? token : null;
}

function requireSameOriginAndHeader(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (!isSameOriginRequest(req) || !hasValidClientHeader(req)) {
    return res.status(401).json({
      code: 'origin_not_allowed',
      error: 'Requisição bloqueada pela política de origem local do servidor.',
    });
  }
  return next();
}

function requireLocalSession(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (!isSameOriginRequest(req) || !hasValidClientHeader(req)) {
    return res.status(401).json({
      code: 'origin_not_allowed',
      error: 'Requisição bloqueada pela política de origem local do servidor.',
    });
  }
  const token = extractBearerToken(req);
  if (!verifyLocalSessionToken(token)) {
    return res.status(401).json({
      code: 'session_token_invalid',
      error: 'Sessão local expirada ou ausente. Renovando sessão automaticamente.',
    });
  }
  return next();
}

// Lightweight per-client sliding-window rate limiter for scraping and AI endpoints
const rateLimitBuckets = new Map<string, number[]>();

function createRateLimiter(maxRequests: number, windowMs: number) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const clientKey = String(req.ip || req.socket.remoteAddress || 'local');
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (rateLimitBuckets.get(clientKey) || []).filter((ts) => ts > cutoff);
    if (timestamps.length >= maxRequests) {
      return res.status(429).json({
        error: 'Limite temporário de requisições locais atingido. Aguarde alguns segundos e tente novamente.',
      });
    }
    timestamps.push(now);
    rateLimitBuckets.set(clientKey, timestamps);
    if (rateLimitBuckets.size > 500) {
      for (const [key, list] of rateLimitBuckets.entries()) {
        if (list.every((ts) => ts <= cutoff)) {
          rateLimitBuckets.delete(key);
        }
      }
    }
    return next();
  };
}

const apiRateLimiter = createRateLimiter(120, 60_000);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

// Mint ephemeral in-memory session token for same-origin browser clients
app.post('/api/session/init', requireSameOriginAndHeader, (_req, res) => {
  const session = mintLocalSessionToken();
  return res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    provider: getAIProviderStatus(),
  });
});

// Safe read-only readiness check (never exposes any API key or secret value)
app.get('/api/session/status', requireSameOriginAndHeader, (req, res) => {
  const token = extractBearerToken(req);
  return res.json({
    sessionActive: verifyLocalSessionToken(token),
    provider: getAIProviderStatus(),
  });
});

// Protect all operational API endpoints below with local session + rate limiting
app.use('/api/sheets', requireLocalSession, apiRateLimiter);
app.use('/api/articles', requireLocalSession, apiRateLimiter);
app.use('/api/synthesis', requireLocalSession, apiRateLimiter);

function isGoogleLoginHtml(text: string, finalUrl: string): boolean {
  const lowerUrl = finalUrl.toLowerCase();
  if (lowerUrl.includes('accounts.google.com') || lowerUrl.includes('servicelogin')) {
    return true;
  }
  const head = text.slice(0, 2500).toLowerCase();
  return (
    head.includes('accounts.google.com/servicelogin') ||
    head.includes('<title>sign in - google accounts') ||
    head.includes('<title>fazer login') ||
    head.includes('google drive: sign-in') ||
    head.includes('request access')
  );
}

function decodeJsStringLiteral(raw: string): string {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\')
    .trim();
}

function parsePublicSheetTabsFromHtml(html: string, fallbackGid: string): {
  title: string;
  tabs: SheetTabOption[];
} {
  const $ = cheerio.load(html);
  const rawTitle = $('title').first().text().trim();
  const title =
    rawTitle
      .replace(/\s*[-–—]\s*(Google Sheets|Planilhas Google|Google Drive)\s*$/i, '')
      .trim() || 'Planilha Google Sheets';

  const tabs: SheetTabOption[] = [];
  const seenGids = new Set<string>();

  const addTab = (name: string, gid: string) => {
    const cleanName = name.trim();
    const cleanGid = gid.trim();
    if (!cleanName || !GID_REGEX.test(cleanGid) || seenGids.has(cleanGid)) return;
    seenGids.add(cleanGid);
    tabs.push({ name: cleanName, gid: cleanGid });
  };

  // Strategy 1: Standard Google Sheets htmlview tab menu (#sheet-menu li[id^="sheet-button-"])
  $('#sheet-menu li[id^="sheet-button-"]').each((_, el) => {
    const idAttr = $(el).attr('id') || '';
    const gid = idAttr.replace(/^sheet-button-/, '');
    const name = $(el).find('a').text().trim() || $(el).text().trim();
    addTab(name, gid);
  });

  // Strategy 2: Bootstrap script items.push({name: "...", ..., gid: "..."})
  if (tabs.length === 0) {
    const itemRegex =
      /items\.push\(\s*\{\s*name:\s*"((?:[^"\\]|\\.)+)"[\s\S]{0,400}?gid:\s*"(\d{1,20})"/g;
    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(html)) !== null) {
      addTab(decodeJsStringLiteral(match[1]), match[2]);
    }
  }

  // Fallback for single-sheet documents where Google omits the tab menu bar
  if (tabs.length === 0) {
    tabs.push({
      name: 'Subplanilha principal',
      gid: GID_REGEX.test(fallbackGid) ? fallbackGid : '0',
    });
  }

  return { title, tabs };
}

function isAllowedGoogleSheetsHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'docs.google.com' ||
    host === 'sheets.googleapis.com' ||
    host === 'accounts.google.com' ||
    host === 'www.google.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

async function fetchGooglePublicText(initialUrl: string): Promise<{
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  text: string;
}> {
  const MAX_BYTES = 15 * 1024 * 1024;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_GOOGLE_REDIRECTS; hop++) {
    const parsedUrl = await assertSafePublicUrl(currentUrl);
    if (!isAllowedGoogleSheetsHost(parsedUrl.hostname)) {
      throw new Error('Redirecionamento para domínio externo não permitido ao ler a planilha.');
    }

    // Stop early when Google redirects to accounts.google.com (private sheet)
    if (parsedUrl.hostname.toLowerCase() === 'accounts.google.com') {
      return {
        ok: false,
        status: 403,
        finalUrl: currentUrl,
        contentType: 'text/html',
        text: '',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16000);
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SintezeSDLC/1.0)',
          Accept: 'text/html,text/csv,text/plain,*/*;q=0.8',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(`Redirecionamento sem destino (HTTP ${res.status}).`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_BYTES) {
              reader.cancel().catch(() => {});
              throw new Error('A planilha excede o limite de 15 MB para leitura.');
            }
            chunks.push(value);
          }
        }
      }
      const text = Buffer.concat(chunks).toString('utf-8');
      return {
        ok: res.ok,
        status: res.status,
        finalUrl: res.url || currentUrl,
        contentType: (res.headers.get('content-type') || '').toLowerCase(),
        text,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Limite de redirecionamentos excedido ao consultar o Google Sheets.');
}

// 0A. Public/shared Google Sheets metadata (discovers title and all subsheets/tabs without OAuth)
app.get('/api/sheets/public/metadata', async (req, res) => {
  try {
    const spreadsheetId = String(req.query.spreadsheetId || '').trim();
    const fallbackGid = String(req.query.gid || '').trim();
    if (!SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
      return res.status(400).json({ error: 'ID da planilha do Google Sheets inválido.' });
    }
    if (fallbackGid && !GID_REGEX.test(fallbackGid)) {
      return res.status(400).json({ error: 'Identificador de aba (gid) inválido.' });
    }

    const htmlUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
      spreadsheetId
    )}/htmlview`;
    const fetched = await fetchGooglePublicText(htmlUrl);

    if (
      fetched.status === 401 ||
      fetched.status === 403 ||
      isGoogleLoginHtml(fetched.text, fetched.finalUrl)
    ) {
      return res.status(safeApiErrorStatus(403)).json({
        upstreamStatus: 403,
        error:
          'Esta planilha está privada. No Google Sheets, clique em "Compartilhar" e altere o Acesso geral para "Qualquer pessoa com o link (Leitor)", ou exporte como CSV e importe na aba "CSV Local".',
      });
    }

    if (fetched.status === 404) {
      return res.status(404).json({
        error: 'Planilha não encontrada. Verifique se o link do Google Sheets está correto.',
      });
    }

    if (!fetched.ok) {
      return res.status(safeApiErrorStatus(fetched.status)).json({
        upstreamStatus: fetched.status,
        error: `Não foi possível consultar a planilha compartilhada (HTTP ${fetched.status}).`,
      });
    }

    const { title, tabs } = parsePublicSheetTabsFromHtml(fetched.text, fallbackGid);
    return res.json({ spreadsheetId, title, tabs });
  } catch (err) {
    console.error('Public sheets metadata error:', err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Erro interno ao consultar subplanilhas do link compartilhado.',
    });
  }
});

// 0B. Public/shared Google Sheets values (reads CSV for the selected subsheet gid or name)
app.get('/api/sheets/public/values', async (req, res) => {
  try {
    const spreadsheetId = String(req.query.spreadsheetId || '').trim();
    const gid = String(req.query.gid || '').trim();
    const sheetName = String(req.query.sheetName || '').trim();

    if (!SPREADSHEET_ID_REGEX.test(spreadsheetId)) {
      return res.status(400).json({ error: 'ID da planilha do Google Sheets inválido.' });
    }
    if (gid && !GID_REGEX.test(gid)) {
      return res.status(400).json({ error: 'Identificador de aba (gid) inválido.' });
    }
    if (sheetName.length > 150) {
      return res.status(400).json({ error: 'Nome da aba muito longo.' });
    }

    const candidateUrls: string[] = [];
    if (sheetName && !gid) {
      candidateUrls.push(
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          spreadsheetId
        )}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`
      );
    } else if (gid) {
      candidateUrls.push(
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          spreadsheetId
        )}/export?format=csv&gid=${encodeURIComponent(gid)}`,
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          spreadsheetId
        )}/gviz/tq?tqx=out:csv&gid=${encodeURIComponent(gid)}`
      );
    } else {
      candidateUrls.push(
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          spreadsheetId
        )}/export?format=csv`,
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
          spreadsheetId
        )}/gviz/tq?tqx=out:csv`
      );
    }

    let lastStatus = 500;
    for (const url of candidateUrls) {
      const fetched = await fetchGooglePublicText(url);
      lastStatus = fetched.status;

      if (
        fetched.status === 401 ||
        fetched.status === 403 ||
        isGoogleLoginHtml(fetched.text, fetched.finalUrl)
      ) {
        return res.status(safeApiErrorStatus(403)).json({
          upstreamStatus: 403,
          error:
            'Acesso negado à planilha. Altere o compartilhamento no Google Sheets para "Qualquer pessoa com o link (Leitor)" ou importe via CSV Local.',
        });
      }

      if (fetched.ok && !fetched.contentType.includes('text/html')) {
        const values = parseCsvText(fetched.text);
        return res.json({ values });
      }
    }

    return res.status(lastStatus === 404 ? 404 : 422).json({
      error:
        'Não foi possível ler os dados desta subplanilha. Verifique se a aba selecionada existe e se a planilha está compartilhada para leitura.',
    });
  } catch (err) {
    console.error('Public sheets values error:', err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Erro interno ao ler as linhas da subplanilha compartilhada.',
    });
  }
});

// 1. Scrape article conclusion (Direct HTML/PDF -> OpenAlex OA -> arXiv)
app.post('/api/articles/scrape', async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const doi = String(req.body?.doi || '').trim();
    const url = String(req.body?.url || '').trim();

    if (!title && !doi && !url) {
      return res.status(400).json({ error: 'Informe ao menos título, DOI ou URL do artigo.' });
    }

    const result = await scrapeArticleConclusion({ title, doi, url });
    return res.json(result);
  } catch (err) {
    console.error('Scrape error:', err);
    return res.status(500).json({
      status: 'error',
      contentSource: 'none',
      conclusionText: '',
      note: err instanceof Error ? err.message : 'Falha inesperada durante a raspagem.',
    });
  }
});

// 4. Manual PDF upload for paywalled articles
app.post('/api/articles/upload-pdf', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'Nenhum arquivo PDF enviado.' });
    }

    // Verify PDF magic header (%PDF-) to reject spoofed non-PDF uploads
    if (
      req.file.buffer.byteLength < 5 ||
      req.file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-'
    ) {
      return res.status(400).json({
        error: 'Arquivo inválido: o conteúdo enviado não corresponde a um PDF válido (%PDF-).',
      });
    }

    const extracted = await extractConclusionFromPdfBuffer(req.file.buffer);
    let conclusionText = extracted.conclusion;
    const methodologyText = extracted.methodology || '';
    const resumeText = extracted.resume || '';
    let note = extracted.matchedHeading
      ? 'Conclusão (e seções auxiliares) localizadas e extraídas do PDF enviado.'
      : 'Trecho final pré-referências e seções auxiliares extraídos do PDF enviado.';

    // Fallback to AI native PDF reading if PDF is scanned / image-based
    if (conclusionText.length < 120 && req.file.buffer.byteLength <= 10 * 1024 * 1024) {
      const model = normalizeGeminiModel(req.body?.model);
      const allowFallback = req.body?.allowFallback !== 'false';
      const geminiExtracted = await getActiveAIProvider().extractConclusionFromPdf(
        req.file.buffer.toString('base64'),
        { model, allowFallback }
      );
      if (geminiExtracted.length >= 80) {
        conclusionText = geminiExtracted;
        note = 'Conclusão extraída do PDF com leitura multimodal assistida por IA.';
      }
    }

    if (!conclusionText && !methodologyText && !resumeText) {
      return res.status(422).json({
        error:
          'Não foi possível extrair texto legível deste PDF. Cole os trechos manualmente no painel do artigo.',
      });
    }

    return res.json({
      conclusionText,
      methodologyText: methodologyText || undefined,
      resumeText: resumeText || undefined,
      contentSource: 'manual_pdf',
      note,
    });
  } catch (err) {
    console.error('PDF upload error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao processar o arquivo PDF.',
    });
  }
});

// 5. Analyze & classify a single article strictly in academic English
app.post('/api/articles/analyze', async (req, res) => {
  try {
    const article = req.body?.article;
    if (!article?.title) {
      return res.status(400).json({ error: 'Incomplete article data.' });
    }

    let conclusionText = String(article.conclusionText || '').trim();
    if (!conclusionText && article.useAbstractFallback && article.abstract) {
      conclusionText = String(article.abstract).trim();
    } else if (conclusionText.length > 8500) {
      const narrowed = extractConclusionFromPlainText(conclusionText);
      conclusionText = narrowed.conclusion || conclusionText.slice(0, 8000);
    }

    if (conclusionText.length < 40) {
      return res.status(400).json({
        error: 'Conclusion text is too short or missing. Scrape the article, upload a PDF, or paste the conclusion.',
      });
    }

    const model = normalizeGeminiModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== false;

    const analysis = await getActiveAIProvider().analyzeArticleConclusion(
      {
        title: String(article.title),
        authors: article.authors ? String(article.authors) : undefined,
        year: article.year ? String(article.year) : undefined,
        venue: article.venue ? String(article.venue) : undefined,
        abstract: article.abstract ? String(article.abstract) : undefined,
        keywords: article.keywords ? String(article.keywords) : undefined,
        conclusionText,
      },
      { model, allowFallback }
    );

    return res.json({ analysis });
  } catch (err) {
    console.error('Analyze error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to analyze the article conclusion with Gemini.',
    });
  }
});

// 6. Consolidate all analyzed articles into Tetrad & Table A1-A10 updates
app.post('/api/synthesis/update', async (req, res) => {
  try {
    const articles = Array.isArray(req.body?.articles)
      ? (req.body.articles as ArticleRecord[]).slice(0, MAX_SYNTHESIS_ARTICLES)
      : [];
    const analyzed = articles.filter((a) => a && a.analysis);

    if (analyzed.length === 0) {
      return res.status(400).json({
        error: 'Analise pelo menos um artigo antes de gerar a síntese da Tétrade e Tabela A1–A10.',
      });
    }

    const model = normalizeGeminiModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== false;

    const synthesis = await getActiveAIProvider().synthesizeTetradAndTable(analyzed, {
      model,
      allowFallback,
    });
    return res.json({ synthesis });
  } catch (err) {
    console.error('Synthesis error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao consolidar síntese com Gemini.',
    });
  }
});

// 7. Generic Article Question Validator (Q1, Q2, Qn... across user-selected 0..6 sections)
app.post('/api/articles/validate-questions', async (req, res) => {
  try {
    const article = req.body?.article;
    const rawQuestions = Array.isArray(req.body?.questions)
      ? (req.body.questions as ValidationQuestion[])
      : [];
    const defaultFields = Array.isArray(req.body?.defaultFields)
      ? (req.body.defaultFields as ValidationFieldKey[])
      : [];

    if (!article || typeof article !== 'object') {
      return res.status(400).json({ error: 'Dados do artigo ausentes para validação.' });
    }

    const activeQuestions = rawQuestions
      .filter((q) => q && q.enabled && typeof q.text === 'string' && q.text.trim().length > 0)
      .slice(0, MAX_VALIDATION_QUESTIONS);
    if (activeQuestions.length === 0) {
      return res.status(400).json({
        error: 'Cadastre e ative pelo menos uma pergunta no validador antes de executar.',
      });
    }

    const model = normalizeGeminiModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== false;

    const result = await getActiveAIProvider().validateArticleQuestions(
      {
        article: {
          title: article.title ? String(article.title) : '',
          abstract: article.abstract ? String(article.abstract) : '',
          keywords: article.keywords ? String(article.keywords) : '',
          resumeText: article.resumeText
            ? String(article.resumeText)
            : article.analysisSummary
            ? String(article.analysisSummary)
            : '',
          conclusionText: article.conclusionText ? String(article.conclusionText) : '',
          methodologyText: article.methodologyText ? String(article.methodologyText) : '',
        },
        questions: activeQuestions,
        defaultFields,
      },
      { model, allowFallback }
    );

    return res.json(result);
  } catch (err) {
    console.error('Validate questions error:', err);
    return res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Erro ao validar perguntas do artigo com Gemini.',
    });
  }
});

// Catch-all JSON 404 for unknown API routes (never return HTML to API callers)
app.use('/api', (_req, res) => {
  return res.status(404).json({ error: 'Endpoint da API não encontrado.' });
});

// Unified JSON error handler for Multer, body-parser (400/413), and any /api/* runtime error
app.use(
  (
    err: Error & { status?: number; statusCode?: number; type?: string },
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (res.headersSent) {
      return next(err);
    }
    if (err instanceof multer.MulterError || err.message.includes('PDF')) {
      return res.status(400).json({ error: err.message });
    }
    if (err.type === 'entity.too.large' || err.status === 413) {
      return res.status(413).json({
        error: 'O volume de dados enviado excede o limite do servidor (15 MB). Tente enviar menos artigos por vez.',
      });
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return res.status(400).json({
        error: 'Corpo JSON inválido enviado na requisição ao servidor.',
      });
    }
    if (req.originalUrl.startsWith('/api') || req.path.startsWith('/api')) {
      console.error('Unhandled /api error:', err);
      const rawStatus =
        typeof err.status === 'number' && err.status >= 400 && err.status < 600
          ? err.status
          : typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
          ? err.statusCode
          : 500;
      const safeMsg =
        err.message && !err.message.trim().startsWith('{') && !err.message.includes('<html')
          ? err.message
          : 'Erro interno no servidor ao processar a requisição.';
      return res.status(safeApiErrorStatus(rawStatus)).json({ error: safeMsg });
    }
    return next(err);
  }
);

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection in server:', reason);
});

async function startServer() {
  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  httpServer.requestTimeout = 300000;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`Sinteze SDLC server running on http://${HOST}:${PORT}`);
  });
}

startServer();
