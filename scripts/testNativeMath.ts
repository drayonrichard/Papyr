/**
 * Automated verification suite for Papyr's Native Scientific PDF Engine 2.0:
 *  - Scene 1: 2D LaTeX/PDE math reconstruction (inline $...$, nested scripts, \hat, \mathcal/\mathbb/\mathbf, aligned (1)-(3))
 *  - Scene 2: IEEE 2-column single-column table (TABLE I) with multi-line Gray Lit. row, de-hyphenation, & Small-Caps repair
 *  - Scene 3: IEEE 2-column PRISMA 2020 TikZ vector figure (Fig. 1) box ordering & #papyr-figure crop anchor
 *  - Scene 4: 0-token official arXiv LaTeXML HTML5 converter (<math alttext>, .ltx_tabular, .ltx_figure)
 *
 * Run with: npm run test:math
 */
import assert from 'node:assert/strict';
import {
  injectGridlessTables,
  type NativeTextItem,
  type NativeVectorRect,
} from '../server/nativeTables.ts';
import { reconstructNativeMathOnPage } from '../server/nativeMath.ts';
import { injectNativeFigures } from '../server/nativeFigures.ts';
import {
  buildArxivHtmlUrl,
  convertArxivLaTeXmlToMarkdown,
  extractArxivId,
} from '../server/arxivHtmlConverter.ts';
import { repairSplitSmallCaps } from '../server/scraper.ts';
import { postProcessScientificMarkdown } from '../server/markdownPostProcess.ts';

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

function item(
  str: string,
  x: number,
  y: number,
  width: number,
  opts: Partial<NativeTextItem> = {}
): NativeTextItem {
  const size = opts.fontSize ?? opts.height ?? 10;
  return {
    str,
    x,
    y,
    width,
    height: opts.height ?? size,
    fontSize: size,
    fontKey: opts.fontKey,
    baseFontName: opts.baseFontName,
    isBold: opts.isBold,
    isItalic: opts.isItalic,
  };
}

