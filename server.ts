import dotenv from 'dotenv';
dotenv.config();
import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import http from 'node:http';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import {
  assemblePageMarkdowns,
  computeMarkdownStructureStats,
  downloadRawArticle,
  extractConclusionFromPdfBuffer,
  extractConclusionFromPlainText,
  extractRawPdfWithDiagnostics,
  extractSectionsFromMarkdown,
  extractSectionsFromPlainText,
  normalizeAcademicSectionText,
  normalizeLatexDelimiters,
  pruneMarkdownBeforeTerminalSections,
  scrapeArticleConclusion,
  slicePdfPages,
  stripAllMarkdownLinks,
} from './server/scraper.ts';
import {
  assertSafePublicUrl,
  MAX_DOI_LENGTH,
  ssrfSafeFetch,
  validatePublicUrlSyntax,
} from './server/ssrfGuard.ts';
import {
  convertPdfToMarkdownWithGemini,
  convertSinglePdfPageToMarkdownWithGemini,
  extractFrameworkFromBasePdf,
  GeminiServiceError,
  normalizeRequestedModel,
  synthesizeCustomView,
  validateArticleUnified,
} from './server/gemini.ts';
import {
  clearProviderVerificationCache,
  enrichCitationsBatch,
  fetchSnowballPapers,
  getVerifiedProvidersAuthStatus,
  searchAcademicPapers,
  verifyProviderApiKey,
} from './server/academicSearch.ts';
import { probeDoclingServer } from './server/doclingClient.ts';
import {
  doclingManager,
  readDoclingState,
  validateModelsSource,
  writeDoclingState,
} from './server/doclingManager.ts';
import { evaluateAiPageReplacement } from './server/markdownPostProcess.ts';
import { getActiveAIProvider, getAIProviderStatus } from './server/aiProvider.ts';
import {
  CredentialValidationError,
  describeCredential,
  getCredentialFilePath,
  isCredentialName,
  PLAIN_SETTING_NAMES,
  SECRET_CREDENTIAL_NAMES,
  updateStoredCredentials,
  type CredentialName,
  type CredentialPublicInfo,
} from './server/credentialStore.ts';
import {
  detectLocalServers,
  getActiveProviderConfig,
  getActiveProviderId,
  isAIEnabled,
  isAIProviderId,
  listProviderModels,
  providerSupportsPdfInput,
  testProviderConnection,
  type CredentialOverrides,
} from './server/llmProviders.ts';
import {
  checkSameOriginRequest,
  isContainerEnvironment,
  isLoopbackAddress,
  resolveBindHost,
} from './server/localSecurity.ts';
import { parseCsvText } from './src/utils/sheetParser.ts';
import type {
  ArticleRecord,
  CoherenceCriterion,
  CustomSynthesisView,
  PublisherFilter,
  SearchProviderId,
  SearchSortMode,
  SheetTabOption,
  ValidationFieldKey,
  ValidationQuestion,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 15547);
const IS_CONTAINER_ENV = isContainerEnvironment();
// Default to 127.0.0.1 for local open-source usage so devices on the same LAN cannot reach the API.
// Set HOST=0.0.0.0 or PAPYR_ALLOW_REMOTE=true explicitly if remote access is desired.
const HOST = resolveBindHost();

app.disable('x-powered-by');
app.use(express.json({ limit: '15mb' }));

// Ephemeral HMAC signing key held strictly in server memory (never written to disk)
const SESSION_SIGNING_KEY = process.env.SESSION_SECRET?.trim()
  ? crypto.createHash('sha256').update(process.env.SESSION_SECRET.trim()).digest()
  : crypto.randomBytes(32);
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CLIENT_HEADER_NAME = 'x-requested-with';
const CLIENT_HEADER_VALUE = 'Papyr';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 80 * 1024 * 1024 }, // 80 MB max PDF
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

// Bounded ephemeral in-memory cache for large downloaded PDFs (> 18 MB) so responses & AI refinement
// never exceed Cloud Run's 32 MB HTTP/1.1 body limit.
const PDF_CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
const PDF_CACHE_MAX_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB cap
const PDF_CACHE_MAX_ENTRIES = 6;
const PDF_CHUNK_MAX_BYTES = 12 * 1024 * 1024; // 12 MB per binary chunk
const cachedDownloadPdfs = new Map<string, { buffer: Buffer; expiresAt: number }>();

function pruneCachedDownloadPdfs(): void {
  const now = Date.now();
  let totalBytes = 0;
  for (const [token, entry] of cachedDownloadPdfs.entries()) {
    if (entry.expiresAt <= now) {
      cachedDownloadPdfs.delete(token);
    } else {
      totalBytes += entry.buffer.byteLength;
    }
  }
  while (
    cachedDownloadPdfs.size > PDF_CACHE_MAX_ENTRIES ||
    totalBytes > PDF_CACHE_MAX_TOTAL_BYTES
  ) {
    const oldestKey = cachedDownloadPdfs.keys().next().value;
    if (!oldestKey) break;
    const evicted = cachedDownloadPdfs.get(oldestKey);
    cachedDownloadPdfs.delete(oldestKey);
    if (evicted) totalBytes -= evicted.buffer.byteLength;
  }
}

function putCachedDownloadPdf(buffer: Buffer): string {
  pruneCachedDownloadPdfs();
  const token = crypto.randomUUID();
  cachedDownloadPdfs.set(token, {
    buffer,
    expiresAt: Date.now() + PDF_CACHE_TTL_MS,
  });
  pruneCachedDownloadPdfs();
  return token;
}

function getCachedDownloadPdf(token: string): Buffer | null {
  const clean = token.trim();
  if (!clean) return null;
  const entry = cachedDownloadPdfs.get(clean);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cachedDownloadPdfs.delete(clean);
    return null;
  }
  return entry.buffer;
}

const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{10,120}$/;
const GID_REGEX = /^\d{1,20}$/;
const MAX_GOOGLE_REDIRECTS = 5;
const MAX_SYNTHESIS_ARTICLES = 300;
const MAX_VALIDATION_QUESTIONS = 30;

/**
 * Some container reverse proxies intercept HTTP 403, 502, 503, and 504
 * responses and replace their JSON body with an HTML error page.
 * Remap those codes to non-intercepted HTTP error statuses so /api/* callers always receive valid JSON.
 */
function safeApiErrorStatus(status: number): number {
  if (status === 403) return 422;
  if (status === 502 || status === 503 || status === 504) return 500;
  if (status < 400 || status >= 600) return 500;
  return status;
}

function createResponseAbortSignal(res: express.Response): AbortSignal {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.once('close', onClose);
  res.once('finish', () => {
    res.off('close', onClose);
  });
  return controller.signal;
}

function sendGeminiRouteError(
  res: express.Response,
  label: string,
  err: unknown,
  fallbackMessage: string
) {
  if (res.writableEnded || res.destroyed || (err instanceof Error && err.name === 'AbortError')) {
    return res.end();
  }
  const message = err instanceof Error && err.message ? err.message : fallbackMessage;
  if (err instanceof GeminiServiceError && err.isTransient) {
    console.warn(`[${label}] Transient Gemini upstream error (${err.statusCode}): ${message}`);
    return res.status(429).json({ error: message, retryable: true });
  }
  console.error(`${label}:`, err);
  const status = err instanceof GeminiServiceError ? safeApiErrorStatus(err.statusCode) : 500;
  return res.status(status).json({
    error: message,
    ...(status === 409 ? { code: 'ai_disabled' } : {}),
  });
}

// Baseline defensive HTTP headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (!IS_CONTAINER_ENV) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self'; object-src 'none'; base-uri 'self'"
    );
  }
  next();
});

app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function isSameOriginRequest(req: express.Request): boolean {
  return checkSameOriginRequest(req, { isContainerEnv: IS_CONTAINER_ENV }).ok;
}

function isAllowedClientAddress(req: express.Request): boolean {
  if (IS_CONTAINER_ENV || HOST === '0.0.0.0') {
    return true;
  }
  return isLoopbackAddress(req.socket?.remoteAddress);
}

