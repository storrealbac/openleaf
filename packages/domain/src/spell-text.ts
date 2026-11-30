/*
 * The words of a LaTeX file's running text, with their positions, for the
 * spell check (M4f). A tolerant reader of text other people write: it never
 * throws, reads the text once (linear time, whatever the input), and every
 * rule below has its test in spell-text.test.ts.
 *
 * What it knows of LaTeX it shares: which arguments of a command are text and
 * which are not, and which environments are verbatim or mathematics, come from
 * texcount's tables (texcount-rules.ts, which the word count follows) with the
 * environment lists and readers of the project index (latex-lex.ts); the
 * spell check adds, in SPELL_RULES below, what texcount counts differently
 * from what a spell check needs (texcount counts a \cite's note and drops a
 * \section's short title; here the opposite).
 *
 * A word: a letter, then letters, combining marks and digits, with an
 * apostrophe (' or ’) or a hyphen inside it when a letter or digit follows
 * (`l'homme`, `well-known`); at either end they are not part of it. `word` is
 * the text as written with ’ made '; `from` and `to` are UTF-16 offsets into
 * the text. LaTeX's `--`, `---`, `~`, quotes and every other character
 * separate words. Logograms (the scripts texcount counts one by one) are not
 * letters here: no dictionary of the spell check has them.
 *
 * Not returned:
 *   - a word with a digit (`x86`, `3D`), a word of one letter, a word longer
 *     than MAX_SPELL_WORD_LENGTH;
 *   - a word interrupted by a command or a brace, every piece of it: a word
 *     that touches `{`, `}`, an accent command (`\'`, `\"`, `\^`, `\c`, `\v`
 *     ...), `\-` or a letter command (`\ss`, `\ae`, `\o` ...) with no space in
 *     between (`caf\'e`, `hy\-phen`, `Stra{\ss}e`, `\"{o}ffentlich`); a babel
 *     shorthand inside a word (`Stra"se`). A space or `~` after a command ends
 *     it (`\LaTeX is` checks `is`);
 *   - a word joined to another by `.`, `_` or `@` (`main.tex`, `var_name`,
 *     `ada@example.org`): file names, identifiers and addresses;
 *   - all capitals is a word like any other (the dictionary decides).
 *
 * What is checked: the running text, and the text arguments of commands:
 * headings and captions with their short form (`\section[Short]{Long}`),
 * footnotes, `\emph`, `\textbf` and the like, `\item[Label]`, theorem names,
 * the second argument of `\href`, `\text{}` (and `\mbox`, `\intertext` ...)
 * inside mathematics. An unknown command: its `[...]` options are skipped and
 * its `{...}` arguments are read as text, as texcount and Overleaf read them
 * (most user macros wrap text: `\todo{...}`, `\hl{...}`; key-taking commands
 * this knows are in the tables).
 *
 * What is skipped: command and environment names; the arguments of the
 * \ref family, the \cite family (their notes too), \label, \input (braced or
 * not), \include, \includegraphics, \usepackage, \documentclass,
 * \bibliography, \bibliographystyle, \addbibresource, \url, the first argument
 * of \href, \bibitem, glossary keys, colours, lengths, counters, definitions
 * (\newcommand, \def ...), `\texttt` (it holds code), `\foreignlanguage` (text
 * in another language), every argument texcount ignores, and the options of
 * all of those; a `[...]` that holds options (`\includegraphics[width=...]`,
 * `\begin{figure}[htbp]`, `\footnote[3]`); mathematics (`$`, `$$`, `\(`,
 * `\[`, equation-like environments); comments; verbatim-like environments
 * (and tikzpicture and other code), `\verb`, `\lstinline`, `\mintinline`; the
 * preamble (between \documentclass and \begin{document}) except the text
 * arguments of commands there (`\title`); everything after \end{document}.
 *
 * State across lines, and recovery, as TeX recovers:
 *   - a blank line ends every mathematics still open (TeX: "Missing $
 *     inserted"); an unclosed math environment's `\end` still closes it later;
 *   - a skipped argument not closed before a blank line ends there (TeX: a
 *     runaway argument); a text argument stays open to its `}`;
 *   - `\verb` not closed on its line skips to the end of the line;
 *   - a verbatim environment never closed hides the rest of the file, as it
 *     does from LaTeX;
 *   - a stray `}`, `\end`, `\)`, `\]` changes nothing; groups nested deeper
 *     than MAX_DEPTH are counted, not followed.
 *
 * Deliberately left out: \iffalse ... \fi and other conditionals (read as
 * text), catcode changes (`\makeatletter`: `@` is never a letter), user
 * macros' meaning (only the tables), beamer overlay specifications (`<2>`:
 * read as text, which holds no word), the text of `\begin{otherlanguage}` (read
 * as text in the project's language).
 */
