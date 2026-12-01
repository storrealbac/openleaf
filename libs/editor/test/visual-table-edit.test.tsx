import { undo } from '@codemirror/commands';
import { Annotation, Transaction } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editTabular, parseTabular, type SourceChange, type TabularEdit } from '@core/domain';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { gridsIn, TABLE_USER_EVENT, type Grid } from '../src/visual/table/grid';
import type { TableAction } from '../src/visual/table/texts';
import { frames, mount } from './mount';
import { at, cursor, recordingBinding } from './visual-helpers';

/*
 * Editing a table in the visual mode (M4h Part 2, Task 7): the cell editor, moving and
 * selecting in the grid, the toolbar's actions with literal documents before and after, one
 * undo step each, the user's edit for a tracking binding, read-only, a collaborator's edit
 * while this user is in the grid, and what becomes of the text typed in an open cell whose grid is
 * drawn again, goes or is taken for another table. The rules are at the top of src/visual/table/grid.ts.
 * Written without being run (see the task's report): the organizer runs them.
 */

const R = String.raw;
const lines = (...l: string[]): string => l.join('\n');
const T1 = lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`);
const T2 = lines(R`\begin{tabular}{|l|c|}`, R`\hline`, R`a & b \\`, R`\hline`, R`c & d \\`, R`\hline`, R`\end{tabular}`);
const T3 = lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R`e & f \\`, R`\end{tabular}`);
const MERGED = lines(R`\begin{tabular}{lc}`, R`\multicolumn{2}{l}{a b} \\`, R`c & d \\`, R`\end{tabular}`);
const MC = lines(R`\begin{tabular}{lll}`, R`\multicolumn{2}{c}{ab} & c \\`, R`x & y & z \\`, R`\end{tabular}`);
const doc = (table: string): string => `Before.\n${table}\nAfter.`;

async function visual(text: string, props: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ initialText: text, mode: 'visual', ...props }, { height: 500 });
  await cursor(m.view, m.view.state.doc.length);
  await frames();
  return m;
}

function gridOf(view: EditorView): Grid {
  const g = gridsIn(view)[0];
  if (!g) throw new Error('no grid drawn');
  return g;
}
const cellOf = (view: EditorView, row: number, col: number) => view.contentDOM.querySelector<HTMLTableCellElement>(`.cm-ol-tableGrid [data-row="${row}"][data-col="${col}"]`);
const cellAt = (view: EditorView, row: number, col: number): HTMLTableCellElement => {
  const td = cellOf(view, row, col);
  if (!td) throw new Error(`no cell ${row}:${col}`);
  return td;
};
const buttonOf = (view: EditorView, action: TableAction): HTMLButtonElement => {
  const b = view.contentDOM.querySelector<HTMLButtonElement>(`.cm-ol-tableButton[data-action="${action}"]`);
  if (!b) throw new Error(`no button ${action}`);
  return b;
};
const inputOf = (view: EditorView) => view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-ol-tableInput');
const inputAt = (view: EditorView): HTMLTextAreaElement => {
  const i = inputOf(view);
  if (!i) throw new Error('no cell editor');
  return i;
};
const announced = (view: EditorView) => view.dom.querySelector('.cm-announced')?.textContent ?? '';
const selectedCells = (view: EditorView) => [...view.contentDOM.querySelectorAll('.cm-ol-tableGrid [aria-selected="true"]')].map((td) => `${(td as HTMLElement).dataset['row']}:${(td as HTMLElement).dataset['col']}`);
/** A collaborator's change: no user event, out of this user's history. */
const peer = (view: EditorView, from: number, to: number, insert: string) => view.dispatch({ changes: { from, to, insert }, annotations: Transaction.addToHistory.of(false) });

describe('editing a cell', () => {
  it('a click opens an editor holding the cell’s source, labelled; Enter saves it as one change', async () => {
    const { view } = await visual(doc(T1));
    const head = view.state.selection.main.head;
    await userEvent.click(cellAt(view, 0, 1));
    const input = inputAt(view);
    expect(input.value).toBe('b');
    expect(input.getAttribute('aria-label')).toBe('Cell, row 1, column 2');
    expect(document.activeElement).toBe(input);
    await userEvent.fill(input, 'xyz');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`a & xyz \\`, R`c & d \\`, R`\end{tabular}`)));
    expect(inputOf(view)).toBeNull();
    expect(document.activeElement).toBe(cellOf(view, 0, 1));
    // The editor's own selection never moved into the table.
    expect(view.state.selection.main.head).toBe(head + 2);
    expect(cellOf(view, 0, 1)?.textContent).toBe('xyz');
    undo(view);
    expect(view.state.doc.toString()).toBe(doc(T1));
  });

  it('Escape cancels: nothing is written, the focus is on the cell', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 0, 0));
    await userEvent.fill(inputAt(view), 'zzz');
    await userEvent.keyboard('{Escape}');
    expect(view.state.doc.toString()).toBe(doc(T1));
    expect(inputOf(view)).toBeNull();
    expect(document.activeElement).toBe(cellOf(view, 0, 0));
    expect(cellOf(view, 0, 0)?.textContent).toBe('a');
  });

  it('leaving the editor saves it, and does not take the focus back', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 0, 0));
    await userEvent.fill(inputAt(view), 'q');
    view.focus();
    await frames();
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`q & b \\`, R`c & d \\`, R`\end{tabular}`)));
    expect(view.hasFocus).toBe(true);
  });

  it.each([
    ['x & y', 'Not saved: & would start a new cell. Write \\& for the character.'],
    ['{x', 'Not saved: the braces { } do not balance.'],
    ['x}', 'Not saved: the braces { } do not balance.'],
    [R`x \\ y`, 'Not saved: \\\\ would end the row.'],
    [R`x\end{tabular}`, 'Not saved: this text would change the table’s shape.'],
  ])('%s is not saved: the editor says why and keeps the focus', async (text, said) => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 0, 0));
    const input = inputAt(view);
    await userEvent.fill(input, text);
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(T1));
    expect(inputOf(view)).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const message = view.contentDOM.querySelector<HTMLElement>(`#${input.getAttribute('aria-describedby') ?? 'none'}`);
    expect(message?.textContent).toBe(said);
    expect(message?.hidden).toBe(false);
    await expect.poll(() => announced(view)).toBe(said);
    // Tab with the same text is refused the same way.
    await userEvent.keyboard('{Tab}');
    expect(view.state.doc.toString()).toBe(doc(T1));
    expect(document.activeElement).toBe(input);
  });

  it('an unchanged text writes nothing', async () => {
    const text = doc(T1);
    const b = recordingBinding(text);
    const { view } = await mount({ binding: b.extension, mode: 'visual' }, { height: 400 });
    await expect.poll(() => cellOf(view, 0, 0)).not.toBeNull();
    await userEvent.click(cellAt(view, 0, 0));
    await userEvent.keyboard('{Enter}');
    // Tab from an unchanged cell (not the last one: there Tab adds a row) moves without writing.
    await userEvent.click(cellAt(view, 1, 0));
    await userEvent.keyboard('{Tab}');
    expect(inputAt(view).value).toBe('d');
    await userEvent.keyboard('{Escape}');
    expect(view.state.doc.toString()).toBe(text);
    expect(b.changes).toHaveLength(0);
  });

  it('Tab saves and edits the next cell; Shift-Tab the previous one; each save one undo step', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 0, 0));
    await userEvent.fill(inputAt(view), 'A');
    await userEvent.keyboard('{Tab}');
    expect(inputAt(view).value).toBe('b');
    expect(inputAt(view).getAttribute('aria-label')).toBe('Cell, row 1, column 2');
    await userEvent.fill(inputAt(view), 'B');
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(inputAt(view).value).toBe('A');
    await userEvent.keyboard('{Escape}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`A & B \\`, R`c & d \\`, R`\end{tabular}`)));
    undo(view);
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`A & b \\`, R`c & d \\`, R`\end{tabular}`)));
    undo(view);
    expect(view.state.doc.toString()).toBe(doc(T1));
  });

  it('Tab in the last cell saves it and adds a row, one change; the new row’s first cell is edited', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 1, 1));
    await userEvent.fill(inputAt(view), 'D');
    await userEvent.keyboard('{Tab}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & D \\`, R` &  \\`, R`\end{tabular}`)));
    expect(inputAt(view).value).toBe('');
    expect(inputAt(view).getAttribute('aria-label')).toBe('Cell, row 3, column 1');
    await expect.poll(() => announced(view)).toBe('Row 3 added');
    await userEvent.keyboard('{Escape}');
    undo(view);
    expect(view.state.doc.toString()).toBe(doc(T1));
  });

  it('a character typed on a focused cell starts its editor with it; Enter and F2 open it as it is', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 0, column: 0 });
    await userEvent.keyboard('z');
    expect(inputAt(view).value).toBe('z');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`z & b \\`, R`c & d \\`, R`\end{tabular}`)));
    await userEvent.keyboard('{Enter}');
    expect(inputAt(view).value).toBe('z');
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('{F2}');
    expect(inputAt(view).value).toBe('z');
  });

  it('a short row’s missing cell can be filled: it gets the & it needs', async () => {
    const short = lines(R`\begin{tabular}{lll}`, R`a \\`, R`b & c & d \\`, R`\end{tabular}`);
    const { view } = await visual(doc(short));
    expect(cellOf(view, 0, 2)?.classList.contains('cm-ol-tableMissing')).toBe(true);
    await userEvent.click(cellAt(view, 0, 2));
    await userEvent.fill(inputAt(view), 'z');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lll}`, R`a & & z \\`, R`b & c & d \\`, R`\end{tabular}`)));
  });

  it('read-only: drawn and moved through, never edited', async () => {
    const { view } = await visual(doc(T1), { readOnly: true });
    await userEvent.click(cellAt(view, 0, 0));
    expect(inputOf(view)).toBeNull();
    expect(document.activeElement).toBe(cellOf(view, 0, 0));
    await userEvent.keyboard('z');
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Delete}');
    expect(inputOf(view)).toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(cellOf(view, 0, 1));
    expect(view.state.doc.toString()).toBe(doc(T1));
  });
});

describe('moving and selecting in the grid', () => {
  it('arrows move between cells; the editor’s cursor never moves into the table', async () => {
    const { view } = await visual(doc(T1));
    const head = view.state.selection.main.head;
    gridOf(view).select({ row: 0, column: 0 });
    const steps: [string, number, number][] = [
      ['{ArrowRight}', 0, 1],
      ['{ArrowDown}', 1, 1],
      ['{ArrowLeft}', 1, 0],
      ['{ArrowUp}', 0, 0],
      ['{ArrowUp}', 0, 0],
      ['{End}', 0, 1],
      ['{Home}', 0, 0],
    ];
    for (const [key, row, col] of steps) {
      await userEvent.keyboard(key);
      expect(document.activeElement, key).toBe(cellOf(view, row, col));
      expect(cellOf(view, row, col)?.tabIndex).toBe(0);
    }
    expect(view.state.selection.main.head).toBe(head);
    expect(view.contentDOM.querySelector('.cm-ol-tableGrid')).not.toBeNull();
  });

  it('Shift and arrows select a rectangle', async () => {
    const { view } = await visual(doc(T3));
    gridOf(view).select({ row: 0, column: 0 });
    await userEvent.keyboard('{Shift>}{ArrowRight}{ArrowDown}{/Shift}');
    expect(selectedCells(view).sort()).toEqual(['0:0', '0:1', '1:0', '1:1']);
    await userEvent.keyboard('{ArrowDown}');
    expect(selectedCells(view)).toEqual(['2:1']);
  });

  it('a drag selects a rectangle and opens no editor', async () => {
    const { view } = await visual(doc(T3));
    const down = cellAt(view, 0, 0);
    down.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
    cellAt(view, 2, 1).dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1 }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    await frames();
    expect(inputOf(view)).toBeNull();
    expect(selectedCells(view).sort()).toEqual(['0:0', '0:1', '1:0', '1:1', '2:0', '2:1']);
  });

  it('a merged cell is one stop; a selection touching it takes it whole', async () => {
    const { view } = await visual(doc(MC));
    gridOf(view).select({ row: 1, column: 1 });
    await userEvent.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(cellOf(view, 0, 0));
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(cellOf(view, 0, 2));
    gridOf(view).select({ row: 1, column: 1 });
    await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(selectedCells(view).sort()).toEqual(['0:0', '1:0', '1:1']);
  });

  it('Escape gives the focus back to the editor’s text after the table', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 1, column: 1 });
    await userEvent.keyboard('{Escape}');
    expect(view.hasFocus).toBe(true);
    expect(view.state.selection.main.head).toBe(at(view, 'After.'));
    expect(view.contentDOM.querySelector('.cm-ol-tableGrid')).not.toBeNull();
    expect(selectedCells(view)).toEqual([]);
  });

  it('from the editor’s text, ArrowDown above the table and ArrowUp below it enter the grid', async () => {
    const { view } = await visual(doc(T1));
    await cursor(view, 3);
    view.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(cellOf(view, 0, 0));
    expect(view.state.selection.main.head).toBe(3);
    await userEvent.keyboard('{Escape}');
    await cursor(view, at(view, 'After.') + 2);
    view.focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(cellOf(view, 1, 0));
  });

  it('Delete clears the selected cells, one change and one undo step', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 0, column: 0 });
    gridOf(view).select({ row: 0, column: 1 }, true);
    await userEvent.keyboard('{Delete}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R` &  \\`, R`c & d \\`, R`\end{tabular}`)));
    await expect.poll(() => announced(view)).toBe('Cells cleared');
    undo(view);
    expect(view.state.doc.toString()).toBe(doc(T1));
  });

  it('Ctrl-Z in the grid undoes the editor’s last change; the focus stays in the grid', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 0, column: 0 });
    buttonOf(view, 'rowBelow').click();
    expect(view.state.doc.toString()).not.toBe(doc(T1));
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(view.state.doc.toString()).toBe(doc(T1));
    expect(view.contentDOM.querySelector('.cm-ol-tableGrid')?.contains(document.activeElement)).toBe(true);
  });
});

describe('the toolbar', () => {
  it('is shown while a cell is focused, and hidden otherwise', async () => {
    const { view } = await visual(doc(T1));
    const band = view.contentDOM.querySelector<HTMLElement>('.cm-ol-tableBand');
    expect(band && getComputedStyle(band).visibility).toBe('hidden');
    gridOf(view).select({ row: 0, column: 0 });
    expect(band && getComputedStyle(band).visibility).toBe('visible');
    view.focus();
    await frames();
    expect(band && getComputedStyle(band).visibility).toBe('hidden');
  });

  type Case = [TableAction, string, [number, number], [number, number] | null, string, string];
  const cases: Case[] = [
    ['rowAbove', T1, [0, 0], null, lines(R`\begin{tabular}{lc}`, R` &  \\`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`), 'Row 1 added'],
    ['rowBelow', T1, [0, 0], null, lines(R`\begin{tabular}{lc}`, R`a & b \\`, R` &  \\`, R`c & d \\`, R`\end{tabular}`), 'Row 2 added'],
    ['columnLeft', T1, [0, 0], null, lines(R`\begin{tabular}{llc}`, R`& a & b \\`, R`& c & d \\`, R`\end{tabular}`), 'Column 1 added'],
    ['columnRight', T1, [0, 0], null, lines(R`\begin{tabular}{llc}`, R`a & & b \\`, R`c & & d \\`, R`\end{tabular}`), 'Column 2 added'],
    ['deleteRow', T1, [0, 0], null, lines(R`\begin{tabular}{lc}`, R`c & d \\`, R`\end{tabular}`), 'Row 1 deleted'],
    ['deleteRow', T3, [0, 0], [1, 1], lines(R`\begin{tabular}{lc}`, R`e & f \\`, R`\end{tabular}`), 'Rows 1 to 2 deleted'],
    ['deleteColumn', T1, [0, 0], null, lines(R`\begin{tabular}{c}`, R`b \\`, R`d \\`, R`\end{tabular}`), 'Column 1 deleted'],
    ['deleteColumn', T1, [1, 1], null, lines(R`\begin{tabular}{l}`, R`a \\`, R`c \\`, R`\end{tabular}`), 'Column 2 deleted'],
    ['alignCenter', T1, [0, 0], null, lines(R`\begin{tabular}{cc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`), 'Alignment changed'],
    ['alignRight', T1, [0, 0], [1, 1], lines(R`\begin{tabular}{rr}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`), 'Alignment changed'],
    ['alignLeft', T1, [0, 1], null, lines(R`\begin{tabular}{ll}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`), 'Alignment changed'],
    ['bordersOn', T1, [0, 0], null, lines(R`\begin{tabular}{|l|c}`, R`\hline`, R`a & b \\`, R`\hline`, R`c & d \\`, R`\end{tabular}`), 'Borders drawn'],
    ['bordersOff', T2, [0, 0], null, lines(R`\begin{tabular}{lc|}`, R`a & b \\`, R`c & d \\`, R`\hline`, R`\end{tabular}`), 'Borders removed'],
    ['merge', T1, [0, 0], [0, 1], lines(R`\begin{tabular}{lc}`, R`\multicolumn{2}{l}{a b} \\`, R`c & d \\`, R`\end{tabular}`), 'Cells merged'],
    ['split', MERGED, [0, 0], null, lines(R`\begin{tabular}{lc}`, R`a b & \\`, R`c & d \\`, R`\end{tabular}`), 'Cell split'],
  ];

  it.each(cases)('%s: one change as written, announced, one undo step', async (action, before, [r0, c0], to, after, said) => {
    const { view } = await visual(doc(before));
    gridOf(view).select({ row: r0, column: c0 });
    if (to) gridOf(view).select({ row: to[0], column: to[1] }, true);
    expect(buttonOf(view, action).getAttribute('aria-disabled')).toBeNull();
    buttonOf(view, action).click();
    expect(view.state.doc.toString()).toBe(doc(after));
    await expect.poll(() => announced(view)).toBe(said);
    // Drawn again from the new text, the grid keeps the focus.
    expect(view.contentDOM.querySelector('.cm-ol-tableGrid')).not.toBeNull();
    undo(view);
    expect(view.state.doc.toString()).toBe(doc(before));
  });

  it.each([
    ['deleteRow', T1, [0, 0], [1, 0], 'A table keeps at least one row'],
    ['deleteColumn', T1, [0, 0], [0, 1], 'A table keeps at least one column'],
    ['deleteColumn', MC, [1, 0], null, 'A merged cell is in the way: split it first'],
    ['alignLeft', lines(R`\begin{tabular}{p{2cm}l}`, R`a & b \\`, R`\end{tabular}`), [0, 0], null, 'A column with a set width (p, m, b or X) keeps its alignment in the source'],
    ['merge', T1, [0, 0], null, 'Select two or more cells of one row to merge them'],
    ['merge', T1, [0, 0], [1, 1], 'Select cells of one row to merge them'],
    ['split', T1, [0, 0], null, 'Select a merged cell to split it'],
    ['bordersOn', T2, [0, 0], [1, 1], 'These borders are already drawn'],
    ['bordersOff', T1, [0, 0], null, 'There are no borders here to remove'],
  ] as [TableAction, string, [number, number], [number, number] | null, string][])(
    '%s is disabled with the reason as its description; clicked, it changes nothing',
    async (action, table, [r0, c0], to, reason) => {
      const { view } = await visual(doc(table));
      gridOf(view).select({ row: r0, column: c0 });
      if (to) gridOf(view).select({ row: to[0], column: to[1] }, true);
      const b = buttonOf(view, action);
      expect(b.getAttribute('aria-disabled')).toBe('true');
      expect(b.getAttribute('aria-description')).toBe(reason);
      expect(b.title).toBe(reason);
      b.click();
      expect(view.state.doc.toString()).toBe(doc(table));
    },
  );

  it('alignment buttons say which alignment the selected columns have', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 0, column: 1 });
    expect(buttonOf(view, 'alignCenter').getAttribute('aria-pressed')).toBe('true');
    expect(buttonOf(view, 'alignLeft').getAttribute('aria-pressed')).toBe('false');
  });

  it('one tab stop, arrow keys inside, Escape back to the cell; Enter acts and keeps the focus', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 0, column: 0 });
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(document.activeElement).toBe(buttonOf(view, 'rowAbove'));
    // The selection is kept while the focus is in the toolbar: its buttons stay usable.
    await frames();
    expect(buttonOf(view, 'rowAbove').getAttribute('aria-disabled')).toBeNull();
    expect(cellOf(view, 0, 0)?.getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(buttonOf(view, 'rowBelow'));
    expect(buttonOf(view, 'rowBelow').tabIndex).toBe(0);
    expect(buttonOf(view, 'rowAbove').tabIndex).toBe(-1);
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(buttonOf(view, 'source'));
    await userEvent.keyboard('{Home}{ArrowRight}{Enter}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R` &  \\`, R`c & d \\`, R`\end{tabular}`)));
    expect(document.activeElement).toBe(buttonOf(view, 'rowBelow'));
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).toBe(cellOf(view, 1, 0));
  });

  it('“Edit source” shows the table’s source with the editor’s cursor at the selected cell', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 1, column: 1 });
    buttonOf(view, 'source').click();
    await frames();
    expect(view.contentDOM.querySelector('.cm-ol-tableGrid')).toBeNull();
    expect(view.hasFocus).toBe(true);
    expect(view.state.selection.main.head).toBe(at(view, 'd \\\\'));
    expect(view.state.doc.toString()).toBe(doc(T1));
  });

  it('an action while a cell is being edited saves the cell first', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 0, 0));
    await userEvent.fill(inputAt(view), 'Q');
    buttonOf(view, 'rowBelow').click();
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`Q & b \\`, R` &  \\`, R`c & d \\`, R`\end{tabular}`)));
    expect(inputOf(view)).toBeNull();
  });
});