function hasValidClientHeader(req: express.Request): boolean {
  const val = String(req.headers[CLIENT_HEADER_NAME] || '').trim();
  return val === CLIENT_HEADER_VALUE || val === 'SintezeSDLC';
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
  if (!isAllowedClientAddress(req) || !isSameOriginRequest(req) || !hasValidClientHeader(req)) {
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
  if (!isAllowedClientAddress(req) || !isSameOriginRequest(req) || !hasValidClientHeader(req)) {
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

const RATE_LIMIT_MESSAGE = {
  error: 'Limite temporário de requisições locais atingido. Aguarde alguns segundos e tente novamente.',
};

// Generous local-first rate limits: prevents runaway loops / floods without blocking
// batch PDF imports (100+ files), binary PDF chunk transfers, or 1s Docling status polling.
const apiRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 1_500,
  standardHeaders: false,
  legacyHeaders: false,
  validate: false,
  message: RATE_LIMIT_MESSAGE,
});

const spaFallbackLimiter = rateLimit({
  windowMs: 60_000,
  limit: 1_500,
  standardHeaders: false,
  legacyHeaders: false,
  validate: false,
  message: RATE_LIMIT_MESSAGE,
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

// Rate-limit all /api endpoints below BEFORE session/origin checks and upstream calls
app.use('/api', apiRateLimiter);

// Mint ephemeral in-memory session token for same-origin browser clients
app.post('/api/session/init', requireSameOriginAndHeader, (_req, res) => {
  dotenv.config();
  const session = mintLocalSessionToken();
  return res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    provider: getAIProviderStatus(),
  });
});

// Safe read-only readiness check (never exposes any API key or secret value)
app.get('/api/session/status', requireSameOriginAndHeader, (req, res) => {
  dotenv.config();
  const token = extractBearerToken(req);
  return res.json({
    sessionActive: verifyLocalSessionToken(token),
    provider: getAIProviderStatus(),
  });
});

// Protect all operational API endpoints below with local session
app.use('/api/credentials', requireLocalSession);
app.use('/api/ai', requireLocalSession);
app.use('/api/pdf', requireLocalSession);
app.use('/api/sheets', requireLocalSession);
app.use('/api/search', requireLocalSession);
app.use('/api/articles', requireLocalSession);
app.use('/api/framework', requireLocalSession);
app.use('/api/synthesis', requireLocalSession);

function buildCredentialsPublicSnapshot(): {
  provider: ReturnType<typeof getAIProviderStatus>;
  storagePath: string;
  credentials: Record<CredentialName, CredentialPublicInfo>;
} {
  const credentials = {} as Record<CredentialName, CredentialPublicInfo>;
  for (const name of [...PLAIN_SETTING_NAMES, ...SECRET_CREDENTIAL_NAMES]) {
    credentials[name] = describeCredential(name);
  }
  return {
    provider: getAIProviderStatus(),
    storagePath: getCredentialFilePath(),
    credentials,
  };
}

// Read-only credential status (never returns raw API keys)
app.get('/api/credentials/status', (_req, res) => {
  dotenv.config();
  return res.json(buildCredentialsPublicSnapshot());
});

// Save or clear credentials in the server-local 0600 credentials file
app.post('/api/credentials', (req, res) => {
  try {
    const rawUpdates = req.body?.updates;
    if (!rawUpdates || typeof rawUpdates !== 'object' || Array.isArray(rawUpdates)) {
      return res.status(400).json({ error: 'Payload "updates" inválido.' });
    }
    const updates = rawUpdates as Record<string, unknown>;
    if ('AI_PROVIDER' in updates && updates.AI_PROVIDER !== null && updates.AI_PROVIDER !== '') {
      if (!isAIProviderId(updates.AI_PROVIDER)) {
        return res.status(400).json({ error: 'Provedor de IA não suportado.' });
      }
    }
    updateStoredCredentials(updates);
    clearProviderVerificationCache();
    return res.json({
      ok: true,
      ...buildCredentialsPublicSnapshot(),
    });
  } catch (err) {
    if (err instanceof CredentialValidationError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('Failed to update local credentials:', err instanceof Error ? err.message : 'unknown error');
    return res.status(500).json({ error: 'Não foi possível salvar as credenciais no servidor local.' });
  }
});

// Actively probes the upstream AI provider to verify credential retrieval and acceptance
app.post('/api/credentials/test', async (req, res) => {
  try {
    const requestedProvider = req.body?.provider;
    const providerId =
      requestedProvider !== undefined && requestedProvider !== ''
        ? isAIProviderId(requestedProvider)
          ? requestedProvider
          : null
        : getActiveProviderId();
    if (!providerId) {
      return res.status(400).json({ error: 'Provedor de IA inválido para teste.' });
    }

    const overrides: CredentialOverrides = {};
    const rawOverrides = req.body?.overrides;
    if (rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides)) {
      for (const [key, val] of Object.entries(rawOverrides as Record<string, unknown>)) {
        if (isCredentialName(key) && typeof val === 'string' && val.trim()) {
          overrides[key] = val.trim();
        }
      }
    }

    const result = await testProviderConnection(providerId, overrides);
    return res.json(result);
  } catch (err) {
    console.error('Credential test failed:', err instanceof Error ? err.message : 'unknown error');
    return res.status(500).json({ error: 'Falha ao testar a credencial com o provedor selecionado.' });
  }
});

// Lists catalog + live-discovered models for the active or requested AI provider
app.get('/api/ai/models', async (req, res) => {
  try {
    const rawProvider = typeof req.query.provider === 'string' ? req.query.provider.trim().toLowerCase() : '';
    const providerId = rawProvider
      ? isAIProviderId(rawProvider)
        ? rawProvider
        : null
      : getActiveProviderId();
    if (!providerId) {
      return res.status(400).json({ error: 'Provedor de IA inválido.' });
    }
    const payload = await listProviderModels(providerId);
    return res.json(payload);
  } catch (err) {
    console.error('Failed to list AI models:', err instanceof Error ? err.message : 'unknown error');
    return res.status(500).json({ error: 'Não foi possível listar os modelos do provedor.' });
  }
});

// Auto-detects local OpenAI-compatible servers (strictly hardcoded loopback: Ollama & LM Studio)
app.post('/api/ai/local/detect', async (_req, res) => {
  try {
    const servers = await detectLocalServers();
    return res.json({ servers });
  } catch (err) {
    console.error('Local server auto-detection failed:', err instanceof Error ? err.message : 'unknown error');
    return res.status(500).json({ error: 'Falha ao detectar servidores locais de IA.' });
  }
});

// Optional local IBM Docling: opt-in, requirements preflight and one-click activation.
// Everything here is loopback-only and runs behind the local session + rate limiter above.
const doclingActionLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: false,
  legacyHeaders: false,
  validate: false,
  message: RATE_LIMIT_MESSAGE,
});

app.get('/api/pdf/docling/status', (_req, res) => {
  return res.json(doclingManager.getStatus());
});

// Manual check of the user's own server (does not require the opt-in to be enabled)
app.post('/api/pdf/docling/detect', async (_req, res) => {
  try {
    const status = await probeDoclingServer({ forceRefresh: true, ignoreOptIn: true });
    return res.json(status);
  } catch {
    return res.json({ available: false, baseUrl: null });
  }
});

// Verifies every requirement (Python, safe path, disk, PyPI, Hugging Face, port) without installing anything
app.post('/api/pdf/docling/preflight', doclingActionLimiter, async (_req, res) => {
  try {
    const result = await doclingManager.preflight();
    return res.json({ ...result, status: doclingManager.getStatus() });
  } catch {
    return res.status(500).json({ error: 'Falha ao verificar os requisitos do Docling.' });
  }
});

