import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { ListTree } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import {
  createIdAllocator,
  currentOutlineId,
  outlineFromHeadings,
  plainHeadingText,
  READER_WIDTH_PX,
  type OutlineEntry,
  type ReaderPrefs,
} from '../utils/readerOutline';

interface MarkdownReaderProps {
  markdown: string;
  prefs: ReaderPrefs;
  /** Optional local PDF blob used to render `#papyr-figure:page=P&bbox=...` crops on demand at 2x HiDPI. */
  pdfBlob?: Blob | null;
  onOutlineChange?: (entries: OutlineEntry[]) => void;
  /** Called with the id of the section that is currently at the top of the reading area. */
  onActiveHeadingChange?: (id: string | null) => void;
  /** Id the reader should scroll to (set by the outline). `nonce` lets the same id be requested twice. */
  jumpTo: { id: string; nonce: number } | null;
  outline: OutlineEntry[];
  activeHeadingId: string | null;
  outlineOpen: boolean;
  onJump: (id: string) => void;
  onCloseOutline: () => void;
  isNarrow: boolean;
}

function nodeText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (React.isValidElement(node)) return nodeText((node.props as { children?: React.ReactNode }).children);
  return '';
}

const PAPYR_FIGURE_RE =
  /^#papyr-figure:page=(\d+)&bbox=([0-9.]+),([0-9.]+),([0-9.]+),([0-9.]+)$/;

type PdfJsModule = typeof import('pdfjs-dist');
type PdfDocProxy = Awaited<ReturnType<PdfJsModule['getDocument']>['promise']>;

let pdfJsPromise: Promise<PdfJsModule> | null = null;
const pdfDocCache = new WeakMap<Blob, Promise<PdfDocProxy>>();

async function loadBrowserPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      const [pdfjs, workerMod] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
      return pdfjs;
    })();
  }
  return pdfJsPromise;
}

function getCachedPdfDoc(blob: Blob): Promise<PdfDocProxy> {
  const existing = pdfDocCache.get(blob);
  if (existing) return existing;
  const created = (async () => {
    const pdfjs = await loadBrowserPdfJs();
    const data = new Uint8Array(await blob.arrayBuffer());
    return pdfjs.getDocument({ data }).promise;
  })();
  pdfDocCache.set(blob, created);
  return created;
}

