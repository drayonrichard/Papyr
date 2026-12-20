/**
 * Tests for the optional IBM Docling manager (server/doclingManager.ts).
 * Everything external (Python, network, child processes, disk) is faked, so this never
 * installs or downloads anything. Run with: npm run test:docling
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  buildChildEnv,
  buildSmokePdf,
  classifyHuggingFaceResponse,
  DOCLING_SERVE_PINNED_VERSION,
  DoclingManager,
  evaluateDoclingPathSafety,
  parsePythonVersion,
  readDoclingState,
  REQUIRED_MODEL_FOLDERS,
  runDoclingPreflight,
  validateModelsSource,
  type ManagerDeps,
  type RunResult,
} from '../server/doclingManager.ts';

type FetchBehavior = 'ok' | 'zscaler' | 'cert' | 'pypi_down';

interface FakeOptions {
  home: string;
  fetchBehavior?: FetchBehavior;
  python?: 'ok' | 'missing' | 'old';
  freeGb?: number | null;
  port?: number | null;
  pipBlocksUntilAbort?: boolean;
  /** pid -> command line (null = alive but unreadable). Absent pid = not running. */
  processes?: Map<number, string | null>;
  /** Hashed lock file to offer to the installer (null = none shipped for this platform). */
  lockFile?: string | null;
}

interface Recorder {
  runs: Array<{ cmd: string; args: string[] }>;
  spawns: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }>;
  killed: number[];
}

