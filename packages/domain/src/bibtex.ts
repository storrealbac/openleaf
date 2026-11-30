/*
 * A tolerant BibTeX reader (M4c): reads, never validates. Real `.bib` files are
 * messy, and the entries come from other people's libraries, so this never
 * throws and runs in time linear in the input, whatever the input.
 *
 * What it reads:
 *   - entries `@type{key, field = value, ...}` and `@type(key, ...)`, type and
 *     field names in any case (types and field names come out lower case);
 *   - values in braces (nested to any depth), in quotes (a `"` inside braces
 *     does not end them), bare numbers, and macros: `@string` abbreviations and
 *     the month names jan to dec; `#` concatenation of any of these;
 *   - `@comment` and `@preamble` are skipped (with their braced block), and so
 *     is any text between entries, as BibTeX does;
 *   - a byte order mark, Windows line endings, a missing comma between fields;
 *   - an entry missing its closing brace: a line that starts with `@type{`
 *     while a value is still open ends that value and that entry, so one broken
 *     entry does not swallow the rest of the file (an abstract with a line
 *     starting `@word{` would be cut there: the price of the recovery);
 *   - an unterminated entry at the end of the file is read as far as it goes.
 * An entry without a key is skipped. The first of two fields of one name wins.
 * A macro that is not defined reads as empty text, as in BibTeX. Every value is
 * cut at MAX_VALUE_LENGTH characters, so `@string` definitions that double
 * each time cannot grow without bound.
 *
 * Titles and names come out as plain text (plainBibText): braces removed, the
 * common accent commands and special letters turned into characters, the
 * formatting commands Zotero writes (\textit and the like) replaced by their
 * argument, `~` and runs of white space read as one space. Any other command
 * is left as written; math is left as written.
 */

export interface BibEntry {
  key: string;
  type: string;
  title: string | null;
  authors: readonly string[];
  year: string | null;
  /** 1-based, where the entry's `@` is. */
  line: number;
}

/**
 * Duplicate keys, two kinds. BibTeX's keys are written case-sensitively in a
 * file but BibTeX itself compares them ignoring case (it stops at the second
 * spelling), so both are worth a warning, told apart:
 *   - duplicates: keys written exactly the same more than once (each listed
 *     once, in the order of first appearance);
 *   - caseDuplicates: groups of different spellings of one key, equal but for
 *     case (each spelling once, in order of first appearance).
 * generatedLooking: how many keys look like the ones Zotero makes up when an
 * item has no stored key (isGeneratedLookingKey); such keys change when the
 * entry does.
 */
export interface BibKeyReport {
  duplicates: readonly string[];
  caseDuplicates: readonly (readonly string[])[];
  generatedLooking: number;
}

/** No value is longer than this (in UTF-16 code units). */
export const MAX_VALUE_LENGTH = 100_000;

/** Lookup tables without a prototype, so a macro or command named `constructor` finds nothing. */
const table = (entries: Record<string, string>): Readonly<Record<string, string | undefined>> => Object.assign(Object.create(null) as Record<string, string>, entries);

const MONTHS = table({
  jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June',
  jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December',
});

const AT = 64;
const LBRACE = 123;
const RBRACE = 125;
const LPAREN = 40;
const RPAREN = 41;
const QUOTE = 34;
const HASH = 35;
const COMMA = 44;
const EQUALS = 61;
const NEWLINE = 10;

const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 0xfeff || c === 0xa0;
const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/** Characters that end a field name, a macro name or a key. */
const isDelimiter = (c: number): boolean =>
  isSpace(c) || c === COMMA || c === EQUALS || c === LBRACE || c === RBRACE || c === LPAREN || c === RPAREN || c === QUOTE || c === HASH || c === AT;

class Reader {
  pos = 0;
  /** Lines start at these positions: counted as the reader goes, so finding an entry's line is O(1). */
  private lineAt = 0;
  private line = 1;
  readonly macros = new Map<string, string>();

  constructor(readonly s: string) {}

  get done(): boolean {
    return this.pos >= this.s.length;
  }

  code(at = this.pos): number {
    return at < this.s.length ? this.s.charCodeAt(at) : -1;
  }