async function main(): Promise<void> {
  console.log('\nRunning Papyr Native Scientific PDF Engine 2.0 Tests...\n');

  // -------------------------------------------------------------------------
  // Scene 1: PDE / LaTeX page (Background / Problem setting + aligned (1)-(3))
  // -------------------------------------------------------------------------
  await test('Scene 1: reconstructs PDE inline math, nested scripts (R^{d_b}), \\hat{u}_{t+1}^{(k)}, and aligned (1)-(3) with 0 KaTeX errors', () => {
    const body = { baseFontName: 'NimbusRomNo9L-Regu', fontSize: 10 };
    const bold = { baseFontName: 'CMBX10', fontSize: 10, isBold: true };
    const cmmi = { baseFontName: 'CMMI10', fontSize: 10 };
    const cmmi7 = { baseFontName: 'CMMI7', fontSize: 7 };
    const cmmi5 = { baseFontName: 'CMMI5', fontSize: 5 };
    const cmsy = { baseFontName: 'CMSY10', fontSize: 10 };
    const msbm = { baseFontName: 'MSBM10', fontSize: 10 };
    const cmr7 = { baseFontName: 'CMR7', fontSize: 7 };

    const items: NativeTextItem[] = [
      // Headings
      item('2', 80, 60, 8, { baseFontName: 'NimbusRomNo9L-Medi', fontSize: 12, isBold: true }),
      item('Background', 100, 60, 70, { baseFontName: 'NimbusRomNo9L-Medi', fontSize: 12, isBold: true }),
      item('2.1', 80, 84, 18, { baseFontName: 'NimbusRomNo9L-Medi', fontSize: 11, isBold: true }),
      item('Problem setting', 105, 84, 80, { baseFontName: 'NimbusRomNo9L-Medi', fontSize: 11, isBold: true }),

      // Line 1: We focus on time-dependent PDEs defined on a spatial domain \Omega \subset \mathbb{R}^d over [0, T].
      item('We focus on time-dependent PDEs defined on a spatial domain', 80, 110, 260, body),
      item('Ω', 345, 110, 8, cmmi),
      item('⊂', 356, 110, 8, cmsy),
      item('R', 367, 110, 8, msbm),
      item('d', 375, 106, 5, cmmi7),
      item('over a time interval', 385, 110, 85, body),
      item('[0,', 474, 110, 12, body),
      item('T', 488, 110, 7, cmmi),
      item('].', 495, 110, 8, body),

      // Line 2: boundary conditions \mathbf{b} \in L^2(\partial\Omega \times [0, T], \mathbb{R}^{d_b})
      item('Each instance is defined by an initial condition', 80, 124, 195, body),
      item('u', 280, 124, 6, bold),
      item('0', 286, 120, 4, cmr7),
      item('(x),', 291, 124, 14, body),
      item('boundary conditions', 310, 124, 85, body),
      item('b', 399, 124, 6, bold),
      item('∈', 408, 124, 7, cmsy),
      item('L', 418, 124, 7, cmmi),
      item('2', 425, 120, 4, cmr7),
      item('(', 430, 124, 4, body),
      item('∂', 434, 124, 6, cmmi),
      item('Ω', 440, 124, 7, cmmi),
      item('×', 449, 124, 7, cmsy),
      item('[0,', 458, 124, 11, body),
      item('T', 470, 124, 6, cmmi),
      item('],', 476, 124, 7, body),
      item('R', 485, 124, 8, msbm),
      item('d', 493, 120, 5, cmmi7),
      item('b', 498, 121.6, 3.5, cmmi5),
      item('),', 502, 124, 7, body),

      // Display Eq (1)
      item('N', 165, 152, 9, cmsy),
      item('[', 174, 152, 3, body),
      item('u', 177, 152, 6, bold),
      item(';', 183, 152, 3, body),
      item('c', 188, 152, 5, bold),
      item(',', 193, 152, 3, body),
      item('f', 198, 152, 5, bold),
      item('](', 203, 152, 6, body),
      item('x', 209, 152, 6, cmmi),
      item(',', 215, 152, 3, body),
      item('t', 220, 152, 4, cmmi),
      item(') = 0,', 225, 152, 24, body),
      item('(', 340, 152, 4, body),
      item('x', 344, 152, 6, cmmi),
      item(',', 350, 152, 3, body),
      item('t', 355, 152, 4, cmmi),
      item(')', 359, 152, 4, body),
      item('∈', 366, 152, 7, cmsy),
      item('Ω', 376, 152, 8, cmmi),
      item('×', 387, 152, 7, cmsy),
      item('(0,', 397, 152, 11, body),
      item('T', 409, 152, 7, cmmi),
      item('],', 416, 152, 7, body),
      item('(1)', 495, 152, 14, body),

      // Display Eq (2)
      item('B', 175, 168, 8, cmsy),
      item('[', 183, 168, 3, body),
      item('u', 186, 168, 6, bold),
      item(';', 192, 168, 3, body),
      item('b', 197, 168, 6, bold),
      item('](', 203, 168, 6, body),
      item('x', 209, 168, 6, cmmi),
      item(',', 215, 168, 3, body),
      item('t', 220, 168, 4, cmmi),
      item(') = 0,', 225, 168, 24, body),
      item('(', 340, 168, 4, body),
      item('x', 344, 168, 6, cmmi),
      item(',', 350, 168, 3, body),
      item('t', 355, 168, 4, cmmi),
      item(')', 359, 168, 4, body),
      item('∈', 366, 168, 7, cmsy),
      item('∂', 376, 168, 6, cmmi),
      item('Ω', 382, 168, 8, cmmi),
      item('×', 392, 168, 7, cmsy),
      item('[0,', 401, 168, 11, body),
      item('T', 413, 168, 7, cmmi),
      item('],', 420, 168, 7, body),
      item('(2)', 495, 168, 14, body),

      // Display Eq (3)
      item('u', 195, 184, 6, bold),
      item('(', 201, 184, 4, body),
      item('x', 205, 184, 6, cmmi),
      item(', 0) =', 211, 184, 24, body),
      item('u', 238, 184, 6, bold),
      item('0', 244, 180, 4, cmr7),
      item('(', 248, 184, 4, body),
      item('x', 252, 184, 6, cmmi),
      item('),', 258, 184, 6, body),
      item('x', 340, 184, 6, cmmi),
      item('∈', 349, 184, 7, cmsy),
      item('Ω', 359, 184, 8, cmmi),
      item(',', 367, 184, 3, body),
      item('(3)', 495, 184, 14, body),

      // Line with \{\hat{u}_{t+1}^{(k)}\}_{k=1}^K \sim \mathcal{G}(\cdot \mid u_t)
      item('At inference, we evaluate it by drawing multiple samples', 80, 212, 235, body),
      item('{', 320, 212, 5, cmsy),
      item('ˆ', 326, 206, 5, body),
      item('u', 325, 212, 6, cmmi),
      item('(k)', 331, 208, 10, cmr7),
      item('t+1', 331, 215.5, 11, cmmi7),
      item('}', 343, 212, 5, cmsy),
      item('K', 348, 208, 6, cmmi7),
      item('k=1', 348, 215.5, 11, cmmi7),
      item('∼', 362, 212, 8, cmsy),
      item('G', 373, 212, 8, cmsy),
      item('(', 381, 212, 4, body),
      item('·', 385, 212, 4, cmsy),
      item('|', 391, 212, 4, cmsy),
      item('u', 397, 212, 6, cmmi),
      item('t', 403, 215.5, 4, cmmi7),
      item('),', 408, 212, 7, body),
      item('yielding an ensemble of candidates.', 418, 212, 130, body),

      // Single-column full-width prose paragraph below Eq. (3) to reflect realistic page geometry
      item('This formulation captures both linear and nonlinear physical dynamics across heterogeneous boundary regimes.', 80, 232, 420, body),
      item('In practice, we discretize the spatial domain on a regular grid and evaluate rollouts over extended horizons.', 80, 246, 420, body),
      item('Model parameters are optimized by minimizing one-step negative log-likelihood against ground-truth trajectories.', 80, 260, 420, body),
      item('During training, stochastic perturbations regularize the transition operator and stabilize long-term predictions.', 80, 274, 420, body),
      item('We further compare deterministic baselines against probabilistic forecasters under matched computational budgets.', 80, 288, 420, body),
      item('Empirical results indicate consistent improvements in calibration and spectral accuracy across all tested PDEs.', 80, 302, 420, body),
      item('The framework generalizes cleanly to unseen initial states, forcing functions, and domain parameterizations.', 80, 316, 420, body),
      item('All experiments are repeated over multiple random seeds to quantify statistical variance in rollout error.', 80, 330, 420, body),
      item('These properties make the approach suitable for real-time surrogate modeling in scientific computing workflows.', 80, 344, 420, body),
    ];

    const fallbackMd = [
      '2 Background',
      '2.1 Problem setting',
      'We focus on time-dependent PDEs defined on a spatial domain over a time interval. Each instance is defined by an initial condition boundary conditions. At inference, we evaluate it by drawing multiple samples yielding an ensemble of candidates.',
      'This formulation captures both linear and nonlinear physical dynamics across heterogeneous boundary regimes.',
      'In practice, we discretize the spatial domain on a regular grid and evaluate rollouts over extended horizons.',
      'Model parameters are optimized by minimizing one-step negative log-likelihood against ground-truth trajectories.',
      'During training, stochastic perturbations regularize the transition operator and stabilize long-term predictions.',
      'We further compare deterministic baselines against probabilistic forecasters under matched computational budgets.',
      'Empirical results indicate consistent improvements in calibration and spectral accuracy across all tested PDEs.',
      'The framework generalizes cleanly to unseen initial states, forcing functions, and domain parameterizations.',
      'All experiments are repeated over multiple random seeds to quantify statistical variance in rollout error.',
      'These properties make the approach suitable for real-time surrogate modeling in scientific computing workflows.',
    ].join('\n');

    const res = reconstructNativeMathOnPage(fallbackMd, items, { pageWidth: 612 });
    assert.equal(res.applied, true);
    assert.ok(res.displayBlocks >= 1, 'Should reconstruct aligned display equation block');
    assert.ok(res.markdown.includes('## 2 Background'));
    assert.ok(res.markdown.includes('### 2.1 Problem setting'));
    assert.ok(res.markdown.includes('\\Omega \\subset \\mathbb{R}^d'), res.markdown);
    assert.ok(res.markdown.includes('\\mathbb{R}^{d_b}'), res.markdown);
    assert.ok(res.markdown.includes('\\mathcal{N}'), res.markdown);
    assert.ok(res.markdown.includes('\\mathcal{B}'), res.markdown);
    assert.ok(res.markdown.includes('\\mathcal{G}'), res.markdown);
    assert.ok(res.markdown.includes('\\hat{u}_{t+1}^{(k)}'), res.markdown);
    assert.ok(res.markdown.includes('(1)') && res.markdown.includes('(2)') && res.markdown.includes('(3)'));

    const validated = postProcessScientificMarkdown(res.markdown);
    assert.equal(validated.invalidFormulas, 0, `KaTeX reported invalid formulas: ${validated.invalidSamples.join('; ')}`);
  });

  // -------------------------------------------------------------------------
  // Scene 2: IEEE 2-column TABLE I + Small-Caps caption repair
  // -------------------------------------------------------------------------
  await test('Scene 2: rebuilds single-column IEEE TABLE I on a 2-column page, rejoins Gray Lit. & hyphenated words, and repairs Small-Caps', () => {
    const fixedCaps = repairSplitSmallCaps(
      'TABLE I\nD ATA S OURCES C ONSULTED IN THE I NTEGRATIVE R EVIEW\nTABLE II\nS YNTHESIS OF I NCLUDED P RIMARY S TUDIES (n = 13, J AN. 2024 – A PR. 2026)'
    );
    assert.ok(fixedCaps.includes('DATA SOURCES CONSULTED IN THE INTEGRATIVE REVIEW'), fixedCaps);
    assert.ok(fixedCaps.includes('SYNTHESIS OF INCLUDED PRIMARY STUDIES (n = 13, JAN. 2024 – APR. 2026)'), fixedCaps);
    assert.equal(repairSplitSmallCaps('A SURVEY OF LARGE MODELS'), 'A SURVEY OF LARGE MODELS');

    // Left column (x: 42..295): TABLE I; Right column (x: 318..565): concurrent prose at exact same Y coordinates
    const leftTableItems: NativeTextItem[] = [
      item('TABLE I', 145, 160, 40, { fontSize: 8 }),
      item('DATA SOURCES CONSULTED IN THE INTEGRATIVE REVIEW', 65, 172, 200, { fontSize: 8 }),
      // Header row
      item('Category', 45, 192, 38, { fontSize: 8.5, isBold: true }),
      item('Source', 102, 192, 30, { fontSize: 8.5, isBold: true }),
      item('Rationale', 196, 192, 42, { fontSize: 8.5, isBold: true }),
      // Row 1
      item('Academic DB', 45, 206, 51, { fontSize: 8.5 }),
      item('IEEE Xplore', 102, 206, 48, { fontSize: 8.5 }),
      item('Core computer and software', 196, 206, 95, { fontSize: 8.5 }),
      item('eng. venue', 196, 216, 42, { fontSize: 8.5 }),
      // Row 2 (hyphenated)
      item('Academic DB', 45, 228, 51, { fontSize: 8.5 }),
      item('ACM Digital Library', 102, 228, 72, { fontSize: 8.5 }),
      item('Computing education refer-', 196, 228, 95, { fontSize: 8.5 }),
      item('ence', 196, 238, 18, { fontSize: 8.5 }),
      // Row 3 (hyphenated)
      item('Academic DB', 45, 250, 51, { fontSize: 8.5 }),
      item('Scopus', 102, 250, 28, { fontSize: 8.5 }),
      item('Broad multidisciplinary index-', 196, 250, 95, { fontSize: 8.5 }),
      item('ing', 196, 260, 14, { fontSize: 8.5 }),
      // Row 4
      item('Preprints', 45, 272, 35, { fontSize: 8.5 }),
      item('arXiv (cs.SE, CY, LG)', 102, 272, 78, { fontSize: 8.5 }),
      item('Emerging AI and SE research', 196, 272, 95, { fontSize: 8.5 }),
      // Row 5
      item('Search Engine', 45, 284, 52.8, { fontSize: 8.5 }),
      item('Google Scholar', 102, 284, 55, { fontSize: 8.5 }),
      item('Theses and complementary', 196, 284, 92, { fontSize: 8.5 }),
      item('coverage', 196, 294, 34, { fontSize: 8.5 }),
      // Row 6 (Gray Lit. spanning 5 physical lines)
      item('Gray Lit.', 45, 306, 36, { fontSize: 8.5 }),
      item('Stack Overflow, Veracode,', 102, 306, 85, { fontSize: 8.5 }),
      item('Primary industry telemetry', 196, 306, 95, { fontSize: 8.5 }),
      item('and', 196, 316, 15, { fontSize: 8.5 }),
      item('GitHub, METR, Anthropic,', 102, 326, 85, { fontSize: 8.5 }),
      item('large-scale security/adoption', 196, 326, 95, { fontSize: 8.5 }),
      item('data', 196, 336, 18, { fontSize: 8.5 }),
      item('Gartner', 102, 346, 30, { fontSize: 8.5 }),
    ];

    // Right column concurrent prose at the exact same Y coordinates (160..350)
    const rightProseItems: NativeTextItem[] = Array.from({ length: 16 }, (_, idx) =>
      item(
        `Right column paragraph line ${idx + 1} discussing empirical developer productivity studies in software engineering.`,
        320,
        160 + idx * 12,
        240,
        { fontSize: 9.5 }
      )
    );

    const pageMd = [
      'TABLE I',
      'DATA SOURCES CONSULTED IN THE INTEGRATIVE REVIEW',
      'Category Source Rationale',
      'Academic DB IEEE Xplore Core computer and software',
      'eng. venue',
      'Academic DB ACM Digital Library Computing education reference',
      'Academic DB Scopus Broad multidisciplinary indexing',
      'Preprints arXiv (cs.SE, CY, LG) Emerging AI and SE research',
      'Search Engine Google Scholar Theses and complementary',
      'coverage',
      'Gray Lit. Stack Overflow, Veracode, Primary industry telemetry',
      'and',
      'GitHub, METR, Anthropic, large-scale security/adoption',
      'data',
      'Gartner',
      '',
      'Right column paragraph line 1 discussing empirical developer productivity studies in software engineering.',
    ].join('\n');

    const booktabsRules: NativeVectorRect[] = [
      { x: 45, y: 184, width: 248, height: 1, isHorizontalRule: true },
      { x: 45, y: 198, width: 248, height: 1, isHorizontalRule: true },
      { x: 45, y: 354, width: 248, height: 1, isHorizontalRule: true },
    ];
    const rebuilt = injectGridlessTables(pageMd, [...leftTableItems, ...rightProseItems], {
      pageWidth: 612,
      horizontalRulesY: booktabsRules.map((r) => r.y),
      horizontalRules: booktabsRules,
    });

    assert.equal(rebuilt.injected, 1, 'TABLE I in left column must be rebuilt into a GFM table');
    assert.ok(rebuilt.markdown.includes('| Category | Source | Rationale |'), rebuilt.markdown);
    assert.ok(rebuilt.markdown.includes('Computing education reference'), rebuilt.markdown);
    assert.ok(rebuilt.markdown.includes('Broad multidisciplinary indexing'), rebuilt.markdown);
    assert.ok(
      rebuilt.markdown.includes('| Gray Lit. | Stack Overflow, Veracode, GitHub, METR, Anthropic, Gartner |'),
      rebuilt.markdown
    );
    assert.ok(
      rebuilt.markdown.includes('Right column paragraph line 1 discussing empirical developer productivity'),
      'Right-column prose must stay untouched'
    );
  });

  // -------------------------------------------------------------------------
  // Scene 3: IEEE 2-column PRISMA 2020 TikZ vector figure (Fig. 1)
  // -------------------------------------------------------------------------
  await test('Scene 3: isolates PRISMA 2020 Fig. 1 in left column, orders vector boxes cleanly, and emits #papyr-figure crop anchor', () => {
    const vectorRects: NativeVectorRect[] = [
      { x: 110, y: 40, width: 95, height: 18 }, // IDENTIFICATION
      { x: 45, y: 72, width: 112, height: 54 }, // Academic Databases
      { x: 165, y: 72, width: 115, height: 54 }, // Gray Literature
      { x: 110, y: 140, width: 95, height: 18 }, // SCREENING
      { x: 45, y: 170, width: 112, height: 48 }, // Records Screened
      { x: 165, y: 170, width: 115, height: 48 }, // Excluded (Title/Abstract)
      { x: 45, y: 232, width: 235, height: 50 }, // Primary Studies Included
    ];

    const figItems: NativeTextItem[] = [
      item('IDENTIFICATION', 120, 52, 70, { fontSize: 8, isBold: true }),
      item('Academic Databases', 50, 86, 80, { fontSize: 8.5, isBold: true }),
      item('IEEE Xplore, ACM DL, Scopus', 50, 98, 95, { fontSize: 8 }),
      item('n = 412', 50, 112, 32, { fontSize: 8 }),
      item('Gray Literature', 170, 86, 65, { fontSize: 8.5, isBold: true }),
      item('Stack Overflow, Veracode, GitHub', 170, 98, 100, { fontSize: 8 }),
      item('n = 8', 170, 112, 24, { fontSize: 8 }),
      item('SCREENING', 128, 152, 55, { fontSize: 8, isBold: true }),
      item('Records Screened', 50, 184, 72, { fontSize: 8.5, isBold: true }),
      item('Duplicates removed (n = 53)', 50, 196, 95, { fontSize: 8 }),
      item('n = 367', 50, 208, 32, { fontSize: 8 }),
      item('Excluded (Title/Abstract)', 170, 184, 90, { fontSize: 8.5, isBold: true }),
      item('Out of scope or language', 170, 196, 90, { fontSize: 8 }),
      item('n = 312', 170, 208, 32, { fontSize: 8 }),
      item('Primary Studies Included in Thematic Synthesis (n = 13)', 50, 248, 210, { fontSize: 8.5, isBold: true }),
      item('Axis 1: 5 studies · Axis 2: 5 studies · Axis 3: 3 studies', 50, 264, 210, { fontSize: 8 }),
      // Caption right below
      item('Fig. 1. PRISMA 2020 study selection flow diagram adapted from [16].', 52, 300, 225, { fontSize: 8.5 }),
    ];

    const rightProse: NativeTextItem[] = Array.from({ length: 18 }, (_, idx) =>
      item(
        `Right column text line ${idx + 1} describing cognitive scaffolding and active learning outcomes.`,
        320,
        45 + idx * 14,
        240,
        { fontSize: 9.5 }
      )
    );

    const scrambledPageMd = [
      'IDENTIFICATION',
      'Academic Databases Gray Literature',
      'IEEE Xplore, ACM DL, Scopus Stack Overflow, Veracode, GitHub',
      'n = 412 n = 8',
      'SCREENING',
      'Records Screened Excluded (Title/Abstract)',
      'Duplicates removed (n = 53) Out of scope or language',
      'n = 367 n = 312',
      'Primary Studies Included in Thematic Synthesis (n = 13)',
      'Axis 1: 5 studies · Axis 2: 5 studies · Axis 3: 3 studies',
      'Fig. 1. PRISMA 2020 study selection flow diagram adapted from [16].',
      '',
      'Right column text line 1 describing cognitive scaffolding and active learning outcomes.',
    ].join('\n');

    const figRes = injectNativeFigures(scrambledPageMd, {
      pageNumber: 2,
      pageWidth: 612,
      pageHeight: 792,
      items: [...figItems, ...rightProse],
      vectorRects,
    });

    assert.equal(figRes.injected, 1);
    assert.ok(
      /!\[Fig\. 1\. PRISMA 2020[^\]]*\]\(#papyr-figure:page=2&bbox=0\.\d+,0\.\d+,0\.\d+,0\.\d+\)/.test(
        figRes.markdown
      ),
      `Missing #papyr-figure anchor:\n${figRes.markdown}`
    );
    assert.ok(figRes.markdown.includes('**Academic Databases:**'), figRes.markdown);
    assert.ok(figRes.markdown.includes('**Gray Literature:**'), figRes.markdown);
    assert.ok(!figRes.markdown.includes('Academic Databases Gray Literature'), 'Scrambled cross-box line must be replaced');
    assert.ok(
      figRes.markdown.includes('Right column text line 1 describing cognitive scaffolding'),
      'Right-column prose must stay intact'
    );
  });

  // -------------------------------------------------------------------------
  // Scene 4: 0-token arXiv HTML5 (LaTeXML) converter
  // -------------------------------------------------------------------------
  await test('Scene 4: extracts arXiv IDs and converts official LaTeXML HTML5 with literal <math alttext>, tables, and figures', () => {
    assert.equal(extractArxivId({ doi: '10.48550/arXiv.2502.12345' }), '2502.12345');
    assert.equal(extractArxivId({ url: 'https://arxiv.org/pdf/2502.12345v2.pdf' }), '2502.12345v2');
    assert.equal(
      extractArxivId({ firstPageText: 'Preprint arXiv:2409.01234v1 [cs.LG] 12 Sep 2024' }),
      '2409.01234v1'
    );
    assert.equal(buildArxivHtmlUrl('2502.12345v2'), 'https://arxiv.org/html/2502.12345v2');

    const sampleLaTeXml = `
      <html><body><article class="ltx_document">
        <h1 class="ltx_title">Neural PDE Forecasters</h1>
        <div class="ltx_abstract"><p>We solve PDEs on <math alttext="\\Omega \\subset \\mathbb{R}^d">Ω ⊂ ℝd</math>.</p></div>
        <section class="ltx_section">
          <h2 class="ltx_title">2 Background</h2>
          <div class="ltx_para"><p>Given state <math alttext="u_t">ut</math>, we sample <math alttext="\\{\\hat{u}_{t+1}^{(k)}\\}_{k=1}^K \\sim \\mathcal{G}(\\cdot \\mid u_t)">samples</math>.</p></div>
          <table class="ltx_equationgroup ltx_eqn_table">
            <tr class="ltx_equation">
              <td><math alttext="\\mathcal{N}[\\mathbf{u}; \\mathbf{c}, \\mathbf{f}](x, t) = 0">eq1</math></td>
              <td class="ltx_tag_equation">(1)</td>
            </tr>
            <tr class="ltx_equation">
              <td><math alttext="\\mathcal{B}[\\mathbf{u}; \\mathbf{b}](x, t) = 0">eq2</math></td>
              <td class="ltx_tag_equation">(2)</td>
            </tr>
          </table>
          <figure class="ltx_table">
            <figcaption>Table 1: Benchmark results</figcaption>
            <table class="ltx_tabular">
              <tr><th>Model</th><th>MSE</th></tr>
              <tr><td>FNO</td><td>0.012</td></tr>
            </table>
          </figure>
          <figure class="ltx_figure">
            <figcaption>Fig. 1. Architecture overview.</figcaption>
          </figure>
        </section>
      </article></body></html>
    `;

    const converted = convertArxivLaTeXmlToMarkdown(sampleLaTeXml);
    assert.ok(converted !== null);
    assert.equal(converted.invalidFormulaCount, 0);
    assert.equal(converted.tableCount, 1);
    assert.ok(converted.markdown.includes('$\\Omega \\subset \\mathbb{R}^d$'), converted.markdown);
    assert.ok(converted.markdown.includes('\\mathcal{N}[\\mathbf{u}; \\mathbf{c}, \\mathbf{f}](x, t) = 0'), converted.markdown);
    assert.ok(converted.markdown.includes('| Model | MSE |'), converted.markdown);
    assert.ok(converted.markdown.includes('> **Fig. 1. Architecture overview.**'), converted.markdown);

    // Also supports LaTeXML <div class="ltx_tabular"> tables
    const divTableHtml = `
      <html><body><article class="ltx_document">
        <p>Introductory text describing our comprehensive experimental setup and evaluation methodology across benchmarks.</p>
        <figure class="ltx_table">
          <figcaption>Table 2: Wide results</figcaption>
          <div class="ltx_tabular">
            <div class="ltx_tr"><span class="ltx_th">Study</span><span class="ltx_th">Type</span><span class="ltx_th">Axis</span></div>
            <div class="ltx_tr"><span class="ltx_td">Smith</span><span class="ltx_td">RCT</span><span class="ltx_td">1</span></div>
          </div>
        </figure>
      </article></body></html>
    `;
    const divConverted = convertArxivLaTeXmlToMarkdown(divTableHtml);
    assert.ok(divConverted !== null);
    assert.equal(divConverted.tableCount, 1);
    assert.ok(divConverted.markdown.includes('| Study | Type | Axis |'), divConverted.markdown);
  });

  // -------------------------------------------------------------------------
  // Scene 5: Mixed-page regression (TABLE I 1-col + TABLE II full-width + prose)
  // -------------------------------------------------------------------------
  await test('Scene 5: preserves full-width TABLE II AND rebuilds single-column TABLE I on the same mixed page', () => {
    const table1Items: NativeTextItem[] = [
      item('TABLE I', 145, 178, 38, { fontSize: 8.5 }),
      item('Category', 45, 192, 38, { fontSize: 8.5, isBold: true }),
      item('Source', 102, 192, 30, { fontSize: 8.5, isBold: true }),
      item('Rationale', 196, 192, 42, { fontSize: 8.5, isBold: true }),
      item('Academic DB', 45, 206, 48, { fontSize: 8.5 }),
      item('IEEE Xplore', 102, 206, 48, { fontSize: 8.5 }),
      item('Core CS venue', 196, 206, 60, { fontSize: 8.5 }),
      item('Academic DB', 45, 220, 48, { fontSize: 8.5 }),
      item('ACM DL', 102, 220, 35, { fontSize: 8.5 }),
      item('Education ref', 196, 220, 58, { fontSize: 8.5 }),
      item('Academic DB', 45, 234, 48, { fontSize: 8.5 }),
      item('Scopus', 102, 234, 28, { fontSize: 8.5 }),
      item('Broad indexing', 196, 234, 62, { fontSize: 8.5 }),
      item('Preprints', 45, 248, 35, { fontSize: 8.5 }),
      item('arXiv', 102, 248, 24, { fontSize: 8.5 }),
      item('Emerging AI', 196, 248, 52, { fontSize: 8.5 }),
      item('Gray Lit.', 45, 262, 36, { fontSize: 8.5 }),
      item('Stack Overflow', 102, 262, 58, { fontSize: 8.5 }),
      item('Industry data', 196, 262, 55, { fontSize: 8.5 }),
    ];

    const rightProse: NativeTextItem[] = Array.from({ length: 14 }, (_, idx) =>
      item(
        `Right column narrative line ${idx + 1} covering developer adoption from 2023 – 2025 with n = 246 tasks.`,
        320,
        180 + idx * 12,
        240,
        { fontSize: 9.5 }
      )
    );

    const table2Items: NativeTextItem[] = [
      item('Study', 45, 420, 35, { fontSize: 8.5, isBold: true }),
      item('Type', 135, 420, 28, { fontSize: 8.5, isBold: true }),
      item('Sample', 215, 420, 38, { fontSize: 8.5, isBold: true }),
      item('Finding', 310, 420, 42, { fontSize: 8.5, isBold: true }),
      item('Axis', 515, 420, 28, { fontSize: 8.5, isBold: true }),

      item('Becker2025', 45, 434, 50, { fontSize: 8.5 }),
      item('RCT', 135, 434, 24, { fontSize: 8.5 }),
      item('246', 215, 434, 22, { fontSize: 8.5 }),
      item('Task slowdown observed', 310, 434, 98, { fontSize: 8.5 }),
      item('Axis 1', 515, 434, 30, { fontSize: 8.5 }),

      item('Veracode25', 45, 448, 52, { fontSize: 8.5 }),
      item('Audit', 135, 448, 28, { fontSize: 8.5 }),
      item('1000', 215, 448, 24, { fontSize: 8.5 }),
      item('Security flaws persist', 310, 448, 95, { fontSize: 8.5 }),
      item('Axis 2', 515, 448, 30, { fontSize: 8.5 }),

      item('Sunil2025', 45, 462, 46, { fontSize: 8.5 }),
      item('Survey', 135, 462, 32, { fontSize: 8.5 }),
      item('180', 215, 462, 22, { fontSize: 8.5 }),
      item('Socratic hints helped', 310, 462, 92, { fontSize: 8.5 }),
      item('Axis 3', 515, 462, 30, { fontSize: 8.5 }),

      item('Liu2025', 45, 476, 40, { fontSize: 8.5 }),
      item('Exp', 135, 476, 22, { fontSize: 8.5 }),
      item('120', 215, 476, 22, { fontSize: 8.5 }),
      item('Scaffolding improved', 310, 476, 90, { fontSize: 8.5 }),
      item('Axis 3', 515, 476, 30, { fontSize: 8.5 }),

      item('Cui2024', 45, 490, 40, { fontSize: 8.5 }),
      item('Field', 135, 490, 26, { fontSize: 8.5 }),
      item('4800', 215, 490, 24, { fontSize: 8.5 }),
      item('Throughput rose 26pct', 310, 490, 96, { fontSize: 8.5 }),
      item('Axis 1', 515, 490, 30, { fontSize: 8.5 }),
    ];

    const allItems = [...table1Items, ...rightProse, ...table2Items];

    // Variant A: BOTH TABLE I and TABLE II arrive as plain lines
    const plainMd = [
      'TABLE I',
      'Category Source Rationale',
      'Academic DB IEEE Xplore Core CS venue',
      'Academic DB ACM DL Education ref',
      'Academic DB Scopus Broad indexing',
      'Preprints arXiv Emerging AI',
      'Gray Lit. Stack Overflow Industry data',
      '',
      'Right column narrative line 1 covering developer adoption from 2023 – 2025 with n = 246 tasks.',
      '',
      'TABLE II',
      'Study Type Sample Finding Axis',
      'Becker2025 RCT 246 Task slowdown observed Axis 1',
      'Veracode25 Audit 1000 Security flaws persist Axis 2',
      'Sunil2025 Survey 180 Socratic hints helped Axis 3',
      'Liu2025 Exp 120 Scaffolding improved Axis 3',
      'Cui2024 Field 4800 Throughput rose 26pct Axis 1',
    ].join('\n');

    const rebuiltA = injectGridlessTables(plainMd, allItems, {
      pageWidth: 612,
      horizontalRulesY: [186, 198, 270, 414, 426, 498],
    });
    assert.equal(rebuiltA.injected, 2, `Expected BOTH TABLE I and TABLE II to be rebuilt:\n${rebuiltA.markdown}`);
    assert.ok(rebuiltA.markdown.includes('| Category | Source | Rationale |'), rebuiltA.markdown);
    assert.ok(rebuiltA.markdown.includes('| Study | Type | Sample | Finding | Axis |'), rebuiltA.markdown);

    // Variant B: TABLE II already formatted as GFM by @pdf2md/core; nativeMath must NEVER overwrite it
    const gfmReadyMd = [
      'TABLE I',
      'Category Source Rationale',
      'Academic DB IEEE Xplore Core CS venue',
      'Academic DB ACM DL Education ref',
      'Academic DB Scopus Broad indexing',
      'Preprints arXiv Emerging AI',
      'Gray Lit. Stack Overflow Industry data',
      '',
      'TABLE II',
      '| Study | Type | Sample | Finding | Axis |',
      '| --- | --- | --- | --- | --- |',
      '| Becker2025 | RCT | 246 | Task slowdown observed | Axis 1 |',
      '| Veracode25 | Audit | 1000 | Security flaws persist | Axis 2 |',
    ].join('\n');

    const rebuiltB = injectGridlessTables(gfmReadyMd, allItems, { pageWidth: 612 });
    assert.ok(rebuiltB.markdown.includes('| Category | Source | Rationale |'), rebuiltB.markdown);
    assert.ok(rebuiltB.markdown.includes('| Study | Type | Sample | Finding | Axis |'), rebuiltB.markdown);

    // Even with math items present on the page, nativeMath must keep GFM tables untouched
    const mathCheck = reconstructNativeMathOnPage(
      rebuiltB.markdown,
      [...allItems, item('Ω', 325, 220, 8, { baseFontName: 'CMMI10' }), item('⊂', 335, 220, 8, { baseFontName: 'CMSY10' }), item('R', 345, 220, 8, { baseFontName: 'MSBM10' })],
      { pageWidth: 612, tables: rebuiltB.tables }
    );
    assert.equal(mathCheck.applied, false);
    assert.ok(mathCheck.markdown.includes('| Study | Type | Sample | Finding | Axis |'));
    assert.ok(mathCheck.markdown.includes('| Category | Source | Rationale |'));
  });

  // -------------------------------------------------------------------------
  // Scene 6: Realistic IEEE TABLE I (8pt narrow 4.2pt gap, 62+ char Gray Lit.,
  //          full-width title + pre-existing GFM TABLE II with [1], [4] citations)
  //          verified via BOTH Pass 3A (booktabs rules) and Pass 3B (no rules)
  // -------------------------------------------------------------------------
  await test('Scene 6: Pass 3A (booktabs rules) and Pass 3B (caption fallback) rebuild narrow 8pt TABLE I while preserving pre-existing GFM TABLE II', () => {
    // Full-width title lines at top of page (crosses page center -> defeats naive full-page 2-col check)
    const fullWidthHeader: NativeTextItem[] = [
      item('Generative AI in Software Engineering: An Integrative Review of Empirical Evidence', 52, 48, 505, { fontSize: 13 }),
      item('Alice Researcher, Bob Scientist, Carol Engineer — Department of Computer Science', 70, 68, 468, { fontSize: 10 }),
    ];

    // Narrow 8pt IEEE TABLE I in left column (x = 45..293) with 4.2pt gap between "Search Engine" and "Google Scholar"
    const narrowTable1Items: NativeTextItem[] = [
      item('TABLE I', 142, 162, 36, { fontSize: 8 }),
      item('DATA SOURCES CONSULTED IN THE INTEGRATIVE REVIEW', 56, 174, 218, { fontSize: 8 }),
      // Header (between topRule y=184 and midRule y=198)
      item('Category', 45, 192, 34, { fontSize: 8, isBold: true }),
      item('Source', 102, 192, 26, { fontSize: 8, isBold: true }),
      item('Rationale', 192, 192, 36, { fontSize: 8, isBold: true }),
      // Body rows (between midRule y=198 and bottomRule y=354)
      item('Academic DB', 45, 208, 51, { fontSize: 8 }),
      item('IEEE Xplore', 102, 208, 46, { fontSize: 8 }),
      item('Core computer and software', 192, 208, 96, { fontSize: 8 }),
      item('eng. venue', 192, 218, 40, { fontSize: 8 }),

      item('Academic DB', 45, 230, 51, { fontSize: 8 }),
      item('ACM Digital Library', 102, 230, 76, { fontSize: 8 }),
      item('Computing education refer-', 192, 230, 96, { fontSize: 8 }),
      item('ence', 192, 240, 18, { fontSize: 8 }),

      item('Academic DB', 45, 252, 51, { fontSize: 8 }),
      item('Scopus', 102, 252, 28, { fontSize: 8 }),
      item('Broad multidisciplinary index-', 192, 252, 98, { fontSize: 8 }),
      item('ing', 192, 262, 13, { fontSize: 8 }),

      item('Preprints', 45, 274, 34, { fontSize: 8 }),
      item('arXiv (cs.SE, CY, LG)', 102, 274, 78, { fontSize: 8 }),
      item('Emerging AI and SE research', 192, 274, 96, { fontSize: 8 }),

      // 4.2pt narrow gap: 45 + 52.8 = 97.8 -> 102.0
      item('Search Engine', 45, 286, 52.8, { fontSize: 8 }),
      item('Google Scholar', 102, 286, 54, { fontSize: 8 }),
      item('Theses and complementary', 192, 286, 94, { fontSize: 8 }),
      item('coverage', 192, 296, 34, { fontSize: 8 }),

      // Gray Lit. line: 62+ chars across 3 cells with narrow 5pt gap (102+85=187 -> 192)
      item('Gray Lit.', 45, 308, 34, { fontSize: 8 }),
      item('Stack Overflow, Veracode,', 102, 308, 85, { fontSize: 8 }),
      item('Primary industry telemetry', 192, 308, 95, { fontSize: 8 }),
      item('and', 192, 318, 14, { fontSize: 8 }),
      item('GitHub, METR, Anthropic,', 102, 328, 85, { fontSize: 8 }),
      item('large-scale security/adoption', 192, 328, 96, { fontSize: 8 }),
      item('data', 192, 338, 17, { fontSize: 8 }),
      item('Gartner', 102, 348, 28, { fontSize: 8 }),
    ];

    // 10pt right-column prose pushing page median fontHeight to 10pt
    const rightProse10pt: NativeTextItem[] = Array.from({ length: 22 }, (_, idx) =>
      item(
        `Right column 10pt narrative line ${idx + 1} examining AI coding tool adoption and developer confidence.`,
        326,
        110 + idx * 12,
        235,
        { fontSize: 10 }
      )
    );

    // Full-width TABLE II at bottom with multiple citations [1], [4] in one cell (causes Pass 1 to skip locking)
    const table2CitedItems: NativeTextItem[] = [
      item('TABLE II', 280, 412, 44, { fontSize: 8 }),
      item('Study', 45, 428, 30, { fontSize: 8 }),
      item('Type', 135, 428, 25, { fontSize: 8 }),
      item('Sample', 215, 428, 35, { fontSize: 8 }),
      item('Primary Metric / Finding', 300, 428, 120, { fontSize: 8 }),
      item('Axis', 515, 428, 25, { fontSize: 8 }),
      item('Becker et al. [5]', 45, 442, 68, { fontSize: 8 }),
      item('RCT', 135, 442, 20, { fontSize: 8 }),
      item('246 tasks', 215, 442, 40, { fontSize: 8 }),
      item('Slowdown observed vs [1], [4] gains', 300, 442, 165, { fontSize: 8 }),
      item('Axis 1', 515, 442, 28, { fontSize: 8 }),
      item('Veracode [10]', 45, 456, 62, { fontSize: 8 }),
      item('Audit', 135, 456, 24, { fontSize: 8 }),
      item('1000 repos', 215, 456, 44, { fontSize: 8 }),
      item('45pct insecure code in [1], [10]', 300, 456, 155, { fontSize: 8 }),
      item('Axis 2', 515, 456, 28, { fontSize: 8 }),
    ];

    const pageItems = [...fullWidthHeader, ...narrowTable1Items, ...rightProse10pt, ...table2CitedItems];

    const pageMd = [
      'Generative AI in Software Engineering: An Integrative Review of Empirical Evidence',
      'Alice Researcher, Bob Scientist, Carol Engineer — Department of Computer Science',
      '',
      'TABLE I',
      'DATA SOURCES CONSULTED IN THE INTEGRATIVE REVIEW',
      'Category Source Rationale',
      'Academic DB IEEE Xplore Core computer and software',
      'eng. venue',
      'Academic DB ACM Digital Library Computing education reference',
      'Academic DB Scopus Broad multidisciplinary indexing',
      'Preprints arXiv (cs.SE, CY, LG) Emerging AI and SE research',
      'Search Engine Google Scholar Theses and complementary',
      'coverage',
      'Gray Lit. Stack Overflow, Veracode, Primary industry telemetry',
      'and',
      'GitHub, METR, Anthropic, large-scale security/adoption',
      'data',
      'Gartner',
      '',
      'TABLE II',
      '| Study | Type | Sample | Primary Metric / Finding | Axis |',
      '| --- | --- | --- | --- | --- |',
      '| Becker et al. [5] | RCT | 246 tasks | Slowdown observed vs [1], [4] gains | Axis 1 |',
      '| Veracode [10] | Audit | 1000 repos | 45pct insecure code in [1], [10] | Axis 2 |',
    ].join('\n');

    // 6A: Pass 3A via booktabs horizontalRules (from PDF.js v6.5 constructPath minMax)
    const booktabsRules: NativeVectorRect[] = [
      { x: 45, y: 184, width: 248, height: 1, isHorizontalRule: true },
      { x: 45, y: 198, width: 248, height: 1, isHorizontalRule: true },
      { x: 45, y: 354, width: 248, height: 1, isHorizontalRule: true },
    ];
    const res3A = injectGridlessTables(pageMd, pageItems, {
      pageWidth: 612,
      horizontalRulesY: booktabsRules.map((r) => r.y),
      horizontalRules: booktabsRules,
    });
    assert.equal(res3A.injected, 1, `Pass 3A must rebuild TABLE I:\n${res3A.markdown}`);
    assert.ok(res3A.markdown.includes('| Category | Source | Rationale |'), res3A.markdown);
    assert.ok(res3A.markdown.includes('| Search Engine | Google Scholar | Theses and complementary coverage |'), res3A.markdown);
    assert.ok(
      res3A.markdown.includes(
        '| Gray Lit. | Stack Overflow, Veracode, GitHub, METR, Anthropic, Gartner | Primary industry telemetry and large-scale security/adoption data |'
      ),
      res3A.markdown
    );
    assert.ok(
      res3A.markdown.includes('| Becker et al. [5] | RCT | 246 tasks | Slowdown observed vs [1], [4] gains | Axis 1 |'),
      'Pre-existing GFM TABLE II must remain 100% untouched by Pass 3A'
    );

    // 6B: Pass 3B caption-anchored local fallback (NO horizontal rules at all)
    const res3B = injectGridlessTables(pageMd, pageItems, {
      pageWidth: 612,
    });
    assert.equal(res3B.injected, 1, `Pass 3B must rebuild TABLE I without rules:\n${res3B.markdown}`);
    assert.ok(res3B.markdown.includes('| Category | Source | Rationale |'), res3B.markdown);
    assert.ok(res3B.markdown.includes('| Search Engine | Google Scholar | Theses and complementary coverage |'), res3B.markdown);
    assert.ok(
      res3B.markdown.includes(
        '| Gray Lit. | Stack Overflow, Veracode, GitHub, METR, Anthropic, Gartner | Primary industry telemetry and large-scale security/adoption data |'
      ),
      res3B.markdown
    );
    assert.ok(
      res3B.markdown.includes('| Becker et al. [5] | RCT | 246 tasks | Slowdown observed vs [1], [4] gains | Axis 1 |'),
      'Pre-existing GFM TABLE II must remain 100% untouched by Pass 3B'
    );
  });

  console.log(`\nNative Scientific PDF Engine 2.0 tests finished: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
