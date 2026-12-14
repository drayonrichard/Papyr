/**
 * Gridless table reconstruction for the native (Node.js) PDF engine.
 *
 * `@pdf2md/core` only recognises a table when every row has the same number of text items, so tables with
 * multi-line cells, cells made of several items ("OS" + "LM") or empty cells come out as plain lines.
 * This module finds the columns from the vertical white gutters of the page (x projection) instead, rebuilds
 * the rows, and swaps the matching plain lines of the page Markdown for a GitHub-Flavored Markdown table.
 *
 * Safety property: it only REFORMATS words that are already in the page Markdown. A table is injected only when
 * the block it replaces contains (almost) exactly the table's words, so no text is ever lost or invented.
 */

export interface NativeTextItem {
  str: string;
  /** Left edge in PDF points. */
  x: number;
  /** Baseline measured from the TOP of the page (viewport.height - transform[5]). */
  y: number;
  width: number;
  height: number;
  /** Internal pdf.js font key, used to skip math fonts. */
  fontKey?: string;
}

export interface RebuiltTable {
  rows: string[][];
  columns: number;
  yTop: number;
  yBottom: number;
}

export interface DetectOptions {
  /** Font keys that belong to math fonts: regions dominated by them are formulas, not tables. */
  mathFontKeys?: ReadonlySet<string>;
  /** Receives the reason why a candidate region was NOT turned into a table (diagnostics and tests). */
  onReject?: (reason: string, detail: { yTop: number; rows?: number; columns?: number }) => void;
}

interface Line {
  y: number;
  items: NativeTextItem[];
  segments: Segment[];
}

interface Segment {
  x0: number;
  x1: number;
  text: string;
  mathItems: number;
  itemCount: number;
}

const GUTTER_FACTOR = 0.9;
/** A gutter that no text crosses may be narrower: real columns are often only ~0.7em apart. */
const STRICT_GUTTER_FACTOR = 0.55;
const MIN_COLUMNS = 3;
const MAX_COLUMNS = 14;
const MIN_SEED_LINES = 3;
const MAX_CELL_CHARS_AVG = 120;
const MAX_CELL_CHARS = 220;
const MIN_FILL_RATIO = 0.45;
/** Tables with fewer rows than this are only accepted when a "Table N" caption sits next to them. */
const MIN_ROWS_WITHOUT_CAPTION = 6;
const MIN_ROWS = 4;
const MIN_HEADER_FILL = 0.75;
/** Share of a Markdown line's words that must belong to the table for the line to be part of it. */
const TABLE_LINE_PURITY = 0.9;
/**
 * Only an INCOMPLETE header is worth retrying from the next line (a stray multi-column line above the real header).
 * A long or cited first row means the table continues from another page: retrying would promote a data row to header.
 */
const HEADER_REJECTIONS = new Set(['cabecalho incompleto']);
const CAPTION_RE = /^\s*(table|tabela|tabla|tableau)\s+([0-9]+|[ivxlc]+|[a-z]\d*)\b/i;
const CAPTION_DISTANCE_ABOVE = 110;
const CAPTION_DISTANCE_BELOW = 70;
const LOWER_START = /^\p{Ll}/u;
const CONTINUATION_END = /[,;:(\-–—]$|\b(and|or|of|the|to|with|for|in|on|a|an|e|de|da|do|em|para|com|ou|que)$/i;
const CITATION_GROUP_RE = /\[\d+(?:\s*[,–-]\s*\d+)*\]/g;
const MAX_HEADER_CELL_CHARS = 60;
const BULLET_ONLY = /^[•·▪■◦●○‣∙*\-–—]$/;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function groupIntoLines(items: NativeTextItem[], fontHeight: number): Line[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Line[] = [];
  const tol = Math.max(1.2, fontHeight * 0.45);
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(item.y - last.y) <= tol) {
      last.items.push(item);
      last.y = (last.y * (last.items.length - 1) + item.y) / last.items.length;
    } else {
      lines.push({ y: item.y, items: [item], segments: [] });
    }
  }
  return lines;
}

