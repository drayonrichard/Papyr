/**
 * Functional non-regression & end-to-end HTTP equivalence test suite for Papyr.
 * Verifies that SSRF & CodeQL security hardening preserved all expected application behavior.
 * Run with: npm run test:regression
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  cleanDoiValue,
  decodeCommonEntities,
  deduplicatePapersFirstOccurrence,
} from '../src/utils/paperDedup.ts';
import { escapeMarkdownTableCell } from '../src/utils/markdownTableEscape.ts';
import {
  makeSafePdfFilename,
  normalizeAcademicSectionText,
} from '../server/scraper.ts';
import { __matchesPublisherForTests } from '../server/academicSearch.ts';
import {
  copyModelsFolder,
  REQUIRED_MODEL_FOLDERS,
  validateModelsSource,
} from '../server/doclingManager.ts';
import type { DiscoveredPaper } from '../src/types.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.stack || err.message : err);
  }
}

/**
 * Legacy pre-hardening reference implementation of `normalizeAcademicSectionText`
 * (Pass 1 with nested prev/next scans) used strictly to verify byte-for-byte
 * functional equivalence against the O(N) refactored version.
 */
function legacyReferenceNormalizeSection(rawSection: string): string {
  if (!rawSection) return '';

  const sanitize = (text: string) => {
    const normalized = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\uFB00/g, 'ff')
      .replace(/\uFB01/g, 'fi')
      .replace(/\uFB02/g, 'fl')
      .replace(/\uFB03/g, 'ffi')
      .replace(/\uFB04/g, 'ffl')
      .replace(/\u00AD/g, '')
      .replace(/\uFFFD/g, '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
      .replace(/([A-Za-z]{2,})-\s*\n\s*([a-z]{2,})/g, '$1$2');
    const filtered = normalized.split('\n').filter((rawLine) => {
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
    return filtered
      .join('\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  const isStructural = (trimmedLine: string) =>
    Boolean(trimmedLine) &&
    (/^#{1,6}\s+/.test(trimmedLine) ||
      /^(?:[-*•●▪◦]|\d{1,3}[\.\)]|\([a-z0-9]{1,3}\))\s+/i.test(trimmedLine) ||
      /^\|/.test(trimmedLine) ||
      /^(?:\$\$|```|>|<[A-Za-z/])/.test(trimmedLine));

  const cleaned = sanitize(rawSection)
    .replace(
      /\bAuthors['’]\s+Contact\s+Information:[\s\S]*?(?:Creative\s+Commons[^\n]*|owner\/author\(s\)\.|https?:\/\/doi\.org\/[^\s\n]+)/gi,
      ''
    )
    .replace(
      /\bPermission\s+to\s+make\s+digital\s+or\s+hard\s+copies[\s\S]*?https?:\/\/doi\.org\/[^\s\n]+/gi,
      ''
    )
    .replace(/([A-Za-zÀ-ÿ]{2,})\s*-\s*\n+\s*([a-zà-ÿ]{2,})/g, '$1$2')
    .replace(/\b([A-Za-zÀ-ÿ]{2,})[ \t]+-[ \t]+([a-zà-ÿ]{2,})\b/g, '$1-$2');

  const rawLines = cleaned.split('\n');
  const compactLines: string[] = [];
  let inCodeOrMathFence = false;

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (/^(?:```|\$\$)/.test(trimmed)) {
      inCodeOrMathFence = !inCodeOrMathFence;
      compactLines.push(trimmed);
      continue;
    }
    if (inCodeOrMathFence) {
      compactLines.push(rawLines[i]);
      continue;
    }
    if (!trimmed) {
      let prevNonEmpty = '';
      for (let p = compactLines.length - 1; p >= 0; p--) {
        if (compactLines[p].trim()) {
          prevNonEmpty = compactLines[p].trim();
          break;
        }
      }
      let nextNonEmpty = '';
      for (let n = i + 1; n < rawLines.length; n++) {
        if (rawLines[n].trim()) {
          nextNonEmpty = rawLines[n].trim();
          break;
        }
      }
      if (
        prevNonEmpty &&
        nextNonEmpty &&
        !isStructural(prevNonEmpty) &&
        !isStructural(nextNonEmpty)
      ) {
        const prevEndsMidSentence = !/[.!?:;”"')\]]$/.test(prevNonEmpty);
        const nextStartsMidSentence = /^[a-zà-ÿ,.;:)\]}]/.test(nextNonEmpty);
        if (prevEndsMidSentence || nextStartsMidSentence) continue;
      }
      if (compactLines.length > 0 && compactLines[compactLines.length - 1] !== '') {
        compactLines.push('');
      }
      continue;
    }
    const normalizedLine = /^\|/.test(trimmed)
      ? trimmed
      : trimmed
          .replace(/[ \t]{2,}/g, ' ')
          .replace(/[ \t]+([,.;:!?)\]}])/g, '$1')
          .replace(/([(\[{])[ \t]+/g, '$1');
    compactLines.push(normalizedLine);
  }

  const reflowed: string[] = [];
  inCodeOrMathFence = false;
  for (let i = 0; i < compactLines.length; i++) {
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
      if (reflowed.length > 0 && reflowed[reflowed.length - 1] !== '') reflowed.push('');
      continue;
    }
    if (isStructural(line) || reflowed.length === 0) {
      reflowed.push(line);
      continue;
    }
    const prev = reflowed[reflowed.length - 1];
    if (prev === '' || isStructural(prev)) {
      reflowed.push(line);
      continue;
    }
    if (/^[a-zà-ÿ0-9(\[{“"']/.test(line) || !/[.!?:;”"')\]]$/.test(prev)) {
      const joined = `${prev} ${line}`
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+([,.;:!?)\]}])/g, '$1')
        .replace(/([(\[{])[ \t]+/g, '$1');
      reflowed[reflowed.length - 1] = joined;
    } else {
      reflowed.push(line);
    }
  }

  return reflowed
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function legacyCleanDoiValue(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[\s.;,]+$/, '')
    .trim();
}

function legacyMakeSafePdfFilename(title: string, finalUrl: string): string {
  const fromTitle = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 64);
  if (fromTitle.length >= 4) return `${fromTitle}.pdf`;
  try {
    const u = new URL(finalUrl);
    const tail = u.pathname.split('/').filter(Boolean).pop() || 'article';
    const cleanTail = tail.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 64);
    return cleanTail.toLowerCase().endsWith('.pdf') ? cleanTail : `${cleanTail}.pdf`;
  } catch {
    return 'article.pdf';
  }
}

function makePaper(partial: Partial<DiscoveredPaper>): DiscoveredPaper {
  return {
    key: partial.key || 'k',
    title: partial.title || 'Sample Paper',
    authors: partial.authors || 'A. Researcher',
    year: partial.year || '2025',
    venue: partial.venue || '',
    doi: partial.doi || '',
    url: partial.url || '',
    abstract: partial.abstract || '',
    providers: partial.providers || ['openalex'],
    sourceDatabase: partial.sourceDatabase || 'openalex',
  };
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not determine ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function main(): Promise<void> {
  console.log('\nRunning Papyr Functional Non-Regression & E2E HTTP Suite...\n');

  // -------------------------------------------------------------------------
  // Block A: Differential Equivalence & Realistic SLR Scenarios
  // -------------------------------------------------------------------------
  await test('normalizeAcademicSectionText matches pre-hardening output byte-for-byte on realistic academic corpus', () => {
    const samples = [
      [
        '## 1 Introduction',
        '',
        'Large language models are trans-',
        '',
        'forming multi - step software engineering workflows ( title , abstract ) .',
        '',
        'ACM Transactions on Software Engineering and Methodology',
        '42',
        '',
        'However, empirical evidence remains fragmented across',
        '',
        'different venues and evaluation benchmarks.',
        '',
        'New paragraph starts cleanly after a complete sentence.',
      ].join('\n'),
      [
        '## 2 Experimental Setup',
        '',
        '| Model | F1 | Latency |',
        '| --- | --- | --- |',
        '| Baseline | 0.81 | 12ms |',
        '',
        '- Item 1: dataset filtering',
        '- Item 2: cross-validation',
        '',
        '```python',
        'def score(x):',
        '',
        '    return x * 2',
        '```',
        '',
        '$$',
        'L(\\theta) = -\\sum_i \\log p(y_i | x_i)',
        '',
        '$$',
        '',
        'Results are summarized in Section 3.',
      ].join('\n'),
    ];

    for (const sample of samples) {
      assert.equal(
        normalizeAcademicSectionText(sample),
        legacyReferenceNormalizeSection(sample),
        'O(N) normalizeAcademicSectionText diverged from legacy reference output'
      );
    }
  });

  await test('cleanDoiValue matches pre-hardening output on real-world publisher DOIs', () => {
    const dois = [
      '10.1145/3709360',
      'https://doi.org/10.1145/3709360.',
      'http://dx.doi.org/10.1109/TSE.2024.123456; ',
      'doi: 10.48550/arXiv.1706.03762,',
      'doi:\n10.48550/arXiv.1706.03762',
      '10.1002/(SICI)1097-0258(19980815)17:15<1661::AID-SIM868>3.0.CO;2-2.; ',
      '',
      null,
      undefined,
    ];
    for (const d of dois) {
      assert.equal(cleanDoiValue(d), legacyCleanDoiValue(d), `DOI mismatch for ${String(d)}`);
    }
  });

  await test('deduplicatePapersFirstOccurrence preserves provider priority and HTML-entity title matching', () => {
    const papers: DiscoveredPaper[] = [
      makePaper({
        key: 'arxiv:1',
        title: 'Testing <i>Large</i> &amp; &quot;Small&quot; LLMs',
        doi: '',
        sourceDatabase: 'arxiv',
        providers: ['arxiv'],
      }),
      makePaper({
        key: 'oa:1',
        title: 'Testing Large & "Small" LLMs',
        doi: 'https://doi.org/10.1145/3709360.',
        sourceDatabase: 'openalex',
        providers: ['openalex'],
      }),
      makePaper({
        key: 'cr:1',
        title: 'Different Title Same DOI',
        doi: 'doi: 10.1145/3709360',
        sourceDatabase: 'crossref',
        providers: ['crossref'],
      }),
    ];
    const { uniquePapers, duplicatesRemoved } = deduplicatePapersFirstOccurrence(papers);
    assert.equal(uniquePapers.length, 1);
    assert.equal(duplicatesRemoved, 2);
    assert.equal(uniquePapers[0].sourceDatabase, 'openalex');
    assert.equal(decodeCommonEntities('&amp;lt;tag&amp;gt;'), '&lt;tag&gt;');
  });

  await test('makeSafePdfFilename matches pre-hardening output on real paper titles and URL fallbacks', () => {
    const cases: Array<[string, string]> = [
      ['Revisão Sistemática de Literatura: Uma Análise', 'https://arxiv.org/pdf/2501.00001.pdf'],
      ['Attention Is All You Need', 'https://arxiv.org/pdf/1706.03762.pdf'],
      ['SLR', 'https://arxiv.org/pdf/2501.00001.pdf'],
      ['AI', 'https://hal.science/hal-05841227v1/document'],
    ];
    for (const [title, url] of cases) {
      assert.equal(
        makeSafePdfFilename(title, url),
        legacyMakeSafePdfFilename(title, url),
        `Filename mismatch for title="${title}"`
      );
    }
  });

  await test('matchesPublisher accepts legitimate ACM/IEEE venues, DOIs, and hostnames while rejecting spoofed URLs', () => {
    assert.equal(
      __matchesPublisherForTests(makePaper({ url: 'https://dl.acm.org/doi/10.1145/3709360' }), 'acm'),
      true
    );
    assert.equal(
      __matchesPublisherForTests(makePaper({ doi: '10.1145/3709360' }), 'acm'),
      true
    );
    assert.equal(
      __matchesPublisherForTests(makePaper({ venue: 'IEEE Transactions on Software Engineering' }), 'ieee'),
      true
    );
    assert.equal(
      __matchesPublisherForTests(makePaper({ url: 'https://ieeexplore.ieee.org/document/10123456' }), 'ieee'),
      true
    );
    assert.equal(
      __matchesPublisherForTests(makePaper({ url: 'https://evil.example/?ref=dl.acm.org' }), 'acm'),
      false
    );
    assert.equal(
      __matchesPublisherForTests(makePaper({ url: 'https://evil.example/?ref=ieeexplore.ieee.org' }), 'ieee'),
      false
    );
  });

  await test('escapeMarkdownTableCell leaves standard scientific prose untouched while safely escaping table breakers', () => {
    const normal = 'Revisão Sistemática (2026): **F1 = 0.94** em [1, 2] — $x_1 + y_2$';
    assert.equal(escapeMarkdownTableCell(normal), normal);
    assert.equal(escapeMarkdownTableCell('Linha 1\nLinha 2 | A\\B'), 'Linha 1 Linha 2 \\| A\\\\B');
  });

  await test('Docling offline weights flow works within allowed root and via PAPYR_DOCLING_MODELS_ROOT', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'papyr-reg-docling-'));
    const savedRoot = process.env.PAPYR_DOCLING_MODELS_ROOT;
    try {
      const weightsSrc = path.join(tmp, 'downloaded-models');
      const homeDir = path.join(tmp, 'docling-home');
      const destModels = path.join(homeDir, 'models');
      for (const folder of REQUIRED_MODEL_FOLDERS) {
        fs.mkdirSync(path.join(weightsSrc, folder), { recursive: true });
        fs.writeFileSync(path.join(weightsSrc, folder, 'weights.bin'), `ok-${folder}`);
      }

      process.env.PAPYR_DOCLING_MODELS_ROOT = tmp;
      const checked = validateModelsSource(weightsSrc, destModels, homeDir);
      assert.equal(checked.ok, true);
      const copied = await copyModelsFolder(weightsSrc, destModels, new AbortController().signal);
      assert.equal(copied.ok, true);
      assert.equal(
        fs.readFileSync(path.join(destModels, REQUIRED_MODEL_FOLDERS[0], 'weights.bin'), 'utf8'),
        `ok-${REQUIRED_MODEL_FOLDERS[0]}`
      );
    } finally {
      if (savedRoot === undefined) delete process.env.PAPYR_DOCLING_MODELS_ROOT;
      else process.env.PAPYR_DOCLING_MODELS_ROOT = savedRoot;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // Block B: Live End-to-End HTTP Integration Against Real server.ts
  // -------------------------------------------------------------------------
  const tmpEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papyr-reg-server-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let serverStderr = '';

  const child = spawn(process.execPath, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      PAPYR_CONFIG_DIR: path.join(tmpEnvDir, 'config'),
      PAPYR_DOCLING_DIR: path.join(tmpEnvDir, 'docling'),
      AI_PROVIDER: 'none',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    serverStderr += String(chunk);
  });

  try {
    await waitForHealth(baseUrl);

    let sessionToken = '';
    const originHeaders = {
      Origin: baseUrl,
      'X-Requested-With': 'Papyr',
    };

    await test('live server: /api/health returns 200 and operational routes still enforce 401 without session', async () => {
      const health = await fetch(`${baseUrl}/api/health`);
      assert.equal(health.status, 200);
      const body = (await health.json()) as { ok?: boolean };
      assert.equal(body.ok, true);

      const unauth = await fetch(`${baseUrl}/api/pdf/docling/status`);
      assert.equal(unauth.status, 401, 'Operational /api route must still reject unauthenticated requests');
    });

    await test('live server: /api/session/init mints HMAC token and /api/session/status validates it', async () => {
      const initRes = await fetch(`${baseUrl}/api/session/init`, {
        method: 'POST',
        headers: originHeaders,
      });
      assert.equal(initRes.status, 200);
      const initData = (await initRes.json()) as { token?: string };
      assert.ok(initData.token && initData.token.startsWith('v1.'));
      sessionToken = initData.token;

      const statusRes = await fetch(`${baseUrl}/api/session/status`, {
        headers: {
          ...originHeaders,
          Authorization: `Bearer ${sessionToken}`,
        },
      });
      assert.equal(statusRes.status, 200);
      const statusData = (await statusRes.json()) as { sessionActive?: boolean };
      assert.equal(statusData.sessionActive, true);
    });

    const authHeaders = {
      ...originHeaders,
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    };

    await test('live server: burst of 250 authenticated requests succeeds with zero HTTP 429 (rate limit does not block SLR batches)', async () => {
      let rateLimitedCount = 0;
      for (let batch = 0; batch < 10; batch++) {
        const responses = await Promise.all(
          Array.from({ length: 25 }, () =>
            fetch(`${baseUrl}/api/pdf/docling/status`, { headers: authHeaders })
          )
        );
        for (const r of responses) {
          if (r.status === 429) rateLimitedCount++;
          else assert.equal(r.status, 200);
        }
      }
      assert.equal(rateLimitedCount, 0, 'Local batch burst of 250 requests should never hit 429');
    });

    await test('live server: /api/articles/extract-sections handles large >3 MB (>65k lines) monograph without truncation or 413', async () => {
      const fillerLine = 'Experimental benchmark row evaluating systematic review extraction accuracy across venues.\n';
      // ~3.2 MB (~36k non-empty + 36k blank = ~72k lines)
      const hugeResultsBlock = Array.from({ length: 36_000 }, (_, i) =>
        i === 35_999
          ? 'FINAL_LARGE_SECTION_MARKER_VERIFIED_INTACT.\n'
          : `${fillerLine}\n`
      ).join('');

      const largeMarkdown = [
        '# A Large-Scale Systematic Monograph on Automated Software Engineering',
        '',
        '## 1 Introduction',
        'This study investigates automated software engineering pipelines at scale across twenty years of literature.',
        '',
        '## 2 Methodology',
        'We followed Kitchenham guidelines with dual independent screening and full-text Markdown synthesis.',
        '',
        '## 3 Results',
        hugeResultsBlock,
        '## 4 Conclusion',
        'Our findings confirm that full-length monographs and 300-page surveys are segmented accurately without truncation.',
      ].join('\n');

      assert.ok(largeMarkdown.length > 3_000_000, 'Synthetic monograph must exceed 3 MB');

      const res = await fetch(`${baseUrl}/api/articles/extract-sections`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rawText: largeMarkdown, useAiFallback: false }),
      });
      assert.equal(res.status, 200, `Expected 200 for >3MB Markdown, got ${res.status}`);
      const data = (await res.json()) as {
        introductionText?: string;
        methodologyText?: string;
        resultsText?: string;
        conclusionText?: string;
        matchedConclusionHeading?: boolean;
      };
      assert.equal(data.matchedConclusionHeading, true);
      assert.ok(data.introductionText?.includes('twenty years of literature'));
      assert.ok(data.methodologyText?.includes('Kitchenham guidelines'));
      assert.ok(
        data.resultsText?.includes('FINAL_LARGE_SECTION_MARKER_VERIFIED_INTACT'),
        'End of >3 MB Results section must not be truncated'
      );
      assert.ok(data.conclusionText?.includes('without truncation'));
    });

    await test('live server: /api/articles/scrape enforces input types, SSRF block, and port lock with clear 400 errors', async () => {
      const badType = await fetch(`${baseUrl}/api/articles/scrape`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ url: 12345 }),
      });
      assert.equal(badType.status, 400);

      const ssrf = await fetch(`${baseUrl}/api/articles/scrape`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }),
      });
      assert.equal(ssrf.status, 400);

      const portBlocked = await fetch(`${baseUrl}/api/articles/scrape`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ url: 'https://example.com:8080/paper.pdf' }),
      });
      assert.equal(portBlocked.status, 400);
      const portErr = (await portBlocked.json()) as { error?: string };
      assert.ok(portErr.error?.includes('PAPYR_ALLOW_NONSTANDARD_PORTS'));
    });

    await test('live server: /api/pdf/docling/enable rejects UNC/outside paths with 400 and /api/sheets/public/metadata validates IDs', async () => {
      const badDocling = await fetch(`${baseUrl}/api/pdf/docling/enable`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ modelsSource: '//evil.host/share/models' }),
      });
      assert.equal(badDocling.status, 400);

      const badSheet = await fetch(`${baseUrl}/api/sheets/public/metadata?spreadsheetId=invalid!id`, {
        headers: authHeaders,
      });
      assert.equal(badSheet.status, 400);
    });
  } finally {
    if (!child.killed) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        new Promise<void>((resolve) =>
          setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 2000)
        ),
      ]);
    }
    fs.rmSync(tmpEnvDir, { recursive: true, force: true });
    if (failed > 0 && serverStderr.trim()) {
      console.error('\n--- Child server stderr ---\n' + serverStderr);
    }
  }

  console.log(`\nFunctional Non-Regression Suite finished: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