describe('the user’s edit for a collaboration binding', () => {
  /** As @lib/collab-yjs's binding: every change not from the shared text is the user's, written and (with track changes) suggested. */
  function trackingBinding(text: string) {
    const fromShared = Annotation.define<true>();
    const written: { inserted: string; deleted: number; user: boolean }[] = [];
    const extension = ViewPlugin.define((view) => {
      queueMicrotask(() => view.dispatch({ changes: { from: 0, insert: text }, annotations: fromShared.of(true) }));
      return {
        update(u: ViewUpdate) {
          if (!u.docChanged || u.transactions[0]?.annotation(fromShared)) return;
          const user = u.transactions.every((tr) => tr.isUserEvent(TABLE_USER_EVENT));
          u.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => written.push({ inserted: inserted.toString(), deleted: toA - fromA, user }));
        },
      };
    });
    return { extension, written };
  }
  const ins = (inserted: string) => ({ inserted, deleted: 0, user: true });
  const del = (deleted: number) => ({ inserted: '', deleted, user: true });

  async function tracked(table: string) {
    const binding = trackingBinding(doc(table));
    const m = await mount({ binding: binding.extension, mode: 'visual' }, { height: 400 });
    await vi.waitFor(() => expect(m.view.state.doc.toString()).toBe(doc(table)));
    await expect.poll(() => cellOf(m.view, 0, 0)).not.toBeNull();
    return { ...m, written: binding.written };
  }

  it.each([
    ['rowBelow', T1, [ins(' &  \\\\\n')]],
    ['deleteRow', T1, [del(9)]],
    ['columnRight', T1, [ins('l'), ins(' &'), ins(' &')]],
    ['alignRight', T1, [{ inserted: 'r', deleted: 1, user: true }]],
    ['bordersOn', T1, [ins('|'), ins('|'), ins('\\hline\n'), ins('\\hline\n')]],
    ['merge', T1, [{ inserted: '\\multicolumn{2}{l}{a b}', deleted: 5, user: true }]],
  ] as [TableAction, string, { inserted: string; deleted: number; user: boolean }[]][])('%s: written as the user’s, only its pieces', async (action, table, expected) => {
    const { view, written } = await tracked(table);
    gridOf(view).select({ row: 0, column: 0 });
    if (action === 'merge') gridOf(view).select({ row: 0, column: 1 }, true);
    buttonOf(view, action).click();
    expect(written).toEqual(expected);
  });

  it('a cell’s new text: written as the user’s', async () => {
    const { view, written } = await tracked(T1);
    await userEvent.click(cellAt(view, 0, 1));
    await userEvent.fill(inputAt(view), 'xyz');
    await userEvent.keyboard('{Enter}');
    expect(written).toEqual([{ inserted: 'xyz', deleted: 1, user: true }]);
  });

  it('read-only with a binding: nothing is written', async () => {
    const binding = trackingBinding(doc(T1));
    const { view } = await mount({ binding: binding.extension, mode: 'visual', readOnly: true }, { height: 400 });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(doc(T1)));
    await expect.poll(() => cellOf(view, 0, 0)).not.toBeNull();
    gridOf(view).select({ row: 0, column: 0 });
    gridOf(view).act('rowBelow');
    gridOf(view).openEditor({ row: 0, column: 0 });
    await userEvent.keyboard('{Delete}');
    expect(inputOf(view)).toBeNull();
    expect(binding.written).toEqual([]);
  });
});

