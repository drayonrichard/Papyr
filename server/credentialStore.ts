/**
 * Server-side credential store for Papyr.
 *
 * Credentials entered through the UI on first run are persisted ONLY on the machine
 * running the Papyr server, in a JSON file with owner-only permissions (0600) inside an
 * owner-only directory (0700). They are never sent back to the browser — the API only
 * exposes whether a value is configured, where it came from, and a short masked hint.
 *
 * Resolution order for every credential name:
 *   1. process.env (e.g. .env file, container secrets) — explicit operator override
 *   2. local credentials file written by the UI
 *
 * Default location (override with PAPYR_CONFIG_DIR):
 *   - Linux/BSD: $XDG_CONFIG_HOME/papyr or ~/.config/papyr
 *   - macOS:     ~/Library/Application Support/Papyr
 *   - Windows:   %APPDATA%\Papyr
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isLoopbackHostname } from './localSecurity.ts';

export const SECRET_CREDENTIAL_NAMES = [
  'GEMINI_API_KEY',
  'VERTEX_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_COMPAT_API_KEY',
  'SEMANTIC_SCHOLAR_API_KEY',
  'CORE_API_KEY',
  'OPENALEX_API_KEY',
] as const;

export const PLAIN_SETTING_NAMES = [
  'AI_PROVIDER',
  'GEMINI_MODEL',
  'VERTEX_MODEL',
  'VERTEX_PROJECT',
  'VERTEX_LOCATION',
  'OPENAI_MODEL',
  'OPENAI_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_BASE_URL',
  'OPENAI_COMPAT_BASE_URL',
  'OPENAI_COMPAT_MODEL',
  'DOCLING_BASE_URL',
  'ACADEMIC_API_EMAIL',
] as const;

export type SecretCredentialName = (typeof SECRET_CREDENTIAL_NAMES)[number];
export type PlainSettingName = (typeof PLAIN_SETTING_NAMES)[number];
export type CredentialName = SecretCredentialName | PlainSettingName;
export type CredentialSource = 'env' | 'file' | 'none';

const ALL_NAMES = new Set<string>([...SECRET_CREDENTIAL_NAMES, ...PLAIN_SETTING_NAMES]);
const SECRET_NAMES = new Set<string>(SECRET_CREDENTIAL_NAMES);
const MAX_VALUE_LENGTH = 2048;
const FILE_NAME = 'credentials.json';

interface CredentialFileShape {
  version: 1;
  updatedAt: string;
  values: Partial<Record<CredentialName, string>>;
}

export function isCredentialName(name: string): name is CredentialName {
  return ALL_NAMES.has(name);
}

export function isSecretCredentialName(name: string): name is SecretCredentialName {
  return SECRET_NAMES.has(name);
}

export function getConfigDir(): string {
  const override = process.env.PAPYR_CONFIG_DIR?.trim();
  if (override) return path.resolve(override);
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Papyr');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Papyr');
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  return path.join(xdg || path.join(home, '.config'), 'papyr');
}

export function getCredentialFilePath(): string {
  return path.join(getConfigDir(), FILE_NAME);
}

let cache: { path: string; mtimeMs: number; size: number; values: CredentialFileShape['values'] } | null =
  null;

function readFileValues(): CredentialFileShape['values'] {
  const filePath = getCredentialFilePath();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    cache = null;
    return {};
  }
  if (cache && cache.path === filePath && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) {
    return cache.values;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<CredentialFileShape>;
    const values: CredentialFileShape['values'] = {};
    if (parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object') {
      for (const [key, val] of Object.entries(parsed.values)) {
        if (isCredentialName(key) && typeof val === 'string' && val.trim()) {
          values[key] = val.trim();
        }
      }
    }
    cache = { path: filePath, mtimeMs: stat.mtimeMs, size: stat.size, values };
    return values;
  } catch {
    // Corrupted file: never crash the server, just behave as if nothing was stored.
    console.error(`[credentials] Não foi possível ler ${filePath}; ignorando arquivo inválido.`);
    return {};
  }
}

function readEnv(name: CredentialName): string {
  return (process.env[name] || '').trim();
}

/** Returns the effective value (env first, then local file) or '' when unset. */
export function getCredential(name: CredentialName): string {
  return readEnv(name) || readFileValues()[name] || '';
}

