export const SESSION_EXPIRED_EVENT = 'papyr:session-expired';
export const SESSION_ACTIVE_EVENT = 'papyr:session-active';

const CLIENT_HEADER_NAME = 'X-Requested-With';
const CLIENT_HEADER_VALUE = 'Papyr';

import type { AIProviderId } from '../data/aiModelCatalog';
export type { AIProviderId };

export interface LocalProviderStatus {
  activeProvider: AIProviderId;
  activeProviderLabel: string;
  activeModel: string;
  defaultModel: string;
  aiEnabled: boolean;
  configured: boolean;
  missingFields: string[];
  authMode: 'server_env' | 'local_file' | 'unconfigured';
  supportedProviders: AIProviderId[];
}

export interface LocalSessionInitResult {
  ok: boolean;
  sessionActive: boolean;
  expiresAt?: number;
  provider?: LocalProviderStatus;
  error?: string;
}

export interface SafeFetchJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  authExpired?: boolean;
}

// Ephemeral local session token kept strictly in JS memory (never written to localStorage/sessionStorage)
let localSessionToken: string | null = null;
let localSessionExpiresAt = 0;
let inFlightSessionInit: Promise<LocalSessionInitResult> | null = null;

const SESSION_EXPIRED_MESSAGE =
  'A sessão de segurança da janela de visualização expirou. Clique em "Reconectar sessão" ou recarregue a página (F5) — seus artigos e análises estão salvos localmente.';

function notifySessionEvent(eventName: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(eventName));
  }
}

export function clearLocalSessionToken(): void {
  localSessionToken = null;
  localSessionExpiresAt = 0;
}

function hasUsableLocalToken(): boolean {
  return Boolean(localSessionToken && Date.now() < localSessionExpiresAt - 60_000);
}

function isApiRequest(input: RequestInfo | URL): boolean {
  if (typeof input === 'string') {
    return input.startsWith('/api/');
  }
  if (input instanceof URL) {
    return input.pathname.startsWith('/api/');
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    try {
      return new URL(input.url, window.location.origin).pathname.startsWith('/api/');
    } catch {
      return false;
    }
  }
  return false;
}

function isSessionBootstrapEndpoint(input: RequestInfo | URL): boolean {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
  return urlStr.includes('/api/session/init') || urlStr.includes('/api/session/status');
}

function extractFriendlyServerError(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const raw =
    typeof record.error === 'string'
      ? record.error
      : typeof record.message === 'string'
      ? record.message
      : undefined;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('<') || trimmed.toLowerCase().includes('<!doctype')) {
    return undefined;
  }
  return trimmed;
}

const RETRY_DELAYS_MS = [1200, 2500, 4500];