describe('a collaborator’s edit while this user is in the grid', () => {
  it('redraws the grid and keeps the focused cell by row and column', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 1, column: 1 });
    const a = at(view, 'a & b');
    peer(view, a, a + 1, 'alpha');
    await frames();
    expect(cellOf(view, 0, 0)?.textContent).toBe('alpha');
    expect(document.activeElement).toBe(cellOf(view, 1, 1));
    expect(selectedCells(view)).toEqual(['1:1']);
    expect(view.state.doc.toString()).toBe(doc(T1.replace('a & b', 'alpha & b')));
  });

  it('keeps an open cell editor when another cell changed, and closes it, saying so, when its own cell did', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 1, 1));
    await userEvent.fill(inputAt(view), 'draft');
    const a = at(view, 'a & b');
    peer(view, a, a + 1, 'alpha');
    await frames();
    expect(inputAt(view).value).toBe('draft');
    expect(document.activeElement).toBe(inputOf(view));
    const d = at(view, 'd \\\\');
    peer(view, d, d + 1, 'delta');
    await frames();
    expect(inputOf(view)).toBeNull();
    expect(cellOf(view, 1, 1)?.textContent).toBe('delta');
    expect(document.activeElement).toBe(cellOf(view, 1, 1));
    await expect.poll(() => announced(view)).toBe('Someone else changed this cell: your edit was closed.');
    expect(view.contentDOM.querySelector('.cm-ol-tableNote')?.textContent).toBe('Someone else changed this cell: your edit was closed.');
    expect(view.state.doc.toString()).not.toContain('draft');
  });

  it('the focused row deleted by someone else: the focus goes to the nearest cell', async () => {
    const { view } = await visual(doc(T1));
    gridOf(view).select({ row: 1, column: 1 });
    const c = at(view, 'c & d');
    peer(view, c, c + 'c & d \\\\\n'.length, '');
    await frames();
    expect(document.activeElement).toBe(cellOf(view, 0, 1));
  });

  it('a collaborator’s edit alone writes nothing in this user’s name and moves nothing of theirs', async () => {
    const text = doc(T1);
    const b = recordingBinding(text);
    const { view } = await mount({ binding: b.extension, mode: 'visual' }, { height: 400 });
    await expect.poll(() => cellOf(view, 0, 0)).not.toBeNull();
    gridOf(view).select({ row: 0, column: 0 });
    for (const key of ['{ArrowRight}', '{ArrowDown}', '{Shift>}{ArrowLeft}{/Shift}', '{Escape}']) await userEvent.keyboard(key);
    expect(b.changes).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(text);
  });
});

