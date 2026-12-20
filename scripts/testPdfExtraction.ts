import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import {
  __resetDoclingHealthCacheForTests,
  convertPdfWithLocalDocling,
  DOCLING_PAGE_BREAK_PLACEHOLDER,
  resolveLocalDoclingBaseUrl,
} from '../server/doclingClient.ts';
import { writeDoclingState } from '../server/doclingManager.ts';
import {
  evaluateAiPageReplacement,
  postProcessScientificMarkdown,
  repairAndValidateLatex,
  repairMarkdownTables,
} from '../server/markdownPostProcess.ts';
import {
  assemblePageMarkdowns,
  deriveDirectPdfUrls,
  extractPageOneTitleBlock,
  extractPdfLinksFromHtml,
  extractRawPdfWithDiagnostics,
  extractSectionsFromMarkdown,
  normalizeLatexDelimiters,
  pruneMarkdownBeforeTerminalSections,
  slicePdfPages,
  stripAllMarkdownLinks,
  verifyPdfMatchesArticle,
} from '../server/scraper.ts';
import { normalizeKnownOaPdfHref } from '../src/utils/oaUrlNormalizer.ts';

const PDF_DIR = path.resolve(process.cwd(), 'public/assets/test-pdfs');

async function runUnitTests() {
  console.log('\n=== Teste 1: Zero Links, LaTeX, OA Discovery (HAL/arXiv/PMC) & Guarda Estrita de Título (Página 1) ===\n');

  // 1. arXiv /abs/ URL & DOI + OpenReview + ACL + Europe PMC
  assert.deepEqual(deriveDirectPdfUrls('https://arxiv.org/abs/2602.08689'), [
    'https://arxiv.org/pdf/2602.08689.pdf',
  ]);
  assert.deepEqual(deriveDirectPdfUrls(undefined, '10.48550/arXiv.2602.08689'), [
    'https://arxiv.org/pdf/2602.08689.pdf',
  ]);
  assert.deepEqual(deriveDirectPdfUrls('https://openreview.net/forum?id=AbCd1234'), [
    'https://openreview.net/pdf?id=AbCd1234',
  ]);
  assert.deepEqual(deriveDirectPdfUrls('https://aclanthology.org/2024.acl-long.123/'), [
    'https://aclanthology.org/2024.acl-long.123.pdf',
  ]);
  assert.deepEqual(deriveDirectPdfUrls('https://europepmc.org/article/PMC/PMC10987654'), [
    'https://europepmc.org/backend/ptpmcrender.fcgi?accid=PMC10987654&blobtype=pdf',
  ]);

  // 1b. Universal HAL institutional portals -> /document (exact user case: hal.sorbonne-universite.fr/hal-05841227v1)
  const halSorbonne = deriveDirectPdfUrls('https://hal.sorbonne-universite.fr/hal-05841227v1');
  const halSorbonneSet = new Set(halSorbonne);
  assert.ok(
    halSorbonneSet.has('https://hal.sorbonne-universite.fr/hal-05841227v1/document') &&
      halSorbonneSet.has('https://hal.sorbonne-universite.fr/hal-05841227/document') &&
      halSorbonneSet.has('https://hal.science/hal-05841227v1/document'),
    `HAL Sorbonne deveria derivar /document (obtido: ${JSON.stringify(halSorbonne)})`
  );
  assert.equal(
    normalizeKnownOaPdfHref('https://hal.sorbonne-universite.fr/hal-05841227v1'),
    'https://hal.sorbonne-universite.fr/hal-05841227v1/document'
  );
  assert.equal(
    normalizeKnownOaPdfHref('https://hal.science/LIP6/hal-05841227v1'),
    'https://hal.science/hal-05841227v1/document'
  );
  assert.equal(
    normalizeKnownOaPdfHref('https://hal-cnrs.archives-ouvertes.fr/halshs-01234567'),
    'https://hal-cnrs.archives-ouvertes.fr/halshs-01234567/document'
  );
  assert.equal(
    normalizeKnownOaPdfHref('https://hal.inria.fr/inria-00123456v2'),
    'https://hal.inria.fr/inria-00123456v2/document'
  );

  // 2. HTML discovery ignores unrelated sidebar PDFs (NeurIPS bug)
  const sampleHtmlWithUnrelatedSidebar = `
    <html>
      <head>
        <meta name="citation_pdf_url" content="https://arxiv.org/pdf/2602.08689" />
      </head>
      <body>
        <a class="abs-button download-pdf" href="/pdf/2602.08689">View PDF</a>
        <aside>
          <h3>Related Papers</h3>
          <a href="https://proceedings.neurips.cc/paper_files/paper/2024/file/d9875ebcf74bccdc5076acab0dbee62c-Paper-Datasets_and_Benchmarks_Track.pdf">
            Unrelated NeurIPS Dataset Benchmark PDF
          </a>
        </aside>
      </body>
    </html>
  `;
  const discovered = extractPdfLinksFromHtml(
    sampleHtmlWithUnrelatedSidebar,
    'https://arxiv.org/abs/2602.08689'
  );
  const discoveredSet = new Set(discovered);
  assert.ok(discoveredSet.has('https://arxiv.org/pdf/2602.08689.pdf'));
  assert.ok(!discovered.some((u) => new URL(u).hostname === 'proceedings.neurips.cc'));

  // 3. Page-1 Title Block extraction stops strictly before Abstract
  const sameDomainWrongPaper = [
    'Prompt Engineering Patterns for Code Review Automation in Enterprise Teams',
    'Jane Doe, John Smith — University of Testing',
    '',
    'Abstract',
    'In this paper we compare our approach against Large Language Models for Automated Software Testing in Agile Environments.',
    'Recent surveys on automated software testing with generative AI demonstrate major improvements.',
  ].join('\n');

  const extractedTitleBlock = extractPageOneTitleBlock(sameDomainWrongPaper);
  assert.ok(
    extractedTitleBlock.includes('Prompt Engineering Patterns') &&
      !extractedTitleBlock.includes('Automated Software Testing'),
    `extractPageOneTitleBlock deveria parar antes do Abstract (obtido: ${extractedTitleBlock})`
  );

  // 4. Identity guard REJECTS a same-domain paper whose Abstract contains 100% of expected title words!
  const sameDomainMismatch = verifyPdfMatchesArticle({
    expectedTitle: 'Large Language Models for Automated Software Testing in Agile Environments',
    firstPagesText: sameDomainWrongPaper,
    isAuthoritativeDirectSource: true,
    isScannedOrCorrupted: false,
  });
  assert.equal(
    sameDomainMismatch.matched,
    false,
    `Guarda de Título na Página 1 deveria rejeitar artigo da mesma área com título diferente (resultado: ${JSON.stringify(sameDomainMismatch)})`
  );

  // 5. Identity guard REJECTS an unrelated NeurIPS paper
  const neuripsMismatch = verifyPdfMatchesArticle({
    expectedTitle: 'A Systematic Mapping Study on Automated Software Testing with Generative AI',
    expectedDoi: '10.1145/3709360',
    firstPagesText:
      'GeoBench-2024: A Large-Scale Multimodal Benchmark for Satellite Image Segmentation\n' +
      'NeurIPS 2024 Datasets and Benchmarks Track.\n' +
      'Abstract. We introduce GeoBench-2024 for earth observation remote sensing...',
    isAuthoritativeDirectSource: false,
    isScannedOrCorrupted: false,
  });
  assert.equal(neuripsMismatch.matched, false);

  // 6. Identity guard ACCEPTS matching Page-1 title
  const validTitleMatch = verifyPdfMatchesArticle({
    expectedTitle: 'Large Language Models for Software Engineering: A Systematic Literature Review',
    expectedDoi: '10.1145/3709360',
    firstPagesText:
      'Large Language Models for Software Engineering: A Systematic Literature Review\n' +
      'ACM Transactions on Software Engineering and Methodology.\n' +
      'Abstract. Large Language Models have achieved remarkable progress...',
    isAuthoritativeDirectSource: false,
    isScannedOrCorrupted: false,
  });
  assert.equal(validTitleMatch.matched, true);

  // 7. Strip 100% of Markdown links (inline, nested citations, explicit URLs, #anchors, <autolinks>, reference links)
  const pollutedMd = [
    'This paper studies [automated software testing [67, 103], and agile](https://openai.com/sora) using LLMs.',
    'Repository: [https://github.com/example/llm-se](https://github.com/example/llm-se) and <https://arxiv.org/abs/2501.00001>.',
    'See [Section 3](#sec-3) and [Table 1](page-4.html) or [Benchmark][ref1].',
    '[[7] OpenAI. 2024. Sora. Retrieved from [https://openai.com/sora](https://openai.com/sora)](https://arxiv.org/abs/9999.00001).',
    '![Architecture diagram](diagram.png)',
    '',
    '[ref1]: https://example.org/benchmark',
  ].join('\n');

  const stripped = stripAllMarkdownLinks(pollutedMd);
  assert.ok(stripped.removedCount >= 7, `Esperava remover >=7 links (removidos: ${stripped.removedCount})`);
  assert.ok(
    !/(?<!!)\[[^\]]+\]\([^)]+\)/.test(stripped.markdown),
    `Não deveria restar nenhum link Markdown [texto](url):\n${stripped.markdown}`
  );
  assert.ok(
    !/<https?:\/\//i.test(stripped.markdown),
    `Não deveria restar nenhum autolink <https://...>:\n${stripped.markdown}`
  );
  const strippedLines = new Set(stripped.markdown.split('\n'));
  assert.ok(
    stripped.markdown.includes('automated software testing [67, 103], and agile') &&
      strippedLines.has('Repository: https://github.com/example/llm-se and https://arxiv.org/abs/2501.00001.') &&
      stripped.markdown.includes('Section 3') &&
      stripped.markdown.includes('Benchmark') &&
      stripped.markdown.includes('![Architecture diagram](diagram.png)'),
    `Texto limpo, citações e imagens devem permanecer intactos:\n${stripped.markdown}`
  );

  // 8. LaTeX delimiter normalization (\(...\) -> $...$, \[...\] -> $$...$$, preserving fenced code blocks)
  const rawMath =
    'Inline \\(\\alpha + \\beta = \\gamma\\) and display:\n\\[\\mathcal{L}(\\theta) = -\\sum_{i=1}^{N} \\log p(y_i | x_i)\\]\n```latex\n\\(keep_inside_code\\)\n```';
  const normalizedMath = normalizeLatexDelimiters(rawMath);
  assert.ok(
    normalizedMath.includes('$\\alpha + \\beta = \\gamma$') &&
      normalizedMath.includes('$$\n\\mathcal{L}(\\theta) = -\\sum_{i=1}^{N} \\log p(y_i | x_i)\n$$') &&
      normalizedMath.includes('\\(keep_inside_code\\)'),
    `Normalização de delimitadores LaTeX falhou:\n${normalizedMath}`
  );

  // 9. Structural .md parser: matches Markdown headings with colons/subtitles ("## 6 Conclusion: What Is Next?")
  //    and strictly blocks Appendix B.4 ("### B.4 Prompts for GenAI Robots", "{ TITLE }", "{ ABSTRACT }")
  const sampleMdWithAppendix = [
    '# A Research Roadmap for Augmenting Software Engineering Processes and Software Products with Generative AI',
    '',
    '## Abstract',
    'Generative AI and Large Language Models are transforming software engineering processes and products across the SDLC.',
    '',
    '## 1   Introduction',
    'Software engineering (SE) faces unprecedented opportunities and challenges with the emergence of Generative AI copilots and autonomous agents in development workflows.',
    '',
    '## 3   Research Methodology: A Multi-Vocal Roadmap',
    'We conducted a structured multi-stage synthesis combiningMcLuhan tetrad analysis with empirical screening of 140 primary studies.',
    '',
    '## 5   Empirical Results and Discussion',
    'Our evaluation reveals ten major forms of augmentation (A1 to A10) spanning requirements, design, implementation, and quality assurance.',
    '',
    '## 6   Conclusion: What Is Next?',
    'In this article, we have examined the evolution of Software Engineering and presented a research roadmap for augmenting SE processes and software products with Generative AI. Future work must address developer deskilling, verification overhead, and socio-technical governance.',
    '',
    '## References',
    '[1] Amalfitano et al. 2026. A Research Roadmap for Augmenting Software Engineering Processes.',
    '',
    '### Title : "{ TITLE }"',
    'Abstract :',
    'model card: https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF',
    '## { ABSTRACT }',
    '### Keywords : { KEYWORDS }',
    'User message Q2 :',
    '### B.4 Prompts for GenAI Robots',
    'Prompt invoked for LLM version gemini-2.5-flash via Python code using the Google GenAI Python library version 1.24.0.',
    '<Role> You are a researcher of software engineering that analyses research papers found via a literature data base search.',
  ].join('\n');

  const parsedWithConclusion = extractSectionsFromMarkdown(sampleMdWithAppendix);
  assert.equal(parsedWithConclusion.matchedConclusionHeading, true, 'Deveria reconhecer "## 6   Conclusion: What Is Next?"');
  assert.ok(
    parsedWithConclusion.conclusionText.includes('In this article, we have examined the evolution of Software Engineering') &&
      !parsedWithConclusion.conclusionText.includes('Prompts for GenAI Robots') &&
      !parsedWithConclusion.conclusionText.includes('{ TITLE }') &&
      !parsedWithConclusion.conclusionText.includes('Qwen3-4B-Instruct'),
    `Conclusão extraída não pode conter o Apêndice B.4 nem Referências:\n${parsedWithConclusion.conclusionText}`
  );
  assert.equal(parsedWithConclusion.matchedIntroductionHeading, true);
  assert.equal(parsedWithConclusion.matchedMethodologyHeading, true);
  assert.equal(parsedWithConclusion.matchedResultsHeading, true);

  // 10. Structural .md parser: when a paper has Appendices/References at the end and NO explicit Conclusion heading,
  //     it MUST return conclusionText === "" and matchedConclusionHeading === false (never slicing the tail!)
  const sampleMdWithoutConclusion = [
    '# A Research Roadmap for Augmenting Software Engineering Processes',
    '',
    '## 1 Introduction',
    'Software engineering processes are rapidly evolving with Generative AI assistants and autonomous agents across the lifecycle.',
    '',
    '## References',
    '[1] Amalfitano et al. 2026.',
    '',
    '### Title : "{ TITLE }"',
    '## { ABSTRACT }',
    '### B.4 Prompts for GenAI Robots',
    'Prompt invoked for LLM version gemini-2.5-flash via Python code using the Google GenAI Python library version 1.24.0.',
    '<Role> You are a researcher of software engineering that analyses research papers.',
  ].join('\n');

  const parsedNoConclusion = extractSectionsFromMarkdown(sampleMdWithoutConclusion);
  assert.equal(parsedNoConclusion.matchedConclusionHeading, false);
  assert.equal(
    parsedNoConclusion.conclusionText,
    '',
    `Artigo sem cabeçalho explícito de Conclusion deve retornar conclusionText vazio (obtido: ${parsedNoConclusion.conclusionText})`
  );
  const pruned = pruneMarkdownBeforeTerminalSections(sampleMdWithoutConclusion);
  assert.ok(
    !pruned.prunedBody.includes('Prompts for GenAI Robots') &&
      !pruned.prunedBody.includes('{ TITLE }'),
    'pruneMarkdownBeforeTerminalSections deve cortar antes de References e Apêndices'
  );

  // 11. Paragraph & punctuation spacing normalization + zero 7.5k character truncation limit
  const longParagraphChunk =
    'Based on the following paper metadata ( title , abstract , and keywords ) , assess whether\n\n' +
    'this paper likely contains relevant information about the design , implementation , or\n\n' +
    'architectural considerations deriving from the use of Generative AI in multi - step tasks .\n';
  const longSectionMd = [
    '## 6 Conclusion: Full Uncut Section',
    longParagraphChunk.repeat(65), // > 13,500 chars (> 7.5k old limit)
    '## References',
    '[1] Ref',
  ].join('\n\n');

  const parsedLong = extractSectionsFromMarkdown(longSectionMd);
  assert.equal(parsedLong.matchedConclusionHeading, true);
  assert.ok(
    parsedLong.conclusionText.length > 11000,
    `Seção de conclusão não deve ser cortada em 7.5k chars (tamanho obtido: ${parsedLong.conclusionText.length})`
  );
  assert.ok(
    parsedLong.conclusionText.includes(
      'Based on the following paper metadata (title, abstract, and keywords), assess whether this paper likely contains relevant information about the design, implementation, or architectural considerations deriving from the use of Generative AI in multi-step tasks.'
    ),
    `Espaços extras antes de pontuação e quebras de linha artificiais no meio da frase deveriam ser normalizados:\n${parsedLong.conclusionText.slice(0, 400)}`
  );

  console.log('  [OK] Resolução OA -> PDF & bloqueio de PDFs de barra lateral');
  console.log('  [OK] Guarda estrita do Bloco de Título (Página 1) rejeita falsos positivos da mesma área');
  console.log('  [OK] Remoção de 100% dos links Markdown (inline, aninhados, âncoras, autolinks, referências)');
  console.log('  [OK] Normalização de delimitadores LaTeX (\\(...\\) e \\[...\\]) para KaTeX');
  console.log('  [OK] Parser estrutural .MD reconhece cabeçalhos com subtítulo e bloqueia vazamento de Apêndices/Referências');
  console.log('  [OK] Normalização de espaços/quebras de linha artificiais e extração completa sem limite de 7.5k chars');

  // 12. Deterministic GFM table repair & KaTeX LaTeX validation (pipes inside math in tables, missing separators, $ x $ spaces)
  const brokenTableAndMath = [
    '| Metric | Formula | Value |',
    '| Conditional | $ P(A | B) = \\frac{P(A \\cap B)}{P(B)} $ | 0.92 |',
    '| Norm | $ \\|x\\|_2 $ |',
  ].join('\n');
  const postRes = postProcessScientificMarkdown(brokenTableAndMath);
  assert.ok(
    postRes.markdown.includes('| --- | --- | --- |'),
    `Deve inserir linha separadora GFM ausente:\n${postRes.markdown}`
  );
  assert.ok(
    postRes.markdown.includes('\\mid') && postRes.markdown.includes('\\Vert'),
    `Deve converter | e \\| dentro de $...$ em tabelas para \\mid e \\Vert:\n${postRes.markdown}`
  );
  assert.equal(postRes.invalidFormulas, 0, `Fórmulas reparadas devem validar 100% no KaTeX (erros: ${postRes.invalidSamples.join(', ')})`);
  assert.equal(postRes.validFormulas, 2);

  // 13. Anti-regression guard: rejects AI truncation (>45% lost) and LLM refusals
  const richLocalPage = 'A'.repeat(300) + ' detailed scientific prose about methodology and results.';
  const truncatedEval = evaluateAiPageReplacement({
    localPageMd: richLocalPage,
    rawAiPageMd: 'Short summary only.',
  });
  assert.equal(truncatedEval.accepted, false);

  const refusalEval = evaluateAiPageReplacement({
    localPageMd: richLocalPage,
    rawAiPageMd: "I'm sorry, I cannot read this PDF page.",
  });
  assert.equal(refusalEval.accepted, false);

  const repairedInline = repairAndValidateLatex('The loss is $ \\mathcal{L} = \\sum_{i=1}^{n} y_i $ with 95% accuracy.');
  assert.equal(repairedInline.invalidFormulas, 0);
  assert.ok(repairedInline.markdown.includes('$\\mathcal{L} = \\sum_{i=1}^{n} y_i$'));

  const tableNorm = repairMarkdownTables('| A | B |\n| --- |\n| 1 | 2 | 3 |');
  assert.ok(tableNorm.includes('| --- | --- |'));
  assert.ok(tableNorm.includes('| 1 | 2 / 3 |'));

  // 14. Optional local IBM Docling client: SSRF loopback check + offline fallback + mock conversion
  assert.equal(resolveLocalDoclingBaseUrl('https://remote.attacker.test:5001'), null);
  assert.equal(resolveLocalDoclingBaseUrl('http://127.0.0.1:5001/'), 'http://127.0.0.1:5001');
  __resetDoclingHealthCacheForTests();
  const offlineDocling = await convertPdfWithLocalDocling(Buffer.from('%PDF-1.4\n'), 2, {
    baseUrlOverride: 'http://127.0.0.1:1',
  });
  assert.equal(offlineDocling, null);

  const mockServer = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/ready') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/v1/convert/file') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          document: {
            md_content: `# Page 1\n\n$$E = mc^2$$\n${DOCLING_PAGE_BREAK_PLACEHOLDER}\n## Page 2\n\n| K | V |\n| --- | --- |\n| 1 | 2 |`,
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  try {
    const addr = mockServer.address();
    assert(addr && typeof addr === 'object');
    __resetDoclingHealthCacheForTests();
    const docRes = await convertPdfWithLocalDocling(Buffer.from('%PDF-1.4\n'), 2, {
      baseUrlOverride: `http://127.0.0.1:${addr.port}`,
    });
    assert.ok(docRes && docRes.pageMarkdowns.length === 2);
    assert.ok(docRes.pageMarkdowns[0].includes('E = mc^2'));
    assert.ok(docRes.pageMarkdowns[1].includes('| K | V |'));
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }

  // 15. Docling is opt-in, and replaces the native result only when it does not lose text
  const previousConfigDir = process.env.PAPYR_CONFIG_DIR;
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papyr-pdf-test-'));
  process.env.PAPYR_CONFIG_DIR = tmpConfigDir;
  const syntheticPdf = await createSyntheticTestPdfBuffer();
  delete process.env.DOCLING_BASE_URL;
  __resetDoclingHealthCacheForTests();
  const nativeOnly = await extractRawPdfWithDiagnostics(syntheticPdf);
  assert.equal(nativeOnly.markdownSource, 'local_library');

  const startDoclingMock = async (pages: string[]) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/health' || req.url === '/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      if (req.url === '/v1/convert/file') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ document: { md_content: pages.join(DOCLING_PAGE_BREAK_PLACEHOLDER) } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const a = srv.address();
    assert(a && typeof a === 'object');
    return { srv, url: `http://127.0.0.1:${a.port}` };
  };

  const goodMock = await startDoclingMock(
    nativeOnly.pageMarkdowns.map((pg, i) => (i === 0 ? `${pg}\n\n| K | V |\n| --- | --- |\n| 1 | 2 |` : pg))
  );
  try {
    process.env.DOCLING_BASE_URL = goodMock.url;
    __resetDoclingHealthCacheForTests();
    // server is up and answering, but the user never opted in: must stay on the native extractor
    const notOptedIn = await extractRawPdfWithDiagnostics(syntheticPdf);
    assert.equal(notOptedIn.markdownSource, 'local_library');

    writeDoclingState({ enabled: true, mode: 'external' });
    __resetDoclingHealthCacheForTests();
    const accepted = await extractRawPdfWithDiagnostics(syntheticPdf);
    assert.equal(accepted.markdownSource, 'local_docling');
    assert.equal(accepted.diagnostics.localEngine, 'docling');

    writeDoclingState({ enabled: false });
    __resetDoclingHealthCacheForTests();
    const optedOut = await extractRawPdfWithDiagnostics(syntheticPdf);
    assert.equal(optedOut.markdownSource, 'local_library');
  } finally {
    await new Promise<void>((resolve) => goodMock.srv.close(() => resolve()));
  }

  const lossyMock = await startDoclingMock(['Only a short summary line.', 'Another short line here.']);
  try {
    process.env.DOCLING_BASE_URL = lossyMock.url;
    writeDoclingState({ enabled: true, mode: 'external' });
    __resetDoclingHealthCacheForTests();
    const rejected = await extractRawPdfWithDiagnostics(syntheticPdf);
    assert.equal(rejected.markdownSource, 'local_library');
    assert.equal(rejected.diagnostics.localEngine, 'node_native');
  } finally {
    delete process.env.DOCLING_BASE_URL;
    if (previousConfigDir === undefined) delete process.env.PAPYR_CONFIG_DIR;
    else process.env.PAPYR_CONFIG_DIR = previousConfigDir;
    fs.rmSync(tmpConfigDir, { recursive: true, force: true });
    __resetDoclingHealthCacheForTests();
    await new Promise<void>((resolve) => lossyMock.srv.close(() => resolve()));
  }

  console.log('  [OK] Docling é opt-in e só substitui o motor nativo quando não perde texto (aceita/rejeita)');
  console.log('  [OK] Reparo de tabelas GFM, validação real de LaTeX via KaTeX e guarda anti-regressão da IA');
  console.log('  [OK] Conector opcional IBM Docling (loopback SSRF guard, fallback offline e split por página)');
}

