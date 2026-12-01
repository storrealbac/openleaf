// Each rule of latex-index.ts with its test.
import { describe, expect, it } from 'vitest';
import { MAX_CONTEXT_LENGTH, MAX_KEY_LENGTH, MAX_LABELS_PER_FILE, MAX_NAMES_PER_KIND, scanLatex, type LabelEntry } from './latex-index';

const labels = (text: string): LabelEntry[] => [...scanLatex(text).labels];
const keys = (text: string): string[] => labels(text).map((l) => l.key);
const contextOf = (text: string, key: string): string | undefined => labels(text).find((l) => l.key === key)?.context;

describe('scanLatex: what a label is', () => {
  it('reads \\label{key} with its 1-based line', () => {
    expect(labels('one\ntwo \\label{a}\n\nfour\\label{b}')).toEqual([
      { key: 'a', line: 2, context: 'two' },
      { key: 'b', line: 4, context: 'four' },
    ]);
  });

  it('with an optional argument (cleveref), with spaces or a line break before the brace', () => {
    expect(keys('\\label[equation]{c:1} \\label  {c:2} \\label\n  {c:3} \\label\t[x] {c:4}')).toEqual(['c:1', 'c:2', 'c:3', 'c:4']);
  });

  it('not as part of a longer command name', () => {
    expect(keys('\\labelsep{x} \\labelwidth{y} \\labelformat{z}{w} \\Label{v}')).toEqual([]);
  });

  it('not in a comment; an escaped % starts none', () => {
    expect(keys('% \\label{a}\ntext % \\label{b}\n50\\% \\label{c}\n%%\\label{d}')).toEqual(['c']);
  });

  it('not in verbatim-like environments', () => {
    const text = [
      '\\begin{verbatim}\\label{v1}\\end{verbatim}',
      '\\begin{verbatim*}\n\\label{v2}\n\\end{verbatim*}',
      '\\begin{Verbatim}[frame=single]\n\\label{v3}\n\\end{Verbatim}',
      '\\begin{lstlisting}[language=TeX]\n\\label{v4}\n\\end{lstlisting}',
      '\\begin{minted}{latex}\n\\label{v5}\n\\end{minted}',
      '\\begin{comment}\n\\label{v6}\n\\end{comment}',
      '\\begin{filecontents*}{x.tex}\n\\label{v7}\n\\end{filecontents*}',
      '\\begin { verbatim }\\label{v8}\\end{verbatim}',
      'after \\label{kept}',
    ].join('\n');
    expect(keys(text)).toEqual(['kept']);
  });

  it('a verbatim environment never closed hides the rest of the file, as in LaTeX', () => {
    expect(keys('\\label{a}\n\\begin{verbatim}\n\\label{b}\n')).toEqual(['a']);
  });

  it('not after \\verb or \\lstinline, whatever the delimiter; an unclosed \\verb hides nothing past its line', () => {
    expect(keys('\\verb|\\label{a}| \\verb*+\\label{b}+ \\lstinline!\\label{c}! \\lstinline{\\label{d}} \\label{e}')).toEqual(['e']);
    expect(keys('\\verb|\\label{a}\n\\label{f}')).toEqual(['a', 'f']);
  });

  it('a key with a macro parameter (#1, a definition) or a command inside is no label; nor an empty key', () => {
    expect(keys('\\newcommand{\\fig}[1]{\\label{fig:#1}} \\label{\\thesection} \\label{} \\label{  } \\label{ok}')).toEqual(['ok']);
  });

  it('a key is what is between the braces, spaces included; an unclosed one is no label', () => {
    expect(keys('\\label{a b}')).toEqual(['a b']);
    expect(keys('\\label{open\n\nmore \\label{x}')).toEqual(['x']);
  });

  it('counts lines with Windows line endings and across skipped blocks', () => {
    const text = 'a\r\n\\begin{verbatim}\r\nx\r\ny\r\n\\end{verbatim}\r\n% c\r\n\\verb|z| x \\label{l}\r\n';
    expect(labels(text)).toMatchObject([{ key: 'l', line: 7 }]);
  });
});

