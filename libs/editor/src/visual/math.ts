/*
 * Formulas: the renderer the app supplies (the `math` prop), its cache, and the widget.
 *
 * Adapted in part from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/visual-widgets/math.ts
 * (MathWidget: a placeholder of a reserved height, typeset later; eq by source, display mode
 * and definitions; the height remembered), at commit e039ad26c5bf5422eb57b89fc7e57c75055e631d.
 * Changed: the renderer is a synchronous function given by the app, called from a queue in
 * time slices instead of one timeout per widget; results are cached by source, display mode
 * and definitions and shared by every editor given the same renderer; a formula the renderer
 * rejects goes back to being source with a quiet mark (field.ts) instead of an error box; a
 * redrawn formula keeps its old drawing until the new one is ready, so nothing jumps; the
 * widget has an accessible name. See NOTICE.md.
 *
 * Scheduling:
 * - The renderer is asked for (`math()`) only when a formula is first drawn: in visual mode, in
 *   a shown editor whose text has a formula. Until it arrives formulas are source.
 * - CodeMirror draws only the widgets near the viewport; each one not cached joins a queue that
 *   is typeset in slices of at most SLICE_MS, one slice per task, so the page never waits long.
 * - When the queue is empty, the other formulas of the file are typeset ahead while the browser
 *   is idle, so scrolling finds them ready. Nothing is typeset in a hidden editor.
 * - A keystroke rebuilds the decorations, but a widget equal to the one drawn (same source,
 *   display mode and definitions) keeps its DOM: only a formula whose source changed is typeset
 *   again, whoever changed it.
 * - The renderer may return an element still pending (`data-math-pending`; @lib/math does so
 *   while a font range is fetched) and fill it later. A widget draws clones, so it draws a pending
 *   element as loading, caches no height for it, and draws a fresh clone when the element's
 *   `math-settled` event arrives; one that ended `data-math-failed` counts as rejected. The
 *   listener goes with the widget's DOM (destroy, redraw) and with the view.
 */
