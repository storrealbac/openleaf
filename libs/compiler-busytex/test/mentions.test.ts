import { describe, expect, it } from 'vitest';
import { mentions } from '../src/mentions';
import { predict, type PackagePrefetch } from '../src/predict';

const names = (source: string): string[] => mentions(source).map((m) => `${m.kind}:${m.name}${m.options.length ? `[${m.options.join('|')}]` : ''}`);

describe('mentions', () => {
  it('reads the class, the packages with their options, and the libraries', () => {
    const source = [
      '\\documentclass[letterpaper, 10pt]{article}',
      '\\usepackage[utf8]{inputenc}',
      '\\usepackage{amsmath, amssymb}',
      '\\usepackage[top=3cm,bottom=3cm]{geometry}',
      '\\usepackage[backend = biber, style=apa]{biblatex}',
      '\\usetikzlibrary{babel,arrows.meta,decorations.pathreplacing}',
      '\\usepgfplotslibrary{fillbetween}',
      '\\usetheme{Madrid}\\usecolortheme[named=blue]{structure}',
      '\\setdefaultlanguage{spanish}',
      '\\bibliographystyle{plain}',
    ].join('\n');
    expect(names(source)).toEqual([
      'class:article[letterpaper|10pt]',
      'pkg:inputenc[utf8]',
      'pkg:amsmath',
      'pkg:amssymb',
      'pkg:geometry[top=3cm|bottom=3cm]',
      'pkg:biblatex[backend=biber|style=apa]',
      'tikz:babel',
      'tikz:arrows.meta',
      'tikz:decorations.pathreplacing',
      'pgfplots:fillbetween',
      'theme:Madrid',
      'colortheme:structure[named=blue]',
      'language:spanish',
      'bst:plain',
    ]);
  });

  it('skips what a comment hides, and keeps a line after an escaped percent sign', () => {
    expect(names('% \\usepackage{tikz}\n50\\% \\usepackage{booktabs} % \\usepackage{array}\n')).toEqual(['pkg:booktabs']);
  });

  it('reads both forms of \\input and leaves other commands that start the same way', () => {
    const source = '\\input{sections/intro}\n\\input tikz.code.tex\n\\includegraphics[width=1cm]{fig.pdf}\n\\inputencoding{utf8}\n\\include{chapter}';
    expect(names(source)).toEqual(['input:sections/intro', 'input:chapter', 'input:tikz.code.tex']);
  });

  it('leaves out a name or an option that holds a macro or a parameter', () => {
    const source = '\\RequirePackage{\\my@package}\n\\usepackage[pdftitle={A, B},hidelinks,\\opts]{hyperref}\n\\input{#1.def}\n';
    expect(names(source)).toEqual(['pkg:hyperref[hidelinks]']);
  });

  it('a package required with its class options is read as a package', () => {
    expect(names('\\LoadClassWithOptions{article}\\RequirePackageWithOptions{geometry}')).toEqual(['class:article', 'pkg:geometry']);
  });
});

describe('predict', () => {
  const data: PackagePrefetch = {
    version: 'test',
    paths: ['a.sty', 'b.sty', 't1.def', 'xe.sty', 'ec1095.tfm', 'size11.clo', 'es.ldf'],
    sets: [[0], [1], [2], [3], [4], [5], [6], []],
    keys: {
      'class:article': [7, 7, 7],
      'class:article[11pt]': [5, 5, 5],
      'class:article[11pt]&pkg:fontenc[T1]': [4, -1, -1],
      'pkg:a': [0, 3, -1],
      'pkg:b': [1, 1, 1],
      'pkg:fontenc': [7, 7, 7],
      'pkg:fontenc[T1]': [2, 7, 7],
      'pkg:babel': [7, 7, 7],
      'pkg:babel[spanish]': [6, 6, 6],
    },
  };
  const run = (source: string, engine: 'pdflatex' | 'xelatex' | 'lualatex', seen = new Set<string>()) => {
    const found = mentions(source);
    const classOptions = found.filter((m) => m.kind === 'class').flatMap((m) => m.options);
    const { paths, unknown } = predict(data, found, engine, classOptions, seen);
    return { paths: paths.sort(), unknown: unknown.map(([name]) => name) };
  };

  it('gives the recorded files of each mention for the engine, and the file names of what was not recorded', () => {
    expect(run('\\usepackage{a,b,c}', 'pdflatex')).toEqual({ paths: ['a.sty', 'b.sty'], unknown: ['c.sty'] });
    expect(run('\\usepackage{a,b,c}', 'xelatex')).toEqual({ paths: ['b.sty', 'xe.sty'], unknown: ['c.sty'] });
    expect(run('\\usepackage{a,b,c}', 'lualatex')).toEqual({ paths: ['b.sty'], unknown: ['a.sty', 'c.sty'] });
  });

  it('adds what an option brings, and what two mentions bring only together', () => {
    expect(run('\\documentclass[11pt]{article}\\usepackage[T1]{fontenc}', 'pdflatex').paths).toEqual(['ec1095.tfm', 'size11.clo', 't1.def']);
    expect(run('\\documentclass{article}\\usepackage[T1]{fontenc}', 'pdflatex').paths).toEqual(['t1.def']);
  });

  it('offers the class options to every package', () => {
    expect(run('\\documentclass[spanish]{article}\\usepackage{babel}', 'pdflatex').paths).toEqual(['es.ldf']);
  });

  it('answers each mention once across rounds', () => {
    const seen = new Set<string>();
    expect(run('\\usepackage{a,c}', 'pdflatex', seen)).toEqual({ paths: ['a.sty'], unknown: ['c.sty'] });
    expect(run('\\usepackage{a,c}\\RequirePackage{b}', 'pdflatex', seen)).toEqual({ paths: ['b.sty'], unknown: [] });
  });

  it('names the files to look for when a library, a theme or a style was not recorded', () => {
    const source = '\\usetikzlibrary{calc}\\usetheme{Madrid}\\bibliographystyle{plain}\\input{glyphtounicode}';
    expect(run(source, 'pdflatex').unknown).toEqual(['tikzlibrarycalc.code.tex', 'pgflibrarycalc.code.tex', 'beamerthemeMadrid.sty', 'plain.bst', 'glyphtounicode']);
  });
});