// Starts the one-click activation in the background; poll /status for progress.
// Optional body { modelsSource }: absolute path of a weights folder downloaded on another network.
app.post('/api/pdf/docling/enable', doclingActionLimiter, (req, res) => {
  const rawSource: unknown = req.body?.modelsSource;
  let modelsSource: string | undefined;
  if (rawSource !== undefined && rawSource !== null && rawSource !== '') {
    const status = doclingManager.getStatus();
    const checked = validateModelsSource(
      rawSource,
      path.join(status.homeDir, 'models'),
      status.homeDir
    );
    if (!checked.ok) {
      return res.status(400).json({ error: checked.detail });
    }
    modelsSource = checked.resolved;
  }
  if (!doclingManager.startActivation({ modelsSource })) {
    return res.status(409).json({ error: 'Já existe uma ativação do Docling em andamento.' });
  }
  return res.status(202).json(doclingManager.getStatus());
});

app.post('/api/pdf/docling/cancel', (_req, res) => {
  return res.json({ cancelled: doclingManager.cancel(), status: doclingManager.getStatus() });
});

// Turns Docling off (stops the managed server); the native extractor keeps working
app.post('/api/pdf/docling/disable', async (_req, res) => {
  try {
    doclingManager.cancel();
    await doclingManager.disable();
    return res.json(doclingManager.getStatus());
  } catch {
    return res.status(500).json({ error: 'Falha ao desativar o Docling.' });
  }
});

// Opt-in for a server the user runs by hand (address comes from DOCLING_BASE_URL, loopback only)
app.post('/api/pdf/docling/external', async (req, res) => {
  try {
    const enable = req.body?.enabled === true;
    if (!enable) {
      writeDoclingState({ enabled: false, mode: 'external' });
      return res.json(doclingManager.getStatus());
    }
    const probe = await probeDoclingServer({ forceRefresh: true, ignoreOptIn: true });
    if (!probe.available || !probe.baseUrl) {
      return res.status(400).json({
        error: 'Nenhum servidor Docling respondeu no endereço informado. Inicie o docling-serve e tente novamente.',
      });
    }
    writeDoclingState({ enabled: true, mode: 'external', baseUrl: probe.baseUrl });
    return res.json(doclingManager.getStatus());
  } catch {
    return res.status(500).json({ error: 'Falha ao configurar o Docling externo.' });
  }
});

function isGoogleLoginHtml(text: string, finalUrl: string): boolean {
  try {
    const parsed = new URL(finalUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'accounts.google.com' || parsed.pathname.toLowerCase().includes('/servicelogin')) {
      return true;
    }
  } catch {
    // Ignore malformed finalUrl and fall back to HTML head inspection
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
      const res = await ssrfSafeFetch(parsedUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; Papyr/1.0; +https://github.com/drayonrichard/Papyr)',
          Accept: 'text/html,text/csv,text/plain,*/*;q=0.8',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(`Redirecionamento sem destino (HTTP ${res.status}).`);
        }
        currentUrl = new URL(location, parsedUrl).toString();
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
    const rawTitle = req.body?.title;
    const rawDoi = req.body?.doi;
    const rawUrl = req.body?.url;

    const isOptionalString = (v: unknown): v is string | undefined | null =>
      v === undefined || v === null || typeof v === 'string';

    if (!isOptionalString(rawTitle) || !isOptionalString(rawDoi) || !isOptionalString(rawUrl)) {
      return res.status(400).json({ error: 'Os campos title, doi e url devem ser strings.' });
    }

    const title = (rawTitle || '').trim();
    const doi = (rawDoi || '').trim();
    const url = (rawUrl || '').trim();

    if (!title && !doi && !url) {
      return res.status(400).json({ error: 'Informe ao menos título, DOI ou URL do artigo.' });
    }

    if (title.length > 1000) {
      return res.status(400).json({ error: 'O título excede o limite de 1000 caracteres.' });
    }
    if (doi.length > MAX_DOI_LENGTH) {
      return res.status(400).json({ error: `O DOI excede o limite de ${MAX_DOI_LENGTH} caracteres.` });
    }
    if (url.length > 2048) {
      return res.status(400).json({ error: 'A URL excede o limite de 2048 caracteres.' });
    }

    let safeUrlInput = '';
    let urlRejection = '';
    if (url) {
      try {
        validatePublicUrlSyntax(url);
        safeUrlInput = url;
      } catch (validationErr) {
        urlRejection =
          validationErr instanceof Error
            ? validationErr.message
            : 'URL inválida ou bloqueada por segurança.';
      }
    }

    // Blocked/invalid URL as the only identifier -> 400. Otherwise, fall back to DOI/title.
    if (!safeUrlInput && !title && !doi) {
      return res.status(400).json({
        error: urlRejection || 'Informe ao menos título, DOI ou URL válida do artigo.',
      });
    }

    const result = await scrapeArticleConclusion({ title, doi, url: safeUrlInput });
    if (urlRejection && /^[a-z][a-z0-9+.-]*:/i.test(url)) {
      result.note = `URL ignorada (${urlRejection}) ${result.note}`.trim();
    }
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

// 1b. Pure raw article download (Stage 2: Original PDF + 100% Full Raw Text, ZERO AI / ZERO section slicing)
app.post('/api/articles/download-raw', async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const doi = String(req.body?.doi || '').trim();
    const url = String(req.body?.url || '').trim();
    const resolvedUrl = String(req.body?.resolvedUrl || '').trim();

    if (!title && !doi && !url && !resolvedUrl) {
      return res.status(400).json({ error: 'Informe ao menos título, DOI ou URL do artigo.' });
    }

    const result = await downloadRawArticle({ title, doi, url, resolvedUrl });
    const { pdfBuffer, ...serializable } = result;
    if (serializable.hasPdf && pdfBuffer && !serializable.pdfBase64) {
      // Large PDF (> 18 MB): return an ephemeral token so the client fetches it in safe binary chunks
      const pdfToken = putCachedDownloadPdf(pdfBuffer);
      return res.json({
        ...serializable,
        pdfToken,
        pdfSizeBytes: pdfBuffer.byteLength,
      });
    }
    return res.json(serializable);
  } catch (err) {
    console.error('Raw download error:', err);
    return res.status(500).json({
      status: 'error',
      contentSource: 'none',
      hasPdf: false,
      rawText: '',
      rawTextLength: 0,
      note: err instanceof Error ? err.message : 'Falha inesperada durante o download bruto.',
    });
  }
});

// 1b-2. Safe binary chunked download for large PDFs (> 18 MB) fetched by download-raw
app.get('/api/articles/pdf-chunk/:token', (req, res) => {
  const token = String(req.params?.token || '').trim();
  const buffer = getCachedDownloadPdf(token);
  if (!buffer) {
    return res.status(404).json({
      error: 'PDF temporário expirado ou não encontrado no servidor. Baixe o artigo novamente.',
    });
  }
  const totalSize = buffer.byteLength;
  const rawOffset = Number(req.query?.offset ?? 0);
  const rawLength = Number(req.query?.length ?? PDF_CHUNK_MAX_BYTES);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(Math.floor(rawOffset), totalSize) : 0;
  const length =
    Number.isFinite(rawLength) && rawLength > 0
      ? Math.min(Math.floor(rawLength), PDF_CHUNK_MAX_BYTES, Math.max(totalSize - offset, 0))
      : Math.min(PDF_CHUNK_MAX_BYTES, Math.max(totalSize - offset, 0));

  const slice = buffer.subarray(offset, offset + length);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Total-Size', String(totalSize));
  res.setHeader('X-Chunk-Offset', String(offset));
  res.setHeader('X-Chunk-Length', String(slice.byteLength));
  return res.status(200).send(slice);
});