  /** The 1-based line of `at` (positions are asked for in increasing order). */
  lineOf(at: number): number {
    for (let i = this.lineAt; i < at; i++) if (this.s.charCodeAt(i) === NEWLINE) this.line++;
    this.lineAt = Math.max(this.lineAt, at);
    return this.line;
  }

  skipSpace(): void {
    while (this.pos < this.s.length && isSpace(this.s.charCodeAt(this.pos))) this.pos++;
  }

  /** A run of characters up to a delimiter. */
  word(): string {
    const start = this.pos;
    while (this.pos < this.s.length && !isDelimiter(this.s.charCodeAt(this.pos))) this.pos++;
    return this.s.slice(start, this.pos);
  }

  /**
   * At `pos` (a line break), whether the next line starts an entry: optional
   * blanks, `@`, letters, optional blanks, `{` or `(`. Looks at most at that
   * line's start, so a value scanned to its end is still scanned once.
   */
  entryStartsAfter(at: number): boolean {
    let i = at + 1;
    const s = this.s;
    while (i < s.length && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9 || s.charCodeAt(i) === 13)) i++;
    if (s.charCodeAt(i) !== AT) return false;
    i++;
    const letters = i;
    while (i < s.length && isLetter(s.charCodeAt(i))) i++;
    if (i === letters) return false;
    while (i < s.length && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9)) i++;
    const c = s.charCodeAt(i);
    return c === LBRACE || c === LPAREN;
  }

  /**
   * A braced group's content; `pos` is just after its `{`. Ends after the
   * matching `}`, at the end of the text, or (when `recover`) before a line
   * that starts an entry, which is left for the caller. Returns the content and
   * whether it was closed.
   */
  braced(recover: boolean): { text: string; closed: boolean } {
    const s = this.s;
    const start = this.pos;
    let depth = 1;
    while (this.pos < s.length) {
      const c = s.charCodeAt(this.pos);
      if (c === LBRACE) depth++;
      else if (c === RBRACE) {
        depth--;
        if (depth === 0) {
          const text = s.slice(start, this.pos);
          this.pos++;
          return { text, closed: true };
        }
      } else if (c === NEWLINE && recover && this.entryStartsAfter(this.pos)) {
        return { text: s.slice(start, this.pos), closed: false };
      }
      this.pos++;
    }
    return { text: s.slice(start), closed: false };
  }

  /** A quoted value's content; `pos` is just after its `"`. A `"` inside braces does not end it. */
  quoted(): { text: string; closed: boolean } {
    const s = this.s;
    const start = this.pos;
    let depth = 0;
    while (this.pos < s.length) {
      const c = s.charCodeAt(this.pos);
      if (c === LBRACE) depth++;
      else if (c === RBRACE) depth = Math.max(0, depth - 1);
      else if (c === QUOTE && depth === 0) {
        const text = s.slice(start, this.pos);
        this.pos++;
        return { text, closed: true };
      } else if (c === NEWLINE && this.entryStartsAfter(this.pos)) {
        return { text: s.slice(start, this.pos), closed: false };
      }
      this.pos++;
    }
    return { text: s.slice(start), closed: false };
  }

  /**
   * A value: parts joined by `#`. `pos` is at its first part. Stops before the
   * `,` or closing delimiter after it. `broken`: an open part ran into the next
   * entry or the end of the text, so the entry ends here.
   */
  value(): { text: string; broken: boolean } {
    let out = '';
    const add = (part: string): void => {
      if (out.length < MAX_VALUE_LENGTH) out += part.length + out.length > MAX_VALUE_LENGTH ? part.slice(0, MAX_VALUE_LENGTH - out.length) : part;
    };
    for (;;) {
      this.skipSpace();
      const c = this.code();
      if (c === LBRACE || c === QUOTE) {
        this.pos++;
        const part = c === LBRACE ? this.braced(true) : this.quoted();
        add(part.text);
        if (!part.closed) return { text: out, broken: true };
      } else if (c !== -1 && !isDelimiter(c)) {
        const name = this.word();
        if (/^\d+$/.test(name)) add(name);
        else {
          const lower = name.toLowerCase();
          add(this.macros.get(lower) ?? MONTHS[lower] ?? '');
        }
      } else {
        // Nothing where a part should be (`title = ,`): an empty value.
        return { text: out, broken: false };
      }
      this.skipSpace();
      if (this.code() !== HASH) return { text: out, broken: false };
      this.pos++;
    }
  }

  /** Skips a balanced block opened at `pos` (`{` or `(`), for @comment and @preamble. */
  skipBlock(): void {
    const open = this.code();
    this.pos++;
    if (open === LBRACE) {
      this.braced(true);
      return;
    }
    // `(` ... `)`: braces inside are balanced on their own.
    let depth = 0;
    while (!this.done) {
      const c = this.code();
      if (c === LBRACE) depth++;
      else if (c === RBRACE) depth = Math.max(0, depth - 1);
      else if (c === RPAREN && depth === 0) {
        this.pos++;
        return;
      } else if (c === NEWLINE && this.entryStartsAfter(this.pos)) return;
      this.pos++;
    }
  }
}

