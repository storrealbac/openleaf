import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { cellPlace, followCell, type CellLost, type CellPlace } from './cell-place';
import type { KeptReason } from './texts';

export interface OpenCell {
  readonly id: number;
  readonly place: CellPlace | null;
  readonly original: string;
  readonly text: string;
  readonly why: KeptReason | null;
  readonly kept: boolean;
}

export const openCell = StateEffect.define<{ id: number; begin: number; source: string; row: number; column: number; original: string; text: string }>();
export const typeInCell = StateEffect.define<{ id: number; text: string }>();
export const keepCell = StateEffect.define<{ id: number; why: KeptReason | null; kept: boolean }>();
export const closeCell = StateEffect.define<number>();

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

export function placeNow(cell: OpenCell | undefined): CellPlace | null {
  return cell?.place && cell.place.since === null ? cell.place : null;
}

export const beingDrawn = new WeakSet<EditorView>();
