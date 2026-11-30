/*
 * What one LaTeX file defines and loads, for the project index (M4e): its
 * labels with what each points at, the files it inputs, its bibliography
 * resources and its packages. A tolerant reader of text other people write: it
 * never throws, reads the text once (linear time, whatever the input), and
 * every rule below has its test in latex-index.test.ts.
 *
 * Lexing, with the ideas of word-count.ts (not its code, which counts words
 * and must not change):
 *   - `%` to the end of the line is a comment; `\%` is not one;
 *   - a command is `\` and a run of ASCII letters (so `\labelsep` is not
 *     `\label`), or `\` and one other character;
 *   - `\verb` and `\lstinline` (with or without `*`, options for \lstinline)
 *     skip to their closing delimiter on the same line; unclosed, only the
 *     command is skipped, as LaTeX gives up there too;
 *   - the bodies of verbatim-like environments (VERBATIM below) are skipped up
 *     to their literal `\end{name}`, or to the end of the file.
 *
 * A label is `\label`, optional white space (one line break at most), an
 * optional `[...]` (cleveref), white space again, and `{key}`. The key is what
 * is between the braces (line breaks read as spaces), as written; a key that
 * holds `{`, `\` (a command) or `#` (a macro parameter: a definition, not a
 * label), or only white space, is no label.
 *
 * A label's context, what a person recognises it by in a list:
 *   - inside an equation-like environment (MATH): the source of the
 *     equation's row that holds the label (the whole equation for a one-row
 *     one), from its start, up to `\\` or `\end`, without `\label`, `\tag`,
 *     `\nonumber`, `\notag`, `&` and comments;
 *   - inside a float (FLOATS, minipage included for \captionof): its caption,
 *     the last one before the label, else the first one after it in the same
 *     float; a label inside the caption's argument gets that caption;
 *   - right after a heading (only white space, comments and other labels in
 *     between, or inside its argument): the heading;
 *   - otherwise the text of the label's line; a long line gives the words just
 *     before the label ("…" in front); an empty one, the next line, else the
 *     previous one; and a float with no caption gives that too.
 * Headings and captions are their mandatory argument, not the short form.
 * Contexts are plain text (plainLatex): commands dropped and their arguments
 * kept, braces, accents and special letters as the BibTeX reader does them.
 *
 * Inputs: `\input{x}` and `\input x`, `\include`, `\subfile`, `\import{dir}{x}`
 * and `\subimport` (dir and name joined). Bibliography resources:
 * `\bibliography{a,b}`, `\nobibliography`, `\addbibresource`, `\addglobalbib`,
 * `\addsectionbib`. Packages: `\usepackage[...]{a,b}` and `\RequirePackage`.
 * Each as written (not resolved to a project path), in order, once.
 *
 * Untrusted text: keys and contexts lose control characters and the
 * characters that change text direction; keys are cut to MAX_KEY_LENGTH,
 * contexts to MAX_CONTEXT_LENGTH, names to MAX_NAME_LENGTH, never inside a
 * surrogate pair. At most MAX_LABELS_PER_FILE labels and MAX_NAMES_PER_KIND
 * names of each kind are kept.
 *
 * Deliberately left out: \iffalse ... \fi and other conditionals (read as
 * text), \makeatletter (`@` is never a letter), user macros that wrap \label
 * or \section (only the literal commands count), labels defined by packages
 * (\cref's own counters, \bibitem, theorem names), \includegraphics (the index
 * lists files itself), what TeX's catcodes could change, and the meaning of a
 * label after a counter other than the heading's (an \item, a footnote):
 * those get their line.
 */
import { plainBibText } from './bibtex';
import { cutText } from './review';

export interface LabelEntry { key: string; line: number; context: string }          // context: the heading, caption or equation text nearby, as plain text, cut to 80 characters
export interface FileScan { labels: readonly LabelEntry[]; inputs: readonly string[]; bibResources: readonly string[]; packages: readonly string[] }