function buildSegments(line: Line, gutterMin: number, mathFontKeys?: ReadonlySet<string>): void {
  const items = [...line.items].sort((a, b) => a.x - b.x);
  const segments: Segment[] = [];
  for (const item of items) {
    const x1 = item.x + item.width;
    const isMath = Boolean(item.fontKey && mathFontKeys?.has(item.fontKey));
    const last = segments[segments.length - 1];
    if (last && item.x - last.x1 < gutterMin) {
      const needsSpace = !/\s$/.test(last.text) && !/^\s/.test(item.str);
      last.text += (needsSpace && item.x - last.x1 > 0.5 ? ' ' : '') + item.str;
      last.x1 = Math.max(last.x1, x1);
      last.itemCount += 1;
      if (isMath) last.mathItems += 1;
    } else {
      segments.push({ x0: item.x, x1, text: item.str, mathItems: isMath ? 1 : 0, itemCount: 1 });
    }
  }
  for (const seg of segments) seg.text = seg.text.replace(/\s+/g, ' ').trim();
  line.segments = segments.filter((s) => s.text.length > 0);
}

interface Column {
  x0: number;
  x1: number;
}

/**
 * Columns = the x ranges left after removing the gutters. Coverage is measured on the individual text items
 * (not on merged segments) so that a narrow real gutter is not hidden by a row such as "P10 Academia".
 *  - tolerant gutter: at most a few lines cross it (spanning headers), and it must be wide (>= 0.9em);
 *  - strict gutter: nothing crosses it, so it may be narrower (>= 0.55em).
 */
function findColumns(lines: Line[], fontHeight: number): Column[] {
  const intervals = lines.flatMap((l) => l.items.map((it) => ({ x0: it.x, x1: it.x + it.width, line: l })));
  if (intervals.length === 0) return [];
  const minX = Math.min(...intervals.map((s) => s.x0));
  const maxX = Math.max(...intervals.map((s) => s.x1));
  const bounds = Array.from(new Set([minX, maxX, ...intervals.flatMap((s) => [s.x0, s.x1])])).sort((a, b) => a - b);
  const tolerance = Math.floor(lines.length * 0.08);

  const coverage: number[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const mid = (bounds[i] + bounds[i + 1]) / 2;
    const crossing = new Set<Line>();
    for (const it of intervals) if (it.x0 <= mid && it.x1 >= mid) crossing.add(it.line);
    coverage.push(crossing.size);
  }

  const rangesWhere = (ok: (cover: number) => boolean, minWidth: number): Column[] => {
    const out: Column[] = [];
    let start: number | null = null;
    for (let i = 0; i <= coverage.length; i++) {
      const good = i < coverage.length && ok(coverage[i]);
      if (good && start === null) start = bounds[i];
      if (!good && start !== null) {
        const end = bounds[i];
        if (end - start >= minWidth && start > minX && end <= maxX) out.push({ x0: start, x1: end });
        start = null;
      }
    }
    return out;
  };

  const merged: Column[] = [];
  const all = [
    ...rangesWhere((c) => c <= tolerance, fontHeight * GUTTER_FACTOR),
    ...rangesWhere((c) => c === 0, fontHeight * STRICT_GUTTER_FACTOR),
  ].sort((a, b) => a.x0 - b.x0);
  for (const g of all) {
    const prev = merged[merged.length - 1];
    if (prev && g.x0 <= prev.x1 + 0.01) prev.x1 = Math.max(prev.x1, g.x1);
    else merged.push({ ...g });
  }

  const columns: Column[] = [];
  let cursor = minX;
  for (const g of merged) {
    if (g.x0 > cursor) columns.push({ x0: cursor, x1: g.x0 });
    cursor = g.x1;
  }
  if (cursor < maxX) columns.push({ x0: cursor, x1: maxX });
  return columns;
}

function assignColumn(seg: { x0: number; x1: number }, columns: Column[]): number {
  let best = 0;
  let bestOverlap = -1;
  for (let i = 0; i < columns.length; i++) {
    const overlap = Math.min(seg.x1, columns[i].x1) - Math.max(seg.x0, columns[i].x0);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    }
  }
  if (bestOverlap > 0) return best;
  // Segment sits entirely inside a gutter: pick the closest column.
  let nearest = 0;
  let nearestDist = Infinity;
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i];
    const dist = seg.x1 < c.x0 ? c.x0 - seg.x1 : seg.x0 - c.x1;
    if (dist < nearestDist) {
      nearestDist = dist;
      nearest = i;
    }
  }
  return nearest;
}

function lineToCells(line: Line, columns: Column[]): string[] {
  const cells: string[] = Array.from({ length: columns.length }, () => '');
  const lastX1: number[] = Array.from({ length: columns.length }, () => -Infinity);
  for (const item of [...line.items].sort((x, y) => x.x - y.x)) {
    const text = item.str.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const idx = assignColumn({ x0: item.x, x1: item.x + item.width }, columns);
    const tight = item.x - lastX1[idx] < 0.5;
    cells[idx] = cells[idx] ? `${cells[idx]}${tight ? '' : ' '}${text}` : text;
    lastX1[idx] = item.x + item.width;
  }
  return cells;
}

