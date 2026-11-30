// MathJax 4.1.3 behind MathRenderer. This module, and every MathJax module it imports, is fetched
// only when loadMath is first called (src/loader.ts imports it with `import()`).
//
// How MathJax is loaded: by its "direct" imports of the classes (input jax, output jax, browser
// adaptor, HTML handler), not by its component loader. The component loader works out a path at run
// time and fetches further files from it (or from a CDN), which a bundled, content-hashed build
// cannot serve; with direct imports the bundler sees every module, puts them in our own hashed
// chunks, and nothing else is ever loaded by name. `\require` and `autoload` then cannot work, which
// is what we want: every TeX package is chosen here.
//   https://docs.mathjax.org/en/latest/server/direct.html          (direct imports, @mathjax/src/js/...)
//   https://docs.mathjax.org/en/latest/output/fonts.html           (fonts split into dynamic ranges)
//   https://docs.mathjax.org/en/latest/input/tex/extensions/newcommand.html
//   https://docs.mathjax.org/en/latest/input/tex/extensions/begingroup.html (isolating definitions)
//   https://docs.mathjax.org/en/latest/basic/accessibility.html    (assistive MathML)
//   Read with the shipped source: node_modules/@mathjax/src/ts/ (4.1.3), in particular
//   core/MathDocument.ts (convert), output/chtml.ts (styleSheet), output/common/FontData.ts
//   (dynamic files, retryAfter), output/chtml/FontData.ts (@font-face URLs), ui/safe/safe.ts,
//   a11y/assistive-mml.ts, input/tex/newcommand/NewcommandConfiguration.ts (per-jax macro maps).
//
// Output: CHTML, not SVG. Raw bytes of the ES modules this file pulls in, as shipped (unminified
// tsc output, counted by walking the import graph in node_modules; the organizer measures the
// minified and compressed build):
//   CHTML: 226 modules, 1,035,127 B; with mathtools 232 modules, 1,074,135 B (mathtools: +39,008 B)
//   SVG:   229 modules, 1,882,101 B (same TeX side; the SVG font data carries every glyph's path)
// plus, CHTML only, on demand: the font's 40 dynamic data files (964,491 B in all; one is fetched
// when a formula first needs a character of its range) and 105 WOFF2 faces (1,623,040 B in all; the
// browser fetches a face only when a glyph on the page uses it: 840 B to 94 KB each). SVG has no
// font files but its dynamic data is 12.4 MB raw. CHTML is smaller on the wire, and its WOFF2 files
// are imported as hashed static files (src/font-files.ts), so nothing argues for SVG here.
// Time for 300 formulas: test/perf.test.ts records it (not yet run).
//
// TeX packages bundled: base, ams (amsmath and amssymb: align, gather, multline, cases, matrices,
// \text, \DeclareMathOperator, \tag, \label, \eqref), newcommand (\newcommand, \renewcommand, \def,
// \let, \newenvironment, \renewenvironment), mathtools, boldsymbol, configmacros (for \bm, defined
// as \boldsymbol as Overleaf does). Raw bytes as shipped (mjs, all files of the package's folder):
// base 105,622; ams 34,062; newcommand 16,396; mathtools 39,008; boldsymbol 2,322; configmacros 2,612.
// Not bundled, so their commands are unknown and the formula gives null: html (\href, \class,
// \style, \cssId, \data), require, autoload, unicode, noundefined, noerrors, textmacros, color, bbox,
// and everything else. The menu, the explorer and speech (speech-rule-engine) are not imported.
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

/** One TeX input jax and its document, with one project's preamble definitions applied. */
interface Context {
  tex: TeX<HTMLElement, Text, Document>;
  doc: Doc;
}

/** The TeX packages, in the order MathJax configures them. */
export const TEX_PACKAGES: readonly string[] = Object.freeze(['base', 'ams', 'newcommand', 'mathtools', 'boldsymbol', 'configmacros']);

/** How many preambles keep a ready context (two projects in a tab, and a few recent edits of one). */
const CONTEXTS_KEPT = 8;

/**
 * A formula that defines something would change the context it is typeset in, and through it the
 * next formula typeset with the same preamble (possibly another project's). Such a formula is
 * typeset in a context of its own, made for it and dropped after.
 */
const DEFINES =
  /\\(?:(?:re)?newcommand|(?:re)?newenvironment|[gex]?def|let|global|DeclareMathOperator|DeclarePairedDelimiter\w*|(?:re)?newtagform|usetagform|newcases|(?:re)?newgathered|mathtoolsset)(?![a-zA-Z])/;

/** Where a run of preamble text is cut when it fails as a whole: before each definition. */
const DEFINITION_START =
  /(?=\\(?:(?:re)?newcommand|(?:re)?newenvironment|[gex]?def|let|DeclareMathOperator|DeclarePairedDelimiter\w*)(?![a-zA-Z]))/;

/** Thrown from TeX's formatError: the formula is rejected, never drawn as an error box. */
class TexRejected extends Error {}

function isRetry(error: unknown): error is { retry: Promise<unknown> } {
  return typeof error === 'object' && error !== null && 'retry' in error && error.retry instanceof Promise;
}