import { MATH_ENVIRONMENTS, VERBATIM_ENVIRONMENTS, blankAfter, lexMemo, optional, simple, skipSpace, verbEnd } from './latex-lex';
import {
  ENVIRONMENTS,
  HEADER_TEXT,
  IGNORE,
  LETTER_MACROS,
  LOGOGRAM,
  MACROS,
  NOOPTION,
  OPTION,
  OTHER_TEXT,
  PACKAGES,
  TEXT,
  TO_DISPLAY,
  TO_HEADER,
  TO_INLINE,
  XALL,
  XXX,
  type Rule,
} from './texcount-rules';

export interface SpellWord { from: number; to: number; word: string }     // offsets in the text (UTF-16); word: as written, with ’ made '

/** Longer "words" (UTF-16 code units) are not returned: no language has them, and a checker should not be sent them. */
export const MAX_SPELL_WORD_LENGTH = 100;
/** Groups and arguments nested deeper are counted, not followed (TeX's own limit is 255). */
const MAX_DEPTH = 256;

/*
 * A command's parameters, one character each:
 *   o  an optional [...] that is skipped      O  an optional [...] that is text
 *   m  a {...} that is skipped                M  a {...} that is text
 *   u  a {...} or |...| read raw and skipped (a URL: `%` and `\` are not special)
 *   x  a {...} that is mathematics (\ensuremath)
 *   g  every [...] and {...} that follows, skipped (\cites[..][..]{a}[..]{b})
 * Before every mandatory parameter, options are skipped (texcount's rule).
 */
type SpellRule = string;

const CHECKED_STATES = new Set([TEXT, HEADER_TEXT, OTHER_TEXT, TO_HEADER]);

/** A texcount rule (a number of ignored parameters, or one state per parameter) as a SpellRule. */
function fromTexcount(r: Rule): SpellRule {
  if (typeof r === 'number') return 'm'.repeat(r);
  let out = '';
  for (let j = 0; j < r.length; j++) {
    const p = r[j] ?? IGNORE;
    if (p === OPTION) out += CHECKED_STATES.has(r[++j] ?? IGNORE) ? 'O' : 'o';
    else if (p !== NOOPTION) out += CHECKED_STATES.has(p) ? 'M' : 'm';
  }
  return out;
}

const words = (list: string): string[] => list.split(' ');

