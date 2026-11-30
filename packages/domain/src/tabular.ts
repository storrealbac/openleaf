/*
 * A LaTeX `tabular` read into a grid, and edits of the grid made back into the
 * source, for the visual table editor (M4h, Task 7). A tolerant reader of text
 * other people write: it never throws, reads the table once (linear time,
 * whatever the input), and returns as unsupported, with a reason, every table
 * it cannot read with certainty: it never guesses. Every rule below has its
 * test in tabular.test.ts.
 *
 * Adapted from Overleaf (AGPL-3.0), commit e039ad26c5bf5422eb57b89fc7e57c75055e631d:
 *   services/web/frontend/js/features/source-editor/components/table-generator/utils.ts
 * The column specification reader (parseColumnSpecifications: which bars are
 * a column's left and right border, `@{}` `!{}` `>{}`, `p m b` with a width)
 * and the rules of the body (a cell's position is its content without the
 * white space around it, `\hline` only at the start of a row, a last row with
 * only rules is the bottom border of the row before, a `\multicolumn` whose
 * specification is not one column is refused) follow that file. Overleaf reads
 * the body from its Lezer syntax tree; here the body is read by a linear
 * scanner of our own, and the edits are written afresh.
 *
 * What is read:
 *   - `\begin{tabular}[pos]{spec}`, `\begin{tabular*}{width}[pos]{spec}`,
 *     `\begin{tabularx}{width}[pos]{spec}`, `\begin{array}[pos]{spec}`, up to
 *     the matching `\end{...}` (environment: which one);
 *   - spec: `l c r` (align as written), `p{w} m{w} b{w}` (align 'p', width w),
 *     `X` (align 'p', width null), `|` (borders), `@{..} !{..}` (kept, between
 *     columns), `>{..}` and `<{..}` (kept, part of their column), `*{n}{..}`
 *     (expanded), spaces and comments. Bars before the first column are its
 *     borderLeft; bars after a column are its borderRight (so borderLeft is
 *     non-zero only for the first column, as in Overleaf);
 *   - rows ended by `\\` (with `*` and an optional `[..]`, which may follow on
 *     the next line, as LaTeX reads it) or `\tabularnewline`; a last row with
 *     no `\\`; an empty row between two `\\`;
 *   - cells ended by `&`. `&` and `\\` end nothing inside braces, inside an
 *     environment opened in the cell (`pmatrix`, `minipage`...), inside
 *     `\verb|..|` or a comment; `\&` is text. Mathematics needs braces or an
 *     environment to hold them, as in LaTeX;
 *   - a cell's from/to: its content without white space and comments around
 *     it. An empty cell's from = to: just after the first space following its
 *     `&` (if it is a space), else at its start. For `\multicolumn{n}{spec}{text}`:
 *     the content inside the third argument, the same way;
 *   - rules at the start of a row (before its first cell's content): `\hline`
 *     (borderTop 'hline'), `\toprule \midrule \bottomrule` (borderTop 'rule'),
 *     `\cline{..} \cmidrule(..)[..]{..} \addlinespace[..]` (kept, not a
 *     border). A rule between two rows is the top border of the row below it;
 *     borderBottom is 'none' except on the last row, where it is read from the
 *     rules after its `\\`. A rule after content in a row is cell text (LaTeX
 *     rejects it there);
 *   - a row's from: its first token after the rules above it; to: the end of
 *     its `\\` (or of its last content when it has none).
 *
 * Returned as unsupported (reason, and where):
 *   - nested: another tabular-like environment inside;
 *   - multirow: `\multirow` anywhere in the body;
 *   - unknown-column: a spec letter or token it does not know (`S`, `D`, `\vline`
 *     ...), a `>{}` with no column after it, `<{}` with none before it, an
 *     empty spec, a `\multicolumn` spec that is not exactly one column;
 *   - unbalanced: unbalanced braces, a missing `\end`, an `\end` that closes
 *     nothing opened, a malformed `\multicolumn` (missing arguments, a span
 *     that is not a number from 1, text before or after it in its cell), a row
 *     with more cells than columns;
 *   - verbatim: a verbatim environment inside, or a `\verb` not closed on its line;
 *   - too-large: more than MAX_TABULAR_COLUMNS columns, MAX_TABULAR_ROWS rows,
 *     a `*{n}{..}` that expands beyond MAX_SPEC_ITEMS pieces or nests deeper
 *     than MAX_STAR_DEPTH;
 *   - not-a-table: `at` is not inside the `\begin{name}` of one of the four
 *     environments (or that `\begin` is escaped or in a comment).
 *
 * Linear time: the body is read by one forward scan; every helper it calls
 * (a braced group, an optional argument, `\verb`) either moves the scan past
 * what it read or ends the read at once (unsupported); the arguments of the
 * rules are read within a short bound; `*{n}{..}` is read once and its items
 * repeated within MAX_SPEC_ITEMS. An edit reads the table once, makes its
 * changes, and reads the changed table once more to check them.
 *
 * The edits (editTabular) change only the characters that must change; each
 * is checked by reading the changed table again, and refused (null) when the
 * result is not the table expected (a cell text with a `&` or `\\` of its own,
 * unbalanced braces...). A spec that holds `*{n}{..}` is rewritten expanded by
 * the edits that touch the spec (the change is still the smallest one between
 * the old spec and the expanded new one). The rules of each edit are at
 * editTabular.
 */
import { BACKSLASH, CR, LBRACE, LBRACKET, NL, PERCENT, RBRACE, STAR, VERBATIM_ENVIRONMENTS, isBlank, isLetter, lexMemo, optional, simple, skipSpace, verbEnd, type LexMemo } from './latex-lex';

