// The imperative core of the PDF viewer: layout, lazy rendering, zoom, and the
// flicker-free document swap. PdfViewer.tsx owns the toolbar and hands this
// class two elements: the scroll container and the host the pages go in.
import type { PdfBox } from '@core/domain';
import type { PageViewport, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { loadDocument, type LoadedDocument } from './documents';
import { RenderQueue, type RenderJob } from './render-queue';

/** Space around and between pages, in CSS pixels. */
export const LAYOUT = { padding: 16, gap: 12 } as const;

/** CSS pixels per PDF point at 100 % ("actual size": 96 dpi over 72 points per inch). */
const CSS_PER_POINT = 96 / 72;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
/** Pages within this many viewport heights beyond the visible area are rendered ahead. */
const RENDER_AHEAD = 1;
/** Canvases further than this many viewport heights from the visible area are released. */
const KEEP = 3;
/** Upper bound on canvas pixels per page; beyond it the output scale drops below the device pixel ratio. */
const MAX_CANVAS_PIXELS = 2 ** 25;

/**
 * The mark drawn over a highlighted box. Pages are white in both themes (the
 * viewer does not invert them), so one set of colors serves light and dark:
 * the outline (#1d4ed8) has a contrast of 6.7:1 against the white page, the
 * fill is light enough to read the text under it, and a thin white halo keeps
 * the outline visible over dark figures. The shape, not the color, is the cue.
 */
export const HIGHLIGHT = {
  /** How long the mark stays, counted from when its page is drawn. */
  durationMs: 2000,
  /** The fade at the end; none when the user asks for reduced motion. */
  fadeMs: 250,
  /** CSS pixels added on each side of the box, so the outline sits around the text, not on it. */
  padPx: 3,
  /** Space kept between a box scrolled into view and the edge of the view, in CSS pixels. */
  marginPx: 32,
  outline: '#1d4ed8',
  outlineWidthPx: 2,
  fill: 'rgba(29, 78, 216, 0.12)',
  halo: '#ffffff',
} as const;

export interface HighlightRequest {
  box: PdfBox;
  token: number;
}

export interface ViewerState {
  hasDocument: boolean;
  /** A new document is being loaded or prepared off-screen. */
  loading: boolean;
  /** 1-based page at the center of the viewport. */
  page: number;
  total: number;
  /** 1 is actual size. */
  zoom: number;
  fitWidth: boolean;
}

export interface PointClick {
  page: number;
  x: number;
  y: number;
}

type ZoomMode = { kind: 'fit-width' } | { kind: 'zoom'; zoom: number };

interface Slot {
  readonly index: number;
  readonly page: PDFPageProxy;
  /** Viewport at scale 1: one CSS pixel per PDF point, page rotation applied. */
  readonly base: PageViewport;
  readonly el: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  /** Key of what the canvas shows (size and pixel ratio), or of a render that failed. */
  renderedKey: string | null;
  failedKey: string | null;
}

/** A highlight bound to the document it was asked for; `el` is set once it is drawn. */
interface Highlight {
  readonly box: PdfBox;
  readonly doc: DocView;
  readonly durationMs: number;
  el: HTMLDivElement | null;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface Layout {
  /** CSS pixels per PDF point. */
  k: number;
  tops: number[];
  widths: number[];
  heights: number[];
}

interface Anchor {
  index: number;
  /** Position within the page, as a fraction of its height. */
  fraction: number;
}

/** One loaded document and its pages, on screen or being prepared off-screen. */
class DocView {
  readonly root: HTMLDivElement;
  readonly queue = new RenderQueue(1);
  slots: Slot[] = [];
  layout: Layout = { k: 0, tops: [], widths: [], heights: [] };
  doc: PDFDocumentProxy | null = null;
  /** Called after page `index` is drawn. */
  onRendered: ((index: number) => void) | null = null;
  #destroyed = false;

  constructor(
    readonly bytes: Uint8Array,
    readonly loaded: LoadedDocument,
  ) {
    this.root = document.createElement('div');
    this.root.dataset['slot'] = 'pdf-pages';
    Object.assign(this.root.style, {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: `${LAYOUT.gap}px`,
      padding: `${LAYOUT.padding}px`,
      width: 'max-content',
      minWidth: '100%',
      boxSizing: 'border-box',
      // No text layer: a double click (locate) must not select text around the pages.
      userSelect: 'none',
    });
  }

  get destroyed(): boolean {
    return this.#destroyed;
  }

  get maxBaseWidth(): number {
    return Math.max(1, ...this.slots.map((s) => s.base.width));
  }

  build(pages: PDFPageProxy[]): void {
    this.slots = pages.map((page, index) => {
      const el = document.createElement('div');
      el.dataset['slot'] = 'pdf-page';
      el.dataset['page'] = String(index + 1);
      el.className = 'bg-white shadow-sm ring-1 ring-black/10 dark:ring-white/10';
      Object.assign(el.style, { flex: 'none', position: 'relative', overflow: 'hidden', background: '#fff' });
      return { index, page, base: page.getViewport({ scale: 1 }), el, canvas: null, renderedKey: null, failedKey: null };
    });
    this.root.replaceChildren(...this.slots.map((s) => s.el));
  }

  applyLayout(k: number): void {
    if (k === this.layout.k && this.layout.tops.length === this.slots.length) return;
    const widths = this.slots.map((s) => Math.max(1, Math.round(s.base.width * k)));
    const heights = this.slots.map((s) => Math.max(1, Math.round(s.base.height * k)));
    const tops: number[] = [];
    let y = LAYOUT.padding;
    for (const h of heights) {
      tops.push(y);
      y += h + LAYOUT.gap;
    }
    this.layout = { k, tops, widths, heights };
    for (const s of this.slots) {
      s.el.style.width = `${widths[s.index]}px`;
      s.el.style.height = `${heights[s.index]}px`;
    }
  }

  /** Total content height in CSS pixels. */
  get height(): number {
    const { tops, heights } = this.layout;
    const last = tops.length - 1;
    return last < 0 ? 0 : (tops[last] ?? 0) + (heights[last] ?? 0) + LAYOUT.padding;
  }

  get width(): number {
    return Math.max(0, ...this.layout.widths) + 2 * LAYOUT.padding;
  }

  /** The page under the content coordinate `y`, and where in it. */
  anchorAt(y: number): Anchor {
    const { tops, heights } = this.layout;
    let index = 0;
    for (let i = 0; i < tops.length; i += 1) if ((tops[i] ?? 0) <= y) index = i;
    return { index, fraction: (y - (tops[index] ?? 0)) / (heights[index] ?? 1) };
  }

  /** The content coordinate of an anchor; the page index is clamped to this document. */
  yOf(anchor: Anchor): number {
    const index = Math.min(anchor.index, this.slots.length - 1);
    return (this.layout.tops[index] ?? 0) + anchor.fraction * (this.layout.heights[index] ?? 0);
  }

  /** Indices of pages that intersect [top, bottom). */
  pagesIn(top: number, bottom: number): number[] {
    const out: number[] = [];
    const { tops, heights } = this.layout;
    for (let i = 0; i < tops.length; i += 1) {
      const t = tops[i] ?? 0;
      if (t < bottom && t + (heights[i] ?? 0) > top) out.push(i);
    }
    return out;
  }

  keyFor(index: number): string {
    return `${this.layout.widths[index]}x${this.layout.heights[index]}@${pixelRatio()}`;
  }

  needsRender(index: number): boolean {
    const slot = this.slots[index];
    const key = this.keyFor(index);
    return slot !== undefined && slot.renderedKey !== key && slot.failedKey !== key;
  }

  renderJob(index: number, priority: number): RenderJob {
    const key = this.keyFor(index);
    const width = this.layout.widths[index] ?? 1;
    const height = this.layout.heights[index] ?? 1;
    return {
      key,
      priority,
      run: async (signal) => {
        const slot = this.slots[index];
        if (!slot || this.#destroyed) return;
        const dpr = pixelRatio();
        const outputScale = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(width * outputScale));
        canvas.height = Math.max(1, Math.floor(height * outputScale));
        Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' });
        const viewport = slot.base.clone({ scale: width / slot.base.width });
        const task = slot.page.render({
          canvas,
          viewport,
          ...(outputScale === 1 ? {} : { transform: [outputScale, 0, 0, outputScale, 0, 0] }),
        });
        const cancel = () => task.cancel();
        signal.addEventListener('abort', cancel);
        try {
          await task.promise;
        } catch {
          // Cancelled, or the page failed to draw; a failed page is not retried at this size.
          if (!signal.aborted && !this.#destroyed) slot.failedKey = key;
          releaseCanvas(canvas);
          return;
        } finally {
          signal.removeEventListener('abort', cancel);
        }
        if (signal.aborted || this.#destroyed) {
          releaseCanvas(canvas);
          return;
        }
        // The old canvas (if any) is replaced in the same task: no blank frame.
        // Only the canvas: a highlight mark on the page stays.
        if (slot.canvas) {
          releaseCanvas(slot.canvas);
          slot.canvas.replaceWith(canvas);
        } else {
          slot.el.prepend(canvas);
        }
        slot.canvas = canvas;
        slot.renderedKey = key;
        slot.el.dataset['rendered'] = '';
        this.onRendered?.(index);
      },
    };
  }

  release(index: number): void {
    const slot = this.slots[index];
    if (!slot?.canvas) return;
    releaseCanvas(slot.canvas);
    slot.canvas.remove();
    slot.canvas = null;
    slot.renderedKey = null;
    delete slot.el.dataset['rendered'];
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.queue.clear();
    for (const s of this.slots) if (s.canvas) releaseCanvas(s.canvas);
    this.loaded.destroy();
  }
}

function pixelRatio(): number {
  return window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
}

/** Frees a canvas's backing store now instead of at garbage collection. */
function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * How far to scroll along one axis so that [start, end) (relative to the view,
 * whose length is `size`) is in view: 0 when it already is; else only as far as
 * needed, leaving `margin`. An extent longer than the view counts as in view
 * when its start is; else its start is brought to `margin` from the edge.
 */
function scrollDelta(start: number, end: number, size: number, margin: number): number {
  if (end - start > size - 2 * margin) return start >= 0 && start <= size - margin ? 0 : start - margin;
  if (start >= 0 && end <= size) return 0;
  return start < 0 ? start - margin : end - (size - margin);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export class ViewerController {
  readonly #scroller: HTMLElement;
  readonly #host: HTMLElement;
  readonly #onState: (s: ViewerState) => void;
  readonly #onClick: (p: PointClick) => void;
  readonly #onLocate: ((p: PointClick) => void) | null;
  readonly #canLocate: () => boolean;
  readonly #onHighlight: (page: number | null) => void;
  #highlight: Highlight | null = null;
  /** Token of the last highlight asked for; the same token again is not shown again. */
  #token: number | null = null;
  /** When a locate key was handled, to swallow the context menu the same key opens. */
  #locateKeyAt = -Infinity;
  #current: DocView | null = null;
  #pending: DocView | null = null;
  #zoom: ZoomMode = { kind: 'fit-width' };
  #frame = 0;
  #lastState = '';
  readonly #resizeObserver: ResizeObserver;
  readonly #abort = new AbortController();

  constructor(options: {
    scroller: HTMLElement;
    host: HTMLElement;
    onState(s: ViewerState): void;
    onClick(p: PointClick): void;
    onLocate?: ((p: PointClick) => void) | undefined;
    /** Whether locating is on now; when it is not (or there is no `onLocate`), double clicks and the locate keys do nothing. */
    canLocate?: (() => boolean) | undefined;
    /** The page a highlight was just shown on, or null when no highlight is shown any more. */
    onHighlight?: ((page: number | null) => void) | undefined;
  }) {
    this.#scroller = options.scroller;
    this.#host = options.host;
    this.#onState = options.onState;
    this.#onClick = options.onClick;
    this.#onLocate = options.onLocate ?? null;
    this.#canLocate = options.canLocate ?? (() => true);
    this.#onHighlight = options.onHighlight ?? (() => undefined);
    const signal = this.#abort.signal;
    this.#scroller.addEventListener('scroll', () => this.#schedule(), { passive: true, signal });
    this.#host.addEventListener('click', (e) => this.#click(e), { signal });
    this.#host.addEventListener('dblclick', (e) => this.#doubleClick(e), { signal });
    this.#scroller.addEventListener('keydown', (e) => this.#keydown(e), { signal });
    this.#scroller.addEventListener(
      'contextmenu',
      (e) => {
        if (performance.now() - this.#locateKeyAt < 1000) e.preventDefault();
      },
      { signal },
    );
    this.#resizeObserver = new ResizeObserver(() => this.#relayout('top'));
    this.#resizeObserver.observe(this.#scroller);
    this.#emit();
  }

  /** Shows `bytes`. The current document stays on screen until the new one's visible pages are drawn. */
  setPdf(bytes: Uint8Array | null): void {
    if (bytes === null) {
      this.#clearHighlight();
      this.#dropPending();
      this.#current?.destroy();
      this.#current = null;
      this.#host.replaceChildren();
      this.#emit();
      return;
    }
    // Same bytes as the document already being loaded: keep loading it.
    if (this.#pending && sameBytes(this.#pending.bytes, bytes)) return;
    this.#dropPending();
    // Same bytes as the document on screen: nothing to load.
    if (this.#current && sameBytes(this.#current.bytes, bytes)) {
      this.#emit();
      return;
    }
    const view = new DocView(bytes.slice(), loadDocument(bytes));
    this.#pending = view;
    this.#emit();
    void this.#prepare(view);
  }

  /**
   * Shows `request` once per token: scrolls its box into view (only as far as
   * needed) and marks it for `durationMs` (Infinity holds it). The box belongs
   * to the newest document given to `setPdf`: if that one is still being
   * prepared, the mark waits for it to be swapped in, and is dropped if another
   * document replaces it first. A mark on screen goes away with its document.
   * `null` removes the mark at once. Never moves the focus.
   */
  setHighlight(request: HighlightRequest | null, durationMs: number = HIGHLIGHT.durationMs): void {
    if (request === null) {
      this.#token = null;
      this.#clearHighlight();
      return;
    }
    if (request.token === this.#token) return;
    this.#token = request.token;
    this.#clearHighlight();
    const doc = this.#pending ?? this.#current;
    if (!doc) return;
    this.#highlight = { box: { ...request.box }, doc, durationMs, el: null, timer: undefined };
    if (doc === this.#current) this.#showHighlight();
  }

  /** Reports, through `onLocate`, the PDF point at the center of the view (clamped to the page there). */
  locateCenter(): void {
    const view = this.#current;
    if (!view || !this.#onLocate || !this.#canLocate() || view.slots.length === 0) return;
    const s = this.#scroller;
    const r = s.getBoundingClientRect();
    const cx = r.left + s.clientLeft + s.clientWidth / 2;
    const cy = r.top + s.clientTop + s.clientHeight / 2;
    const slot = view.slots[view.anchorAt(s.scrollTop + s.clientHeight / 2).index];
    if (!slot) return;
    const rect = slot.el.getBoundingClientRect();
    this.#onLocate(this.#pointIn(slot, rect, clamp(cx, rect.left, rect.right), clamp(cy, rect.top, rect.bottom)));
  }

  zoomIn(): void {
    const z = this.#currentZoom();
    this.#setZoom(ZOOM_STEPS.find((s) => s > z * 1.001) ?? MAX_ZOOM);
  }

  zoomOut(): void {
    const z = this.#currentZoom();
    this.#setZoom([...ZOOM_STEPS].reverse().find((s) => s < z * 0.999) ?? MIN_ZOOM);
  }

  fitWidth(): void {
    this.#zoom = { kind: 'fit-width' };
    this.#relayout('center');
  }

  destroy(): void {
    this.#abort.abort();
    this.#resizeObserver.disconnect();
    cancelAnimationFrame(this.#frame);
    this.#clearHighlight();
    this.#dropPending();
    this.#current?.destroy();
    this.#current = null;
  }

  #setZoom(zoom: number): void {
    this.#zoom = { kind: 'zoom', zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) };
    this.#relayout('center');
  }

  #currentZoom(): number {
    const view = this.#current;
    return view ? this.#kFor(view) / CSS_PER_POINT : this.#zoom.kind === 'zoom' ? this.#zoom.zoom : 1;
  }

  /** CSS pixels per PDF point for `view` under the current zoom mode and viewer width. */
  #kFor(view: DocView): number {
    if (this.#zoom.kind === 'zoom') return this.#zoom.zoom * CSS_PER_POINT;
    const available = this.#scroller.clientWidth - 2 * LAYOUT.padding;
    const k = Math.max(1, available) / view.maxBaseWidth;
    return Math.min(MAX_ZOOM * CSS_PER_POINT, Math.max(MIN_ZOOM * CSS_PER_POINT, k));
  }

  /** Re-lays out the current document for the zoom mode, keeping the anchored point in place. */
  #relayout(keep: 'top' | 'center'): void {
    const view = this.#current;
    if (!view) return;
    const k = this.#kFor(view);
    if (k !== view.layout.k) {
      const s = this.#scroller;
      const dy = keep === 'center' ? s.clientHeight / 2 : 0;
      const dx = keep === 'center' ? s.clientWidth / 2 : 0;
      const anchor = view.anchorAt(s.scrollTop + dy);
      const xFraction = (s.scrollLeft + dx) / Math.max(1, view.width);
      view.applyLayout(k);
      s.scrollTop = view.yOf(anchor) - dy;
      s.scrollLeft = xFraction * view.width - dx;
    }
    this.#update();
  }

  #schedule(): void {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#update();
    });
  }

  /** Renders what is near the viewport, releases what is far, and reports the page. */
  #update(): void {
    const view = this.#current;
    if (view) {
      const s = this.#scroller;
      const top = s.scrollTop;
      const h = Math.max(1, s.clientHeight);
      const center = top + h / 2;
      const visible = view.pagesIn(top, top + h);
      const ahead = view.pagesIn(top - RENDER_AHEAD * h, top + h + RENDER_AHEAD * h);
      const jobs: RenderJob[] = [];
      for (const i of ahead) {
        if (!view.needsRender(i)) continue;
        const pageCenter = (view.layout.tops[i] ?? 0) + (view.layout.heights[i] ?? 0) / 2;
        const distance = Math.abs(pageCenter - center);
        jobs.push(view.renderJob(i, (visible.includes(i) ? 0 : 1e6) + distance));
      }
      view.queue.want(jobs);
      const keep = new Set(view.pagesIn(top - KEEP * h, top + h + KEEP * h));
      for (const slot of view.slots) if (!keep.has(slot.index)) view.release(slot.index);
    }
    this.#emit();
  }

  #emit(): void {
    const view = this.#current;
    let state: ViewerState;
    if (!view) {
      state = { hasDocument: false, loading: this.#pending !== null, page: 0, total: 0, zoom: this.#currentZoom(), fitWidth: this.#zoom.kind === 'fit-width' };
    } else {
      const s = this.#scroller;
      const page = view.anchorAt(s.scrollTop + s.clientHeight / 2).index + 1;
      state = { hasDocument: true, loading: this.#pending !== null, page, total: view.slots.length, zoom: view.layout.k / CSS_PER_POINT, fitWidth: this.#zoom.kind === 'fit-width' };
    }
    const key = JSON.stringify(state);
    if (key === this.#lastState) return;
    this.#lastState = key;
    this.#onState(state);
  }

  #dropPending(): void {
    if (this.#pending && this.#highlight?.doc === this.#pending) this.#clearHighlight();
    this.#pending?.destroy();
    this.#pending = null;
  }

  /**
   * Loads `view` off-screen, renders the pages that will be visible once it
   * replaces the current document, then swaps it in. Rechecks the target after
   * every round of rendering, because the user may scroll or zoom meanwhile.
   */
  async #prepare(view: DocView): Promise<void> {
    try {
      view.doc = await view.loaded.promise;
      const doc = view.doc;
      const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
      if (this.#pending !== view) return;
      view.build(pages);
    } catch {
      // Not a PDF, or superseded: keep showing the current document.
      if (this.#pending === view) {
        this.#dropPending();
        this.#emit();
      }
      return;
    }
    while (this.#pending === view) {
      const target = this.#targetFor(view);
      const missing = target.visible.filter((i) => view.needsRender(i));
      if (missing.length === 0) {
        this.#commit(view, target);
        return;
      }
      view.queue.want(missing.map((i, order) => view.renderJob(i, order)));
      await view.queue.idle();
    }
  }

  /** Where `view` will be scrolled when it is swapped in, and which of its pages will be visible. */
  #targetFor(view: DocView): { scrollTop: number; scrollLeft: number; visible: number[] } {
    view.applyLayout(this.#kFor(view));
    const s = this.#scroller;
    const h = s.clientHeight;
    const current = this.#current;
    let scrollTop = 0;
    let scrollLeft = 0;
    if (current) {
      scrollTop = view.yOf(current.anchorAt(s.scrollTop));
      scrollLeft = s.scrollLeft;
    }
    scrollTop = Math.max(0, Math.min(scrollTop, view.height - h));
    scrollLeft = Math.max(0, Math.min(scrollLeft, view.width - s.clientWidth));
    return { scrollTop, scrollLeft, visible: view.pagesIn(scrollTop, scrollTop + Math.max(1, h)) };
  }

  /** Replaces the current document with `view` in one synchronous step. */
  #commit(view: DocView, target: { scrollTop: number; scrollLeft: number }): void {
    const old = this.#current;
    this.#pending = null;
    this.#current = view;
    this.#host.replaceChildren(view.root);
    this.#scroller.scrollTop = target.scrollTop;
    this.#scroller.scrollLeft = target.scrollLeft;
    old?.destroy();
    view.onRendered = (index) => this.#pageDrawn(view, index);
    this.#update();
    // A mark on the old document went with it; one waiting for this document is shown now.
    if (this.#highlight?.doc === view) this.#showHighlight();
    else this.#clearHighlight();
  }

  /** Draws the highlight bound to the current document, scrolls it into view and announces it. */
  #showHighlight(): void {
    const h = this.#highlight;
    const view = this.#current;
    if (!h || !view || h.doc !== view || h.el) return;
    const slot = view.slots[h.box.page - 1];
    if (!slot) {
      this.#highlight = null;
      return;
    }
    const { base } = slot;
    // Two opposite corners through the page's transform (rotation, MediaBox origin, y flip).
    const [x1, y1] = base.convertToViewportPoint(h.box.x, h.box.y) as [number, number];
    const [x2, y2] = base.convertToViewportPoint(h.box.x + h.box.width, h.box.y + h.box.height) as [number, number];
    const left = clamp(Math.min(x1, x2), 0, base.width);
    const right = clamp(Math.max(x1, x2), 0, base.width);
    const top = clamp(Math.min(y1, y2), 0, base.height);
    const bottom = clamp(Math.max(y1, y2), 0, base.height);
    const pct = (v: number, of: number) => `${(v / of) * 100}%`;
    const pad = HIGHLIGHT.padPx;
    const el = document.createElement('div');
    el.dataset['slot'] = 'pdf-highlight';
    el.dataset['state'] = 'shown';
    el.setAttribute('aria-hidden', 'true');
    // Positioned in fractions of the page, so it follows every zoom with no work.
    Object.assign(el.style, {
      position: 'absolute',
      left: `calc(${pct(left, base.width)} - ${pad}px)`,
      top: `calc(${pct(top, base.height)} - ${pad}px)`,
      width: `calc(${pct(right - left, base.width)} + ${2 * pad}px)`,
      height: `calc(${pct(bottom - top, base.height)} + ${2 * pad}px)`,
      boxSizing: 'border-box',
      border: `${HIGHLIGHT.outlineWidthPx}px solid ${HIGHLIGHT.outline}`,
      borderRadius: '2px',
      background: HIGHLIGHT.fill,
      boxShadow: `0 0 0 1px ${HIGHLIGHT.halo}, inset 0 0 0 1px ${HIGHLIGHT.halo}`,
      pointerEvents: 'none',
      opacity: '1',
    });
    slot.el.append(el);
    h.el = el;
    this.#scrollIntoView(el);
    this.#update();
    this.#onHighlight(h.box.page);
    if (slot.canvas) this.#startTimer(h);
  }

  #pageDrawn(view: DocView, index: number): void {
    const h = this.#highlight;
    if (h?.el && h.doc === view && h.box.page - 1 === index && h.timer === undefined) this.#startTimer(h);
  }

  #startTimer(h: Highlight): void {
    if (h.timer !== undefined || !Number.isFinite(h.durationMs)) return;
    h.timer = setTimeout(() => {
      if (this.#highlight !== h || !h.el) return;
      if (prefersReducedMotion()) {
        this.#clearHighlight();
        return;
      }
      const el = h.el;
      el.dataset['state'] = 'fading';
      el.style.transition = `opacity ${HIGHLIGHT.fadeMs}ms ease-out`;
      void el.offsetWidth; // start the transition from the shown state
      el.style.opacity = '0';
      h.timer = setTimeout(() => {
        if (this.#highlight === h) this.#clearHighlight();
      }, HIGHLIGHT.fadeMs);
    }, Math.max(0, h.durationMs));
  }

  #clearHighlight(): void {
    const h = this.#highlight;
    if (!h) return;
    this.#highlight = null;
    clearTimeout(h.timer);
    if (h.el) {
      h.el.remove();
      this.#onHighlight(null);
    }
  }

  /** Scrolls the least distance that brings `el` into view, with a margin; not at all if it is in view. */
  #scrollIntoView(el: HTMLElement): void {
    const s = this.#scroller;
    const view = s.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const top = view.top + s.clientTop;
    const left = view.left + s.clientLeft;
    const dy = scrollDelta(r.top - top, r.bottom - top, s.clientHeight, Math.min(HIGHLIGHT.marginPx, s.clientHeight / 4));
    const dx = scrollDelta(r.left - left, r.right - left, s.clientWidth, Math.min(HIGHLIGHT.marginPx, s.clientWidth / 4));
    if (dy !== 0) s.scrollTop += dy;
    if (dx !== 0) s.scrollLeft += dx;
  }

  #click(event: MouseEvent): void {
    const p = this.#pointOf(event);
    if (p) this.#onClick(p);
  }

  #doubleClick(event: MouseEvent): void {
    if (!this.#onLocate || !this.#canLocate()) return;
    const p = this.#pointOf(event);
    if (p) this.#onLocate(p);
  }

  /** Shift+F10 or the context-menu key on the focused pages locates the center of the view. */
  #keydown(event: KeyboardEvent): void {
    if (!this.#onLocate || !this.#canLocate() || event.defaultPrevented) return;
    const isLocateKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey);
    if (!isLocateKey || !this.#current) return;
    event.preventDefault();
    this.#locateKeyAt = performance.now();
    this.locateCenter();
  }

  /** The PDF point under a mouse event on a page, or null when it is not on a page. */
  #pointOf(event: MouseEvent): PointClick | null {
    const view = this.#current;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-slot="pdf-page"]') : null;
    if (!view || !target) return null;
    const slot = view.slots[Number(target.dataset['page']) - 1];
    if (!slot) return null;
    return this.#pointIn(slot, target.getBoundingClientRect(), event.clientX, event.clientY);
  }

  #pointIn(slot: Slot, rect: DOMRect, clientX: number, clientY: number): PointClick {
    const viewport = slot.base.clone({ scale: rect.width / slot.base.width });
    const [x, y] = viewport.convertToPdfPoint(clientX - rect.left, clientY - rect.top) as [number, number];
    return { page: slot.index + 1, x, y };
  }
}