/** What a spell check reads differently from texcount, or what texcount does not know. Keys as texcount's: `\name`, or `begin<name>` for an environment's parameters. */
const SPELL_RULES: Readonly<Record<string, SpellRule>> = (() => {
  const r: Record<string, SpellRule> = {};
  const set = (rule: SpellRule, names: string, prefix = '\\'): void => {
    for (const n of words(names)) r[`${prefix}${n}`] = rule;
  };
  // Headings and captions: the short form is text too.
  set('OM', 'part chapter section subsection subsubsection paragraph subparagraph addchap addsec minisec caption subcaption title subtitle');
  set('mOM', 'captionof');
  // References and citations, with their notes.
  set('m', 'ref pageref eqref autoref autopageref cref Cref cpageref Cpageref vref Vref vpageref nameref Nameref labelcref namecref nameCref lcnamecref subref fref Fref zcref');
  set('mm', 'crefrange Crefrange cpagerefrange Cpagerefrange');
  set('m', 'cite citep citet citealp citealt citeauthor citeyear citeyearpar Citep Citet Citealp Citealt Citeauthor nocite parencite Parencite textcite Textcite autocite Autocite footcite footcitetext smartcite Smartcite supercite fullcite footfullcite citetitle citeurl citedate citenum Cite shortcite citeA citeN onlinecite');
  set('g', 'cites Cites parencites Parencites textcites Textcites autocites Autocites footcites smartcites Smartcites supercites');
  // Files, packages, bibliography, addresses.
  set('m', 'label bibitem include includeonly subfile includegraphics includepdf includesvg includestandalone lstinputlisting usepackage RequirePackage documentclass LoadClass usetikzlibrary usepgfplotslibrary tcbuselibrary bibliography nobibliography bibliographystyle addbibresource addglobalbib addsectionbib graphicspath');
  set('mm', 'import subimport inputminted');
  set('u', 'url nolinkurl doi');
  set('uM', 'href');
  // Keys, colours, fonts, languages, units, settings: not prose.
  set('m', 'texttt index glossary gls Gls GLS glspl Glspl GLSpl glstext glsfirst glsdesc glssymbol glsname glsadd acrshort Acrshort acrlong Acrlong acrfull Acrfull ac Ac acs acl Acl acf Acf acp Acp acsp aclp Aclp acfp Acfp acused');
  set('m', 'color pagecolor cellcolor rowcolor columncolor arrayrulecolor fontfamily setmainfont setsansfont setmonofont setmathfont selectlanguage setdefaultlanguage setmainlanguage setotherlanguage babelprovide');
  set('m', 'si num unit ang sisetup captionsetup hypersetup pgfplotsset tikzset tikz lstset tcbset setlist linespread setstretch usetheme usecolortheme usefonttheme useinnertheme useoutertheme theoremstyle');
  set('mm', 'SI qty numrange foreignlanguage colorlet newfontfamily DeclareMathOperator DeclareRobustCommand providecommand newglossaryentry numberwithin newcolumntype newtcolorbox setbeamertemplate setbeamercolor setbeamerfont pgfmathsetmacro crefformat Crefformat');
  set('mmm', 'SIrange qtyrange definecolor rowcolors newlist crefname Crefname NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand');
  set('mmmm', 'NewDocumentEnvironment RenewDocumentEnvironment titlespacing');
  set('mmmmm', 'titleformat');
  set('mmM', 'newacronym multirow');
  set('mM', 'newtheorem');
  // Environments' parameters: widths and column specifications.
  set('mm', 'tabularx tabulary xltabular tabular*', 'begin');
  set('m', 'longtable supertabular array subfigure subtable multicols multicols* column adjustbox otherlanguage otherlanguage* alignat alignat*', 'begin');
  return r;
})();

/** Every command's rule: texcount's, its packages' (all of them: one file does not say what is loaded), then the spell check's own. */
const RULES: ReadonlyMap<string, SpellRule> = (() => {
  const m = new Map<string, SpellRule>();
  for (const [k, v] of MACROS) m.set(k, fromTexcount(v));
  for (const p of Object.values(PACKAGES)) for (const [k, v] of Object.entries(p.macros ?? {})) m.set(k, fromTexcount(v));
  for (const [k, v] of Object.entries(SPELL_RULES)) m.set(k, v);
  return m;
})();

/** Commands whose argument is text inside mathematics. */
const MATH_TEXT = new Set(words('text textrm textit textbf textsf textup textmd textnormal textsc textsl emph mbox hbox fbox intertext shortintertext'));

/** Environments skipped whole, to their literal `\end{name}`: verbatim (the index's list), texcount's ignored ones (tikzpicture, alltt, comment ...), and code. */
const SKIPPED_ENVIRONMENTS: ReadonlySet<string> = (() => {
  const s = new Set([...VERBATIM_ENVIRONMENTS, ...words('pgfpicture circuitikz forest tikzcd luacode luacode* pycode sagesilent sageblock asy asydef dot2tex gnuplot')]);
  const ignored = (state: number): boolean => state === XALL || state === XXX;
  for (const [name, state] of ENVIRONMENTS) if (ignored(state)) s.add(name);
  for (const p of Object.values(PACKAGES)) for (const [name, state] of Object.entries(p.envirs ?? {})) if (ignored(state)) s.add(name);
  return s;
})();

/** Mathematics environments: the index's list and texcount's. */
const MATH_ENVS: ReadonlySet<string> = (() => {
  const s = new Set([...MATH_ENVIRONMENTS, ...words('IEEEeqnarray IEEEeqnarray* empheq darray')]);
  for (const [name, state] of ENVIRONMENTS) if (state === TO_INLINE || state === TO_DISPLAY) s.add(name);
  return s;
})();

/** Commands that make a letter, or put an accent on one: a word touching one is in pieces. */
const GLUE_WORDS = new Set([...LETTER_MACROS, ...words('l L i j c d b t r k u v H th TH dh DH ng NG dj DJ')]);