// 1c. Local zero-token PDF -> Markdown upload parsing (Stage 2: Original PDF + Structured .MD, ZERO AI)
app.post('/api/articles/parse-raw-pdf', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'Nenhum arquivo PDF enviado.' });
    }

    if (
      req.file.buffer.byteLength < 5 ||
      req.file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-'
    ) {
      return res.status(400).json({
        error: 'Arquivo inválido: o conteúdo enviado não corresponde a um PDF válido (%PDF-).',
      });
    }

    const parsed = await extractRawPdfWithDiagnostics(req.file.buffer);
    const diag = parsed.diagnostics;
    const visualCount = diag.visualPagesDetected?.length ?? 0;
    const note =
      diag.integrityStatus === 'corrupted_encoding'
        ? `PDF salvo (${diag.pageCount} pág). Detectados ${diag.corruptedGlyphPct}% de glifos com fonte corrompida — páginas sinalizadas para recuperação automática via IA.`
        : diag.integrityStatus === 'scanned_or_empty'
        ? `PDF salvo (${diag.pageCount} pág), sem camada de texto legível — páginas sinalizadas para leitura multimodal via IA.`
        : visualCount > 0
        ? `PDF original + Markdown (.md) local (${diag.pageCount} pág · ${visualCount} pág(s) com figuras/tabelas/fórmulas detectadas para refino seletivo com IA).`
        : `PDF original + Markdown (.md) estrutural gerados localmente (${diag.pageCount} pág · ${parsed.rawMarkdownLength.toLocaleString('en-US')} chars · ${diag.charCoveragePct}% íntegro · 0 tokens).`;

    return res.json({
      rawText: parsed.rawText,
      rawTextLength: parsed.rawTextLength,
      rawMarkdown: parsed.rawMarkdown,
      rawMarkdownLength: parsed.rawMarkdownLength,
      pageMarkdowns: parsed.pageMarkdowns,
      markdownSource: parsed.markdownSource,
      diagnostics: diag,
      inferredTitle: parsed.inferredTitle || undefined,
      inferredAbstract: parsed.inferredAbstract || undefined,
      inferredDoi: parsed.inferredDoi || undefined,
      pdfSizeBytes: req.file.buffer.byteLength,
      contentSource: 'manual_pdf',
      note,
    });
  } catch (err) {
    console.error('Raw PDF parse error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao ler o arquivo PDF.',
    });
  }
});

// 1c-1b. Selective page-only multimodal PDF -> Markdown refinement (sends ONLY flagged visual/table/formula/corrupted pages)
app.post('/api/articles/refine-pdf-pages-ai', upload.single('pdf'), async (req, res) => {
  try {
    const pdfToken = typeof req.body?.pdfToken === 'string' ? req.body.pdfToken.trim() : '';
    const pdfBuffer = req.file?.buffer || (pdfToken ? getCachedDownloadPdf(pdfToken) : null);

    if (!pdfBuffer) {
      return res.status(400).json({ error: 'Nenhum arquivo PDF enviado para refinamento seletivo.' });
    }

    if (
      pdfBuffer.byteLength < 5 ||
      pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-'
    ) {
      return res.status(400).json({
        error: 'Arquivo inválido: o conteúdo enviado não corresponde a um PDF válido (%PDF-).',
      });
    }

    const model = normalizeRequestedModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== 'false';

    let requestedPages: number[] = [];
    if (typeof req.body?.pageNumbers === 'string' && req.body.pageNumbers.trim()) {
      try {
        const parsedNums = JSON.parse(req.body.pageNumbers);
        if (Array.isArray(parsedNums)) {
          requestedPages = parsedNums
            .map((n) => Math.floor(Number(n)))
            .filter((n) => Number.isFinite(n) && n >= 1);
        }
      } catch {
        // Auto-detect below
      }
    }

    let existingPageMarkdowns: string[] = [];
    if (typeof req.body?.pageMarkdowns === 'string' && req.body.pageMarkdowns.trim()) {
      try {
        const parsedPages = JSON.parse(req.body.pageMarkdowns);
        if (Array.isArray(parsedPages)) {
          existingPageMarkdowns = parsedPages.map((p) => String(p || ''));
        }
      } catch {
        // Rebuild locally below
      }
    }

    let existingVisualSignals: Array<{ pageNumber: number; reasons: string[]; imageOpsCount?: number }> = [];
    if (typeof req.body?.visualPagesDetected === 'string' && req.body.visualPagesDetected.trim()) {
      try {
        const parsedSignals = JSON.parse(req.body.visualPagesDetected);
        if (Array.isArray(parsedSignals)) {
          existingVisualSignals = parsedSignals;
        }
      } catch {
        // Auto-detect below
      }
    }

    let baselineDiag: unknown = null;
    let totalPages = existingPageMarkdowns.length;
    if (existingPageMarkdowns.length === 0 || requestedPages.length === 0) {
      const localBaseline = await extractRawPdfWithDiagnostics(pdfBuffer);
      if (existingPageMarkdowns.length === 0) {
        existingPageMarkdowns = localBaseline.pageMarkdowns;
      }
      totalPages = localBaseline.diagnostics.pageCount;
      baselineDiag = localBaseline.diagnostics;
      if (existingVisualSignals.length === 0 && localBaseline.diagnostics.visualPagesDetected) {
        existingVisualSignals = localBaseline.diagnostics.visualPagesDetected;
      }
      if (requestedPages.length === 0) {
        requestedPages = (localBaseline.diagnostics.visualPagesDetected || []).map((s) => s.pageNumber);
      }
    }

    const uniquePages = Array.from(
      new Set(requestedPages.filter((n) => n >= 1 && n <= Math.max(totalPages, 1)))
    ).sort((a, b) => a - b);

    const activeProviderCfg = getActiveProviderConfig();
    const canRunPdfAi = isAIEnabled(activeProviderCfg) && providerSupportsPdfInput(activeProviderCfg.id);

    if (uniquePages.length === 0 || !canRunPdfAi) {
      const fallbackMd = assemblePageMarkdowns(existingPageMarkdowns);
      const structure = computeMarkdownStructureStats(fallbackMd);
      const skipNote = !isAIEnabled(activeProviderCfg)
        ? 'Modo sem IA ativo — mantido Markdown 100% local (0 tokens).'
        : !providerSupportsPdfInput(activeProviderCfg.id)
        ? 'Provedor local (Ollama / LM Studio) não aceita PDF multimodal diretamente — mantido Markdown 100% local.'
        : 'Nenhuma página com figuras, tabelas complexas, fórmulas ou fontes corrompidas foi detectada — mantido 100% local (0 tokens).';
      return res.json({
        rawText: fallbackMd,
        rawTextLength: fallbackMd.length,
        rawMarkdown: fallbackMd,
        rawMarkdownLength: fallbackMd.length,
        pageMarkdowns: existingPageMarkdowns,
        markdownSource: 'local_library',
        refinedPages: [],
        diagnostics: baselineDiag || {
          pageCount: totalPages || 1,
          extractedPages: totalPages || 1,
          pdfStreamNonWsChars: fallbackMd.replace(/\s+/g, '').length,
          extractedNonWsChars: fallbackMd.replace(/\s+/g, '').length,
          charCoveragePct: 100,
          corruptedGlyphCount: 0,
          corruptedGlyphPct: 0,
          integrityStatus: 'ok',
          headingCount: structure.headingCount,
          tableRowCount: structure.tableRowCount,
          formulaCount: structure.formulaCount,
          visualPagesDetected: existingVisualSignals,
          aiRefinedPages: [],
        },
        note: skipNote,
      });
    }

    const signal = createResponseAbortSignal(res);
    const pageLoopController = new AbortController();
    const onClientAbort = () => pageLoopController.abort();
    signal.addEventListener('abort', onClientAbort, { once: true });

    const reasonsByPage: Record<number, string[]> = {};
    for (const sig of existingVisualSignals) {
      if (sig && typeof sig.pageNumber === 'number' && Array.isArray(sig.reasons)) {
        reasonsByPage[sig.pageNumber] = sig.reasons;
      }
    }

    const CONCURRENCY = 2;
    const mergedPages = [...existingPageMarkdowns];
    const refinedPagesSet = new Set<number>();
    const failedPages: number[] = [];
    let lastModelUsed: string = model;
    let firstFatalError: unknown = null;
    let extraLinksRemoved = 0;

    let cursor = 0;
    const worker = async () => {
      while (!pageLoopController.signal.aborted) {
        const idx = cursor++;
        if (idx >= uniquePages.length) return;
        const pageNum = uniquePages[idx];
        try {
          // Slice strictly 1 physical page so LaTeX & page mapping are 100% exact (zero JSON escaping!)
          const targetIdx = pageNum - 1;
          const localPageDraft = targetIdx >= 0 && targetIdx < mergedPages.length ? mergedPages[targetIdx] : '';
          const { pdfBuffer: singlePagePdf } = await slicePdfPages(pdfBuffer, [pageNum]);
          if (pageLoopController.signal.aborted) return;
          const { markdown: rawPageMd, modelUsed } =
            await convertSinglePdfPageToMarkdownWithGemini(
              singlePagePdf.toString('base64'),
              pageNum,
              reasonsByPage[pageNum] || [],
              { model, allowFallback, signal: pageLoopController.signal },
              localPageDraft
            );
          if (pageLoopController.signal.aborted) return;
          lastModelUsed = modelUsed;
          const { markdown: unlinkedPageMd, removedCount } = stripAllMarkdownLinks(rawPageMd);
          extraLinksRemoved += removedCount;
          const evaluated = evaluateAiPageReplacement({
            localPageMd: localPageDraft,
            rawAiPageMd: unlinkedPageMd,
          });
          if (!evaluated.accepted) {
            failedPages.push(pageNum);
            console.warn(
              `[Selective Page AI] Rejected page ${pageNum} replacement (${evaluated.reason}); keeping local Markdown.`
            );
            continue;
          }
          if (targetIdx >= 0 && targetIdx < mergedPages.length && evaluated.markdown.trim().length > 0) {
            mergedPages[targetIdx] = evaluated.markdown.trim();
            refinedPagesSet.add(pageNum);
          }
        } catch (pageErr) {
          if (pageLoopController.signal.aborted || (pageErr instanceof Error && pageErr.name === 'AbortError')) {
            return;
          }
          failedPages.push(pageNum);
          if (!firstFatalError) firstFatalError = pageErr;
          console.warn(
            `[Selective Page AI] Failed page ${pageNum} (keeping local Markdown for this page):`,
            pageErr instanceof Error ? pageErr.message : pageErr
          );
          // Abort remaining pages immediately on non-transient auth/model errors (401/403/404/409)
          if (
            pageErr instanceof GeminiServiceError &&
            !pageErr.isTransient &&
            (pageErr.statusCode === 401 ||
              pageErr.statusCode === 403 ||
              pageErr.statusCode === 404 ||
              pageErr.statusCode === 409)
          ) {
            pageLoopController.abort();
            return;
          }
        }
      }
    };

    const workerCount = Math.min(CONCURRENCY, uniquePages.length);
    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      signal.removeEventListener('abort', onClientAbort);
    }

    if (signal.aborted) {
      return res.end();
    }

    if (refinedPagesSet.size === 0 && firstFatalError) {
      throw firstFatalError;
    }

    const finalMarkdown = assemblePageMarkdowns(mergedPages);
    const refinedPages = Array.from(refinedPagesSet).sort((a, b) => a - b);
    const structure = computeMarkdownStructureStats(finalMarkdown);
    const extractedNonWsChars = finalMarkdown.replace(/\s+/g, '').length;
    const corruptedGlyphCount = (finalMarkdown.match(/[\uE000-\uF8FF\uFFFD]/g) || []).length;
    const corruptedGlyphPct =
      extractedNonWsChars > 0
        ? Number(((corruptedGlyphCount / extractedNonWsChars) * 100).toFixed(2))
        : 0;
    const sections = extractSectionsFromPlainText(finalMarkdown);

    const prevRemovedLinks = (Number(req.body?.removedSpuriousLinksCount || 0) || 0) + extraLinksRemoved;
    const prevIdentityScore = Number(req.body?.identityMatchScore || 0) || undefined;

    return res.json({
      rawText: finalMarkdown,
      rawTextLength: finalMarkdown.length,
      rawMarkdown: finalMarkdown,
      rawMarkdownLength: finalMarkdown.length,
      pageMarkdowns: mergedPages,
      markdownSource: 'hybrid_ai',
      modelUsed: lastModelUsed,
      refinedPages,
      diagnostics: {
        pageCount: mergedPages.length,
        extractedPages: mergedPages.filter((p) => p.trim().length > 0).length,
        pdfStreamNonWsChars: extractedNonWsChars,
        extractedNonWsChars,
        charCoveragePct: 100,
        corruptedGlyphCount,
        corruptedGlyphPct,
        integrityStatus: corruptedGlyphPct >= 1.5 ? 'corrupted_encoding' : 'ok',
        headingCount: structure.headingCount,
        tableRowCount: structure.tableRowCount,
        formulaCount: structure.formulaCount,
        visualPagesDetected: existingVisualSignals,
        aiRefinedPages: refinedPages,
        removedSpuriousLinksCount: prevRemovedLinks > 0 ? prevRemovedLinks : undefined,
        identityMatchScore: prevIdentityScore,
      },
      introductionText: sections.introductionText || undefined,
      methodologyText: sections.methodologyText || undefined,
      resultsText: sections.resultsText || undefined,
      resumeText: sections.resumeText || undefined,
      conclusionText: sections.conclusionText || '',
      note:
        failedPages.length > 0
          ? `Markdown híbrido salvo (${refinedPages.length}/${mergedPages.length} págs refinadas 1-a-1 via ${lastModelUsed}; págs. ${failedPages.sort((a, b) => a - b).join(', ')} mantidas no modo local por falha transitória).`
          : `Markdown híbrido salvo (${refinedPages.length}/${mergedPages.length} pág(s) com fórmulas/figuras/tabelas refinadas 1-a-1 via ${lastModelUsed}: págs. ${refinedPages.join(', ')} · restante 100% local).`,
    });
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'Selective PDF pages AI refinement error',
      err,
      'Erro ao refinar páginas visuais do PDF para Markdown via IA.'
    );
  }
});

