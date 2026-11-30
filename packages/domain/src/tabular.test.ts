// Each rule of tabular.ts with its test. Every expected value is worked out by
// hand from the source written next to it (offsets are UTF-16 code units).
import { describe, expect, it } from 'vitest';
import { MAX_TABULAR_COLUMNS, MAX_TABULAR_ROWS, editTabular, parseTabular, type SourceChange, type Tabular, type TabularEdit } from './tabular';

const lines = (...l: string[]): string => l.join('\n');
const R = String.raw;

function read(s: string, at = 0): Tabular {
  const t = parseTabular(s, at);
  if ('reason' in t) throw new Error(`unsupported: ${t.reason} at ${t.at}`);
  return t;
}
const texts = (t: Tabular): string[][] => t.rows.map((r) => r.cells.map((c) => c.text));

/** Every cell's offsets give back its text. */
function positionsHold(s: string, t: Tabular): void {
  for (const r of t.rows) for (const c of r.cells) expect(s.slice(c.from, c.to)).toBe(c.text);
  expect(s.slice(t.spec.from, t.spec.to)).toBe(t.spec.text);
}

function applyChanges(s: string, changes: readonly SourceChange[]): string {
  let out = '';
  let p = 0;
  for (const c of changes) {
    expect(c.from).toBeGreaterThanOrEqual(p);
    expect(c.to).toBeGreaterThanOrEqual(c.from);
    out += s.slice(p, c.from) + c.insert;
    p = c.to;
  }
  return out + s.slice(p);
}

/** The source after the edit (null when refused); the result must read back as a table. */
function edited(s: string, edit: TabularEdit, at = 0): string | null {
  const changes = editTabular(s, read(s, at), edit);
  if (changes === null) return null;
  const out = applyChanges(s, changes);
  positionsHold(out, read(out, at));
  return out;
}