describe('scanLatex: what a label points at (its context)', () => {
  it('right after a heading: the heading, as plain text', () => {
    expect(contextOf('\\section{Habitat}\n\\label{sec:habitat}', 'sec:habitat')).toBe('Habitat');
    expect(contextOf('\\section{Habitat}\\label{a}', 'a')).toBe('Habitat');
    expect(contextOf('\\chapter*[Short]{The {\\emph{long}} title of Caf\\\'e} % c\n\n  \\label{b}', 'b')).toBe('The long title of Café');
    expect(contextOf('\\subsection{Habitat\\label{c}}', 'c')).toBe('Habitat');
    expect(contextOf('\\subsubsection {Deep}\n% note\n\\label{d}', 'd')).toBe('Deep');
    expect(contextOf('\\paragraph{Para.} \\label{e} \\label{f}', 'f')).toBe('Para.');
  });

  it('a heading followed by text first: the line of the label', () => {
    expect(contextOf('\\section{Habitat}\nFoxes live in dens.\\label{p}', 'p')).toBe('Foxes live in dens.');
  });

  it('in a figure or table: its caption, before or after the label, or around it', () => {
    const fig = '\\begin{figure}\n\\includegraphics{fox}\n\\caption[Short]{A {\\bf red} fox, near Caf\\\'e}\n\\label{fig:fox}\n\\end{figure}';
    expect(contextOf(fig, 'fig:fox')).toBe('A red fox, near Café');
    expect(contextOf('\\begin{table}\\label{t}\\caption{Counts}\\begin{tabular}{l}x\\end{tabular}\\end{table}', 't')).toBe('Counts');
    expect(contextOf('\\begin{figure*}\\caption{Inside\\label{i}}\\end{figure*}', 'i')).toBe('Inside');
    expect(contextOf('\\begin{table}\\caption{Data}\\begin{tabular}{l}x\\label{deep}\\end{tabular}\\end{table}', 'deep')).toBe('Data');
  });

  it('subfigures and minipages with \\captionof each have their own caption', () => {
    const text = [
      '\\begin{figure}',
      '\\begin{subfigure}{.5\\linewidth}\\caption{Left}\\label{l}\\end{subfigure}',
      '\\begin{subfigure}{.5\\linewidth}\\caption{Right}\\label{r}\\end{subfigure}',
      '\\caption{Both}\\label{both}',
      '\\end{figure}',
      '\\begin{minipage}{3cm}\\captionof{table}{Mini}\\label{m}\\end{minipage}',
    ].join('\n');
    expect(labels(text).map((l) => [l.key, l.context])).toEqual([['l', 'Left'], ['r', 'Right'], ['both', 'Both'], ['m', 'Mini']]);
  });

  it('a figure with no caption: the line', () => {
    expect(contextOf('\\begin{figure}\nA plot \\label{np}\n\\end{figure}', 'np')).toBe('A plot');
  });

  it('a caption outside a float or after its end is nobody\'s context', () => {
    expect(contextOf('\\caption{Loose}\nText \\label{x}', 'x')).toBe('Text');
    expect(contextOf('\\begin{figure}\\caption{Gone}\\end{figure}\nNext \\label{y}', 'y')).toBe('Next');
  });

  it('in an equation: the start of its source; in a multi-line one, the row of the label', () => {
    expect(contextOf('\\begin{equation}\n  E = mc^2 \\label{eq:e}\n\\end{equation}', 'eq:e')).toBe('E = mc^2');
    expect(contextOf('\\begin{equation}\\label{eq:f} % mass\n  F = m a\n\\end{equation}', 'eq:f')).toBe('F = m a');
    const align = '\\begin{align}\n  a &= b \\label{r1} \\\\\n  c &= d \\nonumber \\\\\n  e &= f \\label{r3}\n\\end{align}';
    expect(labels(align).map((l) => [l.key, l.context])).toEqual([['r1', 'a = b'], ['r3', 'e = f']]);
    const long = `\\begin{equation*}${'x + '.repeat(50)}y\\label{long}\\end{equation*}`;
    const c = contextOf(long, 'long') ?? '';
    expect(c.length).toBeGreaterThan(MAX_CONTEXT_LENGTH - 4);
    expect(c.length).toBeLessThanOrEqual(MAX_CONTEXT_LENGTH);
    expect(c.startsWith('x + x + ')).toBe(true);
  });

  it('elsewhere: the text of the line, commands dropped and their arguments kept', () => {
    expect(contextOf('We see \\ref{x} in \\textit{Caf\\\'e}~here.\\label{p:a}', 'p:a')).toBe('We see x in Café here.');
    expect(contextOf('\\begin{theorem}[Pythagoras]\\label{thm:p}\nStatement.', 'thm:p')).toBe('Pythagoras');
    expect(contextOf('\\begin{itemize}\n\\item First point \\label{it:a}\n\\end{itemize}', 'it:a')).toBe('First point');
  });

  it('a label alone on its line: the next line, else the line before', () => {
    expect(contextOf('\\begin{theorem}\n\\label{thm:q}\nEvery prime is odd.\n\\end{theorem}', 'thm:q')).toBe('Every prime is odd.');
    expect(contextOf('The last words.\n\\label{end}', 'end')).toBe('The last words.');
  });

  it('a long line: the words just before the label', () => {
    const line = `${'word '.repeat(100)}final words \\label{w} and after`;
    const c = contextOf(line, 'w') ?? '';
    expect(c.length).toBeLessThanOrEqual(MAX_CONTEXT_LENGTH);
    expect(c.endsWith('final words')).toBe(true);
    expect(c.startsWith('…')).toBe(true);
  });

  it('is cut to 80 characters, never inside a surrogate pair', () => {
    const c = contextOf(`\\section{${'a'.repeat(79)}😀 tail}\\label{s}`, 's') ?? '';
    expect(c).toBe('a'.repeat(79));
    const d = contextOf(`\\section{${'😀'.repeat(60)}}\\label{s}`, 's') ?? '';
    expect(d.length).toBe(80);
    expect(d).toBe('😀'.repeat(40));
  });
});

