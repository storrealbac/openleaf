import { describe, expect, it } from 'vitest';
import { readEngine } from './engine';
import { planImport } from './import-plan';

const utf8 = (s: string) => new TextEncoder().encode(s);
const MAIN = '\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\n\\input{sec/a}\n\\end{document}\n';
/** "café" in Latin-1: 0xE9 is not valid UTF-8 on its own. */
const LATIN1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

describe('planImport', () => {
  it('cleans a real-world Overleaf zip listing', () => {
    const plan = planImport([
      { path: 'proj/main.tex', bytes: utf8(MAIN) },
      { path: 'proj\\sec\\a.tex', bytes: utf8('Section A.\n') },
      { path: 'proj/fig.png', bytes: PNG },
      { path: 'proj/old.tex', bytes: LATIN1 },
      { path: '__MACOSX/proj/._main.tex', bytes: Uint8Array.from([0, 5, 22, 7]) },
      { path: 'proj/.DS_Store', bytes: Uint8Array.from([0, 0, 0, 1]) },
      { path: 'proj/.project/manifest.json', bytes: utf8('{}') },
    ]);
    expect([...plan.texts.keys()].sort()).toEqual(['main.tex', 'old.tex', 'sec/a.tex']);
    expect(plan.texts.get('main.tex')).toBe(MAIN);
    expect(plan.texts.get('old.tex')).toBe('café\n');
    expect(plan.encodings).toEqual(new Map([['old.tex', 'windows-1252']]));
    expect([...plan.binaries.keys()].sort()).toEqual(['fig.png']);
    expect(plan.binaries.get('fig.png')).toEqual(PNG);
    expect([...plan.skipped].sort()).toEqual(
      ['__MACOSX/proj/._main.tex', 'proj/.DS_Store', 'proj/.project/manifest.json'].sort(),
    );
    expect(plan.mainFile).toBe('main.tex');
    expect(plan.engine).toBe('xelatex');
  });

  it('finds the main file in a Latin-1 .tex file', () => {
    const latin1Main = Uint8Array.from([...utf8('\\documentclass{article}\n\\usepackage[latin1]{inputenc}\n% Universit'), 0xe4, 0x74, 0x0a]);
    const plan = planImport([{ path: 'talk.tex', bytes: latin1Main }]);
    expect(plan.mainFile).toBe('talk.tex');
    expect(plan.encodings.get('talk.tex')).toBe('windows-1252');
    expect(plan.texts.get('talk.tex')).toContain('% Universität');
  });

  it('keeps a .tex file that is neither UTF-8 nor printable windows-1252 as a binary', () => {
    const bytes = Uint8Array.from([0x41, 0xe9, 0x00, 0x42]);
    const plan = planImport([{ path: 'odd.tex', bytes }]);
    expect(plan.binaries.get('odd.tex')).toEqual(bytes);
    expect(plan.texts.size).toBe(0);
    expect(plan.encodings.size).toBe(0);
  });

  it('copies binary bytes, so later changes to the input do not leak in', () => {
    const bytes = PNG.slice();
    const plan = planImport([{ path: 'fig.png', bytes }]);
    bytes[0] = 0;
    expect(plan.binaries.get('fig.png')?.[0]).toBe(0x89);
  });

  it('keeps paths as they are when there is no single top-level folder', () => {
    const plan = planImport([
      { path: 'main.tex', bytes: utf8(MAIN) },
      { path: 'sec/a.tex', bytes: utf8('A') },
    ]);
    expect([...plan.texts.keys()].sort()).toEqual(['main.tex', 'sec/a.tex']);
  });

  it('strips the top-level folder of a one-file zip too', () => {
    const plan = planImport([{ path: 'proj/main.tex', bytes: utf8('\\documentclass{article}') }]);
    expect([...plan.texts.keys()]).toEqual(['main.tex']);
    expect(plan.mainFile).toBe('main.tex');
  });

  it('strips only one level of common folder', () => {
    const plan = planImport([
      { path: 'a/b/main.tex', bytes: utf8('x') },
      { path: 'a/b/c.tex', bytes: utf8('y') },
    ]);
    expect([...plan.texts.keys()].sort()).toEqual(['b/c.tex', 'b/main.tex']);
  });

  it('keeps .latexmkrc and reads the engine from it', () => {
    const plan = planImport([
      { path: 'p/main.tex', bytes: utf8('\\documentclass{article}') },
      { path: 'p/.latexmkrc', bytes: utf8('$pdf_mode = 4;') },
    ]);
    expect(plan.texts.has('.latexmkrc')).toBe(true);
    // $pdf_mode = 4 asks for LuaLaTeX: the request is kept as the setting, which reads as XeLaTeX.
    expect(plan.engine).toBe('lualatex');
  });

  it('keeps the request of a main file that asks for LuaLaTeX as the setting, which reads as XeLaTeX', () => {
    const plan = planImport([{ path: 'p/main.tex', bytes: utf8('% !TEX program = lualatex\n\\documentclass{article}') }]);
    expect(plan.engine).toBe('lualatex');
    expect(readEngine(plan.engine)).toEqual({ engine: 'xelatex', replaced: true, setting: 'lualatex' });
  });

  it('skips paths that escape the project and duplicate paths', () => {
    const plan = planImport([
      { path: 'main.tex', bytes: utf8('\\documentclass{article}') },
      { path: '../evil.tex', bytes: utf8('x') },
      { path: '/etc/passwd', bytes: utf8('x') },
      { path: 'a\\b.tex', bytes: utf8('first') },
      { path: 'a/b.tex', bytes: utf8('second') },
    ]);
    expect(plan.texts.get('a/b.tex')).toBe('first');
    expect([...plan.skipped].sort()).toEqual(['../evil.tex', '/etc/passwd', 'a/b.tex'].sort());
  });

  it('treats unknown extensions as binary even when they are valid UTF-8', () => {
    const plan = planImport([{ path: 'data.weird', bytes: utf8('hello') }]);
    expect(plan.binaries.has('data.weird')).toBe(true);
  });

  it('reports no main file and pdflatex for a project without \\documentclass', () => {
    const plan = planImport([{ path: 'notes.tex', bytes: utf8('just text') }]);
    expect(plan.mainFile).toBeNull();
    expect(plan.engine).toBe('pdflatex');
  });

  it('skips Thumbs.db and other hidden folders such as .git', () => {
    const plan = planImport([
      { path: 'main.tex', bytes: utf8('\\documentclass{article}') },
      { path: 'img/Thumbs.db', bytes: Uint8Array.from([1]) },
      { path: '.git/HEAD', bytes: utf8('ref: x') },
    ]);
    expect([...plan.skipped].sort()).toEqual(['.git/HEAD', 'img/Thumbs.db']);
  });
});