// Character codes and classes, local: in hot loops an imported binding costs a property read under Vitest's transform.
const NL = 10;
const BACKSLASH = 92;
const LBRACE = 123;
const RBRACE = 125;
const RBRACKET = 93;
const PERCENT = 37;
const STAR = 42;
const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isBlank = (c: number): boolean => c === 32 || c === 9 || c === 13 || c === 12;
const DOLLAR = 36;
const APOSTROPHE = 39;
const QUOTE = 34;
const HYPHEN = 45;
const DOT = 46;
const AT = 64;
const UNDERSCORE = 95;
const RIGHT_QUOTE = 0x2019;
const LPAREN = 40;
const RPAREN = 41;
const LBRACKET_CODE = 91;
/** Accent commands of one character, and `\-`: `\'e`, `hy\-phen`. */
const isAccentSymbol = (c: number): boolean => c === APOSTROPHE || c === QUOTE || c === 96 || c === 94 || c === 126 || c === 61 || c === DOT || c === HYPHEN;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isInnerJoin = (c: number): boolean => c === APOSTROPHE || c === RIGHT_QUOTE || c === HYPHEN || c === 0x2010 || c === 0x2011;

// Character classes beyond ASCII, cached for the basic plane.
const OTHER = 1;
const LETTER = 2;
const MARK = 3;
const NUMBER = 4;
const LOGOGRAM_RE = new RegExp(`[${LOGOGRAM}]`, 'u');
const LETTER_RE = /\p{L}/u;
const MARK_RE = /\p{M}/u;
const NUMBER_RE = /\p{N}/u;
const bmpClass = new Uint8Array(0x10000);

function classify(cp: number): number {
  const ch = String.fromCodePoint(cp);
  if (LOGOGRAM_RE.test(ch)) return OTHER;
  if (LETTER_RE.test(ch)) return LETTER;
  if (MARK_RE.test(ch)) return MARK;
  if (NUMBER_RE.test(ch)) return NUMBER;
  return OTHER;
}

/** The class of the code point at `at` (ASCII included), and its width in code units. */
function classAt(s: string, at: number): { cls: number; width: number } {
  const c = s.charCodeAt(at);
  if (c < 128) return { cls: isLetter(c) ? LETTER : isDigit(c) ? NUMBER : OTHER, width: 1 };
  if (c >= 0xd800 && c <= 0xdbff) {
    const cp = s.codePointAt(at) ?? c;
    return cp > 0xffff ? { cls: classify(cp), width: 2 } : { cls: OTHER, width: 1 };
  }
  let k = bmpClass[c] ?? 0;
  if (k === 0) {
    k = c >= 0xdc00 && c <= 0xdfff ? OTHER : classify(c);
    bmpClass[c] = k;
  }
  return { cls: k, width: 1 };
}

const isWordChar = (s: string, at: number): boolean => {
  if (at < 0 || at >= s.length) return false;
  const k = classAt(s, at).cls;
  return k === LETTER || k === NUMBER || k === MARK;
};

// Frames: what an open group, argument, option, mathematics or environment does to the text inside it.
const K_BRACE = 0;
const K_OPT = 1;
const K_DOLLAR = 2;
const K_DDOLLAR = 3;
const K_PAREN = 4;
const K_BRACKET = 5;
const K_ENV = 6;
const isMathOpener = (k: number): boolean => k === K_DOLLAR || k === K_DDOLLAR || k === K_PAREN || k === K_BRACKET;

interface Frame {
  kind: number;
  /** Inside mathematics: nothing is a word. */
  math: boolean;
  /** Text to check (false in the preamble, outside the text arguments there). */
  check: boolean;
  /** An environment's name. */
  name: string;
  /** An option's closing `]`. */
  closeAt: number;
  /** The rest of the command's parameters, read once this frame closes. */
  rule: SpellRule;
  next: number;
}

class SpellReader {
  private i = 0;
  private readonly n: number;
  private readonly memo = lexMemo();
  private readonly out: SpellWord[] = [];
  private readonly stack: Frame[] = [];
  /** `{` past MAX_DEPTH, closed by the next `}`s. */
  private overflow = 0;
  private readonly counts = [0, 0, 0, 0, 0, 0, 0];
  private readonly envCounts = new Map<string, number>();
  /** The closing `]` of each open text option, innermost last. */
  private readonly optCloses: number[] = [];
  /** The index of the lowest frame inside mathematics, or -1. */
  private firstMath = -1;
  private preamble = false;
  /** A word starting here follows an accent or letter command with nothing between. */
  private glueAt = -1;
  /** `\def` found no body before this position. */
  private defFailsBefore = -1;
  /** Skipped environments with no `\end` after the place they were last looked for. */
  private readonly unclosed = new Set<string>();

  constructor(private readonly s: string) {
    this.n = s.length;
  }

