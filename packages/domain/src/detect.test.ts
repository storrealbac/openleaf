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

describe('detectEngine', () => {
  it('defaults to pdflatex', () => {
    expect(detectEngine(files({ 'main.tex': DOC }), 'main.tex')).toBe('pdflatex');
  });

  it('reads $pdf_mode from latexmkrc: 4 is lualatex, 5 is xelatex', () => {
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: '$pdf_mode = 4;\n' }), 'main.tex')).toBe('lualatex');
    expect(detectEngine(files({ 'main.tex': DOC, '.latexmkrc': '$pdf_mode=5;' }), 'main.tex')).toBe('xelatex');
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: '# $pdf_mode = 5;\n$pdf_mode = 1;' }), 'main.tex')).toBe('pdflatex');
  });

  it('reads the engine named in $pdflatex in latexmkrc', () => {
    expect(detectEngine(files({ 'main.tex': DOC, latexmkrc: "$pdflatex = 'xelatex %O %S';" }), 'main.tex')).toBe('xelatex');
  });

  it('lets latexmkrc win over the magic comment and packages', () => {
    const main = '% !TEX program = xelatex\n\\documentclass{article}\\usepackage{fontspec}';
    expect(detectEngine(files({ 'main.tex': main, latexmkrc: '$pdf_mode = 4;' }), 'main.tex')).toBe('lualatex');
  });

  it('reads % !TEX program and !TEX TS-program, case-insensitively', () => {
    expect(detectEngine(files({ 'main.tex': `% !TEX program = lualatex\n${DOC}` }), 'main.tex')).toBe('lualatex');
    expect(detectEngine(files({ 'main.tex': `%!TeX TS-program = XeLaTeX\n${DOC}` }), 'main.tex')).toBe('xelatex');
  });

  it('lets the magic comment win over packages', () => {
    const main = '% !TEX program = pdflatex\n\\documentclass{article}\\usepackage{fontspec}';
    expect(detectEngine(files({ 'main.tex': main }), 'main.tex')).toBe('pdflatex');
  });

  it.each(['fontspec', 'xeCJK', 'polyglossia', 'ctex'])('gives xelatex for \\usepackage{%s}', (pkg) => {
    expect(detectEngine(files({ 'main.tex': `\\documentclass{article}\n\\usepackage[opt]{amsmath,${pkg}}\n` }), 'main.tex')).toBe('xelatex');
  });

  it('gives xelatex for a ctex document class', () => {
    expect(detectEngine(files({ 'main.tex': '\\documentclass{ctexart}' }), 'main.tex')).toBe('xelatex');
  });

  it('gives lualatex for luacode or \\directlua, even with fontspec', () => {
    expect(detectEngine(files({ 'main.tex': '\\documentclass{article}\\usepackage{luacode}' }), 'main.tex')).toBe('lualatex');
    expect(
      detectEngine(files({ 'main.tex': '\\documentclass{article}\\usepackage{fontspec}\\directlua{tex.print("x")}' }), 'main.tex'),
    ).toBe('lualatex');
  });

  it('ignores commented-out packages', () => {
    expect(detectEngine(files({ 'main.tex': '\\documentclass{article}\n%\\usepackage{fontspec}\n' }), 'main.tex')).toBe('pdflatex');
  });

  it('follows \\input files from the main file', () => {
    const t = files({ 'main.tex': '\\documentclass{article}\n\\input{preamble}\n', 'preamble.tex': '\\usepackage{fontspec}' });
    expect(detectEngine(t, 'main.tex')).toBe('xelatex');
  });

  it('does not loop on recursive \\input', () => {
    const t = files({ 'main.tex': '\\documentclass{article}\\input{a}', 'a.tex': '\\input{main}' });
    expect(detectEngine(t, 'main.tex')).toBe('pdflatex');
  });

  it('copes with a missing main file', () => {
    expect(detectEngine(files({ latexmkrc: '$pdf_mode = 5;' }), '')).toBe('xelatex');
    expect(detectEngine(new Map(), 'main.tex')).toBe('pdflatex');
  });
});

describe('latexmkrcFor', () => {
  it('is null for pdflatex and sets $pdf_mode otherwise', () => {
    expect(latexmkrcFor('pdflatex')).toBeNull();
    const t = (e: 'xelatex' | 'lualatex') => detectEngine(files({ 'main.tex': DOC, latexmkrc: latexmkrcFor(e) ?? '' }), 'main.tex');
    expect(t('xelatex')).toBe('xelatex');
    expect(t('lualatex')).toBe('lualatex');
  });
});