export interface TabularColumn { align: 'l' | 'c' | 'r' | 'p'; width: string | null; borderLeft: number; borderRight: number }
export interface TabularCell { from: number; to: number; text: string; colSpan: number; multicolumn: { spec: string } | null }
export interface TabularRow { cells: TabularCell[]; from: number; to: number; borderTop: 'none' | 'hline' | 'rule'; borderBottom: 'none' | 'hline' | 'rule' }
export interface Tabular { from: number; to: number; spec: { from: number; to: number; text: string }; columns: TabularColumn[]; rows: TabularRow[]; environment: string }
export type TabularUnsupported = { reason: 'nested' | 'multirow' | 'unknown-column' | 'unbalanced' | 'verbatim' | 'too-large' | 'not-a-table'; at: number };
export type TabularEdit =
  | { kind: 'set-cell'; row: number; column: number; text: string }
  | { kind: 'insert-row'; at: number } | { kind: 'delete-row'; at: number }
  | { kind: 'insert-column'; at: number } | { kind: 'delete-column'; at: number }
  | { kind: 'set-align'; column: number; align: 'l' | 'c' | 'r' }
  | { kind: 'set-column-border'; column: number; side: 'left' | 'right'; on: boolean }
  | { kind: 'set-row-border'; row: number; side: 'top' | 'bottom'; on: boolean }
  | { kind: 'merge-cells'; row: number; from: number; to: number } | { kind: 'unmerge-cell'; row: number; column: number };
export interface SourceChange { from: number; to: number; insert: string }

export const MAX_TABULAR_COLUMNS = 100;
export const MAX_TABULAR_ROWS = 1000;
/** Pieces (columns, bars, spaces, `@{}`...) of a spec once `*{n}{..}` is expanded. */
export const MAX_SPEC_ITEMS = 10_000;
const MAX_STAR_DEPTH = 8;
/** How far the argument of `\cline` or `\cmidrule` is looked for. */
const RULE_ARGUMENT_LIMIT = 256;

const TABLE_ENVIRONMENTS: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx', 'array']);
const NESTED_ENVIRONMENTS: ReadonlySet<string> = new Set([
  ...TABLE_ENVIRONMENTS, 'tabulary', 'longtable', 'longtable*', 'supertabular', 'supertabular*', 'xtabular', 'xtabular*', 'mpsupertabular',
  'tblr', 'longtblr', 'talltblr', 'NiceTabular', 'NiceTabular*', 'NiceTabularX', 'NiceArray', 'tabu', 'longtabu', 'tabularew',
]);
const RULES: ReadonlySet<string> = new Set(['hline', 'toprule', 'midrule', 'bottomrule', 'cline', 'cmidrule', 'addlinespace']);
const AMP = 38;
const SPACE = 32;
const TAB = 9;
const LPAREN = 40;
const RPAREN = 41;

// ---------------------------------------------------------------------------
// The model read from the source (internal; Tabular is its public view)

type Align = TabularColumn['align'];
/** One piece of the spec; their texts joined are the spec (when it has no `*`). */
type SpecItem =
  | { kind: 'col'; text: string; letter: number; align: Align; width: string | null }
  | { kind: 'bar' | 'gap'; text: string };
interface Rule { from: number; to: number; kind: 'hline' | 'rule' | 'other' }
interface Multi { from: number; to: number; span: number; spec: string; open: number }
interface Cell { rawFrom: number; rawTo: number; amp: number; from: number; to: number; mc: Multi | null; closed: boolean; start: number }
interface Row { from: number; to: number; end: number; rules: Rule[]; cells: Cell[]; sep: { from: number; to: number } | null }
interface Model {
  from: number; to: number; env: string;
  spec: { from: number; to: number; text: string };
  items: SpecItem[]; star: boolean; columns: TabularColumn[];
  rows: Row[]; trailing: Rule[]; bodyFrom: number; bodyTo: number;
}

class Stop {
  constructor(readonly u: TabularUnsupported) {}
}
const stop = (reason: TabularUnsupported['reason'], at: number): never => {
  throw new Stop({ reason, at });
};

/** The position after the `}` closing the group that opens at `from` (`\x` and comments skipped), or -1. */
function groupEnd(s: string, from: number, limit: number): number {
  if (from >= limit || s.charCodeAt(from) !== LBRACE) return -1;
  let depth = 0;
  for (let j = from; j < limit; j++) {
    const c = s.charCodeAt(j);
    if (c === BACKSLASH) j++;
    else if (c === PERCENT) {
      while (j + 1 < limit && s.charCodeAt(j + 1) !== NL) j++;
    } else if (c === LBRACE) depth++;
    else if (c === RBRACE && --depth === 0) return j + 1;
  }
  return -1;
}

const isWhite = (c: number): boolean => isBlank(c) || c === NL;
const isSpaceOrTab = (c: number): boolean => c === SPACE || c === TAB;

// ---------------------------------------------------------------------------
// The column specification

interface SpecCount { cols: number; star: boolean }

/** The braced argument after `from` (spaces skipped): its `{` and the position after its `}`. */
function specArgument(s: string, from: number, to: number): { open: number; end: number } | null {
  let k = from;
  while (k < to && isWhite(s.charCodeAt(k))) k++;
  const end = groupEnd(s, k, to);
  return end < 0 ? null : { open: k, end };
}