import { forceParsing, syntaxTree } from '@codemirror/language';
import { Facet, StateEffect } from '@codemirror/state';
import { ViewPlugin, WidgetType, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view';

export interface MathRenderer {
  /**
   * null: the formula was rejected (an error, an unknown macro). The element may carry an accessible name.
   *
   * The element may come back still empty, with the attribute `data-math-pending` (its font data
   * is being fetched), and be filled in place later. When that happens the renderer dispatches
   * the DOM event `math-settled` on that element, once, after it has its final content and
   * attributes: then either `data-math-pending` is gone (typeset), or `data-math-failed` is set
   * (it could not be typeset; the editor treats it as rejected). The editor knows these names
   * only from here; it does not import the renderer's library.
   */
  render(tex: string, opts: { display: boolean; macros: string }): HTMLElement | null;
}

/** On an element the renderer returned: not filled yet. */
export const MATH_PENDING_ATTRIBUTE = 'data-math-pending';
/** On an element the renderer returned: it ended without being typeset. */
export const MATH_FAILED_ATTRIBUTE = 'data-math-failed';
/** Dispatched on a pending element once it is filled or has failed. */
export const MATH_SETTLED_EVENT = 'math-settled';

const isPending = (el: HTMLElement): boolean => el.hasAttribute(MATH_PENDING_ATTRIBUTE);
const isFailed = (el: HTMLElement): boolean => el.hasAttribute(MATH_FAILED_ATTRIBUTE);
export type MathLoader = () => Promise<MathRenderer>;

/** The `math` prop, in the visual mode's compartment. */
export const mathLoaderFacet = Facet.define<MathLoader | null, MathLoader | null>({ combine: (values) => values.at(-1) ?? null });

/** The renderer arrived. */
export const mathReady = StateEffect.define<MathRenderer>();
/** Formulas were found rejected: the decorations are built again. */
export const mathRejected = StateEffect.define<null>();

/** One task's typesetting, at most (a formula already started finishes). */
export const SLICE_MS = 8;
/** The longest wait for an idle moment before typesetting ahead anyway (a busy page has none). */
const IDLE_TIMEOUT_MS = 100;
/** Results kept per renderer and set of definitions. */
const MAX_CACHED = 5_000;

/** For tests: how many formulas were typeset, and how long the longest slice took. */
export const mathStats = { typeset: 0, longestSliceMs: 0, loads: 0, idleRuns: 0, parses: 0 };

interface Results { macros: string; results: Map<string, HTMLElement | null>; heights: Map<string, number> }
/** Per renderer, the results for the two latest sets of definitions (editing the preamble switches between them). */
const caches = new WeakMap<MathRenderer, Results[]>();

const keyOf = (tex: string, display: boolean) => `${display ? 'D' : 'I'}${tex}`;

function resultsFor(renderer: MathRenderer, macros: string): Results {
  let list = caches.get(renderer);
  if (!list) {
    list = [];
    caches.set(renderer, list);
  }
  let found = list.find((r) => r.macros === macros);
  if (!found) {
    found = { macros, results: new Map(), heights: new Map() };
    list.unshift(found);
    list.length = Math.min(list.length, 2);
  }
  return found;
}

/** What is known of a formula: typeset, rejected, or not yet. */
export function mathStatus(renderer: MathRenderer, macros: string, tex: string, display: boolean): 'ok' | 'rejected' | 'unknown' {
  const r = caches.get(renderer)?.find((x) => x.macros === macros)?.results.get(keyOf(tex, display));
  if (r === undefined) return 'unknown';
  // A pending element is drawn (as loading); one that failed later counts as rejected.
  return r === null || isFailed(r) ? 'rejected' : 'ok';
}

/** Typesets one formula (or reads it from the cache). A renderer that throws rejects it. */
function typeset(renderer: MathRenderer, macros: string, tex: string, display: boolean): HTMLElement | null {
  const results = resultsFor(renderer, macros);
  const key = keyOf(tex, display);
  const known = results.results.get(key);
  if (known !== undefined) return known && !isFailed(known) ? known : null;
  let out: HTMLElement | null;
  try {
    out = renderer.render(tex, { display, macros });
    if (!(out instanceof HTMLElement) || isFailed(out)) out = null;
  } catch {
    out = null;
  }
  mathStats.typeset++;
  if (results.results.size >= MAX_CACHED) results.results.clear();
  results.results.set(key, out);
  return out;
}

const loaded = new WeakMap<MathLoader, MathRenderer>();
const loading = new WeakMap<MathLoader, Promise<MathRenderer>>();

/** The renderer of `loader`, if it has already arrived (another editor asked for it). */
export function loadedRenderer(loader: MathLoader | null): MathRenderer | null {
  return loader ? (loaded.get(loader) ?? null) : null;
}

function load(loader: MathLoader): Promise<MathRenderer> {
  let promise = loading.get(loader);
  if (!promise) {
    mathStats.loads++;
    promise = Promise.resolve()
      .then(() => loader())
      .then((renderer) => {
        loaded.set(loader, renderer);
        return renderer;
      });
    loading.set(loader, promise);
  }
  return promise;
}

export class MathWidget extends WidgetType {
  constructor(
    readonly renderer: MathRenderer,
    readonly tex: string,
    readonly display: boolean,
    readonly macros: string,
    readonly source: string,
    readonly name: string,
    readonly block: boolean,
  ) {
    super();
  }

  override eq(other: MathWidget): boolean {
    return other.renderer === this.renderer && other.tex === this.tex && other.display === this.display && other.macros === this.macros && other.name === this.name && other.block === this.block;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement(this.block ? 'div' : 'span');
    dom.className = this.display ? 'cm-ol-visual-math cm-ol-visual-mathDisplay' : 'cm-ol-visual-math';
    if (this.block) dom.classList.add('cm-ol-visual-mathBlock');
    dom.setAttribute('role', 'img');
    this.fill(dom, view, true);
    return dom;
  }

  override updateDOM(dom: HTMLElement, view: EditorView, from: MathWidget): boolean {
    if (from.block !== this.block) return false;
    // The old drawing stays until the new one is ready.
    this.fill(dom, view, false);
    return true;
  }

  /** Puts the typeset formula in `dom` when cached; otherwise queues it, leaving the source (new) or the old drawing. */
  private fill(dom: HTMLElement, view: EditorView, fresh: boolean): void {
    dom.setAttribute('aria-label', this.name);
    dom.dataset['tex'] = keyOf(this.tex, this.display);
    const results = caches.get(this.renderer)?.find((r) => r.macros === this.macros);
    const cached = results?.results.get(keyOf(this.tex, this.display));
    // A cached element that failed after it was cached goes through the queue, which finds it
    // rejected and has the decorations built again (the source, with the quiet mark).
    if (cached && !isFailed(cached)) {
      this.draw(dom, cached, view, fresh);
      return;
    }
    stopWatching(dom);
    if (fresh) {
      const height = results?.heights.get(keyOf(this.tex, this.display));
      this.loading(dom);
      if (height !== undefined && this.block) dom.style.minHeight = `${height}px`;
    }
    queueFor(view)?.add({ widget: this, dom });
  }

  /** The look of a formula not typeset yet: its source, quietly. */
  private loading(dom: HTMLElement): void {
    dom.classList.add('cm-ol-visual-mathPending');
    const source = document.createElement('span');
    source.className = 'cm-ol-visual-mathSource';
    source.setAttribute('aria-hidden', 'true');
    source.textContent = this.source;
    dom.replaceChildren(source);
  }

  /**
   * Draws `typeset` into `dom` from a fresh clone; false when it is still pending. A pending
   * element is drawn as loading (or the old drawing is kept, when `dom` has one), gets no cached
   * height, and is drawn again from a new clone when the renderer says it has settled.
   */
  private draw(dom: HTMLElement, typeset: HTMLElement, view: EditorView, fresh: boolean): boolean {
    stopWatching(dom);
    if (!isPending(typeset)) {
      show(dom, typeset);
      return true;
    }
    const drawn = !dom.classList.contains('cm-ol-visual-mathPending') && dom.firstChild !== null;
    if (fresh || !drawn) {
      this.loading(dom);
      dom.style.minHeight = '';
    }
    const key = keyOf(this.tex, this.display);
    const onSettled = (): void => {
      stopWatching(dom);
      if (!dom.isConnected || dom.dataset['tex'] !== key || queueFor(view)?.destroyed !== false) return;
      if (isFailed(typeset) || isPending(typeset)) {
        // As if the renderer had returned null: the decorations are built again, and the
        // formula is shown as source with the quiet mark.
        view.dispatch({ effects: mathRejected.of(null) });
        return;
      }
      show(dom, typeset);
      this.measure(dom);
      view.requestMeasure();
    };
    typeset.addEventListener(MATH_SETTLED_EVENT, onSettled);
    const typesetter = queueFor(view);
    const stop = (): void => {
      typeset.removeEventListener(MATH_SETTLED_EVENT, onSettled);
      typesetter?.watchers.delete(stop);
    };
    watching.set(dom, stop);
    typesetter?.watchers.add(stop);
    return false;
  }

  /** Remembers a block's height, so that it is reserved when the formula is drawn again. */
  private measure(dom: HTMLElement): void {
    if (!this.block) return;
    const height = dom.getBoundingClientRect().height;
    if (height > 0) resultsFor(this.renderer, this.macros).heights.set(keyOf(this.tex, this.display), height);
  }

  override destroy(dom: HTMLElement): void {
    stopWatching(dom);
  }

  override get estimatedHeight(): number {
    if (!this.block) return -1;
    return caches.get(this.renderer)?.find((r) => r.macros === this.macros)?.heights.get(keyOf(this.tex, this.display)) ?? -1;
  }

  override ignoreEvent(): boolean {
    return false;
  }

  /** Typesets into `dom` (still in the editor); false when the renderer rejected it. */
  render(dom: HTMLElement, view: EditorView): boolean {
    const out = typeset(this.renderer, this.macros, this.tex, this.display);
    if (!out) return false;
    if (dom.isConnected && dom.dataset['tex'] === keyOf(this.tex, this.display)) {
      if (this.draw(dom, out, view, false)) this.measure(dom);
    }
    return true;
  }
}

/** The settle listener a widget's DOM holds, to remove when the widget goes or is drawn again. */
const watching = new WeakMap<HTMLElement, () => void>();

function stopWatching(dom: HTMLElement): void {
  const stop = watching.get(dom);
  if (!stop) return;
  watching.delete(dom);
  stop();
}

function show(dom: HTMLElement, typeset: HTMLElement): void {
  dom.classList.remove('cm-ol-visual-mathPending');
  dom.style.minHeight = '';
  dom.replaceChildren(typeset.cloneNode(true));
}

interface Job { widget: MathWidget; dom: HTMLElement }

/** The typesetting of one view: the queue of drawn widgets, then the file's other formulas when idle. */
class Typesetter {
  jobs: Job[] = [];
  scheduled = false;
  idle: number | null = null;
  destroyed = false;
  rejected = false;
  /** Removes each settle listener the view's widgets hold on pending elements. */
  watchers = new Set<() => void>();

  constructor(readonly view: EditorView) {}

  add(job: Job): void {
    this.jobs.push(job);
    this.schedule();
  }

  schedule(): void {
    if (this.scheduled || this.destroyed) return;
    this.scheduled = true;
    setTimeout(() => this.run(), 0);
  }

  run(): void {
    this.scheduled = false;
    if (this.destroyed) return;
    const start = performance.now();
    while (this.jobs.length > 0 && performance.now() - start < SLICE_MS) {
      const job = this.jobs.shift();
      if (!job || !job.dom.isConnected) continue;
      if (!job.widget.render(job.dom, this.view)) this.rejected = true;
    }
    mathStats.longestSliceMs = Math.max(mathStats.longestSliceMs, performance.now() - start);
    if (this.rejected) {
      this.rejected = false;
      this.view.dispatch({ effects: mathRejected.of(null) });
    } else {
      this.view.requestMeasure();
    }
    if (this.jobs.length > 0) this.schedule();
    else this.ahead();
  }

  /**
   * The file's other formulas, typeset while the browser is idle, a slice at a time. CodeMirror
   * parses a long file only some way past the viewport; once the known formulas are done, the
   * parse is moved on (a slice at a time too), which brings the rest of the file's formulas.
   */
  ahead(): void {
    if (this.idle !== null || this.destroyed) return;
    const work = (deadline?: IdleDeadline) => {
      this.idle = null;
      mathStats.idleRuns++;
      if (this.destroyed || this.jobs.length > 0 || !visible(this.view)) return;
      const source = formulasSource(this.view);
      if (!source) return;
      const { renderer, macros, formulas } = source;
      const start = performance.now();
      const budget = () => performance.now() - start < SLICE_MS && (!deadline || deadline.timeRemaining() > 1);
      let left = false;
      for (const f of formulas) {
        if (mathStatus(renderer, macros, f.tex, f.display) !== 'unknown') continue;
        if (!budget()) {
          left = true;
          break;
        }
        if (typeset(renderer, macros, f.tex, f.display) === null) this.rejected = true;
      }
      mathStats.longestSliceMs = Math.max(mathStats.longestSliceMs, performance.now() - start);
      if (this.rejected) {
        this.rejected = false;
        this.view.dispatch({ effects: mathRejected.of(null) });
      }
      if (!left && syntaxTree(this.view.state).length < this.view.state.doc.length) {
        mathStats.parses++;
        forceParsing(this.view, this.view.state.doc.length, SLICE_MS);
        left = true;
      }
      if (left) this.ahead();
    };
    this.idle = typeof requestIdleCallback === 'function' ? requestIdleCallback(work, { timeout: IDLE_TIMEOUT_MS }) : (setTimeout(() => work(), 50) as unknown as number);
  }

  destroy(): void {
    this.destroyed = true;
    for (const stop of [...this.watchers]) stop();
    if (this.idle !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(this.idle);
  }
}

const typesetters = new WeakMap<EditorView, Typesetter>();
const queueFor = (view: EditorView) => typesetters.get(view);

/** Set by field.ts: the renderer, definitions and formulas of the view's text, or null. */
let formulasSource: (view: EditorView) => { renderer: MathRenderer; macros: string; formulas: readonly { tex: string; display: boolean }[] } | null = () => null;
let visible: (view: EditorView) => boolean = () => true;
/** Whether the text has formulas, the editor is shown and no renderer has arrived. */
let wantsRenderer: (update: { state: ViewUpdate['state'] }) => boolean = () => false;

export function connectMath(hooks: { formulas: typeof formulasSource; visible: typeof visible; wantsRenderer: typeof wantsRenderer }): void {
  formulasSource = hooks.formulas;
  visible = hooks.visible;
  wantsRenderer = hooks.wantsRenderer;
}

/** The typesetter of a view, and the request for the renderer when the first formula is to be drawn. */
export const mathPlugin = ViewPlugin.fromClass(
  class implements PluginValue {
    typesetter: Typesetter;
    asked: MathLoader | null = null;
    constructor(readonly view: EditorView) {
      this.typesetter = new Typesetter(view);
      typesetters.set(view, this.typesetter);
      this.ask(view.state);
    }

    update(u: ViewUpdate): void {
      this.ask(u.state);
      if (u.viewportChanged || u.docChanged) this.typesetter.ahead();
    }

    ask(state: ViewUpdate['state']): void {
      const loader = state.facet(mathLoaderFacet);
      if (this.asked === loader || !loader || !wantsRenderer({ state })) return;
      this.asked = loader;
      const view = this.view;
      load(loader).then(
        (renderer) => {
          if (!this.typesetter.destroyed) view.dispatch({ effects: mathReady.of(renderer) });
        },
        () => {
          // No renderer: formulas stay source.
        },
      );
    }

    destroy(): void {
      this.typesetter.destroy();
      if (typesetters.get(this.view) === this.typesetter) typesetters.delete(this.view);
    }
  },
);