// 1c-2. Multimodal PDF -> Markdown refinement (strictly for full-PDF explicit user opt-in)
app.post('/api/articles/pdf-to-markdown-ai', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'Nenhum arquivo PDF enviado para refinamento em Markdown.' });
    }

    if (
      req.file.buffer.byteLength < 5 ||
      req.file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-'
    ) {
      return res.status(400).json({
        error: 'Arquivo inválido: o conteúdo enviado não corresponde a um PDF válido (%PDF-).',
      });
    }

    const model = normalizeRequestedModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== 'false';
    const previousPageCount = Number(req.body?.pageCount || 0) || 1;
    const pdfBase64 = req.file.buffer.toString('base64');

    const signal = createResponseAbortSignal(res);
    const { markdown: rawAiMarkdown, modelUsed } = await convertPdfToMarkdownWithGemini(
      pdfBase64,
      {
        model,
        allowFallback,
        signal,
      }
    );

    const { markdown, removedCount: removedFullLinks } = stripAllMarkdownLinks(
      normalizeLatexDelimiters(rawAiMarkdown)
    );
    const structure = computeMarkdownStructureStats(markdown);
    const extractedNonWsChars = markdown.replace(/\s+/g, '').length;
    const corruptedGlyphCount = (markdown.match(/[\uE000-\uF8FF\uFFFD]/g) || []).length;
    const corruptedGlyphPct =
      extractedNonWsChars > 0
        ? Number(((corruptedGlyphCount / extractedNonWsChars) * 100).toFixed(2))
        : 0;
    const sections = extractSectionsFromPlainText(markdown);

    return res.json({
      rawText: markdown,
      rawTextLength: markdown.length,
      rawMarkdown: markdown,
      rawMarkdownLength: markdown.length,
      markdownSource: 'ai_multimodal',
      modelUsed,
      diagnostics: {
        pageCount: previousPageCount,
        extractedPages: previousPageCount,
        pdfStreamNonWsChars: extractedNonWsChars,
        extractedNonWsChars,
        charCoveragePct: 100,
        corruptedGlyphCount,
        corruptedGlyphPct,
        integrityStatus: 'ok',
        headingCount: structure.headingCount,
        tableRowCount: structure.tableRowCount,
        formulaCount: structure.formulaCount,
        removedSpuriousLinksCount: removedFullLinks > 0 ? removedFullLinks : undefined,
      },
      introductionText: sections.introductionText || undefined,
      methodologyText: sections.methodologyText || undefined,
      resultsText: sections.resultsText || undefined,
      resumeText: sections.resumeText || undefined,
      conclusionText: sections.conclusionText || '',
      note: `Markdown (.md) refinado via IA multimodal (${modelUsed} · ${markdown.length.toLocaleString('en-US')} chars · ${structure.headingCount} títulos · ${structure.tableRowCount} linhas tabulares · ${structure.formulaCount} fórmulas).`,
    });
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'PDF to Markdown AI refinement error',
      err,
      'Falha ao refinar o PDF para Markdown via IA multimodal.'
    );
  }
});