function waitMs(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function classifyHtmlResponse(html: string): 'session_expired' | 'warmup' | 'generic' {
  const sample = html.slice(0, 3500).toLowerCase();
  if (
    sample.includes('cookie check') ||
    sample.includes('__cookie_check') ||
    sample.includes('security cookie') ||
    sample.includes('action required to load your app') ||
    sample.includes('forbidden') ||
    sample.includes('access denied') ||
    sample.includes('accounts.google.com') ||
    sample.includes('servicelogin') ||
    sample.includes('sign in') ||
    sample.includes('fazer login')
  ) {
    return 'session_expired';
  }
  if (
    sample.includes('starting server') ||
    sample.includes('warmup') ||
    sample.includes('waking up') ||
    sample.includes('restarting') ||
    sample.includes('502 bad gateway') ||
    sample.includes('503 service unavailable') ||
    sample.includes('504 gateway timeout')
  ) {
    return 'warmup';
  }
  return 'generic';
}

function buildRequestInit(init?: RequestInit, attachSessionToken = false): RequestInit {
  const headers = new Headers(init?.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (!headers.has(CLIENT_HEADER_NAME)) {
    headers.set(CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE);
  }
  if (attachSessionToken && localSessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${localSessionToken}`);
  }
  return {
    ...init,
    credentials: init?.credentials ?? 'include',
    redirect: init?.redirect ?? 'manual',
    cache: init?.cache ?? 'no-store',
    headers,
  };
}

/**
 * Obtains an ephemeral HMAC-signed local session token from the Express server
 * and keeps it strictly in memory (never in localStorage or sessionStorage).
 */
export async function initLocalSession(forceRenew = false): Promise<LocalSessionInitResult> {
  if (!forceRenew && hasUsableLocalToken()) {
    return {
      ok: true,
      sessionActive: true,
      expiresAt: localSessionExpiresAt,
    };
  }
  if (!forceRenew && inFlightSessionInit) {
    return inFlightSessionInit;
  }

  const promise = (async (): Promise<LocalSessionInitResult> => {
    try {
      const res = await safeFetchJson<{
        token?: string;
        expiresAt?: number;
        provider?: LocalProviderStatus;
        error?: string;
      }>('/api/session/init', { method: 'POST' });

      if (res.ok && res.data?.token && typeof res.data.expiresAt === 'number') {
        localSessionToken = res.data.token;
        localSessionExpiresAt = res.data.expiresAt;
        return {
          ok: true,
          sessionActive: true,
          expiresAt: res.data.expiresAt,
          provider: res.data.provider,
        };
      }
      return {
        ok: false,
        sessionActive: false,
        error: res.error || 'Não foi possível iniciar a sessão local protegida.',
      };
    } finally {
      inFlightSessionInit = null;
    }
  })();

  inFlightSessionInit = promise;
  return promise;
}

/**
 * Resilient wrapper around fetch() that reads text first, parses JSON safely,
 * attaches the ephemeral in-memory local session token on /api/* calls, and
 * auto-renews once if the local server restarted.
 */
function isAiMutationEndpoint(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = (init?.method || 'GET').toUpperCase();
  if (method !== 'POST') return false;
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
  return (
    urlStr.includes('/api/articles/validate-unified') ||
    urlStr.includes('/api/articles/validate-questions') ||
    urlStr.includes('/api/articles/analyze') ||
    urlStr.includes('/api/articles/refine-pdf-pages-ai') ||
    urlStr.includes('/api/articles/pdf-to-markdown-ai') ||
    urlStr.includes('/api/articles/extract-sections') ||
    urlStr.includes('/api/synthesis/') ||
    urlStr.includes('/api/framework/')
  );
}

export async function safeFetchJson<T = Record<string, unknown>>(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<SafeFetchJsonResult<T>> {
  const needsSession = isApiRequest(input) && !isSessionBootstrapEndpoint(input);
  if (needsSession && !hasUsableLocalToken()) {
    await initLocalSession(false);
  }

  const canRetryBody = !(init?.body instanceof ReadableStream);
  // Avoid blind client retries on AI POST endpoints (server/gemini.ts already manages retries & fallback)
  const allowTransientRetry = canRetryBody && !isAiMutationEndpoint(input, init);
  const maxAttempts = allowTransientRetry ? RETRY_DELAYS_MS.length + 1 : 1;
  let renewedSessionOnce = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const requestInit = buildRequestInit(init, needsSession);
    let res: Response;
    try {
      res = await fetch(input, requestInit);
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (!isAbort && attempt < maxAttempts - 1) {
        try {
          await waitMs(RETRY_DELAYS_MS[attempt], requestInit.signal);
          continue;
        } catch {
          return {
            ok: false,
            status: 0,
            data: null,
            error: 'A requisição foi cancelada por tempo limite.',
          };
        }
      }
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      return {
        ok: false,
        status: 0,
        data: null,
        error: isAbort
          ? 'A requisição foi cancelada por tempo limite.'
          : isOffline
          ? 'Sem conexão com a internet. Verifique sua rede e tente novamente.'
          : 'Falha de conexão com o servidor. Se a janela ficou aberta por muito tempo, recarregue a página (F5) — seus artigos e análises estão salvos localmente.',
      };
    }

    // Any 3xx / opaqueredirect on an /api/* endpoint means the preview proxy
    // is redirecting to the auth bridge or cookie check because the session cookie expired.
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      notifySessionEvent(SESSION_EXPIRED_EVENT);
      return {
        ok: false,
        status: 401,
        data: null,
        authExpired: true,
        error: SESSION_EXPIRED_MESSAGE,
      };
    }

    let rawText = '';
    try {
      rawText = await res.text();
    } catch {
      if (attempt < maxAttempts - 1) {
        try {
          await waitMs(RETRY_DELAYS_MS[attempt], requestInit.signal);
          continue;
        } catch {
          return {
            ok: false,
            status: res.status,
            data: null,
            error: 'A requisição foi cancelada.',
          };
        }
      }
      return {
        ok: false,
        status: res.status,
        data: null,
        error: `Não foi possível ler a resposta do servidor (HTTP ${res.status}).`,
      };
    }

    const trimmed = rawText.replace(/^\uFEFF/, '').trim();
    if (!trimmed) {
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
        try {
          await waitMs(RETRY_DELAYS_MS[attempt], requestInit.signal);
          continue;
        } catch {
          return {
            ok: false,
            status: res.status,
            data: null,
            error: 'A requisição foi cancelada.',
          };
        }
      }
      return {
        ok: false,
        status: res.status,
        data: null,
        error: res.ok
          ? 'O servidor retornou uma resposta vazia inesperada. Tente novamente.'
          : `Erro HTTP ${res.status} sem detalhes retornados pelo servidor.`,
      };
    }

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const looksHtml =
        trimmed.startsWith('<') ||
        trimmed.toLowerCase().includes('<!doctype') ||
        trimmed.toLowerCase().includes('<html');

      if (looksHtml) {
        const htmlKind = classifyHtmlResponse(trimmed);
        if (htmlKind === 'session_expired') {
          notifySessionEvent(SESSION_EXPIRED_EVENT);
          return {
            ok: false,
            status: 401,
            data: null,
            authExpired: true,
            error: SESSION_EXPIRED_MESSAGE,
          };
        }
        // Nginx serves /warmup.html as HTTP 200 when Express is starting/restarting
        if (attempt < maxAttempts - 1) {
          try {
            await waitMs(RETRY_DELAYS_MS[attempt], requestInit.signal);
            continue;
          } catch {
            return {
              ok: false,
              status: res.status,
              data: null,
              error: 'A requisição foi cancelada.',
            };
          }
        }
        return {
          ok: false,
          status: res.status,
          data: null,
          error:
            htmlKind === 'warmup'
              ? 'O servidor estava reiniciando e ainda está carregando. Aguarde alguns segundos e tente novamente.'
              : `O servidor retornou uma página HTML inesperada (HTTP ${res.status}) em vez de JSON. Recarregue a página se o problema persistir.`,
        };
      }

      return {
        ok: false,
        status: res.status,
        data: null,
        error: `Resposta em formato JSON inválido recebida do servidor (HTTP ${res.status}). Tente novamente.`,
      };
    }

    // Transparently renew ephemeral local session token once if the local server restarted
    if (
      res.status === 401 &&
      needsSession &&
      !renewedSessionOnce &&
      canRetryBody &&
      parsed &&
      typeof parsed === 'object' &&
      (parsed as Record<string, unknown>).code === 'session_token_invalid'
    ) {
      renewedSessionOnce = true;
      clearLocalSessionToken();
      const renewed = await initLocalSession(true);
      if (renewed.ok) {
        attempt -= 1;
        continue;
      }
    }

    notifySessionEvent(SESSION_ACTIVE_EVENT);

    if (!res.ok) {
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
        try {
          await waitMs(RETRY_DELAYS_MS[attempt], requestInit.signal);
          continue;
        } catch {
          return {
            ok: false,
            status: res.status,
            data: null,
            error: 'A requisição foi cancelada.',
          };
        }
      }
      const serverMsg = extractFriendlyServerError(parsed);
      return {
        ok: false,
        status: res.status,
        data: parsed as T,
        error: serverMsg || `Falha na requisição ao servidor (HTTP ${res.status}).`,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed as T,
    };
  }

  return {
    ok: false,
    status: 0,
    data: null,
    error: 'Não foi possível obter uma resposta JSON válida do servidor após múltiplas tentativas.',
  };
}

/**
 * Authenticated binary fetch helper (used for chunked large-PDF transfers > 18 MB).
 */
export async function safeFetchBinary(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; buffer?: ArrayBuffer; error?: string }> {
  const needsSession = isApiRequest(input) && !isSessionBootstrapEndpoint(input);
  let renewedOnce = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (needsSession && !hasUsableLocalToken()) {
      const boot = await initLocalSession();
      if (!boot.ok) {
        return {
          ok: false,
          status: 401,
          error: boot.error || SESSION_EXPIRED_MESSAGE,
        };
      }
    }

    const headers = new Headers(init?.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/octet-stream');
    }
    const requestInit = buildRequestInit({ ...init, headers }, needsSession);

    let res: Response;
    try {
      res = await fetch(input, requestInit);
    } catch {
      return { ok: false, status: 0, error: 'Erro de rede ao baixar bloco binário do PDF.' };
    }

    if (res.status === 401 && needsSession && !renewedOnce) {
      renewedOnce = true;
      clearLocalSessionToken();
      const renewed = await initLocalSession(true);
      if (renewed.ok) continue;
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: `Falha ao baixar bloco binário do PDF (HTTP ${res.status}).`,
      };
    }

    const buffer = await res.arrayBuffer();
    return { ok: true, status: res.status, buffer };
  }

  return { ok: false, status: 0, error: 'Não foi possível baixar o arquivo PDF em blocos.' };
}
