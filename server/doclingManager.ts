/**
 * Optional IBM Docling lifecycle manager (opt-in, fully local).
 *
 * Responsibilities:
 *   - persist the user's opt-in and the last known state (0600 file next to credentials.json)
 *   - run a requirements preflight BEFORE installing anything (Python, safe path, disk,
 *     PyPI and Hugging Face reachability, free loopback port)
 *   - install `docling-serve` into a private venv, download model weights, start the server
 *     bound to 127.0.0.1 with a random API key, and verify it is ready
 *
 * Security:
 *   - child processes are spawned from fixed argv arrays with `shell: false`; no user input
 *     ever reaches a command line
 *   - the server is always bound to 127.0.0.1 and protected with a per-run X-Api-Key
 *   - the package version is pinned and installed with `--only-binary=:all:`
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfigDir } from './credentialStore.ts';

export const DOCLING_SERVE_PINNED_VERSION = '1.43.0';
export const DOCLING_DEFAULT_PORT = 5001;

const STATE_FILE_NAME = 'docling-state.json';
const PID_FILE_NAME = 'docling-server.pid.json';
const MODELS_MARKER = '.papyr-models-ok';

/** Folder with the hashed dependency locks (one file per platform and Python version). */
export const DOCLING_LOCK_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'doclingLocks');

/** Lock file name for a platform, e.g. `win32-x64-cp312.txt`. */
export function doclingLockKey(platform: string, arch: string, major: number, minor: number): string {
  return `${platform}-${arch}-cp${major}${minor}.txt`;
}

function defaultLockFileFor(version: { major: number; minor: number }): string | null {
  const file = path.join(DOCLING_LOCK_DIR, doclingLockKey(process.platform, process.arch, version.major, version.minor));
  return fs.existsSync(file) ? file : null;
}

/**
 * Folders that `docling-tools models download` (default set) writes for docling-serve 1.43.0.
 * Used to recognise a complete weights folder brought from another network. Update together with
 * DOCLING_SERVE_PINNED_VERSION.
 */
export const REQUIRED_MODEL_FOLDERS = [
  'docling-project--docling-layout-heron',
  'docling-project--docling-models',
  'docling-project--CodeFormulaV2',
  'docling-project--DocumentFigureClassifier-v2.5',
  'docling-project--docling-form-field-classifier',
  'RapidOcr',
] as const;
const MIN_FREE_DISK_GB = 8;
const MAX_ROOT_PATH_LENGTH = 60;
const MAX_LOG_LINES = 200;
const PIP_TIMEOUT_SECONDS = 120;
const READY_TIMEOUT_MS = 240_000;
const HF_PROBE_REPO = 'docling-project/docling-layout-heron';
const HF_API_TIMEOUT_MS = 8_000;
const HF_FILE_TIMEOUT_MS = 15_000;
const PYPI_TIMEOUT_MS = 8_000;

export type DoclingPhase =
  | 'idle'
  | 'preflight'
  | 'venv'
  | 'install'
  | 'models'
  | 'start'
  | 'verify'
  | 'ready'
  | 'blocked'
  | 'failed'
  | 'cancelled';

export type DoclingReasonCode =
  | 'python_missing'
  | 'python_too_old'
  | 'path_unsafe'
  | 'disk_low'
  | 'pypi_blocked'
  | 'hf_blocked_network'
  | 'hf_certificate'
  | 'hf_unreachable'
  | 'port_busy'
  | 'install_failed'
  | 'models_failed'
  | 'start_failed'
  | 'not_ready'
  | 'smoke_failed'
  | 'models_source_invalid'
  | 'cancelled'
  | 'unexpected';

export interface PreflightCheck {
  id: 'python' | 'path' | 'disk' | 'pypi' | 'huggingface' | 'port';
  ok: boolean;
  code?: DoclingReasonCode;
  detail: string;
}

export interface PreflightResult {
  ok: boolean;
  checks: PreflightCheck[];
  firstFailure?: PreflightCheck;
  pythonCommand?: string;
  pythonVersion?: { major: number; minor: number };
  port?: number;
  homeDir: string;
}

export interface DoclingPersistedState {
  enabled: boolean;
  mode: 'managed' | 'external';
  baseUrl?: string;
  installedVersion?: string;
  lastReasonCode?: DoclingReasonCode;
  lastReasonDetail?: string;
  updatedAt: number;
}

