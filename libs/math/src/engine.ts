import { mathjax } from '@mathjax/src/js/mathjax.js';
import { STATE } from '@mathjax/src/js/core/MathItem.js';
import type { MathDocument } from '@mathjax/src/js/core/MathDocument.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import { CHTML } from '@mathjax/src/js/output/chtml.js';
import { browserAdaptor } from '@mathjax/src/js/adaptors/browserAdaptor.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import { AssistiveMmlHandler } from '@mathjax/src/js/a11y/assistive-mml.js';
import { SafeHandler } from '@mathjax/src/js/ui/safe/SafeHandler.js';
import type { StyleJson, StyleJsonData } from '@mathjax/src/js/util/StyleJson.js';
import type { DynamicFile } from '@mathjax/src/js/output/common/FontData.js';
import '@mathjax/src/js/input/tex/base/BaseConfiguration.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js';
import '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js';
import '@mathjax/src/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import '@mathjax/src/js/input/tex/configmacros/ConfigMacrosConfiguration.js';
import { MathJaxNewcmFont } from '@mathjax/mathjax-newcm-font/js/chtml.js';
import { DYNAMIC_FILES, WOFF2_FILES } from './font-files';
import { MATH_FAILED_ATTRIBUTE, MATH_PENDING_ATTRIBUTE, MATH_SETTLED_EVENT, type MathRenderer, type MathRenderOptions } from './types';

type Doc = MathDocument<HTMLElement, Text, Document>;

interface Context {
  tex: TeX<HTMLElement, Text, Document>;
  doc: Doc;
}

export const TEX_PACKAGES: readonly string[] = Object.freeze(['base', 'ams', 'newcommand', 'mathtools', 'boldsymbol', 'configmacros']);

const CONTEXTS_KEPT = 8;

const DEFINES =
  /\\(?:(?:re)?newcommand|(?:re)?newenvironment|[gex]?def|let|global|DeclareMathOperator|DeclarePairedDelimiter\w*|(?:re)?newtagform|usetagform|newcases|(?:re)?newgathered|mathtoolsset)(?![a-zA-Z])/;

const DEFINITION_START =
  /(?=\\(?:(?:re)?newcommand|(?:re)?newenvironment|[gex]?def|let|DeclareMathOperator|DeclarePairedDelimiter\w*)(?![a-zA-Z]))/;

class TexRejected extends Error {}

function isRetry(error: unknown): error is { retry: Promise<unknown> } {
  return typeof error === 'object' && error !== null && 'retry' in error && error.retry instanceof Promise;
}

