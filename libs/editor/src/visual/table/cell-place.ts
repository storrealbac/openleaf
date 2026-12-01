import type { ChangeDesc, Text } from '@codemirror/state';
import { parseTabular, type Tabular, type TabularCell, type TabularRow } from '@core/domain';
import type { Place } from './actions';
import { GRID_ENVIRONMENTS, cellAt, rowWidth } from './model';

/*
 * Where one cell of a table is, followed through the changes of the document (anyone's). A cell
 * is told from the others by its own characters, not by its row and column, which a row or a
 * column put in by someone else changes:
 * - a cell of an untouched row is that row's;
 * - a cell with a text is where that very text is now;
 * - an empty cell is between its two separators (`&`, `\\`, `\end`).
 * When this does not say for sure which cell it is now, it is not followed ('stale'): a text
 * typed for it must never go into another cell.
 */

export interface CellPlace extends Place {
  /** The table, from its `\begin` to the end of its `\end{..}`, in the text now. */
  readonly begin: number;
  readonly end: number;
  /** The table as it was last read (row and column are in it), and where it began then. */
  readonly source: string;
  readonly origin: number;
  /** The changes since that reading; null: none touched the table, and row and column are right now. */
  readonly since: ChangeDesc | null;
}

/**
 * Why a cell is not followed any more: its text was changed or it was deleted, its whole table
 * was deleted, or it cannot be told which cell it is.
 */
export type CellLost = 'changed' | 'gone' | 'stale';

export function cellPlace(begin: number, source: string, at: Place): CellPlace {
  return { row: at.row, column: at.column, begin, end: begin + source.length, source, origin: begin, since: null };
}

/** The text of the cell at a place; '' for a missing cell of a short row; null when the place is not in the table. */
export function textAt(t: Tabular, row: number, column: number): string | null {
  if (row < 0 || row >= t.rows.length || column < 0 || column >= t.columns.length) return null;
  const found = cellAt(t, row, column);
  return found ? found.cell.text : '';
}

/** Where the cell is after `changes`, which led to `doc`. A table that cannot be read now (`since` is set) is read again at the next change. */
export function followCell(place: CellPlace, changes: ChangeDesc, doc: Text): CellPlace | CellLost {
  const begin = changes.mapPos(place.begin, 1);
  const end = changes.mapPos(place.end, -1);
  if (end <= begin) return 'gone';
  if (place.since === null && changes.touchesRange(place.begin, place.end) === false) return { ...place, begin, end, origin: begin };
  const since = place.since ? place.since.composeDesc(changes) : changes;
  const old = read(place.source);
  const now = read(doc.sliceString(begin, Math.min(doc.length, end + RETYPED_END)));
  if (!old || !now) return { ...place, begin, end, since };
  const found = find(old, now, (offset, assoc) => since.mapPos(place.origin + offset, assoc) - begin, place);
  return typeof found === 'string' ? found : cellPlace(begin, now.source, found);
}

/** How far after a table's old end its `\end{..}` is looked for, when someone takes it away and writes it again. */
const RETYPED_END = 40;

interface Read {
  source: string;
  table: Tabular;
}

function read(text: string): Read | null {
  const t = parseTabular(text, 0);
  if ('reason' in t || t.from !== 0 || !GRID_ENVIRONMENTS.has(t.environment)) return null;
  return { source: text.slice(0, t.to), table: t };
}

/** Where an offset of the old source is in the new one. */
type Mapped = (offset: number, assoc: -1 | 1) => number;
interface Found extends Place {
  cell: TabularCell;
}

function find(old: Read, now: Read, map: Mapped, at: Place): Place | CellLost {
  const oldRow = old.table.rows[at.row];
  if (!oldRow) return 'stale';
  const here = cellAt(old.table, at.row, at.column);
  const sameColumns = old.table.columns.length === now.table.columns.length;

  const untouched = untouchedRow(old, now, map, oldRow);
  if (untouched >= 0 && (here || sameColumns)) {
    const row = now.table.rows[untouched] as TabularRow;
    return { row: untouched, column: here ? startOf(row, here.index) : at.column };
  }

  // The rows where the row's other texts are now: the cell must be in that one.
  const texts = cellsByFrom(now.table);
  const exact = (c: TabularCell): Found | null => {
    const found = texts.get(map(c.from, 1));
    return found && found.cell.to === map(c.to, -1) && found.cell.text === c.text ? found : null;
  };
  const rows = new Set<number>();
  oldRow.cells.forEach((c, i) => {
    const found = i === here?.index || c.text === '' ? null : exact(c);
    if (found) rows.add(found.row);
  });

  if (!here) {
    // A missing cell of a short row: still missing (or put in and left empty) in that row.
    const [row] = rows;
    if (rows.size !== 1 || row === undefined || !sameColumns) return 'stale';
    return textAt(now.table, row, at.column) === '' ? { row, column: at.column } : 'changed';
  }
  if (here.cell.text !== '') {
    const found = exact(here.cell);
    if (!found) return 'changed';
    // With no other text in the row, the row's end must not have gone to a later row.
    const sameRow = rows.size > 0 ? rows.size === 1 && rows.has(found.row) : (now.table.rows[found.row] as TabularRow).to >= map(oldRow.to, -1);
    return sameRow ? { row: found.row, column: found.column } : 'stale';
  }
  const found = emptyCell(old, now, map, oldRow, here.index, rows);
  if (!found || (rows.size > 0 && !(rows.size === 1 && rows.has(found.row)))) return 'stale';
  return found.cell.text === '' ? { row: found.row, column: found.column } : 'changed';
}