function parseSpec(s: string, from: number, to: number, level: number, count: SpecCount): SpecItem[] {
  const items: SpecItem[] = [];
  let prefixFrom = -1;
  let j = from;
  const column = (letterAt: number, end: number, align: Align, width: string | null): void => {
    const start = prefixFrom >= 0 ? prefixFrom : letterAt;
    items.push({ kind: 'col', text: s.slice(start, end), letter: letterAt - start, align, width });
    prefixFrom = -1;
    if (++count.cols > MAX_TABULAR_COLUMNS) stop('too-large', letterAt);
  };
  while (j < to) {
    const c = s.charCodeAt(j);
    if (isWhite(c) || c === PERCENT) {
      let k = j;
      for (;;) {
        if (k < to && isWhite(s.charCodeAt(k))) k++;
        else if (k < to && s.charCodeAt(k) === PERCENT) {
          while (k < to && s.charCodeAt(k) !== NL) k++;
        } else break;
      }
      if (prefixFrom < 0) items.push({ kind: 'gap', text: s.slice(j, k) });
      j = k;
      continue;
    }
    const ch = s[j];
    if (ch === 'l' || ch === 'c' || ch === 'r') {
      column(j, j + 1, ch, null);
      j++;
    } else if (ch === 'X') {
      column(j, j + 1, 'p', null);
      j++;
    } else if (ch === 'p' || ch === 'm' || ch === 'b') {
      const a = specArgument(s, j + 1, to);
      if (!a) return stop('unknown-column', j);
      column(j, a.end, 'p', s.slice(a.open + 1, a.end - 1));
      j = a.end;
    } else if (ch === '|') {
      if (prefixFrom >= 0) stop('unknown-column', j);
      items.push({ kind: 'bar', text: '|' });
      j++;
    } else if (ch === '@' || ch === '!') {
      const a = specArgument(s, j + 1, to);
      if (!a || prefixFrom >= 0) return stop('unknown-column', j);
      items.push({ kind: 'gap', text: s.slice(j, a.end) });
      j = a.end;
    } else if (ch === '>') {
      const a = specArgument(s, j + 1, to);
      if (!a) return stop('unknown-column', j);
      if (prefixFrom < 0) prefixFrom = j;
      j = a.end;
    } else if (ch === '<') {
      const a = specArgument(s, j + 1, to);
      let k = items.length - 1;
      while (k >= 0 && items[k]?.kind === 'gap' && /^\s*$/.test(items[k]?.text ?? '')) k--;
      const last = items[k];
      if (!a || prefixFrom >= 0 || !last || last.kind !== 'col') return stop('unknown-column', j);
      last.text += items.slice(k + 1).map((i) => i.text).join('') + s.slice(j, a.end);
      items.length = k + 1;
      j = a.end;
    } else if (ch === '*') {
      if (prefixFrom >= 0) stop('unknown-column', j);
      const n = specArgument(s, j + 1, to);
      const times = n ? s.slice(n.open + 1, n.end - 1).trim() : '';
      const body = n ? specArgument(s, n.end, to) : null;
      if (!n || !body || !/^\d{1,5}$/.test(times)) return stop('unknown-column', j);
      if (level >= MAX_STAR_DEPTH) stop('too-large', j);
      const inner: SpecCount = { cols: 0, star: true };
      const repeated = parseSpec(s, body.open + 1, body.end - 1, level + 1, inner);
      const k = Number(times);
      if (count.cols + inner.cols * k > MAX_TABULAR_COLUMNS) stop('too-large', j);
      if (items.length + repeated.length * k > MAX_SPEC_ITEMS) stop('too-large', j);
      count.cols += inner.cols * k;
      count.star = true;
      for (let r = 0; r < k; r++) for (const it of repeated) items.push({ ...it });
      j = body.end;
    } else {
      stop('unknown-column', j);
    }
  }
  if (prefixFrom >= 0) stop('unknown-column', prefixFrom);
  return items;
}

function columnsOf(items: readonly SpecItem[]): TabularColumn[] {
  const columns: TabularColumn[] = [];
  let lead = 0;
  for (const it of items) {
    if (it.kind === 'col') columns.push({ align: it.align, width: it.width, borderLeft: columns.length === 0 ? lead : 0, borderRight: 0 });
    else if (it.kind === 'bar') {
      const last = columns[columns.length - 1];
      if (last) last.borderRight++;
      else lead++;
    }
  }
  return columns;
}

// ---------------------------------------------------------------------------
// Finding the table

/** Whether the line holding `p` has an unescaped `%` before `p`. */
function inComment(s: string, p: number): boolean {
  const lineStart = p === 0 ? 0 : s.lastIndexOf('\n', p - 1) + 1;
  for (let k = lineStart; k < p; k++) {
    const c = s.charCodeAt(k);
    if (c === BACKSLASH) k++;
    else if (c === PERCENT) return true;
  }
  return false;
}

/** Whether a control word (`\name`, the backslash not escaped) ends at `pos`. */
function controlWordEndsAt(s: string, pos: number): boolean {
  let k = pos;
  while (k > 0 && isLetter(s.charCodeAt(k - 1))) k--;
  if (k === pos || k === 0 || s.charCodeAt(k - 1) !== BACKSLASH) return false;
  let b = k - 1;
  while (b > 0 && s.charCodeAt(b - 1) === BACKSLASH) b--;
  return (k - 1 - b) % 2 === 0;
}

function locate(s: string, at: number): { from: number; nameEnd: number; env: string } | null {
  if (!Number.isInteger(at) || at < 0 || at >= s.length) return null;
  const p = s.lastIndexOf('\\begin', at);
  if (p < 0) return null;
  if (isEscapedBackslash(s, p)) return null;
  if (p + 6 < s.length && isLetter(s.charCodeAt(p + 6))) return null;
  if (inComment(s, p)) return null;
  const g = simple(s, skipSpace(s, p + 6));
  if (!g || at >= g.end || !TABLE_ENVIRONMENTS.has(g.text)) return null;
  return { from: p, nameEnd: g.end, env: g.text };
}

/** Whether the backslash at `p` is itself escaped (an odd run of backslashes before it). */
function isEscapedBackslash(s: string, p: number): boolean {
  let b = p;
  while (b > 0 && s.charCodeAt(b - 1) === BACKSLASH) b--;
  return (p - b) % 2 === 1;
}

// ---------------------------------------------------------------------------
// Reading

function sepEnd(s: string, p: number, memo: LexMemo, star: boolean): number {
  let e = p;
  if (star && e < s.length && s.charCodeAt(e) === STAR) e++;
  const q = skipSpace(s, e);
  if (q < s.length && s.charCodeAt(q) === LBRACKET) {
    const o = optional(s, q, memo);
    if (o >= 0) return o;
  }
  return e;
}