/** How many filled cells look like the continuation of the cell above (lowercase start, or the cell above ends open). */
function continuationCues(cells: string[], previous: string[] | undefined): number {
  let cues = 0;
  for (let c = 0; c < cells.length; c++) {
    if (!cells[c]) continue;
    if (LOWER_START.test(cells[c])) cues += 1;
    else if (previous && previous[c] && CONTINUATION_END.test(previous[c])) cues += 1;
  }
  return cues;
}

interface BuiltRows {
  rows: string[][];
  maxLinesInRow: number;
}

function buildRows(lines: Line[], columns: Column[], useCues: boolean): BuiltRows {
  const cols = columns.length;
  const allCells = lines.map((line) => lineToCells(line, columns));
  const startThreshold = Math.ceil(cols / 2);
  const firstColFill = allCells.filter((c) => c[0].length > 0).length / Math.max(1, allCells.length);
  const rows: string[][] = [];
  const linesInRow: number[] = [];
  for (const cells of allCells) {
    const nonEmpty = cells.filter((c) => c.length > 0).length;
    const previous = rows[rows.length - 1];
    const firstCellEmptyIsContinuation = firstColFill >= 0.6 && cells[0].length === 0;
    const countStart = nonEmpty >= 2 && (cells[0].length > 0 || (!firstCellEmptyIsContinuation && nonEmpty >= startThreshold));
    const cueContinuation =
      useCues && previous !== undefined && nonEmpty >= 1 && continuationCues(cells, previous) >= Math.ceil(nonEmpty / 2);
    if (previous && (!countStart || cueContinuation)) {
      for (let c = 0; c < cols; c++) {
        if (cells[c]) previous[c] = previous[c] ? `${previous[c]} ${cells[c]}` : cells[c];
      }
      linesInRow[linesInRow.length - 1] += 1;
    } else {
      rows.push([...cells]);
      linesInRow.push(1);
    }
  }
  return { rows, maxLinesInRow: Math.max(1, ...linesInRow) };
}

/** Is there a "Table N" caption right above or below the region? Strong evidence of a real table. */
function hasNearbyCaption(pageLines: Line[], yTop: number, yBottom: number): boolean {
  for (const line of pageLines) {
    const text = [...line.items].sort((a, b) => a.x - b.x).map((it) => it.str).join(' ');
    if (!CAPTION_RE.test(text)) continue;
    if (line.y <= yTop && yTop - line.y <= CAPTION_DISTANCE_ABOVE) return true;
    if (line.y >= yBottom && line.y - yBottom <= CAPTION_DISTANCE_BELOW) return true;
  }
  return false;
}

