// SyncTeX: from a place in the source to its place in the PDF, and back.
//
// Format reference: synctex(5), the man page in TeX Live
// (texk/web2c/synctexdir/man5/synctex.5, updated 2026-03-22), and the parser
// TeX Live ships, texk/web2c/synctexdir/synctex_parser.c (version 1.21, the
// same as github.com/jlaurens/synctex), read from
// https://github.com/TeX-Live/texlive-source/tree/trunk/texk/web2c/synctexdir
// (neither is in this machine's TeX Live tree, which has no doc or source
// files): the units and offsets are those of its
// "Final tuning" in synctex_scanner_parse (1 unit = Unit/65781.76 bp, times the
// magnification; offsets in units; a post scriptum overrides both), the
// dimensions of a post scriptum those of _synctex_scan_float_and_dimension,
// and the lookups follow the ideas of synctex_iterator_new_edit (the innermost
// hbox that holds the point) and synctex_iterator_new_display (records with
// the line, not boxes, first; the line's boxes page by page).
//
// What the engines write (from real data: synctex.real.test-data.ts; the LuaTeX notes date from when
// Openleaf offered LuaLaTeX and are kept because the rules they explain hold for any engine):
// - Coordinates are measured from the top left of the page; the page height is
//   not in the data, so the caller passes the PDF's page heights.
// - A paragraph's line boxes are tagged with the line where the paragraph ended
//   (often the blank line after it); the records inside them (glue, kerns,
//   math) carry the line of the text. So lines come from records, not boxes.
// - Glyph runs ("x" records) take the tag of the node before them: the box at
//   the start of a line, and in LuaTeX the font kerns, which LuaTeX tags with
//   the line being read at shipout. "x" records and kerns under 1 pt are used
//   for positions only, never for lines.
// - The glue and kern that end a paragraph sit at the right edge of its last
//   line box and carry the blank line after it: records at a box's right edge
//   do not count for their line.
// - Display math is tagged with the line of \end{equation}; a rule (\rule, a
//   figure's frame) with the line being read at shipout: a box that holds no
//   counted record counts for its own line instead.
// - LuaTeX writes a vbox's v at its top where pdfTeX writes its baseline;
//   vboxes are not used.
// - Forms (pdfTeX's \pdfxform) are defined outside pages and drawn by
//   reference; their content and the references are skipped.

export class SynctexFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SynctexFormatError';
  }
}

export interface PdfBox { page: number; x: number; y: number; width: number; height: number }   // page is 1-based; x, y: the box's bottom-left corner
export interface SourcePlace { file: string; line: number; column: number | null }              // file: as the engine wrote it
export interface SynctexIndex { readonly files: readonly string[]; readonly pages: number }      // opaque beyond these two

export interface SynctexOptions {
  /**
   * The height in PDF points of each page (index 0 is page 1), as the PDF's
   * MediaBox gives it. A page past the end of the list takes the last height
   * given; with no list, US Letter (792 pt), LaTeX's default paper.
   */
  pageHeights?: readonly number[];
}

/** A line with no record of its own answers with the next line that has one, at most this many lines on. */
export const SYNCTEX_LOOKAHEAD = 3;
/** pdfToSource: when no box holds the point, the nearest box within this many PDF points, else nothing. */
export const SYNCTEX_NEAR_PT = 10;

const SP_PER_BP = 65781.76;
const LETTER_HEIGHT = 792;
/** Kerns narrower than 1 pt (65536 sp) are font kerns: positions only. */
const KERN_MIN_SP = 65536;
/** Two glue records closer than 5 pt hold no word between them: a word and its space are wider. */
const SPACE_MAX_SP = 5 * 65536;
/** index.counted: a record that counts for its line, and one that is a space with no text before it. */
const COUNTED = 1;
const COUNTED_SPACE = 2;
/** tag * LINE_SPAN + line keys the records of a line. */
const LINE_SPAN = 2 ** 26;

