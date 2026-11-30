// Each rule of spell-text.ts with its test.
import { describe, expect, it } from 'vitest';
import { MAX_SPELL_WORD_LENGTH, spellWords, type SpellWord } from './spell-text';

const words = (text: string): string[] => spellWords(text).map((w) => w.word);

/** Every word's position gives back the word as written (with ’ made '). */
function positionsHold(text: string, found: readonly SpellWord[]): void {
  for (const w of found) expect(text.slice(w.from, w.to).replace(/’/g, "'")).toBe(w.word);
}

describe('spellWords: what a word is', () => {
  it('returns the words of plain text, in order, with their offsets', () => {
    const text = 'The quick fox, jumps!';
    expect(spellWords(text)).toEqual([
      { from: 0, to: 3, word: 'The' },
      { from: 4, to: 9, word: 'quick' },
      { from: 10, to: 13, word: 'fox' },
      { from: 15, to: 20, word: 'jumps' },
    ]);
  });

  it('letters of four languages: accents, ß, ñ, ç, œ', () => {
    const text = 'Straße Größe café niño señor façade cœur œuvre Übermut leçon años';
    expect(words(text)).toEqual(['Straße', 'Größe', 'café', 'niño', 'señor', 'façade', 'cœur', 'œuvre', 'Übermut', 'leçon', 'años']);
  });

  it('an apostrophe or a hyphen inside a word stays inside it', () => {
    expect(words("l'homme qu'il don't well-known Jean-Pierre aujourd'hui rock'n'roll")).toEqual([
      "l'homme", "qu'il", "don't", 'well-known', 'Jean-Pierre', "aujourd'hui", "rock'n'roll",
    ]);
  });

  it('a typographic apostrophe is made plain in the word, not in the offsets', () => {
    const text = 'l’homme don’t';
    const found = spellWords(text);
    expect(found).toEqual([
      { from: 0, to: 7, word: "l'homme" },
      { from: 8, to: 13, word: "don't" },
    ]);
    expect(text.slice(found[0]?.from, found[0]?.to)).toBe('l’homme');
  });

  it('an apostrophe or hyphen at either end is not part of the word', () => {
    expect(words("'quoted' rock- -dash dogs' ’tis")).toEqual(['quoted', 'rock', 'dash', 'dogs', 'tis']);
  });

  it("LaTeX's --, ---, ~, ` and '' separate words", () => {
    expect(words("pages--more em---dash non~breaking ``quoted'' `single' well--known")).toEqual([
      'pages', 'more', 'em', 'dash', 'non', 'breaking', 'quoted', 'single', 'well', 'known',
    ]);
  });

  it('a word with a digit and a word of one letter are not returned', () => {
    expect(words('x86 3D mp3 COVID-19 1st a I y é ok')).toEqual(['ok']);
  });

  it('a word in capitals is returned (the dictionary decides)', () => {
    expect(words('NASA and the UNESCO')).toEqual(['NASA', 'and', 'the', 'UNESCO']);
  });

  it('logograms are not words (texcount reads them one by one; no dictionary here has them)', () => {
    expect(words('日本語 text 한국어')).toEqual(['text']);
  });

  it('a word longer than MAX_SPELL_WORD_LENGTH is not returned', () => {
    const long = 'a'.repeat(MAX_SPELL_WORD_LENGTH + 1);
    const ok = 'b'.repeat(MAX_SPELL_WORD_LENGTH);
    expect(words(`${long} ${ok} ${'c'.repeat(100_000)} end`)).toEqual([ok, 'end']);
  });

  it('words joined to a file name, an address or an identifier by . _ or @ are not returned', () => {
    expect(words('see example.com or main.tex, mail ada@example.org, var_name. Fine. End')).toEqual(['see', 'or', 'mail', 'Fine', 'End']);
  });
});

