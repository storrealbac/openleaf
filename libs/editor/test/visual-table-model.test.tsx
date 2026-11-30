import { parseTabular, type Tabular } from '@core/domain';
import { describe, expect, it } from 'vitest';
import { apply, cellRefusal, editsInOrder, planAction, rectOf } from '../src/visual/table/actions';
import { cellAt, cellView, headerRow, multicolumnAlign, multicolumnBars, readTable } from '../src/visual/table/model';
import { ENGLISH_TABLE_TEXTS, tableTextsFrom, tableTextsSample } from '../src/visual/table/texts';

/*
 * The table editor's pure parts (M4h Part 2, Task 7): what a cell shows, when the first row is
 * a header, which tables are drawn and why the others are not, the selection rectangle, and the
 * toolbar's plans as edits of parseTabular's model. Written without being run (see the task's
 * report): the organizer runs them.
 */

const R = String.raw;
const lines = (...l: string[]): string => l.join('\n');
const T1 = lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`);
const T2 = lines(R`\begin{tabular}{|l|c|}`, R`\hline`, R`a & b \\`, R`\hline`, R`c & d \\`, R`\hline`, R`\end{tabular}`);
const MC = R`\begin{tabular}{lll}\multicolumn{2}{c}{ab} & c \\ x & y & z\end{tabular}`;

function table(s: string): Tabular {
  const t = parseTabular(s, 0);
  if ('reason' in t) throw new Error(`unsupported: ${t.reason}`);
  return t;
}

const plain = (text: string) => ({ text, bold: false, italic: false, underline: false, mono: false, smallCaps: false });

describe('what a cell shows', () => {
  it('plain text, escapes and ties as text; LaTeX dashes and quotes', () => {
    expect(cellView('Total')).toEqual({ runs: [plain('Total')] });
    expect(cellView(R`a \& b \% c \$ \# \_ \{ \}`)).toEqual({ runs: [plain('a & b % c $ # _ { }')] });
    expect(cellView('a~b')).toEqual({ runs: [plain('a b')] });
    expect(cellView("1--2 and ``q'' ---")).toEqual({ runs: [plain('1–2 and “q” —')] });
    expect(cellView('')).toEqual({ runs: [] });
    expect(cellView('a   b\n c')).toEqual({ runs: [plain('a b c')] });
  });

  it('the six text styles, nested, as their text with the style', () => {
    expect(cellView(R`\textbf{Name}`)).toEqual({ runs: [{ ...plain('Name'), bold: true }] });
    expect(cellView(R`x \emph{y} z`)).toEqual({ runs: [plain('x '), { ...plain('y'), italic: true }, plain(' z')] });
    expect(cellView(R`\textbf{\textit{both}}`)).toEqual({ runs: [{ ...plain('both'), bold: true, italic: true }] });
    expect(cellView(R`\underline{u}\texttt{t}\textsc{s}\textit{i}`)).toEqual({
      runs: [{ ...plain('u'), underline: true }, { ...plain('t'), mono: true }, { ...plain('s'), smallCaps: true }, { ...plain('i'), italic: true }],
    });
  });

  it('anything else: the whole cell as its source', () => {
    for (const text of ['$x^2$', R`\foo{z}`, R`\textbf x`, R`\textbf{a`, '{grouped}', 'a_b', R`\\`, R`\textcolor{red}{x}`, R`\cite{k}`, '% comment']) {
      expect(cellView(text), text).toEqual({ source: text.replace(/\s+/g, ' ').trim() });
    }
  });

  it('long text is cut with an ellipsis; markup in a cell is text, never markup', () => {
    const long = 'x'.repeat(1000);
    const v = cellView(long);
    expect('runs' in v && v.runs[0]?.text.length).toBe(301);
    expect(cellView('<img src=x onerror=alert(1)>')).toEqual({ runs: [plain('<img src=x onerror=alert(1)>')] });
  });
});