const MAX_EXTRACT_RAW_TEXT_CHARS = 15 * 1024 * 1024; // Aligned with express.json({ limit: '15mb' })

// 1d. On-demand section segmentation from saved raw Markdown (.md) (Stage 3: Inspect & Validate)
app.post('/api/articles/extract-sections', async (req, res) => {
  try {
    const rawValue: unknown = req.body?.rawText;
    if (typeof rawValue !== 'string' || rawValue.trim().length < 40) {
      return res.status(400).json({
        error: 'Arquivo .md / texto bruto insuficiente para segmentar seções científicas.',
      });
    }
    if (rawValue.length > MAX_EXTRACT_RAW_TEXT_CHARS) {
      return res.status(413).json({
        error: 'Arquivo .md / texto bruto excede o limite de transporte JSON (15 MB).',
      });
    }
    const rawText = rawValue;

    const sections = extractSectionsFromMarkdown(rawText);
    let introductionText = sections.introductionText;
    let methodologyText = sections.methodologyText;
    let resultsText = sections.resultsText;
    const resumeText = sections.resumeText;
    let conclusionText = sections.conclusionText;
    let matchedConclusionHeading = sections.matchedConclusionHeading;
    let extractionSource: 'structural_md' | 'ai_fallback' = 'structural_md';
    let aiFallbackUsed = false;

    const useAiFallback = req.body?.useAiFallback !== false;
    const provider = getActiveAIProvider();

    const needIntroduction = !introductionText;
    const needMethodology = !methodologyText;
    const needResults = !resultsText;
    const needConclusion = !conclusionText;

    // Trigger selective AI fallback ONLY when the structural .md parser could not find Conclusion
    // (or when both Methodology and Results are missing alongside Conclusion)
    if (
      useAiFallback &&
      provider.isConfigured() &&
      (needConclusion || (needMethodology && needResults))
    ) {
      try {
        const model = normalizeRequestedModel(req.body?.model);
        const allowFallback = req.body?.allowFallback !== false;
        const { prunedBody, detectedHeadings } = pruneMarkdownBeforeTerminalSections(rawText);
        const aiSections = await provider.extractMissingSectionsFromMarkdown(
          {
            prunedMarkdownBody: prunedBody,
            detectedHeadings,
            needIntroduction,
            needMethodology,
            needResults,
            needConclusion,
          },
          { model, allowFallback, signal: createResponseAbortSignal(res) }
        );
        if (needIntroduction && aiSections.introductionText) {
          introductionText = normalizeAcademicSectionText(aiSections.introductionText);
          aiFallbackUsed = true;
        }
        if (needMethodology && aiSections.methodologyText) {
          methodologyText = normalizeAcademicSectionText(aiSections.methodologyText);
          aiFallbackUsed = true;
        }
        if (needResults && aiSections.resultsText) {
          resultsText = normalizeAcademicSectionText(aiSections.resultsText);
          aiFallbackUsed = true;
        }
        if (needConclusion && aiSections.hasExplicitConclusion && aiSections.conclusionText) {
          conclusionText = normalizeAcademicSectionText(aiSections.conclusionText);
          matchedConclusionHeading = true;
          aiFallbackUsed = true;
        }
        if (aiFallbackUsed) {
          extractionSource = 'ai_fallback';
        }
      } catch (aiErr) {
        console.warn('Selective AI section fallback warning (continuing with structural .md):', aiErr);
      }
    }

    const foundSectionsList = [
      introductionText ? 'Introduction' : null,
      methodologyText ? 'Methodology' : null,
      resultsText ? 'Results' : null,
      conclusionText ? 'Conclusion' : null,
    ].filter(Boolean);

    let note: string;
    if (matchedConclusionHeading && conclusionText) {
      note =
        extractionSource === 'ai_fallback'
          ? `Seções científicas (${foundSectionsList.join(', ')}) extraídas do arquivo .md (com fallback seletivo de IA).`
          : `Seções científicas (${foundSectionsList.join(', ')}) extraídas localmente do arquivo .md estruturado (0 tokens).`;
    } else {
      note =
        foundSectionsList.length > 0
          ? `Seções extraídas do .md (${foundSectionsList.join(', ')}). Nenhuma seção explícita de Conclusão encontrada neste artigo (campo Conclusion mantido vazio sem incluir Referências ou Apêndices).`
          : 'Nenhuma seção explícita de Conclusão encontrada no arquivo .md deste artigo (campo Conclusion mantido vazio).';
    }

    return res.json({
      introductionText: introductionText || '',
      methodologyText: methodologyText || '',
      resultsText: resultsText || '',
      resumeText: resumeText || '',
      conclusionText: conclusionText || '',
      matchedConclusionHeading,
      hasExplicitConclusion: Boolean(matchedConclusionHeading && conclusionText),
      extractionSource,
      note,
    });
  } catch (err) {
    console.error('Extract sections error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao segmentar seções do arquivo .md.',
    });
  }
});

// 4. Manual PDF upload / Stage 3 multimodal fallback for paywalled or font-corrupted PDFs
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
    const introductionText = extracted.introduction || '';
    const methodologyText = extracted.methodology || '';
    const resultsText = extracted.results || '';
    const resumeText = extracted.resume || '';
    let note = extracted.matchedHeading
      ? 'Seções científicas (Introduction, Methodology, Results, Conclusion) extraídas do PDF enviado.'
      : 'Trechos científicos e conclusão pré-referências extraídos do PDF enviado.';

    const forceMultimodal =
      req.body?.forceMultimodal === 'true' ||
      extracted.diagnostics.integrityStatus === 'corrupted_encoding' ||
      extracted.diagnostics.integrityStatus === 'scanned_or_empty';

    // Fallback to AI native PDF reading if PDF is scanned OR has corrupted embedded font tables (e.g. ACM PUA glyphs)
    if (
      (forceMultimodal || conclusionText.length < 120) &&
      req.file.buffer.byteLength <= 10 * 1024 * 1024
    ) {
      const model = normalizeRequestedModel(req.body?.model);
      const allowFallback = req.body?.allowFallback !== 'false';
      const geminiExtracted = await getActiveAIProvider().extractConclusionFromPdf(
        req.file.buffer.toString('base64'),
        { model, allowFallback, signal: createResponseAbortSignal(res) }
      );
      if (geminiExtracted.length >= 80) {
        conclusionText = geminiExtracted;
        note =
          extracted.diagnostics.integrityStatus === 'corrupted_encoding'
            ? 'PDF original lido diretamente via leitura multimodal na Etapa 3 (contornando glifos de fonte corrompidos).'
            : 'Conclusão extraída do PDF original via leitura multimodal na Etapa 3.';
      }
    }

    if (!conclusionText && !methodologyText && !resultsText && !introductionText && !resumeText) {
      return res.status(422).json({
        error:
          'Não foi possível extrair texto legível deste PDF. Cole os trechos manualmente no painel do artigo.',
      });
    }

    return res.json({
      conclusionText,
      introductionText: introductionText || undefined,
      methodologyText: methodologyText || undefined,
      resultsText: resultsText || undefined,
      resumeText: resumeText || undefined,
      inferredTitle: extracted.inferredTitle || undefined,
      inferredAbstract: extracted.inferredAbstract || undefined,
      inferredDoi: extracted.inferredDoi || undefined,
      fullTextLength: extracted.fullTextLength,
      diagnostics: extracted.diagnostics,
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

    const model = normalizeRequestedModel(req.body?.model);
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
      { model, allowFallback, signal: createResponseAbortSignal(res) }
    );

    return res.json({ analysis });
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'Analyze error',
      err,
      'Failed to analyze the article conclusion with Gemini.'
    );
  }
});