describe('spellWords: positions', () => {
  it('in UTF-16 code units, after characters outside the basic plane', () => {
    const text = '😀 𝔘𝔫𝔦 word 🎉🎉 next';
    const found = spellWords(text);
    positionsHold(text, found);
    expect(found.map((w) => w.word)).toContain('word');
    expect(found.find((w) => w.word === 'next')?.from).toBe(text.indexOf('next'));
  });

  it('with CRLF line ends', () => {
    const text = 'first line\r\nsecond\r\n\r\nthird';
    const found = spellWords(text);
    positionsHold(text, found);
    expect(found.map((w) => w.word)).toEqual(['first', 'line', 'second', 'third']);
  });

  it('with a combining accent, which stays in the word', () => {
    const text = 'cafe\u0301 nai\u0308ve re\u0301sume\u0301';
    const found = spellWords(text);
    positionsHold(text, found);
    expect(found.map((w) => w.word)).toEqual(['cafe\u0301', 'nai\u0308ve', 're\u0301sume\u0301']);
  });
});

describe('spellWords: commands', () => {
  it('command names are not words; a space or ~ after a command ends it', () => {
    expect(words('\\LaTeX is \\TeX~too \\noindent Then \\today.')).toEqual(['is', 'too', 'Then']);
  });

  it('a word interrupted by a command or a brace is skipped, every piece of it', () => {
    expect(words("caf\\'e na\\\"ive hy\\-phen\\-ation Stra{\\ss}e \\\"{o}ffentlich l\\'{e}g\\`ere Stra\\ss e fa\\c{c}ade ok")).toEqual(['ok']);
  });

  it('a babel shorthand inside a word interrupts it', () => {
    expect(words('Stra"se gro"s ok "quoted"')).toEqual(['ok', 'quoted']);
  });

  it('text arguments are checked: headings, captions, footnotes, emphasis', () => {
    const text = '\\section{Intro teh} \\subsection*{Sub} \\caption{Capt} \\footnote{Foot} \\emph{Emph} \\textbf{Bold} \\textit{It}';
    expect(words(text)).toEqual(['Intro', 'teh', 'Sub', 'Capt', 'Foot', 'Emph', 'Bold', 'It']);
  });

  it('an optional argument that holds text is checked: \\section[Short], \\caption[Short], \\item[Label]', () => {
    expect(words('\\section[Short title]{Long title} \\caption[Brief]{Full} \\item[Label] text')).toEqual([
      'Short', 'title', 'Long', 'title', 'Brief', 'Full', 'Label', 'text',
    ]);
  });

  it('an optional argument that holds options is skipped', () => {
    const text = '\\includegraphics[width=0.5\\textwidth,keepaspectratio]{fig} \\usepackage[utf8]{inputenc} \\begin{figure}[htbp] \\end{figure} \\footnote[3]{note} \\\\[2pt] after';
    expect(words(text)).toEqual(['note', 'after']);
  });

  it('the arguments of \\ref, \\cite, \\label, files, packages, URLs and \\begin/\\end are skipped, with their options', () => {
    const skipped = [
      '\\ref{sec:intro}', '\\eqref{eq:one}', '\\pageref{page}', '\\autoref{fig:auto}', '\\cref{sec:clever}', '\\Cref{sec:Clever}', '\\nameref{named}',
      '\\cite{knuth84}', '\\cite[see page]{knuth}', '\\citep[e.g.][chapter]{lamport}', '\\citet{someone}', '\\parencite[seite]{key}', '\\textcite{tkey}',
      '\\nocite{nkey}', '\\cites[pre][post]{one}[pre2][post2]{two}', '\\label{fig:setup}', '\\input{chapters/intro}', '\\input chapters/methods',
      '\\include{chapters/results}', '\\includegraphics{plots/resultz}', '\\includegraphics*[angle=90]{plots/rotatd}', '\\usepackage{amsmath,graphicx}',
      '\\bibliography{refs,morerefs}', '\\bibliographystyle{plainnat}', '\\addbibresource[location=remote]{refs.bib}',
      '\\url{https://example.com/a%20path_word}', '\\begin{itemize}\\end{itemize}', '\\bibitem[Knu84]{knuthkey}',
    ];
    expect(words(`${skipped.join(' ')} kept`)).toEqual(['kept']);
  });

  it('\\href: the address is skipped, the text is checked', () => {
    expect(words('\\href{https://exmple.com/pathh}{the link texxt}')).toEqual(['the', 'link', 'texxt']);
  });

  it('lengths and numbers are skipped', () => {
    expect(words('\\vspace{2em} \\hspace*{1cm} \\setlength{\\parindent}{0pt} \\setcounter{page}{3} 3.5cm width ok')).toEqual(['width', 'ok']);
  });

  it('\\texttt holds code: skipped (decision)', () => {
    // A plain word, so that only this rule can skip it (a word with an underscore is skipped anyway).
    expect(words('call \\texttt{printff} now and \\texttt{fooo_bar} too')).toEqual(['call', 'now', 'and', 'too']);
  });

  it('an unknown command: its options are skipped, its braces are checked as text (as texcount and Overleaf do)', () => {
    expect(words('\\todo[inline,color=red]{fix thiss} \\mycommand{wordd}')).toEqual(['fix', 'thiss', 'wordd']);
  });

  it('definitions are skipped: \\newcommand, \\renewcommand, \\def, \\newenvironment', () => {
    const text = '\\newcommand{\\foo}[1]{Fooo #1} \\renewcommand\\bar{Barr} \\def\\baz#1{Bazz} \\newenvironment{env}{Beginn}{Endd} body';
    expect(words(text)).toEqual(['body']);
  });

  it('environment parameters: a column specification is skipped, a theorem name is checked', () => {
    expect(words('\\begin{tabular}{|lcr|} cell one \\end{tabular} \\begin{theorem}[Theorem name] stated \\end{theorem}')).toEqual([
      'cell', 'one', 'Theorem', 'name', 'stated',
    ]);
  });
});

