// Each rule of word-count.ts with its test. The expected figures follow
// texcount 3.1.1's default rules (the tables of texcount.pl: %TeXmacro,
// %TeXenvir, %TeXpreamble, %TeXfloatinc, %TeXmacrocount, %TeXfileinclude and
// the package rules), counted by hand: there is no native texcount here.
import { describe, expect, it } from 'vitest';
import { countWords, type WordCount } from './word-count';

/** The counts of a main.tex made of a preamble-less body. */
function body(text: string, extra: Record<string, string> = {}): WordCount {
  const main = `\\documentclass{article}\n\\begin{document}\n${text}\n\\end{document}\n`;
  return countWords(new Map([['main.tex', main], ...Object.entries(extra)]), 'main.tex');
}
const words = (text: string): number => body(text).words;

describe('words in the running text', () => {
  it('counts words separated by spaces and punctuation', () => {
    expect(words('Hello, world. Two more!')).toBe(4);
  });

  it('a word is letters and digits, joined by single hyphens, apostrophes and full stops', () => {
    expect(words('well-known')).toBe(1);
    expect(words("don't")).toBe(1);
    expect(words('e.g. this')).toBe(2);
    expect(words('3.14 and 2024')).toBe(3);
    expect(words('a -- b')).toBe(2);
  });

  it('accents written as macros and letter macros are part of the word', () => {
    expect(words("caf\\'e na\\\"{i}ve stra\\ss e")).toBe(3);
    expect(words('naïve Ærø')).toBe(2);
  });

  it('a tie or a symbol separates words', () => {
    expect(words('Fig.~1 a/b')).toBe(4);
  });

  it('counts each Chinese, Japanese or Korean character as one word', () => {
    expect(words('日本語 text')).toBe(4);
  });

  it('does not count comments; an escaped % is not one', () => {
    expect(words('one % two three\nfour')).toBe(2);
    expect(words('50\\% off')).toBe(2);
  });

  it('skips a %TC:ignore region up to %TC:endignore', () => {
    expect(words('one\n%TC:ignore\ntwo three\n%TC:endignore\nfour')).toBe(2);
  });

  it('ignores the preamble, except \\title (a heading) and \\thanks (other words)', () => {
    const count = countWords(
      new Map([['main.tex', '\\documentclass{article}\n\\usepackage{amsmath}\nPreamble words here.\n\\title{A Title\\thanks{Funded}}\n\\author{Ada Lovelace}\n\\begin{document}\n\\maketitle\nBody.\n\\end{document}\n']]),
      'main.tex',
    );
    expect(count).toMatchObject({ words: 1, headers: 2, captions: 1 });
  });

  it('does not count what follows \\end{document}', () => {
    expect(words('Inside.\n\\end{document}\nOutside words')).toBe(1);
  });

  it('counts \\LaTeX and \\TeX as one word each', () => {
    expect(words('\\LaTeX{} and \\TeX')).toBe(3);
  });
});

describe('headings, captions and footnotes', () => {
  it('counts the words of sectioning commands as heading words, the short title not at all', () => {
    expect(body('\\section{Two Words}\n\\subsection*{One}\n\\chapter[Short]{Long Title}\n\\paragraph{P} text')).toMatchObject({ words: 1, headers: 6 });
  });

  it('the abstract environment adds one heading word ("Abstract"); its text is running text', () => {
    expect(body('\\begin{abstract}\nThree words here\n\\end{abstract}')).toMatchObject({ words: 3, headers: 1 });
  });

  it('counts captions, footnotes and margin notes apart', () => {
    expect(body('Text\\footnote{A note here.} more.\\marginpar{Side} \\caption{Loose caption}')).toMatchObject({ words: 2, captions: 6 });
  });

  it('in a float only the caption counts', () => {
    const c = body('\\begin{figure}[ht]\n\\centering\nStray words\n\\includegraphics[width=3cm]{plot}\n\\caption[Short]{The plot of it}\n\\label{fig:plot}\n\\end{figure}\nAfter.');
    expect(c).toMatchObject({ words: 1, captions: 4 });
  });
});

