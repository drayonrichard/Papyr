/**
 * Pure helpers for the document reader (RawArticleViewerModal): outline extraction and reading preferences.
 * No React or DOM access here so they can be unit tested in Node.
 */

export interface OutlineEntry {
  /** Stable id also used as the anchor on the rendered heading. */
  id: string;
  level: 1 | 2 | 3 | 4;
  text: string;
  /** 1-based line in the Markdown source (used to jump in the source view). */
  line: number;
}

export type ReaderWidth = 'narrow' | 'normal' | 'wide' | 'full';

export interface ReaderPrefs {
  /** Text zoom in percent. */
  zoom: number;
  width: ReaderWidth;
  showOutline: boolean;
}

export const READER_ZOOM_MIN = 80;
export const READER_ZOOM_MAX = 180;
export const READER_ZOOM_STEP = 10;
export const READER_PREFS_STORAGE_KEY = 'papyr.reader.prefs.v1';

export const DEFAULT_READER_PREFS: ReaderPrefs = { zoom: 110, width: 'normal', showOutline: true };

export const READER_WIDTH_PX: Record<ReaderWidth, string> = {
  narrow: '40rem',
  normal: '52rem',
  wide: '72rem',
  full: '100%',
};

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_READER_PREFS.zoom;
  const stepped = Math.round(zoom / READER_ZOOM_STEP) * READER_ZOOM_STEP;
  return Math.min(READER_ZOOM_MAX, Math.max(READER_ZOOM_MIN, stepped));
}

export function sanitizeReaderPrefs(raw: unknown): ReaderPrefs {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<ReaderPrefs>;
  const width: ReaderWidth =
    input.width === 'narrow' || input.width === 'normal' || input.width === 'wide' || input.width === 'full'
      ? input.width
      : DEFAULT_READER_PREFS.width;
  return {
    zoom: typeof input.zoom === 'number' ? clampZoom(input.zoom) : DEFAULT_READER_PREFS.zoom,
    width,
    showOutline: typeof input.showOutline === 'boolean' ? input.showOutline : DEFAULT_READER_PREFS.showOutline,
  };
}

/** Slug of a heading text, stable across renders (ASCII, lowercase, hyphenated). */
export function slugifyHeading(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'secao';
}

/** Plain text of a Markdown inline fragment (drops emphasis, code ticks, links and math delimiters). */
export function plainHeadingText(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\$+/g, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Hands out unique ids: a repeated heading gets a numeric suffix ("results", "results-2", ...). */
export function createIdAllocator(): (text: string) => string {
  const used = new Map<string, number>();
  return (text: string) => {
    const base = slugifyHeading(text);
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen + 1}`;
  };
}

/**
 * Outline of headings that were already rendered (read from the DOM, so it always matches what the user sees,
 * including setext headings). `ids[i]` belongs to `items[i]`; `entries` only keeps headings with text.
 */
export function outlineFromHeadings(items: Array<{ level: number; text: string }>): {
  ids: string[];
  entries: OutlineEntry[];
} {
  const allocate = createIdAllocator();
  const ids: string[] = [];
  const entries: OutlineEntry[] = [];
  items.forEach((item, index) => {
    const text = plainHeadingText(item.text);
    const id = allocate(text || 'secao');
    ids.push(id);
    if (!text || isNoiseHeading(text)) return;
    const level = Math.min(4, Math.max(1, Math.round(item.level))) as 1 | 2 | 3 | 4;
    entries.push({ id, level, text, line: index + 1 });
  });
  return { ids, entries };
}

/**
 * Headings of a Markdown source, ignoring fenced code blocks. Ids are made unique with a numeric suffix so
 * two sections called "Introduction" can both be linked.
 */
export function extractOutline(markdown: string, maxEntries = 400): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const allocate = createIdAllocator();
  let fence: string | null = null;
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length && entries.length < maxEntries; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = line.match(/^(#{1,4})\s+(.+?)\s*$/);
    if (!m) continue;
    const text = plainHeadingText(m[2]);
    if (!text) continue;
    entries.push({
      id: allocate(text),
      level: m[1].length as 1 | 2 | 3 | 4,
      text,
      line: i + 1,
    });
  }
  return entries;
}

/** Page markers like "## Page 3" or "--- Página 3 ---" are noise in an outline: keep only real headings. */
export function isNoiseHeading(text: string): boolean {
  return /^(page|página|pagina|pág\.?)\s*\d+$/i.test(text.trim());
}

/** Id of the outline entry that is "current" given the vertical positions of the headings (top-down, in px). */
export function currentOutlineId(
  positions: Array<{ id: string; top: number }>,
  viewportOffset: number
): string | null {
  let current: string | null = null;
  for (const p of positions) {
    if (p.top - viewportOffset <= 8) current = p.id;
    else break;
  }
  return current ?? positions[0]?.id ?? null;
}
