import type { TabularUnsupported } from '@core/domain';

/** Why a table is left as source: parseTabular's reasons, and a table sharing its first or last line with other text. */
export type TableReason = Exclude<TabularUnsupported['reason'], 'not-a-table'> | 'inline';

/** The toolbar's actions (actions.ts). */
export type TableAction =
  | 'rowAbove' | 'rowBelow' | 'columnLeft' | 'columnRight' | 'deleteRow' | 'deleteColumn'
  | 'alignLeft' | 'alignCenter' | 'alignRight' | 'bordersOn' | 'bordersOff' | 'merge' | 'split' | 'source';

/** Why an action cannot be made now (its button is disabled with this as its description). */
export type TableRefusal =
  | 'onlyRow' | 'onlyColumn' | 'mergedInTheWay' | 'widthColumn' | 'alreadyOn' | 'alreadyOff'
  | 'oneRowToMerge' | 'twoCellsToMerge' | 'notMerged' | 'cannot';

/** Why a cell's new text is not saved. */
export type CellRefusal = 'braces' | 'ampersand' | 'rowEnd' | 'shape' | 'stale';

/** Why a cell's text is kept outside its cell: refused, or the cell changed, its table went, or the file became read-only. */
export type KeptReason = CellRefusal | 'changed' | 'gone' | 'readOnly';

/** What the table editor says, in the UI language (the `visualTable` block of the editor catalog). */
export interface VisualTableTexts {
  /** The grid's name: "Table, 3 rows by 2 columns". */
  table(rows: number, columns: number): string;
  /** The toolbar's name. */
  toolbar: string;
  /** Each action's short visible text, and what it does (its tooltip). */
  action(action: TableAction): string;
  actionHint(action: TableAction): string;
  refusal(refusal: TableRefusal): string;
  /** The quiet line above a table left as source. */
  reason(reason: TableReason): string;
  /** The cell editor's name: "Cell, row 2, column 3". */
  cellEditor(row: number, column: number): string;
  /** Under the cell editor when its text is not saved. */
  cellRefusal(refusal: CellRefusal): string;
  /** Announced through the editor's live region once a change is made. */
  rowAdded(row: number): string;
  rowDeleted(row: number): string;
  rowsDeleted(from: number, to: number): string;
  columnAdded(column: number): string;
  columnDeleted(column: number): string;
  columnsDeleted(from: number, to: number): string;
  aligned: string;
  bordersOn: string;
  bordersOff: string;
  merged: string;
  split: string;
  cellsCleared: string;
  /** Said when a collaborator changed the cell this user was editing (the editor closes). */
  cellChangedByOther: string;
  /** The panel under the document with the texts that are not saved in their cells. */
  kept: {
    /** Its name, and the name of the field that shows a text. */
    label: string;
    text: string;
    reason(reason: KeptReason): string;
    /** Announced when a text comes to the panel: the reason, and where the text is. */
    said(reason: string): string;
    copy: string;
    copied: string;
    /** Announced when the clipboard refused: the text is selected. */
    copyFailed: string;
    close: string;
  };
}

const ACTIONS: Readonly<Record<TableAction, [string, string]>> = {
  rowAbove: ['Row above', 'Add a row above'],
  rowBelow: ['Row below', 'Add a row below'],
  columnLeft: ['Column left', 'Add a column on the left'],
  columnRight: ['Column right', 'Add a column on the right'],
  deleteRow: ['Delete row', 'Delete the selected rows'],
  deleteColumn: ['Delete column', 'Delete the selected columns'],
  alignLeft: ['Left', 'Align the selected columns left'],
  alignCenter: ['Center', 'Center the selected columns'],
  alignRight: ['Right', 'Align the selected columns right'],
  bordersOn: ['Borders', 'Draw borders around and between the selected rows and columns'],
  bordersOff: ['No borders', 'Remove the borders around and between the selected rows and columns'],
  merge: ['Merge', 'Merge the selected cells of one row'],
  split: ['Split', 'Split the merged cell'],
  source: ['Edit source', 'Show the table’s LaTeX source, with the cursor in the selected cell'],
};