// 6. Consolidate articles into McLuhan's Tetrad & Synthesized Points Table (clean-slate or incremental)
app.post('/api/synthesis/update', async (req, res) => {
  try {
    const articles = Array.isArray(req.body?.articles)
      ? (req.body.articles as ArticleRecord[]).slice(0, MAX_SYNTHESIS_ARTICLES)
      : [];
    const eligible = articles.filter(
      (a) =>
        a &&
        (Boolean(a.analysis) ||
          a.questionValidation?.status === 'completed' ||
          (typeof a.conclusionText === 'string' && a.conclusionText.trim().length >= 60) ||
          (typeof a.abstract === 'string' && a.abstract.trim().length >= 60))
    );

    if (eligible.length === 0) {
      return res.status(400).json({
        error:
          'Valide, analise ou carregue o resumo/conclusão de pelo menos um artigo antes de gerar a Tétrade e a Tabela Sintetizada.',
      });
    }

    const model = normalizeRequestedModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== false;
    const rawContext =
      req.body?.projectContext && typeof req.body.projectContext === 'object'
        ? (req.body.projectContext as Record<string, unknown>)
        : {};
    const existingTetrad = Array.isArray(req.body?.existingTetrad) ? req.body.existingTetrad : [];
    const existingTable = Array.isArray(req.body?.existingTable) ? req.body.existingTable : [];

    const synthesis = await getActiveAIProvider().synthesizeTetradAndTable(eligible, {
      model,
      allowFallback,
      signal: createResponseAbortSignal(res),
      projectName: typeof rawContext.projectName === 'string' ? rawContext.projectName : undefined,
      researchTopic:
        typeof rawContext.researchTopic === 'string' ? rawContext.researchTopic : undefined,
      researchObjective:
        typeof rawContext.researchObjective === 'string' ? rawContext.researchObjective : undefined,
      existingTetrad,
      existingTable,
    });
    return res.json({ synthesis });
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'Synthesis error',
      err,
      'Erro ao consolidar síntese com Gemini.'
    );
  }
});

// 8. Multi-Aggregator Open Academic Search (OpenAlex, Crossref, OpenAIRE, HAL, arXiv, CORE, Semantic Scholar)
const ALLOWED_PROVIDERS = new Set<SearchProviderId>([
  'openalex',
  'crossref',
  'semantic_scholar',
  'core',
  'openaire',
  'hal',
  'arxiv',
]);
const ALLOWED_PUBLISHERS = new Set<PublisherFilter>(['all', 'acm', 'ieee', 'acm_ieee']);
const ALLOWED_SORT_MODES = new Set<SearchSortMode>(['recent', 'cited', 'relevance']);
const VERIFIABLE_PROVIDERS = new Set(['semantic_scholar', 'core', 'openalex']);

// Live-verified boolean-only server-side API key readiness check (never exposes key values)
app.get('/api/search/providers-status', async (_req, res) => {
  try {
    const status = await getVerifiedProvidersAuthStatus();
    return res.json(status);
  } catch (err) {
    console.error('Providers status check error:', err);
    return res.status(500).json({ error: 'Erro ao verificar credenciais dos agregadores.' });
  }
});

// Explicit live verification of a specific aggregator API key against its upstream endpoint
app.post('/api/search/verify-provider', async (req, res) => {
  try {
    const provider = String(req.body?.provider || '').trim();
    if (!VERIFIABLE_PROVIDERS.has(provider)) {
      return res.status(400).json({ error: 'Provedor inválido para verificação de chave.' });
    }
    const result = await verifyProviderApiKey(
      provider as 'semantic_scholar' | 'core' | 'openalex',
      true
    );
    return res.json(result);
  } catch (err) {
    console.error('Verify provider error:', err);
    return res.status(500).json({ error: 'Erro ao testar conexão com o agregador.' });
  }
});

app.post('/api/search/papers', async (req, res) => {
  try {
    const query = String(req.body?.query || '').trim();
    if (query.length < 2) {
      return res.status(400).json({ error: 'Informe uma query de pesquisa com pelo menos 2 caracteres.' });
    }

    const rawProviders = Array.isArray(req.body?.providers)
      ? (req.body.providers as unknown[]).map((p) => String(p))
      : ['openalex', 'crossref', 'openaire', 'hal', 'arxiv'];
    const providers = rawProviders.filter((p): p is SearchProviderId =>
      ALLOWED_PROVIDERS.has(p as SearchProviderId)
    );
    if (providers.length === 0) {
      return res.status(400).json({ error: 'Selecione pelo menos um agregador acadêmico.' });
    }

    const rawPublisher = String(req.body?.publisher || 'all') as PublisherFilter;
    const publisher: PublisherFilter = ALLOWED_PUBLISHERS.has(rawPublisher) ? rawPublisher : 'all';

    const rawSort = String(req.body?.sortBy || 'recent') as SearchSortMode;
    const sortBy: SearchSortMode = ALLOWED_SORT_MODES.has(rawSort) ? rawSort : 'recent';

    const yearFromNum = Number(req.body?.yearFrom);
    const yearToNum = Number(req.body?.yearTo);
    const maxPerProviderNum = Number(req.body?.maxPerProvider);
    const maxTotalNum = Number(req.body?.maxTotalPapers);

    const result = await searchAcademicPapers({
      query,
      providers,
      publisher,
      yearFrom: Number.isFinite(yearFromNum) && yearFromNum >= 1950 ? Math.floor(yearFromNum) : undefined,
      yearTo: Number.isFinite(yearToNum) && yearToNum >= 1950 ? Math.floor(yearToNum) : undefined,
      venue: typeof req.body?.venue === 'string' ? req.body.venue.trim() : undefined,
      openAccessOnly: Boolean(req.body?.openAccessOnly),
      sortBy,
      maxPerProvider:
        Number.isFinite(maxPerProviderNum) && maxPerProviderNum >= 5
          ? Math.min(Math.floor(maxPerProviderNum), 500)
          : 50,
      maxTotalPapers:
        Number.isFinite(maxTotalNum) && maxTotalNum >= 10
          ? Math.min(Math.floor(maxTotalNum), 1000)
          : 250,
    });

    return res.json(result);
  } catch (err) {
    console.error('Academic search error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao consultar agregadores acadêmicos.',
    });
  }
});

// 9. Snowballing (Backward References & Forward Citations via Semantic Scholar + OpenAlex fallback)
app.post('/api/search/snowball', async (req, res) => {
  try {
    const doi = typeof req.body?.doi === 'string' ? req.body.doi.trim() : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const direction = req.body?.direction === 'references' ? 'references' : 'citations';
    const limit = Number(req.body?.limit);

    if (!doi && title.length < 6) {
      return res.status(400).json({ error: 'Informe DOI ou título do artigo para snowballing.' });
    }

    const result = await fetchSnowballPapers({
      doi: doi || undefined,
      title: title || undefined,
      direction,
      limit: Number.isFinite(limit) ? limit : 100,
    });

    return res.json(result);
  } catch (err) {
    console.error('Snowball search error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao executar snowballing de citações/referências.',
    });
  }
});