function evaluateRegion(
  lines: Line[],
  seedCount: number,
  fontHeight: number,
  pageLines: Line[],
  options: DetectOptions
): RebuiltTable | null {
  const mathFontKeys = options.mathFontKeys;
  const y0 = Math.min(...lines.map((l) => l.y));
  const no = (reason: string, rows?: number, columns?: number): null => {
    options.onReject?.(reason, { yTop: y0, rows, columns });
    return null;
  };
  const columns = findColumns(lines, fontHeight);
  if (columns.length < MIN_COLUMNS || columns.length > MAX_COLUMNS) return no('colunas fora do intervalo', undefined, columns.length);

  const segments = lines.flatMap((l) => l.segments);
  const items = segments.reduce((n, s) => n + s.itemCount, 0);
  const mathItems = segments.reduce((n, s) => n + s.mathItems, 0);
  if (mathFontKeys && items > 0 && mathItems / items >= 0.25) return no('regiao dominada por fonte matematica');

  // The "continues the cell above" cues glue wrapped lines together, but would also glue every row of a table whose
  // cells are naturally lowercase. When they collapse the table, build it again without them.
  const collapsed = (r: BuiltRows) => r.rows.length < MIN_ROWS || r.maxLinesInRow > 6;
  let built = buildRows(lines, columns, true);
  if (collapsed(built)) built = buildRows(lines, columns, false);
  const { rows, maxLinesInRow } = built;
  if (rows.length < MIN_ROWS || seedCount < MIN_SEED_LINES) return no('poucas linhas', rows.length, columns.length);
  if (maxLinesInRow > 6) return no('registros colados numa linha', rows.length, columns.length); // many records glued into one row: the structure was not understood

  const cells = rows.flat();
  const filled = cells.filter((c) => c.length > 0);
  if (filled.length / cells.length < MIN_FILL_RATIO) return no('tabela muito vazia', rows.length, columns.length);
  const avgLen = filled.reduce((n, c) => n + c.length, 0) / Math.max(1, filled.length);
  if (avgLen > MAX_CELL_CHARS_AVG) return no('celulas medias longas demais (prosa)', rows.length, columns.length);
  if (filled.some((c) => c.length > MAX_CELL_CHARS)) return no('celula gigante', rows.length, columns.length);

  // The header row must be (almost) complete: diagrams and bullet layouts leave holes in it.
  const headerFill = rows[0].filter((c) => c.length > 0).length / columns.length;
  if (headerFill < MIN_HEADER_FILL) return no('cabecalho incompleto', rows.length, columns.length);
  // A header is made of short labels. A long or cited first row means the table continues from a previous page.
  if (rows[0].some((c) => c.length > MAX_HEADER_CELL_CHARS || (c.match(CITATION_GROUP_RE)?.length ?? 0) > 0)) return no('primeira linha nao e cabecalho', rows.length, columns.length);
  // Two bracketed citations in one cell: several records were glued into a single row.
  if (filled.some((c) => (c.match(CITATION_GROUP_RE)?.length ?? 0) >= 2)) return no('duas citacoes na mesma celula', rows.length, columns.length);

  for (let c = 0; c < columns.length; c++) {
    const colCells = rows.map((r) => r[c]).filter((v) => v.length > 0);
    // Every column must carry data in at least two rows, otherwise it is just a stray label.
    if (colCells.length < 2) return no('coluna com menos de 2 valores', rows.length, columns.length);
    // A column made of bullets (•) is a bulleted layout, not tabular data.
    if (colCells.filter((v) => BULLET_ONLY.test(v)).length / colCells.length >= 0.6) return no('coluna de marcadores', rows.length, columns.length);
  }

  const ys = lines.map((l) => l.y);
  const yTop = Math.min(...ys) - fontHeight;
  const yBottom = Math.max(...ys) + fontHeight * 0.4;
  if (rows.length < MIN_ROWS_WITHOUT_CAPTION && !hasNearbyCaption(pageLines, yTop, yBottom)) return no('tabela pequena sem legenda', rows.length, columns.length);

  return { rows, columns: columns.length, yTop, yBottom };
}

/** Finds gridless tables on one page. Pure function: only needs the positioned text items. */
export function detectGridlessTables(rawItems: NativeTextItem[], options: DetectOptions = {}): RebuiltTable[] {
  const items = rawItems.filter(
    (it) => typeof it.str === 'string' && it.str.trim().length > 0 && Number.isFinite(it.x) && Number.isFinite(it.y)
  );
  if (items.length < 9) return [];

  const fontHeight = median(items.map((it) => it.height).filter((h) => h > 0)) || 10;
  const gutterMin = fontHeight * GUTTER_FACTOR;
  const lines = groupIntoLines(items, fontHeight);
  for (const line of lines) buildSegments(line, gutterMin, options.mathFontKeys);

  const maxSeedGap = fontHeight * 4;
  const tables: RebuiltTable[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].segments.length < MIN_COLUMNS) {
      i += 1;
      continue;
    }
    // Grow a region over consecutive multi-segment lines, tolerating a few wrapped-cell lines in between.
    let last = i;
    let seeds = 1;
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j];
      const gap = line.y - lines[last].y;
      if (gap > maxSeedGap) break;
      if (line.segments.length >= MIN_COLUMNS) {
        last = j;
        seeds += 1;
      } else {
        const chars = line.segments.reduce((n, s) => n + s.text.length, 0);
        const prose = line.segments.length === 1 && chars > 60;
        if (prose) break;
      }
      j += 1;
    }
    const region = lines.slice(i, last + 1);
    let rejection = '';
    const table =
      seeds >= MIN_SEED_LINES
        ? evaluateRegion(region, seeds, fontHeight, lines, {
            ...options,
            onReject: (reason, detail) => {
              rejection = reason;
              options.onReject?.(reason, detail);
            },
          })
        : null;
    if (table) {
      tables.push(table);
      i = last + 1;
    } else if (HEADER_REJECTIONS.has(rejection)) {
      // A stray multi-column line above the real header (running header, caption) spoils the first row:
      // try again starting one line further down.
      i += 1;
    } else {
      // Retrying inside a rejected region would only produce partial tables, so the whole region is skipped.
      i = last + 1;
    }
  }
  return tables;
}