function ruleEnd(s: string, name: string, e: number, memo: LexMemo): number {
  let p = e;
  const opt = (): void => {
    const q = skipSpace(s, p);
    if (q < s.length && s.charCodeAt(q) === LBRACKET) {
      const o = optional(s, q, memo);
      if (o >= 0) p = o;
    }
  };
  const group = (): void => {
    const q = skipSpace(s, p);
    const g = groupEnd(s, q, Math.min(s.length, q + RULE_ARGUMENT_LIMIT));
    if (g >= 0) p = g;
  };
  if (name === 'cline') group();
  else if (name === 'cmidrule') {
    opt();
    const q = skipSpace(s, p);
    if (q < s.length && s.charCodeAt(q) === LPAREN) {
      const limit = Math.min(s.length, q + RULE_ARGUMENT_LIMIT);
      for (let k = q + 1; k < limit; k++) {
        const c = s.charCodeAt(k);
        if (c === NL) break;
        if (c === RPAREN) {
          p = k + 1;
          break;
        }
      }
    }
    group();
  } else if (name !== 'hline') opt();
  return p;
}

function read(s: string, at: number): Model | TabularUnsupported {
  try {
    return readOrStop(s, at);
  } catch (e) {
    if (e instanceof Stop) return e.u;
    throw e;
  }
}

function readOrStop(s: string, at: number): Model {
  if (typeof s !== 'string') return stop('not-a-table', at);
  const begin = locate(s, at);
  if (!begin) return stop('not-a-table', at);
  const memo = lexMemo();
  let j = begin.nameEnd;
  if (begin.env === 'tabular*' || begin.env === 'tabularx') {
    const q = skipSpace(s, j);
    const w = groupEnd(s, q, s.length);
    if (w < 0) stop('unbalanced', q);
    j = w;
  }
  j = skipSpace(s, j);
  if (j < s.length && s.charCodeAt(j) === LBRACKET) {
    const o = optional(s, j, memo);
    if (o < 0) stop('unbalanced', j);
    j = skipSpace(s, o);
  }
  const specEnd = groupEnd(s, j, s.length);
  if (specEnd < 0) stop('unbalanced', j);
  const spec = { from: j + 1, to: specEnd - 1, text: s.slice(j + 1, specEnd - 1) };
  const count: SpecCount = { cols: 0, star: false };
  const items = parseSpec(s, spec.from, spec.to, 0, count);
  const columns = columnsOf(items);
  if (columns.length === 0) stop('unknown-column', spec.from);
  const ncols = columns.length;
  const bodyFrom = specEnd;

  const rows: Row[] = [];
  const newRow = (): Row => ({ from: -1, to: -1, end: -1, rules: [], cells: [{ rawFrom: -1, rawTo: -1, amp: -1, from: -1, to: -1, mc: null, closed: false, start: 0 }], sep: null });
  let row = newRow();
  let cell = row.cells[0] as Cell;
  let depth = 0;
  let mcOpen = false;
  const envs: string[] = [];
  const top = (): boolean => depth === 0 && envs.length === 0;
  const sig = (t0: number, t1: number): void => {
    if (cell.closed) stop('unbalanced', t0);
    if (row.from < 0) row.from = t0;
    if (cell.from < 0) cell.from = t0;
    cell.to = t1;
    row.end = t1;
  };
  const finishRow = (): void => {
    const first = row.cells[0] as Cell;
    first.rawFrom = row.from;
    for (const c of row.cells) {
      if (c.from >= 0) continue;
      const a = c.mc ? c.mc.open + 1 : c.rawFrom;
      const b = c.mc ? c.mc.to - 1 : c.rawTo;
      const pos = a < b && isSpaceOrTab(s.charCodeAt(a)) ? a + 1 : a;
      c.from = pos;
      c.to = pos;
    }
    rows.push(row);
    if (rows.length > MAX_TABULAR_ROWS) stop('too-large', row.from);
  };
  const rowEnd = (at0: number, end: number): void => {
    if (row.from < 0) row.from = at0;
    cell.rawTo = at0;
    row.sep = { from: at0, to: end };
    row.to = end;
    row.end = end;
    finishRow();
    row = newRow();
    cell = row.cells[0] as Cell;
  };

  for (j = bodyFrom; ; ) {
    if (j >= s.length) return stop('unbalanced', begin.from);
    const c = s.charCodeAt(j);
    if (c === PERCENT) {
      while (j < s.length && s.charCodeAt(j) !== NL) j++;
      continue;
    }
    if (isWhite(c)) {
      j++;
      continue;
    }
    if (c === LBRACE) {
      sig(j, j + 1);
      depth++;
      j++;
      continue;
    }
    if (c === RBRACE) {
      if (depth === 0) stop('unbalanced', j);
      depth--;
      if (depth === 0 && mcOpen && cell.mc) {
        cell.mc.to = j + 1;
        mcOpen = false;
        cell.closed = true;
        row.end = j + 1;
      } else sig(j, j + 1);
      j++;
      continue;
    }
    if (c === AMP && top()) {
      if (row.from < 0) row.from = j;
      cell.rawTo = j;
      const next = cell.start + (cell.mc ? cell.mc.span : 1);
      if (next >= ncols) stop('unbalanced', j);
      cell = { rawFrom: j + 1, rawTo: -1, amp: j, from: -1, to: -1, mc: null, closed: false, start: next };
      row.cells.push(cell);
      row.end = j + 1;
      j++;
      continue;
    }
    if (c !== BACKSLASH) {
      sig(j, j + 1);
      j++;
      continue;
    }
    const k = j + 1;
    if (k >= s.length) {
      sig(j, k);
      j = k;
      continue;
    }
    const d = s.charCodeAt(k);
    if (!isLetter(d)) {
      if (d === BACKSLASH && top()) {
        const end = sepEnd(s, k + 1, memo, true);
        rowEnd(j, end);
        j = end;
        continue;
      }
      sig(j, k + 1);
      j = k + 1;
      continue;
    }
    let e = k;
    while (e < s.length && isLetter(s.charCodeAt(e))) e++;
    const name = s.slice(k, e);
    if (name === 'begin' || name === 'end') {
      const g = simple(s, skipSpace(s, e));
      if (!g) {
        sig(j, e);
        j = e;
        continue;
      }
      if (name === 'begin') {
        if (NESTED_ENVIRONMENTS.has(g.text)) stop('nested', j);
        if (VERBATIM_ENVIRONMENTS.has(g.text)) stop('verbatim', j);
        envs.push(g.text);
        sig(j, g.end);
        j = g.end;
        continue;
      }
      if (envs.length > 0) {
        if (envs[envs.length - 1] !== g.text) stop('unbalanced', j);
        envs.pop();
        sig(j, g.end);
        j = g.end;
        continue;
      }
      if (g.text !== begin.env || depth !== 0) stop('unbalanced', j);
      cell.rawTo = j;
      let trailing: Rule[] = [];
      if (row.from >= 0) {
        row.to = row.end;
        finishRow();
      } else trailing = row.rules;
      const model: Model = {
        from: begin.from, to: g.end, env: begin.env, spec, items, star: count.star, columns, rows, trailing, bodyFrom, bodyTo: j,
      };
      return model;
    }
    if (name === 'verb' || name === 'lstinline') {
      const v = verbEnd(s, e, name === 'lstinline', memo);
      if (v < 0) stop('verbatim', j);
      sig(j, v);
      j = v;
      continue;
    }
    if (name === 'multirow') stop('multirow', j);
    if (name === 'multicolumn' && top()) {
      if (cell.from >= 0 || cell.mc || cell.closed) stop('unbalanced', j);
      if (row.from < 0) row.from = j;
      let p = skipSpace(s, e);
      const a1 = groupEnd(s, p, s.length);
      if (a1 < 0) stop('unbalanced', j);
      const spanText = s.slice(p + 1, a1 - 1).trim();
      const span = /^\d{1,3}$/.test(spanText) ? Number(spanText) : 0;
      if (span < 1 || cell.start + span > ncols) stop('unbalanced', j);
      p = skipSpace(s, a1);
      const a2 = groupEnd(s, p, s.length);
      if (a2 < 0) stop('unbalanced', j);
      const mcCols = columnsOf(parseSpec(s, p + 1, a2 - 1, 0, { cols: 0, star: false }));
      if (mcCols.length !== 1) stop('unknown-column', p + 1);
      const specText = s.slice(p + 1, a2 - 1);
      p = skipSpace(s, a2);
      if (p >= s.length || s.charCodeAt(p) !== LBRACE) stop('unbalanced', j);
      cell.mc = { from: j, to: -1, span, spec: specText, open: p };
      depth = 1;
      mcOpen = true;
      j = p + 1;
      continue;
    }
    if (RULES.has(name) && top() && row.cells.length === 1 && cell.from < 0 && !cell.mc) {
      const end = ruleEnd(s, name, e, memo);
      row.rules.push({ from: j, to: end, kind: name === 'hline' ? 'hline' : name === 'cline' || name === 'cmidrule' || name === 'addlinespace' ? 'other' : 'rule' });
      j = end;
      continue;
    }
    if (name === 'tabularnewline' && top()) {
      const end = sepEnd(s, e, memo, false);
      rowEnd(j, end);
      j = end;
      continue;
    }
    sig(j, e);
    j = e;
  }
}

