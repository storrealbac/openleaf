/** On an element `render` returned: not filled yet. */
export const MATH_PENDING_ATTRIBUTE = 'data-math-pending';
/** On an element `render` returned: it ended without being typeset (treat as null). */
export const MATH_FAILED_ATTRIBUTE = 'data-math-failed';
/** Dispatched once on a pending element when it is filled or has failed. */
export const MATH_SETTLED_EVENT = 'math-settled';

export interface MathRenderOptions {
  /** Display math (a block of its own) rather than inline math. */
  display: boolean;
  /**
   * The text of the document's own definitions (`\newcommand`, `\renewcommand`, `\def`,
   * `\DeclareMathOperator`, `\newenvironment`), applied to this formula only. The same text gives
   * the same definitions; another text never sees them.
   */
  macros: string;
}

export interface MathRenderer {
  /**
   * Typesets one formula, synchronously. Returns an element ready to put in the page, or null when
   * MathJax rejects the formula (a syntax error, an unknown command or environment, a command this
   * build leaves out). The element carries `role="math"` and the formula's source as `aria-label`,
   * with MathJax's assistive MathML inside it.
   *
   * When the formula needs a character whose font data has not been fetched yet, the element comes
   * back empty with `data-math-pending` (MATH_PENDING_ATTRIBUTE), and is filled in place when the
   * data arrives. Then the event `math-settled` (MATH_SETTLED_EVENT, a plain `Event`, not
   * bubbling) is dispatched on that element, once, after it has its final content and attributes:
   * - typeset: `data-math-pending` is gone and the element holds MathJax's output, as a
   *   synchronous result would;
   * - failed (the font data did not arrive, or MathJax rejected it then): `data-math-failed`
   *   (MATH_FAILED_ATTRIBUTE) is set, `data-math-pending` is gone, and the element's text is the
   *   formula's source. Treat it as `null`.
   * Whoever shows clones of the element should listen for the event on the element itself (it is
   * never in the page) and clone it again then.
   */
  render(tex: string, opts: MathRenderOptions): HTMLElement | null;
  /** MathJax's version. */
  version(): string;
}

/** What src/engine.ts provides; src/loader.ts imports it on demand. */
export interface MathEngineModule {
  /** Sets MathJax up and fetches the font ranges loaded up front; rejects if a fetch fails. */
  createRenderer(): Promise<MathRenderer>;
}