function res(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

function makeDeps(opts: FakeOptions): { deps: ManagerDeps; rec: Recorder } {
  const rec: Recorder = { runs: [], spawns: [], killed: [] };
  const behavior = opts.fetchBehavior ?? 'ok';
  const platform: NodeJS.Platform = 'linux';

  const fetchImpl: typeof fetch = async (input) => {
    const parsed = new URL(String(input));
    const host = parsed.hostname;
    if (host === 'pypi.org') {
      return behavior === 'pypi_down' ? res(403, '<html>blocked</html>', { 'content-type': 'text/html' }) : res(200, 'ok');
    }
    if (host === 'huggingface.co') {
      if (behavior === 'zscaler') {
        return res(403, '<html><head><title>Zscaler</title></head>Access denied</html>', {
          server: 'Zscaler/6.2',
          'content-type': 'text/html',
        });
      }
      if (behavior === 'cert') {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', message: 'unable to get local issuer certificate' },
        });
      }
      return parsed.pathname.startsWith('/api/models/')
        ? res(200, '{"id":"docling-project/docling-layout-heron"}', { 'content-type': 'application/json' })
        : res(200, '{"architectures":["x"]}', { 'content-type': 'application/json' });
    }
    if (parsed.pathname === '/ready') return res(200, '{"status":"ok"}');
    if (parsed.pathname === '/v1/convert/file') {
      return res(200, JSON.stringify({ document: { md_content: '# Papyr smoke test' } }), {
        'content-type': 'application/json',
      });
    }
    return res(404, 'not found');
  };

  const run: ManagerDeps['run'] = async (cmd, args, runOpts): Promise<RunResult> => {
    rec.runs.push({ cmd, args });
    const joined = args.join(' ');
    if (args[0] === '--version') {
      if (opts.python === 'missing') return { code: null, stdout: '', stderr: '' };
      return { code: 0, stdout: opts.python === 'old' ? 'Python 3.8.10' : 'Python 3.12.10', stderr: '' };
    }
    if (joined.includes('import venv, ensurepip')) return { code: 0, stdout: 'ok\n', stderr: '' };
    if (joined.includes('-m venv')) {
      const target = args[args.length - 1];
      const py = path.join(target, 'bin', 'python');
      fs.mkdirSync(path.dirname(py), { recursive: true });
      fs.writeFileSync(py, '');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (joined.includes('-m pip install')) {
      if (opts.pipBlocksUntilAbort) {
        await new Promise<void>((resolve) => {
          if (runOpts?.signal?.aborted) return resolve();
          runOpts?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { code: null, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    }
    if (joined.includes('models download')) return { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected command' };
  };

  const deps: ManagerDeps = {
    run,
    spawnLongRunning: (cmd, args, spawnOpts) => {
      rec.spawns.push({ cmd, args, env: spawnOpts.env });
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        exitCode: null,
        killed: false,
        pid: undefined,
      });
      return child as unknown as ChildProcess;
    },
    fetchImpl,
    freeDiskGb: () => (opts.freeGb === undefined ? 100 : opts.freeGb),
    findFreePort: async () => (opts.port === undefined ? 5999 : opts.port),
    homeDir: () => opts.home,
    platform,
    isProcessAlive: (pid) => (opts.processes ? opts.processes.has(pid) : false),
    getProcessCommandLine: async (pid) => (opts.processes ? opts.processes.get(pid) ?? null : null),
    killPid: (pid) => {
      rec.killed.push(pid);
      opts.processes?.delete(pid);
    },
    lockFileFor: () => opts.lockFile ?? null,
    allowedModelsRoot: () => path.dirname(opts.home),
  };
  return { deps, rec };
}

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitFor: tempo esgotado');
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function main() {
  // os.tmpdir() can sit inside OneDrive on corporate machines, which the manager rightly refuses
  const syncedFolder = /onedrive|dropbox|google drive|icloud/i;
  const baseDir = syncedFolder.test(os.tmpdir()) ? os.homedir() : os.tmpdir();
  const root = fs.mkdtempSync(path.join(baseDir, 'papyr-docling-test-'));
  const previousConfigDir = process.env.PAPYR_CONFIG_DIR;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.PAPYR_CONFIG_DIR = path.join(root, 'config');
  const freshHome = (name: string) => path.join(root, name);

  try {
    console.log('\n1. Funções puras');
    assert.deepEqual(parsePythonVersion('Python 3.12.10'), { major: 3, minor: 12 });
    assert.equal(parsePythonVersion('nao e python'), null);
    assert.equal(evaluateDoclingPathSafety('C:/Users/x/OneDrive - NTT Ltd/Docs/docling', 'win32').ok, false);
    assert.equal(evaluateDoclingPathSafety('C:/Users/x/AppData/Local/Packages/WindowsApps/py/LocalCache/Local/d', 'win32').ok, false);
    assert.equal(evaluateDoclingPathSafety(`C:/${'a'.repeat(80)}`, 'win32').ok, false);
    assert.equal(evaluateDoclingPathSafety('C:/Users/x/.papyr/docling', 'win32').ok, true);
    assert.equal(evaluateDoclingPathSafety(`/${'a'.repeat(80)}`, 'linux').ok, true);
    assert.equal(
      classifyHuggingFaceResponse({ status: 403, server: 'Zscaler/6.2', contentType: 'text/html', bodyHead: '<html>' }),
      'blocked'
    );
    assert.equal(
      classifyHuggingFaceResponse({ status: 200, contentType: 'application/json', bodyHead: '{"id":"x"}' }),
      'ok'
    );
    assert.equal(classifyHuggingFaceResponse({ status: 200, contentType: 'text/html', bodyHead: '<html>' }), 'blocked');
    assert.equal(classifyHuggingFaceResponse({ errorMessage: 'unable to get local issuer certificate' }), 'certificate');
    assert.equal(classifyHuggingFaceResponse({ errorMessage: 'ECONNREFUSED' }), 'unreachable');
    const pdf = buildSmokePdf();
    assert.ok(pdf.subarray(0, 5).toString('latin1') === '%PDF-' && pdf.toString('latin1').includes('Papyr'));
    process.env.GEMINI_API_KEY = 'segredo-nao-pode-vazar';
    const childEnv = buildChildEnv({ FOO: 'bar' });
    assert.equal(childEnv.GEMINI_API_KEY, undefined);
    assert.equal(childEnv.FOO, 'bar');
    assert.equal(childEnv.HF_HUB_DISABLE_TELEMETRY, '1');
    console.log('  [OK] versão do Python, segurança de caminho, classificação do Hugging Face, PDF de teste e env do filho sem segredos');

    console.log('\n2. Verificação de requisitos (nada é instalado)');
    const okRun = await runDoclingPreflight(makeDeps({ home: freshHome('p-ok') }).deps);
    assert.equal(okRun.ok, true);
    assert.equal(okRun.checks.length, 6);
    assert.equal(okRun.port, 5999);

    const zs = await runDoclingPreflight(makeDeps({ home: freshHome('p-zs'), fetchBehavior: 'zscaler' }).deps);
    assert.equal(zs.ok, false);
    assert.equal(zs.firstFailure?.code, 'hf_blocked_network');
    assert.equal(zs.checks.find((c) => c.id === 'pypi')?.ok, true);

    const cert = await runDoclingPreflight(makeDeps({ home: freshHome('p-cert'), fetchBehavior: 'cert' }).deps);
    assert.equal(cert.firstFailure?.code, 'hf_certificate');

    const pypi = await runDoclingPreflight(makeDeps({ home: freshHome('p-pypi'), fetchBehavior: 'pypi_down' }).deps);
    assert.equal(pypi.firstFailure?.code, 'pypi_blocked');

    assert.equal((await runDoclingPreflight(makeDeps({ home: freshHome('p-py'), python: 'missing' }).deps)).firstFailure?.code, 'python_missing');
    assert.equal((await runDoclingPreflight(makeDeps({ home: freshHome('p-old'), python: 'old' }).deps)).firstFailure?.code, 'python_too_old');
    assert.equal((await runDoclingPreflight(makeDeps({ home: freshHome('p-disk'), freeGb: 2 }).deps)).firstFailure?.code, 'disk_low');
    assert.equal((await runDoclingPreflight(makeDeps({ home: freshHome('p-port'), port: null }).deps)).firstFailure?.code, 'port_busy');
    console.log('  [OK] Python ausente/antigo, disco, PyPI, Hugging Face bloqueado (Zscaler), certificado e porta');

    console.log('\n3. Rede bloqueia o Hugging Face: não instala nada');
    const blocked = makeDeps({ home: freshHome('a-blocked'), fetchBehavior: 'zscaler' });
    const mgrBlocked = new DoclingManager(blocked.deps);
    assert.equal(mgrBlocked.startActivation(), true);
    await waitFor(() => !mgrBlocked.isActivating());
    const blockedStatus = mgrBlocked.getStatus();
    assert.equal(blockedStatus.phase, 'blocked');
    assert.equal(blockedStatus.reasonCode, 'hf_blocked_network');
    assert.equal(blockedStatus.enabled, false);
    assert.equal(blocked.rec.runs.some((r) => r.args.join(' ').includes('pip install')), false);
    assert.equal(blocked.rec.runs.some((r) => r.args.join(' ').includes('-m venv')), false);
    assert.equal(blocked.rec.spawns.length, 0);
    assert.equal(fs.existsSync(freshHome('a-blocked')), false);
    assert.equal(readDoclingState().enabled, false);
    console.log('  [OK] estado "blocked", sem venv, sem pip, sem processo e Docling continua desligado');

    console.log('\n4. Cancelamento durante o pip');
    const slow = makeDeps({ home: freshHome('a-cancel'), pipBlocksUntilAbort: true });
    const mgrCancel = new DoclingManager(slow.deps);
    assert.equal(mgrCancel.startActivation(), true);
    assert.equal(mgrCancel.startActivation(), false);
    await waitFor(() => mgrCancel.getStatus().steps.find((s) => s.id === 'install')?.status === 'running');
    assert.equal(mgrCancel.cancel(), true);
    await waitFor(() => !mgrCancel.isActivating());
    const cancelStatus = mgrCancel.getStatus();
    assert.equal(cancelStatus.phase, 'cancelled');
    assert.equal(cancelStatus.reasonCode, 'cancelled');
    assert.equal(readDoclingState().enabled, false);
    assert.equal(slow.rec.spawns.length, 0);
    console.log('  [OK] uma ativação por vez (segunda recusada), cancelar interrompe o pip e nada sobe');

    console.log('\n5. Ativação completa e retomada idempotente');
    const good = makeDeps({ home: freshHome('a-good') });
    const mgr = new DoclingManager(good.deps);
    assert.equal(mgr.startActivation(), true);
    await waitFor(() => !mgr.isActivating(), 15_000);
    const ready = mgr.getStatus();
    assert.equal(ready.phase, 'ready', JSON.stringify(ready.reasonDetail));
    assert.equal(ready.running, true);
    assert.equal(ready.enabled, true);
    assert.equal(ready.mode, 'managed');
    assert.equal(ready.baseUrl, 'http://127.0.0.1:5999');
    assert.ok(readDoclingState().enabled);

    const pipRun = good.rec.runs.find((r) => r.args.join(' ').includes('-m pip install'));
    assert.ok(pipRun);
    assert.ok(pipRun.args.includes(`docling-serve==${DOCLING_SERVE_PINNED_VERSION}`));
    assert.ok(pipRun.args.includes('--only-binary=:all:'));
    assert.equal(pipRun.args.includes('--require-hashes'), false, 'sem arquivo de hashes cai na versão fixa');
    const modelsRun = good.rec.runs.find((r) => r.args.join(' ').includes('models download'));
    assert.ok(modelsRun, 'download de modelos executado');
    assert.ok(modelsRun.args.includes('--output-dir'));
    assert.equal(
      modelsRun.args.some((a) => ['layout', 'tableformer', 'code_formula'].includes(a)),
      false,
      'usa o conjunto padrão completo da CLI, sem escolher modelos'
    );
    assert.equal(good.rec.spawns.length, 1);
    const spawned = good.rec.spawns[0];
    assert.deepEqual(spawned.args.slice(-4), ['--host', '127.0.0.1', '--port', '5999']);
    const endpoint = mgr.getManagedEndpoint();
    assert.ok(endpoint && endpoint.apiKey.length >= 30);
    assert.equal(spawned.env.DOCLING_SERVE_API_KEY, endpoint.apiKey);
    assert.equal(spawned.env.HF_HUB_OFFLINE, '1');
    assert.equal(spawned.env.DOCLING_SERVE_ENABLE_REMOTE_SERVICES, 'false');
    assert.equal(spawned.env.GEMINI_API_KEY, undefined);
    assert.ok(!JSON.stringify(mgr.getStatus()).includes(endpoint.apiKey));
    assert.ok(!fs.readFileSync(path.join(process.env.PAPYR_CONFIG_DIR!, 'docling-state.json'), 'utf8').includes(endpoint.apiKey));

    await mgr.stop();
    assert.equal(mgr.isServerRunning(), false);
    assert.equal(mgr.startActivation(), true);
    await waitFor(() => !mgr.isActivating(), 15_000);
    const again = mgr.getStatus();
    assert.equal(again.phase, 'ready');
    const stepStatus = Object.fromEntries(again.steps.map((s) => [s.id, s.status]));
    assert.equal(stepStatus.venv, 'skipped');
    assert.equal(stepStatus.install, 'skipped');
    assert.equal(stepStatus.models, 'skipped');
    assert.equal(good.rec.runs.filter((r) => r.args.join(' ').includes('-m pip install')).length, 1);
    await mgr.disable();
    assert.equal(readDoclingState().enabled, false);
    assert.equal(mgr.isServerRunning(), false);
    console.log('  [OK] pip fixado e só wheels, servidor em 127.0.0.1 com chave aleatória e offline, chave fora do status/arquivo, retomada pula etapas, desativar encerra');

    console.log('\n5b. Instalação com dependências travadas por hash');
    const lockPath = path.join(root, 'fake-lock.txt');
    fs.writeFileSync(lockPath, 'docling-serve==1.43.0 \\\n    --hash=sha256:abc\\n');
    const locked = makeDeps({ home: freshHome('a-locked'), lockFile: lockPath });
    const mgrLocked = new DoclingManager(locked.deps);
    assert.equal(mgrLocked.startActivation(), true);
    await waitFor(() => !mgrLocked.isActivating(), 15_000);
    assert.equal(mgrLocked.getStatus().phase, 'ready');
    const lockedPip = locked.rec.runs.find((r) => r.args.join(' ').includes('-m pip install'));
    assert.ok(lockedPip);
    assert.ok(lockedPip.args.includes('--require-hashes'));
    assert.ok(lockedPip.args.includes('--no-deps'));
    assert.equal(lockedPip.args[lockedPip.args.indexOf('-r') + 1], lockPath);
    assert.equal(lockedPip.args.some((a) => a.startsWith('docling-serve==')), false);
    await mgrLocked.disable();
    console.log('  [OK] com arquivo de hashes usa --require-hashes --no-deps -r <arquivo> (sem resolver nada fora dele)');

    console.log('\n6. Pesos trazidos de outra rede (Hugging Face bloqueado)');
    const weights = path.join(root, 'weights-src');
    for (const folder of REQUIRED_MODEL_FOLDERS) {
      fs.mkdirSync(path.join(weights, folder), { recursive: true });
      fs.writeFileSync(path.join(weights, folder, 'model.bin'), `peso-${folder}`);
    }
    fs.mkdirSync(path.join(weights, 'outra-coisa'), { recursive: true });
    fs.writeFileSync(path.join(weights, 'outra-coisa', 'segredo.txt'), 'nao deve ser copiado');

    const homeW = freshHome('a-weights');
    const modelsW = path.join(homeW, 'models');
    assert.equal(validateModelsSource(weights, modelsW, homeW, root).ok, true);
    assert.equal(validateModelsSource('relativo/pasta', modelsW, homeW, root).ok, false);
    assert.equal(validateModelsSource('', modelsW, homeW, root).ok, false);
    assert.equal(validateModelsSource('//evil.host/share/models', modelsW, homeW, root).ok, false);
    assert.equal(validateModelsSource(path.dirname(root), modelsW, homeW, root).ok, false);
    assert.equal(validateModelsSource(path.join(root, 'nao-existe'), modelsW, homeW, root).ok, false);
    assert.equal(validateModelsSource(path.join(homeW, 'qualquer'), modelsW, homeW, root).ok, false);
    const incomplete = path.join(root, 'weights-incomplete');
    fs.mkdirSync(path.join(incomplete, REQUIRED_MODEL_FOLDERS[0]), { recursive: true });
    const inc = validateModelsSource(incomplete, modelsW, homeW, root);
    assert.equal(inc.ok, false);
    assert.ok(!inc.ok && inc.detail.includes(REQUIRED_MODEL_FOLDERS[1]));

    const withWeights = makeDeps({ home: homeW, fetchBehavior: 'zscaler' });
    const mgrW = new DoclingManager(withWeights.deps);
    assert.equal(mgrW.startActivation({ modelsSource: incomplete }), true);
    await waitFor(() => !mgrW.isActivating());
    assert.equal(mgrW.getStatus().reasonCode, 'models_source_invalid');
    assert.equal(withWeights.rec.runs.some((r) => r.args.join(' ').includes('pip install')), false);

    assert.equal(mgrW.startActivation({ modelsSource: weights }), true);
    await waitFor(() => !mgrW.isActivating(), 15_000);
    const w = mgrW.getStatus();
    assert.equal(w.phase, 'ready', JSON.stringify(w.reasonDetail));
    assert.equal(withWeights.rec.runs.some((r) => r.args.join(' ').includes('models download')), false);
    assert.equal(
      fs.readFileSync(path.join(modelsW, REQUIRED_MODEL_FOLDERS[2], 'model.bin'), 'utf8'),
      `peso-${REQUIRED_MODEL_FOLDERS[2]}`
    );
    assert.equal(fs.existsSync(path.join(modelsW, 'outra-coisa')), false, 'só copia as pastas esperadas');
    const hfCheck = w.preflight?.checks.find((c) => c.id === 'huggingface');
    assert.equal(hfCheck?.ok, true);
    await mgrW.disable();

    // weights already installed: a later activation no longer needs Hugging Face at all
    const again2 = new DoclingManager(makeDeps({ home: homeW, fetchBehavior: 'zscaler' }).deps);
    assert.equal(again2.startActivation(), true);
    await waitFor(() => !again2.isActivating(), 15_000);
    assert.equal(again2.getStatus().phase, 'ready');
    await again2.disable();
    console.log('  [OK] valida a pasta, rejeita incompleta/relativa/dentro da instalação, copia só o esperado e ativa sem acessar o Hugging Face');

    console.log('\n7. Processo órfão de um Papyr que morreu');
    const orphanHome = freshHome('a-orphan');
    fs.mkdirSync(orphanHome, { recursive: true });
    const pidFile = path.join(orphanHome, 'docling-server.pid.json');
    const writePid = (pid: number) => fs.writeFileSync(pidFile, JSON.stringify({ pid, port: 5001, startedAt: 1 }));
    const run = async (procs: Map<number, string | null>, pid: number) => {
      writePid(pid);
      const d = makeDeps({ home: orphanHome, processes: procs });
      return { result: await new DoclingManager(d.deps).reapOrphan(), killed: d.rec.killed };
    };

    const mine = await run(new Map([[4242, 'C:/x/venv/Scripts/python.exe -m docling_serve run --port 5001']]), 4242);
    assert.equal(mine.result, 'killed');
    assert.deepEqual(mine.killed, [4242]);
    assert.equal(fs.existsSync(pidFile), false);

    const reused = await run(new Map([[4243, 'C:/Windows/notepad.exe']]), 4243);
    assert.equal(reused.result, 'skipped');
    assert.deepEqual(reused.killed, [], 'PID reutilizado por outro programa nunca é morto');
    assert.equal(fs.existsSync(pidFile), false);

    const unknown = await run(new Map([[4244, null]]), 4244);
    assert.equal(unknown.result, 'skipped');
    assert.deepEqual(unknown.killed, [], 'sem como identificar o processo, não mata');
    assert.equal(fs.existsSync(pidFile), true);

    const dead = await run(new Map(), 4245);
    assert.equal(dead.result, 'stale');
    assert.equal(fs.existsSync(pidFile), false);

    fs.writeFileSync(pidFile, '{ corrompido');
    const none = await new DoclingManager(makeDeps({ home: orphanHome }).deps).reapOrphan();
    assert.equal(none, 'none');
    console.log('  [OK] mata só o que for comprovadamente o docling_serve; PID reutilizado, desconhecido ou morto não é tocado');

    console.log('\nPASS: gerenciador do Docling (opt-in, verificação, bloqueio de rede, cancelamento, ativação, pesos locais e órfãos)');
  } finally {
    if (previousConfigDir === undefined) delete process.env.PAPYR_CONFIG_DIR;
    else process.env.PAPYR_CONFIG_DIR = previousConfigDir;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('FAIL: teste do gerenciador do Docling falhou:\n', err);
    process.exit(1);
  }
);