const borderOf = (rules: readonly Rule[]): TabularRow['borderTop'] =>
  rules.some((r) => r.kind === 'hline') ? 'hline' : rules.some((r) => r.kind === 'rule') ? 'rule' : 'none';

function view(s: string, m: Model): Tabular {
  return {
    from: m.from,
    to: m.to,
    spec: { ...m.spec },
    columns: m.columns.map((c) => ({ ...c })),
    environment: m.env,
    rows: m.rows.map((r, i) => ({
      from: r.from,
      to: r.to,
      borderTop: borderOf(r.rules),
      borderBottom: i === m.rows.length - 1 ? borderOf(m.trailing) : 'none',
      cells: r.cells.map((c) => ({
        from: c.from,
        to: c.to,
        text: s.slice(c.from, c.to),
        colSpan: c.mc ? c.mc.span : 1,
        multicolumn: c.mc ? { spec: c.mc.spec } : null,
      })),
    })),
  };
}

/**
 * The table whose `\begin{name}` holds `at` (from its backslash to its `}`),
 * read into a grid, or why it is not read (see the top of this file).
 */
export function parseTabular(source: string, at: number): Tabular | TabularUnsupported {
  const m = read(source, at);
  return 'reason' in m ? m : view(source, m);
}

// ---------------------------------------------------------------------------
// Editing

const span = (c: Cell): number => (c.mc ? c.mc.span : 1);
const cellStart = (c: Cell): number => (c.mc ? c.mc.from : c.from);
const cellEnd = (c: Cell): number => (c.mc ? c.mc.to : c.to);
const cellAt = (r: Row, col: number): Cell | undefined => r.cells.find((c) => c.start <= col && col < c.start + span(c));
const widthOf = (r: Row): number => {
  const last = r.cells[r.cells.length - 1];
  return last ? last.start + span(last) : 0;
};
const trimBlank = (t: string): string => t.replace(/^[ \t\r\n\f]+|[ \t\r\n\f]+$/g, '');

function lineInfo(s: string, pos: number): { lineStart: number; own: boolean; indent: string } {
  const lineStart = pos === 0 ? 0 : s.lastIndexOf('\n', pos - 1) + 1;
  let own = true;
  for (let k = lineStart; k < pos && own; k++) if (!isSpaceOrTab(s.charCodeAt(k))) own = false;
  return { lineStart, own, indent: own ? s.slice(lineStart, pos) : '' };
}

/** `text`, with a space in front when it starts with a letter and a control word ends at `pos`. */
const guarded = (s: string, pos: number, text: string): string => (isLetter(text.charCodeAt(0)) && controlWordEndsAt(s, pos) ? ` ${text}` : text);

/** A row like `n` with every cell emptied (a `\multicolumn` of n columns: n empty cells). */
function blankRow(s: string, n: Row, needSep: boolean): string {
  const end = n.sep ? n.sep.to : n.to;
  let out = '';
  let p = n.from;
  for (const c of n.cells) {
    if (c.mc) {
      out += s.slice(p, c.mc.from) + Array.from({ length: c.mc.span - 1 }, () => '&').join(' ');
      p = c.mc.to;
    } else if (c.from < c.to) {
      out += s.slice(p, c.from);
      p = c.to;
    }
  }
  out += s.slice(p, end);
  if (!n.sep && needSep) out += ' \\\\';
  return out;
}