const K_X = 1;
const K_GLUE = 2;
const K_KERN = 3;
const K_MATH = 4;
const K_VOID = 5;
const K_RULE = 6;

/** A growable Int32Array. */
class Column {
  data: Int32Array;
  constructor(capacity = 1024) {
    this.data = new Int32Array(capacity);
  }
  set(i: number, v: number): void {
    if (i >= this.data.length) {
      const next = new Int32Array(Math.max(this.data.length * 2, i + 1));
      next.set(this.data);
      this.data = next;
    }
    this.data[i] = v;
  }
  get(i: number): number {
    return this.data[i] ?? 0;
  }
}

class Index implements SynctexIndex {
  readonly files: string[] = [];
  pages = 0;
  readonly names = new Map<number, string>();
  /** bp per unit, and the offsets in bp. */
  unit = 1 / SP_PER_BP;
  xOffset = 0;
  yOffset = 0;
  heights: readonly number[] = [];

  // Boxes: non-empty hboxes on pages, in file order.
  boxCount = 0;
  readonly boxPage = new Column();
  readonly boxLeft = new Column();
  readonly boxRight = new Column();
  readonly boxTop = new Column();
  readonly boxBottom = new Column();
  readonly boxTag = new Column();
  readonly boxLine = new Column();
  /** Records created before the box opened / when it closed: its records lie between. */
  readonly boxFirst = new Column();
  readonly boxEnd = new Column();
  /** Boxes of page p: [pageFirst[p], pageEnd[p]). */
  readonly pageFirst = new Column(64);
  readonly pageEnd = new Column(64);

  // Records directly inside those boxes.
  recCount = 0;
  readonly recBox = new Column();
  readonly recTag = new Column();
  readonly recLine = new Column();
  readonly recCol = new Column();
  /** Where the record ends: its h, or h + width for a void box or a rule. */
  readonly recEnd = new Column();
  /** 1 when the record counts for its line (see the file's header). */
  readonly counted = new Column();

  /** Counted records (>= 0) and boxes that hold none (~box) of each line. */
  readonly byLine = new Map<number, number[]>();

  pageTop(page: number): number {
    const heights = this.heights;
    if (heights.length === 0) return LETTER_HEIGHT;
    return heights[Math.min(page, heights.length) - 1] ?? LETTER_HEIGHT;
  }

  addHit(tag: number, line: number, hit: number): void {
    const key = tag * LINE_SPAN + line;
    const list = this.byLine.get(key);
    if (list) list.push(hit);
    else this.byLine.set(key, [hit]);
  }
}

const Section = { Preamble: 0, Content: 1, Postamble: 2, PostScriptum: 3 } as const;
type Section = (typeof Section)[keyof typeof Section];

interface Open {
  /** The box index, or -1 for a vbox or an empty hbox (their records are not kept). */
  box: number;
  hbox: boolean;
  right: number;
  counted: number;
  /** The kind and h of the last record in this box (0 after a nested box or at its start). */
  lastKind: number;
  lastH: number;
  /** The box has glyph runs ("x" records): pdfTeX and LuaTeX write one between any two spaces that have text between them. */
  hasX: boolean;
}

class Parser {
  private p = 0;
  private lineNo = 1;
  private lastV = 0;
  private readonly index = new Index();
  private section: Section = Section.Preamble;
  private page = 0;
  private formDepth = 0;
  private readonly stack: Open[] = [];
  private preUnit = 1;
  private preMag = 1000;
  private preX = 0;
  private preY = 0;
  private postMag = 0;
  private postX: number | null = null;
  private postY: number | null = null;

  constructor(
    private readonly s: string,
    private readonly options: SynctexOptions,
  ) {
    if (!s.startsWith('SyncTeX Version:')) this.fail('not SyncTeX data: no "SyncTeX Version:" line');
  }