const REFUSALS: Readonly<Record<TableRefusal, string>> = {
  onlyRow: 'A table keeps at least one row',
  onlyColumn: 'A table keeps at least one column',
  mergedInTheWay: 'A merged cell is in the way: split it first',
  widthColumn: 'A column with a set width (p, m, b or X) keeps its alignment in the source',
  alreadyOn: 'These borders are already drawn',
  alreadyOff: 'There are no borders here to remove',
  oneRowToMerge: 'Select cells of one row to merge them',
  twoCellsToMerge: 'Select two or more cells of one row to merge them',
  notMerged: 'Select a merged cell to split it',
  cannot: 'This change cannot be made in this table’s source',
};

const REASONS: Readonly<Record<TableReason, string>> = {
  nested: 'This table holds another table, so it is shown as source.',
  multirow: 'This table uses \\multirow, so it is shown as source.',
  'unknown-column': 'This table has a column type the table editor does not know, so it is shown as source.',
  unbalanced: 'This table’s braces, cells or \\end do not match, so it is shown as source.',
  verbatim: 'This table holds verbatim text, so it is shown as source.',
  'too-large': 'This table is too large to edit as a grid, so it is shown as source.',
  inline: 'This table shares a line with other text, so it is shown as source.',
};

const CELL_REFUSALS: Readonly<Record<CellRefusal, string>> = {
  braces: 'Not saved: the braces { } do not balance.',
  ampersand: 'Not saved: & would start a new cell. Write \\& for the character.',
  rowEnd: 'Not saved: \\\\ would end the row.',
  shape: 'Not saved: this text would change the table’s shape.',
  stale: 'Not saved: the table changed meanwhile. Try again.',
};

const CHANGED_BY_OTHER = 'Someone else changed this cell: your edit was closed.';
const KEPT_GONE = 'Not saved: the table is gone or can no longer be read.';
const KEPT_READ_ONLY = 'Not saved: this file can no longer be edited here.';

/** English, for an editor given no table texts (tests of single modules). */
export const ENGLISH_TABLE_TEXTS: VisualTableTexts = {
  table: (rows, columns) => `Table, ${rows} by ${columns}`,
  toolbar: 'Table',
  action: (a) => ACTIONS[a][0],
  actionHint: (a) => ACTIONS[a][1],
  refusal: (r) => REFUSALS[r],
  reason: (r) => REASONS[r],
  cellEditor: (row, column) => `Cell, row ${row}, column ${column}`,
  cellRefusal: (r) => CELL_REFUSALS[r],
  rowAdded: (row) => `Row ${row} added`,
  rowDeleted: (row) => `Row ${row} deleted`,
  rowsDeleted: (from, to) => `Rows ${from} to ${to} deleted`,
  columnAdded: (column) => `Column ${column} added`,
  columnDeleted: (column) => `Column ${column} deleted`,
  columnsDeleted: (from, to) => `Columns ${from} to ${to} deleted`,
  aligned: 'Alignment changed',
  bordersOn: 'Borders drawn',
  bordersOff: 'Borders removed',
  merged: 'Cells merged',
  split: 'Cell split',
  cellsCleared: 'Cells cleared',
  cellChangedByOther: CHANGED_BY_OTHER,
  kept: {
    label: 'Text not saved in the table',
    text: 'Your text',
    reason: (r) => (r === 'changed' ? CHANGED_BY_OTHER : r === 'gone' ? KEPT_GONE : r === 'readOnly' ? KEPT_READ_ONLY : CELL_REFUSALS[r]),
    said: (reason) => `${reason} Your text is below the document.`,
    copy: 'Copy',
    copied: 'Copied',
    copyFailed: 'Copy failed. The text is selected: copy it with the keyboard.',
    close: 'Close',
  },
};

export const TABLE_ACTIONS: readonly TableAction[] = Object.keys(ACTIONS) as TableAction[];
export const TABLE_REFUSALS: readonly TableRefusal[] = Object.keys(REFUSALS) as TableRefusal[];
export const TABLE_REASONS: readonly TableReason[] = Object.keys(REASONS) as TableReason[];
export const CELL_REFUSAL_KINDS: readonly CellRefusal[] = Object.keys(CELL_REFUSALS) as CellRefusal[];