/** Tolerant: an entry it cannot read is skipped; `@comment`, `@string` and `@preamble` are not entries. Never throws. */
export function parseBibEntries(text: string): BibEntry[] {
  const r = new Reader(typeof text === 'string' ? text : '');
  const out: BibEntry[] = [];
  const s = r.s;
  while (!r.done) {
    const at = s.indexOf('@', r.pos);
    if (at < 0) break;
    r.pos = at + 1;
    r.skipSpace();
    const typeStart = r.pos;
    while (!r.done && isLetter(r.code())) r.pos++;
    const type = s.slice(typeStart, r.pos).toLowerCase();
    if (type === '') continue;
    r.skipSpace();
    const open = r.code();
    if (open !== LBRACE && open !== LPAREN) continue;
    if (type === 'comment' || type === 'preamble') {
      r.skipBlock();
      continue;
    }
    r.pos++;
    const close = open === LBRACE ? RBRACE : RPAREN;
    if (type === 'string') {
      readString(r, close);
      continue;
    }
    const entry = readEntry(r, close);
    if (entry && entry.key !== '') out.push({ ...entry, type, line: r.lineOf(at) });
  }
  return out;
}

/** `@string{name = value}`; `pos` is after the opening delimiter. */
function readString(r: Reader, close: number): void {
  r.skipSpace();
  const name = r.word().toLowerCase();
  r.skipSpace();
  if (name === '' || r.code() !== EQUALS) {
    skipToEnd(r, close);
    return;
  }
  r.pos++;
  const { text, broken } = r.value();
  r.macros.set(name, text);
  if (!broken) skipToEnd(r, close);
}

/** Skips to just after the entry's closing delimiter, or before the next entry's line, or to the end. */
function skipToEnd(r: Reader, close: number): void {
  while (!r.done) {
    const c = r.code();
    if (c === close) {
      r.pos++;
      return;
    }
    if (c === LBRACE) {
      r.pos++;
      if (!r.braced(true).closed) return;
      continue;
    }
    if (c === NEWLINE && r.entryStartsAfter(r.pos)) return;
    r.pos++;
  }
}

/** An entry's key and fields; `pos` is after the opening delimiter. Null when it has no key. */
function readEntry(r: Reader, close: number): Omit<BibEntry, 'type' | 'line'> | null {
  r.skipSpace();
  const s = r.s;
  // The key runs to a comma, white space or the closing delimiter.
  const keyStart = r.pos;
  while (!r.done) {
    const c = r.code();
    if (c === COMMA || isSpace(c) || c === close || c === LBRACE || c === RBRACE || c === AT || c === EQUALS || c === QUOTE) break;
    r.pos++;
  }
  let key = s.slice(keyStart, r.pos);
  r.skipSpace();
  // `@article{title = ...}`: what looked like the key is a field name, so there is no key.
  if (r.code() === EQUALS) {
    key = '';
    r.pos = keyStart;
  }
  const fields = new Map<string, string>();
  for (;;) {
    r.skipSpace();
    const c = r.code();
    if (c === -1) break;
    if (c === close) {
      r.pos++;
      break;
    }
    if (c === COMMA) {
      r.pos++;
      continue;
    }
    // An `@` where a field should be: this entry is not closed and the next one starts.
    if (c === AT) break;
    const name = r.word().toLowerCase();
    if (name === '') {
      // A stray character (a brace, a quote, `#`, `=`): skipped.
      if (c === LBRACE) {
        r.pos++;
        if (!r.braced(true).closed) break;
      } else r.pos++;
      continue;
    }
    r.skipSpace();
    if (r.code() !== EQUALS) continue;
    r.pos++;
    const { text, broken } = r.value();
    if (!fields.has(name)) fields.set(name, text);
    if (broken) break;
  }
  if (key === '') return null;
  return {
    key,
    title: nonEmpty(plainBibText(fields.get('title') ?? '')),
    authors: names(fields.get('author') ?? fields.get('editor') ?? ''),
    year: yearOf(fields),
  };
}

