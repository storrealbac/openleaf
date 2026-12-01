import {
  ENVIRONMENTS,
  FILE_INCLUDES,
  FLOAT,
  FLOAT_MACROS,
  HEADER_TEXT,
  IGNORE,
  LETTER_MACROS,
  LOGOGRAM,
  MACRO_COUNTS,
  MACROS,
  MATH,
  NOOPTION,
  OPTION,
  OTHER_TEXT,
  PACKAGE_MACROS,
  PACKAGES,
  PREAMBLE,
  PREAMBLE_MACROS,
  SPECARG,
  TEXT,
  TO_DISPLAY,
  TO_FLOAT,
  TO_HEADER,
  TO_INLINE,
  XALL,
  XX,
  XXX,
  type Counter,
  type IncludeKind,
  type Rule,
} from './texcount-rules';

export interface WordCount {
  words: number;
  headers: number;
  captions: number;
  inlineMath: number;
  displayMath: number;
  perFile: ReadonlyMap<string, number>;
  missing: readonly string[];
}

const PRIORITY = [XALL, XXX, XX, SPECARG, FLOAT, MATH, IGNORE, PREAMBLE, TO_FLOAT, TO_HEADER, TO_INLINE, TO_DISPLAY, OTHER_TEXT, HEADER_TEXT, TEXT];
const newState = (sub: number, old: number): number => PRIORITY.find((s) => s === old || s === sub) ?? old;
const isText = (s: number): boolean => s >= TEXT;
const isParsed = (s: number): boolean => s >= TEXT || s === PREAMBLE;
const isExclude = (s: number): boolean => s <= FLOAT;
const incEnvir = (s: number): boolean => s > XX;

const TEXT_COUNTER: Readonly<Record<number, Counter>> = { [TEXT]: 'words', [HEADER_TEXT]: 'headers', [OTHER_TEXT]: 'captions' };
const TRANSITION: Readonly<Record<number, [number, Counter]>> = {
  [TO_HEADER]: [HEADER_TEXT, 'headerCount'],
  [TO_INLINE]: [MATH, 'inlineMath'],
  [TO_DISPLAY]: [MATH, 'displayMath'],
  [TO_FLOAT]: [FLOAT, 'floatCount'],
};

const BASE = `(?:(?![${LOGOGRAM}])[\\p{Alphabetic}\\p{Nd}])`;
const LETTER = `(?:${BASE}|\\\\['"\`~^=](?:${BASE}|\\{${BASE}\\})|\\\\(?:${LETTER_MACROS.join('|')})(?:\\{\\}|\\s+|\\b))`;
const WORD = new RegExp(`(?:${LETTER}+|${LETTER}+\\{${LETTER}+\\}|\\{${LETTER}+\\}${LETTER}+)(?:[-'.]?(?:${LETTER}+|\\{${LETTER}+\\}))*`, 'uy');
const LOGOGRAM_CHAR = new RegExp(`[${LOGOGRAM}]`, 'uy');
const SIMPLE_CHAR = /\w/y;
const MACRO = /\\(?:[a-zA-Z@]+|[^a-zA-Z@\s])/y;
const OPTION_PATTERN = /\[[^[\]\n]*\]/y;

const T_SPACE = 0;
const T_WORD = 1;
const T_MACRO = 2;
const T_MATH = 3;
const T_BRACE = 4;
const T_TC = 5;
const T_OTHER = 6;
interface Token { type: number; text: string }

interface Source { path: string; text: string; pos: number }

const PARAM = Symbol('param');

class Counts {
  words = 0;
  headers = 0;
  captions = 0;
  inlineMath = 0;
  displayMath = 0;
  headerCount = 0;
  floatCount = 0;
}

class WordCounter {
  private readonly stack: Source[] = [];
  private readonly counts = new Counts();
  private readonly perFile = new Map<string, number>();
  private readonly missing: string[] = [];
  private readonly visited = new Set<string>();
  private readonly macros = new Map(MACROS);
  private readonly preambleMacros = new Map(PREAMBLE_MACROS);
  private readonly floatMacros = new Map(FLOAT_MACROS);
  private readonly envirs = new Map(ENVIRONMENTS);
  private readonly macroCounts = new Map(MACRO_COUNTS);
  private readonly includes = new Map(FILE_INCLUDES);
  private readonly packages = new Set<string>();
  private readonly baseDir: string;