export const MAX_CONTEXT_LENGTH = 80;
export const MAX_KEY_LENGTH = 200;
export const MAX_NAME_LENGTH = 300;
export const MAX_LABELS_PER_FILE = 10_000;
export const MAX_NAMES_PER_KIND = 1_000;
/** Environments deeper than this are not followed (their \end is ignored too). */
const MAX_FRAMES = 64;
/** Headings and captions open at once that are followed. */
const MAX_CAPTURES = 16;
/** Characters of a heading or caption read for its text. */
const CAPTURE_TEXT = 2_000;
/** Characters before and after a label read for its line, and of an equation row. */
const WINDOW = 400;

const VERBATIM = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'BVerbatim', 'LVerbatim', 'spverbatim', 'lstlisting', 'minted', 'comment',
  'filecontents', 'filecontents*', 'tcblisting',
]);
const FLOATS = new Set([
  'figure', 'figure*', 'table', 'table*', 'subfigure', 'subtable', 'wrapfigure', 'wraptable', 'sidewaysfigure', 'sidewaystable',
  'longtable', 'longtable*', 'SCfigure', 'SCtable', 'marginfigure', 'margintable', 'minipage',
]);
const MATH = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'displaymath', 'math', 'dmath', 'dmath*',
]);
const HEADINGS = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'addchap', 'addsec']);
const BIB_LISTS = new Set(['bibliography', 'nobibliography']);
const BIB_RESOURCES = new Set(['addbibresource', 'addglobalbib', 'addsectionbib']);
const PACKAGES = new Set(['usepackage', 'RequirePackage']);
const INPUTS = new Set(['input', 'include', 'subfile']);
const IMPORTS = new Set(['import', 'subimport']);

const NL = 10;
const CR = 13;
const SPACE = 32;
const TAB = 9;
const FF = 12;
const BACKSLASH = 92;
const LBRACE = 123;
const RBRACE = 125;
const LBRACKET = 91;
const RBRACKET = 93;
const PERCENT = 37;
const STAR = 42;

const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isBlank = (c: number): boolean => c === SPACE || c === TAB || c === CR || c === FF;

/** Control characters and the characters that change the direction of text (they can disguise a key). */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const WHITE = /\s+/g;

/** White space as single spaces, unsafe characters dropped, trimmed. */
function tidy(s: string): string {
  return s.replace(WHITE, ' ').replace(UNSAFE, '').replace(WHITE, ' ').trim();
}

/** Cut to `max`, never inside a surrogate pair, and without a trailing space. */
const cut = (s: string, max: number): string => cutText(s, max).trimEnd();

const COMMENT = /(^|[^\\])%[^\n]*/g;
const LABEL = /\\label(?![a-zA-Z])\s*(?:\[[^\]\n]*\])?\s*\{[^{}]*\}/g;
const BEGIN_END = /\\(?:begin|end)(?![a-zA-Z])\s*\{[^{}]*\}(?:[ \t]*\[([^\][]*)\])?/g;
const VERB = /\\(?:verb|lstinline)\*?([^a-zA-Z\s{])(.*?)\1/g;
const OPTION = /(\\[a-zA-Z]+\*?)\s*\[([^\][{}]*)\]/g;
const LEFT_COMMAND = /\\(?:[a-zA-Z]+\*?|[^a-zA-Z])?/g;

/** LaTeX source as plain text: comments, labels, \begin and \end dropped, commands dropped with their arguments kept, accents and braces as plainBibText reads them. */
function plainLatex(src: string): string {
  const s = src
    .replace(COMMENT, '$1')
    .replace(VERB, ' $2 ')
    .replace(LABEL, ' ')
    .replace(BEGIN_END, ' $1 ')
    .replace(OPTION, '$1{$2} ');
  return tidy(plainBibText(s).replace(LEFT_COMMAND, ' '));
}

const ROW_END = /\\\\|\\end(?![a-zA-Z])/;
const MATH_NOISE = /\\(?:nonumber|notag)(?![a-zA-Z])|\\tag\*?\s*\{[^{}]*\}|&/g;

/** An equation row's source: up to `\\` or `\end`, without labels, tags, alignment marks and comments. */
function mathRow(src: string): string {
  const end = src.search(ROW_END);
  const row = end >= 0 ? src.slice(0, end) : src;
  return cut(tidy(row.replace(COMMENT, '$1').replace(LABEL, ' ').replace(MATH_NOISE, '')), MAX_CONTEXT_LENGTH);
}

/** The last `max` characters of a text, from a word start when one is near, with "…" in front. */
function tail(s: string, max: number): string {
  let t = s.slice(s.length - (max - 1));
  const first = t.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) t = t.slice(1);
  const space = t.indexOf(' ');
  if (space >= 0 && space < 20) t = t.slice(space + 1);
  return `…${t}`;
}

