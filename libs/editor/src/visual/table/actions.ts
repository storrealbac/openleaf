import { ChangeSet } from '@codemirror/state';
import { editTabular, parseTabular, type SourceChange, type Tabular, type TabularEdit } from '@core/domain';
import { cellAt, rowWidth } from './model';
import type { CellRefusal, TableAction, TableRefusal, VisualTableTexts } from './texts';

/*
 * The table editor's changes, as edits of parseTabular's model (packages/domain/src/tabular.ts).
 * Every change of a table's source goes through editTabular, on the table read from that very
 * source; an action of several edits (rows of a selection, borders on four sides) reads the
 * table again after each one, and the changes are joined into one set: one transaction, one
 * undo step. An action whose edits are null anywhere is not made at all.
 */

/** A rectangle of the grid, by row and logical column, inclusive; merged cells always whole. */
export interface Rect { r0: number; r1: number; c0: number; c1: number }
export interface Place { row: number; column: number }

/** The changes of `edits`, made one after another, as changes of `source` (the smallest ones); null when one is refused. */
export function editsInOrder(source: string, edits: readonly TabularEdit[]): SourceChange[] | null {
  let text = source;
  let set = ChangeSet.empty(source.length);
  for (const edit of edits) {
    // Read again from the text as it is now: offsets of an earlier read are stale.
    const t = parseTabular(text, 0);
    if ('reason' in t) return null;
    const changes = editTabular(text, t, edit);
    if (changes === null) return null;
    if (changes.length === 0) continue;
    set = set.compose(ChangeSet.of(changes, text.length));
    text = apply(text, changes);
  }
  const out: SourceChange[] = [];
  set.iterChanges((fromA, toA, _fromB, _toB, inserted) => out.push({ from: fromA, to: toA, insert: inserted.toString() }));
  return out;
}

export function apply(s: string, changes: readonly SourceChange[]): string {
  let out = '';
  let p = 0;
  for (const c of changes) {
    out += s.slice(p, c.from) + c.insert;
    p = c.to;
  }
  return out + s.slice(p);
}

// ---------------------------------------------------------------------------------------------
// The selection

/** The rectangle between two places, widened until no merged cell is cut. */
export function rectOf(t: Tabular, a: Place, b: Place): Rect {
  const rows = t.rows.length;
  const cols = t.columns.length;
  const clampR = (r: number) => Math.max(0, Math.min(rows - 1, r));
  const clampC = (c: number) => Math.max(0, Math.min(cols - 1, c));
  const rect = { r0: clampR(Math.min(a.row, b.row)), r1: clampR(Math.max(a.row, b.row)), c0: clampC(Math.min(a.column, b.column)), c1: clampC(Math.max(a.column, b.column)) };
  for (let changed = true; changed; ) {
    changed = false;
    for (let r = rect.r0; r <= rect.r1; r++) {
      for (const edge of [rect.c0, rect.c1]) {
        const found = cellAt(t, r, edge);
        if (!found) continue;
        const end = found.start + found.cell.colSpan - 1;
        if (found.start < rect.c0) {
          rect.c0 = found.start;
          changed = true;
        }
        if (end > rect.c1) {
          rect.c1 = end;
          changed = true;
        }
      }
    }
  }
  return rect;
}

// ---------------------------------------------------------------------------------------------
// The toolbar's actions

export type Planned =
  | { ok: true; changes: SourceChange[]; announce: string; focus: Place }
  | { ok: false; refusal: TableRefusal };

const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** Some row has a `\multicolumn` of more than one column over column c. */
function mergedOver(t: Tabular, c: number): boolean {
  return t.rows.some((_, r) => {
    const found = cellAt(t, r, c);
    return found !== null && found.cell.colSpan > 1;
  });
}

function mergedAcross(t: Tabular, at: number): boolean {
  if (at <= 0 || at >= t.columns.length) return false;
  return t.rows.some((_, r) => {
    const found = cellAt(t, r, at);
    return found !== null && found.start < at;
  });
}

function bordersEdits(rect: Rect, on: boolean): TabularEdit[] {
  const edits: TabularEdit[] = [];
  for (const column of range(rect.c0, rect.c1)) {
    edits.push({ kind: 'set-column-border', column, side: 'left', on }, { kind: 'set-column-border', column, side: 'right', on });
  }
  for (const row of range(rect.r0, rect.r1)) {
    edits.push({ kind: 'set-row-border', row, side: 'top', on }, { kind: 'set-row-border', row, side: 'bottom', on });
  }
  return edits;
}

