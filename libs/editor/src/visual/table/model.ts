import { parseTabular, type Tabular, type TabularCell, type TabularRow } from '@core/domain';
import { shownText } from '../texts';
import type { TableReason } from './texts';

/*
 * What the grid shows of a table: the table as parseTabular reads it (offsets relative to its
 * `\begin`), each cell's text as plain text with its styles or as its source, and whether the
 * first row is a header. Nothing here reads the source a second way: the cells, spans, borders
 * and alignment all come from parseTabular. Only the text inside one cell is looked at here,
 * to show it: a cell whose text holds anything but plain text, the escaped characters, `~` and
 * the six text styles (`\textbf` `\textit` `\emph` `\underline` `\texttt` `\textsc`) is shown
 * as its source, whole, in a monospace style. Never guessed, never markup: every text is set
 * with textContent.
 */

/** A table read for drawing; `source` is the environment's text, from `\begin` to the end of `\end{..}`. */
export interface TableModel {
  source: string;
  table: Tabular;
  /** The first row is a header (see headerRow). */
  header: boolean;
}

export type TableRead = { kind: 'table'; model: TableModel } | { kind: 'unsupported'; reason: TableReason };

/** The environments drawn as a grid (`array` is left alone: it is mathematics). */
export const GRID_ENVIRONMENTS: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx']);

/** Cells show at most this many characters of their text. */
export const SHOWN_CELL_LENGTH = 300;

/** Reads already made, by source (a keystroke outside a table reads none again). */
const reads = new Map<string, TableRead | null>();
const MAX_READS = 200;

/** For tests: how many tables were read (cache misses). */
export const tableReadStats = { reads: 0 };

/** The table environment `source` (its `\begin` at 0) read for drawing; null when it is not one of the grid's environments. */
export function readTable(source: string): TableRead | null {
  const known = reads.get(source);
  if (known !== undefined) return known;
  tableReadStats.reads++;
  const result = readOnce(source);
  if (reads.size >= MAX_READS) reads.clear();
  reads.set(source, result);
  return result;
}

function readOnce(source: string): TableRead | null {
  const name = /^\\begin[ \t]*\{([^{}\n]*)\}/.exec(source)?.[1];
  if (name === undefined || !GRID_ENVIRONMENTS.has(name)) return null;
  const t = parseTabular(source, 0);
  if ('reason' in t) return t.reason === 'not-a-table' ? null : { kind: 'unsupported', reason: t.reason };
  // The grammar and the reader must agree on where the table ends; otherwise it is not certain.
  if (t.from !== 0 || t.to !== source.length || !GRID_ENVIRONMENTS.has(t.environment)) return { kind: 'unsupported', reason: 'unbalanced' };
  return { kind: 'table', model: { source, table: t, header: headerRow(source, t) } };
}

// ---------------------------------------------------------------------------------------------
// A cell's text

export interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  mono: boolean;
  smallCaps: boolean;
}
export type CellView = { runs: Run[] } | { source: string };