describe('the header row', () => {
  it('booktabs: \\toprule above it and \\midrule under it', () => {
    const s = lines(R`\begin{tabular}{ll}`, R`\toprule`, R`Name & Value \\`, R`\midrule`, R`x & 1 \\`, R`\bottomrule`, R`\end{tabular}`);
    expect(headerRow(s, table(s))).toBe(true);
  });

  it('a rule under it and every non-empty cell bold', () => {
    const s = lines(R`\begin{tabular}{lll}`, R`\textbf{A} & \textbf{B} & \\`, R`\hline`, R`1 & 2 & 3 \\`, R`\end{tabular}`);
    expect(headerRow(s, table(s))).toBe(true);
  });

  it('not guessed: no rule under it, a cell not bold, one row only, a rule above only', () => {
    expect(headerRow(T1, table(T1))).toBe(false);
    expect(headerRow(T2, table(T2))).toBe(false);
    const notAllBold = lines(R`\begin{tabular}{ll}`, R`\textbf{A} & B \\`, R`\hline`, R`1 & 2 \\`, R`\end{tabular}`);
    expect(headerRow(notAllBold, table(notAllBold))).toBe(false);
    const oneRow = lines(R`\begin{tabular}{l}`, R`\textbf{A} \\`, R`\hline`, R`\end{tabular}`);
    expect(headerRow(oneRow, table(oneRow))).toBe(false);
    const empty = lines(R`\begin{tabular}{ll}`, R` & \\`, R`\hline`, R`1 & 2 \\`, R`\end{tabular}`);
    expect(headerRow(empty, table(empty))).toBe(false);
  });
});

describe('which tables are drawn', () => {
  it('tabular, tabular* and tabularx read by parseTabular', () => {
    expect(readTable(T1)?.kind).toBe('table');
    expect(readTable(R`\begin{tabular*}{\textwidth}{ll}a & b\end{tabular*}`)?.kind).toBe('table');
    expect(readTable(R`\begin{tabularx}{\linewidth}{lX}a & b\end{tabularx}`)?.kind).toBe('table');
  });

  it('array, longtable and other environments: not this editor’s (null)', () => {
    expect(readTable(R`\begin{array}{cc}1 & 2\end{array}`)).toBeNull();
    expect(readTable(R`\begin{longtable}{ll}a & b\end{longtable}`)).toBeNull();
    expect(readTable(R`\begin{itemize}\item x\end{itemize}`)).toBeNull();
  });

  it.each([
    ['nested', R`\begin{tabular}{l}\begin{tabular}{l}x\end{tabular}\end{tabular}`],
    ['multirow', R`\begin{tabular}{ll}\multirow{2}{*}{x} & y \\ & z\end{tabular}`],
    ['unknown-column', R`\begin{tabular}{lS}a & 1\end{tabular}`],
    ['unbalanced', R`\begin{tabular}{ll}a & b & c\end{tabular}`],
    ['verbatim', R`\begin{tabular}{l}\begin{verbatim}x\end{verbatim}\end{tabular}`],
    ['too-large', R`\begin{tabular}{${'l'.repeat(101)}}a\end{tabular}`],
  ])('%s: unsupported with that reason', (reason, source) => {
    expect(readTable(source)).toEqual({ kind: 'unsupported', reason });
  });

  it('a source the reader ends elsewhere than the grammar is not certain: unbalanced', () => {
    expect(readTable(`${T1} trailing`)).toEqual({ kind: 'unsupported', reason: 'unbalanced' });
  });

  it('reads each source once (a keystroke elsewhere reads nothing again)', () => {
    const s = R`\begin{tabular}{l}once\end{tabular}`;
    const first = readTable(s);
    expect(readTable(s)).toBe(first);
  });
});

describe('cells by logical column, and \\multicolumn specifications', () => {
  it('a merged cell covers its columns', () => {
    const t = table(MC);
    expect(cellAt(t, 0, 0)?.start).toBe(0);
    expect(cellAt(t, 0, 1)?.start).toBe(0);
    expect(cellAt(t, 0, 2)?.cell.text).toBe('c');
    expect(cellAt(t, 2, 0)).toBeNull();
  });

  it('bars and alignment of a \\multicolumn', () => {
    expect(multicolumnBars('|c|')).toEqual({ left: 1, right: 1 });
    expect(multicolumnBars('c||')).toEqual({ left: 0, right: 2 });
    expect(multicolumnBars('l')).toEqual({ left: 0, right: 0 });
    expect(multicolumnAlign('|r|')).toBe('r');
    expect(multicolumnAlign('p{2cm}')).toBe('p');
    expect(multicolumnAlign('>{\\bfseries}c')).toBe('c');
  });
});

describe('the selection', () => {
  it('a rectangle between two places, widened to whole merged cells', () => {
    const t = table(MC);
    expect(rectOf(t, { row: 1, column: 1 }, { row: 1, column: 1 })).toEqual({ r0: 1, r1: 1, c0: 1, c1: 1 });
    expect(rectOf(t, { row: 1, column: 1 }, { row: 0, column: 1 })).toEqual({ r0: 0, r1: 1, c0: 0, c1: 1 });
    expect(rectOf(t, { row: 0, column: 2 }, { row: 1, column: 2 })).toEqual({ r0: 0, r1: 1, c0: 2, c1: 2 });
    expect(rectOf(t, { row: 5, column: -3 }, { row: 0, column: 9 })).toEqual({ r0: 0, r1: 1, c0: 0, c1: 2 });
  });
});