async function createSyntheticTestPdfBuffer(): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();

  const p1 = pdfDoc.addPage([612, 792]);
  p1.drawText('Large Language Models for Software Engineering: A Systematic Literature Review', {
    x: 50,
    y: 720,
    size: 14,
  });
  p1.drawText('Abstract', { x: 50, y: 680, size: 12 });
  p1.drawText(
    'This paper investigates how Large Language Models transform software engineering across the SDLC.',
    { x: 50, y: 660, size: 10 }
  );
  p1.drawText('1 Introduction', { x: 50, y: 620, size: 12 });
  p1.drawText(
    'Generative AI assistants are increasingly adopted for requirements, coding, and verification tasks.',
    { x: 50, y: 600, size: 10 }
  );

  const p2 = pdfDoc.addPage([612, 792]);
  p2.drawText('3 Methodology', { x: 50, y: 720, size: 12 });
  p2.drawText(
    'We conducted a systematic review of 140 primary studies published between 2021 and 2026.',
    { x: 50, y: 700, size: 10 }
  );
  p2.drawText('6 Conclusion: What Is Next?', { x: 50, y: 650, size: 12 });
  p2.drawText(
    'In the evolving landscape of software development, rigorous empirical validation remains essential for GenAI.',
    { x: 50, y: 630, size: 10 }
  );
  p2.drawText('References', { x: 50, y: 580, size: 12 });
  p2.drawText('[1] Example Author. 2026. Systematic Review of LLMs in SE.', {
    x: 50,
    y: 560,
    size: 10,
  });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