function removeRule(s: string, rule: Rule): SourceChange {
  const li = lineInfo(s, rule.from);
  let k = rule.to;
  while (k < s.length && isSpaceOrTab(s.charCodeAt(k))) k++;
  let nl = -1;
  if (s.charCodeAt(k) === CR && s.charCodeAt(k + 1) === NL) nl = k + 2;
  else if (s.charCodeAt(k) === NL) nl = k + 1;
  if (li.own && nl >= 0) return { from: li.lineStart, to: nl, insert: '' };
  const insert = controlWordEndsAt(s, rule.from) && isLetter(s.charCodeAt(k)) ? ' ' : '';
  return { from: rule.from, to: k, insert };
}

/** The smallest change from the spec as written to the items joined (expanded when it held `*`). */
function specChange(m: Model, items: readonly SpecItem[]): SourceChange[] {
  const next = items.map((i) => i.text).join('');
  const old = m.spec.text;
  if (next === old) return [];
  let p = 0;
  while (p < old.length && p < next.length && old.charCodeAt(p) === next.charCodeAt(p)) p++;
  let q = 0;
  while (q < old.length - p && q < next.length - p && old.charCodeAt(old.length - 1 - q) === next.charCodeAt(next.length - 1 - q)) q++;
  return [{ from: m.spec.from + p, to: m.spec.from + old.length - q, insert: next.slice(p, next.length - q) }];
}

const colIndexes = (items: readonly SpecItem[]): number[] => items.flatMap((it, i) => (it.kind === 'col' ? [i] : []));

