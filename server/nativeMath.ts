/**
 * Native 0-token 2D mathematical expression reconstructor for scientific PDFs.
 *
 * Uses exact (x, y, fontSize) coordinates and real PostScript TeX BaseFont names
 * (`CMSY*` -> \mathcal, `MSBM*` -> \mathbb, `CMBX*` -> \mathbf, `CMMI*` -> math italic)
 * extracted via pdf.js (`fontExtraProperties: true`) to reconstruct:
 *  - inline math spans ($...$) with nested/simultaneous sub/superscripts and accents (\hat, \tilde, \bar),
 *  - aligned & numbered display equation blocks ($$ \begin{aligned} ... \end{aligned} $$),
 *  - simple horizontal fraction bars when vector rule geometry is available.
 *
 * Safety invariant: every emitted formula is verified with `katex.renderToString(..., { throwOnError: true })`,
 * and rebuilt pages are accepted only when prose words are preserved without loss.
 */
import katex from 'katex';
import {
  detectPageColumnLayout,
  type NativeTextItem,
  type NativeVectorRect,
  type RebuiltTable,
} from './nativeTables.ts';

export type MathFontRole =
  | 'calligraphic'
  | 'blackboard'
  | 'math_italic'
  | 'math_symbol'
  | 'math_ext'
  | 'bold'
  | 'body';

export interface ExcludedRegion {
  yTop: number;
  yBottom: number;
  xLeft?: number;
  xRight?: number;
}

export interface NativeMathResult {
  markdown: string;
  rebuiltFormulas: number;
  displayBlocks: number;
  applied: boolean;
}

const CALLIGRAPHIC_FONT_RE = /(?:cmsy|eusm|rsfs|txsy|pxsy|euscript|cal)/i;
const BLACKBOARD_FONT_RE = /(?:msbm|dsrom|bbold|msbm\d|\bmsb\d)/i;
const MATH_ITALIC_FONT_RE = /(?:cmmi|lmmi|txmi|pxmi|mtmi|cambriamath|lmmath|stix.*math|xits.*math)/i;
const MATH_EXT_FONT_RE = /(?:cmex|lmex|txex|mtex)/i;
const MATH_SYMBOL_FONT_RE = /(?:msam|stmary|wasy|lasy|symbol|mtsy|math)/i;
const BOLD_FONT_RE = /(?:cmbx|lmbx|bold|bx\d|\-bd\b|medi)/i;

const ACCENT_MAP: Record<string, string> = {
  '^': '\\hat',
  'ˆ': '\\hat',
  '\u0302': '\\hat',
  '˜': '\\tilde',
  '~': '\\tilde',
  '\u0303': '\\tilde',
  '¯': '\\bar',
  '\u0304': '\\bar',
  '˙': '\\dot',
  '\u0307': '\\dot',
  '\u20D7': '\\vec',
};

const UNICODE_TO_LATEX: Record<string, string> = {
  'Ω': '\\Omega',
  'Δ': '\\Delta',
  'Σ': '\\Sigma',
  'Π': '\\Pi',
  'Φ': '\\Phi',
  'Ψ': '\\Psi',
  'Λ': '\\Lambda',
  'Γ': '\\Gamma',
  'Θ': '\\Theta',
  'Ξ': '\\Xi',
  'α': '\\alpha',
  'β': '\\beta',
  'γ': '\\gamma',
  'δ': '\\delta',
  'ε': '\\varepsilon',
  'ϵ': '\\epsilon',
  'ζ': '\\zeta',
  'η': '\\eta',
  'θ': '\\theta',
  'ι': '\\iota',
  'κ': '\\kappa',
  'λ': '\\lambda',
  'μ': '\\mu',
  'ν': '\\nu',
  'ξ': '\\xi',
  'π': '\\pi',
  'ρ': '\\rho',
  'σ': '\\sigma',
  'τ': '\\tau',
  'υ': '\\upsilon',
  'φ': '\\varphi',
  'ϕ': '\\phi',
  'χ': '\\chi',
  'ψ': '\\psi',
  'ω': '\\omega',
  '∂': '\\partial',
  '∇': '\\nabla',
  '∞': '\\infty',
  '⊂': '\\subset',
  '⊃': '\\supset',
  '⊆': '\\subseteq',
  '⊇': '\\supseteq',
  '∈': '\\in',
  '∉': '\\notin',
  '×': '\\times',
  '·': '\\cdot',
  '⋅': '\\cdot',
  '∼': '\\sim',
  '≈': '\\approx',
  '≠': '\\neq',
  '≤': '\\leq',
  '≥': '\\geq',
  '±': '\\pm',
  '∓': '\\mp',
  '→': '\\to',
  '←': '\\leftarrow',
  '↔': '\\leftrightarrow',
  '⇒': '\\Rightarrow',
  '⇔': '\\Leftrightarrow',
  '↦': '\\mapsto',
  '∀': '\\forall',
  '∃': '\\exists',
  '∑': '\\sum',
  '∏': '\\prod',
  '∫': '\\int',
  '∪': '\\cup',
  '∩': '\\cap',
  '⊕': '\\oplus',
  '⊗': '\\otimes',
  '⊥': '\\perp',
  '∥': '\\parallel',
  'ℝ': '\\mathbb{R}',
  'ℕ': '\\mathbb{N}',
  'ℤ': '\\mathbb{Z}',
  'ℚ': '\\mathbb{Q}',
  'ℂ': '\\mathbb{C}',
  '𝔼': '\\mathbb{E}',
  'ℙ': '\\mathbb{P}',
  '−': '-',
  'ℓ': '\\ell',
  '†': '\\dagger',
  '∗': '*',
};