describe('scanLatex: untrusted text', () => {
  it('control and direction-changing characters are dropped from keys and contexts', () => {
    const [l] = labels('A\u0007 line\u202e here\u001b \\label{a\u0000b\u202ec\u2066\u0085\u001b}');
    expect(l).toMatchObject({ key: 'abc', context: 'A line here' });
  });

  it('a key is cut to MAX_KEY_LENGTH, never inside a surrogate pair', () => {
    const [l] = labels(`\\label{${'k'.repeat(MAX_KEY_LENGTH - 1)}😀more}`);
    expect(l?.key).toBe('k'.repeat(MAX_KEY_LENGTH - 1));
  });

  it('at most MAX_LABELS_PER_FILE labels, and MAX_NAMES_PER_KIND inputs, resources and packages', () => {
    const scan = scanLatex(`${'\\label{a}'.repeat(MAX_LABELS_PER_FILE + 5)}${Array.from({ length: MAX_NAMES_PER_KIND + 5 }, (_, i) => `\\input{f${i}}\\usepackage{p${i}}\\addbibresource{b${i}}`).join('')}`);
    expect(scan.labels).toHaveLength(MAX_LABELS_PER_FILE);
    expect(scan.inputs).toHaveLength(MAX_NAMES_PER_KIND);
    expect(scan.packages).toHaveLength(MAX_NAMES_PER_KIND);
    expect(scan.bibResources).toHaveLength(MAX_NAMES_PER_KIND);
  });

  it('never throws, whatever it is given', () => {
    expect(scanLatex(undefined as unknown as string)).toEqual({ labels: [], inputs: [], bibResources: [], packages: [] });
    for (const text of ['\\', '\\label', '\\label{', '\\label[', '\\section{', '\\begin{', '\\begin{figure}\\caption{', '\\verb', '\\verb|', '{'.repeat(10), '}'.repeat(10), '\\input', '\\usepackage[', '%', '\\end{x}']) {
      expect(() => scanLatex(text)).not.toThrow();
    }
  });
});

describe('scanLatex: inputs, bibliography resources, packages', () => {
  it('\\input with or without braces, \\include, \\subfile, \\import and \\subimport, as written, once each', () => {
    const text = '\\input{chapters/one}\n\\input chapters/two.tex\n\\include{three}\n\\subfile{four.tex}\n\\import{dir/}{five}\n\\subimport*{sub}{six}\n\\input{chapters/one}\n% \\input{no}\n\\verb|\\input{no2}|';
    expect(scanLatex(text).inputs).toEqual(['chapters/one', 'chapters/two.tex', 'three', 'four.tex', 'dir/five', 'sub/six']);
  });

  it('\\bibliography{a,b} and \\addbibresource with options', () => {
    const text = '\\bibliography{refs, more/other}\n\\addbibresource[location=remote]{https://example.org/x.bib}\n\\addbibresource{refs.bib}\n\\addglobalbib{g.bib}';
    expect(scanLatex(text).bibResources).toEqual(['refs', 'more/other', 'https://example.org/x.bib', 'refs.bib', 'g.bib']);
  });

  it('\\usepackage[opts]{a,b} over several lines with comments, \\RequirePackage; not in comments', () => {
    const text = '\\usepackage[utf8]{inputenc}\n\\usepackage[font={small,it}]{caption}\n\\usepackage{\n  amsmath, % maths\n  amssymb,\n}[2020/01/01]\n\\RequirePackage{xcolor}\n% \\usepackage{hidden}';
    expect(scanLatex(text).packages).toEqual(['inputenc', 'caption', 'amsmath', 'amssymb', 'xcolor']);
  });
});

