import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { RemoteCursor, RemoteCursorSource, ReviewMark, ReviewMarksSource } from '../src/index';
import { visualStats } from '../src/visual/field';
import { tableStats } from '../src/visual/table/grid';
import { tableReadStats } from '../src/visual/table/model';
import { frames, mount } from './mount';
import { at, cursor, drawnText, hiddenRanges, isHidden, recordingBinding } from './visual-helpers';

/*
 * The table editor in the visual mode (M4h Part 2, Task 7): what is drawn as a grid and what is
 * left as source (with the reason said), the grid's structure and accessibility, and the table
 * beside the rest of the editor (the selection, review marks, diagnostics, a collaborator's
 * cursor, read-only, a hidden editor, cost). Editing is in visual-table-edit.test.tsx. The
 * rules are at the top of src/visual/table/walker.ts and grid.ts. Written without being run
 * (see the task's report): the organizer runs them.
 */

const R = String.raw;
const lines = (...l: string[]): string => l.join('\n');
const T1 = lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`);
const doc = (table: string): string => `Before.\n${table}\nAfter.`;

async function visual(text: string, props: Parameters<typeof mount>[0] = {}, size: Parameters<typeof mount>[1] = { height: 500 }) {
  const m = await mount({ initialText: text, mode: 'visual', ...props }, size);
  await cursor(m.view, m.view.state.doc.length);
  await frames();
  return m;
}

const gridOf = (view: EditorView) => view.contentDOM.querySelector<HTMLTableElement>('.cm-ol-tableGrid');
const cellOf = (view: EditorView, row: number, col: number) => view.contentDOM.querySelector<HTMLTableCellElement>(`.cm-ol-tableGrid [data-row="${row}"][data-col="${col}"]`);
const reasons = (view: EditorView) => [...view.contentDOM.querySelectorAll('.cm-ol-tableReason')].map((e) => e.textContent);

function marks(list: readonly ReviewMark[]): ReviewMarksSource {
  return { marks: () => list, onChange: () => () => undefined };
}

function cursors(list: readonly RemoteCursor[]): RemoteCursorSource {
  return { current: () => list, subscribe: () => () => undefined };
}

describe('a table drawn as a grid', () => {
  const RICH = lines(
    R`\begin{tabular}{|l|c||r|}`,
    R`\hline`,
    R`\textbf{Name} & \emph{Kind} & $x^2$ \\`,
    R`\hline`,
    R`\multicolumn{2}{|c|}{Both} & 3 \\`,
    R`a \& b & ~ & \foo{z} \\`,
    R`\hline`,
    R`\end{tabular}`,
  );

  it('one cell per source cell, merged cells spanning, rows and columns as in the source', async () => {
    const { view } = await visual(doc(RICH));
    const grid = gridOf(view);
    expect(grid).not.toBeNull();
    expect(grid?.querySelectorAll('tr')).toHaveLength(3);
    expect([...(grid?.querySelectorAll('tr') ?? [])].map((tr) => tr.children.length)).toEqual([3, 2, 3]);
    expect(cellOf(view, 1, 0)?.colSpan).toBe(2);
    expect(cellOf(view, 1, 2)?.textContent).toBe('3');
  });

  it('column alignment, and a merged cell’s own', async () => {
    const { view } = await visual(doc(RICH));
    expect(cellOf(view, 0, 0)?.classList.contains('cm-ol-tableAlign-l')).toBe(true);
    expect(cellOf(view, 0, 1)?.classList.contains('cm-ol-tableAlign-c')).toBe(true);
    expect(cellOf(view, 0, 2)?.classList.contains('cm-ol-tableAlign-r')).toBe(true);
    expect(cellOf(view, 1, 0)?.classList.contains('cm-ol-tableAlign-c')).toBe(true);
    expect(getComputedStyle(cellOf(view, 0, 2) as HTMLElement).textAlign).toBe('right');
  });

  it('borders where the source has them: bars (double too) and \\hline', async () => {
    const { view } = await visual(doc(RICH));
    const c = (r: number, col: number) => (cellOf(view, r, col) as HTMLElement).dataset;
    expect(c(0, 0)['bl']).toBe('1');
    expect(c(0, 0)['br']).toBe('1');
    expect(c(0, 1)['br']).toBe('2');
    expect(c(0, 2)['br']).toBe('1');
    expect(c(1, 0)['bl']).toBe('1');
    expect(c(1, 0)['br']).toBe('1');
    expect(c(0, 0)['bt']).toBe('line');
    expect(c(1, 0)['bt']).toBe('line');
    expect(c(2, 0)['bt']).toBeUndefined();
    expect(c(2, 2)['bb']).toBe('line');
    expect(c(0, 0)['bb']).toBeUndefined();
    expect(getComputedStyle(cellOf(view, 0, 1) as HTMLElement).borderRightStyle).toBe('double');
  });

  it('cell text: styles as their text with the style, escapes as characters, anything else as monospace source', async () => {
    const { view } = await visual(doc(RICH));
    expect(cellOf(view, 0, 0)?.querySelector('.cm-ol-visual-bold')?.textContent).toBe('Name');
    expect(cellOf(view, 0, 1)?.querySelector('.cm-ol-visual-italic')?.textContent).toBe('Kind');
    expect(cellOf(view, 0, 2)?.querySelector('.cm-ol-tableSource')?.textContent).toBe('$x^2$');
    expect(cellOf(view, 2, 0)?.textContent).toBe('a & b');
    expect(cellOf(view, 2, 1)?.textContent).toBe(' ');
    expect(cellOf(view, 2, 2)?.querySelector('.cm-ol-tableSource')?.textContent).toBe('\\foo{z}');
  });

  it('another person’s text is text: never markup', async () => {
    const { view } = await visual(doc(lines(R`\begin{tabular}{l}`, R`<img src=x onerror="window.__tableXss=1"> \\`, R`\end{tabular}`)));
    expect(cellOf(view, 0, 0)?.textContent).toBe('<img src=x onerror="window.__tableXss=1">');
    expect(gridOf(view)?.querySelector('img')).toBeNull();
    expect((window as unknown as { __tableXss?: number }).__tableXss).toBeUndefined();
  });

  it('the whole table is one atomic hidden range, from its first line’s start to its last line’s end', async () => {
    const { view } = await visual(doc(T1));
    const from = at(view, '\\begin{tabular}');
    const to = at(view, '\\end{tabular}') + '\\end{tabular}'.length;
    expect(hiddenRanges(view)).toContainEqual({ from, to });
    expect(drawnText(view)).not.toContain('\\begin{tabular}');
    expect(drawnText(view)).toContain('Before.');
    expect(drawnText(view)).toContain('After.');
  });

  it('an indented table: the hidden range starts at its line, the grid reads from its \\begin', async () => {
    const indented = lines(R`  \begin{tabular}{l}`, R`  x \\`, R`  \end{tabular}`);
    const { view } = await visual(doc(indented));
    expect(cellOf(view, 0, 0)?.textContent).toBe('x');
    expect(hiddenRanges(view)).toContainEqual({ from: 'Before.\n'.length, to: 'Before.\n'.length + indented.length });
  });

  it('tabular* and tabularx too', async () => {
    const { view } = await visual(doc(lines(R`\begin{tabularx}{\linewidth}{lX}`, R`a & b \\`, R`\end{tabularx}`, R`\begin{tabular*}{\textwidth}{ll}`, R`c & d \\`, R`\end{tabular*}`)));
    expect(view.contentDOM.querySelectorAll('.cm-ol-tableGrid')).toHaveLength(2);
  });

  it('the table environment around it, its caption and its label stay as the visual mode draws them', async () => {
    const text = lines(R`\begin{table}`, T1, R`\caption{Results}`, R`\label{tab:r}`, R`\end{table}`, 'end');
    const { view } = await visual(text);
    expect(gridOf(view)).not.toBeNull();
    expect(view.contentDOM.querySelector('.cm-ol-visual-captionLabel')?.textContent).toBe('Caption');
    expect(view.contentDOM.querySelector('.cm-ol-visual-label')?.textContent).toBe('#tab:r');
    expect(view.contentDOM.querySelector('.cm-ol-visual-env-begin')?.textContent).toBe('Table');
  });
});

describe('accessibility', () => {
  it('a real table, a grid named with its size; one cell in the tab order', async () => {
    const { view } = await visual(doc(T1));
    const grid = gridOf(view) as HTMLTableElement;
    expect(grid.tagName).toBe('TABLE');
    expect(grid.getAttribute('role')).toBe('grid');
    expect(grid.getAttribute('aria-label')).toBe('Table, 2 by 2');
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(grid.querySelector('thead')).toBeNull();
    expect(grid.querySelector('th')).toBeNull();
  });

  it('column headers only where the source says the first row is one (booktabs, or bold under a rule)', async () => {
    const booktabs = lines(R`\begin{tabular}{ll}`, R`\toprule`, R`Name & Value \\`, R`\midrule`, R`x & 1 \\`, R`\bottomrule`, R`\end{tabular}`);
    const { view } = await visual(doc(booktabs));
    const ths = [...(gridOf(view)?.querySelectorAll('thead th') ?? [])];
    expect(ths.map((th) => [th.getAttribute('scope'), th.textContent])).toEqual([
      ['col', 'Name'],
      ['col', 'Value'],
    ]);
    expect(cellOf(view, 0, 0)?.dataset['bt']).toBe('heavy');
    expect(cellOf(view, 1, 0)?.dataset['bb']).toBe('heavy');
    const bold = lines(R`\begin{tabular}{ll}`, R`\textbf{A} & \textbf{B} \\`, R`\hline`, R`1 & 2 \\`, R`\end{tabular}`);
    const second = await visual(doc(bold));
    expect(gridOf(second.view)?.querySelectorAll('thead th')).toHaveLength(2);
  });

  it('the toolbar: named, every button named with a description, one tab stop', async () => {
    const { view } = await visual(doc(T1));
    const toolbar = view.contentDOM.querySelector('.cm-ol-tableToolbar');
    expect(toolbar?.getAttribute('role')).toBe('toolbar');
    expect(toolbar?.getAttribute('aria-label')).toBe('Table');
    const buttons = [...(toolbar?.querySelectorAll('button') ?? [])];
    expect(buttons).toHaveLength(14);
    for (const b of buttons) {
      expect(b.textContent?.trim()).not.toBe('');
      expect(b.title).not.toBe('');
    }
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });
});

describe('what is left as source, with the reason said', () => {
  it.each([
    ['nested', lines(R`\begin{tabular}{l}`, R`\begin{tabular}{l}x\end{tabular} \\`, R`\end{tabular}`), 'This table holds another table, so it is shown as source.'],
    ['multirow', lines(R`\begin{tabular}{ll}`, R`\multirow{2}{*}{x} & y \\`, R` & z \\`, R`\end{tabular}`), 'This table uses \\multirow, so it is shown as source.'],
    ['an unknown column type', lines(R`\begin{tabular}{lS}`, R`a & 1 \\`, R`\end{tabular}`), 'This table has a column type the table editor does not know, so it is shown as source.'],
    ['more cells than columns', lines(R`\begin{tabular}{ll}`, R`a & b & c \\`, R`\end{tabular}`), 'This table’s braces, cells or \\end do not match, so it is shown as source.'],
    ['verbatim inside', lines(R`\begin{tabular}{l}`, R`\begin{verbatim}`, 'x', R`\end{verbatim}`, R`\end{tabular}`), 'This table holds verbatim text, so it is shown as source.'],
    ['too large', lines(R`\begin{tabular}{${'l'.repeat(101)}}`, R`a \\`, R`\end{tabular}`), 'This table is too large to edit as a grid, so it is shown as source.'],
    ['on a line with other text', R`See \begin{tabular}{l}x\end{tabular} here`, 'This table shares a line with other text, so it is shown as source.'],
  ])('%s', async (_, table, said) => {
    const text = doc(table);
    const { view } = await visual(text);
    expect(view.contentDOM.querySelector('.cm-ol-table')).toBeNull();
    expect(reasons(view)).toContain(said);
    expect(drawnText(view)).toContain('\\begin{tabular}');
    expect(view.state.doc.toString()).toBe(text);
    // The line stays while the cursor is in the table: the text does not jump.
    await cursor(view, at(view, '\\begin{tabular}') + 3);
    expect(reasons(view)).toContain(said);
  });

  it('array in mathematics and longtable: left alone, no reason line', async () => {
    const text = lines('Before.', R`\[ \begin{array}{cc} 1 & 2 \end{array} \]`, R`\begin{longtable}{ll}`, R`a & b \\`, R`\end{longtable}`, 'After.');
    const { view } = await visual(text);
    expect(view.contentDOM.querySelector('.cm-ol-table')).toBeNull();
    expect(reasons(view)).toEqual([]);
  });
});

describe('the table beside the rest of the editor', () => {
  it('the selection touching it shows its source; away again, the grid', async () => {
    const { view } = await visual(doc(T1));
    await cursor(view, at(view, '\\begin{tabular}'));
    expect(gridOf(view)).toBeNull();
    expect(drawnText(view)).toContain('a & b \\\\');
    await cursor(view, at(view, 'c & d') + 1);
    expect(gridOf(view)).toBeNull();
    await cursor(view, at(view, 'After.') + 2);
    expect(gridOf(view)).not.toBeNull();
    // The end of the line above it does not touch it.
    await cursor(view, at(view, 'Before.') + 'Before.'.length);
    expect(gridOf(view)).not.toBeNull();
  });

  it('a collaborator’s cursor inside it does not show its source', async () => {
    const text = doc(T1);
    const inside = text.indexOf('b \\\\');
    const { view } = await visual(text, { remoteCursors: cursors([{ id: 'bob', name: 'Bob', color: '#1c7ed6', anchor: inside, head: inside }]) });
    await frames();
    expect(gridOf(view)).not.toBeNull();
  });

  it.each([
    ['a comment', (from: number): ReviewMark => ({ kind: 'comment', id: 'c', from, to: from + 1, author: 'Ada', color: '#d9480f' })],
    ['a tracked insertion', (from: number): ReviewMark => ({ kind: 'insert', id: 'i', from, to: from + 1, author: 'Ada', color: '#d9480f' })],
    ['a tracked deletion', (from: number): ReviewMark => ({ kind: 'delete', id: 'd', from, to: from, text: 'x', author: 'Ada', color: '#d9480f' })],
  ])('%s inside it shows it as source', async (_, mark) => {
    const text = doc(T1);
    const { view } = await visual(text, { reviewMarks: marks([mark(text.indexOf('b \\\\'))]) });
    await expect.poll(() => gridOf(view)).toBeNull();
    expect(drawnText(view)).toContain('\\begin{tabular}');
  });

  it('a diagnostic on one of its lines shows it as source', async () => {
    const { view } = await visual(doc(T1), { diagnostics: [{ line: 3, severity: 'error', message: 'Misplaced alignment tab' }] });
    await expect.poll(() => gridOf(view)).toBeNull();
  });

  it('read-only: drawn wherever the cursor is, no toolbar, marked read-only', async () => {
    const { view } = await visual(doc(T1), { readOnly: true });
    await cursor(view, at(view, 'a & b'));
    const grid = gridOf(view);
    expect(grid).not.toBeNull();
    expect(grid?.getAttribute('aria-readonly')).toBe('true');
    expect(view.contentDOM.querySelector('.cm-ol-tableToolbar')).toBeNull();
  });

  it('Backspace after it and Delete before it show its source, deleting nothing', async () => {
    const text = doc(T1);
    const { view } = await visual(text);
    await cursor(view, at(view, 'After.'));
    view.focus();
    await userEvent.keyboard('{Backspace}');
    await frames();
    expect(view.state.doc.toString()).toBe(text);
    expect(gridOf(view)).toBeNull();
    await cursor(view, at(view, 'Before.') + 'Before.'.length);
    expect(gridOf(view)).not.toBeNull();
    view.focus();
    await userEvent.keyboard('{Delete}');
    await frames();
    expect(view.state.doc.toString()).toBe(text);
    expect(gridOf(view)).toBeNull();
  });

  it('drawing it, moving through it and switching back change no character', async () => {
    const text = doc(T1);
    const b = recordingBinding(text);
    const { view, rerender } = await mount({ binding: b.extension }, { height: 400 });
    await expect.poll(() => view.state.doc.toString()).toBe(text);
    await rerender({ binding: b.extension, mode: 'visual' });
    await expect.poll(() => gridOf(view)).not.toBeNull();
    view.focus();
    for (let pos = 0; pos <= view.state.doc.length; pos += 3) await cursor(view, pos);
    await rerender({ binding: b.extension, mode: 'source' });
    await frames();
    expect(view.state.doc.toString()).toBe(text);
    expect(b.changes).toHaveLength(0);
  });

  it('a hidden editor builds nothing; shown, it draws the grid', async () => {
    const { view, rerender, screen } = await mount({ initialText: doc(T1) }, { height: 400 });
    const box = screen.container.querySelector<HTMLElement>(':scope > div');
    if (!box) throw new Error('no container');
    box.style.display = 'none';
    await frames();
    const draws = tableStats.draws;
    const reads = tableReadStats.reads;
    await rerender({ mode: 'visual' });
    await frames();
    expect(tableStats.draws).toBe(draws);
    expect(tableReadStats.reads).toBe(reads);
    expect(gridOf(view)).toBeNull();
    box.style.display = '';
    await expect.poll(() => gridOf(view)).not.toBeNull();
  });
});

describe('cost', () => {
  function big(rows: number): string {
    const body: string[] = [R`\begin{tabular}{|l|r|l|}`, R`\hline`];
    for (let i = 0; i < rows; i++) body.push(R`Row ${i} & ${i * 7} & \textbf{x${i}} \\`);
    body.push(R`\hline`, R`\end{tabular}`);
    return body.join('\n');
  }

  it('a 200-row table draws within its budget; a keystroke outside it does not draw or read it again', async () => {
    const table = big(200);
    const { view } = await visual(doc(table), {}, { height: 600 });
    await expect.poll(() => gridOf(view)?.querySelectorAll('tr').length).toBe(200);
    expect(tableStats.lastDrawMs).toBeLessThan(150);
    expect(visualStats.lastBuildMs).toBeLessThan(100);
    const grid = gridOf(view);
    const draws = tableStats.draws;
    const reads = tableReadStats.reads;
    for (let i = 0; i < 5; i++) {
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'x' }, selection: { anchor: view.state.doc.length + 1 }, userEvent: 'input.type' });
      await frames();
    }
    expect(gridOf(view)).toBe(grid);
    expect(tableStats.draws).toBe(draws);
    expect(tableReadStats.reads).toBe(reads);
    // Typing before it moves it without drawing it again either.
    view.dispatch({ changes: { from: 0, insert: 'y' }, userEvent: 'input.type' });
    await frames();
    expect(gridOf(view)).toBe(grid);
    expect(tableStats.draws).toBe(draws);
  });

  it('a cursor move outside it costs no more with the table than without', async () => {
    const { view } = await visual(doc(big(200)), {}, { height: 600 });
    await cursor(view, 2);
    expect(visualStats.lastSelectionMs).toBeLessThan(16);
    expect(isHidden(view, at(view, '\\begin{tabular}'), at(view, '\\end{tabular}'))).toBe(true);
  });
});
