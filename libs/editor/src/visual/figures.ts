/*
 * Figures: `\includegraphics` drawn as the project's image, `\caption` as a caption line,
 * `\centering` hidden inside a figure.
 *
 * Adapted in part from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/atomic-decorations.ts (the
 * IncludeGraphics, Caption and centering decorations: a block widget for an image alone on its
 * line, the caption's braces hidden, `\centering` hidden in a figure) and
 * .../visual-widgets/graphics.ts (GraphicsWidget: the image or an error box, its width from
 * the figure's `width` option, the height remembered for estimatedHeight), at commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d. Changed: the image comes from the app's `images`
 * function (Overleaf reads a URL from its file-preview facet), asked only when the image is
 * near the viewport of a shown editor, once per path and function; a returned URL is used only
 * if it is a blob: or same-origin URL; the space is reserved before the image arrives; a PDF,
 * an SVG or any other type is a quiet placeholder with the file's name (Overleaf renders a
 * PDF's first page with PDF.js and fetches SVGs itself); an image inside a line of text and
 * every unclear option or path are left as source; an existing figure is not edited in a dialog
 * (new figures come from "Insert figure" in the app). See NOTICE.md.
 *
 * The rules:
 * - `\includegraphics[options]{path}`, alone on its line, with braces, a path that is plain text
 *   (no `\`, `{`, `}`, `#`, `%`, `$`) and options among width, height, totalheight, scale and
 *   keepaspectratio (no braces in them): drawn in place of the line. Anything else is source
 *   (`\includegraphics*`, no braces, a macro as the path, `angle=`, `trim=`, `page=`, …).
 * - The path is resolved as pdfLaTeX's graphicx does, relative to the project root: with an
 *   extension among .png .jpg .jpeg it is asked for as it is; with .pdf it is a PDF; with no
 *   extension `.pdf`, `.png`, `.jpg`, `.jpeg` are asked for in that order (LaTeX's order) and
 *   the first found is the one LaTeX uses. `\graphicspath` is not followed (a path found only
 *   through it shows as not in the project). An absolute path, a `..` or a URL scheme is not
 *   in the project: nothing is asked.
 * - PNG and JPEG are shown, as wide as the editor's text times `width=<f>\textwidth`
 *   (`\linewidth`, `\columnwidth`) when given, else their natural width, never wider than
 *   the text. A PDF, another type, a missing file, a URL this does not accept and a failed
 *   load show a quiet placeholder with the file's name.
 * - Before the image arrives a box of the right width and a 4:3 shape holds its place, so the
 *   text moves once at most; sizes seen are remembered by path, so a redraw does not move it.
 * - The path goes to `images` and nowhere else; the editor never builds a URL from it nor
 *   fetches anything. A plain `img` with loading="lazy" and decoding="async" shows the image;
 *   only images CodeMirror draws (near the viewport) have one, so the browser decides how many
 *   decoded images to keep. Their `src` is removed when the widget goes, when `images` changes
 *   (every image is asked for again), and when the editor is destroyed.
 * - `\caption[short]{text}`: `\caption{` becomes a quiet "Caption" label and `}` is hidden; the
 *   text is real, editable text. `\centering` alone on its line directly in a figure is hidden.
 *   `\label` keeps its chip (build.ts).
 */
import { Facet } from '@codemirror/state';
import { EditorView, ViewPlugin, WidgetType, type PluginValue, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { editorShown } from '../keep-place';
import { editorPalettes } from '../theme';
import type { BuildKit } from './build';
import { shownText } from './texts';

/** The `images` prop: a URL for a project file (a blob: or same-origin URL), or null when there is none or it cannot be shown. */
export type ImagesLoader = (path: string) => Promise<string | null>;

export const imagesFacet = Facet.define<ImagesLoader | null, ImagesLoader | null>({ combine: (values) => values.at(-1) ?? null });

/** For tests: how many times `images` was called. */
export const imageStats = { asks: 0 };

/** Answers kept per function; sizes and heights kept by path. */
const MAX_REMEMBERED = 2_000;
/** How far outside the visible area an image is asked for. */
const AHEAD_MARGIN = '400px 0px';
/** The estimated height of an image not seen yet, and of a placeholder. */
const IMAGE_HEIGHT = 240;
const PLACEHOLDER_HEIGHT = 32;

const answers = new WeakMap<ImagesLoader, Map<string, Promise<string | null>>>();
const sizes = new Map<string, { width: number; height: number }>();
const heights = new Map<string, number>();

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= MAX_REMEMBERED && !map.has(key)) map.clear();
  map.set(key, value);
}