describe('math', () => {
  it('counts inline formulas, not the words in them', () => {
    expect(body('Let $x = y$ and \\(a+b\\) hold, with \\begin{math}z\\end{math}.')).toMatchObject({ words: 4, inlineMath: 3, displayMath: 0 });
  });

  it('counts displayed formulas: $$, \\[, equation, align, eqnarray and their starred forms, displaymath', () => {
    const c = body(
      '$$a$$ \\[b\\]\n\\begin{equation}c\\end{equation}\n\\begin{equation*}d\\end{equation*}\n\\begin{align}e\\end{align}\n\\begin{align*}f\\end{align*}\n\\begin{eqnarray}g\\end{eqnarray}\n\\begin{displaymath}h\\end{displaymath}',
    );
    expect(c).toMatchObject({ words: 0, inlineMath: 0, displayMath: 8 });
  });

  it('a formula in an ignored place is not counted', () => {
    expect(body('\\begin{tabular}{l} $x$ \\end{tabular}')).toMatchObject({ inlineMath: 0 });
  });
});

describe('commands', () => {
  it('counts the arguments of text commands and of commands it does not know', () => {
    expect(words('\\textbf{bold words} \\emph{two more} \\mbox{boxed} \\unknownmacro[opt]{counted}')).toBe(6);
  });

  it('does not count the arguments of reference, layout and definition commands', () => {
    expect(words('See \\ref{sec:a}, \\label{x} \\pageref{y} \\eqref{z} \\vspace{1cm} \\hspace*{2em} \\rule{1pt}{2pt} \\includegraphics{a.png}')).toBe(1);
    expect(words('\\newcommand{\\foo}[1]{defined words} \\renewcommand\\bar{more} \\def\\baz{ignored text} \\setlength{\\parindent}{0pt} kept')).toBe(1);
  });

  it('counts a citation\'s optional text, not its key', () => {
    expect(words('As \\cite[p.~5]{knuth} and \\citep{lamport} say.')).toBe(5);
  });

  it('counts the label of an \\item and its text', () => {
    expect(words('\\begin{itemize}\n\\item[First] one\n\\item two words\n\\end{itemize}')).toBe(4);
  });

  it('a multicolumn cell counts its text, the rest of a table nothing', () => {
    expect(words('\\begin{tabular}{ll}\na & b \\\\ \\multicolumn{2}{c}{Spanned}\n\\end{tabular}')).toBe(0);
    expect(words('\\multicolumn{2}{c}{Spanned cell}')).toBe(2);
  });

  it('hyperref: \\url is one word, \\href counts its text', () => {
    const main = '\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n\\url{https://example.org/a-b} \\href{https://x.org}{two words}\n\\end{document}\n';
    expect(countWords(new Map([['main.tex', main]]), 'main.tex').words).toBe(3);
  });
});

describe('ignored regions', () => {
  it('ignores verbatim, \\verb, tabular, tabbing, tikzpicture and the bibliography', () => {
    expect(words('\\begin{verbatim}\nnot \\counted {at all\n\\end{verbatim}\nx \\verb|not counted| \\verb+no+ y')).toBe(2);
    expect(words('\\begin{tabbing}a \\= b\\end{tabbing}\\begin{tikzpicture}\\node{n};\\end{tikzpicture} z')).toBe(1);
    expect(words('Cited.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\begin{thebibliography}{9}\n\\bibitem{k} Knuth, The TeXbook.\n\\end{thebibliography}')).toBe(1);
  });

  it('the comment package\'s comment environment, once the package is loaded', () => {
    const main = '\\documentclass{article}\n\\usepackage{comment}\n\\begin{document}\nA\n\\begin{comment}\nhidden words\n\\end{comment}\n\\end{document}\n';
    expect(countWords(new Map([['main.tex', main]]), 'main.tex').words).toBe(1);
  });
});