  /** Reads up to `lines` more lines; the index once the data is read to its end. */
  step(lines: number): Index | null {
    const s = this.s;
    const n = s.length;
    for (let read = 0; this.p < n; read++) {
      if (read >= lines) return null;
      let eol = s.indexOf('\n', this.p);
      if (eol < 0) eol = n;
      const end = eol > this.p && s.charCodeAt(eol - 1) === 13 ? eol - 1 : eol;
      if (end > this.p) this.line(end);
      this.p = eol + 1;
      this.lineNo++;
    }
    if (this.section === Section.Preamble || this.section === Section.Content) this.fail('truncated: no postamble');
    return this.finish(this.options);
  }

  private fail(message: string): never {
    throw new SynctexFormatError(`SyncTeX data, line ${this.lineNo}: ${message}`);
  }

  private at(prefix: string): boolean {
    return this.s.startsWith(prefix, this.p);
  }

  private int(): number {
    const s = this.s;
    let p = this.p;
    let c = s.charCodeAt(p);
    let negative = false;
    if (c === 45 || c === 43) {
      negative = c === 45;
      c = s.charCodeAt(++p);
    }
    if (!(c >= 48 && c <= 57)) this.fail('a number was expected');
    let v = 0;
    while (c >= 48 && c <= 57) {
      v = v * 10 + (c - 48);
      c = s.charCodeAt(++p);
    }
    this.p = p;
    return negative ? -v : v;
  }

  private char(code: number): void {
    if (this.s.charCodeAt(this.p) !== code) this.fail(`"${String.fromCharCode(code)}" was expected`);
    this.p++;
  }

  /** <tag>,<line>(,<column>)? */
  private link(): [number, number, number] {
    const tag = this.int();
    this.char(44);
    const line = this.int();
    let column = -1;
    if (this.s.charCodeAt(this.p) === 44) {
      this.p++;
      column = this.int();
    }
    return [tag, line, column];
  }

  /** <h>,<v> or <h>,= (the v of the last full point). */
  private point(): [number, number] {
    const h = this.int();
    this.char(44);
    if (this.s.charCodeAt(this.p) === 61) {
      this.p++;
      return [h, this.lastV];
    }
    const v = this.int();
    this.lastV = v;
    return [h, v];
  }

  private line(end: number): void {
    switch (this.section) {
      case Section.Preamble:
        this.preamble(end);
        return;
      case Section.Content:
        this.content(end);
        return;
      case Section.Postamble:
        if (this.at('Post scriptum:')) this.section = Section.PostScriptum;
        return;
      case Section.PostScriptum:
        this.postScriptum(end);
    }
  }

  private preamble(end: number): void {
    if (this.at('Input:')) this.input(end);
    else if (this.at('Content:')) this.section = Section.Content;
    else if (this.at('Magnification:')) this.preMag = this.valueAfter('Magnification:');
    else if (this.at('Unit:')) this.preUnit = this.valueAfter('Unit:');
    else if (this.at('X Offset:')) this.preX = this.valueAfter('X Offset:');
    else if (this.at('Y Offset:')) this.preY = this.valueAfter('Y Offset:');
    // SyncTeX Version:, Output: and anything newer: nothing to read.
  }

  private valueAfter(prefix: string): number {
    this.p += prefix.length;
    return this.int();
  }

  private input(end: number): void {
    this.p += 'Input:'.length;
    const tag = this.int();
    this.char(58);
    const name = this.s.slice(this.p, end);
    const index = this.index;
    index.names.set(tag, name);
    if (!index.files.includes(name)) index.files.push(name);
  }

  private postScriptum(end: number): void {
    if (this.at('Magnification:')) this.postMag = this.float(this.p + 'Magnification:'.length, end, false);
    else if (this.at('X Offset:')) this.postX = this.float(this.p + 'X Offset:'.length, end, true);
    else if (this.at('Y Offset:')) this.postY = this.float(this.p + 'Y Offset:'.length, end, true);
  }