describe('spellWords: math', () => {
  it('inline and display math are skipped: $, \\(, \\[, $$ and equation-like environments', () => {
    const text = 'a $x_{maxx} + yy$ b \\(zz\\) c \\[ ww \\] d $$ vv $$ e \\begin{equation} uu \\end{equation} f \\begin{align*} tt \\end{align*} done';
    expect(words(text)).toEqual(['done']);
  });

  it('\\text{} inside math is checked; \\mathrm{} is not', () => {
    expect(words('$a \\text{if tehre} b \\mathrm{maxx} \\mbox{ande}$ after')).toEqual(['if', 'tehre', 'ande', 'after']);
  });

  it('math inside \\text inside math', () => {
    expect(words('$a \\text{when $bb$ holds} c$ out')).toEqual(['when', 'holds', 'out']);
  });

  it('math spans lines', () => {
    expect(words('a $x\nyy$ b \\begin{equation}\nuu\nvv\n\\end{equation} c\n\\[\nww\n\\] end')).toEqual(['end']);
  });

  it('an unclosed inline or display math ends at a blank line, as TeX ends it', () => {
    expect(words('a $x yy\n\nafter one \\[ ww\n  \nafter two \\begin{equation} uu\n\nafter three')).toEqual(['after', 'one', 'after', 'two', 'after', 'three']);
  });
});