export function getCredentialSource(name: CredentialName): CredentialSource {
  if (readEnv(name)) return 'env';
  if (readFileValues()[name]) return 'file';
  return 'none';
}

/** Short non-reversible hint so the user can recognise which key is stored. */
export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length < 12) return '••••';
  return `••••${value.slice(-4)}`;
}

export class CredentialValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialValidationError';
  }
}

function validateValue(name: CredentialName, value: string): string {
  const clean = value.trim();
  if (clean.length > MAX_VALUE_LENGTH) {
    throw new CredentialValidationError(`Valor muito longo para ${name}.`);
  }
  // Control characters / newlines would allow header injection in upstream requests.
  if (/[\u0000-\u001f\u007f]/.test(clean)) {
    throw new CredentialValidationError(`O valor de ${name} contém caracteres inválidos.`);
  }
  if (name.endsWith('_BASE_URL') && clean) {
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new CredentialValidationError(`${name} deve ser uma URL http(s) válida.`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CredentialValidationError(`${name} deve usar http:// ou https://.`);
    }
    if (parsed.username || parsed.password) {
      throw new CredentialValidationError(`Não inclua usuário/senha na URL de ${name}.`);
    }
    if (name === 'DOCLING_BASE_URL' && !isLoopbackHostname(parsed.hostname)) {
      throw new CredentialValidationError(
        'DOCLING_BASE_URL deve apontar apenas para localhost / 127.0.0.1.'
      );
    }
  }
  if (name.endsWith('_MODEL') && clean) {
    if (clean.length > 128) {
      throw new CredentialValidationError(`Nome de modelo muito longo para ${name} (máx. 128 caracteres).`);
    }
    if (/\s/.test(clean)) {
      throw new CredentialValidationError(`O identificador de modelo em ${name} não pode conter espaços.`);
    }
  }
  return clean;
}

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      /* best effort */
    }
  }
}

/**
 * Folders synced by OneDrive/antivirus can briefly lock the destination and make `rename` fail with
 * EPERM/EBUSY/EACCES. Retry a few times, then fall back to an in-place write (still mode 0600).
 */
function renameWithRetry(tmpPath: string, filePath: string, payload: CredentialFileShape): void {
  const transient = new Set(['EPERM', 'EBUSY', 'EACCES']);
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastError = err;
      if (!transient.has((err as NodeJS.ErrnoException).code || '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (attempt + 1));
    }
  }
  try {
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.unlinkSync(tmpPath);
  } catch {
    throw lastError;
  }
}

/**
 * Applies a partial update. `null` or empty string removes the stored value.
 * Writes atomically (temp file + rename) with mode 0600.
 */
export function updateStoredCredentials(updates: Record<string, unknown>): void {
  const current = { ...readFileValues() };
  for (const [key, raw] of Object.entries(updates)) {
    if (!isCredentialName(key)) {
      throw new CredentialValidationError(`Credencial desconhecida: ${key}`);
    }
    if (raw === null || raw === undefined || raw === '') {
      delete current[key];
      continue;
    }
    if (typeof raw !== 'string') {
      throw new CredentialValidationError(`Valor inválido para ${key}.`);
    }
    const clean = validateValue(key, raw);
    if (clean) current[key] = clean;
    else delete current[key];
  }

  const dir = getConfigDir();
  ensurePrivateDir(dir);
  const filePath = getCredentialFilePath();
  const payload: CredentialFileShape = {
    version: 1,
    updatedAt: new Date().toISOString(),
    values: current,
  };
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    renameWithRetry(tmpPath, filePath, payload);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      /* best effort */
    }
  }
  cache = null;
}

export interface CredentialPublicInfo {
  configured: boolean;
  source: CredentialSource;
  /** Masked hint for secrets, full value for non-secret settings. */
  display: string;
}

export function describeCredential(name: CredentialName): CredentialPublicInfo {
  const value = getCredential(name);
  return {
    configured: Boolean(value),
    source: getCredentialSource(name),
    display: isSecretCredentialName(name) ? maskSecret(value) : value,
  };
}

/** Test helper: drops the in-memory read cache. */
export function __resetCredentialCacheForTests(): void {
  cache = null;
}