/** The typed texts shown outside the document, in the panel under the text. */
const keptTexts = (view: EditorView): string[] => [...view.dom.querySelectorAll<HTMLTextAreaElement>('.cm-panels .cm-ol-tableKept textarea')].map((a) => a.value);
const keptPanel = (view: EditorView): HTMLElement | null => view.dom.querySelector<HTMLElement>('.cm-panels .cm-ol-tableKept');
const keptButton = (view: EditorView, name: string): HTMLButtonElement => {
  const b = [...(keptPanel(view)?.querySelectorAll('button') ?? [])].find((x) => x.textContent === name);
  if (!b) throw new Error(`no button ${name}`);
  return b;
};
const edited = (source: string, edit: TabularEdit): SourceChange[] => {
  const t = parseTabular(source, 0);
  if ('reason' in t) throw new Error(t.reason);
  const changes = editTabular(source, t, edit);
  if (!changes) throw new Error(`refused: ${edit.kind}`);
  return changes;
};
const applied = (s: string, changes: readonly SourceChange[]): string => {
  let out = '';
  let p = 0;
  for (const c of changes) {
    out += s.slice(p, c.from) + c.insert;
    p = c.to;
  }
  return out + s.slice(p);
};
const EMPTY = lines(R`\begin{tabular}{lc}`, R` & b \\`, R`c & d \\`, R`\end{tabular}`);
const EMPTY_LOWER = lines(R`\begin{tabular}{lc}`, R` & q \\`, R`r & s \\`, R`\end{tabular}`);
const BLANK = lines(R`\begin{tabular}{lc}`, R` &  \\`, R` &  \\`, R`\end{tabular}`);