async function runTests() {
  await runUnitTests();

  const pdfTargets: Array<{ name: string; buffer: Buffer }> = [];
  if (fs.existsSync(PDF_DIR)) {
    const diskPdfs = fs
      .readdirSync(PDF_DIR)
      .filter((f) => f.toLowerCase().endsWith('.pdf'))
      .sort();
    for (const filename of diskPdfs) {
      pdfTargets.push({
        name: filename,
        buffer: fs.readFileSync(path.join(PDF_DIR, filename)),
      });
    }
  }

  if (pdfTargets.length === 0) {
    pdfTargets.push({
      name: 'synthetic_academic_paper.pdf (in-memory)',
      buffer: await createSyntheticTestPdfBuffer(),
    });
  }

  console.log(
    `\n=== Teste 2: Integridade PDF -> Markdown (.MD), Zero Links, Detecção de Fórmulas/Figuras e Recorte 1-Página (${pdfTargets.length} PDF(s)) ===\n`
  );

  for (const target of pdfTargets) {
    const result = await extractRawPdfWithDiagnostics(target.buffer);
    const d = result.diagnostics;
    const visualPages = d.visualPagesDetected ?? [];

    console.log(`Arquivo: ${target.name}`);
    console.log(
      `  Origem: ${result.markdownSource} | ` +
        `Páginas: ${d.extractedPages}/${d.pageCount} (chunks: ${result.pageMarkdowns.length}) | ` +
        `Cobertura: ${d.charCoveragePct}% | ` +
        `Títulos: ${d.headingCount ?? 0} | ` +
        `Links removidos: ${d.removedSpuriousLinksCount ?? 0} | ` +
        `Págs IA (fórmulas/figuras/tabelas): ${visualPages.length}/${d.pageCount} | ` +
        `Glifos quebrados: ${d.corruptedGlyphCount} (${d.corruptedGlyphPct}%) | ` +
        `Status: ${d.integrityStatus}`
    );

    assert.equal(result.markdownSource, 'local_library');
    assert.ok(result.rawMarkdown.length > 0 && result.rawMarkdownLength === result.rawMarkdown.length);
    assert.equal(result.pageMarkdowns.length, d.pageCount);
    assert.equal(d.extractedPages, d.pageCount);

    const remainingLinks =
      result.rawMarkdown.match(/(?<!!)\[[^\]]+\]\((?:https?:\/\/|mailto:|#)[^)]+\)/gi) || [];
    assert.equal(remainingLinks.length, 0);

    if (result.pageMarkdowns.length >= 2) {
      const spliced = [...result.pageMarkdowns];
      spliced[0] =
        '# Página 1 Refinada\n\n$$\\mathcal{L} = \\frac{1}{N}\\sum_{i=1}^N (y_i - \\hat{y}_i)^2$$';
      const reassembled = assemblePageMarkdowns(spliced);
      assert.ok(reassembled.includes('\\frac{1}{N}'));
    }

    const singleSlice = await slicePdfPages(target.buffer, [1]);
    assert.equal(singleSlice.pdfBuffer.subarray(0, 5).toString('latin1'), '%PDF-');
    const parsedSingle = await PDFDocument.load(singleSlice.pdfBuffer);
    assert.equal(parsedSingle.getPageCount(), 1);
  }

  console.log(
    '\nPASS: Todos os testes (zero links, guarda de título Página 1, LaTeX, alinhamento 1-a-1 e recorte 1-página) passaram!\n'
  );
}

runTests().catch((err) => {
  console.error('\nFAIL: Teste de integridade PDF -> Markdown (.MD) falhou:\n', err);
  process.exit(1);
});
