export interface BibEntry {
  key: string;
  type: string;
  title: string | null;
  authors: readonly string[];
  year: string | null;
  line: number;
}

export interface BibKeyReport {
  duplicates: readonly string[];
  caseDuplicates: readonly (readonly string[])[];
  generatedLooking: number;
}

export const MAX_VALUE_LENGTH = 100_000;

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
const isDelimiter = (c: number): boolean =>
  isSpace(c) || c === COMMA || c === EQUALS || c === LBRACE || c === RBRACE || c === LPAREN || c === RPAREN || c === QUOTE || c === HASH || c === AT;

class Reader {
  pos = 0;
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

  lineOf(at: number): number {
    for (let i = this.lineAt; i < at; i++) if (this.s.charCodeAt(i) === NEWLINE) this.line++;
    this.lineAt = Math.max(this.lineAt, at);
    return this.line;
  }

  skipSpace(): void {
    while (this.pos < this.s.length && isSpace(this.s.charCodeAt(this.pos))) this.pos++;
  }

  word(): string {
    const start = this.pos;
    while (this.pos < this.s.length && !isDelimiter(this.s.charCodeAt(this.pos))) this.pos++;
    return this.s.slice(start, this.pos);
  }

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
        return { text: out, broken: false };
      }
      this.skipSpace();
      if (this.code() !== HASH) return { text: out, broken: false };
      this.pos++;
    }
  }

  skipBlock(): void {
    const open = this.code();
    this.pos++;
    if (open === LBRACE) {
      this.braced(true);
      return;
    }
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

function readEntry(r: Reader, close: number): Omit<BibEntry, 'type' | 'line'> | null {
  r.skipSpace();
  const s = r.s;
  const keyStart = r.pos;
  while (!r.done) {
    const c = r.code();
    if (c === COMMA || isSpace(c) || c === close || c === LBRACE || c === RBRACE || c === AT || c === EQUALS || c === QUOTE) break;
    r.pos++;
  }
  let key = s.slice(keyStart, r.pos);
  r.skipSpace();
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
    if (c === AT) break;
    const name = r.word().toLowerCase();
    if (name === '') {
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

function andAt(s: string, i: number): number {
  if (!isSpace(s.charCodeAt(i))) return 0;
  let j = i;
  while (j < s.length && isSpace(s.charCodeAt(j))) j++;
  if (s.slice(j, j + 3).toLowerCase() !== 'and') return 0;
  let k = j + 3;
  if (k >= s.length || !isSpace(s.charCodeAt(k))) return 0;
  while (k < s.length && isSpace(s.charCodeAt(k))) k++;
  return k - i - 1;
}

const commaAt = (s: string, i: number): number => (s.charCodeAt(i) === COMMA ? 1 : 0);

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

const ACCENTS = table({
  "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
  u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊', d: '̣', b: '̱',
});
const LETTERS = table({
  ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  '&': '&', '%': '%', '$': '$', '#': '#', _: '_', '{': '{', '}': '}', ' ': ' ',
  textbackslash: '\\', textasciicircum: '^', textasciitilde: '~', textendash: '–', textemdash: '—', textquoteright: '’', textquoteleft: '‘',
});
const FORMATTING = new Set(['textit', 'textbf', 'textsc', 'textsuperscript', 'textsubscript', 'emph', 'textup', 'textsl', 'textrm', 'textsf', 'texttt', 'textnormal', 'mkbibquote', 'mkbibemph', 'enquote', 'nocase']);

export function plainBibText(value: string): string {
  let out = '';
  const s = value;
  let i = 0;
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