function plan(s: string, m: Model, edit: TabularEdit): SourceChange[] | null {
  const n = m.columns.length;
  const R = m.rows.length;
  const eol = s.slice(m.from, m.to).includes('\r\n') ? '\r\n' : '\n';
  const cols = colIndexes(m.items);
  const ci = (k: number): number => cols[k] ?? -1;
  const inRange = (v: number, lo: number, hi: number): boolean => Number.isInteger(v) && v >= lo && v <= hi;
  const textOf = (c: Cell): string => s.slice(c.from, c.to);

  switch (edit.kind) {
    case 'set-cell': {
      const r = m.rows[edit.row];
      if (!r || !inRange(edit.column, 0, n - 1) || typeof edit.text !== 'string') return null;
      const c = cellAt(r, edit.column);
      if (!c) {
        if (trimBlank(edit.text) === '') return [];
        const last = r.cells[r.cells.length - 1] as Cell;
        const pos = cellEnd(last);
        return [{ from: pos, to: pos, insert: `${' &'.repeat(edit.column - widthOf(r) + 1)} ${edit.text}` }];
      }
      if (textOf(c) === edit.text) return [];
      return [{ from: c.from, to: c.to, insert: guarded(s, c.from, edit.text) }];
    }

    case 'insert-row': {
      if (!inRange(edit.at, 0, R)) return null;
      if (R === 0) {
        const text = `${Array.from({ length: n }, () => '').join(' & ').trim()} \\\\`.trimStart();
        return [{ from: m.bodyFrom, to: m.bodyFrom, insert: eol + text }];
      }
      if (edit.at < R) {
        const t = m.rows[edit.at] as Row;
        const text = blankRow(s, t, true);
        const li = lineInfo(s, t.from);
        if (li.own) return [{ from: li.lineStart, to: li.lineStart, insert: li.indent + text + eol }];
        return [{ from: t.from, to: t.from, insert: `${text} ` }];
      }
      const last = m.rows[R - 1] as Row;
      const li = lineInfo(s, last.from);
      const brk = li.own ? eol + li.indent : ' ';
      const text = blankRow(s, last, false);
      if (last.sep) return [{ from: last.sep.to, to: last.sep.to, insert: brk + text }];
      return [{ from: last.to, to: last.to, insert: ` \\\\${brk}${text}` }];
    }

    case 'delete-row': {
      const r = m.rows[edit.at];
      if (!r || !Number.isInteger(edit.at) || R < 2) return null;
      const end = r.sep ? r.sep.to : r.to;
      const li = lineInfo(s, r.from);
      let k = end;
      while (k < s.length && isSpaceOrTab(s.charCodeAt(k))) k++;
      let nl = -1;
      if (s.charCodeAt(k) === CR && s.charCodeAt(k + 1) === NL) nl = k + 2;
      else if (s.charCodeAt(k) === NL) nl = k + 1;
      if (li.own && nl >= 0) return [{ from: li.lineStart, to: nl, insert: '' }];
      return [{ from: r.from, to: k, insert: '' }];
    }

    case 'insert-column': {
      const at = edit.at;
      if (!inRange(at, 0, n)) return null;
      const items = [...m.items];
      const neighbour = items[ci(at > 0 ? at - 1 : 0)] as SpecItem;
      const newCol: SpecItem = { ...neighbour };
      const gap = (a: number, b: number): SpecItem[] => items.slice(ci(a) + 1, ci(b)).map((it) => ({ ...it }));
      const bars = (): SpecItem[] => Array.from({ length: m.columns[0]?.borderRight ?? 0 }, () => ({ kind: 'bar' as const, text: '|' }));
      if (at === n) items.splice(ci(n - 1) + 1, 0, ...(n >= 2 ? gap(n - 2, n - 1) : bars()), newCol);
      else items.splice(ci(at), 0, newCol, ...(at > 0 ? gap(at - 1, at) : n >= 2 ? gap(0, 1) : bars()));
      const changes = specChange(m, items);
      for (const r of m.rows) {
        const width = widthOf(r);
        if (at > width) continue;
        if (at === width) {
          const pos = cellEnd(r.cells[r.cells.length - 1] as Cell);
          changes.push({ from: pos, to: pos, insert: ' &' });
          continue;
        }
        const c = cellAt(r, at) as Cell;
        if (c.start !== at) return null;
        if (c === r.cells[0]) changes.push({ from: r.from, to: r.from, insert: '& ' });
        else changes.push({ from: c.rawFrom, to: c.rawFrom, insert: ' &' });
      }
      return changes;
    }

    case 'delete-column': {
      const at = edit.at;
      if (!inRange(at, 0, n - 1) || n < 2) return null;
      const items = [...m.items];
      if (at === n - 1) items.splice(ci(n - 2) + 1, ci(n - 1) - ci(n - 2));
      else items.splice(ci(at), ci(at + 1) - ci(at));
      const changes = specChange(m, items);
      for (const r of m.rows) {
        const c = cellAt(r, at);
        if (!c) continue;
        if (span(c) > 1) return null;
        const k = r.cells.indexOf(c);
        const prev = r.cells[k - 1];
        const next = r.cells[k + 1];
        if (prev) {
          if (!c.mc && c.from === c.to) changes.push({ from: c.amp, to: c.rawTo, insert: '' });
          else changes.push({ from: cellEnd(prev), to: cellEnd(c), insert: '' });
        } else if (next) changes.push({ from: r.from, to: cellStart(next), insert: '' });
        else if (c.mc || c.from < c.to) changes.push({ from: cellStart(c), to: cellEnd(c), insert: '' });
      }
      return changes;
    }

    case 'set-align': {
      if (!inRange(edit.column, 0, n - 1) || !['l', 'c', 'r'].includes(edit.align)) return null;
      const col = m.items[ci(edit.column)];
      if (!col || col.kind !== 'col') return null;
      const letter = col.text[col.letter];
      if (letter !== 'l' && letter !== 'c' && letter !== 'r') return null;
      if (letter === edit.align) return [];
      const items = [...m.items];
      items[ci(edit.column)] = { ...col, text: col.text.slice(0, col.letter) + edit.align + col.text.slice(col.letter + 1), align: edit.align };
      return specChange(m, items);
    }

    case 'set-column-border': {
      const c = edit.column;
      if (!inRange(c, 0, n - 1)) return null;
      const lo = edit.side === 'left' ? (c === 0 ? -1 : ci(c - 1)) : ci(c);
      const hi = edit.side === 'left' ? ci(c) : c === n - 1 ? m.items.length : ci(c + 1);
      const hasBar = m.items.slice(lo + 1, hi).some((it) => it.kind === 'bar');
      if (hasBar === edit.on) return [];
      let items: SpecItem[];
      if (edit.on) {
        items = [...m.items];
        items.splice(edit.side === 'left' ? ci(c) : ci(c) + 1, 0, { kind: 'bar', text: '|' });
      } else items = m.items.filter((it, i) => !(it.kind === 'bar' && i > lo && i < hi));
      return specChange(m, items);
    }

    case 'set-row-border': {
      const r = edit.row;
      if (!inRange(r, 0, R - 1)) return null;
      const trailing = edit.side === 'bottom' && r === R - 1;
      const target = edit.side === 'top' ? r : r + 1;
      const rules = trailing ? m.trailing : (m.rows[target] as Row).rules;
      const borders = rules.filter((x) => x.kind !== 'other');
      if ((borders.length > 0) === edit.on) return [];
      if (!edit.on) return borders.map((x) => removeRule(s, x));
      const booktabs = m.trailing.some((x) => x.kind === 'rule') || m.rows.some((row) => row.rules.some((x) => x.kind === 'rule'));
      const cmd = !booktabs ? '\\hline' : trailing ? '\\bottomrule' : target === 0 ? '\\toprule' : '\\midrule';
      if (trailing) {
        const last = m.rows[R - 1] as Row;
        const p = last.sep ? last.sep.to : last.to;
        const pre = last.sep ? '' : ' \\\\';
        const li = lineInfo(s, last.from);
        const brk = s.slice(p, m.bodyTo).includes('\n') ? eol + li.indent : ' ';
        return [{ from: p, to: p, insert: pre + brk + cmd }];
      }
      const t = m.rows[target] as Row;
      const li = lineInfo(s, t.from);
      if (li.own) return [{ from: li.lineStart, to: li.lineStart, insert: li.indent + cmd + eol }];
      return [{ from: t.from, to: t.from, insert: `${cmd} ` }];
    }

    case 'merge-cells': {
      const r = m.rows[edit.row];
      if (!r || !inRange(edit.from, 0, n - 1) || !inRange(edit.to, 0, n - 1) || edit.from >= edit.to) return null;
      const a = cellAt(r, edit.from);
      const b = cellAt(r, edit.to);
      if (!a || !b || a.start !== edit.from || b.start + span(b) - 1 !== edit.to) return null;
      const inside = r.cells.slice(r.cells.indexOf(a), r.cells.indexOf(b) + 1);
      const content = inside.map(textOf).filter((t) => t !== '').join(' ');
      const first = m.columns[edit.from] as TabularColumn;
      const letter = first.align === 'p' ? 'l' : first.align;
      const spec = (edit.from === 0 ? '|'.repeat(first.borderLeft) : '') + letter + '|'.repeat(m.columns[edit.to]?.borderRight ?? 0);
      return [{ from: cellStart(a), to: cellEnd(b), insert: `\\multicolumn{${edit.to - edit.from + 1}}{${spec}}{${content}}` }];
    }

    case 'unmerge-cell': {
      const r = m.rows[edit.row];
      if (!r || !inRange(edit.column, 0, n - 1)) return null;
      const c = cellAt(r, edit.column);
      if (!c || !c.mc) return null;
      const extra = ' &'.repeat(c.mc.span - 1);
      const t = textOf(c);
      const insert = t === '' ? extra.trimStart() : guarded(s, c.mc.from, t + extra);
      return [{ from: c.mc.from, to: c.mc.to, insert }];
    }
  }
  return null;
}

function apply(s: string, changes: readonly SourceChange[]): string {
  let out = '';
  let p = 0;
  for (const c of changes) {
    out += s.slice(p, c.from) + c.insert;
    p = c.to;
  }
  return out + s.slice(p);
}