  // --- the shared readers (latex-lex.ts) on this text ---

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

  run(): SpellWord[] {
    const s = this.s;
    const n = this.n;
    while (this.i < n) {
      const close = this.optCloses.length > 0 ? (this.optCloses[this.optCloses.length - 1] ?? -1) : -1;
      if (close >= 0 && this.i > close) this.closeOption();
      const c = s.charCodeAt(this.i);
      if (c < 128) {
        if (isLetter(c) || isDigit(c)) {
          this.word();
          continue;
        }
        switch (c) {
          case BACKSLASH:
            this.command();
            break;
          case PERCENT: {
            const eol = s.indexOf('\n', this.i);
            this.i = eol < 0 ? n : eol;
            break;
          }
          case LBRACE:
            this.i++;
            this.open(K_BRACE);
            break;
          case RBRACE:
            this.i++;
            this.closeBrace();
            break;
          case RBRACKET:
            if (this.i === close) {
              this.closeOption();
              break;
            }
            this.i++;
            break;
          case DOLLAR:
            this.dollar();
            break;
          case NL:
            this.i++;
            if (this.firstMath >= 0 && this.blankAfter(this.i - 1)) this.endMath();
            break;
          default:
            this.i++;
        }
        continue;
      }
      const { cls, width } = classAt(s, this.i);
      if (cls === LETTER || cls === NUMBER) this.word();
      else this.i += width;
    }
    return this.out;
  }

  // --- frames ---

  private top(): Frame | undefined {
    return this.stack[this.stack.length - 1];
  }

  private inMath(): boolean {
    return this.top()?.math ?? false;
  }

  private checking(): boolean {
    const t = this.top();
    return t ? t.check && !t.math : !this.preamble;
  }

  /** Opens a frame; false (nothing opened) past MAX_DEPTH. A brace past it is counted. */
  private open(kind: number, opts: { math?: boolean; check?: boolean; name?: string; closeAt?: number; rule?: SpellRule; next?: number } = {}): boolean {
    if (this.stack.length >= MAX_DEPTH) {
      if (kind === K_BRACE) this.overflow++;
      return false;
    }
    const t = this.top();
    const math = opts.math ?? t?.math ?? false;
    const f: Frame = { kind, math, check: opts.check ?? (t ? t.check : !this.preamble), name: opts.name ?? '', closeAt: opts.closeAt ?? -1, rule: opts.rule ?? '', next: opts.next ?? 0 };
    if (math && this.firstMath < 0) this.firstMath = this.stack.length;
    this.stack.push(f);
    this.counted(f, 1);
    return true;
  }

  private counted(f: Frame, d: number): void {
    this.counts[f.kind] = (this.counts[f.kind] ?? 0) + d;
    if (f.kind === K_ENV) this.envCounts.set(f.name, (this.envCounts.get(f.name) ?? 0) + d);
    if (f.kind === K_OPT) {
      if (d > 0) this.optCloses.push(f.closeAt);
      else this.optCloses.pop();
    }
  }

  /** Closes frames down to and including the innermost one of `kind` (and `name`); the caller knows there is one. Its cost is the frames closed. */
  private closeTo(kind: number, name = ''): Frame | undefined {
    for (;;) {
      const f = this.stack.pop();
      if (!f) return undefined;
      this.counted(f, -1);
      if (this.firstMath >= this.stack.length) this.firstMath = -1;
      if (f.kind === kind && (kind !== K_ENV || f.name === name)) return f;
    }
  }

  private closeBrace(): void {
    if (this.overflow > 0) {
      this.overflow--;
      return;
    }
    if ((this.counts[K_BRACE] ?? 0) === 0) return;
    const f = this.closeTo(K_BRACE);
    if (f?.rule) this.params(f.rule, f.next);
  }

  /** At a text option's `]` (or past it, when something skipped over it). */
  private closeOption(): void {
    const f = this.closeTo(K_OPT);
    if (!f) return;
    if (this.i <= f.closeAt) this.i = f.closeAt + 1;
    if (f.rule) this.params(f.rule, f.next);
  }

  /** A blank line: every mathematics still open ends (math environments stay open for their \end, as text). Each frame is visited once. */
  private endMath(): void {
    const st = this.stack;
    let w = this.firstMath;
    for (let k = this.firstMath; k < st.length; k++) {
      const f = st[k];
      if (!f) continue;
      if (isMathOpener(f.kind)) {
        this.counted(f, -1);
        continue;
      }
      f.math = false;
      st[w++] = f;
    }
    // counted() popped the option closes of removed frames; none are options, so the list is intact.
    st.length = w;
    this.firstMath = -1;
  }

