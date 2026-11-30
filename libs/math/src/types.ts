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
   * back empty with `data-math-pending`, and is filled in place when the data arrives.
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