/** Whether the table read after the edit is the one the edit asked for. */
function expected(before: Model, after: Model, s: string, edit: TabularEdit): boolean {
  const n = before.columns.length;
  const R = before.rows.length;
  const sameCells = (except: number): boolean => after.rows.every((r, i) => i === except || r.cells.length === before.rows[i]?.cells.length);
  switch (edit.kind) {
    case 'set-cell': {
      if (after.columns.length !== n || after.rows.length !== R || !sameCells(edit.row)) return false;
      const c = cellAt(after.rows[edit.row] as Row, edit.column);
      const was = cellAt(before.rows[edit.row] as Row, edit.column);
      return c !== undefined && s.slice(c.from, c.to) === trimBlank(edit.text) && (c.mc === null) === ((was?.mc ?? null) === null);
    }
    case 'insert-row':
      return after.rows.length === R + 1 && after.columns.length === n;
    case 'delete-row':
      return after.rows.length === R - 1 && after.columns.length === n;
    case 'insert-column':
      return after.columns.length === n + 1 && after.rows.length === R;
    case 'delete-column':
      return after.columns.length === n - 1 && after.rows.length === R;
    case 'set-align':
      return after.columns.length === n && after.rows.length === R && sameCells(-1) && after.columns[edit.column]?.align === edit.align;
    case 'set-column-border': {
      if (after.columns.length !== n || after.rows.length !== R || !sameCells(-1)) return false;
      const c = edit.column;
      const count = edit.side === 'right' ? after.columns[c]?.borderRight : c === 0 ? after.columns[0]?.borderLeft : after.columns[c - 1]?.borderRight;
      return edit.on ? (count ?? 0) > 0 : count === 0;
    }
    case 'set-row-border': {
      if (after.columns.length !== n || after.rows.length !== R || !sameCells(-1)) return false;
      const rules = edit.side === 'bottom' && edit.row === R - 1 ? after.trailing : (after.rows[edit.side === 'top' ? edit.row : edit.row + 1] as Row).rules;
      return (borderOf(rules) !== 'none') === edit.on;
    }
    case 'merge-cells': {
      if (after.columns.length !== n || after.rows.length !== R) return false;
      const c = cellAt(after.rows[edit.row] as Row, edit.from);
      return c !== undefined && c.start === edit.from && span(c) === edit.to - edit.from + 1;
    }
    case 'unmerge-cell': {
      if (after.columns.length !== n || after.rows.length !== R) return false;
      const c = cellAt(after.rows[edit.row] as Row, edit.column);
      return c !== undefined && c.mc === null;
    }
  }
  return false;
}

/**
 * The changes that make `edit` in the source of `table` (as parseTabular read
 * it from this same source): the smallest ones, in order, not overlapping; []
 * when nothing needs to change; null when the edit cannot be made (out of
 * range, a `\multicolumn` in the way, a spec letter that cannot take it, the
 * source no longer holding that table, or a result that does not read back as
 * the table expected).
 *
 *   - set-cell (row, logical column): replaces the content of the cell covering
 *     that column (inside the braces of a `\multicolumn`), nothing else; a
 *     space is put first when the text starts with a letter right after a
 *     control word (`\hline&` -> `\hline x&`). A row shorter than the table
 *     gets the `&` it needs after its last cell.
 *   - insert-row (at, 0..rows): a copy of the row now at `at` (or the last
 *     row, when appending), every cell emptied, its `&`, spacing, line ending
 *     and indentation kept (a `\multicolumn` of n columns becomes n-1 `&`);
 *     put on a line of its own before that row's line, after the rules above
 *     it (so `\hline` under a header stays under it), or after the last row's
 *     `\\` when appending (before the bottom rules).
 *   - delete-row (at): removes the row's text up to its `\\`, with its line
 *     when the row is alone on it; the rules above it stay. Refused for the
 *     only row.
 *   - insert-column (at, 0..columns): a copy of the neighbouring column's spec
 *     (the one before, or the first) with the bars and `@{}` between two
 *     columns; an empty cell in every row long enough (`& ` at a row's start,
 *     ` &` after an `&` or the last cell). Refused when a `\multicolumn`
 *     spans the place.
 *   - delete-column (at): removes the column's spec with the bars after it
 *     (the last column: the bars before it, so the outer border stays), and
 *     its cell with one `&` in every row. Refused when a `\multicolumn` of
 *     more than one column covers it, and for the only column.
 *   - set-align (column, l|c|r): changes that one letter. Refused for p, m, b
 *     and X columns (their width would be lost).
 *   - set-column-border (column, side, on): adds one `|` beside the column
 *     letter, or removes every `|` between it and its neighbour. Left of
 *     column k > 0 is the same place as right of column k-1.
 *   - set-row-border (row, side, on): adds `\hline` (or, when the table uses
 *     booktabs, `\toprule` above the first row, `\bottomrule` below the last,
 *     `\midrule` between) on a line of its own above the row (after its `\\`
 *     for the bottom of the last row, adding the `\\` when it has none), or
 *     removes every `\hline \toprule \midrule \bottomrule` there (`\cline`,
 *     `\cmidrule` stay), with its line when it is alone on it. The bottom of
 *     row k is the top of row k+1.
 *   - merge-cells (row, from, to): replaces those cells (they must start at
 *     `from` and end at `to`) with `\multicolumn{n}{spec}{a b}`: their
 *     contents joined by a space; spec: the first column's letter (l for p, m,
 *     b, X), with the first column's left bars when it is column 0 and the
 *     last column's right bars.
 *   - unmerge-cell (row, column): replaces the `\multicolumn` with its content
 *     followed by ` &` for every other column it spanned.
 */
export function editTabular(source: string, table: Tabular, edit: TabularEdit): SourceChange[] | null {
  const m = read(source, table.from);
  if ('reason' in m) return null;
  if (m.to !== table.to || m.spec.text !== table.spec.text || m.rows.length !== table.rows.length || m.columns.length !== table.columns.length) return null;
  const changes = plan(source, m, edit);
  if (changes === null || changes.length === 0) return changes;
  changes.sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < changes.length; i++) if ((changes[i] as SourceChange).from < (changes[i - 1] as SourceChange).to) return null;
  const next = apply(source, changes);
  const after = read(next, table.from);
  if ('reason' in after || !expected(m, after, next, edit)) return null;
  return changes;
}
