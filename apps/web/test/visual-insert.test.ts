// The LaTeX the "Insert figure" and "Insert table" dialogs insert (app/features/visual/insert-latex.ts,
// M4h Task 8): the text, where the cursor goes, the packages it needs, what it refuses, and that the
// table editor's reader (parseTabular in @core/domain) reads every table it writes. The dialogs
// themselves are tested as stories and end to end (tests/e2e/138 and 139).
import { parseTabular, type Tabular, type TabularUnsupported } from '@core/domain';
import { describe, expect, it } from 'vitest';
import {
  BORDERS,
  captionProblem,
  figureLatex,
  figurePathProblem,
  isFigureFile,
  labelProblem,
  loadedPackages,
  missingPackages,
  suggestFigureLabel,
  tableLatex,
  type Built,
  type Insertion,
} from '../app/features/visual/insert-latex';

const R = String.raw;
const lines = (...l: string[]) => l.join('\n');

function inserted(built: Built): Insertion {
  if ('refused' in built) throw new Error(`refused: ${JSON.stringify(built.refused)}`);
  return built;
}

/** The text with `|` where the cursor goes. */
const withCursor = (i: Insertion) => i.text.slice(0, i.cursorOffset) + '|' + i.text.slice(i.cursorOffset);

const ALL = ['h', 't', 'b', 'p'] as const;

describe('figureLatex', () => {
  it('writes a centred figure with the width, caption and label, the cursor after it', () => {
    const i = inserted(figureLatex({ path: 'figures/quokka.png', width: 80, caption: 'A quokka.', label: 'fig:quokka', placement: ALL }));
    expect(i.text).toBe(
      '\n' +
        lines(
          R`\begin{figure}[htbp]`,
          R`  \centering`,
          R`  \includegraphics[width=0.8\textwidth]{figures/quokka.png}`,
          R`  \caption{A quokka.}`,
          R`  \label{fig:quokka}`,
          R`\end{figure}`,
        ) +
        '\n',
    );
    expect(i.cursorOffset).toBe(i.text.length);
    expect(i.needs).toEqual(['graphicx']);
  });

  it('leaves the cursor in an empty caption, writes no empty label, and takes the full width as \\textwidth', () => {
    const i = inserted(figureLatex({ path: 'plot.pdf', width: 100, caption: '', label: '', placement: ['p', 't'] }));
    expect(withCursor(i)).toBe('\n' + lines(R`\begin{figure}[tp]`, R`  \centering`, R`  \includegraphics[width=\textwidth]{plot.pdf}`, R`  \caption{|}`, R`\end{figure}`) + '\n');
  });

  it('writes each width of the slider as a short decimal', () => {
    const widthOf = (w: number) => /width=([^\]]*)\]/.exec(inserted(figureLatex({ path: 'a.png', width: w, caption: '', label: '', placement: ALL })).text)?.[1];
    expect(widthOf(25)).toBe(R`0.25\textwidth`);
    expect(widthOf(35)).toBe(R`0.35\textwidth`);
    expect(widthOf(55)).toBe(R`0.55\textwidth`);
    expect(widthOf(70)).toBe(R`0.7\textwidth`);
    expect(widthOf(95)).toBe(R`0.95\textwidth`);
  });

  it('inserts the caption as LaTeX, as typed, with line breaks as spaces', () => {
    const i = inserted(figureLatex({ path: 'a.png', width: 50, caption: 'Growth of $x^2$ in \\emph{May},\nsee \\cite{k}', label: '', placement: ALL }));
    expect(i.text).toContain(R`  \caption{Growth of $x^2$ in \emph{May}, see \cite{k}}`);
  });

  it('adds a line break only where the cursor’s line has text', () => {
    const at = (before: string, after: string) => {
      const i = inserted(figureLatex({ path: 'a.png', width: 50, caption: 'C', label: '', placement: ALL, around: { before, after } }));
      return [i.text.startsWith('\n'), i.text.endsWith('\n')];
    };
    expect(at('', '')).toEqual([false, false]);
    expect(at('  ', '')).toEqual([false, false]);
    expect(at('Some text', '')).toEqual([true, false]);
    expect(at('', 'more text')).toEqual([false, true]);
    expect(at('a', 'b')).toEqual([true, true]);
  });

  it('keeps the cursor in an empty caption when no line break goes before', () => {
    const i = inserted(figureLatex({ path: 'a.png', width: 50, caption: '', label: 'fig:a', placement: ['h'], around: { before: '', after: '' } }));
    expect(withCursor(i)).toBe(lines(R`\begin{figure}[h]`, R`  \centering`, R`  \includegraphics[width=0.5\textwidth]{a.png}`, R`  \caption{|}`, R`  \label{fig:a}`, R`\end{figure}`));
  });

  it('refuses a bad path, width, placement, caption or label, with the reason', () => {
    const base = { path: 'a.png', width: 80, caption: '', label: '', placement: ALL };
    expect(figureLatex({ ...base, path: '../a.png' })).toEqual({ refused: { field: 'path', problem: 'outside' } });
    expect(figureLatex({ ...base, path: 'a b#.png' })).toEqual({ refused: { field: 'path', problem: 'characters' } });
    expect(figureLatex({ ...base, path: 'notes.tex' })).toEqual({ refused: { field: 'path', problem: 'notImage' } });
    expect(figureLatex({ ...base, width: 20 })).toEqual({ refused: { field: 'width' } });
    expect(figureLatex({ ...base, width: 80.5 })).toEqual({ refused: { field: 'width' } });
    expect(figureLatex({ ...base, placement: [] })).toEqual({ refused: { field: 'placement' } });
    expect(figureLatex({ ...base, caption: 'A {b' })).toEqual({ refused: { field: 'caption', problem: 'braces' } });
    expect(figureLatex({ ...base, label: 'fig: a' })).toEqual({ refused: { field: 'label', problem: 'spaces' } });
    expect(figureLatex({ ...base, label: 'fig:{a}' })).toEqual({ refused: { field: 'label', problem: 'braces' } });
    expect(figureLatex({ ...base, label: 'fig:a', existingLabels: new Set(['fig:a']) })).toEqual({ refused: { field: 'label', problem: 'duplicate' } });
  });

  it('trims a label', () => {
    expect(inserted(figureLatex({ path: 'a.png', width: 80, caption: 'C', label: '  fig:a ', placement: ALL })).text).toContain(R`  \label{fig:a}` + '\n');
  });
});