const nonEmpty = (s: string): string | null => (s === '' ? null : s);

function yearOf(fields: ReadonlyMap<string, string>): string | null {
  const year = fields.get('year');
  if (year !== undefined && plainBibText(year) !== '') return plainBibText(year);
  const date = /^\s*\{*\s*(\d{4})/.exec(fields.get('date') ?? '');
  return date?.[1] ?? null;
}

/** Splits `s` at depth-0 matches of `sep` (a regex with the g and y flags unused: tested at each position). */
function splitTop(s: string, at: (s: string, i: number) => number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === LBRACE) depth++;
    else if (c === RBRACE) depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const len = at(s, i);
      if (len > 0) {
        parts.push(s.slice(start, i));
        start = i + len;
        i = start - 1;
      }
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** Length of " and " (any case, any white space around it) at `i`, else 0. */
function andAt(s: string, i: number): number {
  if (!isSpace(s.charCodeAt(i))) return 0;
  let j = i;
  while (j < s.length && isSpace(s.charCodeAt(j))) j++;
  if (s.slice(j, j + 3).toLowerCase() !== 'and') return 0;
  let k = j + 3;
  if (k >= s.length || !isSpace(s.charCodeAt(k))) return 0;
  while (k < s.length && isSpace(s.charCodeAt(k))) k++;
  // Only the white space before the next name is consumed, so "x and and y" splits twice.
  return k - i - 1;
}

const commaAt = (s: string, i: number): number => (s.charCodeAt(i) === COMMA ? 1 : 0);

/** A name list as plain text, each in natural order: "First von Last, Jr". "others" reads as "et al.". */
function names(value: string): string[] {
  const out: string[] = [];
  for (const raw of splitTop(value, andAt)) {
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    if (trimmed.toLowerCase() === 'others') {
      out.push('et al.');
      continue;
    }
    const parts = splitTop(trimmed, commaAt).map((p) => plainBibText(p));
    let name: string;
    if (parts.length === 1) name = parts[0] ?? '';
    else if (parts.length === 2) name = [parts[1], parts[0]].filter((p) => p !== '').join(' ');
    else name = [[parts.slice(2).join(', '), parts[0]].filter((p) => p !== '').join(' '), parts[1]].filter((p) => p !== '').join(', ');
    if (name !== '') out.push(name);
  }
  return out;
}

/** Accent commands to the combining mark they put on the next letter. */
const ACCENTS = table({
  "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
  u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊', d: '̣', b: '̱',
});
/** Commands that are a letter or a sign. */
const LETTERS = table({
  ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  '&': '&', '%': '%', '$': '$', '#': '#', _: '_', '{': '{', '}': '}', ' ': ' ',
  textbackslash: '\\', textasciicircum: '^', textasciitilde: '~', textendash: '–', textemdash: '—', textquoteright: '’', textquoteleft: '‘',
});
/** Formatting commands whose argument is the text (what Zotero's export writes for rich text). */
const FORMATTING = new Set(['textit', 'textbf', 'textsc', 'textsuperscript', 'textsubscript', 'emph', 'textup', 'textsl', 'textrm', 'textsf', 'texttt', 'textnormal', 'mkbibquote', 'mkbibemph', 'enquote', 'nocase']);

/**
 * A field value as plain text: braces removed, common accents and letters as
 * characters, Zotero's formatting commands replaced by their argument, `~` and
 * white space as single spaces, trimmed. Any other command is left as written.
 */
export function plainBibText(value: string): string {
  let out = '';
  const s = value;
  let i = 0;
  /** The next base letter for an accent: `{x}`, `x`, `\i`, `{\i}`; returns it and moves `i` past it. */
  const base = (): string => {
    while (i < s.length && s.charCodeAt(i) === 32) i++;
    let braced = false;
    if (s.charCodeAt(i) === LBRACE) {
      braced = true;
      i++;
    }
    let letter = '';
    if (s[i] === '\\' && (s[i + 1] === 'i' || s[i + 1] === 'j') && !isLetter(s.charCodeAt(i + 2))) {
      letter = s[i + 1] ?? '';
      i += 2;
    } else if (i < s.length && s.charCodeAt(i) !== RBRACE) {
      const cp = s.codePointAt(i) ?? 0;
      letter = String.fromCodePoint(cp);
      i += letter.length;
    }
    if (braced && s.charCodeAt(i) === RBRACE) i++;
    return letter;
  };
  while (i < s.length) {
    const ch = s[i] ?? '';
    if (ch === '{' || ch === '}') {
      i++;
      continue;
    }
    if (ch === '~') {
      out += ' ';
      i++;
      continue;
    }
    if (ch !== '\\') {
      out += ch;
      i++;
      continue;
    }
    const next = s[i + 1];
    if (next === undefined) {
      out += ch;
      i++;
      continue;
    }
    // A control symbol: an accent of one sign, or an escaped sign.
    if (!isLetter(next.charCodeAt(0))) {
      const accent = ACCENTS[next];
      if (accent !== undefined) {
        i += 2;
        const letter = base();
        out += letter === '' ? next : `${letter}${accent}`.normalize('NFC');
        continue;
      }
      const sign = LETTERS[next];
      out += sign ?? `\\${next}`;
      i += 2;
      continue;
    }
    // A control word.
    let j = i + 1;
    while (j < s.length && isLetter(s.charCodeAt(j))) j++;
    const word = s.slice(i + 1, j);
    const accent = word.length === 1 ? ACCENTS[word] : undefined;
    if (accent !== undefined && LETTERS[word] === undefined) {
      i = j;
      const letter = base();
      out += letter === '' ? '' : `${letter}${accent}`.normalize('NFC');
      continue;
    }
    const letter = LETTERS[word];
    if (letter !== undefined) {
      i = j;
      // TeX eats the blanks after a control word; `{}` after it ends it too.
      while (i < s.length && s.charCodeAt(i) === 32) i++;
      out += letter;
      continue;
    }
    if (FORMATTING.has(word)) {
      i = j;
      while (i < s.length && s.charCodeAt(i) === 32) i++;
      continue;
    }
    out += `\\${word}`;
    i = j;
    if (s.charCodeAt(i) === LBRACE) out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Whether a key looks like one Zotero's BibTeX and BibLaTeX export generated
 * (translators/BibTeX.js buildCiteKey, format "%a_%t_%y"): the first
 * creator's last name in lower case (spaces as `_`, or `noauthor`), `_`, the
 * first title word (or `notitle`), `_`, the year in digits (or `nodate`), and
 * an optional `-1`, `-2` that a collision within one export adds. Only the
 * characters a-z, 0-9, `_` and `-` (what the export keeps for items added
 * since 2020).
 *
 * A heuristic for a warning. False positives: keys a person or Better BibTeX
 * chose in the same shape (`smith_climate_2019` typed by hand, or a BBT
 * formula `auth.lower + "_" + title... + "_" + year`). False negatives:
 * generated keys of items added before 2020 that kept other characters
 * (`o'brien_x_2001`), and generated keys from a changed export format.
 */
export function isGeneratedLookingKey(key: string): boolean {
  return /^[a-z0-9-][a-z0-9_-]*_[a-z0-9-]*_(?:\d+|nodate)(?:-\d+)?$/.test(key);
}

export function checkBibKeys(entries: readonly BibEntry[]): BibKeyReport {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const dupSet = new Set<string>();
  const spellings = new Map<string, Set<string>>();
  let generatedLooking = 0;
  for (const { key } of entries) {
    if (isGeneratedLookingKey(key)) generatedLooking++;
    if (seen.has(key)) {
      if (!dupSet.has(key)) {
        dupSet.add(key);
        duplicates.push(key);
      }
    } else seen.add(key);
    const folded = key.toLowerCase();
    const list = spellings.get(folded);
    if (!list) spellings.set(folded, new Set([key]));
    else list.add(key);
  }
  const caseDuplicates = [...spellings.values()].filter((l) => l.size > 1).map((l) => [...l]);
  return { duplicates, caseDuplicates, generatedLooking };
}