// \begin{tabular}{lc} is 19 characters: the spec is at 16..18, line 1 starts at 20.
//  a(20) &(22) b(24) \\(26,27)   newline 28   c(29) &(31) d(33) \\(35,36)   newline 37   \end{tabular}(38..50)
const T1 = lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`);

// \begin{tabular}{|l|c|} is 22 characters.
//  \hline 23..28 | a & b \\ 30..37 | \hline 39..44 | c & d \\ 46..53 | \hline 55..60 | \end 62..74
const T2 = lines(R`\begin{tabular}{|l|c|}`, R`\hline`, R`a & b \\`, R`\hline`, R`c & d \\`, R`\hline`, R`\end{tabular}`);

// \multicolumn at 20..31, {2} 32..34, {c} 35..37, { 38, ab 39..40, } 41, & 43, c 45, \\ 47..48, x 50, y 54, z 58, \end 59
const MC = R`\begin{tabular}{lll}\multicolumn{2}{c}{ab} & c \\ x & y & z\end{tabular}`;

const cell = (from: number, to: number, text: string) => ({ from, to, text, colSpan: 1, multicolumn: null });
const col = (align: 'l' | 'c' | 'r' | 'p', width: string | null = null, borderLeft = 0, borderRight = 0) => ({ align, width, borderLeft, borderRight });

describe('parseTabular: what is read', () => {
  it('a simple table: offsets, spec, columns, rows and cells', () => {
    expect(parseTabular(T1, 0)).toEqual({
      from: 0,
      to: 51,
      environment: 'tabular',
      spec: { from: 16, to: 18, text: 'lc' },
      columns: [col('l'), col('c')],
      rows: [
        { from: 20, to: 28, borderTop: 'none', borderBottom: 'none', cells: [cell(20, 21, 'a'), cell(24, 25, 'b')] },
        { from: 29, to: 37, borderTop: 'none', borderBottom: 'none', cells: [cell(29, 30, 'c'), cell(33, 34, 'd')] },
      ],
    });
  });

  it('finds the table from any offset inside its \\begin{tabular}, and only there', () => {
    for (const at of [0, 1, 6, 7, 14]) expect(read(T1, at).from).toBe(0);
    expect(parseTabular(T1, 15)).toEqual({ reason: 'not-a-table', at: 15 });
    expect(parseTabular(T1, 20)).toEqual({ reason: 'not-a-table', at: 20 });
    const s = `Some text ${T1}`;
    expect(read(s, 10).from).toBe(10);
    expect(read(s, 12).to).toBe(61);
  });

  it('not a table: another environment, a comment, an escaped backslash, an offset out of range', () => {
    expect(parseTabular(R`\begin{table}x\end{table}`, 0)).toEqual({ reason: 'not-a-table', at: 0 });
    expect(parseTabular(R`% \begin{tabular}{l}x\end{tabular}`, 2)).toEqual({ reason: 'not-a-table', at: 2 });
    expect(parseTabular(R`\\begin{tabular}{l}x\end{tabular}`, 1)).toEqual({ reason: 'not-a-table', at: 1 });
    expect(parseTabular(R`\beginning{tabular}{l}x\end{tabular}`, 0)).toEqual({ reason: 'not-a-table', at: 0 });
    for (const at of [-1, 1000, 1.5, Number.NaN]) expect(parseTabular(T1, at)).toEqual({ reason: 'not-a-table', at });
    expect(parseTabular('', 0)).toEqual({ reason: 'not-a-table', at: 0 });
  });

  it('the four environments, with their width and position arguments', () => {
    const star = read(R`\begin{tabular*}{\textwidth}{@{\extracolsep{\fill}}lr}a & b\end{tabular*}`);
    expect(star.environment).toBe('tabular*');
    expect(star.spec.text).toBe(R`@{\extracolsep{\fill}}lr`);
    expect(star.columns).toEqual([col('l'), col('r')]);
    expect(texts(star)).toEqual([['a', 'b']]);

    const x = read(R`\begin{tabularx}{0.5\linewidth}[t]{lX}a & b\end{tabularx}`);
    expect(x.environment).toBe('tabularx');
    expect(x.columns).toEqual([col('l'), col('p')]);

    const arr = read(R`\begin{array}[c]{cc}1 & 2\\3 & 4\end{array}`);
    expect(arr.environment).toBe('array');
    expect(texts(arr)).toEqual([['1', '2'], ['3', '4']]);

    const pos = read(R`\begin{tabular}[t]{l}x\end{tabular}`);
    expect(pos.spec).toEqual({ from: 19, to: 20, text: 'l' });
  });

  it('spec: borders, p m b widths, >{} <{} @{} and spaces', () => {
    const t = read(R`\begin{tabular}{|>{\bfseries}l<{\,}|p{2cm}m{1cm} b{3em}@{}c||}x\end{tabular}`);
    expect(t.columns).toEqual([col('l', null, 1, 1), col('p', '2cm'), col('p', '1cm'), col('p', '3em'), col('c', null, 0, 2)]);
    expect(texts(t)).toEqual([['x']]);
  });

  it('spec: *{n}{..} is expanded, also nested', () => {
    const t = read(R`\begin{tabular}{|*{3}{c|}}a&b&c\end{tabular}`);
    expect(t.columns).toEqual([col('c', null, 1, 1), col('c', null, 0, 1), col('c', null, 0, 1)]);
    expect(texts(t)).toEqual([['a', 'b', 'c']]);
    expect(read(R`\begin{tabular}{*{2}{*{2}{l}}}x\end{tabular}`).columns).toHaveLength(4);
    expect(read(R`\begin{tabular}{*{0}{l}r}x\end{tabular}`).columns).toEqual([col('r')]);
  });

  it('spec: line breaks and comments inside it', () => {
    const t = read(lines(R`\begin{tabular}{l % first column`, R`  c}`, R`a & b`, R`\end{tabular}`));
    expect(t.columns).toEqual([col('l'), col('c')]);
    expect(texts(t)).toEqual([['a', 'b']]);
  });

  it('row ends: \\\\[..], \\\\*, \\tabularnewline, and a last row without one', () => {
    const s = R`\begin{tabular}{ll}a & b \\[2pt] c & d \\* e & f \tabularnewline g & h\end{tabular}`;
    const t = read(s);
    expect(texts(t)).toEqual([['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']]);
    expect(t.rows[0]?.to).toBe(32);
    expect(t.rows[1]?.from).toBe(33);
    positionsHold(s, t);
  });

  it('\\\\ followed by a line that starts with [ takes it as its option, as LaTeX does', () => {
    const t = read(lines(R`\begin{tabular}{ll}`, R`a & b \\`, R`[x] & y`, R`\end{tabular}`));
    expect(texts(t)).toEqual([['a', 'b'], ['', 'y']]);
  });

  it('& and \\\\ inside braces, \\verb, a comment, math with braces or an environment end nothing; \\& is text', () => {
    const s = lines(
      R`\begin{tabular}{ll}`,
      '\\shortstack{a\\\\b} & ${x \\\\ y}$ \\\\',
      R`\verb|&\\| & a \& b \\`,
      R`a % & \\ not here`,
      R`  & $\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}$ \\`,
      R`\end{tabular}`,
    );
    const t = read(s);
    expect(texts(t)).toEqual([
      [R`\shortstack{a\\b}`, '${x \\\\ y}$'],
      [R`\verb|&\\|`, R`a \& b`],
      ['a', R`$\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}$`],
    ]);
    positionsHold(s, t);
  });

  it('a cell holding text over several lines keeps its inner comments and line breaks', () => {
    const s = lines(R`\begin{tabular}{ll}`, R`first % note`, R`  second & b \\`, R`\end{tabular}`);
    expect(texts(read(s))).toEqual([[lines('first % note', '  second'), 'b']]);
  });

  it('empty cells and an empty row: where an empty cell is', () => {
    // a(20) &(22) &(25) c(27) \\(29) \\(32) &(35) b(37) &(39) \end(40)
    const s = R`\begin{tabular}{lll}a &  & c \\ \\ & b &\end{tabular}`;
    expect(read(s).rows).toEqual([
      { from: 20, to: 31, borderTop: 'none', borderBottom: 'none', cells: [cell(20, 21, 'a'), cell(24, 24, ''), cell(27, 28, 'c')] },
      { from: 32, to: 34, borderTop: 'none', borderBottom: 'none', cells: [cell(32, 32, '')] },
      { from: 35, to: 40, borderTop: 'none', borderBottom: 'none', cells: [cell(35, 35, ''), cell(37, 38, 'b'), cell(40, 40, '')] },
    ]);
  });

  it('\\hline: the top border of the row below; after the last row, its bottom border', () => {
    const t = read(T2);
    expect(t.columns).toEqual([col('l', null, 1, 1), col('c', null, 0, 1)]);
    expect(t.rows.map((r) => [r.borderTop, r.borderBottom])).toEqual([
      ['hline', 'none'],
      ['hline', 'hline'],
    ]);
    expect(t.rows.map((r) => [r.from, r.to])).toEqual([
      [30, 38],
      [46, 54],
    ]);
    expect(read(R`\begin{tabular}{l}\hline\hline x \\\end{tabular}`).rows[0]?.borderTop).toBe('hline');
  });

  it('booktabs rules are "rule"; \\cline, \\cmidrule and \\addlinespace are kept and are no border', () => {
    const b = read(lines(R`\begin{tabular}{ll}`, R`\toprule`, R`x & y \\`, R`\midrule[1pt]`, R`1 & 2 \\`, R`\bottomrule`, R`\end{tabular}`));
    expect(b.rows.map((r) => [r.borderTop, r.borderBottom])).toEqual([
      ['rule', 'none'],
      ['rule', 'rule'],
    ]);
    const s = lines(R`\begin{tabular}{ll}`, R`\cmidrule(lr){1-2} a & b \\`, R`\cline{1-1}\addlinespace[2pt] c & d \\`, R`\end{tabular}`);
    const c = read(s);
    expect(texts(c)).toEqual([['a', 'b'], ['c', 'd']]);
    expect(c.rows.map((r) => r.borderTop)).toEqual(['none', 'none']);
    expect(c.rows[0]?.from).toBe(s.indexOf('a &'));
  });

  it('a rule after content in a row is cell text', () => {
    expect(texts(read(R`\begin{tabular}{ll}a \hline & b\end{tabular}`))).toEqual([[R`a \hline`, 'b']]);
  });

  it('\\multicolumn: its content, span and spec', () => {
    const t = read(MC);
    expect(t.rows).toEqual([
      {
        from: 20,
        to: 49,
        borderTop: 'none',
        borderBottom: 'none',
        cells: [
          { from: 39, to: 41, text: 'ab', colSpan: 2, multicolumn: { spec: 'c' } },
          { from: 45, to: 46, text: 'c', colSpan: 1, multicolumn: null },
        ],
      },
      { from: 50, to: 59, borderTop: 'none', borderBottom: 'none', cells: [cell(50, 51, 'x'), cell(54, 55, 'y'), cell(58, 59, 'z')] },
    ]);
    const spaced = read(R`\begin{tabular}{ll}\multicolumn {2} {|c|} { wide } \\\end{tabular}`);
    // \multicolumn 19..30, {2} 32..34, {|c|} 36..40, { 42, wide 44..47
    expect(spaced.rows[0]?.cells).toEqual([{ from: 44, to: 48, text: 'wide', colSpan: 2, multicolumn: { spec: '|c|' } }]);
    const empty = read(R`\begin{tabular}{ll}\multicolumn{1}{c}{} & b\end{tabular}`);
    expect(empty.rows[0]?.cells[0]).toEqual({ from: 38, to: 38, text: '', colSpan: 1, multicolumn: { spec: 'c' } });
  });

  it('offsets are UTF-16 code units: a character outside the basic plane before the table, CRLF line ends', () => {
    const s = `${String.fromCodePoint(0x1f600)} ${R`\begin{tabular}{l}`}\r\n${R`x \\`}\r\n${R`\end{tabular}`}`;
    expect(parseTabular(s, 3)).toEqual({
      from: 3,
      to: 42,
      environment: 'tabular',
      spec: { from: 19, to: 20, text: 'l' },
      columns: [col('l')],
      rows: [{ from: 23, to: 27, borderTop: 'none', borderBottom: 'none', cells: [cell(23, 24, 'x')] }],
    });
    const crlf = T2.replace(/\n/g, '\r\n');
    const t = read(crlf);
    expect(texts(t)).toEqual([['a', 'b'], ['c', 'd']]);
    positionsHold(crlf, t);
  });

  it('a table with no row, and a cell of a megabyte', () => {
    expect(read(R`\begin{tabular}{ll}\end{tabular}`).rows).toEqual([]);
    expect(read(R`\begin{tabular}{ll}\hline\end{tabular}`).rows).toEqual([]);
    const big = 'a'.repeat(1_000_000);
    expect(texts(read(`${R`\begin{tabular}{l}`}${big}${R`\end{tabular}`}`))).toEqual([[big]]);
  });

  it(`up to ${MAX_TABULAR_COLUMNS} columns and ${MAX_TABULAR_ROWS} rows`, () => {
    expect(read(`\\begin{tabular}{${'l'.repeat(MAX_TABULAR_COLUMNS)}}x\\end{tabular}`).columns).toHaveLength(MAX_TABULAR_COLUMNS);
    expect(read(`\\begin{tabular}{l}${'x \\\\'.repeat(MAX_TABULAR_ROWS)}\\end{tabular}`).rows).toHaveLength(MAX_TABULAR_ROWS);
  });
});

describe('parseTabular: what is returned as unsupported', () => {
  it('nested: a table inside a cell, also inside braces', () => {
    expect(parseTabular(R`\begin{tabular}{ll}a & \begin{tabular}{l}x\end{tabular}\end{tabular}`, 0)).toEqual({ reason: 'nested', at: 23 });
    expect(parseTabular(R`\begin{tabular}{l}{\begin{array}{c}x\end{array}}\end{tabular}`, 0)).toEqual({ reason: 'nested', at: 19 });
  });

  it('multirow', () => {
    expect(parseTabular(R`\begin{tabular}{ll}\multirow{2}{*}{x} & b\end{tabular}`, 0)).toEqual({ reason: 'multirow', at: 19 });
    expect(parseTabular(R`\begin{tabular}{ll}a & {\multirow{2}{*}{x}}\end{tabular}`, 0)).toEqual({ reason: 'multirow', at: 24 });
  });

  it('unknown-column: an unknown letter, a lone >{} or <{}, an empty spec, a \\multicolumn spec of more than one column', () => {
    expect(parseTabular(R`\begin{tabular}{lS}a&b\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 17 });
    expect(parseTabular(R`\begin{tabular}{D{.}{.}{2}}a\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 16 });
    expect(parseTabular(R`\begin{tabular}{l>{x}}a\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 17 });
    expect(parseTabular(R`\begin{tabular}{<{x}l}a\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 16 });
    expect(parseTabular(R`\begin{tabular}{}a\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 16 });
    expect(parseTabular(R`\begin{tabular}{l\vline l}a\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 17 });
    expect(parseTabular(R`\begin{tabular}{p2cm}a\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 16 });
    expect(parseTabular(R`\begin{tabular}{ll}\multicolumn{2}{lc}{x}\end{tabular}`, 0)).toEqual({ reason: 'unknown-column', at: 35 });
  });

  it('unbalanced: more cells than columns, braces, a missing or wrong \\end, a malformed \\multicolumn', () => {
    expect(parseTabular(R`\begin{tabular}{ll}a & b & c\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 25 });
    expect(parseTabular(R`\begin{tabular}{ll}a & b`, 0)).toEqual({ reason: 'unbalanced', at: 0 });
    expect(parseTabular(R`\begin{tabular}{ll}{a & b\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 25 });
    expect(parseTabular(R`\begin{tabular}{ll}a} & b\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 20 });
    expect(parseTabular(R`\begin{tabular}{ll`, 0)).toEqual({ reason: 'unbalanced', at: 15 });
    expect(parseTabular(R`\begin{tabular}{l}\begin{itemize}x\end{enumerate}\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 34 });
    expect(parseTabular(R`\begin{tabular}{l}x\end{tabular*}`, 0)).toEqual({ reason: 'unbalanced', at: 19 });
    expect(parseTabular(R`\begin{tabular}{ll}\multicolumn{x}{c}{a} & b\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 19 });
    expect(parseTabular(R`\begin{tabular}{ll}\multicolumn{3}{c}{a}\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 19 });
    expect(parseTabular(R`\begin{tabular}{ll}\multicolumn{0}{c}{a}\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 19 });
    expect(parseTabular(R`\begin{tabular}{ll}a \multicolumn{1}{c}{b} & c\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 21 });
    // \multicolumn{1}{c}{b} is 19..39; " c" after it: c at 41
    expect(parseTabular(R`\begin{tabular}{ll}\multicolumn{1}{c}{b} c & d\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 41 });
    expect(parseTabular(R`\begin{tabular}{ll}\multicolumn{2}{c}a\end{tabular}`, 0)).toEqual({ reason: 'unbalanced', at: 19 });
  });

  it('verbatim: a \\verb not closed on its line, a verbatim environment', () => {
    expect(parseTabular(R`\begin{tabular}{l}\verb|x\end{tabular}`, 0)).toEqual({ reason: 'verbatim', at: 18 });
    expect(parseTabular(R`\begin{tabular}{l}\begin{verbatim}x\end{verbatim}\end{tabular}`, 0)).toEqual({ reason: 'verbatim', at: 18 });
    expect(parseTabular(R`\begin{tabular}{l}\begin{lstlisting}x\end{lstlisting}\end{tabular}`, 0)).toEqual({ reason: 'verbatim', at: 18 });
  });

  it('too-large: columns, rows, an expansion beyond the limit, stars nested too deep', () => {
    expect(parseTabular(`\\begin{tabular}{${'l'.repeat(MAX_TABULAR_COLUMNS + 1)}}x\\end{tabular}`, 0)).toEqual({ reason: 'too-large', at: 116 });
    expect(parseTabular(R`\begin{tabular}{*{101}{l}}x\end{tabular}`, 0)).toEqual({ reason: 'too-large', at: 16 });
    expect(parseTabular(R`\begin{tabular}{*{9999}{||}l}x\end{tabular}`, 0)).toEqual({ reason: 'too-large', at: 16 });
    const rows = `\\begin{tabular}{l}${'x \\\\'.repeat(MAX_TABULAR_ROWS + 1)}\\end{tabular}`;
    expect(parseTabular(rows, 0)).toMatchObject({ reason: 'too-large' });
    const nest = (k: number): string => `\\begin{tabular}{${'*{1}{'.repeat(k)}l${'}'.repeat(k)}}x\\end{tabular}`;
    expect(read(nest(8)).columns).toHaveLength(1);
    expect(parseTabular(nest(9), 0)).toMatchObject({ reason: 'too-large' });
  });
});

describe('editTabular: set-cell', () => {
  it('replaces the cell content and nothing else', () => {
    expect(editTabular(T1, read(T1), { kind: 'set-cell', row: 1, column: 0, text: 'γ' })).toEqual([{ from: 29, to: 30, insert: 'γ' }]);
    expect(edited(T1, { kind: 'set-cell', row: 0, column: 1, text: 'xyz' })).toBe(lines(R`\begin{tabular}{lc}`, R`a & xyz \\`, R`c & d \\`, R`\end{tabular}`));
  });

  it('keeps the alignment of & in the source as it is', () => {
    const s = lines(R`\begin{tabular}{ll}`, R`Name   & Value \\`, R`\end{tabular}`);
    expect(edited(s, { kind: 'set-cell', row: 0, column: 1, text: '42' })).toBe(lines(R`\begin{tabular}{ll}`, R`Name   & 42 \\`, R`\end{tabular}`));
  });

  it('an empty cell, a \\multicolumn, a cell after \\hline with no space', () => {
    expect(edited(R`\begin{tabular}{lll}a &  & c\end{tabular}`, { kind: 'set-cell', row: 0, column: 1, text: 'b' })).toBe(R`\begin{tabular}{lll}a & b & c\end{tabular}`);
    expect(edited(MC, { kind: 'set-cell', row: 0, column: 1, text: 'Q' })).toBe(R`\begin{tabular}{lll}\multicolumn{2}{c}{Q} & c \\ x & y & z\end{tabular}`);
    expect(edited(R`\begin{tabular}{ll}\hline& b \\\end{tabular}`, { kind: 'set-cell', row: 0, column: 0, text: 'x' })).toBe(R`\begin{tabular}{ll}\hline x& b \\\end{tabular}`);
  });

  it('a row shorter than the table gets the & it needs', () => {
    expect(edited(R`\begin{tabular}{lll}a \\ b & c & d\end{tabular}`, { kind: 'set-cell', row: 0, column: 2, text: 'z' })).toBe(
      R`\begin{tabular}{lll}a & & z \\ b & c & d\end{tabular}`,
    );
    expect(editTabular(R`\begin{tabular}{lll}a \\ b\end{tabular}`, read(R`\begin{tabular}{lll}a \\ b\end{tabular}`), { kind: 'set-cell', row: 0, column: 2, text: ' ' })).toEqual([]);
  });

  it('the same text: no change; text that would change the shape, or a place out of range: refused', () => {
    const t = read(T1);
    expect(editTabular(T1, t, { kind: 'set-cell', row: 0, column: 0, text: 'a' })).toEqual([]);
    for (const text of ['x & y', R`x \\ y`, '{x', 'x}', R`x\end{tabular}`, R`\begin{tabular}{l}`, R`\multirow{2}{*}{x}`])
      expect(editTabular(T1, t, { kind: 'set-cell', row: 0, column: 0, text }), text).toBeNull();
    expect(editTabular(T1, t, { kind: 'set-cell', row: 2, column: 0, text: 'x' })).toBeNull();
    expect(editTabular(T1, t, { kind: 'set-cell', row: 0, column: 2, text: 'x' })).toBeNull();
    expect(editTabular(T1, t, { kind: 'set-cell', row: -1, column: 0, text: 'x' })).toBeNull();
  });

  it('braces, math and \\& in the new text are fine', () => {
    expect(edited(T1, { kind: 'set-cell', row: 0, column: 0, text: R`{\bf x} $a_{1}$ \& y` })).toBe(
      lines(R`\begin{tabular}{lc}`, R`{\bf x} $a_{1}$ \& y & b \\`, R`c & d \\`, R`\end{tabular}`),
    );
  });
});

describe('editTabular: insert-row', () => {
  it('copies the shape of its neighbour, on a line of its own', () => {
    expect(edited(T1, { kind: 'insert-row', at: 0 })).toBe(lines(R`\begin{tabular}{lc}`, R` &  \\`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'insert-row', at: 1 })).toBe(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R` &  \\`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'insert-row', at: 2 })).toBe(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R` &  \\`, R`\end{tabular}`));
    const t = read(edited(T1, { kind: 'insert-row', at: 1 }) ?? '');
    expect(texts(t)).toEqual([['a', 'b'], ['', ''], ['c', 'd']]);
  });

  it('after the rules above the row it is put before; appended rows go before the bottom rules', () => {
    expect(edited(T2, { kind: 'insert-row', at: 1 })).toBe(lines(R`\begin{tabular}{|l|c|}`, R`\hline`, R`a & b \\`, R`\hline`, R` &  \\`, R`c & d \\`, R`\hline`, R`\end{tabular}`));
    expect(edited(T2, { kind: 'insert-row', at: 2 })).toBe(lines(R`\begin{tabular}{|l|c|}`, R`\hline`, R`a & b \\`, R`\hline`, R`c & d \\`, R` &  \\`, R`\hline`, R`\end{tabular}`));
  });

  it('keeps indentation; a \\multicolumn becomes empty cells', () => {
    const s = lines(R`\begin{tabular}{ll}`, R`  a & b \\`, R`\end{tabular}`);
    expect(edited(s, { kind: 'insert-row', at: 1 })).toBe(lines(R`\begin{tabular}{ll}`, R`  a & b \\`, R`   &  \\`, R`\end{tabular}`));
    expect(edited(MC, { kind: 'insert-row', at: 0 })).toBe(R`\begin{tabular}{lll}& &  \\ \multicolumn{2}{c}{ab} & c \\ x & y & z\end{tabular}`);
    expect(texts(read(edited(MC, { kind: 'insert-row', at: 0 }) ?? ''))[0]).toEqual(['', '', '']);
  });

  it('after a last row with no \\\\, adding it', () => {
    const s = lines(R`\begin{tabular}{ll}`, R`a & b`, R`\end{tabular}`);
    expect(edited(s, { kind: 'insert-row', at: 1 })).toBe(lines(R`\begin{tabular}{ll}`, R`a & b \\`, R` & `, R`\end{tabular}`));
  });

  it('CRLF line ends, a character outside the basic plane before the table', () => {
    const pre = `${String.fromCodePoint(0x1f600)} `;
    const s = `${pre}${R`\begin{tabular}{l}`}\r\n${R`x \\`}\r\n${R`\end{tabular}`}`;
    expect(edited(s, { kind: 'insert-row', at: 1 }, 3)).toBe(`${pre}${R`\begin{tabular}{l}`}\r\n${R`x \\`}\r\n${R` \\`}\r\n${R`\end{tabular}`}`);
    expect(edited(s, { kind: 'insert-row', at: 0 }, 3)).toBe(`${pre}${R`\begin{tabular}{l}`}\r\n${R` \\`}\r\n${R`x \\`}\r\n${R`\end{tabular}`}`);
  });

  it('into a table with no row; out of range: refused', () => {
    expect(edited(R`\begin{tabular}{ll}\end{tabular}`, { kind: 'insert-row', at: 0 })).toBe(`${R`\begin{tabular}{ll}`}\n${R`& \\\end{tabular}`}`);
    expect(editTabular(T1, read(T1), { kind: 'insert-row', at: 3 })).toBeNull();
    expect(editTabular(T1, read(T1), { kind: 'insert-row', at: -1 })).toBeNull();
  });
});

describe('editTabular: delete-row', () => {
  it('removes the row with its line', () => {
    expect(edited(T1, { kind: 'delete-row', at: 0 })).toBe(lines(R`\begin{tabular}{lc}`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'delete-row', at: 1 })).toBe(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`\end{tabular}`));
    expect(editTabular(T1, read(T1), { kind: 'delete-row', at: 0 })).toEqual([{ from: 20, to: 29, insert: '' }]);
  });

  it('the rules above it stay', () => {
    expect(edited(T2, { kind: 'delete-row', at: 0 })).toBe(lines(R`\begin{tabular}{|l|c|}`, R`\hline`, R`\hline`, R`c & d \\`, R`\hline`, R`\end{tabular}`));
  });

  it('rows on one line; the last row without \\\\', () => {
    const s = R`\begin{tabular}{ll}a & b \\ c & d \\ e & f\end{tabular}`;
    expect(edited(s, { kind: 'delete-row', at: 1 })).toBe(R`\begin{tabular}{ll}a & b \\ e & f\end{tabular}`);
    expect(edited(s, { kind: 'delete-row', at: 2 })).toBe(R`\begin{tabular}{ll}a & b \\ c & d \\ \end{tabular}`);
  });

  it('CRLF', () => {
    const s = `${R`\begin{tabular}{l}`}\r\n${R`x \\`}\r\n${R`y \\`}\r\n${R`\end{tabular}`}`;
    expect(edited(s, { kind: 'delete-row', at: 0 })).toBe(`${R`\begin{tabular}{l}`}\r\n${R`y \\`}\r\n${R`\end{tabular}`}`);
  });

  it('the only row, or out of range: refused', () => {
    const one = R`\begin{tabular}{l}x\end{tabular}`;
    expect(editTabular(one, read(one), { kind: 'delete-row', at: 0 })).toBeNull();
    expect(editTabular(T1, read(T1), { kind: 'delete-row', at: 2 })).toBeNull();
  });
});

describe('editTabular: insert-column', () => {
  it('a copy of the neighbouring column letter, an empty cell in every row', () => {
    expect(editTabular(T1, read(T1), { kind: 'insert-column', at: 1 })).toEqual([
      { from: 17, to: 17, insert: 'l' },
      { from: 23, to: 23, insert: ' &' },
      { from: 32, to: 32, insert: ' &' },
    ]);
    expect(edited(T1, { kind: 'insert-column', at: 1 })).toBe(lines(R`\begin{tabular}{llc}`, R`a & & b \\`, R`c & & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'insert-column', at: 0 })).toBe(lines(R`\begin{tabular}{llc}`, R`& a & b \\`, R`& c & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'insert-column', at: 2 })).toBe(lines(R`\begin{tabular}{lcc}`, R`a & b & \\`, R`c & d & \\`, R`\end{tabular}`));
  });

  it('with the bars between two columns', () => {
    expect(edited(T2, { kind: 'insert-column', at: 1 })?.split('\n')[0]).toBe(R`\begin{tabular}{|l|l|c|}`);
    expect(edited(T2, { kind: 'insert-column', at: 2 })?.split('\n')[0]).toBe(R`\begin{tabular}{|l|c|c|}`);
    expect(edited(T2, { kind: 'insert-column', at: 0 })?.split('\n')[0]).toBe(R`\begin{tabular}{|l|l|c|}`);
    expect(edited(R`\begin{tabular}{|l|}x\end{tabular}`, { kind: 'insert-column', at: 1 })).toBe(R`\begin{tabular}{|l|l|}x &\end{tabular}`);
    expect(edited(R`\begin{tabular}{p{2cm}}x\end{tabular}`, { kind: 'insert-column', at: 1 })).toBe(R`\begin{tabular}{p{2cm}p{2cm}}x &\end{tabular}`);
  });

  it('a row too short to reach the place is left as it is', () => {
    expect(edited(R`\begin{tabular}{lll}a \\ b & c & d\end{tabular}`, { kind: 'insert-column', at: 2 })).toBe(R`\begin{tabular}{llll}a \\ b & c & & d\end{tabular}`);
  });

  it('a \\multicolumn across the place: refused; beside it: fine', () => {
    expect(editTabular(MC, read(MC), { kind: 'insert-column', at: 1 })).toBeNull();
    expect(edited(MC, { kind: 'insert-column', at: 2 })).toBe(R`\begin{tabular}{llll}\multicolumn{2}{c}{ab} & & c \\ x & y & & z\end{tabular}`);
  });

  it('a spec with *{n}{..} is rewritten expanded', () => {
    expect(edited(R`\begin{tabular}{*{2}{c}}a&b\end{tabular}`, { kind: 'insert-column', at: 2 })).toBe(R`\begin{tabular}{ccc}a&b &\end{tabular}`);
  });
});

describe('editTabular: delete-column', () => {
  it('removes the letter and the cell with one & in every row', () => {
    expect(edited(T1, { kind: 'delete-column', at: 0 })).toBe(lines(R`\begin{tabular}{c}`, R`b \\`, R`d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'delete-column', at: 1 })).toBe(lines(R`\begin{tabular}{l}`, R`a \\`, R`c \\`, R`\end{tabular}`));
    expect(editTabular(T1, read(T1), { kind: 'delete-column', at: 1 })).toEqual([
      { from: 17, to: 18, insert: '' },
      { from: 21, to: 25, insert: '' },
      { from: 30, to: 34, insert: '' },
    ]);
  });

  it('the bars: the outer border stays', () => {
    expect(edited(T2, { kind: 'delete-column', at: 0 })?.split('\n')[0]).toBe(R`\begin{tabular}{|c|}`);
    expect(edited(T2, { kind: 'delete-column', at: 1 })?.split('\n')[0]).toBe(R`\begin{tabular}{|l|}`);
    expect(edited(R`\begin{tabular}{l|c}a&b\end{tabular}`, { kind: 'delete-column', at: 1 })).toBe(R`\begin{tabular}{l}a\end{tabular}`);
  });

  it('empty cells', () => {
    expect(edited(R`\begin{tabular}{lll}a &  & c\end{tabular}`, { kind: 'delete-column', at: 1 })).toBe(R`\begin{tabular}{ll}a & c\end{tabular}`);
    expect(edited(R`\begin{tabular}{ll}& b \\ c & d\end{tabular}`, { kind: 'delete-column', at: 0 })).toBe(R`\begin{tabular}{l}b \\ d\end{tabular}`);
  });

  it('a \\multicolumn over it, or the only column: refused; a \\multicolumn beside it stays', () => {
    expect(editTabular(MC, read(MC), { kind: 'delete-column', at: 0 })).toBeNull();
    expect(editTabular(MC, read(MC), { kind: 'delete-column', at: 1 })).toBeNull();
    expect(edited(MC, { kind: 'delete-column', at: 2 })).toBe(R`\begin{tabular}{ll}\multicolumn{2}{c}{ab} \\ x & y\end{tabular}`);
    const one = R`\begin{tabular}{l}x\end{tabular}`;
    expect(editTabular(one, read(one), { kind: 'delete-column', at: 0 })).toBeNull();
  });
});