describe('tableLatex', () => {
  it('writes a 3 by 2 table with a header, no borders, the cursor in the first cell', () => {
    const i = inserted(tableLatex({ rows: 3, columns: 2, header: true, borders: 'none', caption: '', label: '' }));
    expect(withCursor(i)).toBe(
      '\n' +
        lines(
          R`\begin{table}[htbp]`,
          R`  \centering`,
          R`  \begin{tabular}{ll}`,
          R`    | &  \\`,
          R`    \hline`,
          R`     &  \\`,
          R`     &  \\`,
          R`  \end{tabular}`,
          R`\end{table}`,
        ) +
        '\n',
    );
    expect(i.needs).toEqual([]);
  });

  it('writes booktabs rules, the caption and label above the table, and needs booktabs', () => {
    const i = inserted(tableLatex({ rows: 2, columns: 3, header: true, borders: 'booktabs', caption: 'Results', label: 'tab:results' }));
    expect(i.text).toBe(
      '\n' +
        lines(
          R`\begin{table}[htbp]`,
          R`  \centering`,
          R`  \caption{Results}`,
          R`  \label{tab:results}`,
          R`  \begin{tabular}{lll}`,
          R`    \toprule`,
          R`     &  &  \\`,
          R`    \midrule`,
          R`     &  &  \\`,
          R`    \bottomrule`,
          R`  \end{tabular}`,
          R`\end{table}`,
        ) +
        '\n',
    );
    expect(i.needs).toEqual(['booktabs']);
    expect(i.text.slice(i.cursorOffset)).toMatch(/^ & {2}& {2}\\\\\n {4}\\midrule/);
  });

  it('writes every line with all borders, a double rule under the header', () => {
    const i = inserted(tableLatex({ rows: 2, columns: 2, header: true, borders: 'all', caption: '', label: '' }));
    expect(i.text).toBe(
      '\n' +
        lines(
          R`\begin{table}[htbp]`,
          R`  \centering`,
          R`  \begin{tabular}{|l|l|}`,
          R`    \hline`,
          R`     &  \\`,
          R`    \hline\hline`,
          R`     &  \\`,
          R`    \hline`,
          R`  \end{tabular}`,
          R`\end{table}`,
        ) +
        '\n',
    );
  });

  it('has no header rule for a table of one row, and one column has no &', () => {
    const i = inserted(tableLatex({ rows: 1, columns: 1, header: true, borders: 'booktabs', caption: '', label: '', around: { before: '', after: '' } }));
    expect(withCursor(i)).toBe(lines(R`\begin{table}[htbp]`, R`  \centering`, R`  \begin{tabular}{l}`, R`    \toprule`, R`    | \\`, R`    \bottomrule`, R`  \end{tabular}`, R`\end{table}`));
  });

  it('refuses sizes outside 1 to 20, and a bad caption or label', () => {
    const base = { rows: 2, columns: 2, header: false, borders: 'none' as const, caption: '', label: '' };
    expect(tableLatex({ ...base, rows: 0 })).toEqual({ refused: { field: 'rows' } });
    expect(tableLatex({ ...base, rows: 21 })).toEqual({ refused: { field: 'rows' } });
    expect(tableLatex({ ...base, columns: 2.5 })).toEqual({ refused: { field: 'columns' } });
    expect(tableLatex({ ...base, caption: '50% more' })).toEqual({ refused: { field: 'caption', problem: 'percent' } });
    expect(tableLatex({ ...base, label: 'tab:a,b' })).toEqual({ refused: { field: 'label', problem: 'comma' } });
  });

  it('writes only tables that parseTabular reads, with every row, column and border it meant', () => {
    for (const borders of BORDERS) {
      for (const header of [false, true]) {
        for (const [rows, columns] of [
          [1, 1],
          [1, 4],
          [3, 2],
          [5, 5],
          [20, 20],
        ] as const) {
          const i = inserted(tableLatex({ rows, columns, header, borders, caption: 'A caption', label: 'tab:x' }));
          const read: Tabular | TabularUnsupported = parseTabular(i.text, i.text.indexOf(R`\begin{tabular}`));
          if ('reason' in read) throw new Error(`${borders} ${header} ${rows}x${columns}: ${read.reason} at ${read.at}`);
          expect(read.environment).toBe('tabular');
          expect(read.columns).toHaveLength(columns);
          expect(read.rows).toHaveLength(rows);
          for (const row of read.rows) {
            expect(row.cells).toHaveLength(columns);
            for (const cell of row.cells) expect(cell.text).toBe('');
          }
          // The cursor is in the first cell: on its line, with only white space between it and the cell.
          const first = read.rows[0]?.cells[0];
          if (!first) throw new Error('no first cell');
          const lineStart = i.text.lastIndexOf('\n', first.from - 1) + 1;
          expect(i.cursorOffset).toBeGreaterThanOrEqual(lineStart);
          expect(i.cursorOffset).toBeLessThanOrEqual(first.from);
          expect(i.text.slice(i.cursorOffset, first.from).trim()).toBe('');
          if (borders === 'all') {
            expect(read.columns[0]?.borderLeft).toBe(1);
            for (const c of read.columns) expect(c.borderRight).toBe(1);
            expect(read.rows[0]?.borderTop).toBe('hline');
            expect(read.rows.at(-1)?.borderBottom).toBe('hline');
          }
          if (borders === 'booktabs') {
            expect(read.rows[0]?.borderTop).toBe('rule');
            expect(read.rows.at(-1)?.borderBottom).toBe('rule');
            if (header && rows > 1) expect(read.rows[1]?.borderTop).toBe('rule');
          }
          if (borders === 'none') {
            expect(read.rows[0]?.borderTop).toBe('none');
            expect(read.rows.at(-1)?.borderBottom).toBe('none');
            if (rows > 1) expect(read.rows[1]?.borderTop).toBe(header ? 'hline' : 'none');
          }
        }
      }
    }
  });
});

