import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { cellPlace, followCell, type CellLost, type CellPlace } from './cell-place';
import type { KeptReason } from './texts';

/*
 * The cells whose editor is open, outside the grids that show them: a grid is drawn again, scrolled
 * away, taken for another table or removed at any moment, and what was typed must not go with it.
 * Every document change moves the cells (cell-place.ts). A cell that cannot be written any more
 * (changed, deleted, read-only) keeps its text here until the person closes it (kept-cells.ts).
 */

export interface OpenCell {
  readonly id: number;
  /** null: the cell is lost, for the reason in `why`. */
  readonly place: CellPlace | null;
  /** The cell's text when its editor opened, and what its editor holds now. */
  readonly original: string;
  readonly text: string;
  /** Why the text is not saved, once that is known. */
  readonly why: KeptReason | null;
  /** No grid shows its editor: the text is shown in the panel under the document. */
  readonly kept: boolean;
}

/** A cell's editor opened (the positions are those of the text now). */
export const openCell = StateEffect.define<{ id: number; begin: number; source: string; row: number; column: number; original: string; text: string }>();
/** What its editor holds now. */
export const typeInCell = StateEffect.define<{ id: number; text: string }>();
/** Why the text is not saved, and whether a grid shows its editor. */
export const keepCell = StateEffect.define<{ id: number; why: KeptReason | null; kept: boolean }>();
/** Saved, cancelled or closed: nothing is kept. */
export const closeCell = StateEffect.define<number>();

/** The text is not the cell's own. */
export const isTyped = (cell: OpenCell): boolean => cell.text.trim() !== cell.original.trim();

const lost = (cell: OpenCell, why: CellLost | 'readOnly'): OpenCell => ({ ...cell, place: null, why, kept: isTyped(cell) });

export const openCells = StateField.define<readonly OpenCell[]>({
  create: () => [],
  update(value, tr) {
    let cells = value;
    for (const e of tr.effects) {
      if (e.is(closeCell)) cells = cells.filter((c) => c.id !== e.value);
      else if (e.is(typeInCell)) cells = cells.map((c) => (c.id === e.value.id ? { ...c, text: e.value.text, why: c.place ? null : c.why } : c));
      else if (e.is(keepCell)) cells = cells.map((c) => (c.id === e.value.id ? { ...c, why: e.value.why, kept: e.value.kept } : c));
    }
    if (tr.docChanged) {
      cells = cells.map((c) => {
        if (!c.place) return c;
        const place = followCell(c.place, tr.changes.desc, tr.newDoc);
        return typeof place === 'string' ? lost(c, place) : { ...c, place };
      });
    }
    if (tr.state.readOnly) cells = cells.map((c) => (c.place ? lost(c, 'readOnly') : c));
    for (const e of tr.effects) {
      if (!e.is(openCell)) continue;
      const { id, begin, source, row, column, original, text } = e.value;
      cells = [...cells, { id, place: cellPlace(begin, source, { row, column }), original, text, why: null, kept: false }];
    }
    return cells.length === 0 && value.length === 0 ? value : cells;
  },
});

export function openCellOf(state: EditorState, id: number): OpenCell | undefined {
  return state.field(openCells, false)?.find((c) => c.id === id);
}

/** Where the cell is now; null when it is lost or its table cannot be read now. */
export function placeNow(cell: OpenCell | undefined): CellPlace | null {
  return cell?.place && cell.place.since === null ? cell.place : null;
}

/** The editors drawing themselves now (set by kept-cells.ts): nothing can be changed, and a `blur` is not the person's. */
export const beingDrawn = new WeakSet<EditorView>();