type Style = Omit<Run, 'text'>;
const PLAIN: Style = { bold: false, italic: false, underline: false, mono: false, smallCaps: false };
const STYLES: Readonly<Record<string, Partial<Style>>> = {
  textbf: { bold: true },
  textit: { italic: true },
  emph: { italic: true },
  underline: { underline: true },
  texttt: { mono: true },
  textsc: { smallCaps: true },
};
const ESCAPED: Readonly<Record<string, string>> = { '&': '&', '%': '%', $: '$', '#': '#', _: '_', '{': '{', '}': '}', ' ': ' ' };
/** Characters that mean more than themselves in LaTeX text. */
const SPECIAL = /[\\{}$%^_#&~]/;
const MAX_DEPTH = 10;

/** The cell's text as runs of plain text with styles, or its source when it holds anything else. */
export function cellView(text: string): CellView {
  const runs: Run[] = [];
  const ok = readRuns(text, 0, text.length, PLAIN, runs, 0);
  if (!ok) return { source: shownText(text, SHOWN_CELL_LENGTH) };
  return { runs: tidy(runs) };
}

function readRuns(s: string, from: number, to: number, style: Style, out: Run[], depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  let text = '';
  const flush = () => {
    if (text !== '') out.push({ text, ...style });
    text = '';
  };
  let i = from;
  while (i < to) {
    const ch = s[i] as string;
    if (ch === '~') {
      text += ' ';
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = s[i + 1];
      if (next !== undefined && i + 1 < to && ESCAPED[next] !== undefined) {
        text += ESCAPED[next];
        i += 2;
        continue;
      }
      const name = /^[A-Za-z]+/.exec(s.slice(i + 1, Math.min(to, i + 20)))?.[0];
      const add = name ? STYLES[name] : undefined;
      if (!name || !add) return false;
      const open = i + 1 + name.length;
      if (s[open] !== '{' || open >= to) return false;
      const close = closing(s, open, to);
      if (close < 0) return false;
      flush();
      if (!readRuns(s, open + 1, close, { ...style, ...add }, out, depth + 1)) return false;
      i = close + 1;
      continue;
    }
    if (SPECIAL.test(ch)) return false;
    text += ch;
    i++;
  }
  flush();
  return true;
}

/** The `}` closing the `{` at `open`, before `to`; -1 when there is none or it holds a `\` other than an escape. */
function closing(s: string, open: number, to: number): number {
  let depth = 0;
  for (let j = open; j < to; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j;
  }
  return -1;
}

/** White space collapsed as LaTeX does, the text cut to SHOWN_CELL_LENGTH; LaTeX's dashes and quotes. */
function tidy(runs: readonly Run[]): Run[] {
  const out: Run[] = [];
  let length = 0;
  let space = true;
  for (const r of runs) {
    let t = r.text.replace(/---/g, '—').replace(/--/g, '–').replace(/``/g, '“').replace(/''/g, '”').replace(/[ \t\r\n]+/g, ' ');
    if (space) t = t.replace(/^ /, '');
    if (t === '') continue;
    const points = Array.from(t);
    if (length + points.length > SHOWN_CELL_LENGTH) {
      out.push({ ...r, text: `${points.slice(0, SHOWN_CELL_LENGTH - length).join('')}…` });
      return out;
    }
    length += points.length;
    space = t.endsWith(' ');
    out.push({ ...r, text: t });
  }
  const last = out[out.length - 1];
  if (last) last.text = last.text.replace(/ $/, '');
  if (last?.text === '') out.pop();
  return out;
}

// ---------------------------------------------------------------------------------------------
// The header

/** Every run of the cell bold (an empty cell counts as no evidence either way). */
function allBold(cell: TabularCell): boolean | null {
  const v = cellView(cell.text);
  if ('source' in v) return false;
  if (v.runs.length === 0) return null;
  return v.runs.every((r) => r.bold);
}

/**
 * The first row is a header only when the source says so: at least two rows, a rule under the
 * first one (`\hline` or `\midrule`), and either booktabs (`\toprule` above it, `\midrule`
 * under it) or every non-empty cell of it bold. Otherwise no header semantics: not guessed.
 */
export function headerRow(_source: string, t: Tabular): boolean {
  const [first, second] = t.rows as [TabularRow | undefined, TabularRow | undefined];
  if (!first || !second || second.borderTop === 'none') return false;
  if (first.borderTop === 'rule' && second.borderTop === 'rule') return true;
  const bold = first.cells.map(allBold);
  return bold.some((b) => b === true) && bold.every((b) => b !== false);
}

// ---------------------------------------------------------------------------------------------
// Cells by logical column

/** The cell covering logical column `column` of row `row`, with its first column; null when the row is short. */
export function cellAt(t: Tabular, row: number, column: number): { cell: TabularCell; start: number; index: number } | null {
  const r = t.rows[row];
  if (!r) return null;
  let start = 0;
  for (let i = 0; i < r.cells.length; i++) {
    const cell = r.cells[i] as TabularCell;
    if (column >= start && column < start + cell.colSpan) return { cell, start, index: i };
    start += cell.colSpan;
  }
  return null;
}

/** The logical width of a row (a short row has fewer columns than the table). */
export function rowWidth(r: TabularRow): number {
  let w = 0;
  for (const c of r.cells) w += c.colSpan;
  return w;
}

/** The bars before and after the column letter of a `\multicolumn`'s specification. */
export function multicolumnBars(spec: string): { left: number; right: number } {
  const s = spec.trim();
  const left = /^\|*/.exec(s)?.[0].length ?? 0;
  const right = /\|*$/.exec(s)?.[0].length ?? 0;
  return { left, right: Math.min(right, s.length - left) };
}

/** A `\multicolumn`'s alignment letter (l, c, r; p, m, b as l). */
export function multicolumnAlign(spec: string): 'l' | 'c' | 'r' | 'p' {
  const letter = /[lcrpmbX]/.exec(spec.replace(/[@!<>]\{[^{}]*\}/g, ''))?.[0];
  if (letter === 'l' || letter === 'c' || letter === 'r') return letter;
  return 'p';
}
