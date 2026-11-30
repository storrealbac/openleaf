import { describe, expect, it } from 'vitest';
import { detectEngine, detectMainFile, latexmkrcFor } from './detect';

const DOC = '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n';
const files = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe('detectMainFile', () => {
  it('returns null when no file has an uncommented \\documentclass', () => {
    expect(detectMainFile(files({ 'a.tex': 'hello', 'b.tex': '% \\documentclass{article}\n' }))).toBeNull();
    expect(detectMainFile(new Map())).toBeNull();
  });

  it('ignores a commented \\documentclass but sees one after an escaped percent', () => {
    expect(detectMainFile(files({ 'a.tex': '  %\\documentclass{x}', 'b.tex': '50\\% off \\documentclass{article}' }))).toBe('b.tex');
  });

  it('only considers .tex files', () => {
    expect(detectMainFile(files({ 'notes.md': DOC, 'paper.tex': DOC }))).toBe('paper.tex');
    expect(detectMainFile(files({ 'notes.md': DOC }))).toBeNull();
  });

  it('prefers main.tex at the root', () => {
    expect(detectMainFile(files({ 'a.tex': DOC, 'main.tex': DOC, 'sub/main.tex': DOC }))).toBe('main.tex');
  });

  it('prefers a root file over a shorter path in a folder', () => {
    expect(detectMainFile(files({ 'x/a.tex': DOC, 'thesis.tex': DOC }))).toBe('thesis.tex');
  });

  it('then takes the shortest path, then the alphabetically first', () => {
    expect(detectMainFile(files({ 'chapters/long-name.tex': DOC, 'src/p.tex': DOC }))).toBe('src/p.tex');
    expect(detectMainFile(files({ 'b.tex': DOC, 'a.tex': DOC }))).toBe('a.tex');
  });

  it('ranks subfiles and standalone documents after real ones', () => {
    expect(
      detectMainFile(files({ 'a.tex': '\\documentclass[main.tex]{subfiles}', 'paper.tex': DOC })),
    ).toBe('paper.tex');
    expect(detectMainFile(files({ 'fig.tex': '\\documentclass{standalone}' }))).toBe('fig.tex');
  });
});

const PDFLATEX = { engine: 'pdflatex', replaced: false, setting: 'pdflatex' };
const XELATEX = { engine: 'xelatex', replaced: false, setting: 'xelatex' };
/** What a project that asks for LuaLaTeX reads as: XeLaTeX, replaced, the request kept as the setting. */
const ASKS_FOR_LUALATEX = { engine: 'xelatex', replaced: true, setting: 'lualatex' };
const engineOf = (t: ReadonlyMap<string, string>, main = 'main.tex') => detectEngine(t, main).engine;