  private dollar(): void {
    const t = this.top();
    if (t?.kind === K_DOLLAR) {
      this.closeTo(K_DOLLAR);
      this.i++;
    } else if (this.s.charCodeAt(this.i + 1) === DOLLAR) {
      if (t?.kind === K_DDOLLAR) this.closeTo(K_DDOLLAR);
      else this.open(K_DDOLLAR, { math: true });
      this.i += 2;
    } else {
      this.open(K_DOLLAR, { math: true });
      this.i++;
    }
  }

  // --- words ---

  private word(): void {
    const s = this.s;
    const n = this.n;
    const start = this.i;
    let j = start;
    let letters = 0;
    let digit = false;
    let curly = false;
    for (;;) {
      while (j < n) {
        const c = s.charCodeAt(j);
        if (c < 128) {
          if (isLetter(c)) letters++;
          else if (isDigit(c)) digit = true;
          else break;
          j++;
          continue;
        }
        const { cls, width } = classAt(s, j);
        if (cls === LETTER) letters++;
        else if (cls === NUMBER) digit = true;
        else if (cls !== MARK) break;
        j += width;
      }
      const c = s.charCodeAt(j);
      if (isInnerJoin(c) && j + 1 < n) {
        const next = classAt(s, j + 1).cls;
        if (next === LETTER || next === NUMBER) {
          if (c === RIGHT_QUOTE) curly = true;
          j++;
          continue;
        }
      }
      break;
    }
    this.i = j;
    if (letters < 2 || digit || j - start > MAX_SPELL_WORD_LENGTH || !this.checking()) return;
    if (this.joinedBefore(start) || this.joinedAfter(j)) return;
    const text = s.slice(start, j);
    this.out.push({ from: start, to: j, word: curly ? text.replace(/’/g, "'") : text });
  }

  /** Whether the word starting at `start` is the end of something longer: after `}`, an accent, `"` in a word, or `.`, `_`, `@`. */
  private joinedBefore(start: number): boolean {
    if (start === this.glueAt) return true;
    const s = this.s;
    const p = s.charCodeAt(start - 1);
    if (p === RBRACE || p === UNDERSCORE || p === AT) return true;
    if (p === QUOTE || p === DOT) return isWordChar(s, start - 2);
    return false;
  }

  /** Whether the word ending at `end` goes on: `{`, an accent or letter command, `"` and a letter, `.` and a letter, `_`, `@`. */
  private joinedAfter(end: number): boolean {
    const s = this.s;
    const c = s.charCodeAt(end);
    if (c === LBRACE || c === UNDERSCORE || c === AT) return true;
    if (c === DOT) return isWordChar(s, end + 1);
    if (c === QUOTE) {
      const d = s.charCodeAt(end + 1);
      return isWordChar(s, end + 1) || d === HYPHEN || d === 124 || d === 61 || d === 126;
    }
    if (c === BACKSLASH) {
      const d = s.charCodeAt(end + 1);
      if (isAccentSymbol(d) || d === UNDERSCORE) return true;
      if (!isLetter(d)) return false;
      let k = end + 1;
      while (k < this.n && isLetter(s.charCodeAt(k))) k++;
      return GLUE_WORDS.has(s.slice(end + 1, k));
    }
    return false;
  }

  // --- commands ---

  private command(): void {
    const s = this.s;
    const at = this.i;
    const next = s.charCodeAt(at + 1);
    if (!isLetter(next)) {
      this.symbol(at, next);
      return;
    }
    let j = at + 1;
    while (j < this.n && isLetter(s.charCodeAt(j))) j++;
    const name = s.slice(at + 1, j);
    this.i = j;
    if (GLUE_WORDS.has(name)) this.glueAt = j;
    if (name === 'begin') {
      this.begin();
      return;
    }
    if (name === 'end') {
      this.end();
      return;
    }
    if (this.inMath()) {
      if (MATH_TEXT.has(name)) this.startRule('M');
      return;
    }
    switch (name) {
      case 'verb':
      case 'lstinline':
        this.verbatim(this.verbEnd(this.i, name === 'lstinline'));
        return;
      case 'mintinline':
        this.mintinline();
        return;
      case 'input':
        this.input();
        return;
      case 'def':
      case 'gdef':
      case 'edef':
      case 'xdef':
        this.def();
        return;
      case 'ensuremath':
        this.startRule('x');
        return;
      case 'documentclass':
        this.preamble = true;
        break;
    }
    const rule = RULES.get(`\\${name}`);
    if (rule !== undefined) this.startRule(rule);
    else this.i = this.pastOptions(this.i);
  }