describe('spellWords: comments, verbatim, the preamble', () => {
  it('comments are skipped; \\% starts none', () => {
    expect(words('one % teh comment\ntwo 50\\% three %% four\nfive')).toEqual(['one', 'two', 'three', 'five']);
  });

  it('verbatim-like environments, \\verb and \\lstinline are skipped', () => {
    const text = [
      'a \\begin{verbatim} teh \\end{verbatim}',
      '\\begin{lstlisting}[language=Python]\nprnt\n\\end{lstlisting}',
      '\\begin{minted}{python}\nprnt\n\\end{minted}',
      '\\begin{comment}\ncommnt\n\\end{comment}',
      '\\verb|vrb| \\verb*+vrbb+ \\lstinline{lstt} \\lstinline[language=C]|lsst| \\mintinline{python}{mntt}',
      '\\begin{tikzpicture}\\node {tikzz};\\end{tikzpicture}',
      'end',
    ].join('\n');
    expect(words(text)).toEqual(['end']);
  });

  it('an unclosed \\verb skips to the end of its line', () => {
    expect(words('a \\verb|teh rest\nnext')).toEqual(['next']);
  });

  it('an unclosed verbatim environment hides the rest of the file, as it does from LaTeX', () => {
    expect(words('a two \\begin{verbatim} teh\n\nmore')).toEqual(['two']);
  });

  it('the preamble is not running text: only its text commands (\\title) are checked', () => {
    const text = '\\documentclass{article}\n\\usepackage{xx}\n\\pgfplotsset{compat=newest}\n\\mysetup{stylee=fancy}\nstray wordz\n\\title{My Titel}\n\\author{Ada Lovelacee}\n\\begin{document}\nBody text\n\\end{document}\nafter the end';
    expect(words(text)).toEqual(['My', 'Titel', 'Body', 'text']);
  });

  it('a file without \\documentclass is all running text', () => {
    expect(words('\\mysetup{compat=newest}\nChapter text')).toEqual(['compat', 'newest', 'Chapter', 'text']);
  });
});

describe('spellWords: state across lines', () => {
  it('an argument that spans lines is read to its closing brace', () => {
    expect(words('\\footnote{first\nsecond\n\nthird} \\cite{a,\n  b} \\section{One\ntwo} out')).toEqual(['first', 'second', 'third', 'One', 'two', 'out']);
  });

  it('an unclosed skipped argument ends at a blank line, as TeX ends a runaway argument', () => {
    expect(words('\\cite{key and more\n\nafter \\ref{x\n\n back')).toEqual(['after', 'back']);
  });

  it('stray closing braces and \\end without \\begin change nothing', () => {
    expect(words('}} one \\end{equation} two ]] three')).toEqual(['one', 'two', 'three']);
  });
});

describe('spellWords: Review Focus 2', () => {
  it('in a paragraph with a cite, a ref, a label, a graphic, math, a comment and verbatim, only teh in the sentence is found as teh', () => {
    const text = [
      'As shown by \\cite{knuth84} in Section~\\ref{sec:intro}, teh setup',
      '\\label{fig:setup} of \\includegraphics{plots/resultz} has $x_{maxx}$ % teh comment',
      'and \\begin{verbatim} teh \\end{verbatim} more.',
    ].join('\n');
    const found = spellWords(text);
    positionsHold(text, found);
    expect(found.map((w) => w.word)).toEqual(['As', 'shown', 'by', 'in', 'Section', 'teh', 'setup', 'of', 'has', 'and', 'more']);
    for (const skipped of ['knuth', 'sec', 'intro', 'fig', 'plots', 'resultz', 'maxx', 'comment']) expect(found.map((w) => w.word)).not.toContain(skipped);
    const teh = found.filter((w) => w.word === 'teh');
    expect(teh).toHaveLength(1);
    expect(teh[0]?.from).toBe(text.indexOf('teh setup'));
  });
});

describe('spellWords: tolerant', () => {
  it('never throws, on garbage and on what is not a string', () => {
    const samples = ['', '\\', '{', '}', '$', '$$', '\\begin', '\\begin{', '\\end{', '\\verb', '[', '\\section[', '\\item[{', '%', '\\(', '\\[', '\\\\[', '\\"', "\\'"];
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return seed;
    };
    const alphabet = 'ab \\{}[]$%~\'-`"\n_.@é’😀';
    for (let k = 0; k < 300; k++) samples.push(Array.from({ length: 60 }, () => alphabet[random() % alphabet.length] ?? '').join(''));
    for (const s of samples) expect(() => positionsHold(s, spellWords(s))).not.toThrow();
    expect(spellWords(undefined as unknown as string)).toEqual([]);
  });
});

