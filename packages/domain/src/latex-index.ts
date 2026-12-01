import { plainBibText } from './bibtex';
import {
  FLOAT_ENVIRONMENTS as FLOATS,
  HEADING_COMMANDS as HEADINGS,
  MATH_ENVIRONMENTS as MATH,
  VERBATIM_ENVIRONMENTS as VERBATIM,
  blankAfter,
  lexMemo,
  optional,
  simple,
  skipSpace,
  verbEnd,
} from './latex-lex';
import { cutText } from './review';

const NL = 10;
const BACKSLASH = 92;
const LBRACE = 123;
const RBRACE = 125;
const PERCENT = 37;
const STAR = 42;
const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isBlank = (c: number): boolean => c === 32 || c === 9 || c === 13 || c === 12;

export interface LabelEntry { key: string; line: number; context: string }
export interface FileScan { labels: readonly LabelEntry[]; inputs: readonly string[]; bibResources: readonly string[]; packages: readonly string[] }

export const MAX_CONTEXT_LENGTH = 80;
export const MAX_KEY_LENGTH = 200;
export const MAX_NAME_LENGTH = 300;
export const MAX_LABELS_PER_FILE = 10_000;
export const MAX_NAMES_PER_KIND = 1_000;
const MAX_FRAMES = 64;
const MAX_CAPTURES = 16;
const CAPTURE_TEXT = 2_000;
const WINDOW = 400;

const BIB_LISTS = new Set(['bibliography', 'nobibliography']);
const BIB_RESOURCES = new Set(['addbibresource', 'addglobalbib', 'addsectionbib']);
const PACKAGES = new Set(['usepackage', 'RequirePackage']);
const INPUTS = new Set(['input', 'include', 'subfile']);
const IMPORTS = new Set(['import', 'subimport']);

// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const WHITE = /\s+/g;

function tidy(s: string): string {
  return s.replace(WHITE, ' ').replace(UNSAFE, '').replace(WHITE, ' ').trim();
}

const cut = (s: string, max: number): string => cutText(s, max).trimEnd();

const COMMENT = /(^|[^\\])%[^\n]*/g;
const LABEL = /\\label(?![a-zA-Z])\s*(?:\[[^\]\n]*\])?\s*\{[^{}]*\}/g;
const BEGIN_END = /\\(?:begin|end)(?![a-zA-Z])\s*\{[^{}]*\}(?:[ \t]*\[([^\][]*)\])?/g;
const VERB = /\\(?:verb|lstinline)\*?([^a-zA-Z\s{])(.*?)\1/g;
const OPTION = /(\\[a-zA-Z]+\*?)\s*\[([^\][{}]*)\]/g;
const LEFT_COMMAND = /\\(?:[a-zA-Z]+\*?|[^a-zA-Z])?/g;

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

function mathRow(src: string): string {
  const end = src.search(ROW_END);
  const row = end >= 0 ? src.slice(0, end) : src;
  return cut(tidy(row.replace(COMMENT, '$1').replace(LABEL, ' ').replace(MATH_NOISE, '')), MAX_CONTEXT_LENGTH);
}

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
  private readonly n: number;
  private readonly memo = lexMemo();
  private line = 1;
  private depth = 0;
  private readonly labels: Label[] = [];
  private readonly inputs = new Set<string>();
  private readonly bibResources = new Set<string>();
  private readonly packages = new Set<string>();
  private readonly frames: Frame[] = [];
  private readonly captures: Capture[] = [];
  private afterHeading: string | null = null;
  constructor(private readonly s: string) {
    this.n = s.length;
  }

  private skipSpace(from: number): number {
    return skipSpace(this.s, from);
  }

  private blankAfter(at: number): boolean {
    return blankAfter(this.s, at);
  }

  private optional(from: number): number {
    return optional(this.s, from, this.memo);
  }

  private simple(from: number): { text: string; end: number } | null {
    return simple(this.s, from);
  }

  private verbEnd(from: number, lstinline: boolean): number {
    return verbEnd(this.s, from, lstinline, this.memo);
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

  private moveTo(to: number): void {
    const s = this.s;
    for (let k = this.i; k < to; k++) if (s.charCodeAt(k) === NL) this.line++;
    this.i = Math.max(this.i, to);
  }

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

  private command(): void {
    const s = this.s;
    const at = this.i;
    const next = s.charCodeAt(at + 1);
    if (!isLetter(next)) {
      this.afterHeading = null;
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

  private star(): number {
    return this.s.charCodeAt(this.i) === STAR ? this.i + 1 : this.i;
  }

  private verb(lstinline: boolean): void {
    const end = this.verbEnd(this.i, lstinline);
    if (end >= 0) this.i = end;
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
    for (let c = this.captures.length - 1; c >= 0; c--) if ((this.captures[c]?.frames ?? 0) > k) this.finishCapture(c, this.i);
    this.frames.length = k;
  }

  private enclosing(): Frame | null {
    for (let k = this.frames.length - 1; k >= 0; k--) {
      const f = this.frames[k];
      if (f && f.kind !== 'other') return f;
    }
    return null;
  }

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

  private closeCaptures(): void {
    for (let c = this.captures.length - 1; c >= 0; c--) {
      const cap = this.captures[c];
      if (!cap || this.depth > cap.depth) break;
      this.finishCapture(c, this.i - 1, true);
    }
  }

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

  private lineOf(at: number): number {
    let line = this.line;
    for (let k = at; k < this.i; k++) if (this.s.charCodeAt(k) === NL) line--;
    return line;
  }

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

  private add(set: Set<string>, name: string): void {
    const clean = cutText(name.replace(UNSAFE, '').trim(), MAX_NAME_LENGTH);
    if (clean !== '' && set.size < MAX_NAMES_PER_KIND) set.add(clean);
  }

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

  private importFile(): void {
    const dir = this.simple(this.skipSpace(this.star()));
    if (!dir) return;
    const file = this.simple(this.skipSpace(dir.end));
    if (!file) return;
    this.moveTo(file.end);
    const d = dir.text.trim();
    this.add(this.inputs, d === '' || d.endsWith('/') ? `${d}${file.text.trim()}` : `${d}/${file.text.trim()}`);
  }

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

export function scanLatex(text: string): FileScan {
  return new Scanner(typeof text === 'string' ? text : '').run();
}