/** Asks `images` for `path` once (per function); a throw or anything but a string is null. */
function ask(loader: ImagesLoader, path: string): Promise<string | null> {
  let known = answers.get(loader);
  if (!known) {
    known = new Map();
    answers.set(loader, known);
  }
  let answer = known.get(path);
  if (!answer) {
    imageStats.asks++;
    answer = Promise.resolve()
      .then(() => loader(path))
      .then(
        (url) => (typeof url === 'string' ? url : null),
        () => null,
      );
    remember(known, path, answer);
  }
  return answer;
}

/** A URL used as an image source: blob: URLs of this page's origin, and http(s) URLs of this page's origin (relative ones resolved against the page). */
export function usableUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'blob:' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // A blob: URL's origin is the origin that made it.
  return parsed.origin === window.location.origin;
}

export type ImageSource = { kind: 'ask'; candidates: readonly string[] } | { kind: 'pdf' | 'unknown' | 'outside' };

/** What LaTeX would look for, given the path as written. */
export function imageSource(path: string): ImageSource {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path) || path.startsWith('/') || path.split('/').includes('..')) return { kind: 'outside' };
  const clean = path.replace(/^(\.\/)+/, '');
  const name = clean.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { kind: 'ask', candidates: ['.pdf', '.png', '.jpg', '.jpeg'].map((ext) => clean + ext) };
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') return { kind: 'ask', candidates: [clean] };
  if (ext === 'pdf') return { kind: 'pdf' };
  return { kind: 'unknown' };
}

const OPTION_KEYS = new Set(['width', 'height', 'totalheight', 'scale', 'keepaspectratio']);

/** The fraction of the text's width from `width=<f>\textwidth` (or \linewidth, \columnwidth); null: none; undefined: an option this does not know. */
export function widthFraction(options: string | null): number | null | undefined {
  if (options === null) return null;
  let fraction: number | null = null;
  for (const part of options.split(',')) {
    const option = part.trim();
    if (option === '') continue;
    const eq = option.indexOf('=');
    const key = (eq < 0 ? option : option.slice(0, eq)).trim();
    if (!OPTION_KEYS.has(key)) return undefined;
    if (key !== 'width') continue;
    const value = option.slice(eq + 1).trim();
    const m = /^(\d*\.?\d+)?[ \t]*\\(textwidth|linewidth|columnwidth)$/.exec(value);
    if (!m) continue;
    const f = m[1] === undefined ? 1 : Number.parseFloat(m[1]);
    if (!(f > 0)) return undefined;
    fraction = Math.min(f, 1);
  }
  return fraction;
}

interface FigureTexts {
  name: string;
  missing: string;
  pdf: string;
  notShown: string;
  failed: string;
}

/** The loader of each drawn figure (set while it is watched). */
const loaderOf = new WeakMap<HTMLElement, ImageLoader>();

/** An image of the project in place of its `\includegraphics` line, or a quiet placeholder. */
export class FigureImageWidget extends WidgetType {
  readonly key: string;

  constructor(
    readonly path: string,
    readonly source: ImageSource,
    readonly fraction: number | null,
    readonly centered: boolean,
    readonly texts: FigureTexts,
  ) {
    super();
    this.key = JSON.stringify([path, source, fraction, centered, texts]);
  }

