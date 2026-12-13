/**
 * Deterministic Markdown post-processor & validator for scientific PDFs
 * (applied to both local extraction and optional AI refinement output).
 *
 * Uses the already-installed `katex` parser to validate LaTeX formulas,
 * repairs common GFM table/math conflicts (such as unescaped `|` inside `$...$`
 * in table cells, missing separator rows, and mismatched column counts), and
 * enforces an anti-regression guard before accepting AI page replacements.
 */
import katex from 'katex';

export interface LatexValidationReport {
  markdown: string;
  totalFormulas: number;
  validFormulas: number;
  invalidFormulas: number;
  invalidSamples: string[];
}

export interface AiPageEvaluationResult {
  accepted: boolean;
  markdown: string;
  reason?: string;
  latexReport: LatexValidationReport;
}

function testKatexExpression(expr: string, displayMode: boolean): boolean {
  const clean = expr.trim();
  if (!clean) return false;
  try {
    katex.renderToString(clean, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Attempts conservative, deterministic repairs on a single LaTeX expression
 * that failed KaTeX parsing (unbalanced braces, unescaped `%`, `\mbox`).
 */
function tryRepairKatexExpression(expr: string, displayMode: boolean): { expr: string; valid: boolean } {
  let candidate = expr.trim();
  if (testKatexExpression(candidate, displayMode)) {
    return { expr: candidate, valid: true };
  }

  // 1. Escape bare unescaped `%` inside math
  candidate = candidate.replace(/(?<!\\)%/g, '\\%');
  if (testKatexExpression(candidate, displayMode)) {
    return { expr: candidate, valid: true };
  }

  // 2. Replace unsupported LaTeX text macros occasionally emitted by LLMs
  candidate = candidate.replace(/\\mbox\s*\{/g, '\\text{');
  if (testKatexExpression(candidate, displayMode)) {
    return { expr: candidate, valid: true };
  }

  // 3. Balance missing closing braces `{` -> `}` (only up to 3 missing braces)
  let openBraces = 0;
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') openBraces++;
    else if (ch === '}') openBraces--;
  }
  if (openBraces > 0 && openBraces <= 3) {
    const balanced = `${candidate}${'}'.repeat(openBraces)}`;
    if (testKatexExpression(balanced, displayMode)) {
      return { expr: balanced, valid: true };
    }
  }

  return { expr: expr.trim(), valid: false };
}

/**
 * Splits a Markdown document into segments outside and inside fenced code blocks
 * so math/table repairs never touch code examples.
 */
function mapOutsideCodeFences(markdown: string, transform: (chunk: string) => string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let inFence = false;
  let buffer: string[] = [];

  const flush = () => {
    if (buffer.length > 0) {
      out.push(transform(buffer.join('\n')));
      buffer = [];
    }
  };

  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      if (!inFence) {
        flush();
        inFence = true;
        out.push(line);
      } else {
        inFence = false;
        out.push(line);
      }
      continue;
    }
    if (inFence) {
      out.push(line);
    } else {
      buffer.push(line);
    }
  }
  flush();
  return out.join('\n');
}

/**
 * Inside Markdown table rows (`| ... |`), replaces unescaped `|` inside `$...$`
 * with `\mid` (and `\|` with `\Vert`) so GFM does not split formulas into broken columns.
 */
function fixPipesInsideMathInTables(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!/^\s*\|.*\|\s*$/.test(line)) return line;
      return line.replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g, (_full, inner: string) => {
        const fixedInner = inner
          .replace(/\\\|/g, '\\Vert ')
          .replace(/(?<!\\)\|/g, ' \\mid ');
        return `$${fixedInner.trim()}$`;
      });
    })
    .join('\n');
}

/**
 * Normalizes LaTeX delimiters to KaTeX/remark-math syntax, fixes common LLM formatting
 * quirks (`$ x $` spaces, multi-line `$$` without newlines, `|` inside math in tables),
 * and validates every formula with `katex.renderToString`.
 */