interface Label { key: string; line: number; context: string }
interface Frame { name: string; kind: 'float' | 'math' | 'other'; rowStart: number; lastCaption: string | null; pending: Label[] }
interface Capture { kind: 'heading' | 'caption'; depth: number; start: number; frame: Frame | null; frames: number; pending: Label[] }

class Scanner {
  private i = 0;
  private line = 1;
  private depth = 0;
  private readonly n: number;
  private readonly labels: Label[] = [];
  private readonly inputs = new Set<string>();
  private readonly bibResources = new Set<string>();
  private readonly packages = new Set<string>();
  private readonly frames: Frame[] = [];
  private readonly captures: Capture[] = [];
  /** The heading just closed, while nothing but white space, comments and labels followed it. */
  private afterHeading: string | null = null;
  /** An optional argument opened before this position has no closing `]` before a blank line (so later ones fail fast). */
  private optionFailsBefore = -1;

  constructor(private readonly s: string) {
    this.n = s.length;
  }

  run(): FileScan {
    const s = this.s;
    while (this.i < this.n) {
      const c = s.charCodeAt(this.i);
      if (c === NL) {
        this.newline();
      } else if (isBlank(c)) {
        this.i++;
      } else if (c === PERCENT) {
        this.skipComment();
      } else if (c === LBRACE) {
        this.afterHeading = null;
        this.depth++;
        this.i++;
      } else if (c === RBRACE) {
        this.afterHeading = null;
        this.i++;
        if (this.depth > 0) this.depth--;
        this.closeCaptures();
      } else if (c === BACKSLASH) {
        this.command();
      } else {
        this.afterHeading = null;
        this.i++;
      }
    }
    while (this.captures.length > 0) this.finishCapture(this.captures.length - 1, this.n);
    return {
      labels: this.labels.map(({ key, line, context }) => ({ key, line, context })),
      inputs: [...this.inputs],
      bibResources: [...this.bibResources],
      packages: [...this.packages],
    };
  }

  // --- reading position ---

  /** Moves forward to `to`, counting the line breaks passed. */
  private moveTo(to: number): void {
    const s = this.s;
    for (let k = this.i; k < to; k++) if (s.charCodeAt(k) === NL) this.line++;
    this.i = Math.max(this.i, to);
  }

  /** At a line break: a blank line after it ends every heading and caption argument still open (a paragraph ends them in TeX). */
  private newline(): void {
    this.line++;
    this.i++;
    if (this.captures.length === 0) return;
    let j = this.i;
    while (j < this.n && isBlank(this.s.charCodeAt(j))) j++;
    if (j < this.n && this.s.charCodeAt(j) === NL) while (this.captures.length > 0) this.finishCapture(this.captures.length - 1, this.i);
  }

  private skipComment(): void {
    const s = this.s;
    let j = this.i;
    while (j < this.n && s.charCodeAt(j) !== NL) j++;
    this.i = j;
  }