class OpenleafNewcmFont extends MathJaxNewcmFont {
  static override addFontURLs(styles: StyleJson, fonts: StyleJson, url: string): void {
    for (const name of Object.keys(fonts)) {
      const font: StyleJsonData = { ...(fonts[name] as StyleJsonData) };
      const src = font['src'];
      if (typeof src === 'string') {
        font['src'] = src.replace(/%%URL%%\/([^")]+)/g, (_whole, file: string) => WOFF2_FILES[file] ?? `${url}/${file}`);
      }
      styles[name] = font;
    }
  }

  static dynamicFile(name: string): DynamicFile | undefined {
    return this.dynamicFiles[name];
  }
}

export const PRELOADED_FONT_FILES: readonly string[] = Object.freeze([
  'latin',
  'double-struck',
  'fraktur',
  'script',
  'calligraphic',
  'math',
  'symbols',
  'arrows',
  'accents',
  'variants',
]);

const DYNAMIC_PREFIX = 'openleaf-ncm-dynamic';

function loadFontFile(name: string): Promise<unknown> {
  const file = name.slice(name.lastIndexOf('/') + 1).replace(/\.js$/, '');
  const load = DYNAMIC_FILES[file];
  return load ? load() : Promise.reject(new Error(`MathJax asked for a font file this build does not have: ${name}`));
}

function label(tex: string): string {
  return tex.replace(/\s+/g, ' ').trim();
}

export async function createRenderer(): Promise<MathRenderer> {
  const COMPILED = STATE['COMPILED'];
  if (COMPILED === undefined) throw new Error('MathJax: STATE.COMPILED is missing');
  await Promise.all(PRELOADED_FONT_FILES.map((name) => loadFontFile(name)));
  mathjax.asyncLoad = loadFontFile;

  const adaptor = browserAdaptor();
  SafeHandler(AssistiveMmlHandler(RegisterHTMLHandler(adaptor)));
  const chtml = new CHTML<HTMLElement, Text, Document>({
    fontData: OpenleafNewcmFont,
    fontURL: 'openleaf-ncm-woff2',
    dynamicPrefix: DYNAMIC_PREFIX,
  });
  await Promise.all(
    PRELOADED_FONT_FILES.map((name) => {
      const file = OpenleafNewcmFont.dynamicFile(name);
      return file ? chtml.font.loadDynamicFile(file) : Promise.reject(new Error(`The font has no range named ${name}`));
    }),
  );

  const texOptions = () => ({
    packages: [...TEX_PACKAGES],
    tags: 'none',
    macros: { bm: ['\\boldsymbol{#1}', 1] },
    maxBuffer: 64 * 1024,
    formatError: (_jax: unknown, error: { message: string }): never => {
      throw new TexRejected(error.message);
    },
  });

  const documentOptions = {
    enableAssistiveMml: true,
    safeOptions: { allow: { URLs: 'none', classes: 'safe', cssIDs: 'none', styles: 'none' } },
  };

  function define(ctx: Context, text: string, display = true): boolean {
    try {
      ctx.tex.reset();
      ctx.doc.convert(text, { display, end: COMPILED });
      return true;
    } catch {
      return false;
    }
  }

  function newContext(macros: string): Context {
    const tex = new TeX<HTMLElement, Text, Document>(texOptions());
    const doc: Doc = mathjax.document(document, { ...documentOptions, InputJax: tex, OutputJax: chtml });
    const ctx = { tex, doc };
    if (macros.trim() !== '' && !define(ctx, macros)) {
      for (const piece of macros.split(DEFINITION_START)) if (piece.trim() !== '') define(ctx, piece);
    }
    return ctx;
  }

  const contexts = new Map<string, Context>();
  function contextFor(macros: string): Context {
    const found = contexts.get(macros);
    if (found) {
      contexts.delete(macros);
      contexts.set(macros, found);
      return found;
    }
    const made = newContext(macros);
    contexts.set(macros, made);
    for (const key of contexts.keys()) {
      if (contexts.size <= CONTEXTS_KEPT) break;
      contexts.delete(key);
    }
    return made;
  }

  function updateStyles(doc: Doc): void {
    const sheet = chtml.styleSheet(doc);
    if (!sheet.isConnected) document.head.append(sheet);
  }

  function typeset(ctx: Context, tex: string, display: boolean): HTMLElement {
    ctx.tex.reset();
    const node = ctx.doc.convert(tex, { display });
    if (!(node instanceof HTMLElement)) throw new TexRejected('MathJax returned no element');
    updateStyles(ctx.doc);
    return node;
  }

  function named(node: HTMLElement, tex: string): HTMLElement {
    node.setAttribute('role', 'math');
    node.setAttribute('aria-label', label(tex));
    return node;
  }

  const fetching = new Set<Promise<unknown>>();

  function track(promise: Promise<unknown>): void {
    fetching.add(promise);
    const done = () => fetching.delete(promise);
    promise.then(done, done);
  }

  function later(ctx: Context, tex: string, display: boolean): HTMLElement {
    const holder = named(document.createElement('mjx-container'), tex);
    holder.setAttribute('class', 'MathJax');
    holder.setAttribute('jax', 'CHTML');
    if (display) holder.setAttribute('display', 'true');
    holder.setAttribute(MATH_PENDING_ATTRIBUTE, '');
    const settled = (): void => {
      holder.dispatchEvent(new Event(MATH_SETTLED_EVENT));
    };
    const attempt = (): Promise<HTMLElement> =>
      Promise.allSettled([...fetching]).then(() => {
        try {
          return typeset(ctx, tex, display);
        } catch (error) {
          if (!isRetry(error)) throw error;
          track(error.retry);
          return error.retry.then(attempt);
        }
      });
    attempt().then(
      (node) => {
        for (const { name, value } of [...node.attributes]) holder.setAttribute(name, value);
        named(holder, tex);
        holder.replaceChildren(...node.childNodes);
        holder.removeAttribute(MATH_PENDING_ATTRIBUTE);
        settled();
      },
      () => {
        holder.textContent = tex;
        holder.removeAttribute(MATH_PENDING_ATTRIBUTE);
        holder.setAttribute(MATH_FAILED_ATTRIBUTE, '');
        settled();
      },
    );
    return holder;
  }

  function render(tex: string, opts: MathRenderOptions): HTMLElement | null {
    const ctx = DEFINES.test(tex) ? newContext(opts.macros) : contextFor(opts.macros);
    if (fetching.size > 0) {
      if (!define(ctx, tex, opts.display)) return null;
      return later(ctx, tex, opts.display);
    }
    try {
      return named(typeset(ctx, tex, opts.display), tex);
    } catch (error) {
      if (isRetry(error)) {
        track(error.retry);
        return later(ctx, tex, opts.display);
      }
      return null;
    }
  }

  return { render, version: () => mathjax.version };
}