/** The row holding the same characters, untouched; -1 when there is none. */
function untouchedRow(old: Read, now: Read, map: Mapped, row: TabularRow): number {
  const from = map(row.from, 1);
  const to = map(row.to, -1);
  if (now.source.slice(from, to) !== old.source.slice(row.from, row.to)) return -1;
  return now.table.rows.findIndex((r) => r.from === from && r.to === to);
}

/** An empty cell, by the separators before and after it. */
function emptyCell(old: Read, now: Read, map: Mapped, row: TabularRow, index: number, rows: ReadonlySet<number>): Found | null {
  const cell = row.cells[index] as TabularCell;
  const prev = row.cells[index - 1];
  if (cell.multicolumn) return null;
  const separator = prev ? separatorAfter(old.source, prev) : -1;
  const ender = separatorAfter(old.source, cell);
  const kept = (at: number): number | null => (map(at, 1) + 1 === map(at + 1, -1) ? map(at, 1) : null);
  const start = prev ? kept(separator) : null;
  const stop = kept(ender);
  // The first cell of a row has no separator before it; another cell whose own was deleted may be gone with it.
  if (prev && start === null) return null;
  let before: Found | null = null;
  let after: Found | null = null;
  now.table.rows.forEach((r, ri) => {
    let column = 0;
    r.cells.forEach((c, ci) => {
      const p = r.cells[ci - 1];
      if (start !== null && p && separatorAfter(now.source, p) === start) before = { row: ri, column, cell: c };
      if (stop !== null && separatorAfter(now.source, c) === stop) after = { row: ri, column, cell: c };
      column += c.colSpan;
    });
  });
  const left = before as Found | null;
  const right = after as Found | null;
  if (!left || !right) {
    if (!prev && right) {
      // One cell in the row, and a separator put in just there: before or after it, nobody knows.
      const put = map(cell.from, -1) !== map(cell.from, 1);
      return put && row.cells.length === 1 && right.column > 0 ? null : right;
    }
    return left ?? right;
  }
  if (left.cell === right.cell) return left;
  // Separators were put in between its own two: the cell is on the side of them where it was.
  if (left.row !== right.row) {
    if (rows.has(left.row) === rows.has(right.row)) return null;
    return rows.has(left.row) ? left : right;
  }
  const at = map(cell.from, 1);
  if (map(cell.from, -1) === at) {
    if (at <= separatorAfter(now.source, left.cell)) return left;
    return at > separatorBefore(now, right) ? right : null;
  }
  return separator + 1 < cell.from ? left : null;
}

/** The offset of the `&` before a cell that is not its row's first. */
function separatorBefore(r: Read, found: Found): number {
  const cells = (r.table.rows[found.row] as TabularRow).cells;
  const prev = cells[cells.indexOf(found.cell) - 1];
  return prev ? separatorAfter(r.source, prev) : -1;
}

/** The offset of what ends a cell: its `&`, its row's `\\`, or the table's `\end`. */
function separatorAfter(s: string, cell: TabularCell): number {
  const p = skipBlank(s, cell.to);
  return cell.multicolumn && s[p] === '}' ? skipBlank(s, p + 1) : p;
}

/** White space and comments skipped. */
function skipBlank(s: string, from: number): number {
  let p = from;
  for (;;) {
    while (p < s.length && /\s/.test(s[p] as string)) p++;
    if (s[p] !== '%') return p;
    while (p < s.length && s[p] !== '\n') p++;
  }
}

function startOf(row: TabularRow, index: number): number {
  return rowWidth({ ...row, cells: row.cells.slice(0, index) });
}

/** The cells with a text, by where it starts. */
function cellsByFrom(t: Tabular): Map<number, Found> {
  const out = new Map<number, Found>();
  t.rows.forEach((r, row) => {
    let column = 0;
    for (const cell of r.cells) {
      if (cell.text !== '') out.set(cell.from, { row, column, cell });
      column += cell.colSpan;
    }
  });
  return out;
}