const PdfFigureCrop: React.FC<{
  pdfBlob: Blob;
  pageNumber: number;
  bbox: [number, number, number, number];
  alt: string;
}> = ({ pdfBlob, pageNumber, bbox, alt }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [bx0, by0, bx1, by1] = bbox;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          obs.disconnect();
        }
      },
      { rootMargin: '250px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setStatus('loading');

    (async () => {
      try {
        const doc = await getCachedPdfDoc(pdfBlob);
        if (cancelled || pageNumber < 1 || pageNumber > doc.numPages) {
          if (!cancelled) setStatus('error');
          return;
        }
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const scale = Math.min(2.2, Math.max(1.6, window.devicePixelRatio || 2));
        const viewport = page.getViewport({ scale });
        const fullCanvas = document.createElement('canvas');
        fullCanvas.width = Math.ceil(viewport.width);
        fullCanvas.height = Math.ceil(viewport.height);
        const fullCtx = fullCanvas.getContext('2d');
        if (!fullCtx) throw new Error('2D context unavailable');

        await page.render({ canvas: fullCanvas, canvasContext: fullCtx, viewport }).promise;
        if (cancelled) return;

        const sx = Math.max(0, Math.floor(bx0 * fullCanvas.width));
        const sy = Math.max(0, Math.floor(by0 * fullCanvas.height));
        const sw = Math.max(1, Math.min(fullCanvas.width - sx, Math.ceil((bx1 - bx0) * fullCanvas.width)));
        const sh = Math.max(1, Math.min(fullCanvas.height - sy, Math.ceil((by1 - by0) * fullCanvas.height)));

        const target = canvasRef.current;
        if (!target) return;
        target.width = sw;
        target.height = sh;
        const targetCtx = target.getContext('2d');
        if (!targetCtx) throw new Error('Target 2D context unavailable');
        targetCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        fullCanvas.width = 0;
        fullCanvas.height = 0;
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, pdfBlob, pageNumber, bx0, by0, bx1, by1]);

  if (status === 'error') return null;

  return (
    <figure
      ref={containerRef}
      className="my-4 p-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] flex flex-col items-center gap-2"
    >
      {status !== 'ready' && (
        <div className="w-full h-32 rounded bg-[#F1F5F9] animate-pulse flex items-center justify-center text-xs text-[#64748B]">
          {alt || `Fig. (p. ${pageNumber})`}
        </div>
      )}
      <canvas
        ref={canvasRef}
        aria-label={alt}
        className={`max-w-full h-auto rounded bg-white shadow-xs ${status === 'ready' ? 'block' : 'hidden'}`}
      />
    </figure>
  );
};

/**
 * Rendered Markdown with a clickable outline. Reading comfort first: proportional font in tables, sticky
 * table headers, zoom and a width the user chooses (laptop screens get the full width on request).
 */
export const MarkdownReader: React.FC<MarkdownReaderProps> = ({
  markdown,
  prefs,
  pdfBlob,
  onOutlineChange,
  onActiveHeadingChange,
  jumpTo,
  outline,
  activeHeadingId,
  outlineOpen,
  onJump,
  onCloseOutline,
  isNarrow,
}) => {
  const { pick } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);

  // Ids are handed out in document order. The allocator lives in a ref and is reset on every render pass of this
  // component, so a re-render (or React strict mode) of the same document always yields the same ids.
  const allocatorRef = useRef(createIdAllocator());
  allocatorRef.current = createIdAllocator();
  const components = useMemo(() => {
    const allocate = (text: string) => allocatorRef.current(text);
    const heading =
      (Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', cls: string) =>
      ({ children }: { children?: React.ReactNode }) => {
        const text = plainHeadingText(nodeText(children));
        const id = allocate(text || 'secao');
        return React.createElement(Tag, { id: `md-${id}`, className: `scroll-mt-4 ${cls}` }, children);
      };
    return {
      h1: heading('h1', 'text-[1.6em] font-semibold text-[#0F172A] tracking-tight pt-3 pb-2 border-b border-[#E2E8F0]'),
      h2: heading('h2', 'text-[1.3em] font-semibold text-[#0F172A] pt-5 pb-1.5 border-b border-[#F1F5F9]'),
      h3: heading('h3', 'text-[1.12em] font-semibold text-[#0F172A] pt-4'),
      h4: heading('h4', 'text-[1em] font-semibold text-[#334155] pt-3'),
      h5: heading('h5', 'text-[1em] font-medium text-[#334155] pt-2'),
      h6: heading('h6', 'text-[0.95em] font-medium text-[#475569] pt-2'),
      p: ({ children }: { children?: React.ReactNode }) => (
        <p className="leading-[1.75] text-[#1E293B] break-words">{children}</p>
      ),
      ul: ({ children }: { children?: React.ReactNode }) => (
        <ul className="list-disc pl-6 space-y-1.5 text-[#1E293B]">{children}</ul>
      ),
      ol: ({ children }: { children?: React.ReactNode }) => (
        <ol className="list-decimal pl-6 space-y-1.5 text-[#1E293B]">{children}</ol>
      ),
      li: ({ children }: { children?: React.ReactNode }) => <li className="leading-[1.65]">{children}</li>,
      blockquote: ({ children }: { children?: React.ReactNode }) => (
        <blockquote className="px-4 py-3 rounded-md bg-[#F8FAFC] border-l-4 border-[#CBD5E1] text-[#334155]">
          {children}
        </blockquote>
      ),
      table: ({ children }: { children?: React.ReactNode }) => (
        <div className="my-5 max-h-[70vh] overflow-auto border border-[#E2E8F0] rounded-md bg-white">
          <table className="min-w-full border-collapse text-[0.88em] leading-snug text-left">{children}</table>
        </div>
      ),
      thead: ({ children }: { children?: React.ReactNode }) => (
        <thead className="sticky top-0 z-10 bg-[#F1F5F9] text-[#1E293B] shadow-[0_1px_0_#CBD5E1]">{children}</thead>
      ),
      tbody: ({ children }: { children?: React.ReactNode }) => (
        <tbody className="divide-y divide-[#E2E8F0]">{children}</tbody>
      ),
      tr: ({ children }: { children?: React.ReactNode }) => <tr className="even:bg-[#F8FAFC]">{children}</tr>,
      th: ({ children }: { children?: React.ReactNode }) => (
        <th className="px-3 py-2 font-semibold align-bottom min-w-[5rem]">{children}</th>
      ),
      td: ({ children }: { children?: React.ReactNode }) => (
        <td className="px-3 py-2 text-[#0F172A] align-top min-w-[5rem]">{children}</td>
      ),
      pre: ({ children }: { children?: React.ReactNode }) => (
        <pre className="p-3.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] overflow-x-auto text-[0.85em] font-mono leading-relaxed text-[#0F172A]">
          {children}
        </pre>
      ),
      code: ({ className, children, ...props }: { className?: string; children?: React.ReactNode }) =>
        className ? (
          <code className={className} {...props}>
            {children}
          </code>
        ) : (
          <code className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#0F172A] font-mono text-[0.85em]" {...props}>
            {children}
          </code>
        ),
      a: ({ children }: { children?: React.ReactNode }) => <span className="break-words">{children}</span>,
      img: ({ src, alt }: { src?: string; alt?: string }) => {
        const match = typeof src === 'string' ? src.match(PAPYR_FIGURE_RE) : null;
        if (match) {
          if (!pdfBlob) return null;
          const pageNumber = Number(match[1]);
          const bbox: [number, number, number, number] = [
            Number(match[2]),
            Number(match[3]),
            Number(match[4]),
            Number(match[5]),
          ];
          return <PdfFigureCrop pdfBlob={pdfBlob} pageNumber={pageNumber} bbox={bbox} alt={alt || ''} />;
        }
        return null;
      },
      hr: () => <hr className="my-5 border-[#E2E8F0]" />,
    };
  }, [pdfBlob]);

  // After each render of the document: report the outline that is really in the DOM.
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'));
    const { entries } = outlineFromHeadings(
      nodes.map((n) => ({ level: Number(n.tagName.slice(1)), text: n.textContent || '' }))
    );
    onOutlineChange?.(entries);
  }, [markdown, onOutlineChange]);

  // Track which section is at the top while scrolling.
  const updateActive = useCallback(() => {
    const scroller = scrollRef.current;
    const root = articleRef.current;
    if (!scroller || !root) return;
    const base = scroller.getBoundingClientRect().top;
    const positions = outline
      .map((o) => {
        const el = document.getElementById(`md-${o.id}`);
        return el ? { id: o.id, top: el.getBoundingClientRect().top - base } : null;
      })
      .filter((p): p is { id: string; top: number } => p !== null);
    onActiveHeadingChange?.(currentOutlineId(positions, 0));
  }, [outline, onActiveHeadingChange]);

  useEffect(() => {
    updateActive();
  }, [updateActive, markdown, prefs.zoom, prefs.width]);

  useEffect(() => {
    if (!jumpTo) return;
    document.getElementById(`md-${jumpTo.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [jumpTo]);

  const showSidebar = prefs.showOutline && outline.length > 1 && !isNarrow;
  const showDrawer = outlineOpen && outline.length > 1 && isNarrow;

  const outlineList = (
    <nav aria-label={pick('Índice do documento', 'Document outline')} className="py-2">
      <ul className="space-y-0.5">
        {outline.map((o) => (
          <li key={o.id}>
            <button
              type="button"
              onClick={() => {
                onJump(o.id);
                if (isNarrow) onCloseOutline();
              }}
              title={o.text}
              style={{ paddingLeft: `${0.5 + (o.level - 1) * 0.75}rem` }}
              className={`w-full text-left pr-2 py-1 text-[12.5px] leading-snug rounded-r transition-colors border-l-2 ${
                activeHeadingId === o.id
                  ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1E3A8A] font-medium'
                  : 'border-transparent text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]'
              } ${o.level === 1 ? 'font-semibold' : ''}`}
            >
              <span className="line-clamp-2">{o.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );

  return (
    <div className="flex-1 min-h-0 flex relative">
      {showSidebar && (
        <aside className="w-64 shrink-0 border-r border-[#E2E8F0] bg-[#F8FAFC] overflow-y-auto">
          <div className="px-3 pt-3 pb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
            <ListTree className="w-3.5 h-3.5" />
            {pick('Índice', 'Outline')}
          </div>
          {outlineList}
        </aside>
      )}

      {showDrawer && (
        <>
          <button
            type="button"
            aria-label={pick('Fechar índice', 'Close outline')}
            className="absolute inset-0 z-20 bg-[#0F172A]/30"
            onClick={onCloseOutline}
          />
          <aside className="absolute left-0 top-0 bottom-0 z-30 w-72 max-w-[85%] bg-white border-r border-[#E2E8F0] shadow-lg overflow-y-auto">
            <div className="px-3 pt-3 pb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
              <ListTree className="w-3.5 h-3.5" />
              {pick('Índice', 'Outline')}
            </div>
            {outlineList}
          </aside>
        </>
      )}

      <div
        ref={scrollRef}
        onScroll={updateActive}
        className="flex-1 min-w-0 overflow-y-auto bg-white px-4 sm:px-8 py-6"
      >
        <article
          ref={articleRef}
          style={{ fontSize: `${prefs.zoom}%`, maxWidth: READER_WIDTH_PX[prefs.width] }}
          className="mx-auto space-y-4 text-[15px]"
        >
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex]}
            components={components as never}
          >
            {markdown}
          </ReactMarkdown>
        </article>
      </div>
    </div>
  );
};