/** The edits an action makes for a selection, where to put the focus after, and what is announced; or why it cannot. */
export function planAction(source: string, t: Tabular, rect: Rect, focus: Place, action: TableAction, texts: VisualTableTexts): Planned {
  const R = t.rows.length;
  const C = t.columns.length;
  const run = (edits: TabularEdit[], announce: string, next: Place, refusal: TableRefusal = 'cannot'): Planned => {
    const changes = editsInOrder(source, edits);
    if (changes === null) return { ok: false, refusal };
    return { ok: true, changes, announce, focus: next };
  };
  switch (action) {
    case 'rowAbove':
      return run([{ kind: 'insert-row', at: rect.r0 }], texts.rowAdded(rect.r0 + 1), { row: rect.r0, column: rect.c0 });
    case 'rowBelow':
      return run([{ kind: 'insert-row', at: rect.r1 + 1 }], texts.rowAdded(rect.r1 + 2), { row: rect.r1 + 1, column: rect.c0 });
    case 'columnLeft':
      if (mergedAcross(t, rect.c0)) return { ok: false, refusal: 'mergedInTheWay' };
      return run([{ kind: 'insert-column', at: rect.c0 }], texts.columnAdded(rect.c0 + 1), { row: rect.r0, column: rect.c0 }, 'mergedInTheWay');
    case 'columnRight':
      if (mergedAcross(t, rect.c1 + 1)) return { ok: false, refusal: 'mergedInTheWay' };
      return run([{ kind: 'insert-column', at: rect.c1 + 1 }], texts.columnAdded(rect.c1 + 2), { row: rect.r0, column: rect.c1 + 1 }, 'mergedInTheWay');
    case 'deleteRow': {
      if (rect.r1 - rect.r0 + 1 >= R) return { ok: false, refusal: 'onlyRow' };
      const edits: TabularEdit[] = range(rect.r0, rect.r1).reverse().map((at) => ({ kind: 'delete-row', at }));
      const said = rect.r0 === rect.r1 ? texts.rowDeleted(rect.r0 + 1) : texts.rowsDeleted(rect.r0 + 1, rect.r1 + 1);
      return run(edits, said, { row: Math.min(rect.r0, R - (rect.r1 - rect.r0 + 1) - 1), column: rect.c0 });
    }
    case 'deleteColumn': {
      if (rect.c1 - rect.c0 + 1 >= C) return { ok: false, refusal: 'onlyColumn' };
      if (range(rect.c0, rect.c1).some((c) => mergedOver(t, c))) return { ok: false, refusal: 'mergedInTheWay' };
      const edits: TabularEdit[] = range(rect.c0, rect.c1).reverse().map((at) => ({ kind: 'delete-column', at }));
      const said = rect.c0 === rect.c1 ? texts.columnDeleted(rect.c0 + 1) : texts.columnsDeleted(rect.c0 + 1, rect.c1 + 1);
      return run(edits, said, { row: rect.r0, column: Math.min(rect.c0, C - (rect.c1 - rect.c0 + 1) - 1) });
    }
    case 'alignLeft':
    case 'alignCenter':
    case 'alignRight': {
      const align = action === 'alignLeft' ? 'l' : action === 'alignCenter' ? 'c' : 'r';
      if (range(rect.c0, rect.c1).some((c) => t.columns[c]?.align === 'p')) return { ok: false, refusal: 'widthColumn' };
      return run(range(rect.c0, rect.c1).map((column) => ({ kind: 'set-align', column, align })), texts.aligned, focus, 'widthColumn');
    }
    case 'bordersOn':
    case 'bordersOff': {
      const on = action === 'bordersOn';
      const planned = run(bordersEdits(rect, on), on ? texts.bordersOn : texts.bordersOff, focus);
      if (planned.ok && planned.changes.length === 0) return { ok: false, refusal: on ? 'alreadyOn' : 'alreadyOff' };
      return planned;
    }
    case 'merge': {
      if (rect.r0 !== rect.r1) return { ok: false, refusal: 'oneRowToMerge' };
      const first = cellAt(t, rect.r0, rect.c0);
      if (!first || first.cell.colSpan - 1 + rect.c0 >= rect.c1) return { ok: false, refusal: 'twoCellsToMerge' };
      const row = t.rows[rect.r0];
      if (!row || rowWidth(row) <= rect.c1) return { ok: false, refusal: 'cannot' };
      return run([{ kind: 'merge-cells', row: rect.r0, from: rect.c0, to: rect.c1 }], texts.merged, { row: rect.r0, column: rect.c0 });
    }
    case 'split': {
      const found = cellAt(t, focus.row, focus.column);
      if (!found || found.cell.multicolumn === null) return { ok: false, refusal: 'notMerged' };
      return run([{ kind: 'unmerge-cell', row: focus.row, column: found.start }], texts.split, { row: focus.row, column: found.start });
    }
    case 'source':
      return { ok: true, changes: [], announce: '', focus };
  }
  return { ok: false, refusal: 'cannot' };
}

/** Why `text` is not taken as a cell's new text. */
export function cellRefusal(text: string): CellRefusal {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] === '\\' && depth === 0) return 'rowEnd';
      i++;
    } else if (c === '%') {
      // A comment hides the rest of its line, braces included.
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return 'braces';
    else if (c === '&' && depth === 0) return 'ampersand';
  }
  return depth !== 0 ? 'braces' : 'shape';
}