describe('a text typed in an open cell is never lost, and never saved elsewhere', () => {
  async function typed(view: EditorView, row: number, col: number, text: string): Promise<void> {
    await userEvent.click(cellAt(view, row, col));
    await userEvent.fill(inputAt(view), text);
  }
  const filler = Array.from({ length: 400 }, (_, i) => `Line ${i}.`).join('\n\n');
  /** As a wheel does, until the table is not drawn any more (one jump is not enough in Firefox). */
  async function scrolledAway(view: EditorView): Promise<void> {
    for (let y = 100; y <= 6000 && gridsIn(view).length > 0; y += 100) {
      view.scrollDOM.scrollTop = y;
      await frames();
    }
    expect(gridsIn(view)).toHaveLength(0);
    await frames();
  }

  it('scrolled out of the drawn part: saved in its cell, one undo step', async () => {
    const text = `Before.\n${T1}\n${filler}`;
    const { view } = await visual(text);
    view.scrollDOM.scrollTop = 0;
    await expect.poll(() => cellOf(view, 0, 0)).not.toBeNull();
    await typed(view, 0, 0, 'zebra');
    await scrolledAway(view);
    expect(view.state.doc.toString()).toBe(text.replace('a & b', 'zebra & b'));
    view.scrollDOM.scrollTop = 0;
    await expect.poll(() => cellOf(view, 0, 0)?.textContent).toBe('zebra');
    expect(inputOf(view)).toBeNull();
    undo(view);
    expect(view.state.doc.toString()).toBe(text);
  });

  it('a refused text scrolled out is shown with its reason, and open again when its table is back', async () => {
    const text = `Before.\n${T1}\n${filler}`;
    const { view } = await visual(text);
    view.scrollDOM.scrollTop = 0;
    await expect.poll(() => cellOf(view, 0, 0)).not.toBeNull();
    await typed(view, 0, 0, 'x & zebra');
    await scrolledAway(view);
    expect(view.state.doc.toString()).toBe(text);
    expect(keptTexts(view)).toEqual(['x & zebra']);
    expect(keptPanel(view)?.textContent).toContain('Not saved: & would start a new cell.');
    view.scrollDOM.scrollTop = 0;
    await expect.poll(() => inputOf(view)?.value).toBe('x & zebra');
    expect(inputAt(view).closest('td')?.dataset['row']).toBe('0');
    expect(view.contentDOM.querySelector('.cm-ol-tableMessage')?.textContent).toContain('Not saved: &');
    expect(keptPanel(view)).toBeNull();
  });

  it('a diagnostic that shows the table as source: saved in its cell', async () => {
    const { view, rerender } = await visual(doc(T1));
    await typed(view, 0, 0, 'zebra');
    await rerender({ diagnostics: [{ line: 3, severity: 'warning', message: 'Overfull' }] });
    await frames();
    expect(gridsIn(view)).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(doc(T1.replace('a & b', 'zebra & b')));
    expect(keptPanel(view)).toBeNull();
  });

  it('the table deleted by someone else: the text is on the page, said, copied, and closed', async () => {
    const { view } = await visual(doc(T1));
    await typed(view, 0, 0, 'zebra');
    peer(view, 0, at(view, 'After'), '');
    await frames();
    expect(view.state.doc.toString()).toBe('After.');
    expect(keptTexts(view)).toEqual(['zebra']);
    expect(keptPanel(view)?.getAttribute('role')).toBe('region');
    expect(keptPanel(view)?.getAttribute('aria-label')).toBe('Text not saved in the table');
    await expect.poll(() => announced(view)).toBe('Not saved: the table is gone or can no longer be read. Your text is below the document.');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    onTestFinished(() => write.mockRestore());
    await userEvent.click(keptButton(view, 'Copy'));
    expect(write).toHaveBeenCalledWith('zebra');
    await expect.poll(() => announced(view)).toBe('Copied');
    await userEvent.click(keptButton(view, 'Close'));
    expect(keptPanel(view)).toBeNull();
    expect(view.hasFocus).toBe(true);
  });

  it('the clipboard refused: the text is selected for the keyboard', async () => {
    const { view } = await visual(doc(T1));
    await typed(view, 0, 0, 'zebra');
    peer(view, 0, at(view, 'After'), '');
    await frames();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    onTestFinished(() => write.mockRestore());
    await userEvent.click(keptButton(view, 'Copy'));
    const area = keptPanel(view)?.querySelector('textarea');
    await expect.poll(() => document.activeElement).toBe(area);
    expect([area?.selectionStart, area?.selectionEnd]).toEqual([0, 5]);
  });

  it.each(['$', '%', R`\begin{verbatim}`, '{', R`\verb|`, R`\begin{itemize}`])('%s typed by someone in the line above: saved, or still open', async (insert) => {
    const { view } = await visual(`Before\n${T1}\nAfter.`);
    await typed(view, 0, 0, 'zebra');
    peer(view, 3, 3, insert);
    await frames();
    if (inputOf(view)) {
      expect(inputAt(view).value).toBe('zebra');
      expect(document.activeElement).toBe(inputOf(view));
      await userEvent.keyboard('{Enter}');
    }
    expect(view.state.doc.toString()).toBe(`Bef${insert}ore\n${T1.replace('a & b', 'zebra & b')}\nAfter.`);
  });

  it('a change far above that is not read again in time: saved in its cell', { timeout: 60_000 }, async () => {
    const para = Array.from({ length: 2500 }, (_, i) => `Paragraph ${i} with \\textbf{bold} and $x_${i}$ and \\cite{a${i}} and some more words here.`).join('\n');
    const { view } = await visual(`Before\n\n${para}\n\n${T1}\nAfter.`);
    await expect
      .poll(
        () => {
          view.scrollDOM.scrollTop = 1e7;
          return cellOf(view, 0, 0);
        },
        { timeout: 30_000 },
      )
      .not.toBeNull();
    await typed(view, 0, 0, 'zebra');
    peer(view, 3, 3, R`\section{`);
    // The reader had 20 ms: it stopped before the table, so no grid is drawn.
    expect(gridsIn(view)).toHaveLength(0);
    await frames();
    expect(view.state.doc.toString()).toContain('\nzebra & b \\\\\n');
    expect(keptPanel(view)).toBeNull();
  });

  it('a row put in above by someone else: the cell stays open, nothing is said, Enter saves it in its own row', async () => {
    const { view } = await visual(doc(T1));
    await typed(view, 0, 0, 'zebra');
    const input = inputAt(view);
    input.setSelectionRange(2, 3);
    peer(view, at(view, R`a & b \\`), at(view, R`a & b \\`), 'n & m \\\\\n');
    await frames();
    expect(inputOf(view)).toBe(input);
    expect(input.value).toBe('zebra');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 3]);
    expect(input.closest('td')?.dataset['row']).toBe('1');
    expect(input.getAttribute('aria-label')).toBe('Cell, row 2, column 1');
    expect(announced(view)).toBe('');
    expect(view.contentDOM.querySelector('.cm-ol-tableNote')?.textContent).toBe('');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(T1.replace('a & b', 'n & m \\\\\nzebra & b')));
    expect(document.activeElement).toBe(cellOf(view, 1, 0));
  });

  it('an empty cell, and a row put in above whose cell is empty too: never saved in that row', async () => {
    const { view } = await visual(doc(EMPTY));
    await typed(view, 0, 0, 'zebra');
    const p = at(view, R` & b \\`);
    peer(view, p, p, ' & new \\\\\n');
    await frames();
    expect(inputAt(view).value).toBe('zebra');
    expect(inputAt(view).closest('td')?.dataset['row']).toBe('1');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(EMPTY.replace(' & b', ' & new \\\\\n zebra& b')));
  });

  it.each([
    ['a row below', T1, [0, 1], { kind: 'insert-row', at: 1 }, [0, 1]],
    ['a row above', BLANK, [1, 0], { kind: 'insert-row', at: 0 }, [2, 0]],
    ['a row above', BLANK, [0, 1], { kind: 'insert-row', at: 0 }, [1, 1]],
    ['a row between', BLANK, [1, 1], { kind: 'insert-row', at: 1 }, [2, 1]],
    ['a row above deleted', T3, [2, 1], { kind: 'delete-row', at: 0 }, [1, 1]],
    ['a column on the left', T1, [0, 1], { kind: 'insert-column', at: 1 }, [0, 2]],
    ['a column on the right', T1, [0, 1], { kind: 'insert-column', at: 2 }, [0, 1]],
    ['a first column', BLANK, [0, 0], { kind: 'insert-column', at: 0 }, [0, 1]],
    ['a column on the right', BLANK, [0, 0], { kind: 'insert-column', at: 1 }, [0, 0]],
    ['a column on the left', BLANK, [1, 1], { kind: 'insert-column', at: 1 }, [1, 2]],
    ['a last column', BLANK, [1, 1], { kind: 'insert-column', at: 2 }, [1, 1]],
    ['a column on the left deleted', T1, [1, 1], { kind: 'delete-column', at: 0 }, [1, 0]],
    ['borders', T1, [1, 1], { kind: 'set-row-border', row: 1, side: 'top', on: true }, [1, 1]],
    ['another cell of the row', EMPTY, [0, 0], { kind: 'set-cell', row: 0, column: 1, text: 'other' }, [0, 0]],
    ['another empty cell of the row', BLANK, [0, 1], { kind: 'set-cell', row: 0, column: 0, text: 'other' }, [0, 1]],
  ] as [string, string, [number, number], TabularEdit, [number, number]][])('%s by someone else: the open cell is followed (case %#)', async (_name, table, [row, col], edit, [nextRow, nextCol]) => {
    const { view } = await visual(doc(table));
    await typed(view, row, col, 'zebra');
    const base = at(view, R`\begin{tabular}`);
    const changes = edited(table, edit);
    view.dispatch({ changes: changes.map((c) => ({ from: base + c.from, to: base + c.to, insert: c.insert })), annotations: Transaction.addToHistory.of(false) });
    await frames();
    const after = applied(table, changes);
    expect(view.state.doc.toString()).toBe(doc(after));
    expect(inputAt(view).value).toBe('zebra');
    expect(announced(view)).toBe('');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(applied(after, edited(after, { kind: 'set-cell', row: nextRow, column: nextCol, text: 'zebra' }))));
  });

  it('the row deleted by someone else: nothing is saved in the row that took its place, and the text is on the page', async () => {
    const { view } = await visual(doc(BLANK));
    await typed(view, 0, 0, 'zebra');
    const row = at(view, ' &  \\\\\n');
    peer(view, row, row + ' &  \\\\\n'.length, '');
    await frames();
    expect(view.state.doc.toString()).not.toContain('zebra');
    expect(inputOf(view)).toBeNull();
    expect(keptTexts(view)).toEqual(['zebra']);
  });

  it('the same cell changed by someone else: closed and said as before, and the typed text is on the page', async () => {
    const { view } = await visual(doc(T1));
    await typed(view, 1, 1, 'draft');
    const d = at(view, 'd \\\\');
    peer(view, d, d + 1, 'delta');
    await frames();
    expect(inputOf(view)).toBeNull();
    expect(document.activeElement).toBe(cellOf(view, 1, 1));
    await expect.poll(() => announced(view)).toBe('Someone else changed this cell: your edit was closed.');
    expect(view.state.doc.toString()).toBe(doc(T1.replace('d \\\\', 'delta \\\\')));
    expect(keptTexts(view)).toEqual(['draft']);
  });

  it('nothing typed: a cell that goes leaves nothing on the page', async () => {
    const { view } = await visual(doc(T1));
    await userEvent.click(cellAt(view, 0, 0));
    peer(view, 0, at(view, 'After'), '');
    await frames();
    expect(view.state.doc.toString()).toBe('After.');
    expect(keptPanel(view)).toBeNull();
  });

  it.each([
    ['a line between them', '\nBetween.\n', 9, EMPTY_LOWER],
    ['on neighbouring lines', '\n', 7, EMPTY_LOWER],
    ['equal, a line between them', '\nBetween.\n', 9, EMPTY],
    ['equal, on neighbouring lines', '\n', 7, EMPTY],
  ])('two tables, %s: what was typed in the upper one never reaches the lower one', async (_name, between, lowerLine, lower) => {
    const errors: string[] = [];
    const onError = (e: ErrorEvent) => {
      errors.push(e.message);
      e.preventDefault();
    };
    window.addEventListener('error', onError);
    onTestFinished(() => window.removeEventListener('error', onError));
    const { view, rerender } = await visual(`Before.\n${EMPTY}${between}${lower}\nAfter.`, { diagnostics: [{ line: lowerLine, severity: 'warning', message: 'lower' }] });
    expect(gridsIn(view)).toHaveLength(1);
    await typed(view, 0, 0, 'zebra');
    // The next compile: its diagnostic is on the upper table, none on the lower one.
    await rerender({ diagnostics: [{ line: 3, severity: 'warning', message: 'upper' }] });
    await frames();
    expect(inputOf(view)).toBeNull();
    expect(view.state.doc.toString()).toBe(`Before.\n${EMPTY.replace(' & b', ' zebra& b')}${between}${lower}\nAfter.`);
    expect(errors).toEqual([]);
  });

  it('the editor becomes read-only: nothing is written, and the text is on the page', async () => {
    const { view, rerender } = await visual(doc(T1));
    await typed(view, 0, 0, 'zebra');
    await rerender({ readOnly: true });
    await frames();
    expect(view.state.doc.toString()).toBe(doc(T1));
    expect(inputOf(view)).toBeNull();
    expect(keptTexts(view)).toEqual(['zebra']);
    await expect.poll(() => announced(view)).toBe('Not saved: this file can no longer be edited here. Your text is below the document.');
  });

  it('a refused text and the switch to code: on the page with its reason, and open again in visual mode', async () => {
    const { view, rerender } = await visual(doc(T1));
    await typed(view, 0, 1, 'x & zebra');
    view.focus();
    await frames();
    await rerender({ mode: 'source' });
    await frames();
    expect(view.state.doc.toString()).toBe(doc(T1));
    expect(keptTexts(view)).toEqual(['x & zebra']);
    expect(keptPanel(view)?.textContent).toContain('Not saved: & would start a new cell.');
    await rerender({ mode: 'visual' });
    await frames();
    expect(inputAt(view).value).toBe('x & zebra');
    expect(inputAt(view).getAttribute('aria-invalid')).toBe('true');
    expect(keptPanel(view)).toBeNull();
    await userEvent.fill(inputAt(view), 'zebra');
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(T1.replace('a & b', 'a & zebra')));
  });

  it.each(['{Enter}', '{F2}', 'q'])('a refused text and %s on another cell: it stays in its editor, with its reason and the focus', async (key) => {
    const { view } = await visual(doc(T1));
    await typed(view, 0, 1, 'x & zebra');
    view.focus();
    await frames();
    await cursor(view, at(view, 'Before.') + 7);
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(cellOf(view, 0, 0));
    await userEvent.keyboard(key);
    await frames();
    expect(inputAt(view).value).toBe('x & zebra');
    expect(inputAt(view).closest('td')?.dataset['col']).toBe('1');
    expect(inputAt(view).getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(inputOf(view));
    expect(keptPanel(view)).toBeNull();
    expect(view.state.doc.toString()).toBe(doc(T1));
  });

  it('a table that cannot be read for a moment: the text is on the page, and open again when it can', async () => {
    const { view } = await visual(doc(T1));
    await typed(view, 0, 0, 'zebra');
    const d = at(view, 'd \\\\');
    peer(view, d, d, '{');
    await frames();
    expect(keptTexts(view)).toEqual(['zebra']);
    peer(view, d + 2, d + 2, '}');
    await frames();
    expect(inputAt(view).value).toBe('zebra');
    expect(keptPanel(view)).toBeNull();
    inputAt(view).focus();
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(doc(lines(R`\begin{tabular}{lc}`, R`zebra & b \\`, R`c & {d} \\`, R`\end{tabular}`)));
  });
});