  /** A decimal number, with a TeX unit when `dimension` (in sp; none means sp). */
  private float(from: number, end: number, dimension: boolean): number {
    const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-z]{2})?/.exec(this.s.slice(from, end));
    if (!m?.[1]) this.fail('a number was expected');
    const value = Number(m[1]);
    if (!dimension || m[2] === undefined) return value;
    const sp = SP_PER_UNIT[m[2]];
    if (sp === undefined) this.fail(`unknown unit ${m[2]}`);
    return value * sp;
  }

  private content(end: number): void {
    const s = this.s;
    const c = s.charCodeAt(this.p);
    if (this.formDepth > 0) {
      // A form's content is not on any page: only its nesting and inputs matter.
      if (c === 60) this.formDepth++;
      else if (c === 62) this.formDepth--;
      else if (c === 73 && this.at('Input:')) this.input(end);
      return;
    }
    switch (c) {
      case 40: // ( hbox
        this.openBox(true);
        return;
      case 91: // [ vbox
        this.openBox(false);
        return;
      case 41: // )
        this.closeBox(true);
        return;
      case 93: // ]
        this.closeBox(false);
        return;
      case 120: // x current
        this.record(K_X);
        return;
      case 103: // g glue
        this.record(K_GLUE);
        return;
      case 107: // k kern
        this.record(K_KERN);
        return;
      case 36: // $ math
        this.record(K_MATH);
        return;
      case 104: // h void hbox
      case 118: // v void vbox
        this.record(K_VOID);
        return;
      case 114: // r rule
        this.record(K_RULE);
        return;
      case 123: // { sheet
        this.openSheet();
        return;
      case 125: // } sheet
        this.closeSheet();
        return;
      case 60: // < form
        if (this.page !== 0 || this.stack.length > 0) this.fail('a form inside a page');
        this.formDepth = 1;
        return;
      case 73: // Input:
        if (this.at('Input:')) this.input(end);
        return;
      case 80: // Postamble:
        if (this.at('Postamble:')) {
          if (this.page !== 0) this.fail(`page ${this.page} is not closed`);
          this.section = Section.Postamble;
        }
        return;
      default:
      // "!" byte offsets, "f" form references, "Content:" and any kind this parser does not know: skipped.
    }
  }

  private openSheet(): void {
    if (this.page !== 0) this.fail(`page ${this.page} is not closed`);
    this.p++;
    const page = this.int();
    if (page < 1) this.fail(`page ${page}`);
    this.page = page;
    const index = this.index;
    index.pageFirst.set(page, index.boxCount);
    index.pageEnd.set(page, index.boxCount);
    if (page > index.pages) index.pages = page;
  }

  private closeSheet(): void {
    this.p++;
    const page = this.int();
    if (page !== this.page) this.fail(`page ${page} closed while page ${this.page} is open`);
    if (this.stack.length > 0) this.fail(`page ${page} closed with a box open`);
    this.index.pageEnd.set(page, this.index.boxCount);
    this.page = 0;
  }

  private openBox(hbox: boolean): void {
    if (this.page === 0) this.fail('a box outside any page');
    this.p++;
    const [tag, line] = this.link();
    this.char(58);
    const [h, v] = this.point();
    this.char(58);
    const width = this.int();
    this.char(44);
    const height = this.int();
    this.char(44);
    const depth = this.int();
    const index = this.index;
    let box = -1;
    if (hbox && width > 0 && height + depth > 0) {
      box = index.boxCount++;
      index.boxPage.set(box, this.page);
      index.boxLeft.set(box, h);
      index.boxRight.set(box, h + width);
      index.boxTop.set(box, v - height);
      index.boxBottom.set(box, v + depth);
      index.boxTag.set(box, tag);
      index.boxLine.set(box, line);
      index.boxFirst.set(box, index.recCount);
    }
    const parent = this.stack.at(-1);
    if (parent) parent.lastKind = 0;
    this.stack.push({ box, hbox, right: h + width, counted: 0, lastKind: 0, lastH: h, hasX: false });
  }

  private closeBox(hbox: boolean): void {
    const open = this.stack.pop();
    if (!open || open.hbox !== hbox) this.fail(`"${hbox ? ')' : ']'}" closes no ${hbox ? 'hbox' : 'vbox'}`);
    const index = this.index;
    const parent = this.stack.at(-1);
    if (parent) {
      parent.lastKind = 0;
      parent.lastH = open.right;
    }
    if (open.box >= 0) {
      index.boxEnd.set(open.box, index.recCount);
      if (open.counted === 0) index.addHit(index.boxTag.get(open.box), index.boxLine.get(open.box), ~open.box);
    }
  }

  private record(kind: number): void {
    if (this.page === 0) this.fail('a record outside any page');
    this.p++;
    const [tag, line, column] = this.link();
    this.char(58);
    const [h] = this.point();
    let width = 0;
    if (kind === K_KERN || kind === K_VOID || kind === K_RULE) {
      this.char(58);
      width = this.int();
      if (kind !== K_KERN) {
        this.char(44);
        this.int();
        this.char(44);
        this.int();
      }
    }
    const open = this.stack.at(-1);
    if (!open || open.box < 0) return;
    const index = this.index;
    const r = index.recCount++;
    const end = kind === K_VOID || kind === K_RULE ? h + width : h;
    index.recBox.set(r, open.box);
    index.recTag.set(r, tag);
    index.recLine.set(r, line);
    index.recCol.set(r, column);
    index.recEnd.set(r, end);
    let counted: boolean;
    switch (kind) {
      case K_GLUE:
        counted = h < open.right;
        break;
      case K_KERN:
        counted = h < open.right && Math.abs(width) * this.preUnit >= KERN_MIN_SP;
        break;
      case K_MATH:
        counted = true;
        break;
      case K_VOID:
        counted = width > 0;
        break;
      default:
        counted = false;
    }
    // A space with no text before it (the end of line after an \input, the second of two spaces): it
    // counts for its line in sourceToPdf, but pdfToSource looks past it to the text around it. Where
    // the engine writes glyph runs, no run between two spaces says so; XeTeX writes none, so there
    // the distance says it: a kern no wider than itself, a glue under 5 pt.
    if (kind === K_X) open.hasX = true;
    const gap = Math.abs(h - open.lastH) * this.preUnit;
    const afterSpace = open.lastKind === K_GLUE || open.lastKind === K_KERN;
    const noTextBetween = open.hasX || (kind === K_GLUE ? gap < SPACE_MAX_SP : gap <= Math.abs(width) * this.preUnit + KERN_MIN_SP);
    const spaceOnly = counted && (kind === K_GLUE || kind === K_KERN) && afterSpace && noTextBetween;
    open.lastKind = kind;
    open.lastH = h;
    index.counted.set(r, spaceOnly ? COUNTED_SPACE : counted ? COUNTED : 0);
    if (counted) {
      open.counted++;
      index.addHit(tag, line, r);
    }
  }

  private finish(options: SynctexOptions): Index {
    const index = this.index;
    const preUnit = this.preUnit > 0 ? this.preUnit : 8192;
    const preMag = this.preMag > 0 ? this.preMag : 1000;
    index.unit = ((this.postMag > 0 ? this.postMag : 1) * preUnit) / SP_PER_BP * (preMag / 1000);
    index.xOffset = this.postX !== null ? this.postX / SP_PER_BP : (this.preX * preUnit) / SP_PER_BP;
    index.yOffset = this.postY !== null ? this.postY / SP_PER_BP : (this.preY * preUnit) / SP_PER_BP;
    index.heights = [...(options.pageHeights ?? [])];
    return index;
  }
}