describe('several edits as one set of changes', () => {
  it('each edit reads the table again; the changes are the smallest, of the original source', () => {
    const changes = editsInOrder(T1, [
      { kind: 'set-column-border', column: 0, side: 'left', on: true },
      { kind: 'set-column-border', column: 0, side: 'right', on: true },
    ]);
    expect(changes).toEqual([
      { from: 16, to: 16, insert: '|' },
      { from: 17, to: 17, insert: '|' },
    ]);
    expect(apply(T1, changes ?? []).split('\n')[0]).toBe(R`\begin{tabular}{|l|c}`);
  });

  it('two rows deleted from the bottom up; refused as a whole when one edit is', () => {
    const three = lines(R`\begin{tabular}{l}`, R`a \\`, R`b \\`, R`c \\`, R`\end{tabular}`);
    const changes = editsInOrder(three, [
      { kind: 'delete-row', at: 1 },
      { kind: 'delete-row', at: 0 },
    ]);
    expect(apply(three, changes ?? [])).toBe(lines(R`\begin{tabular}{l}`, R`c \\`, R`\end{tabular}`));
    expect(editsInOrder(T1, [{ kind: 'insert-row', at: 0 }, { kind: 'set-cell', row: 0, column: 0, text: 'x & y' }])).toBeNull();
    expect(editsInOrder(T1, [])).toEqual([]);
  });
});