// ---------------------------------------------------------------------------------------------
// Markdown side
// ---------------------------------------------------------------------------------------------

export function tableRowsToGfm(rows: string[][]): string {
  const cols = Math.max(...rows.map((r) => r.length));
  const clean = (cell: string) =>
    cell
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\s+/g, ' ')
      .trim();
  const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, c) => clean(r[c] ?? '')).join(' | ')} |`;
  const separator = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  const [header, ...body] = rows;
  return [line(header), separator, ...body.map(line)].join('\n');
}

function normalizeTokens(text: string, joinHyphens = false): string[] {
  const source = joinHyphens ? text.replace(/(\p{L})-\s+(\p{Ll})/gu, '$1$2') : text;
  return source
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

function countTokens(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

function isGfmRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line);
}

/**
 * Replaces, inside one page of Markdown, the plain lines that spell out `table` by a GFM table.
 * Returns null (page untouched) unless the replaced block holds essentially the same words as the table.
 */
export function replaceBlockWithTable(
  pageMarkdown: string,
  table: RebuiltTable
): { markdown: string } | null {
  const tableText = table.rows.flat().join(' ');
  const tableTokens = normalizeTokens(tableText, true);
  if (tableTokens.length < 6) return null;
  const tableCounts = countTokens(tableTokens);
  // Both the joined ("engineering") and the split ("engi", "neering") forms count as belonging to the table.
  const tableSet = new Set([...tableTokens, ...normalizeTokens(tableText, false)]);

  const lines = pageMarkdown.split('\n');
  const lineTokens = lines.map((l) => normalizeTokens(l));

  // Best contiguous run of lines made (almost) only of table words. A line counts only when at least 90% of its
  // words belong to the table: prose that merely mentions the same terms must not be swallowed with the table.
  let bestScore = 0;
  let bestStart = -1;
  let bestEnd = -1;
  let runScore = 0;
  let runStart = 0;
  for (let k = 0; k < lines.length; k++) {
    const toks = lineTokens[k];
    let score = 0;
    if (toks.length > 0) {
      const hits = toks.filter((t) => tableSet.has(t)).length;
      score = hits / toks.length >= TABLE_LINE_PURITY ? toks.length : -toks.length * 1.5;
    }
    if (runScore <= 0) {
      runScore = score;
      runStart = k;
    } else {
      runScore += score;
    }
    if (runScore > bestScore) {
      bestScore = runScore;
      bestStart = runStart;
      bestEnd = k;
    }
  }
  if (bestStart < 0) return null;

  while (bestStart <= bestEnd && lineTokens[bestStart].length === 0) bestStart += 1;
  while (bestEnd >= bestStart && lineTokens[bestEnd].length === 0) bestEnd -= 1;
  if (bestEnd < bestStart) return null;

  const span = lines.slice(bestStart, bestEnd + 1);
  const nonBlank = span.filter((l) => l.trim().length > 0);
  if (nonBlank.length > 0 && nonBlank.every(isGfmRow)) return null; // already a proper table

  const spanTokens = normalizeTokens(span.join('\n'), true);
  const spanCounts = countTokens(spanTokens);
  let matched = 0;
  for (const [token, count] of tableCounts) matched += Math.min(count, spanCounts.get(token) ?? 0);
  const coverage = matched / tableTokens.length;
  const extra = spanTokens.length - matched;
  if (coverage < 0.92 || extra > Math.max(2, Math.floor(tableTokens.length * 0.06))) return null;

  const gfm = tableRowsToGfm(table.rows).split('\n');
  const before = lines.slice(0, bestStart);
  const after = lines.slice(bestEnd + 1);
  const merged = [...before, '', ...gfm, '', ...after].join('\n').replace(/\n{3,}/g, '\n\n');
  return { markdown: merged };
}

/** Rebuilds every gridless table of a page inside its Markdown. Returns the number of tables injected. */
export function injectGridlessTables(
  pageMarkdown: string,
  items: NativeTextItem[],
  options: DetectOptions = {}
): { markdown: string; injected: number } {
  let markdown = pageMarkdown;
  let injected = 0;
  for (const table of detectGridlessTables(items, options)) {
    const result = replaceBlockWithTable(markdown, table);
    if (result) {
      markdown = result.markdown;
      injected += 1;
    }
  }
  return { markdown, injected };
}