/** sp per TeX unit, as _synctex_scan_float_and_dimension has them. */
const SP_PER_UNIT: Readonly<Record<string, number>> = {
  in: 72.27 * 65536,
  cm: (72.27 * 65536) / 2.54,
  mm: (72.27 * 65536) / 25.4,
  pt: 65536,
  bp: (72.27 / 72) * 65536,
  pc: 12 * 65536,
  sp: 1,
  dd: (1238 / 1157) * 65536,
  cc: (14856 / 1157) * 65536,
  nd: (685 / 642) * 65536,
  nc: (1370 / 107) * 65536,
};

/**
 * Reads uncompressed SyncTeX data in one pass. Throws SynctexFormatError on
 * data that is not SyncTeX, is malformed, or is truncated (no postamble).
 */
export function parseSynctex(text: string, options: SynctexOptions = {}): SynctexIndex {
  const index = new Parser(text, options).step(Infinity);
  if (!index) throw new SynctexFormatError('SyncTeX data: not read to its end');
  return index;
}

/** parseSynctex in slices, for a caller that yields between them; step() throws as parseSynctex does. */
export interface SynctexParse {
  /** Reads up to `lines` more lines of the data: the index once it is all read, null until then. */
  step(lines: number): SynctexIndex | null;
}

export function startSynctexParse(text: string, options: SynctexOptions = {}): SynctexParse {
  const parser = new Parser(text, options);
  let done: SynctexIndex | null = null;
  return {
    step(lines) {
      done ??= parser.step(lines);
      return done;
    },
  };
}