export interface DoclingStatusSnapshot {
  enabled: boolean;
  mode: 'managed' | 'external';
  phase: DoclingPhase;
  running: boolean;
  installed: boolean;
  baseUrl: string | null;
  reasonCode: DoclingReasonCode | null;
  reasonDetail: string | null;
  steps: Array<{ id: string; status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' }>;
  logTail: string[];
  preflight: PreflightResult | null;
  homeDir: string;
  pinnedVersion: string;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  cwd?: string;
}

export interface ManagerDeps {
  run: (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;
  spawnLongRunning: (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd?: string }) => ChildProcess;
  fetchImpl: typeof fetch;
  freeDiskGb: (dir: string) => number | null;
  findFreePort: (preferred: number) => Promise<number | null>;
  homeDir: () => string;
  platform: NodeJS.Platform;
  isProcessAlive: (pid: number) => boolean;
  getProcessCommandLine: (pid: number) => Promise<string | null>;
  killPid: (pid: number) => void;
  /** Hashed lock file for this platform and Python version, or null when none is shipped. */
  lockFileFor?: (version: { major: number; minor: number }) => string | null;
  /** Trusted root directory allowed for offline model imports (defaults to PAPYR_DOCLING_MODELS_ROOT or os.homedir()). */
  allowedModelsRoot?: () => string;
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

export function getDoclingHomeDir(platform: NodeJS.Platform = process.platform): string {
  const override = process.env.PAPYR_DOCLING_DIR?.trim();
  if (override) return path.resolve(override);
  const home = os.homedir();
  return platform === 'win32' ? path.join(home, '.papyr', 'docling') : path.join(home, '.papyr', 'docling');
}

export function evaluateDoclingPathSafety(
  dir: string,
  platform: NodeJS.Platform = process.platform
): { ok: boolean; detail: string } {
  const normalized = dir.replace(/\\/g, '/');
  if (/onedrive|dropbox|google drive|icloud/i.test(normalized)) {
    return { ok: false, detail: 'A pasta fica dentro de um serviço de sincronização (OneDrive/Dropbox/iCloud).' };
  }
  if (/WindowsApps|LocalCache\/Local/i.test(normalized)) {
    return { ok: false, detail: 'A pasta fica em área virtualizada do Python da Microsoft Store.' };
  }
  if (platform === 'win32' && dir.length > MAX_ROOT_PATH_LENGTH) {
    return {
      ok: false,
      detail: `Caminho longo demais (${dir.length} caracteres; máximo ${MAX_ROOT_PATH_LENGTH}) para o Windows sem suporte a caminhos longos.`,
    };
  }
  return { ok: true, detail: dir };
}

export function parsePythonVersion(output: string): { major: number; minor: number } | null {
  const m = output.match(/Python\s+(\d+)\.(\d+)/i);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

export type HfProbeVerdict = 'ok' | 'blocked' | 'certificate' | 'unreachable';

export function classifyHuggingFaceResponse(input: {
  status?: number;
  server?: string | null;
  contentType?: string | null;
  bodyHead?: string;
  errorMessage?: string;
}): HfProbeVerdict {
  const msg = (input.errorMessage || '').toLowerCase();
  if (msg) {
    if (/certificate|issuer|self.signed|cert_/.test(msg)) return 'certificate';
    return 'unreachable';
  }
  const server = (input.server || '').toLowerCase();
  const head = (input.bodyHead || '').toLowerCase();
  const looksLikeProxyBlock =
    server.includes('zscaler') ||
    head.includes('zscaler') ||
    head.includes('access denied') ||
    head.includes('blocked') ||
    (input.contentType || '').toLowerCase().includes('text/html');
  if (input.status === 200 && !looksLikeProxyBlock) return 'ok';
  if (input.status === 401 || input.status === 403 || input.status === 407 || looksLikeProxyBlock) {
    return 'blocked';
  }
  return 'unreachable';
}

export function reasonMessage(code: DoclingReasonCode): string {
  switch (code) {
    case 'python_missing':
      return 'Python 3.10 ou superior não foi encontrado. Instale o Python em python.org e tente novamente.';
    case 'python_too_old':
      return 'O Python encontrado é anterior à versão 3.10.';
    case 'path_unsafe':
      return 'A pasta de instalação não é segura (sincronizada ou com caminho longo).';
    case 'disk_low':
      return `Espaço livre insuficiente (mínimo ${MIN_FREE_DISK_GB} GB).`;
    case 'pypi_blocked':
      return 'Não foi possível acessar o PyPI (pypi.org). Sem ele não é possível instalar o Docling.';
    case 'hf_blocked_network':
      return 'A rede bloqueia o huggingface.co (proxy ou firewall corporativo). Os modelos do Docling não podem ser baixados aqui.';
    case 'hf_certificate':
      return 'O certificado do huggingface.co não é confiável nesta rede (inspeção SSL). Instale o certificado da empresa no sistema.';
    case 'hf_unreachable':
      return 'Não foi possível alcançar o huggingface.co. Verifique a conexão com a internet.';
    case 'port_busy':
      return 'Nenhuma porta local livre foi encontrada para o Docling.';
    case 'install_failed':
      return 'A instalação do docling-serve falhou. Veja os logs.';
    case 'models_failed':
      return 'O download dos modelos falhou. Veja os logs.';
    case 'start_failed':
      return 'O servidor do Docling não iniciou. Veja os logs.';
    case 'not_ready':
      return 'O servidor do Docling iniciou, mas não ficou pronto no tempo esperado.';
    case 'smoke_failed':
      return 'O Docling iniciou, mas falhou no teste de conversão.';
    case 'models_source_invalid':
      return 'A pasta de modelos informada não é válida.';
    case 'cancelled':
      return 'Ativação cancelada.';
    default:
      return 'Falha inesperada ao ativar o Docling.';
  }
}

// ---------------------------------------------------------------------------------------------
// Weights brought from another network
// ---------------------------------------------------------------------------------------------

function ensureTrailingSep(dirPath: string): string {
  return dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`;
}

/**
 * Returns the trusted root directory allowed for offline Docling model imports.
 * Defaults to the user's home directory (`os.homedir()`); advanced users with models
 * on another disk can set `PAPYR_DOCLING_MODELS_ROOT` in `.env`.
 */
export function resolveAllowedModelsRoot(overrideRoot?: string): string {
  const fromArg = overrideRoot?.trim();
  if (fromArg && path.isAbsolute(fromArg) && !/^(?:\\\\|\/\/)/.test(fromArg)) {
    return path.resolve(fromArg);
  }
  const fromEnv = process.env.PAPYR_DOCLING_MODELS_ROOT?.trim();
  if (fromEnv && path.isAbsolute(fromEnv) && !/^(?:\\\\|\/\/)/.test(fromEnv)) {
    return path.resolve(fromEnv);
  }
  return path.resolve(os.homedir());
}

/**
 * Validates a folder produced by `python -m docling.cli.tools models download --output-dir <dir>`
 * on another machine. Pure and synchronous so the HTTP route can reject bad input up front.
 */
export function validateModelsSource(
  source: unknown,
  modelsDir: string,
  homeDir: string,
  allowedRootDir?: string
): { ok: true; resolved: string } | { ok: false; detail: string } {
  const fail = (detail: string) => ({ ok: false as const, detail: `${reasonMessage('models_source_invalid')} ${detail}` });
  if (typeof source !== 'string' || !source.trim() || source.length > 500 || source.includes('\0')) {
    return fail('Informe o caminho completo da pasta.');
  }
  const trimmed = source.trim();
  if (/^(?:\\\\|\/\/)/.test(trimmed)) {
    return fail('Caminhos de rede (UNC) não são permitidos.');
  }
  if (!path.isAbsolute(trimmed)) return fail('Use o caminho completo (absoluto) da pasta.');

  const allowedRoot = resolveAllowedModelsRoot(allowedRootDir);
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(allowedRoot);
  } catch {
    rootReal = path.resolve(allowedRoot);
  }
  const rootPrefix = ensureTrailingSep(rootReal);
  const rawRootPrefix = ensureTrailingSep(path.resolve(allowedRoot));

  const candidate = path.resolve(trimmed);
  if (!candidate.startsWith(rootPrefix) && !candidate.startsWith(rawRootPrefix)) {
    return fail(
      `Por segurança, a pasta deve ficar dentro de ${allowedRoot} (para outro disco, defina PAPYR_DOCLING_MODELS_ROOT no .env).`
    );
  }

  let resolved: string;
  try {
    resolved = fs.realpathSync(candidate);
  } catch {
    return fail('A pasta não existe ou não pode ser lida.');
  }
  if (!resolved.startsWith(rootPrefix)) {
    return fail(
      `Por segurança, a pasta resolvida deve ficar dentro de ${allowedRoot} (para outro disco, defina PAPYR_DOCLING_MODELS_ROOT no .env).`
    );
  }
  try {
    if (!fs.statSync(resolved).isDirectory()) return fail('O caminho informado não é uma pasta.');
  } catch {
    return fail('A pasta não existe ou não pode ser lida.');
  }
  const inside = (child: string, parent: string) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  if (inside(resolved, homeDir) || inside(modelsDir, resolved)) {
    return fail('A pasta não pode ficar dentro (nem conter) a pasta de instalação do Papyr.');
  }
  const missing: string[] = [];
  for (const folder of REQUIRED_MODEL_FOLDERS) {
    const p = path.join(resolved, folder);
    if (!p.startsWith(rootPrefix)) {
      missing.push(folder);
      continue;
    }
    try {
      if (!fs.statSync(p).isDirectory() || fs.readdirSync(p).length === 0) missing.push(folder);
    } catch {
      missing.push(folder);
    }
  }
  if (missing.length) return fail(`Faltam estas subpastas: ${missing.join(', ')}.`);
  return { ok: true, resolved };
}

/** Copies only the expected model folders (never arbitrary content) and skips symbolic links. */
export async function copyModelsFolder(
  source: string,
  destDir: string,
  signal: AbortSignal,
  allowedRootDir?: string
): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    const allowedRoot = resolveAllowedModelsRoot(allowedRootDir);
    let rootReal: string;
    try {
      rootReal = fs.realpathSync(allowedRoot);
    } catch {
      rootReal = path.resolve(allowedRoot);
    }
    const rootPrefix = ensureTrailingSep(rootReal);
    const resolvedSource = fs.realpathSync(path.resolve(source));
    if (!resolvedSource.startsWith(rootPrefix)) {
      return { ok: false, detail: reasonMessage('models_source_invalid') };
    }

    await fs.promises.mkdir(destDir, { recursive: true });
    for (const folder of REQUIRED_MODEL_FOLDERS) {
      if (signal.aborted) return { ok: false, detail: reasonMessage('cancelled') };
      const srcFolder = path.join(resolvedSource, folder);
      if (!srcFolder.startsWith(rootPrefix)) {
        return { ok: false, detail: reasonMessage('models_source_invalid') };
      }
      await fs.promises.cp(srcFolder, path.join(destDir, folder), {
        recursive: true,
        force: true,
        dereference: false,
        filter: (src) => !fs.lstatSync(src).isSymbolicLink(),
      });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, detail: `${reasonMessage('models_failed')} (${(err as Error).message.slice(0, 120)})` };
  }
}

// ---------------------------------------------------------------------------------------------
// Default dependencies (real OS access)
// ---------------------------------------------------------------------------------------------

const ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'COMSPEC',
  'LANG',
  'LC_ALL',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
];

export function buildChildEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.PYTHONUNBUFFERED = '1';
  env.PYTHONIOENCODING = 'utf-8';
  env.PIP_DISABLE_PIP_VERSION_CHECK = '1';
  env.HF_HUB_DISABLE_TELEMETRY = '1';
  env.DO_NOT_TRACK = '1';
  env.ANONYMIZED_TELEMETRY = 'False';
  return { ...env, ...extra };
}

function defaultRun(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(cmd, args, {
      shell: false,
      windowsHide: true,
      env: opts.env ?? buildChildEnv(),
      cwd: opts.cwd,
    });
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, timedOut });
    };
    const onAbort = () => killTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, opts.timeoutMs ?? 60_000);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const pump = (chunk: Buffer, which: 'out' | 'err') => {
      const text = chunk.toString('utf8');
      if (which === 'out') stdout = (stdout + text).slice(-20_000);
      else stderr = (stderr + text).slice(-20_000);
      if (opts.onLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) opts.onLine(line.trim().slice(0, 300));
        }
      }
    };
    child.stdout?.on('data', (c: Buffer) => pump(c, 'out'));
    child.stderr?.on('data', (c: Buffer) => pump(c, 'err'));
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code));
  });
}

export function killPid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { shell: false, windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }, 3_000).unref();
    }
  } catch {
    // best effort
  }
}

export function killTree(child: ChildProcess): void {
  if (!child.pid || child.killed) return;
  killPid(child.pid);
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Command line of a running process, used to make sure a stale PID really is our docling server
 * before killing it (PIDs get reused). Returns null when it cannot be determined.
 */
export async function readProcessCommandLine(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (process.platform === 'linux') {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim() || null;
    } catch {
      return null;
    }
  }
  const res =
    process.platform === 'win32'
      ? await defaultRun(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
          ],
          { timeoutMs: 8_000 }
        )
      : await defaultRun('ps', ['-p', String(pid), '-o', 'command='], { timeoutMs: 5_000 });
  const line = res.stdout.trim();
  return res.code === 0 && line ? line : null;
}

function defaultFreeDiskGb(dir: string): number | null {
  try {
    let probe = dir;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const stat = fs.statfsSync(probe);
    return (Number(stat.bavail) * Number(stat.bsize)) / 2 ** 30;
  } catch {
    return null;
  }
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function defaultFindFreePort(preferred: number): Promise<number | null> {
  for (let p = preferred; p < preferred + 20; p++) {
    if (await isPortFree(p)) return p;
  }
  return null;
}

export const defaultManagerDeps: ManagerDeps = {
  run: defaultRun,
  spawnLongRunning: (cmd, args, opts) =>
    spawn(cmd, args, { shell: false, windowsHide: true, env: opts.env, cwd: opts.cwd }),
  fetchImpl: (...a) => fetch(...a),
  freeDiskGb: defaultFreeDiskGb,
  findFreePort: defaultFindFreePort,
  homeDir: () => getDoclingHomeDir(),
  platform: process.platform,
  isProcessAlive: isPidAlive,
  getProcessCommandLine: readProcessCommandLine,
  killPid,
};

// ---------------------------------------------------------------------------------------------
// Persisted state
// ---------------------------------------------------------------------------------------------

function stateFilePath(): string {
  return path.join(getConfigDir(), STATE_FILE_NAME);
}

export function readDoclingState(): DoclingPersistedState {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFilePath(), 'utf8')) as Partial<DoclingPersistedState>;
    return {
      enabled: parsed.enabled === true,
      mode: parsed.mode === 'external' ? 'external' : 'managed',
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : undefined,
      installedVersion: typeof parsed.installedVersion === 'string' ? parsed.installedVersion : undefined,
      lastReasonCode: parsed.lastReasonCode,
      lastReasonDetail: typeof parsed.lastReasonDetail === 'string' ? parsed.lastReasonDetail : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return { enabled: false, mode: 'managed', updatedAt: 0 };
  }
}

export function writeDoclingState(patch: Partial<DoclingPersistedState>): DoclingPersistedState {
  const next: DoclingPersistedState = { ...readDoclingState(), ...patch, updatedAt: Date.now() };
  const dir = getConfigDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${stateFilePath()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  try {
    fs.renameSync(tmp, stateFilePath());
  } catch {
    // Windows can reject renames inside synced folders: fall back to a direct write
    fs.writeFileSync(stateFilePath(), JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.rmSync(tmp, { force: true });
  }
  return next;
}

// ---------------------------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------------------------

async function timedFetch(
  deps: ManagerDeps,
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await deps.fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readHead(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 400);
  } catch {
    return '';
  }
}

async function checkHuggingFace(deps: ManagerDeps, signal?: AbortSignal): Promise<PreflightCheck> {
  const apiUrl = `https://huggingface.co/api/models/${HF_PROBE_REPO}`;
  try {
    const res = await timedFetch(deps, apiUrl, HF_API_TIMEOUT_MS, signal);
    const head = await readHead(res);
    let verdict = classifyHuggingFaceResponse({
      status: res.status,
      server: res.headers.get('server'),
      contentType: res.headers.get('content-type'),
      bodyHead: head,
    });
    if (verdict === 'ok' && !/"id"\s*:/.test(head) && !head.trim().startsWith('{')) verdict = 'blocked';
    if (verdict !== 'ok') return hfFailure(verdict, `API respondeu HTTP ${res.status}`);

    // The API host and the file CDN can be filtered separately: exercise a small real file too.
    const fileUrl = `https://huggingface.co/${HF_PROBE_REPO}/resolve/main/config.json`;
    const fileRes = await timedFetch(deps, fileUrl, HF_FILE_TIMEOUT_MS, signal);
    const fileHead = await readHead(fileRes);
    const fileVerdict = classifyHuggingFaceResponse({
      status: fileRes.status,
      server: fileRes.headers.get('server'),
      contentType: fileRes.headers.get('content-type'),
      bodyHead: fileHead,
    });
    const looksJson = fileHead.trim().startsWith('{');
    if (fileVerdict === 'ok' || (fileRes.status === 200 && looksJson)) {
      return { id: 'huggingface', ok: true, detail: 'huggingface.co acessível (API e arquivos).' };
    }
    return hfFailure(fileVerdict, `Arquivo respondeu HTTP ${fileRes.status}`);
  } catch (err) {
    if (signal?.aborted) throw err;
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    const message = `${cause?.code || ''} ${cause?.message || ''} ${(err as Error).message || ''}`;
    return hfFailure(classifyHuggingFaceResponse({ errorMessage: message }), message.trim().slice(0, 140));
  }
}

function hfFailure(verdict: HfProbeVerdict, detail: string): PreflightCheck {
  const code: DoclingReasonCode =
    verdict === 'blocked'
      ? 'hf_blocked_network'
      : verdict === 'certificate'
      ? 'hf_certificate'
      : 'hf_unreachable';
  return { id: 'huggingface', ok: false, code, detail: `${reasonMessage(code)} (${detail})` };
}

async function checkPypi(deps: ManagerDeps, signal?: AbortSignal): Promise<PreflightCheck> {
  try {
    const res = await timedFetch(deps, 'https://pypi.org/simple/pip/', PYPI_TIMEOUT_MS, signal);
    if (res.status === 200) return { id: 'pypi', ok: true, detail: 'pypi.org acessível.' };
    return { id: 'pypi', ok: false, code: 'pypi_blocked', detail: `${reasonMessage('pypi_blocked')} (HTTP ${res.status})` };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { id: 'pypi', ok: false, code: 'pypi_blocked', detail: reasonMessage('pypi_blocked') };
  }
}

async function findPython(
  deps: ManagerDeps,
  signal?: AbortSignal
): Promise<{ command: string | null; tooOld: boolean; version?: { major: number; minor: number } }> {
  const candidates = deps.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  let sawOld = false;
  for (const cmd of candidates) {
    const args = cmd === 'py' ? ['-3', '--version'] : ['--version'];
    const res = await deps.run(cmd, args, { timeoutMs: 8_000, signal });
    const version = parsePythonVersion(`${res.stdout}\n${res.stderr}`);
    if (res.code !== 0 || !version) continue;
    if (version.major > 3 || (version.major === 3 && version.minor >= 10)) {
      const probe = await deps.run(cmd, [...(cmd === 'py' ? ['-3'] : []), '-c', 'import venv, ensurepip; print("ok")'], {
        timeoutMs: 15_000,
        signal,
      });
      if (probe.code === 0 && probe.stdout.includes('ok')) return { command: cmd, tooOld: false, version };
    } else {
      sawOld = true;
    }
  }
  return { command: null, tooOld: sawOld };
}

export interface PreflightOptions {
  /** Weights are already on disk (or provided locally): no need to reach huggingface.co. */
  skipHuggingFace?: boolean;
  /** docling-serve is already installed: no need to reach PyPI. */
  skipPypi?: boolean;
}

export async function runDoclingPreflight(
  deps: ManagerDeps = defaultManagerDeps,
  signal?: AbortSignal,
  options: PreflightOptions = {}
): Promise<PreflightResult> {
  const homeDir = deps.homeDir();
  const checks: PreflightCheck[] = [];

  const py = await findPython(deps, signal);
  checks.push(
    py.command
      ? { id: 'python', ok: true, detail: `Python encontrado (${py.command}).` }
      : {
          id: 'python',
          ok: false,
          code: py.tooOld ? 'python_too_old' : 'python_missing',
          detail: reasonMessage(py.tooOld ? 'python_too_old' : 'python_missing'),
        }
  );

  const safety = evaluateDoclingPathSafety(homeDir, deps.platform);
  checks.push(
    safety.ok
      ? { id: 'path', ok: true, detail: homeDir }
      : { id: 'path', ok: false, code: 'path_unsafe', detail: `${reasonMessage('path_unsafe')} ${safety.detail}` }
  );

  const freeGb = deps.freeDiskGb(homeDir);
  checks.push(
    freeGb === null || freeGb >= MIN_FREE_DISK_GB
      ? { id: 'disk', ok: true, detail: freeGb === null ? 'Espaço livre não medido.' : `${freeGb.toFixed(1)} GB livres.` }
      : { id: 'disk', ok: false, code: 'disk_low', detail: `${reasonMessage('disk_low')} (${freeGb.toFixed(1)} GB livres)` }
  );

  const pypiCheck: Promise<PreflightCheck> = options.skipPypi
    ? Promise.resolve({ id: 'pypi', ok: true, detail: 'Docling já instalado: acesso ao PyPI não é necessário.' })
    : checkPypi(deps, signal);
  const hfCheck: Promise<PreflightCheck> = options.skipHuggingFace
    ? Promise.resolve({
        id: 'huggingface',
        ok: true,
        detail: 'Modelos já disponíveis localmente: acesso ao huggingface.co não é necessário.',
      })
    : checkHuggingFace(deps, signal);
  const [pypi, hf] = await Promise.all([pypiCheck, hfCheck]);
  checks.push(pypi, hf);

  const port = await deps.findFreePort(DOCLING_DEFAULT_PORT);
  checks.push(
    port
      ? { id: 'port', ok: true, detail: `Porta ${port} livre em 127.0.0.1.` }
      : { id: 'port', ok: false, code: 'port_busy', detail: reasonMessage('port_busy') }
  );

  const firstFailure = checks.find((c) => !c.ok);
  return {
    ok: !firstFailure,
    checks,
    firstFailure,
    pythonCommand: py.command ?? undefined,
    pythonVersion: py.version,
    port: port ?? undefined,
    homeDir,
  };
}

// ---------------------------------------------------------------------------------------------
// Activation job
// ---------------------------------------------------------------------------------------------

const STEP_IDS = ['preflight', 'venv', 'install', 'models', 'start', 'verify'] as const;
type StepId = (typeof STEP_IDS)[number];

interface JobState {
  phase: DoclingPhase;
  steps: Record<StepId, 'pending' | 'running' | 'done' | 'failed' | 'skipped'>;
  reasonCode: DoclingReasonCode | null;
  reasonDetail: string | null;
  logs: string[];
  preflight: PreflightResult | null;
  controller: AbortController | null;
  active: boolean;
}

export class DoclingManager {
  private deps: ManagerDeps;
  private job: JobState = DoclingManager.freshJob();
  private serverProcess: ChildProcess | null = null;
  private apiKey: string | null = null;
  private runningPort: number | null = null;

  constructor(deps: ManagerDeps = defaultManagerDeps) {
    this.deps = deps;
  }

  private static freshJob(): JobState {
    return {
      phase: 'idle',
      steps: { preflight: 'pending', venv: 'pending', install: 'pending', models: 'pending', start: 'pending', verify: 'pending' },
      reasonCode: null,
      reasonDetail: null,
      logs: [],
      preflight: null,
      controller: null,
      active: false,
    };
  }

  private log(line: string): void {
    this.job.logs.push(line.slice(0, 300));
    if (this.job.logs.length > MAX_LOG_LINES) this.job.logs.splice(0, this.job.logs.length - MAX_LOG_LINES);
  }

  private venvPython(): string {
    const home = this.deps.homeDir();
    return this.deps.platform === 'win32'
      ? path.join(home, 'venv', 'Scripts', 'python.exe')
      : path.join(home, 'venv', 'bin', 'python');
  }

  private modelsDir(): string {
    return path.join(this.deps.homeDir(), 'models');
  }

  isActivating(): boolean {
    return this.job.active;
  }

  isServerRunning(): boolean {
    return Boolean(this.serverProcess && this.serverProcess.exitCode === null && !this.serverProcess.killed);
  }

  /** Base URL and API key of the managed server, only while it is running. */
  getManagedEndpoint(): { baseUrl: string; apiKey: string } | null {
    if (!this.isServerRunning() || !this.runningPort || !this.apiKey) return null;
    return { baseUrl: `http://127.0.0.1:${this.runningPort}`, apiKey: this.apiKey };
  }

  getStatus(): DoclingStatusSnapshot {
    const persisted = readDoclingState();
    const venvOk = fs.existsSync(this.venvPython());
    const endpoint = this.getManagedEndpoint();
    return {
      enabled: persisted.enabled,
      mode: persisted.mode,
      phase: this.job.phase,
      running: this.isServerRunning(),
      installed: venvOk && persisted.installedVersion === DOCLING_SERVE_PINNED_VERSION,
      baseUrl: endpoint?.baseUrl ?? persisted.baseUrl ?? null,
      reasonCode: this.job.reasonCode ?? persisted.lastReasonCode ?? null,
      reasonDetail: this.job.reasonDetail ?? persisted.lastReasonDetail ?? null,
      steps: STEP_IDS.map((id) => ({ id, status: this.job.steps[id] })),
      logTail: this.job.logs.slice(-40),
      preflight: this.job.preflight,
      homeDir: this.deps.homeDir(),
      pinnedVersion: DOCLING_SERVE_PINNED_VERSION,
    };
  }

  async preflight(): Promise<PreflightResult> {
    const result = await runDoclingPreflight(this.deps);
    this.job.preflight = result;
    return result;
  }

  cancel(): boolean {
    if (!this.job.active || !this.job.controller) return false;
    this.job.controller.abort();
    return true;
  }

  async stop(): Promise<void> {
    if (this.serverProcess) {
      killTree(this.serverProcess);
      this.serverProcess = null;
      this.removePidFile();
    }
    this.runningPort = null;
    this.apiKey = null;
    if (this.job.phase === 'ready') this.job.phase = 'idle';
  }

  async disable(): Promise<void> {
    await this.stop();
    writeDoclingState({ enabled: false });
  }

  /** Starts activation in the background. Returns false when one is already running. */
  startActivation(opts: { modelsSource?: string } = {}): boolean {
    if (this.job.active) return false;
    this.job = DoclingManager.freshJob();
    this.job.active = true;
    this.job.controller = new AbortController();
    void this.runActivation(this.job.controller.signal, opts.modelsSource).finally(() => {
      this.job.active = false;
      this.job.controller = null;
    });
    return true;
  }

  private pidFilePath(): string {
    return path.join(this.deps.homeDir(), PID_FILE_NAME);
  }

  private writePidFile(pid: number | undefined, port: number): void {
    if (!pid) return;
    try {
      fs.mkdirSync(this.deps.homeDir(), { recursive: true });
      fs.writeFileSync(this.pidFilePath(), JSON.stringify({ pid, port, startedAt: Date.now() }), { mode: 0o600 });
    } catch {
      // best effort: the PID file only helps recover from a crash
    }
  }

  private removePidFile(): void {
    fs.rmSync(this.pidFilePath(), { force: true });
  }

  /**
   * Kills a docling server left running by a previous Papyr process that died abruptly.
   * The PID is only killed when its command line really is our docling server.
   */
  async reapOrphan(): Promise<'none' | 'stale' | 'killed' | 'skipped'> {
    let info: { pid?: number };
    try {
      info = JSON.parse(fs.readFileSync(this.pidFilePath(), 'utf8')) as { pid?: number };
    } catch {
      return 'none';
    }
    const pid = Number(info.pid);
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || (this.serverProcess && this.serverProcess.pid === pid)) {
      this.removePidFile();
      return 'stale';
    }
    if (!this.deps.isProcessAlive(pid)) {
      this.removePidFile();
      return 'stale';
    }
    const commandLine = (await this.deps.getProcessCommandLine(pid)) || '';
    if (!/docling_serve/i.test(commandLine)) {
      // alive but unknown (or reused PID): never kill what we cannot identify
      if (commandLine) this.removePidFile();
      return 'skipped';
    }
    this.deps.killPid(pid);
    await new Promise((r) => setTimeout(r, 1_000));
    this.removePidFile();
    return 'killed';
  }

  private fail(step: StepId, code: DoclingReasonCode, detail?: string): void {
    this.job.steps[step] = 'failed';
    this.job.reasonCode = code;
    this.job.reasonDetail = detail || reasonMessage(code);
    this.job.phase = code === 'cancelled' ? 'cancelled' : code.startsWith('hf_') || code === 'pypi_blocked' ? 'blocked' : 'failed';
    writeDoclingState({ enabled: false, lastReasonCode: code, lastReasonDetail: this.job.reasonDetail });
  }

  private async runActivation(signal: AbortSignal, modelsSource?: string): Promise<void> {
    const home = this.deps.homeDir();
    try {
      // 1. Preflight: nothing is installed unless every requirement is met.
      this.job.phase = 'preflight';
      this.job.steps.preflight = 'running';
      const modelsPresent = fs.existsSync(path.join(this.modelsDir(), MODELS_MARKER));
      const allowedModelsRoot = this.deps.allowedModelsRoot?.();
      if (modelsSource) {
        const check = validateModelsSource(modelsSource, this.modelsDir(), home, allowedModelsRoot);
        if (!check.ok) {
          this.log(check.detail);
          return this.fail('preflight', 'models_source_invalid', check.detail);
        }
      }
      const alreadyInstalled =
        readDoclingState().installedVersion === DOCLING_SERVE_PINNED_VERSION && fs.existsSync(this.venvPython());
      const pre = await runDoclingPreflight(this.deps, signal, {
        skipHuggingFace: Boolean(modelsSource) || modelsPresent,
        skipPypi: alreadyInstalled,
      });
      this.job.preflight = pre;
      if (!pre.ok || !pre.pythonCommand || !pre.port) {
        const f = pre.firstFailure;
        this.log(`Verificação de requisitos falhou: ${f?.detail || 'desconhecido'}`);
        this.fail('preflight', f?.code || 'unexpected', f?.detail);
        return;
      }
      this.job.steps.preflight = 'done';
      await this.reapOrphan();

      // 2. Private virtualenv
      this.job.phase = 'venv';
      const venvPy = this.venvPython();
      // The "installed" flag lives in the global state file: it only counts when this very venv
      // already existed (deleting the folder must trigger a fresh install).
      const venvExisted = fs.existsSync(venvPy);
      if (venvExisted) {
        this.job.steps.venv = 'skipped';
      } else {
        this.job.steps.venv = 'running';
        fs.mkdirSync(home, { recursive: true });
        const py = pre.pythonCommand;
        const args = [...(py === 'py' ? ['-3'] : []), '-m', 'venv', path.join(home, 'venv')];
        const res = await this.deps.run(py, args, { timeoutMs: 120_000, signal, onLine: (l) => this.log(l) });
        if (signal.aborted) return this.fail('venv', 'cancelled');
        if (res.code !== 0 || !fs.existsSync(venvPy)) return this.fail('venv', 'install_failed', 'Não foi possível criar o ambiente virtual.');
        this.job.steps.venv = 'done';
      }

      // 3. docling-serve (pinned, wheels only)
      this.job.phase = 'install';
      if (venvExisted && readDoclingState().installedVersion === DOCLING_SERVE_PINNED_VERSION) {
        this.job.steps.install = 'skipped';
      } else {
        this.job.steps.install = 'running';
        // With a lock for this platform every package (including transitive ones) is verified by
        // SHA-256; without one we still pin docling-serve itself but transitive versions can drift.
        const lockFile = pre.pythonVersion ? (this.deps.lockFileFor ?? defaultLockFileFor)(pre.pythonVersion) : null;
        const baseArgs = [
          '-m', 'pip', 'install',
          '--no-input', '--only-binary=:all:',
          '--timeout', String(PIP_TIMEOUT_SECONDS), '--retries', '10',
          '--progress-bar', 'off',
        ];
        if (lockFile) {
          this.log('Instalando com dependências travadas e verificadas por hash (SHA-256).');
        } else {
          this.log('Sem arquivo de hashes para esta plataforma: instalando a versão fixa, sem verificar dependências transitivas.');
        }
        const res = await this.deps.run(
          venvPy,
          lockFile
            ? [...baseArgs, '--require-hashes', '--no-deps', '-r', lockFile]
            : [...baseArgs, `docling-serve==${DOCLING_SERVE_PINNED_VERSION}`],
          { timeoutMs: 45 * 60_000, signal, onLine: (l) => this.log(l) }
        );
        if (signal.aborted) return this.fail('install', 'cancelled');
        if (res.code !== 0) return this.fail('install', 'install_failed', `${reasonMessage('install_failed')} (código ${res.code ?? 'n/d'}${res.timedOut ? ', tempo esgotado' : ''})`);
        writeDoclingState({ installedVersion: DOCLING_SERVE_PINNED_VERSION });
        this.job.steps.install = 'done';
      }

      // 4. Model weights, into a private folder (downloaded, or copied from a folder the user brought)
      this.job.phase = 'models';
      const modelsDir = this.modelsDir();
      if (fs.existsSync(path.join(modelsDir, MODELS_MARKER)) && !modelsSource) {
        this.job.steps.models = 'skipped';
      } else if (modelsSource) {
        this.job.steps.models = 'running';
        this.log(`Copiando modelos de ${modelsSource} ...`);
        const copied = await copyModelsFolder(modelsSource, modelsDir, signal, allowedModelsRoot);
        if (signal.aborted) return this.fail('models', 'cancelled');
        if (!copied.ok) return this.fail('models', 'models_failed', copied.detail);
        fs.writeFileSync(path.join(modelsDir, MODELS_MARKER), new Date().toISOString());
        this.job.steps.models = 'done';
      } else {
        this.job.steps.models = 'running';
        fs.mkdirSync(modelsDir, { recursive: true });
        // No model names: the CLI's default set (layout, tableformer, code_formula, picture and form-field
        // classifiers, rapidocr) is exactly what the server loads at boot with HF_HUB_OFFLINE=1.
        const res = await this.deps.run(
          venvPy,
          ['-m', 'docling.cli.tools', 'models', 'download', '--output-dir', modelsDir],
          { timeoutMs: 60 * 60_000, signal, env: buildChildEnv(), onLine: (l) => this.log(l) }
        );
        if (signal.aborted) return this.fail('models', 'cancelled');
        if (res.code !== 0) return this.fail('models', 'models_failed', `${reasonMessage('models_failed')} (código ${res.code ?? 'n/d'}${res.timedOut ? ', tempo esgotado' : ''})`);
        fs.writeFileSync(path.join(modelsDir, MODELS_MARKER), new Date().toISOString());
        this.job.steps.models = 'done';
      }

      // 5. Start the server (loopback only, random API key, offline weights)
      this.job.phase = 'start';
      this.job.steps.start = 'running';
      const started = await this.startServer(pre.port, signal);
      if (!started) {
        if (signal.aborted) return this.fail('start', 'cancelled');
        return this.fail('start', 'start_failed');
      }
      this.job.steps.start = 'done';

      // 6. Wait for /ready and run a smoke conversion
      this.job.phase = 'verify';
      this.job.steps.verify = 'running';
      const ready = await this.waitForReady(signal);
      if (signal.aborted) {
        await this.stop();
        return this.fail('verify', 'cancelled');
      }
      if (!ready) {
        await this.stop();
        return this.fail('verify', 'not_ready');
      }
      const smoke = await this.smokeTest(signal);
      if (!smoke) {
        await this.stop();
        return this.fail('verify', 'smoke_failed');
      }
      this.job.steps.verify = 'done';
      this.job.phase = 'ready';
      this.job.reasonCode = null;
      this.job.reasonDetail = null;
      writeDoclingState({
        enabled: true,
        mode: 'managed',
        baseUrl: `http://127.0.0.1:${pre.port}`,
        lastReasonCode: undefined,
        lastReasonDetail: undefined,
      });
      this.log('Docling pronto.');
    } catch (err) {
      await this.stop();
      if (signal.aborted) {
        this.fail('preflight', 'cancelled');
        return;
      }
      this.log(`Erro inesperado: ${(err as Error).message}`);
      this.fail('preflight', 'unexpected');
    }
  }

  /** Starts an already-installed managed server (used on app start when the user opted in). */
  async ensureStarted(signal?: AbortSignal): Promise<boolean> {
    if (this.isServerRunning()) return true;
    const persisted = readDoclingState();
    if (!persisted.enabled || persisted.mode !== 'managed') return false;
    if (!fs.existsSync(this.venvPython()) || !fs.existsSync(path.join(this.modelsDir(), MODELS_MARKER))) return false;
    await this.reapOrphan();
    const port = await this.deps.findFreePort(DOCLING_DEFAULT_PORT);
    if (!port) return false;
    const ctrl = new AbortController();
    const sig = signal ?? ctrl.signal;
    if (!(await this.startServer(port, sig))) return false;
    const ready = await this.waitForReady(sig);
    if (!ready) await this.stop();
    return ready;
  }

  private async startServer(port: number, signal: AbortSignal): Promise<boolean> {
    if (this.isServerRunning()) await this.stop();
    this.apiKey = crypto.randomBytes(24).toString('base64url');
    const env = buildChildEnv({
      DOCLING_SERVE_API_KEY: this.apiKey,
      DOCLING_SERVE_ARTIFACTS_PATH: this.modelsDir(),
      DOCLING_SERVE_ENABLE_REMOTE_SERVICES: 'false',
      DOCLING_SERVE_ENABLE_UI: 'false',
      DOCLING_SERVE_ENABLE_API_DOCS: 'false',
      HF_HUB_OFFLINE: '1',
    });
    const child = this.deps.spawnLongRunning(
      this.venvPython(),
      ['-m', 'docling_serve', 'run', '--host', '127.0.0.1', '--port', String(port)],
      { env, cwd: this.deps.homeDir() }
    );
    const onData = (c: Buffer) => {
      for (const line of c.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) this.log(line.trim());
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('exit', () => {
      if (this.serverProcess === child) {
        this.serverProcess = null;
        this.runningPort = null;
        this.removePidFile();
      }
    });
    this.serverProcess = child;
    this.runningPort = port;
    this.writePidFile(child.pid, port);
    // give the process a moment to fail fast on bad arguments
    await new Promise((r) => setTimeout(r, 1_500));
    if (signal.aborted) return false;
    return this.isServerRunning();
  }

  private async waitForReady(signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline && !signal.aborted) {
      if (!this.isServerRunning()) return false;
      try {
        const res = await timedFetch(this.deps, `http://127.0.0.1:${this.runningPort}/ready`, 3_000, signal);
        if (res.ok) return true;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 2_000));
    }
    return false;
  }

  private async smokeTest(signal: AbortSignal): Promise<boolean> {
    const endpoint = this.getManagedEndpoint();
    if (!endpoint) return false;
    try {
      const pdf = buildSmokePdf();
      const form = new FormData();
      form.append('files', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), 'smoke.pdf');
      form.append('to_formats', 'md');
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), 120_000);
      try {
        const res = await this.deps.fetchImpl(`${endpoint.baseUrl}/v1/convert/file`, {
          method: 'POST',
          body: form,
          headers: { 'X-Api-Key': endpoint.apiKey },
          signal: controller.signal,
        });
        if (!res.ok) return false;
        const payload = (await res.json().catch(() => null)) as {
          document?: { md_content?: string };
          md_content?: string;
        } | null;
        const md = String(payload?.document?.md_content || payload?.md_content || '');
        return /papyr/i.test(md);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
    } catch {
      return false;
    }
  }
}

/** Minimal single-page PDF containing the word "Papyr", used for the smoke test. */
export function buildSmokePdf(): Buffer {
  const content = 'BT /F1 24 Tf 72 700 Td (Papyr smoke test) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

export const doclingManager = new DoclingManager();