describe('detectEngine', () => {
  it('defaults to pdflatex', () => {
    expect(detectEngine(files({ 'main.tex': DOC }), 'main.tex')).toEqual(PDFLATEX);
  });

  it('reads $pdf_mode from latexmkrc: 5 is xelatex, 4 (LuaLaTeX) is xelatex in its place', () => {
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: '$pdf_mode = 4;\n' }), 'main.tex')).toEqual(ASKS_FOR_LUALATEX);
    expect(detectEngine(files({ 'main.tex': DOC, '.latexmkrc': '$pdf_mode=5;' }), 'main.tex')).toEqual(XELATEX);
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: '# $pdf_mode = 5;\n$pdf_mode = 1;' }), 'main.tex')).toEqual(PDFLATEX);
  });

  it('reads the engine named in $pdflatex in latexmkrc', () => {
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: "$pdflatex = 'xelatex %O %S';" }), 'main.tex')).toEqual(XELATEX);
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: "$pdflatex = 'lualatex %O %S';" }), 'main.tex')).toEqual(ASKS_FOR_LUALATEX);
  });

  it('lets latexmkrc win over the magic comment and packages', () => {
    const main = '% !TEX program = pdflatex\n\\documentclass{article}\\usepackage{fontspec}';
    expect(engineOf(files({ 'main.tex': main, latexmkrc: '$pdf_mode = 5;' }))).toBe('xelatex');
    expect(detectEngine(files({ 'main.tex': main, latexmkrc: '$pdf_mode = 4;' }), 'main.tex')).toEqual(ASKS_FOR_LUALATEX);
  });

  it('reads % !TEX program and !TEX TS-program, case-insensitively', () => {
    expect(detectEngine(files({ 'main.tex': `% !TEX program = xelatex\n${DOC}` }), 'main.tex')).toEqual(XELATEX);
    expect(detectEngine(files({ 'main.tex': `%!TeX TS-program = XeLaTeX\n${DOC}` }), 'main.tex')).toEqual(XELATEX);
  });

  it.each(['lualatex', 'LuaLaTeX', 'luatex', 'luahbtex', 'lualatex-dev'])(
    'reads %% !TEX program = %s as a request for LuaLaTeX: xelatex, replaced',
    (name) => {
      expect(detectEngine(files({ 'main.tex': `% !TEX program = ${name}\n${DOC}` }), 'main.tex')).toEqual(ASKS_FOR_LUALATEX);
    },
  );

  it('ignores a magic comment naming no engine it knows, as before, and goes on to the packages', () => {
    expect(detectEngine(files({ 'main.tex': `% !TEX program = context\n${DOC}` }), 'main.tex')).toEqual(PDFLATEX);
    const main = '% !TEX program = context\n\\documentclass{article}\\usepackage{fontspec}';
    expect(engineOf(files({ 'main.tex': main }))).toBe('xelatex');
  });

  it('lets the magic comment win over packages', () => {
    const main = '% !TEX program = pdflatex\n\\documentclass{article}\\usepackage{fontspec}';
    expect(engineOf(files({ 'main.tex': main }))).toBe('pdflatex');
  });

  it.each(['fontspec', 'xeCJK', 'polyglossia', 'ctex'])('gives xelatex for \\usepackage{%s}', (pkg) => {
    expect(detectEngine(files({ 'main.tex': `\\documentclass{article}\n\\usepackage[opt]{amsmath,${pkg}}\n` }), 'main.tex')).toEqual(XELATEX);
  });

  it('gives xelatex for a ctex document class', () => {
    expect(engineOf(files({ 'main.tex': '\\documentclass{ctexart}' }))).toBe('xelatex');
  });

  it('reads luacode or \\directlua as asking for LuaLaTeX, even with fontspec: xelatex, replaced', () => {
    expect(detectEngine(files({ 'main.tex': '\\documentclass{article}\\usepackage{luacode}' }), 'main.tex')).toEqual(ASKS_FOR_LUALATEX);
    expect(
      detectEngine(files({ 'main.tex': '\\documentclass{article}\\usepackage{fontspec}\\directlua{tex.print("x")}' }), 'main.tex'),
    ).toEqual(ASKS_FOR_LUALATEX);
  });

  it('ignores commented-out packages', () => {
    expect(engineOf(files({ 'main.tex': '\\documentclass{article}\n%\\usepackage{fontspec}\n' }))).toBe('pdflatex');
  });

  it('follows \\input files from the main file', () => {
    const t = files({ 'main.tex': '\\documentclass{article}\n\\input{preamble}\n', 'preamble.tex': '\\usepackage{fontspec}' });
    expect(engineOf(t)).toBe('xelatex');
  });

  it('does not loop on recursive \\input', () => {
    const t = files({ 'main.tex': '\\documentclass{article}\\input{a}', 'a.tex': '\\input{main}' });
    expect(engineOf(t)).toBe('pdflatex');
  });

  it('copes with a missing main file', () => {
    expect(engineOf(files({ latexmkrc: '$pdf_mode = 5;' }), '')).toBe('xelatex');
    expect(engineOf(new Map())).toBe('pdflatex');
  });
});

describe('latexmkrcFor', () => {
  it('is null for pdflatex and sets $pdf_mode for xelatex', () => {
    expect(latexmkrcFor('pdflatex')).toBeNull();
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: latexmkrcFor('xelatex') ?? '' }), 'main.tex')).toEqual(XELATEX);
  });
});