describe('the toolbar’s plans', () => {
  const at00 = { row: 0, column: 0 };
  const one = { r0: 0, r1: 0, c0: 0, c1: 0 };
  const plan = (s: string, rect: { r0: number; r1: number; c0: number; c1: number }, focus: { row: number; column: number }, action: Parameters<typeof planAction>[4]) =>
    planAction(s, table(s), rect, focus, action, ENGLISH_TABLE_TEXTS);
  const after = (s: string, rect: { r0: number; r1: number; c0: number; c1: number }, focus: { row: number; column: number }, action: Parameters<typeof planAction>[4]) => {
    const p = plan(s, rect, focus, action);
    if (!p.ok) throw new Error(`refused: ${p.refusal}`);
    return apply(s, p.changes);
  };

  it.each([
    ['rowAbove', lines(R`\begin{tabular}{lc}`, R` &  \\`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`)],
    ['rowBelow', lines(R`\begin{tabular}{lc}`, R`a & b \\`, R` &  \\`, R`c & d \\`, R`\end{tabular}`)],
    ['columnLeft', lines(R`\begin{tabular}{llc}`, R`& a & b \\`, R`& c & d \\`, R`\end{tabular}`)],
    ['columnRight', lines(R`\begin{tabular}{llc}`, R`a & & b \\`, R`c & & d \\`, R`\end{tabular}`)],
    ['deleteRow', lines(R`\begin{tabular}{lc}`, R`c & d \\`, R`\end{tabular}`)],
    ['deleteColumn', lines(R`\begin{tabular}{c}`, R`b \\`, R`d \\`, R`\end{tabular}`)],
    ['alignCenter', lines(R`\begin{tabular}{cc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`)],
    ['alignRight', lines(R`\begin{tabular}{rc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`)],
    ['bordersOn', lines(R`\begin{tabular}{|l|c}`, R`\hline`, R`a & b \\`, R`\hline`, R`c & d \\`, R`\end{tabular}`)],
  ] as const)('%s on the first cell of T1', (action, expected) => {
    expect(after(T1, one, at00, action)).toBe(expected);
  });

  it('borders off, merge and split', () => {
    expect(after(T2, one, at00, 'bordersOff')).toBe(lines(R`\begin{tabular}{lc|}`, R`a & b \\`, R`c & d \\`, R`\hline`, R`\end{tabular}`));
    expect(after(T1, { r0: 0, r1: 0, c0: 0, c1: 1 }, at00, 'merge')).toBe(lines(R`\begin{tabular}{lc}`, R`\multicolumn{2}{l}{a b} \\`, R`c & d \\`, R`\end{tabular}`));
    const merged = lines(R`\begin{tabular}{lc}`, R`\multicolumn{2}{l}{a b} \\`, R`c & d \\`, R`\end{tabular}`);
    expect(after(merged, { r0: 0, r1: 0, c0: 0, c1: 1 }, at00, 'split')).toBe(lines(R`\begin{tabular}{lc}`, R`a b & \\`, R`c & d \\`, R`\end{tabular}`));
  });

  it('where the focus goes after each, and what is announced', () => {
    const p = plan(T1, { r0: 1, r1: 1, c0: 1, c1: 1 }, { row: 1, column: 1 }, 'rowBelow');
    expect(p).toMatchObject({ ok: true, focus: { row: 2, column: 1 }, announce: 'Row 3 added' });
    expect(plan(T1, one, at00, 'columnRight')).toMatchObject({ ok: true, focus: { row: 0, column: 1 }, announce: 'Column 2 added' });
    expect(plan(T1, { r0: 0, r1: 0, c0: 1, c1: 1 }, { row: 0, column: 1 }, 'deleteColumn')).toMatchObject({ ok: true, focus: { row: 0, column: 0 }, announce: 'Column 2 deleted' });
    const three = lines(R`\begin{tabular}{l}`, R`a \\`, R`b \\`, R`c \\`, R`\end{tabular}`);
    expect(plan(three, { r0: 0, r1: 1, c0: 0, c1: 0 }, at00, 'deleteRow')).toMatchObject({ ok: true, announce: 'Rows 1 to 2 deleted', focus: { row: 0, column: 0 } });
  });

  it('refused, with the reason the button shows', () => {
    expect(plan(T1, { r0: 0, r1: 1, c0: 0, c1: 0 }, at00, 'deleteRow')).toEqual({ ok: false, refusal: 'onlyRow' });
    expect(plan(T1, { r0: 0, r1: 0, c0: 0, c1: 1 }, at00, 'deleteColumn')).toEqual({ ok: false, refusal: 'onlyColumn' });
    expect(plan(MC, { r0: 1, r1: 1, c0: 0, c1: 0 }, { row: 1, column: 0 }, 'deleteColumn')).toEqual({ ok: false, refusal: 'mergedInTheWay' });
    expect(plan(MC, { r0: 1, r1: 1, c0: 1, c1: 1 }, { row: 1, column: 1 }, 'columnLeft')).toEqual({ ok: false, refusal: 'mergedInTheWay' });
    const p = R`\begin{tabular}{p{2cm}l}a&b\end{tabular}`;
    expect(plan(p, one, at00, 'alignLeft')).toEqual({ ok: false, refusal: 'widthColumn' });
    expect(plan(T1, one, at00, 'merge')).toEqual({ ok: false, refusal: 'twoCellsToMerge' });
    expect(plan(T1, { r0: 0, r1: 1, c0: 0, c1: 1 }, at00, 'merge')).toEqual({ ok: false, refusal: 'oneRowToMerge' });
    expect(plan(T1, one, at00, 'split')).toEqual({ ok: false, refusal: 'notMerged' });
    expect(plan(T2, { r0: 0, r1: 1, c0: 0, c1: 1 }, at00, 'bordersOn')).toEqual({ ok: false, refusal: 'alreadyOn' });
    expect(plan(T1, one, at00, 'bordersOff')).toEqual({ ok: false, refusal: 'alreadyOff' });
  });
});

describe('why a cell’s text is not saved', () => {
  it.each([
    ['x & y', 'ampersand'],
    [R`x \\ y`, 'rowEnd'],
    ['{x', 'braces'],
    ['x}', 'braces'],
    [R`x\end{tabular}`, 'shape'],
    [R`{a & b}`, 'shape'],
  ] as const)('%s: %s', (text, why) => {
    expect(cellRefusal(text)).toBe(why);
  });
});

describe('the texts', () => {
  it('every catalog key is read from visualTable, with its variables', () => {
    const asked: string[] = [];
    const texts = tableTextsFrom((key, vars) => {
      asked.push(key);
      return `${key}${vars ? JSON.stringify(vars) : ''}`;
    });
    tableTextsSample(texts);
    expect(asked.every((k) => k.startsWith('visualTable.'))).toBe(true);
    expect(texts.cellEditor(2, 3)).toBe('visualTable.cellEditor{"row":2,"column":3}');
    expect(texts.reason('unknown-column')).toBe('visualTable.reasons.unknownColumn');
    expect(texts.reason('too-large')).toBe('visualTable.reasons.tooLarge');
    expect(texts.action('alignCenter')).toBe('visualTable.actions.alignCenter');
  });
});