describe('the checks', () => {
  it('accepts project images a figure can include', () => {
    expect(isFigureFile('figures/quokka.png')).toBe(true);
    expect(isFigureFile('photo.JPG')).toBe(true);
    expect(isFigureFile('scan.jpeg')).toBe(true);
    expect(isFigureFile('plot.pdf')).toBe(true);
    expect(isFigureFile('my photo.png')).toBe(true);
    expect(isFigureFile('logo.svg')).toBe(false);
    expect(isFigureFile('main.tex')).toBe(false);
  });

  it('says why a path cannot be included', () => {
    expect(figurePathProblem('')).toBe('empty');
    expect(figurePathProblem('/abs/a.png')).toBe('outside');
    expect(figurePathProblem('a/../b.png')).toBe('outside');
    expect(figurePathProblem('./a.png')).toBe('outside');
    expect(figurePathProblem('https://example.test/a.png')).toBe('outside');
    expect(figurePathProblem('a\\b.png')).toBe('characters');
    for (const c of ['{', '}', '#', '%', '$', '&', '~', '^', '"']) expect(figurePathProblem(`a${c}b.png`)).toBe('characters');
    expect(figurePathProblem('a.gif')).toBe('notImage');
  });

  it('says why a label cannot be used; empty is no label', () => {
    expect(labelProblem('')).toBeNull();
    expect(labelProblem('   ')).toBeNull();
    expect(labelProblem('fig:quokka_2-b.c')).toBeNull();
    expect(labelProblem('fig:a b')).toBe('spaces');
    expect(labelProblem('fig:a\tb')).toBe('spaces');
    expect(labelProblem('fig:{a')).toBe('braces');
    expect(labelProblem('a,b')).toBe('comma');
    for (const c of ['\\', '%', '#', '~', '^', '&', '$']) expect(labelProblem(`a${c}b`)).toBe('characters');
    expect(labelProblem('x'.repeat(201))).toBe('tooLong');
    expect(labelProblem('fig:a', new Set(['fig:a']))).toBe('duplicate');
    expect(labelProblem(' fig:a ', new Set(['fig:a']))).toBe('duplicate');
  });

  it('refuses only captions that would break what follows', () => {
    expect(captionProblem('')).toBeNull();
    expect(captionProblem(R`$x^2$ and \{braces\} and 50\% and a\\b`)).toBeNull();
    expect(captionProblem(R`\textbf{bold}`)).toBeNull();
    expect(captionProblem('a { b')).toBe('braces');
    expect(captionProblem('a } b {')).toBe('braces');
    expect(captionProblem('50% more')).toBe('percent');
    expect(captionProblem('ends with \\')).toBe('backslash');
    expect(captionProblem(R`ends with \\`)).toBeNull();
  });

  it('suggests a label from the file name, numbered past the ones that exist', () => {
    expect(suggestFigureLabel('figures/quokka.png')).toBe('fig:quokka');
    expect(suggestFigureLabel('My Photo (1).JPG')).toBe('fig:my-photo-1');
    expect(suggestFigureLabel('figures/.png')).toBe('fig:figure');
    expect(suggestFigureLabel('quokka.png', new Set(['fig:quokka', 'fig:quokka-2']))).toBe('fig:quokka-3');
  });

  it('reads the packages a project loads, and which of those needed it lacks', () => {
    const loaded = loadedPackages([R`\documentclass{article}` + '\n' + R`\usepackage[utf8]{inputenc}` + '\n' + R`\usepackage{amsmath,graphicx}`, R`\RequirePackage{booktabs}`]);
    expect(loaded.has('graphicx')).toBe(true);
    expect(loaded.has('booktabs')).toBe(true);
    expect(missingPackages(['graphicx', 'booktabs'], loaded)).toEqual([]);
    expect(missingPackages(['graphicx'], loadedPackages([R`\documentclass{article}` + '\n' + R`% \usepackage{graphicx}`]))).toEqual(['graphicx']);
    expect(loadedPackages([R`\documentclass[11pt]{beamer}`]).has('graphicx')).toBe(true);
  });
});
