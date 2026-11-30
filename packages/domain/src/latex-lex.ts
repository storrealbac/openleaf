/*
 * Reading LaTeX source tolerantly and in linear time: the character classes,
 * the environment lists and the small readers (white space, an optional
 * `[...]`, a simple `{...}`, the delimiters of `\verb`) that the project index
 * (latex-index.ts) and the spell check (spell-text.ts) share. Moved here from
 * latex-index.ts unchanged; latex-index.test.ts covers every reader.
 *
 * What a command, a comment and a verbatim body are follows word-count.ts
 * (texcount's tokenizer): `%` to the end of the line is a comment and `\%` is
 * not; a command is `\` and a run of ASCII letters, or `\` and one other
 * character.
 */

export const NL = 10;
export const CR = 13;
export const SPACE = 32;
export const TAB = 9;
export const FF = 12;
export const BACKSLASH = 92;
export const LBRACE = 123;
export const RBRACE = 125;
export const LBRACKET = 91;
export const RBRACKET = 93;
export const PERCENT = 37;
export const STAR = 42;

export const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
export const isBlank = (c: number): boolean => c === SPACE || c === TAB || c === CR || c === FF;

/** Environments whose body is read literally up to their `\end{name}`: nothing in them is LaTeX. */
export const VERBATIM_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'BVerbatim', 'LVerbatim', 'spverbatim', 'lstlisting', 'minted', 'comment',
  'filecontents', 'filecontents*', 'tcblisting',
]);
export const FLOAT_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'figure', 'figure*', 'table', 'table*', 'subfigure', 'subtable', 'wrapfigure', 'wraptable', 'sidewaysfigure', 'sidewaystable',
  'longtable', 'longtable*', 'SCfigure', 'SCtable', 'marginfigure', 'margintable', 'minipage',
]);
/** Equation-like environments: their body is mathematics. */
export const MATH_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'displaymath', 'math', 'dmath', 'dmath*',
]);
export const HEADING_COMMANDS: ReadonlySet<string> = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'addchap', 'addsec']);

/** A LaTeX text and the readers that look ahead in it without moving. */
export class LatexText {
  protected readonly n: number;
  /** An optional argument opened before this position has no closing `]` before a blank line (so later ones fail fast). */
  private optionFailsBefore = -1;

  constructor(protected readonly s: string) {
    this.n = s.length;
  }

  /** Past spaces and at most one line break (a blank line is a paragraph, not space). */
  protected skipSpace(from: number): number {
    const s = this.s;
    let j = from;
    while (j < this.n && isBlank(s.charCodeAt(j))) j++;
    if (j < this.n && s.charCodeAt(j) === NL) {
      j++;
      while (j < this.n && isBlank(s.charCodeAt(j))) j++;
      if (j < this.n && s.charCodeAt(j) === NL) return from;
    }
    return j;
  }

  /** Whether a blank line starts at the line break at `at`. */
  protected blankAfter(at: number): boolean {
    let j = at + 1;
    while (j < this.n && isBlank(this.s.charCodeAt(j))) j++;
    return j < this.n && this.s.charCodeAt(j) === NL;
  }

  /**
   * An optional `[...]` at `from` (braces inside balanced): the position after
   * its `]`; `from` when there is none; -1 when it is not closed before a blank
   * line or the end.
   */
  protected optional(from: number): number {
    const s = this.s;
    if (from >= this.n || s.charCodeAt(from) !== LBRACKET) return from;
    if (from < this.optionFailsBefore) return -1;
    let depth = 0;
    for (let j = from + 1; j < this.n; j++) {
      const c = s.charCodeAt(j);
      if (c === LBRACE) depth++;
      else if (c === RBRACE) depth = Math.max(0, depth - 1);
      else if (c === RBRACKET && depth === 0) return j + 1;
      else if (c === NL && this.blankAfter(j)) {
        this.optionFailsBefore = j;
        return -1;
      }
    }
    this.optionFailsBefore = this.n;
    return -1;
  }

  /**
   * A simple braced argument at `from`: no braces or commands inside; comments
   * skipped; line breaks read as spaces. Its text and the position after its
   * `}`, or null (nothing consumed) when it is something else.
   */
  protected simple(from: number): { text: string; end: number } | null {
    const s = this.s;
    if (from >= this.n || s.charCodeAt(from) !== LBRACE) return null;
    let text = '';
    let start = from + 1;
    for (let j = start; j < this.n; j++) {
      const c = s.charCodeAt(j);
      if (c === RBRACE) return { text: text + s.slice(start, j), end: j + 1 };
      if (c === LBRACE || c === BACKSLASH) return null;
      if (c === NL && this.blankAfter(j)) return null;
      if (c === PERCENT) {
        text += s.slice(start, j);
        while (j < this.n && s.charCodeAt(j) !== NL) j++;
        start = j;
        j--;
      }
    }
    return null;
  }

  /**
   * After `\verb` or `\lstinline` (`from`: just past the name): the position
   * past the closing delimiter, which must be on the same line; -1 when there
   * is none, or what follows is no delimiter (a `*` first is allowed, and
   * options for \lstinline, whose delimiter may also be a brace).
   */
  protected verbEnd(from: number, lstinline: boolean): number {
    const s = this.s;
    let j = from < this.n && s.charCodeAt(from) === STAR ? from + 1 : from;
    if (lstinline) {
      const o = this.optional(j);
      if (o < 0) return -1;
      j = o;
    }
    if (j >= this.n) return -1;
    const open = s.charCodeAt(j);
    if (isBlank(open) || open === NL || isLetter(open) || (open === LBRACE && !lstinline)) return -1;
    const close = open === LBRACE ? RBRACE : open;
    for (let k = j + 1; k < this.n; k++) {
      const c = s.charCodeAt(k);
      if (c === NL || c === CR) return -1;
      if (c === close) return k + 1;
    }
    return -1;
  }
}