function asIndex(index: SynctexIndex): Index {
  if (!(index instanceof Index)) throw new TypeError('not an index made by parseSynctex');
  return index;
}

/**
 * The boxes where the line's text is, best first: the output lines (hboxes)
 * that hold the line's records, whole, as viewers highlight them; neighbouring
 * ones on a page joined into one box; in page order. A line that set nothing answers
 * with the nearest following line that did, up to SYNCTEX_LOOKAHEAD lines on;
 * else none. `file` as the engine wrote it. `column` (0-based) only orders the
 * boxes when the data has columns, which neither engine writes.
 */
export function sourceToPdf(index: SynctexIndex, file: string, line: number, column?: number): PdfBox[] {
  const ix = asIndex(index);
  const tags: number[] = [];
  for (const [tag, name] of ix.names) if (name === file) tags.push(tag);
  if (tags.length === 0) return [];
  for (let l = line; l <= line + SYNCTEX_LOOKAHEAD; l++) {
    const hits: number[] = [];
    for (const tag of tags) hits.push(...(ix.byLine.get(tag * LINE_SPAN + l) ?? []));
    if (hits.length > 0) return boxesOf(ix, hits, column);
  }
  return [];
}

/** Where a hit is in the file, for ordering: a box just before its first record. */
const hitOrder = (ix: Index, hit: number): number => (hit >= 0 ? hit : ix.boxFirst.get(~hit) - 0.5);

function boxesOf(ix: Index, hits: number[], column: number | undefined): PdfBox[] {
  hits.sort((a, b) => hitOrder(ix, a) - hitOrder(ix, b));
  /** The boxes that hold the line's records, in order, with the highest column of those records. */
  const boxes = new Map<number, number>();
  for (const hit of hits) {
    const box = hit >= 0 ? ix.recBox.get(hit) : ~hit;
    const col = hit >= 0 ? ix.recCol.get(hit) : -1;
    boxes.set(box, Math.max(boxes.get(box) ?? -1, col));
  }
  const out: { box: PdfBox; column: number }[] = [];
  for (const [box, col] of boxes) {
    const page = ix.boxPage.get(box);
    const pdf: PdfBox = {
      page,
      x: ix.boxLeft.get(box) * ix.unit + ix.xOffset,
      y: ix.pageTop(page) - (ix.boxBottom.get(box) * ix.unit + ix.yOffset),
      width: (ix.boxRight.get(box) - ix.boxLeft.get(box)) * ix.unit,
      height: (ix.boxBottom.get(box) - ix.boxTop.get(box)) * ix.unit,
    };
    const last = out.at(-1);
    if (last && last.box.page === page && near(last.box, pdf)) {
      last.box = union(last.box, pdf);
      last.column = Math.max(last.column, col);
    } else out.push({ box: pdf, column: col });
  }
  if (column !== undefined && out.some((o) => o.column >= 0)) {
    // The box whose records reach furthest without passing the column comes first.
    const best = out.reduce((a, b) => (b.column <= column && b.column > a.column ? b : a), { box: out[0]?.box ?? EMPTY, column: -1 });
    if (best.column >= 0) return [best.box, ...out.filter((o) => o.box !== best.box).map((o) => o.box)];
  }
  return out.map((o) => o.box);
}