// 10. Batch Citation & Metadata Enrichment (OpenAlex batch DOI lookup)
app.post('/api/articles/enrich-citations', async (req, res) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const items = rawItems
      .slice(0, 200)
      .map((item: Record<string, unknown>) => ({
        id: String(item?.id || '').trim(),
        doi: typeof item?.doi === 'string' ? item.doi.trim() : undefined,
        title: typeof item?.title === 'string' ? item.title.trim() : undefined,
      }))
      .filter((item: { id: string }) => item.id.length > 0);

    if (items.length === 0) {
      return res.status(400).json({ error: 'Nenhum artigo enviado para enriquecimento de citações.' });
    }

    const enriched = await enrichCitationsBatch(items);
    return res.json({ enriched });
  } catch (err) {
    console.error('Citation enrichment error:', err);
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao consultar contagem de citações.',
    });
  }
});

// 11. Unified Validator: Custom Questions + Scientific Coherence Audit across all 8 sections
app.post('/api/articles/validate-unified', async (req, res) => {
  try {
    const article = req.body?.article;
    const rawQuestions = Array.isArray(req.body?.questions)
      ? (req.body.questions as ValidationQuestion[])
      : [];
    const rawCriteria = Array.isArray(req.body?.coherenceCriteria)
      ? (req.body.coherenceCriteria as CoherenceCriterion[])
      : [];
    const defaultFields = Array.isArray(req.body?.defaultFields)
      ? (req.body.defaultFields as ValidationFieldKey[])
      : [];
    const projectContext =
      req.body?.projectContext && typeof req.body.projectContext === 'object'
        ? req.body.projectContext
        : {};

    if (!article || typeof article !== 'object') {
      return res.status(400).json({ error: 'Dados do artigo ausentes para validação unificada.' });
    }

    const activeQuestions = rawQuestions
      .filter((q) => q && q.enabled && typeof q.text === 'string' && q.text.trim().length > 0)
      .slice(0, MAX_VALIDATION_QUESTIONS);
    const activeCriteria = rawCriteria
      .filter((c) => c && c.enabled && typeof c.label === 'string' && c.label.trim().length > 0)
      .slice(0, 15);

    if (activeQuestions.length === 0 && activeCriteria.length === 0) {
      return res.status(400).json({
        error: 'Ative pelo menos uma pergunta ou critério de coerência antes de validar.',
      });
    }

    const model = normalizeRequestedModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== false;

    const result = await validateArticleUnified(
      {
        projectContext: {
          name: projectContext.name ? String(projectContext.name) : undefined,
          researchTopic: projectContext.researchTopic
            ? String(projectContext.researchTopic)
            : undefined,
          researchObjective: projectContext.researchObjective
            ? String(projectContext.researchObjective)
            : undefined,
        },
        article: {
          title: article.title ? String(article.title) : '',
          abstract: article.abstract ? String(article.abstract) : '',
          keywords: article.keywords ? String(article.keywords) : '',
          introductionText: article.introductionText ? String(article.introductionText) : '',
          methodologyText: article.methodologyText ? String(article.methodologyText) : '',
          resultsText: article.resultsText ? String(article.resultsText) : '',
          resumeText: article.resumeText
            ? String(article.resumeText)
            : article.analysisSummary
            ? String(article.analysisSummary)
            : '',
          conclusionText: article.conclusionText ? String(article.conclusionText) : '',
          fullMarkdown: article.fullMarkdown ? String(article.fullMarkdown) : '',
          markdownSource:
            article.markdownSource === 'local_library' ||
            article.markdownSource === 'local_docling' ||
            article.markdownSource === 'arxiv_html' ||
            article.markdownSource === 'hybrid_ai' ||
            article.markdownSource === 'ai_multimodal' ||
            article.markdownSource === 'legacy_text'
              ? article.markdownSource
              : undefined,
        },
        questions: activeQuestions,
        coherenceCriteria: activeCriteria,
        defaultFields,
      },
      { model, allowFallback, signal: createResponseAbortSignal(res) }
    );

    return res.json(result);
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'Unified validation error',
      err,
      'Erro ao executar validação unificada de perguntas e coerência científica.'
    );
  }
});

// 12. Base / Anchor PDF Framework Extraction (Generalist Synthesis Studio)
app.post('/api/framework/extract-base-pdf', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'Nenhum PDF base enviado.' });
    }
    if (
      req.file.buffer.byteLength < 5 ||
      req.file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-'
    ) {
      return res.status(400).json({
        error: 'Arquivo inválido: envie um PDF válido (%PDF-).',
      });
    }

    const extracted = await extractConclusionFromPdfBuffer(req.file.buffer);
    const docText = extracted.fullTextExcerpt || extracted.conclusion || extracted.inferredAbstract;
    if (!docText || docText.length < 100) {
      return res.status(422).json({
        error: 'Não foi possível extrair texto suficiente do PDF base para derivar o framework.',
      });
    }

    const model = normalizeRequestedModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== 'false';
    const researchTopic = typeof req.body?.researchTopic === 'string' ? req.body.researchTopic : '';
    const researchObjective =
      typeof req.body?.researchObjective === 'string' ? req.body.researchObjective : '';

    const spec = await extractFrameworkFromBasePdf(
      {
        filename: req.file.originalname || 'base-paper.pdf',
        documentText: docText,
        researchTopic: researchTopic || undefined,
        researchObjective: researchObjective || undefined,
      },
      { model, allowFallback, signal: createResponseAbortSignal(res) }
    );

    return res.json({
      baseDocument: {
        id: `base-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        uploadedAt: new Date().toISOString(),
        ...spec,
      },
    });
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'Base PDF extraction error',
      err,
      'Erro ao extrair estrutura conceitual do PDF base.'
    );
  }
});

// 13. Custom Synthesis View Population (Comparative Table or Framework Board)
app.post('/api/synthesis/custom-view', async (req, res) => {
  try {
    const view = req.body?.view as CustomSynthesisView | undefined;
    const articles = Array.isArray(req.body?.articles)
      ? (req.body.articles as ArticleRecord[]).slice(0, MAX_SYNTHESIS_ARTICLES)
      : [];
    const projectContext = req.body?.projectContext || {};

    if (!view || !view.id || (view.kind !== 'table' && view.kind !== 'board')) {
      return res.status(400).json({ error: 'Definição de visão de síntese inválida.' });
    }
    if (articles.length === 0) {
      return res.status(400).json({
        error: 'Selecione ou valide artigos antes de sintetizar esta visão.',
      });
    }

    const model = normalizeRequestedModel(req.body?.model);
    const allowFallback = req.body?.allowFallback !== false;

    const result = await synthesizeCustomView(
      {
        projectContext: {
          name: String(projectContext.name || 'Research Project'),
          researchTopic: String(projectContext.researchTopic || ''),
          researchObjective: String(projectContext.researchObjective || ''),
        },
        view,
        articles,
      },
      { model, allowFallback, signal: createResponseAbortSignal(res) }
    );

    return res.json(result);
  } catch (err) {
    return sendGeminiRouteError(
      res,
      'Custom view synthesis error',
      err,
      'Erro ao sintetizar visão customizada com Gemini.'
    );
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

// Never leave the managed Docling child process behind
process.on('exit', () => {
  void doclingManager.stop();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void doclingManager.stop();
    process.exit(0);
  });
}

async function startServer() {
  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  httpServer.requestTimeout = 300000;

  const isProduction =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' &&
      Boolean(process.env.K_SERVICE) &&
      !String(process.env.K_SERVICE).startsWith('ais-dev-'));

  if (!isProduction) {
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
    app.get('*', spaFallbackLimiter, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(
      `Papyr server running on http://${HOST}:${PORT} (${
        isProduction ? 'production' : 'development'
      })`
    );
    // Recover from a previous crash: a docling server left running without its parent Papyr process
    void doclingManager.reapOrphan().catch(() => undefined);
    // Only if the user opted in earlier: bring the managed Docling server back up in the background
    const doclingState = readDoclingState();
    if (doclingState.enabled && doclingState.mode === 'managed') {
      void doclingManager.ensureStarted().catch(() => undefined);
    }
  });
}

startServer();