export function repairAndValidateLatex(markdown: string): LatexValidationReport {
  if (!markdown) {
    return { markdown: '', totalFormulas: 0, validFormulas: 0, invalidFormulas: 0, invalidSamples: [] };
  }

  let totalFormulas = 0;
  let validFormulas = 0;
  let invalidFormulas = 0;
  const invalidSamples: string[] = [];

  const processed = mapOutsideCodeFences(markdown, (chunk) => {
    // 1. Convert \[ ... \] and \( ... \) to $$...$$ and $...$
    let out = chunk
      .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
      .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);

    // 2. Fix pipes inside inline math on GFM table rows
    out = fixPipesInsideMathInTables(out);

    // 3. Validate & repair display math blocks ($$...$$) and ensure newline isolation for remark-math
    out = out.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (_m, inner: string) => {
      totalFormulas++;
      const res = tryRepairKatexExpression(inner, true);
      if (res.valid) {
        validFormulas++;
      } else {
        invalidFormulas++;
        if (invalidSamples.length < 5) invalidSamples.push(inner.trim().slice(0, 80));
      }
      return `\n$$\n${res.expr}\n$$\n`;
    });

    // 4. Trim illegal spaces inside inline math ($ expr $ -> $expr$) & validate with KaTeX
    // Avoid currency false positives like "$10 and $20" by requiring non-numeric-currency pattern
    out = out.replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g, (full, inner: string) => {
      const trimmed = inner.trim();
      if (!trimmed) return full;
      // Skip likely currency spans (e.g. "$10 and $20" -> inner = "10 and ")
      if (/^\d[\d.,]*\s+(?:and|or|to|e|ou|a|por|per)\s*$/i.test(inner)) {
        return full;
      }
      // If inner looks like plain prose with spaces and no math tokens, leave untouched
      const hasMathSignal =
        /[\\^_=<>+\-*/{}()[\]∑∫∏√α-ωΑ-Ω]/.test(trimmed) || /^[a-zA-Z]$/.test(trimmed);
      if (!hasMathSignal && /\s/.test(trimmed)) {
        return full;
      }

      totalFormulas++;
      const res = tryRepairKatexExpression(trimmed, false);
      if (res.valid) {
        validFormulas++;
        return `$${res.expr}$`;
      }
      invalidFormulas++;
      if (invalidSamples.length < 5) invalidSamples.push(trimmed.slice(0, 80));
      return `$${trimmed}$`;
    });

    return out.replace(/\n{3,}/g, '\n\n');
  });

  return {
    markdown: processed.trim(),
    totalFormulas,
    validFormulas,
    invalidFormulas,
    invalidSamples,
  };
}

/**
 * Splits a single GFM table row into cells without splitting on `\|` or `|` inside `$...$`.
 */
function splitTableCells(line: string): string[] {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let inMath = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) {
      current += ch + body[i + 1];
      i++;
      continue;
    }
    if (ch === '$') {
      inMath = !inMath;
      current += ch;
      continue;
    }
    if (ch === '|' && !inMath) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isGfmSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function formatTableRow(cells: string[]): string {
  return `| ${cells.map((c) => c.replace(/\r?\n/g, ' ').trim()).join(' | ')} |`;
}

/**
 * Repairs GFM tables: inserts missing separator rows, normalizes cell counts per row
 * to match the header width, and ensures blank lines around table blocks.
 */
export function repairMarkdownTables(markdown: string): string {
  if (!markdown) return '';

  return mapOutsideCodeFences(markdown, (chunk) => {
    const lines = chunk.split('\n');
    const out: string[] = [];
    let i = 0;

    while (i < lines.length) {
      const isTableLine = (l: string) => /^\s*\|.+\|\s*$/.test(l);
      if (!isTableLine(lines[i])) {
        out.push(lines[i]);
        i++;
        continue;
      }

      const block: string[] = [];
      while (i < lines.length && isTableLine(lines[i])) {
        block.push(lines[i]);
        i++;
      }

      if (block.length < 2) {
        out.push(...block);
        continue;
      }

      const parsedRows = block.map(splitTableCells);
      const colCount = Math.max(2, parsedRows[0].length);
      const normalizeRow = (cells: string[]): string[] => {
        if (cells.length === colCount) return cells;
        if (cells.length < colCount) {
          return [...cells, ...Array(colCount - cells.length).fill('')];
        }
        return [
          ...cells.slice(0, colCount - 1),
          cells.slice(colCount - 1).filter(Boolean).join(' / '),
        ];
      };

      const fixedBlock: string[] = [];
      fixedBlock.push(formatTableRow(normalizeRow(parsedRows[0])));

      const hasSeparator = parsedRows.length >= 2 && isGfmSeparatorRow(parsedRows[1]);
      if (hasSeparator) {
        const sep = normalizeRow(parsedRows[1]).map((c) => (/^:?-{2,}:?$/.test(c) ? c : '---'));
        fixedBlock.push(formatTableRow(sep));
        for (let r = 2; r < parsedRows.length; r++) {
          fixedBlock.push(formatTableRow(normalizeRow(parsedRows[r])));
        }
      } else {
        fixedBlock.push(formatTableRow(Array(colCount).fill('---')));
        for (let r = 1; r < parsedRows.length; r++) {
          fixedBlock.push(formatTableRow(normalizeRow(parsedRows[r])));
        }
      }

      if (out.length > 0 && out[out.length - 1].trim() !== '') {
        out.push('');
      }
      out.push(...fixedBlock);
      if (i < lines.length && lines[i].trim() !== '') {
        out.push('');
      }
    }

    return out.join('\n').replace(/\n{3,}/g, '\n\n');
  });
}