const EMPTY: PdfBox = { page: 0, x: 0, y: 0, width: 0, height: 0 };

/** Two boxes of neighbouring lines: they overlap vertically, or the gap is less than the taller one's height. */
function near(a: PdfBox, b: PdfBox): boolean {
  const gap = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
  return gap <= Math.max(a.height, b.height);
}

function union(a: PdfBox, b: PdfBox): PdfBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { page: a.page, x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/**
 * The source place of a point of the PDF (points from the bottom left of a
 * 1-based page): the innermost box that holds it, else the nearest within
 * SYNCTEX_NEAR_PT; the line of the first record in that box that ends at or
 * after the point, else of its last record, else the box's own. Null when no
 * box is near, or the page does not exist.
 */
export function pdfToSource(index: SynctexIndex, page: number, x: number, y: number): SourcePlace | null {
  const ix = asIndex(index);
  if (!Number.isInteger(page) || page < 1 || page > ix.pages) return null;
  const h = (x - ix.xOffset) / ix.unit;
  const v = (ix.pageTop(page) - y - ix.yOffset) / ix.unit;
  let inside = -1;
  let insideArea = Infinity;
  let nearest = -1;
  let nearestDistance = Infinity;
  for (let b = ix.pageFirst.get(page), end = ix.pageEnd.get(page); b < end; b++) {
    const left = ix.boxLeft.get(b);
    const right = ix.boxRight.get(b);
    const top = ix.boxTop.get(b);
    const bottom = ix.boxBottom.get(b);
    if (h >= left && h <= right && v >= top && v <= bottom) {
      const area = (right - left) * (bottom - top);
      if (area <= insideArea) {
        inside = b;
        insideArea = area;
      }
    } else if (inside < 0) {
      const dx = h < left ? left - h : h > right ? h - right : 0;
      const dy = v < top ? top - v : v > bottom ? v - bottom : 0;
      const distance = Math.hypot(dx, dy) * ix.unit;
      if (distance < nearestDistance) {
        nearest = b;
        nearestDistance = distance;
      }
    }
  }
  const box = inside >= 0 ? inside : nearestDistance <= SYNCTEX_NEAR_PT ? nearest : -1;
  if (box < 0) return null;

  let chosen = -1;
  let lastCounted = -1;
  for (let r = ix.boxFirst.get(box), end = ix.boxEnd.get(box); r < end; r++) {
    if (ix.recBox.get(r) !== box || ix.counted.get(r) !== COUNTED) continue;
    lastCounted = r;
    if (ix.recEnd.get(r) >= h) {
      chosen = r;
      break;
    }
  }
  if (chosen < 0) chosen = lastCounted;
  const tag = chosen >= 0 ? ix.recTag.get(chosen) : ix.boxTag.get(box);
  const line = chosen >= 0 ? ix.recLine.get(chosen) : ix.boxLine.get(box);
  const column = chosen >= 0 ? ix.recCol.get(chosen) : -1;
  const file = ix.names.get(tag);
  if (file === undefined) return null;
  return { file, line, column: column >= 0 ? column : null };
}
