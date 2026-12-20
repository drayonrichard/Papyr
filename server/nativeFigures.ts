/**
 * Native 0-token PDF figure detector & vector-diagram box reconstructor.
 *
 * Solves two problems in scientific PDF -> Markdown conversion:
 *  1. Figures and charts disappear completely in pure text extraction. We locate each
 *     `Fig. N.` / `Figure N:` caption (scoped to its column on 2-column IEEE/ACM pages),
 *     compute the normalized PDF crop bbox `[x0, y0, x1, y1]`, and emit a lightweight
 *     Markdown image anchor `![caption](#papyr-figure:page=P&bbox=x0,y0,x1,y1)` that
 *     `MarkdownReader.tsx` renders on demand directly from the local `pdfBlob` at 2x HiDPI.
 *  2. Vector diagrams with side-by-side text boxes (e.g. TikZ PRISMA 2020 flowcharts) get
 *     scrambled line-by-line across boxes by `@pdf2md/core`. When PDF vector rectangles
 *     (`constructPath`) enclose text inside the figure region, we cluster text box-by-box
 *     (top-to-bottom, left-to-right) into a clean structured Markdown blockquote below the
 *     figure image so all diagram metrics (`n = 412`, `n = 13`) remain intact and searchable.
 */
import {
  detectPageColumnLayout,
  type NativeTextItem,
  type NativeVectorRect,
  type RebuiltTable,
} from './nativeTables.ts';

export interface DetectedFigure {
  figureLabel: string;
  caption: string;
  pageNumber: number;
  /** Normalized [x0, y0, x1, y1] in 0..1 coordinates (top-down). */
  bbox: [number, number, number, number];
  /** Raw PDF point coordinates for exclusion by other passes. */
  yTop: number;
  yBottom: number;
  xLeft: number;
  xRight: number;
  /** Ordered text per enclosing vector box (when diagram has structured vector boxes). */
  boxTexts: string[];
  /** All raw text items belonging to the diagram (above caption). */
  figureText: string;
}

const FIG_CAPTION_RE = /^\s*(Fig(?:ure|\.)|Figura)\s+(\d+|[IVXLCDM]+)\s*[:.—-]\s*(.+)$/i;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function fmtCoord(n: number): string {
  return clamp01(n).toFixed(4);
}

interface TextLine {
  y: number;
  x0: number;
  x1: number;
  text: string;
  items: NativeTextItem[];
}

function groupZoneLines(items: NativeTextItem[], fontHeight = 9.5): TextLine[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextLine[] = [];
  const tol = Math.max(1.5, fontHeight * 0.45);
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.y - last.y) <= tol) {
      last.items.push(it);
      last.y = (last.y * (last.items.length - 1) + it.y) / last.items.length;
    } else {
      lines.push({ y: it.y, x0: it.x, x1: it.x + it.width, text: '', items: [it] });
    }
  }
  for (const l of lines) {
    const ordered = [...l.items].sort((a, b) => a.x - b.x);
    l.x0 = ordered[0].x;
    l.x1 = Math.max(...ordered.map((it) => it.x + it.width));
    let txt = '';
    let prevX1 = -Infinity;
    for (const it of ordered) {
      const s = it.str.replace(/\s+/g, ' ').trim();
      if (!s) continue;
      const tight = it.x - prevX1 < 0.8;
      txt = txt ? `${txt}${tight ? '' : ' '}${s}` : s;
      prevX1 = it.x + it.width;
    }
    l.text = txt.trim();
  }
  return lines.filter((l) => l.text.length > 0);
}