  constructor(
    private readonly files: ReadonlyMap<string, string>,
    mainFile: string,
  ) {
    const slash = mainFile.lastIndexOf('/');
    this.baseDir = slash >= 0 ? mainFile.slice(0, slash + 1) : '';
    this.enter(mainFile);
  }

  run(): WordCount {
    while (!this.eof()) this.parseUnit(TEXT);
    const { words, headers, captions, inlineMath, displayMath } = this.counts;
    return { words, headers, captions, inlineMath, displayMath, perFile: this.perFile, missing: this.missing };
  }

  private enter(path: string): boolean {
    const text = this.files.get(path);
    if (text === undefined) {
      if (!this.missing.includes(path)) this.missing.push(path);
      return false;
    }
    this.visited.add(path);
    if (!this.perFile.has(path)) this.perFile.set(path, 0);
    this.stack.push({ path, text, pos: 0 });
    return true;
  }

  private top(): Source | null {
    for (;;) {
      const s = this.stack.at(-1);
      if (!s) return null;
      if (s.pos < s.text.length) return s;
      this.stack.pop();
    }
  }

  private eof(): boolean {
    return this.top() === null;
  }

  private match(re: RegExp, take = true): RegExpExecArray | null {
    const s = this.top();
    if (!s) return null;
    re.lastIndex = s.pos;
    const m = re.exec(s.text);
    if (m && take) s.pos = re.lastIndex;
    return m;
  }

  private rest(): string {
    const s = this.top();
    if (!s) return '';
    const blank = s.text.slice(s.pos).search(/\n[ \t]*\n/);
    return blank < 0 ? s.text.slice(s.pos) : s.text.slice(s.pos, s.pos + blank + 1);
  }

  private skip(n: number): void {
    const s = this.top();
    if (s) s.pos += n;
  }

  private next(simple: boolean): Token | null {
    for (;;) {
      const s = this.top();
      if (!s) return null;
      const t = this.rawToken(s, simple);
      if (t) return t;
    }
  }

  private rawToken(s: Source, simple: boolean): Token | null {
    const text = s.text;
    const c = text[s.pos] ?? '';
    if (c === ' ' || c === '\t' || c === '\f') {
      let p = s.pos;
      while (text[p] === ' ' || text[p] === '\t' || text[p] === '\f') p++;
      const t = text.slice(s.pos, p);
      s.pos = p;
      return { type: T_SPACE, text: t };
    }
    if (c === '\n' || c === '\r') {
      s.pos += text.startsWith('\r\n', s.pos) ? 2 : 1;
      return null;
    }
    if (!simple) {
      const w = this.match(WORD) ?? this.match(LOGOGRAM_CHAR);
      if (w) return { type: T_WORD, text: w[0] };
    } else {
      const ch = this.match(SIMPLE_CHAR);
      if (ch) {
        WORD.lastIndex = 0;
        const whole = WORD.exec(ch[0]);
        return { type: whole && whole[0] === ch[0] ? T_WORD : T_OTHER, text: ch[0] };
      }
    }
    if (c === '\\') {
      const n = text[s.pos + 1];
      if (n === '{' || n === '}' || n === '%') {
        s.pos += 2;
        return { type: T_OTHER, text: `\\${n}` };
      }
      const m = this.match(MACRO);
      if (m) return { type: T_MACRO, text: m[0] };
      s.pos++;
      return { type: T_OTHER, text: c };
    }
    if (c === '$') {
      const two = text[s.pos + 1] === '$';
      s.pos += two ? 2 : 1;
      return { type: T_MATH, text: two ? '$$' : '$' };
    }
    if (c === '{' || c === '}') {
      s.pos++;
      return { type: T_BRACE, text: c };
    }
    if (c === '%') {
      let eol = text.indexOf('\n', s.pos);
      if (eol < 0) eol = text.length;
      const line = text.slice(s.pos, eol).replace(/\r$/, '');
      s.pos += line.length;
      if (/^%+TC:\s*endignore\b/i.test(line)) return { type: T_TC, text: '%TC:endignore' };
      if (/^%+TC:/i.test(line)) return { type: T_TC, text: line };
      return null;
    }
    s.pos += c.length > 0 ? c.length : 1;
    return { type: T_OTHER, text: c };
  }