/**
 * Applies full deterministic post-processing (GFM tables + KaTeX LaTeX validation/repair).
 */
export function postProcessScientificMarkdown(markdown: string): LatexValidationReport {
  const latexFirst = repairAndValidateLatex(markdown);
  const tablesFixed = repairMarkdownTables(latexFirst.markdown);
  // Re-validate LaTeX on the table-repaired output so counts are exact
  return repairAndValidateLatex(tablesFixed);
}

/**
 * Anti-regression guard for optional AI page refinement:
 * rejects refusals, severe text truncation (>45% loss on readable local pages),
 * or responses that introduce MORE broken KaTeX formulas than the local draft had.
 */
export function evaluateAiPageReplacement(input: {
  localPageMd: string;
  rawAiPageMd: string;
  localCorruptedPct?: number;
}): AiPageEvaluationResult {
  const cleanAi = (input.rawAiPageMd || '').trim();
  const emptyReport: LatexValidationReport = {
    markdown: cleanAi,
    totalFormulas: 0,
    validFormulas: 0,
    invalidFormulas: 0,
    invalidSamples: [],
  };

  if (cleanAi.length < 10) {
    return { accepted: false, markdown: input.localPageMd, reason: 'conteúdo vazio retornado pela IA', latexReport: emptyReport };
  }

  const head = cleanAi.slice(0, 260).toLowerCase();
  if (
    /^(?:i['’]?m sorry|i cannot|i can['’]?t|sorry,?\s+i|as an ai|não consigo ler|não é possível ler|desculpe,?\s+não)/.test(
      head
    ) &&
    cleanAi.length < 500
  ) {
    return { accepted: false, markdown: input.localPageMd, reason: 'recusa do modelo ao ler o PDF', latexReport: emptyReport };
  }

  const displayDelims = cleanAi.match(/(?<!\\)\$\$/g) || [];
  if (displayDelims.length % 2 !== 0) {
    return {
      accepted: false,
      markdown: input.localPageMd,
      reason: 'delimitadores LaTeX $$ desbalanceados',
      latexReport: emptyReport,
    };
  }

  const localReport = postProcessScientificMarkdown(input.localPageMd || '');
  const aiReport = postProcessScientificMarkdown(cleanAi);

  const localNonWs = (input.localPageMd || '').replace(/\s+/g, '').length;
  const aiNonWs = aiReport.markdown.replace(/\s+/g, '').length;
  const localWasCorrupted = (input.localCorruptedPct ?? 0) >= 1.5;

  if (!localWasCorrupted && localNonWs >= 200 && aiNonWs < Math.floor(localNonWs * 0.55)) {
    return {
      accepted: false,
      markdown: input.localPageMd,
      reason: `IA cortou ou resumiu a página (${aiNonWs} vs ${localNonWs} chars locais)`,
      latexReport: aiReport,
    };
  }

  if (aiReport.invalidFormulas > localReport.invalidFormulas && aiReport.invalidFormulas >= 2) {
    return {
      accepted: false,
      markdown: input.localPageMd,
      reason: `IA introduziu ${aiReport.invalidFormulas} fórmula(s) LaTeX inválida(s) no KaTeX`,
      latexReport: aiReport,
    };
  }

  return {
    accepted: true,
    markdown: aiReport.markdown,
    latexReport: aiReport,
  };
}
