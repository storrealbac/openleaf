import { describe, expect, it } from 'vitest';
import {
  CLEAN,
  FILE_LINE_ERROR,
  UNDEFINED_IN_INPUT,
  UNDEFINED_IN_MAIN,
  WARNINGS,
  WRAPPED_PATH,
} from './log-fixtures.test-data';
import { parseLatexLog } from './log-parser';
import type { Diagnostic } from './types';

const errors = (d: Diagnostic[]) => d.filter((x) => x.severity === 'error');

describe('parseLatexLog', () => {
  it('reports an undefined control sequence on line 12 of main.tex', () => {
    const found = errors(parseLatexLog(UNDEFINED_IN_MAIN, 'main.tex'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'error', file: 'main.tex', line: 12 });
    expect(found[0]?.message).toContain('Undefined control sequence');
  });

  it('reports an error inside an \\input file against that file', () => {
    const found = errors(parseLatexLog(UNDEFINED_IN_INPUT, 'main.tex'));
    expect(found).toEqual([
      expect.objectContaining({ severity: 'error', file: 'sections/intro.tex', line: 7 }),
    ]);
  });

  it('turns "LaTeX Warning: Reference ... on input line 40" into a warning on line 40', () => {
    const all = parseLatexLog(WARNINGS, 'main.tex');
    const ref = all.find((d) => d.message.includes('fig:missing'));
    expect(ref).toMatchObject({ severity: 'warning', file: 'main.tex', line: 40 });
    expect(all.find((d) => d.message.includes('knuth1984'))).toMatchObject({ severity: 'warning', line: 42 });
  });

  it('joins a multi-line package warning and takes its line', () => {
    const all = parseLatexLog(WARNINGS, 'main.tex');
    const hyperref = all.find((d) => d.message.includes('Token not allowed'));
    expect(hyperref).toMatchObject({ severity: 'warning', file: 'main.tex', line: 70 });
    expect(hyperref?.message).toContain('removing');
  });

  it('reports overfull and underfull boxes as info at their first line', () => {
    const info = parseLatexLog(WARNINGS, 'main.tex').filter((d) => d.severity === 'info');
    expect(info).toEqual([
      expect.objectContaining({ file: 'main.tex', line: 55, message: expect.stringContaining('Overfull') }),
      expect.objectContaining({ file: 'main.tex', line: 61, message: expect.stringContaining('Underfull') }),
    ]);
  });

  it('gives no errors for a log with warnings only', () => {
    expect(errors(parseLatexLog(WARNINGS, 'main.tex'))).toEqual([]);
  });

  it('gives nothing at all for a clean log', () => {
    expect(parseLatexLog(CLEAN, 'main.tex')).toEqual([]);
  });

  it('reads -file-line-error lines and skips the follow-on emergency stop', () => {
    const found = errors(parseLatexLog(FILE_LINE_ERROR, 'main.tex'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'main.tex', line: 3 });
    expect(found[0]?.message).toContain('nonexistent.sty');
  });

  it('rejoins a file name wrapped at 79 columns and strips the project root', () => {
    const wrapped = WRAPPED_PATH.split('\n')[6] ?? '';
    expect(wrapped).toHaveLength(79);
    const found = errors(parseLatexLog(WRAPPED_PATH, 'main.tex'));
    expect(found).toEqual([
      expect.objectContaining({
        file: `chapters/${'a'.repeat(46)}introduction.tex`,
        line: 5,
      }),
    ]);
  });

  it('handles an error with no l.<n> line', () => {
    const log = '(./main.tex\n! TeX capacity exceeded, sorry [text input levels=10].\n)\n';
    expect(parseLatexLog(log, 'main.tex')).toEqual([
      { severity: 'error', file: 'main.tex', line: null, message: 'TeX capacity exceeded, sorry [text input levels=10].' },
    ]);
  });

  it('survives unbalanced parentheses and an empty log', () => {
    expect(parseLatexLog('', 'main.tex')).toEqual([]);
    const log = '(./main.tex ((( ))))))))\n! Undefined control sequence.\nl.3 \\x\n';
    expect(errors(parseLatexLog(log, 'main.tex'))[0]).toMatchObject({ line: 3 });
  });

  it('reads the FakeCompiler log format', () => {
    const log = 'This is FakeCompiler (pdflatex)\n(./main.tex\n(./sec/a.tex\n! Undefined control sequence.\nl.4 \\undefinedFoo\n)\nOutput written on main.pdf (1 page).\n';
    expect(errors(parseLatexLog(log, 'main.tex'))).toEqual([
      expect.objectContaining({ file: 'sec/a.tex', line: 4 }),
    ]);
  });
});