  /** Past spaces and at most one line break (a blank line is a paragraph, not space). */
  private skipSpace(from: number): number {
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
  private blankAfter(at: number): boolean {
    let j = at + 1;
    while (j < this.n && isBlank(this.s.charCodeAt(j))) j++;
    return j < this.n && this.s.charCodeAt(j) === NL;
  }

  /**
   * An optional `[...]` at `from` (braces inside balanced): the position after
   * its `]`; `from` when there is none; -1 when it is not closed before a blank
   * line or the end.
   */
  private optional(from: number): number {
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
  private simple(from: number): { text: string; end: number } | null {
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

  // --- commands ---

  private command(): void {
    const s = this.s;
    const at = this.i;
    const next = s.charCodeAt(at + 1);
    if (!isLetter(next)) {
      this.afterHeading = null;
      // `\\` ends an equation's row.
      const top = this.frames.at(-1);
      if (next === BACKSLASH && top?.kind === 'math') top.rowStart = at + 2;
      this.i = at + (Number.isNaN(next) || next === NL ? 1 : 2);
      return;
    }
    let j = at + 1;
    while (j < this.n && isLetter(s.charCodeAt(j))) j++;
    const name = s.slice(at + 1, j);
    this.i = j;
    if (name === 'label') {
      this.label(at);
      return;
    }
    this.afterHeading = null;
    if (name === 'verb' || name === 'lstinline') this.verb(name === 'lstinline');
    else if (name === 'begin') this.begin();
    else if (name === 'end') this.end();
    else if (HEADINGS.has(name)) this.startCapture('heading');
    else if (name === 'caption' || name === 'subcaption') this.startCapture('caption');
    else if (name === 'captionof') {
      const type = this.simple(this.skipSpace(this.star()));
      if (type) {
        this.moveTo(type.end);
        this.startCapture('caption');
      }
    } else if (INPUTS.has(name)) this.input(name === 'input');
    else if (IMPORTS.has(name)) this.importFile();
    else if (BIB_LISTS.has(name)) this.list(this.bibResources, false);
    else if (BIB_RESOURCES.has(name)) this.list(this.bibResources, true, false);
    else if (PACKAGES.has(name)) this.list(this.packages, true);
  }

  /** Past an optional `*` after a command name. */
  private star(): number {
    return this.s.charCodeAt(this.i) === STAR ? this.i + 1 : this.i;
  }

  private verb(lstinline: boolean): void {
    const s = this.s;
    let j = this.star();
    if (lstinline) {
      const o = this.optional(j);
      if (o < 0) return;
      j = o;
    }
    if (j >= this.n) return;
    const open = s.charCodeAt(j);
    if (isBlank(open) || open === NL || isLetter(open) || (open === LBRACE && !lstinline)) return;
    const close = open === LBRACE ? RBRACE : open;
    for (let k = j + 1; k < this.n; k++) {
      const c = s.charCodeAt(k);
      if (c === NL || c === CR) return;
      if (c === close) {
        this.i = k + 1;
        return;
      }
    }
  }

  private envName(): string | null {
    const arg = this.simple(this.skipSpace(this.i));
    if (!arg) return null;
    this.moveTo(arg.end);
    return arg.text.trim();
  }

  private begin(): void {
    const name = this.envName();
    if (name === null) return;
    if (VERBATIM.has(name)) {
      const end = this.s.indexOf(`\\end{${name}}`, this.i);
      this.moveTo(end < 0 ? this.n : end);
      return;
    }
    if (this.frames.length >= MAX_FRAMES) return;
    const kind = FLOATS.has(name) ? 'float' : MATH.has(name) ? 'math' : 'other';
    this.frames.push({ name, kind, rowStart: this.i, lastCaption: null, pending: [] });
  }

  private end(): void {
    const name = this.envName();
    if (name === null) return;
    let k = this.frames.length - 1;
    while (k >= 0 && this.frames[k]?.name !== name) k--;
    if (k < 0) return;
    // Arguments still open inside the environment end with it.
    for (let c = this.captures.length - 1; c >= 0; c--) if ((this.captures[c]?.frames ?? 0) > k) this.finishCapture(c, this.i);
    this.frames.length = k;
  }

  /** The innermost float or equation around the reading position. */
  private enclosing(): Frame | null {
    for (let k = this.frames.length - 1; k >= 0; k--) {
      const f = this.frames[k];
      if (f && f.kind !== 'other') return f;
    }
    return null;
  }

  // --- headings and captions: their argument is read where it is, so labels inside it are found ---

  private startCapture(kind: Capture['kind']): void {
    let j = this.skipSpace(this.star());
    const o = this.optional(j);
    if (o < 0) return;
    j = this.skipSpace(o);
    if (j >= this.n || this.s.charCodeAt(j) !== LBRACE) return;
    this.moveTo(j);
    if (this.captures.length >= MAX_CAPTURES) return;
    let frame: Frame | null = null;
    if (kind === 'caption') {
      const f = this.enclosing();
      frame = f?.kind === 'float' ? f : null;
    }
    this.captures.push({ kind, depth: this.depth, start: j + 1, frame, frames: this.frames.length, pending: [] });
  }

  /** After a `}`: the arguments it closed. */
  private closeCaptures(): void {
    for (let c = this.captures.length - 1; c >= 0; c--) {
      const cap = this.captures[c];
      if (!cap || this.depth > cap.depth) break;
      this.finishCapture(c, this.i - 1, true);
    }
  }

  /** Ends the capture at index `c` (and any opened after it) with the text up to `end`. */
  private finishCapture(c: number, end: number, closed = false): void {
    while (this.captures.length > c + 1) this.finishCapture(this.captures.length - 1, end);
    const cap = this.captures.pop();
    if (!cap) return;
    const text = cut(plainLatex(this.s.slice(cap.start, Math.min(end, cap.start + CAPTURE_TEXT))), MAX_CONTEXT_LENGTH);
    for (const l of cap.pending) l.context = text;
    if (cap.kind === 'heading') {
      if (closed) this.afterHeading = text;
    } else if (cap.frame) {
      cap.frame.lastCaption = text;
      for (const l of cap.frame.pending) l.context = text;
      cap.frame.pending = [];
    }
  }

  // --- labels ---

  private label(at: number): void {
    let j = this.skipSpace(this.i);
    const o = this.optional(j);
    if (o < 0) return;
    j = this.skipSpace(o);
    const arg = this.simple(j);
    if (!arg) return;
    this.moveTo(arg.end);
    if (arg.text.includes('#') || arg.text.trim() === '') return;
    if (this.labels.length >= MAX_LABELS_PER_FILE) return;
    const key = cutText(arg.text.replace(/[\r\n]/g, ' ').replace(UNSAFE, ''), MAX_KEY_LENGTH);
    if (key.trim() === '') return;
    const entry: Label = { key, line: this.lineOf(at), context: '' };
    this.labels.push(entry);
    const cap = this.captures.at(-1);
    const frame = this.enclosing();
    // Inside a heading's or caption's argument (opened in the innermost environment): that heading or caption, once it is read.
    if (cap && cap.frames >= this.frames.length) {
      entry.context = this.lineContext(at, arg.end);
      cap.pending.push(entry);
    } else if (frame?.kind === 'math') {
      entry.context = mathRow(this.s.slice(frame.rowStart, Math.min(this.n, frame.rowStart + WINDOW)));
    } else if (frame?.kind === 'float') {
      entry.context = frame.lastCaption ?? this.lineContext(at, arg.end);
      if (frame.lastCaption === null) frame.pending.push(entry);
    } else if (this.afterHeading !== null) {
      entry.context = this.afterHeading;
    } else {
      entry.context = this.lineContext(at, arg.end);
    }
  }

  /** The line of `at`, which the reader has not passed (labels are read where they start, or just after). */
  private lineOf(at: number): number {
    let line = this.line;
    for (let k = at; k < this.i; k++) if (this.s.charCodeAt(k) === NL) line--;
    return line;
  }

  /** The text of the line around a label from `at` to `end`; see the header for what an empty or long line gives. */
  private lineContext(at: number, end: number): string {
    const s = this.s;
    let start = at;
    while (start > 0 && at - start < WINDOW && s.charCodeAt(start - 1) !== NL) start--;
    let stop = end;
    while (stop < this.n && stop - end < WINDOW && s.charCodeAt(stop) !== NL) stop++;
    const whole = plainLatex(s.slice(start, stop));
    if (whole.length <= MAX_CONTEXT_LENGTH && whole !== '') return cut(whole, MAX_CONTEXT_LENGTH);
    if (whole !== '') {
      const before = plainLatex(s.slice(start, at));
      if (before === '') return cut(plainLatex(s.slice(end, stop)), MAX_CONTEXT_LENGTH);
      return before.length <= MAX_CONTEXT_LENGTH ? before : tail(before, MAX_CONTEXT_LENGTH);
    }
    // An empty line: the next one, else the previous one.
    if (stop < this.n) {
      let k = stop + 1;
      while (k < this.n && k - stop < WINDOW && s.charCodeAt(k) !== NL) k++;
      const next = plainLatex(s.slice(stop + 1, k));
      if (next !== '') return cut(next, MAX_CONTEXT_LENGTH);
    }
    if (start > 0) {
      let k = start - 1;
      while (k > 0 && start - k < WINDOW && s.charCodeAt(k - 1) !== NL) k--;
      return cut(plainLatex(s.slice(k, start - 1)), MAX_CONTEXT_LENGTH);
    }
    return '';
  }

  // --- files and packages ---

  private add(set: Set<string>, name: string): void {
    const clean = cutText(name.replace(UNSAFE, '').trim(), MAX_NAME_LENGTH);
    if (clean !== '' && set.size < MAX_NAMES_PER_KIND) set.add(clean);
  }

  /** `\input{x}` or (for \input) `\input x`, `\include{x}`, `\subfile{x}`. */
  private input(bare: boolean): void {
    const j = this.skipSpace(this.star());
    const arg = this.simple(j);
    if (arg) {
      this.moveTo(arg.end);
      this.add(this.inputs, arg.text);
      return;
    }
    if (!bare || this.s.charCodeAt(j) === LBRACE) return;
    const m = /[^\s{}%\\]+/y;
    m.lastIndex = j;
    const word = m.exec(this.s);
    if (!word) return;
    this.moveTo(m.lastIndex);
    this.add(this.inputs, word[0]);
  }

  /** `\import{dir}{x}`, `\subimport{dir}{x}`: the two joined. */
  private importFile(): void {
    const dir = this.simple(this.skipSpace(this.star()));
    if (!dir) return;
    const file = this.simple(this.skipSpace(dir.end));
    if (!file) return;
    this.moveTo(file.end);
    const d = dir.text.trim();
    this.add(this.inputs, d === '' || d.endsWith('/') ? `${d}${file.text.trim()}` : `${d}/${file.text.trim()}`);
  }

  /** `\cmd[opts]{a,b}` (options when `options`), split at commas when `split`. */
  private list(set: Set<string>, options: boolean, split = true): void {
    let j = this.skipSpace(this.star());
    if (options) {
      const o = this.optional(j);
      if (o < 0) return;
      j = this.skipSpace(o);
    }
    const arg = this.simple(j);
    if (!arg) return;
    this.moveTo(arg.end);
    for (const name of split ? arg.text.split(',') : [arg.text]) this.add(set, name);
  }
}

/** Tolerant: never throws; comments, verbatim environments and \verb are not scanned. See the header for every rule. */
export function scanLatex(text: string): FileScan {
  return new Scanner(typeof text === 'string' ? text : '').run();
}