describe('editTabular: set-align', () => {
  it('changes the one letter', () => {
    expect(editTabular(T1, read(T1), { kind: 'set-align', column: 1, align: 'r' })).toEqual([{ from: 17, to: 18, insert: 'r' }]);
    expect(edited(R`\begin{tabular}{>{\bfseries}lc}a&b\end{tabular}`, { kind: 'set-align', column: 0, align: 'r' })).toBe(R`\begin{tabular}{>{\bfseries}rc}a&b\end{tabular}`);
    expect(editTabular(T1, read(T1), { kind: 'set-align', column: 0, align: 'l' })).toEqual([]);
  });

  it('p, m, b and X columns: refused; *{n}{..}: rewritten expanded', () => {
    const p = R`\begin{tabular}{p{2cm}l}a&b\end{tabular}`;
    expect(editTabular(p, read(p), { kind: 'set-align', column: 0, align: 'c' })).toBeNull();
    expect(edited(R`\begin{tabular}{*{3}{c}}a&b&c\end{tabular}`, { kind: 'set-align', column: 1, align: 'l' })).toBe(R`\begin{tabular}{clc}a&b&c\end{tabular}`);
  });
});

describe('editTabular: set-column-border', () => {
  it('adds one bar beside the letter, or removes every bar there', () => {
    expect(editTabular(T1, read(T1), { kind: 'set-column-border', column: 0, side: 'left', on: true })).toEqual([{ from: 16, to: 16, insert: '|' }]);
    expect(editTabular(T1, read(T1), { kind: 'set-column-border', column: 0, side: 'right', on: true })).toEqual([{ from: 17, to: 17, insert: '|' }]);
    expect(editTabular(T1, read(T1), { kind: 'set-column-border', column: 1, side: 'left', on: true })).toEqual([{ from: 17, to: 17, insert: '|' }]);
    expect(editTabular(T1, read(T1), { kind: 'set-column-border', column: 1, side: 'right', on: true })).toEqual([{ from: 18, to: 18, insert: '|' }]);
    expect(editTabular(T2, read(T2), { kind: 'set-column-border', column: 1, side: 'right', on: false })).toEqual([{ from: 20, to: 21, insert: '' }]);
    expect(edited(R`\begin{tabular}{l| |c}a&b\end{tabular}`, { kind: 'set-column-border', column: 1, side: 'left', on: false })).toBe(R`\begin{tabular}{l c}a&b\end{tabular}`);
    expect(editTabular(T2, read(T2), { kind: 'set-column-border', column: 0, side: 'left', on: true })).toEqual([]);
  });
});

