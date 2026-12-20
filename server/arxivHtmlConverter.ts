/**
 * Zero-token official arXiv HTML5 (LaTeXML) -> Scientific Markdown converter.
 *
 * Modern arXiv papers publish HTML5 compiled directly from the author's `.tex` source
 * at `https://arxiv.org/html/<id>`. Every `<math alttext="...">` element carries the
 * exact literal LaTeX formula (including nested fractions, matrices, and `\begin{cases}`),
 * and `.ltx_tabular` tables carry full semantic cell structure.
 */
import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { escapeMarkdownTableCell } from '../src/utils/markdownTableEscape.ts';
import { postProcessScientificMarkdown } from './markdownPostProcess.ts';

const ARXIV_ID_NEW_RE = /\b(\d{4}\.\d{4,5}(?:v\d+)?)\b/i;
const ARXIV_ID_OLD_RE = /\b([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)\b/i;

/**
 * Extracts a canonical arXiv identifier from a URL, DOI (`10.48550/arXiv.<id>`),
 * or Page-1 text stamp (`arXiv:<id>`). Returns null if none is found.
 */
export function extractArxivId(input: {
  url?: string;
  doi?: string;
  firstPageText?: string;
}): string | null {
  const candidates = [input.doi || '', input.url || ''];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const doiMatch = trimmed.match(/10\.48550\/arxiv\.([a-z0-9.\-/]+)/i);
    if (doiMatch?.[1]) return doiMatch[1].replace(/\.pdf$/i, '');

    if (/arxiv\.org\//i.test(trimmed)) {
      const urlMatch = trimmed.match(/arxiv\.org\/(?:abs|pdf|html)\/([^?#]+)/i);
      if (urlMatch?.[1]) return urlMatch[1].replace(/\.pdf$/i, '').replace(/\/+$/, '');
    }
  }

  if (input.firstPageText) {
    const head = input.firstPageText.slice(0, 1200);
    const stamp = head.match(/\barXiv\s*:\s*([a-z0-9.\-/]+)/i);
    if (stamp?.[1]) {
      const candidate = stamp[1].replace(/[\s\],.;]+$/, '');
      if (ARXIV_ID_NEW_RE.test(candidate) || ARXIV_ID_OLD_RE.test(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

/** Builds the canonical constant-host arXiv HTML5 URL (`https://arxiv.org/html/<id>`). */
export function buildArxivHtmlUrl(arxivId: string): string | null {
  const clean = arxivId.trim().replace(/^arxiv:/i, '').replace(/\.pdf$/i, '');
  if (!clean || clean.length > 64) return null;
  if (!/^[a-z0-9.\-/]+$/i.test(clean) || clean.includes('..')) return null;
  const encoded = clean
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const u = new URL(`html/${encoded}`, 'https://arxiv.org/');
  if (u.hostname !== 'arxiv.org') return null;
  return u.toString();
}

function cleanLatexAltText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^\$+|\$+$/g, '')
    .trim();
}

function serializeInline($: cheerio.CheerioAPI, root: cheerio.Cheerio<AnyNode>): string {
  let out = '';
  root.contents().each((_idx, node) => {
    if (node.type === 'text') {
      out += node.data || '';
      return;
    }
    if (node.type !== 'tag') return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const $el = $(el);

    if (tag === 'math') {
      const alt = cleanLatexAltText($el.attr('alttext') || '');
      if (!alt) {
        out += $el.text().trim();
        return;
      }
      const isDisplay = ($el.attr('display') || '').toLowerCase() === 'block';
      out += isDisplay ? `\n\n$$\n${alt}\n$$\n\n` : `$${alt}$`;
      return;
    }
    if (tag === 'br') {
      out += ' ';
      return;
    }
    if (tag === 'code' || tag === 'tt' || $el.hasClass('ltx_font_typewriter')) {
      const txt = $el.text().trim();
      if (txt) out += `\`${txt.replace(/`/g, '')}\``;
      return;
    }
    if (tag === 'strong' || tag === 'b' || $el.hasClass('ltx_font_bold')) {
      const inner = serializeInline($, $el).trim();
      if (inner) out += `**${inner}**`;
      return;
    }
    if (tag === 'em' || tag === 'i' || $el.hasClass('ltx_font_italic')) {
      const inner = serializeInline($, $el).trim();
      if (inner) out += `*${inner}*`;
      return;
    }
    if (tag === 'sup') {
      const inner = serializeInline($, $el).trim();
      if (inner) out += `^${inner}`;
      return;
    }
    if (tag === 'sub') {
      const inner = serializeInline($, $el).trim();
      if (inner) out += `_${inner}`;
      return;
    }
    if (tag === 'script' || tag === 'style' || tag === 'nav' || $el.hasClass('ltx_note_mark')) {
      return;
    }
    // Unwrap links/spans cleanly without keeping URLs
    out += serializeInline($, $el);
  });
  return out.replace(/[ \t]{2,}/g, ' ');
}

function convertEquationTable($: cheerio.CheerioAPI, $table: cheerio.Cheerio<Element>): string {
  const rows: string[] = [];
  $table.find('tr.ltx_equation, tr.ltx_eqn_row').each((_i, tr) => {
    const $tr = $(tr);
    const eqParts: string[] = [];
    $tr.find('math[alttext]').each((_j, m) => {
      const alt = cleanLatexAltText($(m).attr('alttext') || '');
      if (alt) eqParts.push(alt);
    });
    const tagText = $tr.find('.ltx_tag_equation, .ltx_eqn_eqno').first().text().trim();
    if (eqParts.length > 0) {
      const joined = eqParts.join(' ');
      rows.push(tagText ? `${joined} \\qquad ${tagText}` : joined);
    }
  });
  if (rows.length === 0) return '';
  if (rows.length === 1) {
    return `$$\n${rows[0]}\n$$`;
  }
  return `$$\n\\begin{aligned}\n${rows.join(' \\\\\n')}\n\\end{aligned}\n$$`;
}

function convertTabularToGfm($: cheerio.CheerioAPI, $table: cheerio.Cheerio<Element>): string {
  const rows: string[][] = [];
  const rowSelector = $table.is('table') ? 'tr' : '.ltx_tr';
  const cellSelector = $table.is('table') ? 'th, td' : '.ltx_th, .ltx_td';

  $table.find(rowSelector).each((_i, tr) => {
    const cells: string[] = [];
    $(tr)
      .children(cellSelector)
      .each((_j, cell) => {
        const $cell = $(cell);
        const text = serializeInline($, $cell).replace(/\s+/g, ' ').trim();
        const colspan = Math.max(1, Math.min(8, Number($cell.attr('colspan') || 1) || 1));
        cells.push(escapeMarkdownTableCell(text));
        for (let c = 1; c < colspan; c++) cells.push('');
      });
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  });
  if (rows.length < 2) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount < 2 || colCount > 20) return '';

  const padRow = (r: string[]) =>
    `| ${Array.from({ length: colCount }, (_, c) => r[c] ?? '').join(' | ')} |`;
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  return [padRow(rows[0]), sep, ...rows.slice(1).map(padRow)].join('\n');
}

/**
 * Converts an official arXiv LaTeXML HTML5 page into clean Scientific Markdown with
 * literal KaTeX-validated LaTeX formulas and GFM tables. Returns null if the HTML is
 * not a valid arXiv LaTeXML document.
 */
export function convertArxivLaTeXmlToMarkdown(html: string): {
  markdown: string;
  formulaCount: number;
  invalidFormulaCount: number;
  tableCount: number;
} | null {
  if (!html || html.length < 500) return null;
  if (!/ltx_document|ltx_page_main|ltx_title/i.test(html)) return null;

  const $ = cheerio.load(html);
  const $root = $('article.ltx_document').first();
  const $doc = $root.length > 0 ? $root : $('.ltx_page_main').first();
  if ($doc.length === 0) return null;

  // Remove navigation, headers/footers, and LaTeXML metadata boilerplate
  $doc.find('nav, script, style, .ltx_page_header, .ltx_page_footer, .ltx_dates, .ltx_pagination').remove();

  const blocks: string[] = [];
  let tableCount = 0;

  const walkBlock = ($node: cheerio.Cheerio<Element>) => {
    $node.children().each((_idx, child) => {
      if (child.type !== 'tag') return;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      const $el = $(el);

      if (/^h[1-6]$/.test(tag)) {
        const level = Math.min(6, Math.max(1, Number(tag.slice(1))));
        const text = serializeInline($, $el).replace(/\s+/g, ' ').trim();
        if (text) blocks.push(`${'#'.repeat(level)} ${text}`);
        return;
      }

      if (tag === 'table' && ($el.hasClass('ltx_equation') || $el.hasClass('ltx_equationgroup') || $el.hasClass('ltx_eqn_table'))) {
        const eqMd = convertEquationTable($, $el);
        if (eqMd) blocks.push(eqMd);
        return;
      }

      if (tag === 'figure' && $el.hasClass('ltx_table')) {
        const caption = serializeInline($, $el.find('figcaption').first()).replace(/\s+/g, ' ').trim();
        if (caption) blocks.push(`**${caption}**`);
        let foundInFigure = 0;
        $el.find('table.ltx_tabular, div.ltx_tabular, table').each((_ti, tbl) => {
          const $tbl = $(tbl);
          if ($tbl.parents('table.ltx_tabular, div.ltx_tabular').length > 0) return;
          const gfm = convertTabularToGfm($, $tbl);
          if (gfm) {
            blocks.push(gfm);
            tableCount++;
            foundInFigure++;
          }
        });
        if (foundInFigure === 0) {
          const fallbackText = $el.clone().find('figcaption').remove().end().text().replace(/\s+/g, ' ').trim();
          if (fallbackText) blocks.push(fallbackText);
        }
        return;
      }

      if ((tag === 'table' || tag === 'div') && $el.hasClass('ltx_tabular')) {
        const gfm = convertTabularToGfm($, $el);
        if (gfm) {
          blocks.push(gfm);
          tableCount++;
        }
        return;
      }

      if (tag === 'figure' && $el.hasClass('ltx_figure')) {
        const caption = serializeInline($, $el.find('figcaption').first()).replace(/\s+/g, ' ').trim();
        if (caption) blocks.push(`> **${caption}**`);
        return;
      }

      if (tag === 'p' || $el.hasClass('ltx_para')) {
        // Check if ltx_para wraps an equation table or tabular directly
        if ($el.find('table.ltx_equation, table.ltx_equationgroup, table.ltx_eqn_table, table.ltx_tabular').length > 0) {
          walkBlock($el);
          return;
        }
        const text = serializeInline($, $el).replace(/\s+/g, ' ').trim();
        if (text) blocks.push(text);
        return;
      }

      if (tag === 'ul' || tag === 'ol') {
        const listLines: string[] = [];
        $el.children('li').each((liIdx, li) => {
          const text = serializeInline($, $(li)).replace(/\s+/g, ' ').trim();
          if (text) {
            listLines.push(tag === 'ol' ? `${liIdx + 1}. ${text}` : `- ${text}`);
          }
        });
        if (listLines.length > 0) blocks.push(listLines.join('\n'));
        return;
      }

      if ($el.hasClass('ltx_abstract')) {
        blocks.push('## Abstract');
        walkBlock($el);
        return;
      }

      if ($el.hasClass('ltx_bibliography')) {
        blocks.push('## References');
        $el.find('li.ltx_bibitem').each((_bi, bi) => {
          const text = serializeInline($, $(bi)).replace(/\s+/g, ' ').trim();
          if (text) blocks.push(`- ${text}`);
        });
        return;
      }

      // Recurse into structural containers (section, div, article, blockquote)
      walkBlock($el);
    });
  };

  walkBlock($doc as cheerio.Cheerio<Element>);

  const rawMarkdown = blocks
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (rawMarkdown.length < 200) return null;

  const validated = postProcessScientificMarkdown(rawMarkdown);
  return {
    markdown: validated.markdown,
    formulaCount: validated.totalFormulas,
    invalidFormulaCount: validated.invalidFormulas,
    tableCount,
  };
}