  /** `\` and one other character (or nothing). */
  private symbol(at: number, next: number): void {
    if (Number.isNaN(next)) {
      this.i = at + 1;
      return;
    }
    if (next === NL) {
      // A control space at the end of a line: the line break is still one.
      this.i = at + 1;
      return;
    }
    this.i = at + (next >= 0xd800 && next <= 0xdbff ? 3 : 2);
    if (isAccentSymbol(next)) {
      this.glueAt = this.i;
      return;
    }
    switch (next) {
      case LPAREN:
        this.open(K_PAREN, { math: true });
        break;
      case RPAREN:
        if ((this.counts[K_PAREN] ?? 0) > 0) this.closeTo(K_PAREN);
        break;
      case LBRACKET_CODE:
        this.open(K_BRACKET, { math: true });
        break;
      case RBRACKET:
        if ((this.counts[K_BRACKET] ?? 0) > 0) this.closeTo(K_BRACKET);
        break;
      case BACKSLASH: {
        // `\\`, `\\*`, `\\[2pt]`.
        const j = this.s.charCodeAt(this.i) === STAR ? this.i + 1 : this.i;
        const o = this.optional(this.skipSpace(j));
        this.i = o > j && this.s.charCodeAt(o - 1) === RBRACKET ? o : j;
        break;
      }
    }
  }

  /** Past any `[...]` options (and the space before them) from `from`; `from` when there is none. */
  private pastOptions(from: number): number {
    let j = from;
    for (;;) {
      const k = this.skipSpace(j);
      if (this.s.charCodeAt(k) !== LBRACKET_CODE) return j;
      const e = this.optional(k);
      if (e < 0) return j;
      j = e;
    }
  }

  private startRule(rule: SpellRule): void {
    if (this.s.charCodeAt(this.i) === STAR) this.i++;
    this.params(rule, 0);
  }

  /** Reads parameters `k` on of `rule` at the reading position. Stops at a text one (a frame, which goes on with the rest when it closes) or when one is missing. */
  private params(rule: SpellRule, k: number): void {
    const s = this.s;
    for (; k < rule.length; k++) {
      const p = rule[k];
      if (p === 'o' || p === 'O') {
        const j = this.skipSpace(this.i);
        if (s.charCodeAt(j) !== LBRACKET_CODE) continue;
        const end = this.optional(j);
        if (end < 0) continue;
        if (p === 'o') {
          this.i = end;
          continue;
        }
        this.i = j + 1;
        if (this.open(K_OPT, { math: false, check: true, closeAt: end - 1, rule, next: k + 1 })) return;
        this.i = end;
        continue;
      }
      if (p === 'g') {
        for (;;) {
          const j = this.skipSpace(this.i);
          const c = s.charCodeAt(j);
          if (c === LBRACKET_CODE) {
            const e = this.optional(j);
            if (e < 0) break;
            this.i = e;
          } else if (c === LBRACE) this.i = this.pastGroup(j);
          else break;
        }
        continue;
      }
      const j = this.skipSpace(this.pastOptions(this.i));
      const c = s.charCodeAt(j);
      if (c === LBRACE) {
        if (p === 'm') {
          this.i = this.pastGroup(j);
          continue;
        }
        if (p === 'u') {
          this.i = this.pastRaw(j);
          continue;
        }
        this.i = j + 1;
        if (!this.open(K_BRACE, { math: p === 'x', check: true, rule, next: k + 1 })) return;
        return;
      }
      if (p === 'u' && j < this.n && !isBlank(c) && c !== NL) {
        // \url|...|: a delimiter, as \verb's.
        this.i = j;
        this.verbatim(this.verbEnd(j, false));
        continue;
      }
      if (p === 'm' && c === BACKSLASH) {
        // One command as the argument: \newcommand\foo{...}.
        let e = j + 1;
        if (isLetter(s.charCodeAt(e))) while (e < this.n && isLetter(s.charCodeAt(e))) e++;
        else e++;
        this.i = e;
        continue;
      }
      // No argument where one belongs: the rest of the rule does not apply.
      this.i = Math.max(this.i, this.pastOptions(this.i));
      return;
    }
  }