/** The keys of the `visualTable` catalog block that hold no variable, by action, refusal and reason (LatexEditor.tsx reads them). */
export const TABLE_ACTION_KEYS: Readonly<Record<TableAction, string>> = {
  rowAbove: 'rowAbove', rowBelow: 'rowBelow', columnLeft: 'columnLeft', columnRight: 'columnRight', deleteRow: 'deleteRow', deleteColumn: 'deleteColumn',
  alignLeft: 'alignLeft', alignCenter: 'alignCenter', alignRight: 'alignRight', bordersOn: 'bordersOn', bordersOff: 'bordersOff', merge: 'merge', split: 'split', source: 'source',
};
export const TABLE_REASON_KEYS: Readonly<Record<TableReason, string>> = {
  nested: 'nested', multirow: 'multirow', 'unknown-column': 'unknownColumn', unbalanced: 'unbalanced', verbatim: 'verbatim', 'too-large': 'tooLarge', inline: 'inline',
};

/** A translate function as LatexEditor's: a key of the editor catalog and its variables. */
export type TableTranslate = (key: string, vars?: Record<string, number | string>) => string;

/** The texts from the editor catalog's `visualTable` block. */
export function tableTextsFrom(t: TableTranslate): VisualTableTexts {
  const k = (key: string) => `visualTable.${key}`;
  return {
    table: (rows, columns) => t(k('table'), { rows, columns }),
    toolbar: t(k('toolbar')),
    action: (a) => t(k(`actions.${TABLE_ACTION_KEYS[a]}`)),
    actionHint: (a) => t(k(`hints.${TABLE_ACTION_KEYS[a]}`)),
    refusal: (r) => t(k(`refusals.${r}`)),
    reason: (r) => t(k(`reasons.${TABLE_REASON_KEYS[r]}`)),
    cellEditor: (row, column) => t(k('cellEditor'), { row, column }),
    cellRefusal: (r) => t(k(`cellRefusals.${r}`)),
    rowAdded: (row) => t(k('rowAdded'), { row }),
    rowDeleted: (row) => t(k('rowDeleted'), { row }),
    rowsDeleted: (from, to) => t(k('rowsDeleted'), { from, to }),
    columnAdded: (column) => t(k('columnAdded'), { column }),
    columnDeleted: (column) => t(k('columnDeleted'), { column }),
    columnsDeleted: (from, to) => t(k('columnsDeleted'), { from, to }),
    aligned: t(k('aligned')),
    bordersOn: t(k('bordersOn')),
    bordersOff: t(k('bordersOff')),
    merged: t(k('merged')),
    split: t(k('split')),
    cellsCleared: t(k('cellsCleared')),
    cellChangedByOther: t(k('cellChangedByOther')),
    kept: {
      label: t(k('kept.label')),
      text: t(k('kept.text')),
      reason: (r) => t(k(r === 'changed' ? 'cellChangedByOther' : r === 'gone' || r === 'readOnly' ? `kept.${r}` : `cellRefusals.${r}`)),
      said: (reason) => t(k('kept.said'), { reason }),
      copy: t(k('kept.copy')),
      copied: t(k('kept.copied')),
      copyFailed: t(k('kept.copyFailed')),
      close: t(k('kept.close')),
    },
  };
}

/** Every text once, with sample values: tells when the language changed (LatexEditor's texts key). */
export function tableTextsSample(texts: VisualTableTexts): string[] {
  return [
    texts.table(2, 3),
    texts.toolbar,
    ...TABLE_ACTIONS.flatMap((a) => [texts.action(a), texts.actionHint(a)]),
    ...TABLE_REFUSALS.map((r) => texts.refusal(r)),
    ...TABLE_REASONS.map((r) => texts.reason(r)),
    texts.cellEditor(2, 3),
    ...CELL_REFUSAL_KINDS.map((r) => texts.cellRefusal(r)),
    texts.rowAdded(2),
    texts.rowDeleted(2),
    texts.rowsDeleted(2, 3),
    texts.columnAdded(2),
    texts.columnDeleted(2),
    texts.columnsDeleted(2, 3),
    texts.aligned,
    texts.bordersOn,
    texts.bordersOff,
    texts.merged,
    texts.split,
    texts.cellsCleared,
    texts.cellChangedByOther,
    ...[texts.kept.label, texts.kept.text, texts.kept.reason('gone'), texts.kept.reason('readOnly'), texts.kept.said('')],
    ...[texts.kept.copy, texts.kept.copied, texts.kept.copyFailed, texts.kept.close],
  ];
}