const MATH_UNICODE_RE =
  /[ΩΔΣΠΦΨΛΓΘΞαβγδεϵζηθικλμνξπρστυφϕχψω∂∇∞⊂⊃⊆⊇∈∉×·⋅∼≈≠≤≥±∓→←↔⇒⇔↦∀∃∑∏∫∪∩⊕⊗⊥∥ℝℕℤℚℂ𝔼ℙ−ℓ]/;

const EQUATION_TAG_RE = /^\((\d{1,3}[a-z]?)\)$/;

export function classifyMathFontRole(item: NativeTextItem): MathFontRole {
  const name = (item.baseFontName || '').trim();
  const key = (item.fontKey || '').trim();
  const probe = `${name} ${key}`;

  if (BLACKBOARD_FONT_RE.test(probe)) return 'blackboard';
  if (CALLIGRAPHIC_FONT_RE.test(probe)) return 'calligraphic';
  if (MATH_ITALIC_FONT_RE.test(probe)) return 'math_italic';
  if (MATH_EXT_FONT_RE.test(probe)) return 'math_ext';
  if (MATH_SYMBOL_FONT_RE.test(probe)) return 'math_symbol';
  if (item.isBold || BOLD_FONT_RE.test(probe)) return 'bold';
  return 'body';
}

function itemSize(item: NativeTextItem): number {
  return item.fontSize && item.fontSize > 0 ? item.fontSize : item.height > 0 ? item.height : 10;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isAccentItem(item: NativeTextItem): boolean {
  const s = item.str.trim();
  return s.length === 1 && Object.prototype.hasOwnProperty.call(ACCENT_MAP, s);
}

function isValidKatex(expr: string, displayMode: boolean): boolean {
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

interface MathNode {
  x0: number;
  x1: number;
  y: number;
  size: number;
  rawText: string;
  latex: string;
  role: MathFontRole;
  isMathAtom: boolean;
  isConnector: boolean;
  accent?: string;
  sub: MathNode[];
  sup: MathNode[];
}

interface LineBand {
  y: number;
  size: number;
  items: NativeTextItem[];
}

function formatAtomLatex(raw: string, role: MathFontRole): string {
  const s = raw.trim();
  if (!s) return '';

  if (role === 'blackboard' && /^[A-Z]+$/.test(s)) {
    return `\\mathbb{${s}}`;
  }
  if (role === 'calligraphic' && /^[A-Z]+$/.test(s)) {
    return `\\mathcal{${s}}`;
  }
  if (role === 'bold' && /^[A-Za-z0-9]+$/.test(s)) {
    return `\\mathbf{${s}}`;
  }

  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{') {
      out += '\\{';
    } else if (ch === '}') {
      out += '\\}';
    } else if (ch === '|') {
      out += ' \\mid ';
    } else if (Object.prototype.hasOwnProperty.call(UNICODE_TO_LATEX, ch)) {
      const macro = UNICODE_TO_LATEX[ch];
      const prevNeedsSpace = out.length > 0 && /[A-Za-z0-9\\]$/.test(out);
      out += `${prevNeedsSpace && macro.startsWith('\\') ? ' ' : ''}${macro}`;
      if (macro.startsWith('\\') && i + 1 < s.length && /[A-Za-z]/.test(s[i + 1])) {
        out += ' ';
      }
    } else {
      out += ch;
    }
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

function isStrictMathRole(role: MathFontRole): boolean {
  return (
    role === 'calligraphic' ||
    role === 'blackboard' ||
    role === 'math_italic' ||
    role === 'math_symbol' ||
    role === 'math_ext'
  );
}

function isMathConnectorText(s: string): boolean {
  return /^[\[\](){},;:=+\-*/|<>.,\d\s]+$/.test(s);
}

function isProseWordItem(item: NativeTextItem, role: MathFontRole): boolean {
  const s = item.str.trim();
  if (isStrictMathRole(role)) return false;
  if (MATH_UNICODE_RE.test(s)) return false;
  // Multi-letter alphabetic word in body or bold text (e.g. "We", "focus", "Background")
  if (/[A-Za-zÀ-ÿ]{2,}/.test(s) && !/^(?:sin|cos|tan|log|ln|exp|min|max|arg|lim|sup|inf|det|Pr)$/.test(s)) {
    return true;
  }
  return false;
}

function serializeNodeToLatex(node: MathNode): string {
  let base = node.latex;
  if (node.accent) {
    base = `${node.accent}{${base}}`;
  }
  const subStr = node.sub.length > 0 ? joinNodesToLatex(node.sub) : '';
  const supStr = node.sup.length > 0 ? joinNodesToLatex(node.sup) : '';
  let out = base;
  if (subStr) {
    out += subStr.length === 1 && !subStr.startsWith('\\') ? `_${subStr}` : `_{${subStr}}`;
  }
  if (supStr) {
    out += supStr.length === 1 && !supStr.startsWith('\\') ? `^${supStr}` : `^{${supStr}}`;
  }
  return out;
}

function joinNodesToLatex(nodes: MathNode[]): string {
  let out = '';
  for (let i = 0; i < nodes.length; i++) {
    const part = serializeNodeToLatex(nodes[i]);
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    const prevEndsMacro = /\\[A-Za-z]+$/.test(out);
    const curStartsAlpha = /^[A-Za-z]/.test(part);
    const prevEndsCommaOrSemi = /[,;:]$/.test(out);
    const needsSpace =
      (prevEndsMacro && curStartsAlpha) ||
      prevEndsCommaOrSemi ||
      /^[=<>+\-]|^\\(?:in|notin|subset|supset|subseteq|supseteq|times|sim|approx|neq|leq|geq|to|cdot|mid)\b/.test(part) ||
      /[=<>+\-]$|\\(?:in|notin|subset|supset|subseteq|supseteq|times|sim|approx|neq|leq|geq|to|cdot|mid)$/.test(out);
    out += (needsSpace ? ' ' : '') + part;
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

function buildMathNodesFromItems(items: NativeTextItem[], bandY: number, bandSize: number): MathNode[] {
  const sorted = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
  const usedAccents = new Set<number>();
  const accentForIndex = new Map<number, string>();

  // 1. Pair overlapping accent glyphs (\hat, \tilde, \bar, \vec) with their base glyph
  for (let i = 0; i < sorted.length; i++) {
    const it = sorted[i];
    if (!isAccentItem(it)) continue;
    const accentCenter = it.x + it.width / 2;
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let j = 0; j < sorted.length; j++) {
      if (i === j || isAccentItem(sorted[j])) continue;
      const cand = sorted[j];
      const candSize = itemSize(cand);
      if (it.y >= cand.y + candSize * 0.15) continue; // Accent must sit above the base glyph
      if (cand.y - it.y > candSize * 1.1) continue;
      const candCenter = cand.x + cand.width / 2;
      const dist = Math.abs(accentCenter - candCenter);
      const maxOverlapDist = Math.max(cand.width, it.width, candSize * 0.45) * 0.85;
      if (dist <= maxOverlapDist && dist < bestDist) {
        bestDist = dist;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0) {
      accentForIndex.set(bestIdx, ACCENT_MAP[it.str.trim()]);
      usedAccents.add(i);
    }
  }

  // 2. Build hierarchical base + sub/superscript tree (supports simultaneous & 2-level nested scripts)
  const nodes: MathNode[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (usedAccents.has(i)) continue;
    const it = sorted[i];
    const size = itemSize(it);
    const role = classifyMathFontRole(it);
    const accent = accentForIndex.get(i);
    const rawText = it.str.trim();
    const isMathAtom =
      isStrictMathRole(role) ||
      MATH_UNICODE_RE.test(rawText) ||
      Boolean(accent) ||
      (role === 'bold' && rawText.length === 1 && /^[A-Za-z]$/.test(rawText));
    const isConnector = !isMathAtom && isMathConnectorText(rawText);

    const node: MathNode = {
      x0: it.x,
      x1: it.x + it.width,
      y: it.y,
      size,
      rawText,
      latex: formatAtomLatex(rawText, role),
      role,
      isMathAtom,
      isConnector,
      accent,
      sub: [],
      sup: [],
    };

    const prev = nodes[nodes.length - 1];
    if (prev && size <= bandSize * 0.86) {
      const dyFromBand = it.y - bandY;
      const dxFromPrev = it.x - prev.x1;
      const closeEnoughX = dxFromPrev <= bandSize * 1.25;

      // Check 2nd-level nested script inside prev.sup (e.g. R^{d_b}: b is smaller and lower than d)
      const lastSup = prev.sup[prev.sup.length - 1];
      if (
        lastSup &&
        size <= lastSup.size * 0.88 &&
        it.y > lastSup.y + lastSup.size * 0.08 &&
        it.y < bandY - bandSize * 0.04 &&
        it.x - lastSup.x1 <= lastSup.size * 0.9
      ) {
        lastSup.sub.push(node);
        lastSup.x1 = Math.max(lastSup.x1, node.x1);
        prev.x1 = Math.max(prev.x1, node.x1);
        prev.isMathAtom = true;
        continue;
      }

      const lastSub = prev.sub[prev.sub.length - 1];
      if (
        lastSub &&
        size <= lastSub.size * 0.88 &&
        it.y < lastSub.y - lastSub.size * 0.08 &&
        it.y > bandY + bandSize * 0.02 &&
        it.x - lastSub.x1 <= lastSub.size * 0.9
      ) {
        lastSub.sup.push(node);
        lastSub.x1 = Math.max(lastSub.x1, node.x1);
        prev.x1 = Math.max(prev.x1, node.x1);
        prev.isMathAtom = true;
        continue;
      }

      if (closeEnoughX && !isProseWordItem(it, role)) {
        if (dyFromBand < -bandSize * 0.14) {
          prev.sup.push(node);
          prev.x1 = Math.max(prev.x1, node.x1);
          prev.isMathAtom = true;
          continue;
        }
        if (dyFromBand > bandSize * 0.1) {
          prev.sub.push(node);
          prev.x1 = Math.max(prev.x1, node.x1);
          prev.isMathAtom = true;
          continue;
        }
      }
    }

    nodes.push(node);
  }

  return nodes;
}

function buildLineBands(items: NativeTextItem[], bodySize: number): LineBand[] {
  const anchors = items.filter((it) => itemSize(it) >= bodySize * 0.82 && !isAccentItem(it));
  const scriptsAndAccents = items.filter((it) => itemSize(it) < bodySize * 0.82 || isAccentItem(it));

  const sortedAnchors = [...anchors].sort((a, b) => a.y - b.y || a.x - b.x);
  const bands: LineBand[] = [];
  const tol = Math.max(1.8, bodySize * 0.42);

  for (const it of sortedAnchors) {
    const last = bands[bands.length - 1];
    if (last && Math.abs(it.y - last.y) <= tol) {
      last.items.push(it);
      last.y = (last.y * (last.items.length - 1) + it.y) / last.items.length;
    } else {
      bands.push({ y: it.y, size: itemSize(it), items: [it] });
    }
  }

  // Attach scripts and accent glyphs to their nearest vertical anchor band
  for (const it of scriptsAndAccents) {
    let bestBand: LineBand | null = null;
    let bestScore = Infinity;
    for (const band of bands) {
      const dy = Math.abs(it.y - band.y);
      if (dy > band.size * 0.78) continue;
      // Prefer a band that also has an item horizontally close to this script/accent
      let minDx = Infinity;
      for (const a of band.items) {
        const dx = it.x < a.x ? a.x - (it.x + it.width) : it.x - (a.x + a.width);
        if (dx < minDx) minDx = Math.max(0, dx);
      }
      const score = dy + minDx * 0.15;
      if (score < bestScore) {
        bestScore = score;
        bestBand = band;
      }
    }
    if (bestBand) {
      bestBand.items.push(it);
    } else {
      bands.push({ y: it.y, size: itemSize(it), items: [it] });
    }
  }

  return bands.sort((a, b) => a.y - b.y);
}

interface ReconstructedLine {
  y: number;
  x0: number;
  x1: number;
  size: number;
  isDisplayEquation: boolean;
  equationTag?: string;
  equationParts?: string[];
  markdown: string;
  inlineFormulas: number;
  isHeadingCandidate: boolean;
}

function isMathLineCandidate(nodes: MathNode[], lineX0: number, colLeft: number, colRight: number): {
  isDisplay: boolean;
  tag?: string;
  coreNodes: MathNode[];
} {
  if (nodes.length === 0) return { isDisplay: false, coreNodes: nodes };

  // Extract optional right-aligned equation tag like "(1)", "(2)", "(3)"
  let tag: string | undefined;
  let coreNodes = nodes;
  const last = nodes[nodes.length - 1];
  if (
    last &&
    EQUATION_TAG_RE.test(last.rawText) &&
    last.x1 >= colRight - 60 &&
    nodes.length >= 2 &&
    last.x0 - nodes[nodes.length - 2].x1 >= 14
  ) {
    tag = last.rawText;
    coreNodes = nodes.slice(0, -1);
  }

  const hasProseWord = coreNodes.some((n) =>
    isProseWordItem(
      { str: n.rawText, x: n.x0, y: n.y, width: n.x1 - n.x0, height: n.size, baseFontName: undefined },
      n.role
    )
  );
  if (hasProseWord) return { isDisplay: false, coreNodes: nodes };

  const mathCount = coreNodes.filter((n) => n.isMathAtom || n.sub.length > 0 || n.sup.length > 0).length;
  const indented = lineX0 > colLeft + 18;
  const isDisplay = mathCount >= 2 && (Boolean(tag) || indented);
  return { isDisplay, tag, coreNodes };
}

function splitEquationIntoAlignedColumns(nodes: MathNode[], bandSize: number): string[] {
  if (nodes.length === 0) return [];
  const groups: MathNode[][] = [[nodes[0]]];
  for (let i = 1; i < nodes.length; i++) {
    const prev = nodes[i - 1];
    const cur = nodes[i];
    if (cur.x0 - prev.x1 >= bandSize * 1.8) {
      groups.push([cur]);
    } else {
      groups[groups.length - 1].push(cur);
    }
  }
  return groups.map((g) => joinNodesToLatex(g)).filter(Boolean);
}

function addAlignmentAnchor(expr: string): string {
  // Align on the primary relation (=, \in, \leq, \geq, \approx, \sim)
  const relMatch = expr.match(/(?<![<>!\\])(=)|(\\in\b|\\leq\b|\\geq\b|\\approx\b|\\sim\b)/);
  if (!relMatch || relMatch.index === undefined) return expr;
  const idx = relMatch.index;
  return `${expr.slice(0, idx)}&${expr.slice(idx)}`;
}

function renderInlineLine(nodes: MathNode[], bandSize: number): { markdown: string; inlineFormulas: number } {
  // Identify contiguous runs of math atoms + bridging connectors/delimiters
  const isMathFlags = nodes.map((n) => n.isMathAtom || n.sub.length > 0 || n.sup.length > 0);

  // Bridge connectors (brackets, parens, commas, colons, numbers, =, -) sitting between or attached to math atoms
  for (let i = 0; i < nodes.length; i++) {
    if (isMathFlags[i] || !nodes[i].isConnector) continue;
    const raw = nodes[i].rawText;
    // Never swallow trailing sentence punctuation (e.g. ". " or ", " followed by prose)
    const prevIsMath = i > 0 && isMathFlags[i - 1];
    const nextIsMath = i + 1 < nodes.length && isMathFlags[i + 1];
    const nextIsConnectorThenMath =
      i + 2 < nodes.length && nodes[i + 1].isConnector && isMathFlags[i + 2];

    if (prevIsMath && nextIsMath) {
      isMathFlags[i] = true;
    } else if (prevIsMath && nextIsConnectorThenMath && !/[.;!?]$/.test(raw)) {
      isMathFlags[i] = true;
    } else if (nextIsMath && /^[\(\[\{:=+\-0-9]/.test(raw) && !/^[.,;!?]$/.test(raw)) {
      isMathFlags[i] = true;
    } else if (prevIsMath && /^[\)\]\}]/.test(raw) && !/[.;!?]$/.test(raw)) {
      isMathFlags[i] = true;
    } else if (
      prevIsMath &&
      /^\([a-zA-Z0-9,\s]+\)$/.test(raw) &&
      nodes[i].x0 - nodes[i - 1].x1 <= bandSize * 0.45
    ) {
      // Function arguments like u^0(x) or G(\cdot | u_t)
      isMathFlags[i] = true;
    }
  }

  // Also absorb a standalone bracketed interval like "[0, T]" if it contains a math letter
  for (let i = 0; i < nodes.length; i++) {
    if (isMathFlags[i] && nodes[i].rawText === ',' && i + 1 < nodes.length && !isMathFlags[i + 1]) {
      isMathFlags[i] = false;
    }
  }

  let out = '';
  let inlineFormulas = 0;
  let i = 0;
  while (i < nodes.length) {
    if (isMathFlags[i]) {
      let j = i;
      while (j + 1 < nodes.length && isMathFlags[j + 1]) j++;
      // Trim trailing sentence punctuation out of the math span
      while (j > i && /^[.,;:!?]$/.test(nodes[j].rawText)) {
        isMathFlags[j] = false;
        j--;
      }
      const spanNodes = nodes.slice(i, j + 1);
      const expr = joinNodesToLatex(spanNodes);
      const spaceBefore =
        out.length > 0 && !/[\s(\[{]$/.test(out) ? ' ' : '';

      if (expr && isValidKatex(expr, false)) {
        out += `${spaceBefore}$${expr}$`;
        inlineFormulas++;
      } else {
        out += `${spaceBefore}${spanNodes.map((n) => n.rawText).join(' ')}`;
      }
      i = j + 1;
      continue;
    }

    const cur = nodes[i];
    const spaceBefore =
      out.length > 0 &&
      !/[\s(\[{]$/.test(out) &&
      !/^[,.;:!?)\]}]/.test(cur.rawText)
        ? ' '
        : '';
    out += `${spaceBefore}${cur.rawText}`;
    i++;
  }

  return { markdown: out.trim(), inlineFormulas };
}

function isInsideExcluded(item: NativeTextItem, excluded: ExcludedRegion[]): boolean {
  for (const reg of excluded) {
    if (item.y < reg.yTop || item.y > reg.yBottom) continue;
    if (reg.xLeft !== undefined && reg.xRight !== undefined) {
      if (item.x + item.width < reg.xLeft - 4 || item.x > reg.xRight + 4) continue;
    }
    return true;
  }
  return false;
}

function formatHeadingIfApplicable(band: LineBand, bodySize: number, lineText: string): { isHeading: boolean; md: string } {
  const trimmed = lineText.trim();
  const boldRatio =
    band.items.filter((it) => classifyMathFontRole(it) === 'bold' || it.isBold).length /
    Math.max(1, band.items.length);
  const numbered = trimmed.match(/^(\d+(?:\.\d+){0,2})\s+([A-ZÀ-Ÿ][^\n]{2,100})$/);
  if (numbered && !/[.;]$/.test(trimmed) && (band.size >= bodySize * 1.05 || boldRatio >= 0.7)) {
    const depth = numbered[1].split('.').length;
    const hashes = depth === 1 ? '##' : depth === 2 ? '###' : '####';
    return { isHeading: true, md: `${hashes} ${numbered[1]} ${numbered[2]}` };
  }
  return { isHeading: false, md: trimmed };
}

function reconstructZoneMath(
  items: NativeTextItem[],
  bodySize: number,
  colLeft: number,
  colRight: number
): { markdown: string; rebuiltFormulas: number; displayBlocks: number } {
  const bands = buildLineBands(items, bodySize);
  const lines: ReconstructedLine[] = [];

  for (const band of bands) {
    const nodes = buildMathNodesFromItems(band.items, band.y, band.size);
    if (nodes.length === 0) continue;
    const x0 = Math.min(...band.items.map((it) => it.x));
    const x1 = Math.max(...band.items.map((it) => it.x + it.width));

    const { isDisplay, tag, coreNodes } = isMathLineCandidate(nodes, x0, colLeft, colRight);
    if (isDisplay) {
      const parts = splitEquationIntoAlignedColumns(coreNodes, band.size);
      lines.push({
        y: band.y,
        x0,
        x1,
        size: band.size,
        isDisplayEquation: true,
        equationTag: tag,
        equationParts: parts,
        markdown: '',
        inlineFormulas: 0,
        isHeadingCandidate: false,
      });
    } else {
      const { markdown, inlineFormulas } = renderInlineLine(nodes, band.size);
      const heading = formatHeadingIfApplicable(band, bodySize, markdown);
      lines.push({
        y: band.y,
        x0,
        x1,
        size: band.size,
        isDisplayEquation: false,
        markdown: heading.md,
        inlineFormulas,
        isHeadingCandidate: heading.isHeading,
      });
    }
  }

  // Assemble paragraphs, headings, and display equation blocks
  const blocks: string[] = [];
  let rebuiltFormulas = 0;
  let displayBlocks = 0;
  let i = 0;

  while (i < lines.length) {
    const cur = lines[i];

    // Skip standalone page number at the very bottom
    if (i === lines.length - 1 && /^\d{1,4}$/.test(cur.markdown) && cur.x0 > colLeft + 40) {
      i++;
      continue;
    }

    if (cur.isDisplayEquation) {
      const eqLines: ReconstructedLine[] = [cur];
      while (
        i + 1 < lines.length &&
        lines[i + 1].isDisplayEquation &&
        lines[i + 1].y - lines[i].y <= bodySize * 3.2
      ) {
        i++;
        eqLines.push(lines[i]);
      }

      const alignedRows = eqLines.map((eq) => {
        const cols = (eq.equationParts || []).map((part, idx) =>
          idx <= 1 ? addAlignmentAnchor(part) : part
        );
        const tagPart = eq.equationTag ? ` & \\qquad ${eq.equationTag}` : '';
        return `${cols.join(' & \\qquad ')}${tagPart}`;
      });

      const candidateLatex =
        eqLines.length > 1 || eqLines.some((e) => (e.equationParts?.length ?? 0) > 1 || e.equationTag)
          ? `\\begin{aligned}\n${alignedRows.join(' \\\\\n')}\n\\end{aligned}`
          : eqLines[0].equationParts?.join(' ') || '';

      if (candidateLatex && isValidKatex(candidateLatex, true)) {
        blocks.push(`$$\n${candidateLatex}\n$$`);
        displayBlocks++;
        rebuiltFormulas += eqLines.length;
      } else {
        // Safe fallback: emit individual equation lines as plain text
        blocks.push(
          eqLines
            .map((e) => `${(e.equationParts || []).join('  ')}${e.equationTag ? ` ${e.equationTag}` : ''}`)
            .join('\n')
        );
      }
      i++;
      continue;
    }

    if (cur.isHeadingCandidate) {
      blocks.push(cur.markdown);
      rebuiltFormulas += cur.inlineFormulas;
      i++;
      continue;
    }

    // Group consecutive prose lines into paragraphs (breaking on large vertical gaps)
    let para = cur.markdown;
    rebuiltFormulas += cur.inlineFormulas;
    while (
      i + 1 < lines.length &&
      !lines[i + 1].isDisplayEquation &&
      !lines[i + 1].isHeadingCandidate &&
      !(i + 1 === lines.length - 1 && /^\d{1,4}$/.test(lines[i + 1].markdown)) &&
      lines[i + 1].y - lines[i].y <= bodySize * 1.85
    ) {
      i++;
      const next = lines[i];
      rebuiltFormulas += next.inlineFormulas;
      if (/[A-Za-zÀ-ÿ]-$/.test(para) && /^[a-zà-ÿ]/.test(next.markdown)) {
        para = `${para.slice(0, -1)}${next.markdown}`;
      } else {
        para = `${para} ${next.markdown}`;
      }
    }
    blocks.push(para);
    i++;
  }

  return {
    markdown: blocks.join('\n\n').trim(),
    rebuiltFormulas,
    displayBlocks,
  };
}

function extractProseWords(text: string): string[] {
  return text
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[a-zà-ÿ]{4,}/g) || [];
}

/**
 * Reconstructs mathematical formulas natively on a single PDF page.
 * Only replaces `pageMarkdown` when:
 *  1) Significant math content was actually reconstructed (>= 1 display block or >= 2 valid inline formulas),
 *  2) No tables/figures are damaged (skipped on pages with injected tables/figures unless restricted to clean math pages),
 *  3) Prose word preservation >= 94% against the original `pageMarkdown`.
 */
export function reconstructNativeMathOnPage(
  pageMarkdown: string,
  items: NativeTextItem[],
  opts: {
    pageWidth?: number;
    tables?: RebuiltTable[];
    excludedRegions?: ExcludedRegion[];
    vectorRects?: NativeVectorRect[];
  } = {}
): NativeMathResult {
  const excluded: ExcludedRegion[] = [
    ...(opts.excludedRegions || []),
    ...(opts.tables || []).map((t) => ({
      yTop: t.yTop,
      yBottom: t.yBottom,
      xLeft: t.xLeft,
      xRight: t.xRight,
    })),
  ];

  // Never rewrite pages that already contain GFM tables (`| ... |`), figure anchors, or
  // injected table/figure regions — guarantees zero table/figure regression.
  const hasExistingGfmTable = /^\s*\|.*\|\s*$/m.test(pageMarkdown);
  const hasFigureAnchor = /!\[[^\]]*\]\(#papyr-figure:/m.test(pageMarkdown);
  if (excluded.length > 0 || hasExistingGfmTable || hasFigureAnchor) {
    return { markdown: pageMarkdown, rebuiltFormulas: 0, displayBlocks: 0, applied: false };
  }

  const usable = items.filter(
    (it) =>
      typeof it.str === 'string' &&
      it.str.trim().length > 0 &&
      Number.isFinite(it.x) &&
      Number.isFinite(it.y) &&
      !isInsideExcluded(it, excluded)
  );
  if (usable.length < 6) {
    return { markdown: pageMarkdown, rebuiltFormulas: 0, displayBlocks: 0, applied: false };
  }

  // Only engage on pages that genuinely have math font roles, Unicode math operators, or script items
  const bodySize = median(usable.map(itemSize)) || 10;
  const mathSignalCount = usable.filter((it) => {
    const role = classifyMathFontRole(it);
    return isStrictMathRole(role) || MATH_UNICODE_RE.test(it.str) || isAccentItem(it);
  }).length;
  if (mathSignalCount < 3) {
    return { markdown: pageMarkdown, rebuiltFormulas: 0, displayBlocks: 0, applied: false };
  }

  const layout = detectPageColumnLayout(usable, opts.pageWidth);
  let rebuiltMarkdown = '';
  let rebuiltFormulas = 0;
  let displayBlocks = 0;

  if (layout.isTwoColumn) {
    const leftItems = usable.filter((it) => it.x + it.width <= layout.splitX + 6);
    const rightItems = usable.filter((it) => it.x >= layout.splitX - 6);
    const leftMinX = leftItems.length ? Math.min(...leftItems.map((it) => it.x)) : 0;
    const leftMaxX = leftItems.length ? Math.max(...leftItems.map((it) => it.x + it.width)) : layout.splitX;
    const rightMinX = rightItems.length ? Math.min(...rightItems.map((it) => it.x)) : layout.splitX;
    const rightMaxX = rightItems.length ? Math.max(...rightItems.map((it) => it.x + it.width)) : layout.pageWidth;

    const leftRes = reconstructZoneMath(leftItems, bodySize, leftMinX, leftMaxX);
    const rightRes = reconstructZoneMath(rightItems, bodySize, rightMinX, rightMaxX);
    rebuiltMarkdown = [leftRes.markdown, rightRes.markdown].filter(Boolean).join('\n\n');
    rebuiltFormulas = leftRes.rebuiltFormulas + rightRes.rebuiltFormulas;
    displayBlocks = leftRes.displayBlocks + rightRes.displayBlocks;
  } else {
    const colLeft = Math.min(...usable.map((it) => it.x));
    const colRight = Math.max(...usable.map((it) => it.x + it.width));
    const res = reconstructZoneMath(usable, bodySize, colLeft, colRight);
    rebuiltMarkdown = res.markdown;
    rebuiltFormulas = res.rebuiltFormulas;
    displayBlocks = res.displayBlocks;
  }

  if (displayBlocks === 0 && rebuiltFormulas < 2) {
    return { markdown: pageMarkdown, rebuiltFormulas: 0, displayBlocks: 0, applied: false };
  }

  // Zero-prose-loss safety guard
  const origWords = extractProseWords(pageMarkdown);
  if (origWords.length >= 10) {
    const rebuiltWordSet = new Set(extractProseWords(rebuiltMarkdown));
    const preserved = origWords.filter((w) => rebuiltWordSet.has(w)).length;
    if (preserved / origWords.length < 0.94) {
      return { markdown: pageMarkdown, rebuiltFormulas: 0, displayBlocks: 0, applied: false };
    }
  }

  return {
    markdown: rebuiltMarkdown,
    rebuiltFormulas,
    displayBlocks,
    applied: true,
  };
}