describe('editTabular: set-row-border', () => {
  it('\\hline on a line of its own above the row; the bottom of the last row after its \\\\', () => {
    expect(edited(T1, { kind: 'set-row-border', row: 0, side: 'top', on: true })).toBe(lines(R`\begin{tabular}{lc}`, R`\hline`, R`a & b \\`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'set-row-border', row: 0, side: 'bottom', on: true })).toBe(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`\hline`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(T1, { kind: 'set-row-border', row: 1, side: 'bottom', on: true })).toBe(lines(R`\begin{tabular}{lc}`, R`a & b \\`, R`c & d \\`, R`\hline`, R`\end{tabular}`));
    expect(editTabular(T1, read(T1), { kind: 'set-row-border', row: 1, side: 'bottom', on: true })).toEqual([{ from: 37, to: 37, insert: '\n\\hline' }]);
  });

  it('removes the rule with its line', () => {
    expect(editTabular(T2, read(T2), { kind: 'set-row-border', row: 0, side: 'top', on: false })).toEqual([{ from: 23, to: 30, insert: '' }]);
    expect(editTabular(T2, read(T2), { kind: 'set-row-border', row: 0, side: 'bottom', on: false })).toEqual([{ from: 39, to: 46, insert: '' }]);
    expect(editTabular(T2, read(T2), { kind: 'set-row-border', row: 1, side: 'bottom', on: false })).toEqual([{ from: 55, to: 62, insert: '' }]);
    expect(editTabular(T2, read(T2), { kind: 'set-row-border', row: 1, side: 'top', on: true })).toEqual([]);
  });

  it('booktabs tables get \\toprule, \\midrule, \\bottomrule', () => {
    const b = lines(R`\begin{tabular}{ll}`, R`\toprule`, R`x & y \\`, R`1 & 2 \\`, R`\bottomrule`, R`\end{tabular}`);
    expect(edited(b, { kind: 'set-row-border', row: 1, side: 'top', on: true })).toBe(lines(R`\begin{tabular}{ll}`, R`\toprule`, R`x & y \\`, R`\midrule`, R`1 & 2 \\`, R`\bottomrule`, R`\end{tabular}`));
    const noTop = lines(R`\begin{tabular}{ll}`, R`x & y \\`, R`\bottomrule`, R`\end{tabular}`);
    expect(edited(noTop, { kind: 'set-row-border', row: 0, side: 'top', on: true })).toBe(lines(R`\begin{tabular}{ll}`, R`\toprule`, R`x & y \\`, R`\bottomrule`, R`\end{tabular}`));
  });

  it('a last row without \\\\ gets one; rows on the line of \\begin; \\cline stays', () => {
    const s = lines(R`\begin{tabular}{ll}`, R`a & b`, R`\end{tabular}`);
    expect(edited(s, { kind: 'set-row-border', row: 0, side: 'bottom', on: true })).toBe(lines(R`\begin{tabular}{ll}`, R`a & b \\`, R`\hline`, R`\end{tabular}`));
    expect(edited(R`\begin{tabular}{l}x\end{tabular}`, { kind: 'set-row-border', row: 0, side: 'top', on: true })).toBe(R`\begin{tabular}{l}\hline x\end{tabular}`);
    expect(edited(R`\begin{tabular}{l}\cline{1-1}\hline x\end{tabular}`, { kind: 'set-row-border', row: 0, side: 'top', on: false })).toBe(R`\begin{tabular}{l}\cline{1-1}x\end{tabular}`);
  });
});