  /** Past a skipped `{...}` at `from` (braces balanced, `\` escaping, comments skipped); at a blank line when it is not closed before one. */
  private pastGroup(from: number): number {
    const s = this.s;
    let depth = 0;
    for (let k = from; k < this.n; k++) {
      const c = s.charCodeAt(k);
      if (c === BACKSLASH) {
        if (s.charCodeAt(k + 1) !== NL) k++;
      } else if (c === PERCENT) {
        const eol = s.indexOf('\n', k);
        if (eol < 0) return this.n;
        k = eol - 1;
      } else if (c === LBRACE) depth++;
      else if (c === RBRACE) {
        depth--;
        if (depth === 0) return k + 1;
      } else if (c === NL && this.blankAfter(k)) return k;
    }
    return this.n;
  }

  /** Past a raw `{...}` (a URL: only braces count) at `from`; at the end of the line when it is not closed on it. */
  private pastRaw(from: number): number {
    const s = this.s;
    let depth = 0;
    for (let k = from; k < this.n; k++) {
      const c = s.charCodeAt(k);
      if (c === LBRACE) depth++;
      else if (c === RBRACE) {
        depth--;
        if (depth === 0) return k + 1;
      } else if (c === NL) return k;
    }
    return this.n;
  }

  /** After an inline verbatim: past its end, or (not closed on its line) to the end of the line. */
  private verbatim(end: number): void {
    if (end >= 0) {
      this.i = end;
      return;
    }
    const eol = this.s.indexOf('\n', this.i);
    this.i = eol < 0 ? this.n : eol;
  }

  /** `\mintinline[options]{language}{code}` or `...{language}|code|`. */
  private mintinline(): void {
    const j = this.skipSpace(this.pastOptions(this.i));
    if (this.s.charCodeAt(j) !== LBRACE) return;
    const k = this.pastGroup(j);
    this.i = k;
    if (this.s.charCodeAt(k) === LBRACE) this.i = this.pastRaw(k);
    else this.verbatim(this.verbEnd(k, false));
  }

  /** `\input{file}` or `\input file`. */
  private input(): void {
    const s = this.s;
    const j = this.skipSpace(this.i);
    const c = s.charCodeAt(j);
    if (c === LBRACE) {
      this.i = this.pastGroup(j);
      return;
    }
    let k = j;
    for (; k < this.n; k++) {
      const d = s.charCodeAt(k);
      if (isBlank(d) || d === NL || d === LBRACE || d === RBRACE || d === PERCENT || d === BACKSLASH) break;
    }
    this.i = k;
  }

  /** `\def\name#1{body}`: up to the body, and the body, skipped. */
  private def(): void {
    if (this.i < this.defFailsBefore) return;
    const s = this.s;
    for (let k = this.i; k < this.n; k++) {
      const c = s.charCodeAt(k);
      if (c === LBRACE) {
        this.i = this.pastGroup(k);
        return;
      }
      if (c === NL && this.blankAfter(k)) {
        this.defFailsBefore = k;
        return;
      }
    }
    this.defFailsBefore = this.n;
  }

  private envName(): string | null {
    const arg = this.simple(this.skipSpace(this.i));
    if (!arg) return null;
    this.i = arg.end;
    return arg.text.trim();
  }

  private begin(): void {
    const name = this.envName();
    if (name === null) return;
    if (name === 'document') {
      this.preamble = false;
      return;
    }
    if (SKIPPED_ENVIRONMENTS.has(name)) {
      const closing = `\\end{${name}}`;
      const end = this.unclosed.has(name) ? -1 : this.s.indexOf(closing, this.i);
      if (end < 0) {
        this.unclosed.add(name);
        this.i = this.n;
      } else this.i = end + closing.length;
      return;
    }
    if (MATH_ENVS.has(name)) this.open(K_ENV, { math: true, name });
    if (this.inMath()) return;
    const rule = RULES.get(`begin${name}`);
    if (rule !== undefined) this.params(rule, 0);
    else this.i = this.pastOptions(this.i);
  }

  private end(): void {
    const name = this.envName();
    if (name === null) return;
    if (name === 'document') {
      // LaTeX reads nothing after it.
      this.i = this.n;
      return;
    }
    if ((this.envCounts.get(name) ?? 0) > 0) this.closeTo(K_ENV, name);
  }
}

/** The words of the running text, in order. Tolerant, never throws, linear time. See the header for every rule. */
export function spellWords(text: string): SpellWord[] {
  return typeof text === 'string' ? new SpellReader(text).run() : [];
}
