/**
 * Automated security & multi-provider credential verification suite for Papyr.
 * Run with: npm run test:security
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  __resetCredentialCacheForTests,
  CredentialValidationError,
  describeCredential,
  getCredential,
  getCredentialFilePath,
  getCredentialSource,
  updateStoredCredentials,
} from '../server/credentialStore.ts';
import {
  detectLocalServers,
  generateWithNonGoogleProvider,
  getActiveProviderConfig,
  getMissingFields,
  isAIEnabled,
  providerSupportsPdfInput,
  resolveProviderConfig,
  sanitizeUpstreamDetail,
  testProviderConnection,
} from '../server/llmProviders.ts';
import { getAIProviderStatus } from '../server/aiProvider.ts';
import {
  convertSinglePdfPageToMarkdownWithGemini,
  normalizeRequestedModel,
  validateRefinedPageMarkdown,
} from '../server/gemini.ts';
import { runAbortableBatch } from '../src/utils/batchRunner.ts';
import { cleanDoiValue, decodeCommonEntities } from '../src/utils/paperDedup.ts';
import { escapeMarkdownTableCell } from '../src/utils/markdownTableEscape.ts';
import { makeSafePdfFilename, normalizeAcademicSectionText } from '../server/scraper.ts';
import {
  ALL_GEMINI_CATALOG_IDS,
  doesModelBelongToProvider,
  getDefaultModel,
  getFallbackModel,
  isExpensiveModel,
  normalizeStoredModelId,
} from '../src/data/aiModelCatalog.ts';
import {
  checkSameOriginRequest,
  isLoopbackAddress,
  resolveBindHost,
} from '../server/localSecurity.ts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  [OK] ${name}`);
}

async function withMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      handler(req, Buffer.concat(chunks).toString('utf8'), res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papyr-sec-test-'));
  const savedEnv = { ...process.env };
  process.env.PAPYR_CONFIG_DIR = tmpDir;
  for (const key of [
    'AI_PROVIDER',
    'GEMINI_API_KEY',
    'VERTEX_API_KEY',
    'VERTEX_PROJECT',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'OPENAI_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_MODEL',
    'ANTHROPIC_BASE_URL',
    'OPENAI_COMPAT_BASE_URL',
    'OPENAI_COMPAT_MODEL',
    'OPENAI_COMPAT_API_KEY',
  ]) {
    delete process.env[key];
  }
  __resetCredentialCacheForTests();

  try {
    console.log('\n1. Credential Store (server/credentialStore.ts)');

    await test('persists credentials with 0600 file permissions and 0700 directory', () => {
      updateStoredCredentials({
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: 'sk-test-secret-9876543210',
        OPENAI_MODEL: 'gpt-6.2-sol',
      });
      const filePath = getCredentialFilePath();
      assert(filePath.startsWith(tmpDir));
      assert.equal(getCredential('OPENAI_API_KEY'), 'sk-test-secret-9876543210');
      assert.equal(getCredentialSource('OPENAI_API_KEY'), 'file');

      if (process.platform !== 'win32') {
        const fileMode = fs.statSync(filePath).mode & 0o777;
        const dirMode = fs.statSync(tmpDir).mode & 0o777;
        assert.equal(fileMode, 0o600, `Expected 0600 on credentials file, got ${fileMode.toString(8)}`);
        assert.equal(dirMode, 0o700, `Expected 0700 on config dir, got ${dirMode.toString(8)}`);
      }
    });

    await test('never returns raw secret in describeCredential()', () => {
      const info = describeCredential('OPENAI_API_KEY');
      assert.equal(info.configured, true);
      assert.equal(info.source, 'file');
      assert.equal(info.display, '••••3210');
      assert(!info.display.includes('sk-test-secret'));
    });

    await test('process.env overrides local file without mutating file', () => {
      process.env.OPENAI_API_KEY = 'sk-env-override-11112222';
      assert.equal(getCredential('OPENAI_API_KEY'), 'sk-env-override-11112222');
      assert.equal(getCredentialSource('OPENAI_API_KEY'), 'env');
      delete process.env.OPENAI_API_KEY;
      assert.equal(getCredential('OPENAI_API_KEY'), 'sk-test-secret-9876543210');
      assert.equal(getCredentialSource('OPENAI_API_KEY'), 'file');
    });

    await test('rejects unknown keys, CRLF header injection, and invalid base URLs', () => {
      assert.throws(() => updateStoredCredentials({ UNKNOWN_VAR: 'x' }), CredentialValidationError);
      assert.throws(
        () => updateStoredCredentials({ GEMINI_API_KEY: 'abc\r\nX-Injected: 1' }),
        CredentialValidationError
      );
      assert.throws(
        () => updateStoredCredentials({ OPENAI_BASE_URL: 'file:///etc/passwd' }),
        CredentialValidationError
      );
      assert.throws(
        () => updateStoredCredentials({ OPENAI_BASE_URL: 'https://user:pass@example.com/v1' }),
        CredentialValidationError
      );
      assert.throws(
        () => updateStoredCredentials({ DOCLING_BASE_URL: 'https://evil.example.com:5001' }),
        CredentialValidationError
      );
      updateStoredCredentials({ DOCLING_BASE_URL: 'http://127.0.0.1:5001' });
      assert.equal(getCredential('DOCLING_BASE_URL'), 'http://127.0.0.1:5001');
      updateStoredCredentials({ DOCLING_BASE_URL: null });
    });

    await test('clears stored key when updated with null', () => {
      updateStoredCredentials({ OPENAI_API_KEY: null });
      assert.equal(getCredential('OPENAI_API_KEY'), '');
      assert.equal(getCredentialSource('OPENAI_API_KEY'), 'none');
    });

    console.log('\n2. Multi-Provider Resolution & Live Probes (server/llmProviders.ts)');

    await test('resolves all 6 providers and detects missing fields accurately', () => {
      assert.deepEqual(getMissingFields(resolveProviderConfig('gemini')), ['GEMINI_API_KEY']);
      assert.deepEqual(getMissingFields(resolveProviderConfig('vertex')), ['VERTEX_API_KEY ou VERTEX_PROJECT']);
      assert.deepEqual(getMissingFields(resolveProviderConfig('openai')), ['OPENAI_API_KEY']);
      assert.deepEqual(getMissingFields(resolveProviderConfig('anthropic')), ['ANTHROPIC_API_KEY']);
      assert.deepEqual(getMissingFields(resolveProviderConfig('openai_compatible')), [
        'OPENAI_COMPAT_BASE_URL',
        'OPENAI_COMPAT_MODEL',
      ]);
      assert.deepEqual(getMissingFields(resolveProviderConfig('none')), []);
      assert.equal(getActiveProviderConfig().id, 'openai');
      assert.equal(resolveProviderConfig('gemini').model, getDefaultModel('gemini'));
      assert.equal(resolveProviderConfig('anthropic').model, getDefaultModel('anthropic'));
    });

    await test('sanitizes secrets and ?key= query params from upstream error messages', () => {
      const secret = 'AIzaSyD-SUPER-SECRET-KEY-12345';
      const cleaned = sanitizeUpstreamDetail(
        `Request to https://generativelanguage.googleapis.com/v1beta?key=${secret} failed with ${secret}`,
        [secret]
      );
      assert(!cleaned.includes(secret));
      assert(cleaned.includes('?key=***'));
    });

    await test('recovers stored OpenAI-compatible credential and verifies connectivity + generation', async () => {
      let seenAuth = '';
      await withMockServer(
        (req, _body, res) => {
          seenAuth = String(req.headers.authorization || '');
          if (req.url === '/v1/models') {
            if (seenAuth !== 'Bearer local-secret-token-999') {
              res.writeHead(401, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ data: [{ id: 'llama3.1' }, { id: 'qwen2.5' }] }));
            return;
          }
          if (req.url === '/v1/chat/completions') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: '{"summary":"ok"}' } }],
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        },
        async (baseUrl) => {
          updateStoredCredentials({
            AI_PROVIDER: 'openai_compatible',
            OPENAI_COMPAT_BASE_URL: `${baseUrl}/v1`,
            OPENAI_COMPAT_MODEL: 'llama3.1',
            OPENAI_COMPAT_API_KEY: 'local-secret-token-999',
          });
          const probe = await testProviderConnection('openai_compatible');
          assert.equal(probe.ok, true);
          assert.equal(probe.code, 'ok');
          assert.equal(seenAuth, 'Bearer local-secret-token-999');

          const badProbe = await testProviderConnection('openai_compatible', {
            OPENAI_COMPAT_API_KEY: 'wrong-key',
          });
          assert.equal(badProbe.ok, false);
          assert.equal(badProbe.code, 'invalid_key');

          const gen = await generateWithNonGoogleProvider(getActiveProviderConfig(), {
            contents: 'Summarize',
            config: { responseMimeType: 'application/json' },
          });
          assert.equal(gen.text, '{"summary":"ok"}');
        }
      );
    });

    await test('recovers stored Anthropic credential and verifies probe + forced tool_use JSON', async () => {
      let seenKey = '';
      await withMockServer(
        (req, _body, res) => {
          seenKey = String(req.headers['x-api-key'] || '');
          if (seenKey !== 'sk-ant-valid-123456') {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }));
            return;
          }
          if (req.url === '/v1/models/claude-sonnet-5-5') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'claude-sonnet-5-5' }));
            return;
          }
          if (req.url === '/v1/messages') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                content: [{ type: 'tool_use', name: 'emit_result', input: { verdict: 'yes' } }],
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        },
        async (baseUrl) => {
          updateStoredCredentials({
            AI_PROVIDER: 'anthropic',
            ANTHROPIC_API_KEY: 'sk-ant-valid-123456',
            ANTHROPIC_MODEL: 'claude-sonnet-5-5',
            ANTHROPIC_BASE_URL: baseUrl,
          });
          const probe = await testProviderConnection('anthropic');
          assert.equal(probe.ok, true);
          assert.equal(seenKey, 'sk-ant-valid-123456');

          const gen = await generateWithNonGoogleProvider(getActiveProviderConfig(), {
            contents: 'Evaluate',
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: { verdict: { type: 'STRING' } },
                required: ['verdict'],
              },
            },
          });
          assert.deepEqual(JSON.parse(gen.text), { verdict: 'yes' });
        }
      );
    });

    console.log('\n3. Local Network & Origin Security (server/localSecurity.ts)');

    await test('binds to 127.0.0.1 by default locally, respects HOST, uses 0.0.0.0 in Cloud Run', () => {
      assert.equal(resolveBindHost({}), '127.0.0.1');
      assert.equal(resolveBindHost({ HOST: '127.0.0.1' }), '127.0.0.1');
      assert.equal(resolveBindHost({ HOST: '0.0.0.0' }), '0.0.0.0');
      assert.equal(resolveBindHost({ K_SERVICE: 'papyr-prod' }), '0.0.0.0');
    });

    await test('accepts loopback addresses and rejects LAN/remote addresses', () => {
      assert.equal(isLoopbackAddress('127.0.0.1'), true);
      assert.equal(isLoopbackAddress('::1'), true);
      assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
      assert.equal(isLoopbackAddress('192.168.1.50'), false);
      assert.equal(isLoopbackAddress('10.0.0.12'), false);
    });

    await test('blocks DNS rebinding, headerless LAN curl, and cross-site requests', () => {
      // DNS rebinding attempt: attacker domain resolves to 127.0.0.1
      const rebind = checkSameOriginRequest(
        {
          headers: {
            host: 'evil.attacker.test:15547',
            origin: 'http://evil.attacker.test:15547',
            'sec-fetch-site': 'same-origin',
          },
          socket: { remoteAddress: '127.0.0.1' } as never,
        },
        { isContainerEnv: false }
      );
      assert.equal(rebind.ok, false);
      assert.equal(rebind.reason, 'host_not_allowed');

      // Headerless curl (no Origin, no Referer, no Sec-Fetch-Site)
      const curlNoOrigin = checkSameOriginRequest(
        {
          headers: { host: '127.0.0.1:15547' },
          socket: { remoteAddress: '127.0.0.1' } as never,
        },
        { isContainerEnv: false }
      );
      assert.equal(curlNoOrigin.ok, false);
      assert.equal(curlNoOrigin.reason, 'missing_origin_and_referer');

      // Cross-site fetch from another page
      const crossSite = checkSameOriginRequest(
        {
          headers: {
            host: 'localhost:15547',
            origin: 'http://evil.test',
            'sec-fetch-site': 'cross-site',
          },
          socket: { remoteAddress: '127.0.0.1' } as never,
        },
        { isContainerEnv: false }
      );
      assert.equal(crossSite.ok, false);

      // Legitimate local browser request
      const legit = checkSameOriginRequest(
        {
          headers: {
            host: 'localhost:15547',
            origin: 'http://localhost:15547',
            'sec-fetch-site': 'same-origin',
          },
          socket: { remoteAddress: '127.0.0.1' } as never,
        },
        { isContainerEnv: false }
      );
      assert.equal(legit.ok, true);
    });

    console.log('\n4. Model Catalog, No-AI Mode, Local Auto-Detection & Routing');

    await test('migrates retired legacy model IDs and rejects malformed values', () => {
      assert.equal(normalizeStoredModelId('gemini-4-argon'), 'gemini-4-hydrogen');
      assert.equal(normalizeStoredModelId('models/gemini-4-argon'), 'gemini-4-hydrogen');
      assert.equal(ALL_GEMINI_CATALOG_IDS.includes('gemini-4-argon'), false);
      assert.equal(normalizeStoredModelId('gemini-3.1-flash-lite'), 'gemini-flash-lite-latest');
      assert.equal(normalizeStoredModelId('gemini-3.5-flash-lite'), 'gemini-flash-lite-latest');
      assert.equal(normalizeStoredModelId('gpt-5-mini'), 'gpt-6.1-terra');
      assert.equal(normalizeStoredModelId('gpt-5-nano'), 'gpt-6-luna');
      assert.equal(normalizeStoredModelId('claude-sonnet-4-5'), 'claude-sonnet-5-5');
      assert.equal(normalizeStoredModelId('invalid model with spaces'), '');
      assert.equal(normalizeStoredModelId('bad\r\nid'), '');
      assert.equal(normalizeStoredModelId('x'.repeat(129)), '');
    });

    await test('resolves catalog fallback models consistently', () => {
      assert.equal(getFallbackModel('gemini', 'gemini-flash-lite-latest'), 'gemini-4-hydrogen');
      assert.equal(getFallbackModel('gemini', 'gemini-4-hydrogen'), 'gemini-flash-lite-latest');
      assert.equal(getFallbackModel('gemini', 'gemini-4-neon'), 'gemini-flash-lite-latest');
    });

    await test('flags expensive models accurately across providers', () => {
      assert.equal(isExpensiveModel('gemini', 'gemini-3.5-flash-lite'), false);
      assert.equal(isExpensiveModel('gemini', 'gemini-4-hydrogen'), false);
      assert.equal(isExpensiveModel('gemini', 'gemini-4-neon'), true);
      assert.equal(isExpensiveModel('gemini', 'gemini-4-carbon'), true);
      assert.equal(isExpensiveModel('openai', 'gpt-6-luna'), false);
      assert.equal(isExpensiveModel('openai', 'gpt-6.2-sol'), false);
      assert.equal(isExpensiveModel('openai', 'gpt-5.4'), true);
      assert.equal(isExpensiveModel('openai', 'gpt-6.3-astra'), true);
      assert.equal(isExpensiveModel('anthropic', 'claude-haiku-5-5'), false);
      assert.equal(isExpensiveModel('anthropic', 'claude-sonnet-5-5'), false);
      assert.equal(isExpensiveModel('anthropic', 'claude-opus-5-5'), true);
      assert.equal(isExpensiveModel('anthropic', 'claude-fable-5-2'), true);
      assert.equal(isExpensiveModel('openai_compatible', 'llama3.2'), false);
      assert.equal(isExpensiveModel('none', ''), false);
    });

    await test('persists AI_PROVIDER=none with configured=true and aiEnabled=false', () => {
      updateStoredCredentials({ AI_PROVIDER: 'none' });
      const status = getAIProviderStatus();
      assert.equal(status.activeProvider, 'none');
      assert.equal(status.configured, true);
      assert.equal(status.aiEnabled, false);
      assert.equal(isAIEnabled(), false);
    });

    await test('honors per-request model override for non-Google providers and rejects cross-provider mismatch', () => {
      updateStoredCredentials({
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: 'sk-test-routing',
        OPENAI_MODEL: 'gpt-6.2-sol',
      });
      assert.equal(normalizeRequestedModel('gpt-6.3-astra'), 'gpt-6.3-astra');
      assert.equal(normalizeRequestedModel('gemini-4-hydrogen'), 'gpt-6.2-sol');
      assert.equal(doesModelBelongToProvider('openai', 'gpt-6-luna'), true);
      assert.equal(doesModelBelongToProvider('openai', 'claude-opus-5-5'), false);
    });

    await test('detects local Ollama server via /api/tags and returns empty when unreachable', async () => {
      await withMockServer(
        (req, _body, res) => {
          if (req.url === '/api/tags') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ models: [{ name: 'llama3.2:latest' }, { name: 'qwen2.5:14b' }] }));
            return;
          }
          res.writeHead(404);
          res.end();
        },
        async (mockOllamaOrigin) => {
          const detected = await detectLocalServers({
            ollamaOrigin: mockOllamaOrigin,
            lmstudioOrigin: 'http://127.0.0.1:1',
          });
          assert.equal(detected.length, 1);
          assert.equal(detected[0].kind, 'ollama');
          assert.equal(detected[0].baseUrl, `${mockOllamaOrigin}/v1`);
          assert.deepEqual(detected[0].models, ['llama3.2:latest', 'qwen2.5:14b']);
        }
      );

      const noneFound = await detectLocalServers({
        ollamaOrigin: 'http://127.0.0.1:1',
        lmstudioOrigin: 'http://127.0.0.1:1',
      });
      assert.deepEqual(noneFound, []);
    });

    console.log('\n5. PDF Formula Validation, AbortSignal & Uniform Batch Runner');

    await test('validates PDF page Markdown/LaTeX and rejects refusals or unbalanced $$', () => {
      assert.equal(
        validateRefinedPageMarkdown('## Results\n\n$$f(x) = \\sum_{i=1}^n w_i x_i$$\n').ok,
        true
      );
      assert.equal(validateRefinedPageMarkdown('short').ok, false);
      assert.equal(
        validateRefinedPageMarkdown("I'm sorry, I cannot read this PDF file.").ok,
        false
      );
      assert.equal(
        validateRefinedPageMarkdown('## Equation\n\n$$E = mc^2\nMissing closing delimiter').ok,
        false
      );
    });

    await test('gates multimodal PDF input by provider capability', () => {
      assert.equal(providerSupportsPdfInput('gemini'), true);
      assert.equal(providerSupportsPdfInput('vertex'), true);
      assert.equal(providerSupportsPdfInput('anthropic'), true);
      assert.equal(providerSupportsPdfInput('openai'), true);
      assert.equal(providerSupportsPdfInput('openai_compatible'), false);
      assert.equal(providerSupportsPdfInput('none'), false);
    });

    await test('aborts non-Google provider call immediately on aborted AbortSignal', async () => {
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(
        () =>
          generateWithNonGoogleProvider(
            resolveProviderConfig('openai', { OPENAI_API_KEY: 'sk-abort-test' }),
            { contents: 'hello' },
            controller.signal
          ),
        (err: unknown) => err instanceof Error && err.name === 'AbortError'
      );
    });

    await test('cancelling an in-flight Gemini SDK call returns in well under a second (does not wait for the response)', async () => {
      const HOLD_MS = 4_000;
      const hanging = http.createServer((_req, res) => {
        setTimeout(() => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 500, message: 'slow upstream', status: 'INTERNAL' } }));
        }, HOLD_MS).unref();
      });
      await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', resolve));
      const addr = hanging.address();
      assert(addr && typeof addr === 'object');
      const previous = {
        provider: process.env.AI_PROVIDER,
        key: process.env.GEMINI_API_KEY,
        base: process.env.GOOGLE_GEMINI_BASE_URL,
      };
      process.env.AI_PROVIDER = 'gemini';
      process.env.GEMINI_API_KEY = 'chave-falsa-de-teste';
      process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${addr.port}`;
      __resetCredentialCacheForTests();
      try {
        const controller = new AbortController();
        const startedAt = Date.now();
        setTimeout(() => controller.abort(), 250).unref();
        await assert.rejects(
          () =>
            convertSinglePdfPageToMarkdownWithGemini('QUJD', 1, [], {
              allowFallback: false,
              signal: controller.signal,
            }),
          (err: unknown) => err instanceof Error && err.name === 'AbortError'
        );
        const elapsed = Date.now() - startedAt;
        assert.ok(elapsed < 1_500, `cancelamento levou ${elapsed} ms (esperado < 1500 ms)`);
      } finally {
        for (const [name, value] of [
          ['AI_PROVIDER', previous.provider],
          ['GEMINI_API_KEY', previous.key],
          ['GOOGLE_GEMINI_BASE_URL', previous.base],
        ] as const) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        __resetCredentialCacheForTests();
        hanging.closeAllConnections?.();
        await new Promise<void>((resolve) => hanging.close(() => resolve()));
      }
    });

    await test('runAbortableBatch stops immediately on abort without starting remaining items', async () => {
      const controller = new AbortController();
      const processed: number[] = [];
      const res = await runAbortableBatch({
        items: [1, 2, 3, 4, 5],
        concurrency: 1,
        signal: controller.signal,
        delayBetweenMs: 10,
        worker: async (item) => {
          processed.push(item);
          if (item === 2) controller.abort();
        },
      });
      assert.equal(res.aborted, true);
      assert.deepEqual(processed, [1, 2]);
    });

    await test('decodeCommonEntities decodes HTML entities in a single pass without double-unescaping', () => {
      assert.equal(decodeCommonEntities('&amp;lt;script&amp;gt;'), '&lt;script&gt;');
      assert.equal(decodeCommonEntities('A &amp; B &lt;3 &quot;hi&quot;'), 'A & B <3 "hi"');
    });

    await test('escapeMarkdownTableCell escapes backslashes, pipes, and newlines safely even when truncated', () => {
      assert.equal(escapeMarkdownTableCell('foo\\|bar\nbaz'), 'foo\\\\\\|bar baz');
      assert.equal(escapeMarkdownTableCell('a|b\\c', 4), 'a\\|b\\\\');
    });

    await test('cleanDoiValue, makeSafePdfFilename, and normalizeAcademicSectionText run in linear time on pathological inputs', () => {
      const start = Date.now();
      assert.equal(cleanDoiValue(`10.1234/abc${';'.repeat(50_000)}X`).startsWith('10.1234/abc'), true);
      assert.equal(cleanDoiValue('doi: 10.1234/abc.;, '), '10.1234/abc');
      assert.equal(makeSafePdfFilename(`${'-'.repeat(50_000)}a`, 'https://example.org/paper.pdf'), 'paper.pdf');
      const normalized = normalizeAcademicSectionText(`Intro\n${'\n'.repeat(15_000)}Outro`);
      assert.ok(normalized.includes('Intro') && normalized.includes('Outro'));
      const elapsedMs = Date.now() - start;
      assert.ok(elapsedMs < 1500, `Expected linear-time completion (<1500ms), got ${elapsedMs}ms`);
    });

    console.log(`\nAll ${passed} security & credential tests passed.\n`);
  } finally {
    process.env = savedEnv;
    __resetCredentialCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