describe('editTabular: merge-cells and unmerge-cell', () => {
  it('merges cells into a \\multicolumn with their contents joined', () => {
    expect(edited(T1, { kind: 'merge-cells', row: 0, from: 0, to: 1 })).toBe(lines(R`\begin{tabular}{lc}`, R`\multicolumn{2}{l}{a b} \\`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(T2, { kind: 'merge-cells', row: 1, from: 0, to: 1 })?.split('\n')[4]).toBe(R`\multicolumn{2}{|l|}{c d} \\`);
    expect(edited(R`\begin{tabular}{lll}a & & c\end{tabular}`, { kind: 'merge-cells', row: 0, from: 0, to: 1 })).toBe(R`\begin{tabular}{lll}\multicolumn{2}{l}{a}& c\end{tabular}`);
  });

  it('refused when the cells do not start and end there, or the range is empty', () => {
    expect(editTabular(MC, read(MC), { kind: 'merge-cells', row: 0, from: 1, to: 2 })).toBeNull();
    expect(editTabular(T1, read(T1), { kind: 'merge-cells', row: 0, from: 1, to: 1 })).toBeNull();
    expect(editTabular(T1, read(T1), { kind: 'merge-cells', row: 0, from: 0, to: 2 })).toBeNull();
  });

  it('unmerges into the content and empty cells', () => {
    const merged = lines(R`\begin{tabular}{lc}`, R`\multicolumn{2}{l}{a b} \\`, R`c & d \\`, R`\end{tabular}`);
    expect(edited(merged, { kind: 'unmerge-cell', row: 0, column: 1 })).toBe(lines(R`\begin{tabular}{lc}`, R`a b & \\`, R`c & d \\`, R`\end{tabular}`));
    expect(edited(R`\begin{tabular}{lll}\multicolumn{3}{c}{T} \\ a & b & c\end{tabular}`, { kind: 'unmerge-cell', row: 0, column: 1 })).toBe(R`\begin{tabular}{lll}T & & \\ a & b & c\end{tabular}`);
    expect(edited(R`\begin{tabular}{lll}\multicolumn{2}{c}{} & x\end{tabular}`, { kind: 'unmerge-cell', row: 0, column: 0 })).toBe(R`\begin{tabular}{lll}& & x\end{tabular}`);
    expect(editTabular(T1, read(T1), { kind: 'unmerge-cell', row: 0, column: 0 })).toBeNull();
  });
});

describe('editTabular: refusals of the whole edit', () => {
  it('a table read from another source, or a source that no longer parses', () => {
    const t = read(T1);
    expect(editTabular(T1.replace('a & b', 'a & b & c'), t, { kind: 'set-cell', row: 0, column: 0, text: 'x' })).toBeNull();
    expect(editTabular(`x${T1}`, t, { kind: 'set-cell', row: 0, column: 0, text: 'x' })).toBeNull();
    expect(editTabular(T1.replace('lc', 'lcc'), t, { kind: 'set-cell', row: 0, column: 0, text: 'x' })).toBeNull();
  });
});

describe('editTabular: round trip of every edit kind', () => {
  // A 3x3 table with borders.
  const G = lines(R`\begin{tabular}{|l|c|r|}`, R`\hline`, R`a & b & c \\`, R`\hline`, R`d & e & f \\`, R`g & h & i \\`, R`\hline`, R`\end{tabular}`);
  const g = read(G);

  const cases: [string, TabularEdit, (t: Tabular) => void][] = [
    ['set-cell', { kind: 'set-cell', row: 1, column: 1, text: 'X' }, (t) => expect(texts(t)).toEqual([['a', 'b', 'c'], ['d', 'X', 'f'], ['g', 'h', 'i']])],
    ['insert-row 0', { kind: 'insert-row', at: 0 }, (t) => expect(texts(t)).toEqual([['', '', ''], ['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i']])],
    ['insert-row 2', { kind: 'insert-row', at: 2 }, (t) => expect(texts(t)).toEqual([['a', 'b', 'c'], ['d', 'e', 'f'], ['', '', ''], ['g', 'h', 'i']])],
    ['insert-row 3', { kind: 'insert-row', at: 3 }, (t) => expect(texts(t)).toEqual([['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i'], ['', '', '']])],
    ['delete-row 1', { kind: 'delete-row', at: 1 }, (t) => expect(texts(t)).toEqual([['a', 'b', 'c'], ['g', 'h', 'i']])],
    ['delete-row 2', { kind: 'delete-row', at: 2 }, (t) => expect(texts(t)).toEqual([['a', 'b', 'c'], ['d', 'e', 'f']])],
    ['insert-column 1', { kind: 'insert-column', at: 1 }, (t) => {
      expect(texts(t)).toEqual([['a', '', 'b', 'c'], ['d', '', 'e', 'f'], ['g', '', 'h', 'i']]);
      expect(t.columns.map((c) => c.align)).toEqual(['l', 'l', 'c', 'r']);
    }],
    ['insert-column 3', { kind: 'insert-column', at: 3 }, (t) => expect(texts(t)).toEqual([['a', 'b', 'c', ''], ['d', 'e', 'f', ''], ['g', 'h', 'i', '']])],
    ['delete-column 1', { kind: 'delete-column', at: 1 }, (t) => {
      expect(texts(t)).toEqual([['a', 'c'], ['d', 'f'], ['g', 'i']]);
      expect(t.columns).toEqual([col('l', null, 1, 1), col('r', null, 0, 1)]);
    }],
    ['delete-column 2', { kind: 'delete-column', at: 2 }, (t) => expect(t.columns).toEqual([col('l', null, 1, 1), col('c', null, 0, 1)])],
    ['set-align', { kind: 'set-align', column: 2, align: 'c' }, (t) => expect(t.columns.map((c) => c.align)).toEqual(['l', 'c', 'c'])],
    ['border off', { kind: 'set-column-border', column: 0, side: 'left', on: false }, (t) => expect(t.columns[0]?.borderLeft).toBe(0)],
    ['border off inner', { kind: 'set-column-border', column: 1, side: 'left', on: false }, (t) => expect(t.columns[0]?.borderRight).toBe(0)],
    ['row top off', { kind: 'set-row-border', row: 0, side: 'top', on: false }, (t) => expect(t.rows[0]?.borderTop).toBe('none')],
    ['row 2 top on', { kind: 'set-row-border', row: 2, side: 'top', on: true }, (t) => expect(t.rows[2]?.borderTop).toBe('hline')],
    ['row 1 bottom on', { kind: 'set-row-border', row: 1, side: 'bottom', on: true }, (t) => expect(t.rows[2]?.borderTop).toBe('hline')],
    ['last bottom off', { kind: 'set-row-border', row: 2, side: 'bottom', on: false }, (t) => expect(t.rows[2]?.borderBottom).toBe('none')],
    ['merge', { kind: 'merge-cells', row: 2, from: 1, to: 2 }, (t) => {
      expect(t.rows[2]?.cells.map((c) => [c.text, c.colSpan, c.multicolumn?.spec])).toEqual([['g', 1, undefined], ['h i', 2, 'c|']]);
    }],
    ['merge all', { kind: 'merge-cells', row: 0, from: 0, to: 2 }, (t) => expect(t.rows[0]?.cells[0]?.multicolumn).toEqual({ spec: '|l|' })],
  ];

  it.each(cases)('%s', (_name, edit, check) => {
    const changes = editTabular(G, g, edit);
    expect(changes).not.toBeNull();
    const out = applyChanges(G, changes ?? []);
    const t = read(out);
    positionsHold(out, t);
    check(t);
  });

  it('merge then unmerge gives the cells back, the contents in the first', () => {
    const merged = edited(G, { kind: 'merge-cells', row: 1, from: 0, to: 1 }) ?? '';
    const back = edited(merged, { kind: 'unmerge-cell', row: 1, column: 0 }) ?? '';
    expect(texts(read(back))[1]).toEqual(['d e', '', 'f']);
  });

  it('set-cell changes only the characters of that cell', () => {
    const c = g.rows[2]?.cells[1];
    const out = edited(G, { kind: 'set-cell', row: 2, column: 1, text: 'new text' });
    expect(out).toBe(`${G.slice(0, c?.from)}new text${G.slice(c?.to)}`);
  });

  it('every edit made on a CRLF table keeps CRLF', () => {
    const crlf = G.replace(/\n/g, '\r\n');
    const t = read(crlf);
    for (const [name, edit] of cases) {
      const changes = editTabular(crlf, t, edit);
      expect(changes, name).not.toBeNull();
      const out = applyChanges(crlf, changes ?? []);
      expect(out.replace(/\r\n/g, '').includes('\n'), name).toBe(false);
      read(out);
    }
  });
});

describe('time', () => {
  const mb = 1_000_000;
  /** The best of three runs, in ms. */
  const time = (f: () => unknown): number => {
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      f();
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  };
  const begin = R`\begin{tabular}{ll}`;

  it('hostile inputs of a megabyte take linear time', () => {
    const hostile: [string, string][] = [
      ['ampersands', `${begin}${'&'.repeat(mb)}\\end{tabular}`],
      ['row ends', `${begin}${'\\\\'.repeat(mb / 2)}\\end{tabular}`],
      ['ampersands and row ends', `${begin}${'&\\\\'.repeat(mb / 3)}`],
      ['open braces', `${begin}${'{'.repeat(mb)}`],
      ['open braces in the spec', `\\begin{tabular}{${'{'.repeat(mb)}`],
      ['close braces', `${begin}${'}'.repeat(mb)}`],
      ['nested tables', R`\begin{tabular}{l}`.repeat(mb / 18)],
      ['open environments', `${begin}${'\\begin{x}'.repeat(mb / 9)}`],
      ['verbs', `${begin}${'\\verb|'.repeat(mb / 6)}`],
      ['verbs in pairs', `${begin}${'\\verb||'.repeat(mb / 7)}\\end{tabular}`],
      ['clines', `${begin}${'\\\\\\cline{'.repeat(mb / 9)}`],
      ['cmidrules', `${begin}${'\\\\\\cmidrule('.repeat(mb / 12)}`],
      ['options of row ends', `${begin}${'\\\\['.repeat(mb / 3)}`],
      ['open multicolumns', `${begin}${'\\multicolumn{'.repeat(mb / 13)}`],
      ['comments', `${begin}${'%'.repeat(mb)}`],
      ['backslashes', `${begin}${'\\'.repeat(mb)}`],
      ['one long cell', `\\begin{tabular}{l}${'a b '.repeat(mb / 4)}\\end{tabular}`],
      ['line breaks', `${begin}${'\n'.repeat(mb)}\\end{tabular}`],
      ['huge star', R`\begin{tabular}{*{99999}{|}l}x\end{tabular}`],
      ['no begin', 'x'.repeat(mb)],
    ];
    for (const [name, text] of hostile) {
      const at = name === 'no begin' ? text.length - 1 : 0;
      const ms = time(() => parseTabular(text, at));
      console.info(`tabular: hostile ${name} (${(text.length / 1e6).toFixed(1)} MB) in ${ms.toFixed(1)} ms`);
      expect(ms, name).toBeLessThan(500);
    }
  });

  it('an edit of a table of a thousand rows and a megabyte reads it twice, no more', () => {
    const row = `${'x'.repeat(990)} & y \\\\\n`;
    const s = `${begin}\n${row.repeat(MAX_TABULAR_ROWS)}\\end{tabular}`;
    const t = read(s);
    expect(t.rows).toHaveLength(MAX_TABULAR_ROWS);
    for (const edit of [
      { kind: 'set-cell', row: 500, column: 1, text: 'z' },
      { kind: 'insert-column', at: 1 },
      { kind: 'delete-row', at: 3 },
    ] as const) {
      const ms = time(() => editTabular(s, t, edit));
      console.info(`tabular: ${edit.kind} on 1 MB in ${ms.toFixed(1)} ms`);
      expect(ms, edit.kind).toBeLessThan(500);
    }
  });
});