/**
 * The New Computer Modern CHTML font, with each `@font-face` pointing at our hashed copy of the
 * WOFF2 file. MathJax writes `url("<fontURL>/<file>.woff2")` with a single directory as fontURL
 * (output/chtml/FontData.ts, addFontURLs); our files have hashed names, so the URL is looked up per
 * file instead. A file missing from the table (none, as test/fonts.test.ts checks) would keep
 * MathJax's form, under a directory that does not exist, and never reach another host.
 */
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

  /** The font's record of one dynamic data file (the table is protected in MathJax's types). */
  static dynamicFile(name: string): DynamicFile | undefined {
    return this.dynamicFiles[name];
  }
}

/**
 * The dynamic font ranges fetched with MathJax itself, so that what a thesis usually needs is
 * typeset synchronously from the first formula: accented Latin letters (in \text), \mathbb,
 * \mathfrak, \mathscr-like letters and \ell, \mathcal, the further math operators, symbols and
 * arrows, accents, and TeX's variant glyphs. Raw bytes as shipped: latin 25,279; double-struck 3,917;
 * fraktur 6,216; script 6,146; calligraphic 3,052; math 16,432; symbols 14,759; arrows 23,528;
 * accents 13,096; variants 2,102 (114,527 in all). The other 30 ranges (Greek extended, Cyrillic,
 * Hebrew, sans-serif and monospace alphabets, shapes, braille and others) are fetched when a formula
 * first needs one.
 */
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

/** The name MathJax gives the dynamic files' directory; only the file name after it is used. */
const DYNAMIC_PREFIX = 'openleaf-ncm-dynamic';

/** MathJax asks for a dynamic font file by path; we answer with the chunk of our own build. */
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
  // Fetch the preloaded ranges first, ourselves: a failed fetch rejects here, so loadMath rejects
  // and the next call tries again. (MathJax's own loader would mark the range failed for good.)
  await Promise.all(PRELOADED_FONT_FILES.map((name) => loadFontFile(name)));
  mathjax.asyncLoad = loadFontFile;

  const adaptor = browserAdaptor();
  // Assistive MathML: a visually hidden <math> beside the typeset output, which is hidden from
  // assistive technology. It needs no speech engine and no extra file.
  SafeHandler(AssistiveMmlHandler(RegisterHTMLHandler(adaptor)));
  const chtml = new CHTML<HTMLElement, Text, Document>({
    fontData: OpenleafNewcmFont,
    fontURL: 'openleaf-ncm-woff2',
    dynamicPrefix: DYNAMIC_PREFIX,
  });
  // The modules are loaded; this runs each range's setup on the font (the import is cached).
  await Promise.all(
    PRELOADED_FONT_FILES.map((name) => {
      const file = OpenleafNewcmFont.dynamicFile(name);
      return file ? chtml.font.loadDynamicFile(file) : Promise.reject(new Error(`The font has no range named ${name}`));
    }),
  );

  const texOptions = () => ({
    packages: [...TEX_PACKAGES],
    // No automatic equation numbers: a formula is typeset alone, so every number would be (1).
    // \tag{...} still shows its tag.
    tags: 'none',
    macros: { bm: ['\\boldsymbol{#1}', 1] },
    // The preamble's definitions are parsed as one text; MathJax's default limit is 5 KB.
    maxBuffer: 64 * 1024,
    formatError: (_jax: unknown, error: { message: string }): never => {
      throw new TexRejected(error.message);
    },
  });

  const documentOptions = {
    enableAssistiveMml: true,
    // ui/safe: no URL of any protocol, no style attribute, only MathJax's own `mjx-` classes, no
    // ids. It filters what TeX can still put in the MathML (\mmlToken's attributes, \eqref's link).
    safeOptions: { allow: { URLs: 'none', classes: 'safe', cssIDs: 'none', styles: 'none' } },
  };

  /** Parses `text` without typesetting it (its definitions take effect); false when TeX rejects it. */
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
    // The whole text at once; if one definition in it fails, each definition on its own, so one
    // bad line does not lose the others.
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

  /** Brings the one stylesheet up to date with what the last formula used (adaptive CSS). */
  function updateStyles(doc: Doc): void {
    const sheet = chtml.styleSheet(doc);
    if (!sheet.isConnected) document.head.append(sheet);
  }

  /** Typesets synchronously; throws TexRejected, or MathJax's retry error when a font file is needed. */
  function typeset(ctx: Context, tex: string, display: boolean): HTMLElement {
    // Labels and equation numbers are kept by the input jax between formulas; each formula starts
    // afresh, so the same \label in two formulas is not "multiply defined".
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

  // Font files being fetched. While one is, a character of its range is not in the font's tables yet
  // (MathJax removes the entry when it starts the fetch), so a formula typeset now could be drawn
  // with a wrong glyph without any error: every formula waits for the fetch instead.
  const fetching = new Set<Promise<unknown>>();

  function track(promise: Promise<unknown>): void {
    fetching.add(promise);
    const done = () => fetching.delete(promise);
    promise.then(done, done);
  }

  /** An element now, typeset when the font files it needs have arrived. */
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
        // The font file did not arrive (MathJax does not fetch it again in this page): the source.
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
      // Parse only, now, so that a rejected formula is still null at once.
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