describe('scanLatex: time', () => {
  /** The best of three runs, in ms. */
  const time = (text: string): number => {
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      scanLatex(text);
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  };

  it('hostile inputs of a megabyte take linear time', () => {
    const mb = 1_000_000;
    const hostile: [string, string][] = [
      ['open braces', '{'.repeat(mb)],
      ['close braces', '}'.repeat(mb)],
      ['backslashes', '\\'.repeat(mb)],
      ['percent signs', '%'.repeat(mb)],
      ['unclosed labels', '\\label{'.repeat(mb / 7)],
      ['labels', '\\label{a}'.repeat(mb / 9)],
      ['labels with open options', '\\label['.repeat(mb / 7)],
      ['packages with open options', '\\usepackage['.repeat(mb / 12)],
      ['open headings', '\\section{'.repeat(mb / 9)],
      ['open headings with labels', '\\section{\\label{a}'.repeat(mb / 18)],
      ['figures', '\\begin{figure}'.repeat(mb / 14)],
      ['figures with open captions and labels', '\\begin{figure}\\caption{\\label{x}'.repeat(mb / 32)],
      ['equations with labels', '\\begin{align}\\label{a}\\\\'.repeat(mb / 25)],
      ['ends', '\\end{figure}'.repeat(mb / 12)],
      ['verbatims never closed', '\\begin{verbatim}'.repeat(mb / 16)],
      ['verbs never closed', `\\verb#${'a'.repeat(mb)}`],
      ['verb starts', '\\verb'.repeat(mb / 5)],
      ['one line, label at the end', `${'word '.repeat(mb / 5)}\\label{end}`],
      ['labels on one long line', `${'x '.repeat(mb / 4)}${'\\label{k} '.repeat(mb / 20)}`],
      ['line breaks', '\n'.repeat(mb)],
      ['inputs without braces', '\\input '.repeat(mb / 7)],
    ];
    for (const [name, text] of hostile) {
      const ms = time(text);
      console.info(`latex-index: hostile ${name} (${(text.length / 1e6).toFixed(1)} MB) in ${ms.toFixed(1)} ms`);
      // Room for a slow machine: GitHub's took 503 ms for one input on 2026-12-01. A scan that is
      // not linear takes many times longer on a megabyte, so the limit still catches it.
      expect(ms, name).toBeLessThan(1500);
    }
  });

  it('200 files with 2,000 labels in all in under 100 ms', () => {
    const files = Array.from({ length: 200 }, (_, f) => {
      const parts = [`\\chapter{Chapter ${f}}\\label{ch:${f}}`];
      for (let i = 0; i < 9; i++) {
        parts.push(`Some running text about item ${i} of chapter ${f}, long enough to look like a paragraph of a real thesis. `.repeat(8));
        parts.push(i % 3 === 0 ? `\\begin{figure}\\includegraphics{f${f}-${i}}\\caption{Figure ${i} of ${f}}\\label{fig:${f}:${i}}\\end{figure}` : i % 3 === 1 ? `\\begin{equation}x_${i} = ${f}\\label{eq:${f}:${i}}\\end{equation}` : `\\section{Section ${i}}\\label{sec:${f}:${i}}`);
      }
      return parts.join('\n');
    });
    let total = 0;
    for (const t of files) total += scanLatex(t).labels.length;
    expect(total).toBe(2000);
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      for (const t of files) scanLatex(t);
      best = Math.min(best, performance.now() - t0);
    }
    const mb = files.reduce((n, t) => n + t.length, 0) / 1e6;
    console.info(`latex-index: 200 files, 2,000 labels (${mb.toFixed(1)} MB) in ${best.toFixed(1)} ms`);
    expect(best).toBeLessThan(100);
  });
});