describe('spellWords: time', () => {
  /** The best of three runs, in ms. */
  const time = (text: string): number => {
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      spellWords(text);
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  };
  const mb = 1_000_000;

  it('hostile inputs of a megabyte take linear time', () => {
    const hostile: [string, string][] = [
      ['open braces', '{'.repeat(mb)],
      ['close braces', '}'.repeat(mb)],
      ['open braces in math, blank lines', '{$\n\n'.repeat(mb / 4)],
      ['deep braces then math and blank lines', `${'{'.repeat(300)}${'$\n\n'.repeat(mb / 3)}`],
      ['backslashes', '\\'.repeat(mb)],
      ['open math', '$'.repeat(mb)],
      ['open display math', '\\['.repeat(mb / 2)],
      ['open parens of math', `${'\\('.repeat(200)}${'}'.repeat(mb)}`],
      ['open arguments', '\\section{'.repeat(mb / 9)],
      ['open skipped arguments', '\\cite{'.repeat(mb / 6)],
      ['open options', '\\item['.repeat(mb / 6)],
      ['open text options', '\\section['.repeat(mb / 9)],
      ['options with many closing brackets', `\\item[${'{'.repeat(200)}${']'.repeat(mb)}${'}'.repeat(200)}]`],
      ['open environments', '\\begin{equation}'.repeat(mb / 16)],
      ['open verbatim', '\\begin{verbatim}'.repeat(mb / 16)],
      ['ends', '\\end{equation}'.repeat(mb / 14)],
      ['verbs never closed, one line', Array.from({ length: mb / 7 }, (_, k) => `\\verb${String.fromCharCode(0x4e00 + (k % 20000))}`).join('')],
      ['defs without braces', '\\def'.repeat(mb / 4)],
      ['one long line of words', 'word '.repeat(mb / 5)],
      ['one word of a megabyte', 'a'.repeat(mb)],
      ['apostrophes', "'".repeat(mb)],
      ['letters and apostrophes', "a'".repeat(mb / 2)],
      ['hyphens', '-'.repeat(mb)],
      ['accents', "\\'".repeat(mb / 2)],
      ['line breaks', '\n'.repeat(mb)],
      ['inputs without braces', '\\input '.repeat(mb / 7)],
      ['preamble switches', '\\documentclass{a}\\begin{document}'.repeat(mb / 33)],
    ];
    for (const [name, text] of hostile) {
      const ms = time(text);
      console.info(`spell-text: hostile ${name} (${(text.length / 1e6).toFixed(1)} MB) in ${ms.toFixed(1)} ms`);
      expect(ms, name).toBeLessThan(500);
    }
  });

  it('a megabyte of ordinary prose with some LaTeX, measured (the plan: under 50 ms on the reference machine)', () => {
    const paragraph = [
      'In this section we describe the experimental setup used throughout the thesis, as shown in Figure~\\ref{fig:setup}.',
      'The results of \\cite{knuth84} suggest that the \\emph{running time} grows with the size of the input $n$, and we confirm it.',
      "L'homme qu'il a vu n'était pas là; der Lebenslauf zeigt die Berufserfahrung, y el niño señaló la montaña.",
      '\\footnote{A footnote with some words in it.} We then compare against a baseline~\\cite{lamport94}. % a comment',
      '',
    ].join('\n');
    const text = paragraph.repeat(Math.ceil(mb / paragraph.length));
    const ms = time(text);
    const count = spellWords(text).length;
    console.info(`spell-text: ordinary prose (${(text.length / 1e6).toFixed(2)} MB, ${count} words) in ${ms.toFixed(1)} ms`);
    // Generous here (tests run beside other work); the measured figure is in the report.
    expect(ms).toBeLessThan(250);
  });
});
