// The log parser against real logs from the engine the app runs (TeXlyre's
// BusyTeX build of TeX Live 2026), captured through libs/compiler-busytex. Where
// a real log and a hand-written fixture disagree, the real log wins.
import { describe, expect, it } from 'vitest';
import { REAL_LOGS, REAL_LONG_PATH } from './log-fixtures.real.test-data';
import { parseLatexLog } from './log-parser';
import type { Diagnostic } from './types';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
const of = (d: Diagnostic[], severity: Diagnostic['severity']) => d.filter((x) => x.severity === severity);

function parsed(engine: string, name: string): Diagnostic[] {
  const log = REAL_LOGS[`${engine}/${name}`];
  if (log === undefined) throw new Error(`no captured log ${engine}/${name}`);
  return parseLatexLog(log, 'main.tex');
}

describe.each(ENGINES)('parseLatexLog on real %s logs', (engine) => {
  it('an undefined command on line 4 of main.tex is one error there', () => {
    const d = parsed(engine, 'undefined-main');
    expect(of(d, 'error')).toEqual([
      { severity: 'error', file: 'main.tex', line: 4, message: 'Undefined control sequence.' },
    ]);
  });

  it('an undefined command in an \\input file is one error in that file', () => {
    const d = parsed(engine, 'undefined-input');
    expect(of(d, 'error')).toEqual([
      { severity: 'error', file: 'sections/intro.tex', line: 2, message: 'Undefined control sequence.' },
    ]);
  });

  // A missing file stops TeX (an emergency stop in nonstop mode): its `l.<n>` comes after "! Emergency
  // stop.", not after the error line, and it is the error's line.
  it('a missing package is one error naming the file, in main.tex, at the line TeX was reading (l.3: it looked past \\usepackage for an option)', () => {
    const d = parsed(engine, 'missing-package');
    expect(of(d, 'error')).toEqual([
      {
        severity: 'error',
        file: 'main.tex',
        line: 3,
        message: "LaTeX Error: File `nosuchpackage.sty' not found.",
      },
    ]);
  });

  it('a missing \\input file is one error naming the file, in main.tex, on the line of the \\input', () => {
    const d = parsed(engine, 'missing-input');
    expect(of(d, 'error')).toEqual([
      {
        severity: 'error',
        file: 'main.tex',
        line: 5,
        message: "LaTeX Error: File `chapters/missing.tex' not found.",
      },
    ]);
  });

  it('an undefined reference is a warning on its line, and no error', () => {
    const d = parsed(engine, 'undefined-reference');
    expect(of(d, 'error')).toEqual([]);
    expect(of(d, 'warning')).toEqual([
      {
        severity: 'warning',
        file: 'main.tex',
        line: 4,
        message: "Reference `sec:nowhere' on page 1 undefined on input line 4.",
      },
      { severity: 'warning', file: 'main.tex', line: null, message: 'There were undefined references.' },
    ]);
  });

  it('an overfull box is info at its line, and nothing else is reported', () => {
    const d = parsed(engine, 'overfull-box');
    expect(d).toEqual([
      expect.objectContaining({ severity: 'info', file: 'main.tex', line: 4, message: expect.stringMatching(/^Overfull \\hbox/) }),
    ]);
  });

  it('a multi-line package warning is one warning on its input line, continuation lines joined', () => {
    const d = parsed(engine, 'package-warning');
    expect(of(d, 'error')).toEqual([]);
    const tokens = of(d, 'warning').filter((w) => w.message.startsWith('Token not allowed'));
    expect(tokens).toHaveLength(3);
    expect(tokens[0]).toEqual({
      severity: 'warning',
      file: 'main.tex',
      line: 4,
      message: "Token not allowed in a PDF string (Unicode): removing `math shift' on input line 4.",
    });
    const rerun = of(d, 'warning').find((w) => w.message.startsWith('File `main.out'));
    expect(rerun?.message).toBe("File `main.out' has changed. Rerun to get outlines right or use package `bookmark'.");
  });

  it('a file path wrapped at 79 columns is rejoined', () => {
    const log = REAL_LOGS[`${engine}/long-path`] ?? '';
    // The engine wraps at 79 columns (max_print_line), as the parser assumes.
    expect(log.split('\n').some((l) => l.length === 79 && l.startsWith('(./chapters/'))).toBe(true);
    expect(of(parsed(engine, 'long-path'), 'error')).toEqual([
      { severity: 'error', file: REAL_LONG_PATH, line: 2, message: 'Undefined control sequence.' },
    ]);
  });

  it('attributes nothing to the engine’s own files in a clean run', () => {
    for (const d of parsed(engine, 'undefined-reference')) expect(d.file).toBe('main.tex');
  });
});