  override eq(other: FigureImageWidget): boolean {
    return other.key === this.key;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-ol-visual-figure';
    if (this.centered) dom.classList.add('cm-ol-visual-figureCentered');
    const kind = this.source.kind;
    if (kind !== 'ask') {
      this.placeholder(dom, kind === 'pdf' ? this.texts.pdf : kind === 'unknown' ? this.texts.notShown : this.texts.missing);
      return dom;
    }
    this.reserve(dom);
    view.plugin(imagesPlugin)?.watch(dom, this);
    return dom;
  }

  /** The box that holds the image's place: its known size, or the right width and a 4:3 shape. */
  reserve(dom: HTMLElement): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-ol-visual-imageBox cm-ol-visual-imagePending';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', this.texts.name);
    const candidates = this.source.kind === 'ask' ? this.source.candidates : [];
    const known = candidates.map((p) => sizes.get(p)).find((s) => s !== undefined) ?? null;
    this.size(box, known);
    dom.replaceChildren(box);
    return box;
  }

  size(box: HTMLElement, natural: { width: number; height: number } | null): void {
    box.style.width = this.fraction !== null ? `${this.fraction * 100}%` : natural ? `min(100%, ${natural.width}px)` : '100%';
    box.style.aspectRatio = natural ? `${natural.width} / ${natural.height}` : '4 / 3';
  }

  placeholder(dom: HTMLElement, text: string): void {
    clearImages(dom);
    const box = document.createElement('div');
    box.className = 'cm-ol-visual-imagePlaceholder';
    box.dir = 'auto';
    box.textContent = text;
    dom.replaceChildren(box);
  }

  /** Shows the image at `url` (found for `path`); `current` tells whether the answer is still wanted. */
  show(view: EditorView, dom: HTMLElement, path: string, url: string, current: () => boolean): void {
    const box = dom.querySelector<HTMLElement>('.cm-ol-visual-imageBox') ?? this.reserve(dom);
    const img = document.createElement('img');
    img.className = 'cm-ol-visual-image';
    img.alt = this.texts.name;
    img.draggable = false;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener(
      'load',
      () => {
        if (!current()) return;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          const natural = { width: img.naturalWidth, height: img.naturalHeight };
          remember(sizes, path, natural);
          this.size(box, natural);
        }
        box.classList.remove('cm-ol-visual-imagePending');
        view.requestMeasure({
          read: () => dom.getBoundingClientRect().height,
          write: (height) => {
            if (height > 0) remember(heights, this.path, height);
          },
        });
      },
      { once: true },
    );
    img.addEventListener(
      'error',
      () => {
        if (!current()) return;
        this.placeholder(dom, this.texts.failed);
        view.requestMeasure();
      },
      { once: true },
    );
    img.src = url;
    box.removeAttribute('role');
    box.removeAttribute('aria-label');
    box.replaceChildren(img);
  }

  override destroy(dom: HTMLElement): void {
    loaderOf.get(dom)?.unwatch(dom);
    clearImages(dom);
  }

  override get estimatedHeight(): number {
    return this.source.kind === 'ask' ? (heights.get(this.path) ?? IMAGE_HEIGHT) : PLACEHOLDER_HEIGHT;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** Stops using every image URL in `dom`. */
function clearImages(dom: HTMLElement): void {
  for (const img of dom.querySelectorAll('img')) {
    img.removeAttribute('src');
    img.remove();
  }
}

function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * The images of one view: each drawn figure is watched, and asked for when it comes within
 * AHEAD_MARGIN of the visible area (never in a hidden editor: nothing intersects there).
 */
class ImageLoader implements PluginValue {
  readonly watched = new Map<HTMLElement, FigureImageWidget>();
  readonly tokens = new WeakMap<HTMLElement, object>();
  readonly observer: IntersectionObserver | null;
  destroyed = false;

  constructor(readonly view: EditorView) {
    this.observer =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => this.seen(entries), { root: view.scrollDOM, rootMargin: AHEAD_MARGIN })
        : null;
  }

  watch(dom: HTMLElement, widget: FigureImageWidget): void {
    this.watched.set(dom, widget);
    loaderOf.set(dom, this);
    if (this.observer) this.observer.observe(dom);
    else queueMicrotask(() => void this.load(dom));
  }

  unwatch(dom: HTMLElement): void {
    this.watched.delete(dom);
    this.tokens.delete(dom);
    this.observer?.unobserve(dom);
  }

  seen(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const dom = entry.target as HTMLElement;
      if (!entry.isIntersecting || !this.watched.has(dom)) continue;
      this.observer?.unobserve(dom);
      void this.load(dom);
    }
  }

  async load(dom: HTMLElement): Promise<void> {
    const widget = this.watched.get(dom);
    const source = widget?.source;
    if (!widget || source?.kind !== 'ask' || this.destroyed) return;
    // A hidden editor asks for nothing: the observer sees nothing there; without one, this checks.
    if (!this.observer && !(this.view.state.field(editorShown, false) ?? true)) return;
    const token = {};
    this.tokens.set(dom, token);
    const current = () => !this.destroyed && this.tokens.get(dom) === token && this.watched.get(dom) === widget;
    const loader = this.view.state.facet(imagesFacet);
    if (!loader) {
      widget.placeholder(dom, widget.texts.missing);
      return;
    }
    let found: { path: string; url: string } | null = null;
    for (const path of source.candidates) {
      const url = await ask(loader, path);
      if (!current()) return;
      if (url !== null) {
        found = { path, url };
        break;
      }
    }
    if (!found) widget.placeholder(dom, widget.texts.missing);
    else if (extensionOf(found.path) === 'pdf') widget.placeholder(dom, widget.texts.pdf);
    else if (!usableUrl(found.url)) widget.placeholder(dom, widget.texts.failed);
    else widget.show(this.view, dom, found.path, found.url, current);
    this.view.requestMeasure();
  }

  update(u: ViewUpdate): void {
    if (u.startState.facet(imagesFacet) === u.state.facet(imagesFacet)) return;
    // A new function: every image is asked for again, and the old URLs are no longer used.
    for (const [dom, widget] of this.watched) {
      this.tokens.delete(dom);
      clearImages(dom);
      widget.reserve(dom);
      if (this.observer) {
        this.observer.unobserve(dom);
        this.observer.observe(dom);
      } else void this.load(dom);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.observer?.disconnect();
    for (const dom of this.watched.keys()) clearImages(dom);
    this.watched.clear();
  }
}