  private add(counter: Counter, n = 1): void {
    this.counts[counter] += n;
    if (counter === 'words') {
      const path = this.stack.at(-1)?.path;
      if (path !== undefined) this.perFile.set(path, (this.perFile.get(path) ?? 0) + n);
    }
  }

  private countMacro(name: string, state: number): boolean {
    const def = this.macroCounts.get(name);
    if (def === undefined) return false;
    if (typeof def === 'number') {
      const counter = TEXT_COUNTER[state];
      if (counter) this.add(counter, def);
    } else for (const counter of def) this.add(counter);
    return true;
  }

  private parseUnit(state: number, end?: string | typeof PARAM): void {
    const transition = TRANSITION[state];
    if (transition) {
      this.add(transition[1]);
      state = transition[0];
    }
    const simple = end === PARAM;
    const until = end === PARAM ? undefined : end;
    for (let t = this.next(simple); t; t = this.next(simple)) {
      if (until !== undefined && t.text === until && t.type !== T_WORD) return;
      if (state === PREAMBLE && t.text === '\\begin' && /^\{\s*document\s*\}/.test(this.rest())) state = TEXT;
      if (state !== XALL && t.type !== T_SPACE) {
        if (t.type === T_BRACE) {
          if (t.text === '{') this.parseUnit(state, '}');
        } else if (t.type === T_TC) {
          this.parseTc(t.text);
        } else if (t.type === T_WORD) {
          const counter = TEXT_COUNTER[state];
          if (counter) this.add(counter);
        } else if (state !== XXX) {
          if (t.text === '\\documentclass') {
            this.gobbleOptions();
            this.match(/\{\s*[^{}\s]+\s*\}/y);
            while (!this.eof()) this.parseUnit(PREAMBLE);
          } else if (t.type === T_MACRO) {
            this.parseMacro(t.text, state);
          } else if (t.text === '$') {
            this.parseMath(state, 'inlineMath', '$');
          } else if (t.text === '$$') {
            if (until !== '$') this.parseMath(state, 'displayMath', '$$');
          }
        }
      }
      if (end === undefined || end === PARAM) return;
    }
  }

  private parseMath(state: number, counter: Counter, end: string): void {
    if (isText(state)) this.add(counter);
    this.parseUnit(MATH, end);
  }

  private parseTc(text: string): void {
    if (text === '%TC:endignore') return;
    if (/^%+TC:\s*ignore\b/i.test(text)) this.parseUnit(XALL, '%TC:endignore');
  }

