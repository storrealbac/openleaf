// The imperative core of the PDF viewer: layout, lazy rendering, zoom, and the
// flicker-free document swap. PdfViewer.tsx owns the toolbar and hands this
// class two elements: the scroll container and the host the pages go in.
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
      Object.assign(el.style, { flex: 'none', overflow: 'hidden', background: '#fff' });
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
        if (slot.canvas) releaseCanvas(slot.canvas);
        slot.el.replaceChildren(canvas);
        slot.canvas = canvas;
        slot.renderedKey = key;
        slot.el.dataset['rendered'] = '';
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
  #current: DocView | null = null;
  #pending: DocView | null = null;
  #zoom: ZoomMode = { kind: 'fit-width' };
  #frame = 0;
  #lastState = '';
  readonly #resizeObserver: ResizeObserver;
  readonly #abort = new AbortController();

  constructor(options: { scroller: HTMLElement; host: HTMLElement; onState(s: ViewerState): void; onClick(p: PointClick): void }) {
    this.#scroller = options.scroller;
    this.#host = options.host;
    this.#onState = options.onState;
    this.#onClick = options.onClick;
    const signal = this.#abort.signal;
    this.#scroller.addEventListener('scroll', () => this.#schedule(), { passive: true, signal });
    this.#host.addEventListener('click', (e) => this.#click(e), { signal });
    this.#resizeObserver = new ResizeObserver(() => this.#relayout('top'));
    this.#resizeObserver.observe(this.#scroller);
    this.#emit();
  }

  /** Shows `bytes`. The current document stays on screen until the new one's visible pages are drawn. */
  setPdf(bytes: Uint8Array | null): void {
    if (bytes === null) {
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
    this.#update();
  }

  #click(event: MouseEvent): void {
    const view = this.#current;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-slot="pdf-page"]') : null;
    if (!view || !target) return;
    const slot = view.slots[Number(target.dataset['page']) - 1];
    if (!slot) return;
    const rect = target.getBoundingClientRect();
    const viewport = slot.base.clone({ scale: rect.width / slot.base.width });
    const [x, y] = viewport.convertToPdfPoint(event.clientX - rect.left, event.clientY - rect.top) as [number, number];
    this.#onClick({ page: slot.index + 1, x, y });
  }
}