export const imagesPlugin = ViewPlugin.fromClass(ImageLoader);

/** The quiet label in place of `\caption{`. */
export class CaptionLabelWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  override eq(other: CaptionLabelWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('span');
    dom.className = 'cm-ol-visual-captionLabel';
    dom.textContent = this.text;
    return dom;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** The figure environment `node` stands directly in (Content > Text > Command > KnownCommand > node), or null. */
function figureOf(node: SyntaxNode): SyntaxNode | null {
  const env = node.parent?.parent?.parent?.parent?.parent;
  return env?.name === 'FigureEnvironment' && node.parent?.parent?.parent?.parent?.name === 'Content' ? env : null;
}

function hasCentering(figure: SyntaxNode): boolean {
  const text = figure.getChild('Content')?.getChild('Text');
  for (let n = text?.firstChild; n; n = n.nextSibling) {
    if (n.name === 'Command' && n.firstChild?.firstChild?.name === 'Centering') return true;
  }
  return false;
}

/** The walk's part for figures (build.ts calls `enter` for IncludeGraphics, Caption and Centering). */
export function figureWalker(kit: BuildKit): { enter(node: SyntaxNode): void } {
  const { state, texts } = kit;
  const slice = (from: number, to: number) => state.sliceDoc(from, to);

  const graphics = (node: SyntaxNode) => {
    const argNode = node.getChild('IncludeGraphicsArgument');
    const pathNode = argNode?.getChild('FilePathArgument');
    const arg = kit.braced(pathNode);
    if (!argNode || !pathNode || !arg || arg.close.to !== node.to || argNode.to !== node.to) return;
    const prefix = /^\\includegraphics[ \t]*(\[([^[\]{}\n]*)\])?[ \t]*\{$/.exec(slice(node.from, arg.from));
    if (!prefix) return;
    const path = slice(arg.from, arg.to).trim();
    if (path === '' || /[\\{}#%$\n]/.test(path)) return;
    const fraction = widthFraction(prefix[2] ?? null);
    if (fraction === undefined || !kit.aloneOnLine(node)) return;
    const figure = figureOf(node);
    const shown = shownText(path, 200);
    const line = state.doc.lineAt(node.from);
    const c = kit.construct(line.from, line.to);
    const widget = new FigureImageWidget(path, imageSource(path), fraction, figure !== null && hasCentering(figure), {
      name: texts.image(shown),
      missing: texts.imageMissing(shown),
      pdf: texts.imagePdf(shown),
      notShown: texts.imageNotShown(shown),
      failed: texts.imageFailed(shown),
    });
    kit.hide(c, line.from, line.to, widget, true);
  };

  const caption = (node: SyntaxNode) => {
    const argNode = node.getChild('TextArgument');
    const arg = kit.braced(argNode);
    if (!argNode || !arg || arg.close.to !== node.to) return;
    if (!/^\\caption[ \t]*(\[[^[\]{}\n]*\])?[ \t]*\{$/.test(slice(node.from, arg.from))) return;
    if (slice(arg.from, arg.to).trim() === '') return;
    const c = kit.construct(node.from, node.to);
    kit.hide(c, node.from, arg.from, new CaptionLabelWidget(texts.caption));
    kit.hide(c, arg.to, node.to);
    kit.style(c, arg.from, arg.to, 'cm-ol-visual-caption');
  };

  const centering = (node: SyntaxNode) => {
    if (slice(node.from, node.to) !== '\\centering' || !figureOf(node) || !kit.aloneOnLine(node)) return;
    const line = state.doc.lineAt(node.from);
    const c = kit.construct(line.from, line.to);
    kit.hide(c, line.from, line.to, undefined, true);
  };

  return {
    enter(node) {
      if (node.name === 'IncludeGraphics') graphics(node);
      else if (node.name === 'Caption') caption(node);
      else if (node.name === 'Centering') centering(node);
    },
  };
}

const light = editorPalettes.light;
const dark = editorPalettes.dark;

export const figureTheme = EditorView.baseTheme({
  '.cm-ol-visual-figure': { padding: '0.3em 0', display: 'flex', justifyContent: 'flex-start' },
  '.cm-ol-visual-figureCentered': { justifyContent: 'center' },
  '.cm-ol-visual-imageBox': { maxWidth: '100%', boxSizing: 'border-box', overflow: 'hidden', borderRadius: '4px' },
  '&light .cm-ol-visual-imagePending': { backgroundColor: light.muted },
  '&dark .cm-ol-visual-imagePending': { backgroundColor: dark.muted },
  '.cm-ol-visual-image': { display: 'block', width: '100%', height: '100%', objectFit: 'contain' },
  '.cm-ol-visual-imagePlaceholder': {
    fontSize: '0.85em',
    padding: '0.3em 0.6em',
    border: '1px dashed',
    borderRadius: '4px',
    maxWidth: '100%',
    boxSizing: 'border-box',
    overflowWrap: 'anywhere',
  },
  '&light .cm-ol-visual-imagePlaceholder': { color: light.mutedForeground, borderColor: light.border },
  '&dark .cm-ol-visual-imagePlaceholder': { color: dark.mutedForeground, borderColor: dark.border },
  '.cm-ol-visual-captionLabel': { fontSize: '0.8em', letterSpacing: '0.04em', textTransform: 'uppercase', paddingInlineEnd: '0.5em' },
  '&light .cm-ol-visual-captionLabel': { color: light.mutedForeground },
  '&dark .cm-ol-visual-captionLabel': { color: dark.mutedForeground },
  '.cm-ol-visual-caption': { fontStyle: 'italic' },
});