  private parseMacro(name: string, state: number): void {
    if (name === '\\end' && incEnvir(state)) return;
    let r: Rule | undefined;
    if (name === '\\begin' && incEnvir(state)) {
      this.parseEnvir(state);
    } else if (name === '\\verb') {
      this.parseVerb();
    } else if (isParsed(state) && PACKAGE_MACROS.has(name)) {
      this.gobbleModifier();
      if (this.match(/\s*\[/y)) this.parseUnit(IGNORE, ']');
      this.gobbleOptions();
      const list = this.match(/\{([^{}]*)\}/y);
      if (list?.[1]) for (const p of list[1].split(',')) this.loadPackage(p.trim());
      this.gobbleOptions();
    } else if (isParsed(state) && this.includes.has(name)) {
      this.parseInclude(this.includes.get(name) ?? 'input');
    } else if (state === FLOAT && (r = this.floatMacros.get(name)) !== undefined) {
      this.gobbleParams(r, TEXT);
    } else if (state === PREAMBLE && (r = this.preambleMacros.get(name)) !== undefined) {
      this.countMacro(name, TEXT);
      this.gobbleParams(r, TEXT);
    } else if (isExclude(state)) {
      this.gobbleOptions();
    } else if (name === '\\(') {
      this.parseMath(state, 'inlineMath', '\\)');
    } else if (name === '\\[') {
      this.parseMath(state, 'displayMath', '\\]');
    } else if (/^\\[egx]?def$/.test(name)) {
      const m = /^[^{]*\{/.exec(this.rest());
      if (m) this.skip(m[0].length - 1);
      this.parseUnit(XX);
    } else if ((r = this.macros.get(name)) !== undefined) {
      this.countMacro(name, state);
      this.gobbleParams(r, state);
    } else if (!this.countMacro(name, state)) {
      this.gobbleOptions();
    }
  }

  private gobbleParams(r: Rule, old: number): void {
    const states = typeof r === 'number' ? Array.from({ length: r }, () => IGNORE) : r;
    if (states.length > 0) this.gobbleModifier();
    let auto = true;
    for (let j = 0; j < states.length; j++) {
      let p = states[j] ?? IGNORE;
      if (p === OPTION) {
        p = states[++j] ?? IGNORE;
        if (this.match(/\s*\[/y)) this.parseUnit(newState(p, old), ']');
      } else if (p === NOOPTION) {
        auto = false;
      } else {
        if (auto) this.gobbleOptions();
        this.parseUnit(newState(p, old), PARAM);
      }
    }
    if (auto) this.gobbleOptions();
  }

  private gobbleModifier(): void {
    this.match(/\*/y);
  }

  private gobbleOptions(): void {
    for (;;) {
      this.match(/[ \t\f]*(?:(?:\r\n|\r|\n)[ \t\f]*)?/y);
      if (!this.match(OPTION_PATTERN)) return;
    }
  }

  private parseVerb(): void {
    this.gobbleModifier();
    const rest = this.rest();
    const delim = rest[0];
    if (delim === undefined || /\s/.test(delim)) return;
    const close = rest.indexOf(delim, 1);
    if (close < 0 || rest.slice(1, close).includes('\n')) return;
    this.skip(close + 1);
  }

  private parseEnvir(state: number): void {
    this.gobbleSpace();
    const m = this.match(/\{([^{}\s]+)\}[ \t\r\f]*/y);
    if (!m?.[1]) return;
    const name = m[1];
    const key = `begin${name}`;
    this.countMacro(key, state);
    const r = this.macros.get(key);
    if (r !== undefined) this.gobbleParams(r, TEXT);
    else this.gobbleOptions();
    const defined = this.envirs.get(name);
    const sub = defined === undefined ? state : newState(defined, state);
    if (incEnvir(sub)) {
      this.parseUnit(sub, '\\end');
      this.gobbleSpace();
      this.match(/\{[^{}\s]+\}[ \t\r\f]*/y);
      return;
    }
    const closing = new RegExp(`\\s*\\{${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\}[ \\t\\r\\f]*`, 'y');
    while (!this.eof()) {
      this.parseUnit(sub, '\\end');
      if (this.match(closing)) return;
    }
  }

  private gobbleSpace(): void {
    this.match(/[ \t\f]*(?:(?:\r\n|\r|\n)[ \t\f]*)*/y);
  }

  private parseInclude(kind: IncludeKind): void {
    let name: string | undefined;
    if (kind === 'input') {
      name = (this.match(/\s*\{([^{}\s]+)\}/y) ?? this.match(/\s*([^{}%\\\s]+)/y) ?? this.match(/\s*\{(.+?)\}/y))?.[1];
    } else {
      name = this.match(/\s*\{([^{}%]*)\}/y)?.[1];
    }
    if (name === undefined) return;
    const base = resolve(this.baseDir, name.trim());
    const candidates = kind === 'texfile' ? [`${base}.tex`] : /\.tex$/i.test(base) ? [base] : [`${base}.tex`, base];
    const found = candidates.find((c) => this.files.has(c));
    if (found === undefined) {
      const reported = candidates[0] ?? base;
      if (!this.missing.includes(reported)) this.missing.push(reported);
      return;
    }
    if (this.visited.has(found)) return;
    this.enter(found);
  }

  private loadPackage(name: string): void {
    if (this.packages.has(name)) return;
    this.packages.add(name);
    const p = PACKAGES[name];
    if (!p) return;
    for (const [k, v] of Object.entries(p.macros ?? {})) this.macros.set(k, v);
    for (const [k, v] of Object.entries(p.counts ?? {})) this.macroCounts.set(k, v);
    for (const [k, v] of Object.entries(p.envirs ?? {})) this.envirs.set(k, v);
    for (const [k, v] of Object.entries(p.includes ?? {})) this.includes.set(k, v);
    for (const s of p.sub ?? []) this.loadPackage(s);
  }
}

function resolve(dir: string, name: string): string {
  const out: string[] = [];
  for (const part of `${name.startsWith('/') ? '' : dir}${name}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export function countWords(files: ReadonlyMap<string, string>, mainFile: string): WordCount {
  return new WordCounter(files, mainFile).run();
}