function rectArea(r: NativeVectorRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function clusterItemsByVectorBoxes(
  items: NativeTextItem[],
  boxes: NativeVectorRect[]
): string[] {
  if (boxes.length < 2 || items.length === 0) return [];

  // Deduplicate near-identical overlapping rectangles (e.g. stroke + fill of the same TikZ node)
  const uniqueBoxes: NativeVectorRect[] = [];
  for (const b of boxes) {
    if (b.width < 24 || b.height < 10) continue;
    const dup = uniqueBoxes.some(
      (u) =>
        Math.abs(u.x - b.x) <= 4 &&
        Math.abs(u.y - b.y) <= 4 &&
        Math.abs(u.width - b.width) <= 6 &&
        Math.abs(u.height - b.height) <= 6
    );
    if (!dup) uniqueBoxes.push(b);
  }
  if (uniqueBoxes.length < 2) return [];

  const assigned = new Map<number, NativeTextItem[]>();
  for (const it of items) {
    const cx = it.x + it.width / 2;
    const cy = it.y - (it.height || 8) * 0.35;
    let bestIdx = -1;
    let bestArea = Infinity;
    for (let i = 0; i < uniqueBoxes.length; i++) {
      const b = uniqueBoxes[i];
      if (cx >= b.x - 3 && cx <= b.x + b.width + 3 && cy >= b.y - 3 && cy <= b.y + b.height + 3) {
        const area = rectArea(b);
        if (area < bestArea) {
          bestArea = area;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) {
      const list = assigned.get(bestIdx) ?? [];
      list.push(it);
      assigned.set(bestIdx, list);
    }
  }

  const populated = Array.from(assigned.entries())
    .map(([idx, boxItems]) => ({
      box: uniqueBoxes[idx],
      lines: groupZoneLines(boxItems, 8.5),
    }))
    .filter((entry) => entry.lines.length > 0);

  if (populated.length < 2) return [];

  // Sort boxes top-to-bottom (grouping boxes whose top edges sit in the same horizontal band), then left-to-right
  populated.sort((a, b) => {
    const sameRow = Math.abs(a.box.y - b.box.y) <= 18;
    return sameRow ? a.box.x - b.box.x : a.box.y - b.box.y;
  });

  return populated.map(({ lines }) => {
    if (lines.length === 1) return lines[0].text;
    const [head, ...rest] = lines;
    const body = rest
      .map((l) => l.text)
      .join(' · ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return body ? `**${head.text}:** ${body}` : head.text;
  });
}

function normalizeWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

/**
 * Detects figures anchored by `Fig. N.` captions on a page (scoped to single column on 2-column pages).
 */
export function detectPageFigures(input: {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  items: NativeTextItem[];
  vectorRects?: NativeVectorRect[];
  imageRects?: NativeVectorRect[];
  tables?: RebuiltTable[];
}): DetectedFigure[] {
  const { pageNumber, pageWidth, pageHeight, items, tables = [] } = input;
  const vectorBoxes = (input.vectorRects || []).filter((r) => !r.isHorizontalRule && r.width >= 24 && r.height >= 10);
  const imageBoxes = (input.imageRects || []).filter((r) => r.width >= 24 && r.height >= 16);
  if (items.length === 0 || (vectorBoxes.length === 0 && imageBoxes.length === 0)) return [];

  const layout = detectPageColumnLayout(items, pageWidth);
  const zones: Array<{ xMin: number; xMax: number; zoneItems: NativeTextItem[] }> = layout.isTwoColumn
    ? [
        {
          xMin: 0,
          xMax: layout.splitX + 4,
          zoneItems: items.filter((it) => it.x + it.width <= layout.splitX + 6),
        },
        {
          xMin: layout.splitX - 4,
          xMax: pageWidth,
          zoneItems: items.filter((it) => it.x >= layout.splitX - 6),
        },
        {
          xMin: 0,
          xMax: pageWidth,
          zoneItems: items,
        },
      ]
    : [{ xMin: 0, xMax: pageWidth, zoneItems: items }];

  const detected: DetectedFigure[] = [];
  const seenLabels = new Set<string>();

  for (const zone of zones) {
    const lines = groupZoneLines(zone.zoneItems);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const m = line.text.match(FIG_CAPTION_RE);
      if (!m) continue;
      const figKey = `${m[1].toLowerCase().slice(0, 3)}-${m[2].toLowerCase()}`;
      if (seenLabels.has(figKey)) continue;

      // On 2-column full-width scan, skip captions that already fit cleanly inside one column
      if (layout.isTwoColumn && zone.xMin === 0 && zone.xMax === pageWidth) {
        const fitsLeft = line.x1 <= layout.splitX + 6;
        const fitsRight = line.x0 >= layout.splitX - 6;
        if (fitsLeft || fitsRight) continue;
      }

      // Gather wrapped 2nd caption line if immediately below
      let captionText = line.text;
      let captionBottomY = line.y + 4;
      if (
        idx + 1 < lines.length &&
        lines[idx + 1].y - line.y <= 14 &&
        !FIG_CAPTION_RE.test(lines[idx + 1].text) &&
        lines[idx + 1].text.length <= 95 &&
        lines[idx + 1].x0 >= line.x0 - 15
      ) {
        captionText = `${captionText} ${lines[idx + 1].text}`.trim();
        captionBottomY = lines[idx + 1].y + 4;
      }

      // Find graphic elements (vector boxes + raster images) above the caption inside this column zone
      const tableFloorY = tables
        .filter((t) => t.yBottom < line.y - 6)
        .reduce((maxY, t) => Math.max(maxY, t.yBottom), 0);

      const zoneRects = [...vectorBoxes, ...imageBoxes].filter(
        (r) =>
          r.x >= zone.xMin - 8 &&
          r.x + r.width <= zone.xMax + 8 &&
          r.y >= tableFloorY - 4 &&
          r.y + r.height <= line.y + 4
      );
      if (zoneRects.length === 0) continue;

      // Only keep graphic elements visually connected to the figure above this caption (gap <= 75pt)
      const sortedByBottom = [...zoneRects].sort((a, b) => b.y + b.height - (a.y + a.height));
      const connected: NativeVectorRect[] = [];
      let topFrontier = line.y;
      for (const r of sortedByBottom) {
        const bottom = r.y + r.height;
        if (topFrontier - bottom > 75) break;
        connected.push(r);
        topFrontier = Math.min(topFrontier, r.y);
      }
      if (connected.length === 0) continue;

      const pad = 6;
      const figX0 = Math.max(0, Math.min(...connected.map((r) => r.x), line.x0) - pad);
      const figX1 = Math.min(pageWidth, Math.max(...connected.map((r) => r.x + r.width), line.x1) + pad);
      const figY0 = Math.max(0, Math.min(...connected.map((r) => r.y)) - pad);
      const figY1 = Math.min(pageHeight, Math.max(...connected.map((r) => r.y + r.height)) + pad);

      if (figY1 - figY0 < 24 || figX1 - figX0 < 40) continue;

      const insideItems = zone.zoneItems.filter(
        (it) =>
          it.x >= figX0 - 4 &&
          it.x + it.width <= figX1 + 4 &&
          it.y >= figY0 - 4 &&
          it.y <= line.y - 6
      );
      const connectedVectors = connected.filter((r) => !imageBoxes.includes(r));
      const boxTexts = clusterItemsByVectorBoxes(insideItems, connectedVectors);
      const figureText = groupZoneLines(insideItems)
        .map((l) => l.text)
        .join('\n');

      seenLabels.add(figKey);
      detected.push({
        figureLabel: `${m[1]} ${m[2]}`,
        caption: captionText,
        pageNumber,
        bbox: [
          clamp01(figX0 / pageWidth),
          clamp01(figY0 / pageHeight),
          clamp01(figX1 / pageWidth),
          clamp01(figY1 / pageHeight),
        ],
        yTop: figY0,
        yBottom: captionBottomY,
        xLeft: figX0,
        xRight: figX1,
        boxTexts,
        figureText,
      });
    }
  }

  return detected.sort((a, b) => a.yTop - b.yTop);
}

function buildFigureMarkdownBlock(fig: DetectedFigure): string {
  const safeAlt = fig.caption.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const [x0, y0, x1, y1] = fig.bbox;
  const anchor = `![${safeAlt}](#papyr-figure:page=${fig.pageNumber}&bbox=${fmtCoord(x0)},${fmtCoord(y0)},${fmtCoord(x1)},${fmtCoord(y1)})`;

  const lines: string[] = [anchor, '', `> **${fig.caption}**`];
  if (fig.boxTexts.length >= 2) {
    for (const boxLine of fig.boxTexts) {
      lines.push(`> - ${boxLine}`);
    }
  }
  return lines.join('\n');
}

/**
 * Injects figure crop anchors (and clean box-ordered diagram summaries for TikZ/PRISMA figures)
 * into a page's Markdown, replacing any scrambled diagram text lines directly above the caption.
 */
export function injectNativeFigures(
  pageMarkdown: string,
  input: {
    pageNumber: number;
    pageWidth: number;
    pageHeight: number;
    items: NativeTextItem[];
    vectorRects?: NativeVectorRect[];
    imageRects?: NativeVectorRect[];
    tables?: RebuiltTable[];
  }
): { markdown: string; injected: number; figures: DetectedFigure[] } {
  const figures = detectPageFigures(input);
  if (figures.length === 0) {
    return { markdown: pageMarkdown, injected: 0, figures: [] };
  }

  let markdown = pageMarkdown;
  let injected = 0;

  for (const fig of figures) {
    const lines = markdown.split('\n');
    const captionWords = normalizeWords(fig.caption).slice(0, 6);
    if (captionWords.length < 2) continue;

    // Locate the caption line in pageMarkdown
    let captionIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const lw = normalizeWords(lines[i]);
      if (lw.length === 0) continue;
      const matches = captionWords.filter((w) => lw.includes(w)).length;
      if (matches >= Math.max(2, Math.ceil(captionWords.length * 0.75))) {
        captionIdx = i;
        break;
      }
    }
    if (captionIdx < 0) continue;

    // If this figure has vector diagram text boxes, find the contiguous scrambled lines right above captionIdx
    let replaceStart = captionIdx;
    if (fig.boxTexts.length >= 2 && fig.figureText.trim().length > 0) {
      const figWordSet = new Set(normalizeWords(fig.figureText));
      let cursor = captionIdx - 1;
      while (cursor >= 0) {
        const trimmed = lines[cursor].trim();
        if (!trimmed) {
          cursor--;
          continue;
        }
        // Hard boundary: never swallow GFM table rows, Markdown headings, or table captions above a figure
        if (
          /^\|.*\|$/.test(trimmed) ||
          /^#{1,6}\s/.test(trimmed) ||
          /^(?:TABLE|TABELA)\b/i.test(trimmed)
        ) {
          break;
        }
        const lw = normalizeWords(trimmed);
        if (lw.length === 0) {
          cursor--;
          continue;
        }
        const hits = lw.filter((w) => figWordSet.has(w)).length;
        if (hits / lw.length >= 0.75) {
          replaceStart = cursor;
          cursor--;
        } else {
          break;
        }
      }
    }

    const block = buildFigureMarkdownBlock(fig);
    const before = lines.slice(0, replaceStart);
    const after = lines.slice(captionIdx + 1);
    markdown = [...before, '', block, '', ...after].join('\n').replace(/\n{3,}/g, '\n\n').trim();
    injected++;
  }

  return { markdown, injected, figures };
}