describe('\\input and \\include', () => {
  const project = new Map([
    ['thesis/main.tex', '\\documentclass{book}\n\\begin{document}\nMain text.\n\\input{chapters/one}\n\\include{chapters/two}\n\\input chapters/three.tex\n\\input{chapters/missing}\n\\include{gone}\n\\end{document}\n'],
    ['thesis/chapters/one.tex', 'One has four words. \\input{chapters/deep/a}\n'],
    ['thesis/chapters/deep/a.tex', 'Deep\\footnote{noted} text $x$. \\input{chapters/one} \\input{chapters/two.tex}\n'],
    ['thesis/chapters/two.tex', '\\chapter{Second}\nTwo words.\n\\input{thesis/chapters/deep/a}\n'],
    ['thesis/chapters/three.tex', 'Three.\n'],
  ]);

  it('follows each file once, relative to the main file\'s folder, counting per file; a cycle is refused', () => {
    const c = countWords(project, 'thesis/main.tex');
    expect(c).toMatchObject({ words: 11, headers: 1, captions: 1, inlineMath: 1 });
    expect(new Map(c.perFile)).toEqual(
      new Map([
        ['thesis/main.tex', 2],
        ['thesis/chapters/one.tex', 4],
        ['thesis/chapters/deep/a.tex', 2],
        ['thesis/chapters/two.tex', 2],
        ['thesis/chapters/three.tex', 1],
      ]),
    );
  });

  it('lists the files it could not find, with the .tex it added', () => {
    expect(countWords(project, 'thesis/main.tex').missing).toEqual(['thesis/thesis/chapters/deep/a.tex', 'thesis/chapters/missing.tex', 'thesis/gone.tex']);
  });

  it('does not follow an \\input in an ignored place', () => {
    const c = countWords(
      new Map([
        ['main.tex', '\\documentclass{article}\n\\begin{document}\n\\begin{tabular}{l}\\input{cell}\\end{tabular}\n\\end{document}\n'],
        ['cell.tex', 'cell words'],
      ]),
      'main.tex',
    );
    expect(c.words).toBe(0);
    expect(c.perFile.has('cell.tex')).toBe(false);
  });

  it('counts an included file in the state of the place it is included from', () => {
    const c = countWords(
      new Map([
        ['main.tex', '\\documentclass{article}\n\\input{macros}\n\\begin{document}\n\\section{\\input{title}}\n\\end{document}\n'],
        ['macros.tex', 'preamble words'],
        ['title.tex', 'Heading words'],
      ]),
      'main.tex',
    );
    expect(c).toMatchObject({ words: 0, headers: 2 });
  });

  it('answers zeros for a main file the project does not have', () => {
    const c = countWords(new Map(), 'main.tex');
    expect(c).toMatchObject({ words: 0, headers: 0, captions: 0, inlineMath: 0, displayMath: 0, missing: ['main.tex'] });
  });
});

// The figures tests/e2e/85-word-count.spec.ts expects for its document (the same text there):
// a change to this text or these figures belongs in that spec too.
describe('the word count e2e 85 reads', () => {
  it('counts the document as texcount would', () => {
    const MAIN = String.raw`\documentclass{article}
\title{Ignored title words}
\begin{document}
\section{Seabirds of the north}
Gannets plunge into the cold sea. % a comment is not counted
Their dives reach $v = 24$ metres per second.
\begin{equation}
  E = mc^2
\end{equation}
\begin{figure}
  \centering
  \caption{A gannet in flight}
\end{figure}
\input{chapters/puffins}
\input{chapters/missing}
\end{document}
`;
    const PUFFINS = String.raw`Puffins nest in burrows on the cliffs.\footnote{Mostly in spring.}
`;
    const count = countWords(
      new Map([
        ['main.tex', MAIN],
        ['chapters/puffins.tex', PUFFINS],
      ]),
      'main.tex',
    );
    // Words: 6 + 6 in main.tex (the comment and the formula left out), 7 in puffins.tex. Headings: the
    // section's 4 and the \title's 3 (texcount counts \title in the preamble as a heading).
    // Captions and footnotes: 4 + 3.
    expect({ ...count, perFile: [...count.perFile] }).toEqual({
      words: 19,
      headers: 7,
      captions: 7,
      inlineMath: 1,
      displayMath: 1,
      perFile: [
        ['main.tex', 12],
        ['chapters/puffins.tex', 7],
      ],
      missing: ['chapters/missing.tex'],
    });
  });
});
