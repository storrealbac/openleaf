// Each rule of rich-paste.ts with its test. Expected values are worked out by hand.
import { describe, expect, it } from 'vitest';
import { MAX_PASTE_ITEMS, MAX_PASTE_TEXT, escapeLatex, richToLatex, type RichNode } from './rich-paste';

const t = (text: string): RichNode => ({ kind: 'text', text });
const e = (tag: string, attrs: Record<string, string>, ...children: RichNode[]): RichNode => ({ kind: 'element', tag, attrs, children });
const h = (tag: string, ...children: RichNode[]): RichNode => e(tag, {}, ...children);
const latex = (...nodes: RichNode[]): string => richToLatex(nodes).latex;
const R = String.raw;
const NBSP = String.fromCharCode(0xa0);
const ZWSP = String.fromCharCode(0x200b);

/** The command names in a piece of LaTeX (`\name`; control symbols like `\{` skipped). */
function commandsIn(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\') continue;
    let j = i + 1;
    while (j < s.length && /[a-zA-Z]/.test(s[j] ?? '')) j++;
    if (j > i + 1) out.push(s.slice(i + 1, j));
    i = j > i + 1 ? j - 1 : i + 1;
  }
  return out;
}
const WRITTEN = new Set([
  'textbackslash', 'textasciitilde', 'textasciicircum', 'textbf', 'textit', 'underline', 'texttt', 'textsuperscript', 'textsubscript',
  'section', 'subsection', 'subsubsection', 'paragraph', 'begin', 'end', 'item', 'href', 'multicolumn', 'backslash', 'sim', 'hat',
]);

describe('escapeLatex', () => {
  it('escapes the ten special characters', () => {
    expect(escapeLatex(R`\ { } $ & # _ % ~ ^`)).toBe(R`\textbackslash{} \{ \} \$ \& \# \_ \% \textasciitilde{} \textasciicircum{}`);
  });

  it('and nothing else: < > | quotes, dashes, letters of any script', () => {
    const s = '<a> | "q" \' – — “x” ‘y’ é ß 中 ' + String.fromCodePoint(0x1f600);
    expect(escapeLatex(s)).toBe(s);
  });

  it('a hostile string comes out as text', () => {
    expect(escapeLatex(R`\input{/etc/passwd}`)).toBe(R`\textbackslash{}input\{/etc/passwd\}`);
    expect(escapeLatex('^^5cinput')).toBe(R`\textasciicircum{}\textasciicircum{}5cinput`);
  });
});

describe('richToLatex: inline formats', () => {
  it('plain text', () => {
    expect(richToLatex([t('hello')])).toEqual({ latex: 'hello', packages: [], dropped: [] });
  });

  it('b strong i em u code tt sup sub', () => {
    expect(latex(h('b', t('x')))).toBe(R`\textbf{x}`);
    expect(latex(h('strong', t('x')))).toBe(R`\textbf{x}`);
    expect(latex(h('i', t('x')))).toBe(R`\textit{x}`);
    expect(latex(h('em', t('x')))).toBe(R`\textit{x}`);
    expect(latex(h('u', t('x')))).toBe(R`\underline{x}`);
    expect(latex(h('code', t('x')))).toBe(R`\texttt{x}`);
    expect(latex(h('tt', t('x')))).toBe(R`\texttt{x}`);
    expect(latex(t('x'), h('sup', t('2')))).toBe(R`x\textsuperscript{2}`);
    expect(latex(t('H'), h('sub', t('2')), t('O'))).toBe(R`H\textsubscript{2}O`);
    expect(latex(h('B', t('x')))).toBe(R`\textbf{x}`);
  });

  it('spaces at the edge of a format go outside it', () => {
    expect(latex(t('a'), h('b', t(' b ')), t('c'))).toBe(R`a \textbf{b} c`);
    expect(latex(t('a '), h('i', t('b')), t(' c'))).toBe(R`a \textit{b} c`);
  });

  it('no empty format: an empty or white element writes nothing', () => {
    expect(latex(h('b'))).toBe('');
    expect(latex(t('a'), h('b', t('  ')), t('b'))).toBe('a b');
    expect(latex(t('a'), h('i', h('b')), t('b'))).toBe('ab');
  });

  it('the same format nested is written once; different ones nest', () => {
    expect(latex(h('b', h('strong', t('x'))))).toBe(R`\textbf{x}`);
    expect(latex(h('b', t('a'), e('span', { style: 'font-weight:700' }, t('b'))))).toBe(R`\textbf{ab}`);
    expect(latex(h('i', h('em', h('i', t('x')))))).toBe(R`\textit{x}`);
    expect(latex(h('b', h('i', t('x'))))).toBe(R`\textbf{\textit{x}}`);
    expect(latex(h('b', t('a '), h('i', t('b')), t(' c')))).toBe(R`\textbf{a \textit{b} c}`);
  });

  it('style attributes: font-weight bold or 600 and more, font-style italic; the style decides over the tag', () => {
    expect(latex(e('span', { style: 'font-weight: bold' }, t('x')))).toBe(R`\textbf{x}`);
    expect(latex(e('span', { style: 'font-weight:600' }, t('x')))).toBe(R`\textbf{x}`);
    expect(latex(e('span', { style: 'font-weight:500' }, t('x')))).toBe('x');
    expect(latex(e('span', { style: 'FONT-WEIGHT: BOLD !important' }, t('x')))).toBe(R`\textbf{x}`);
    expect(latex(e('span', { style: 'color: red; font-style: italic;' }, t('x')))).toBe(R`\textit{x}`);
    expect(latex(e('b', { style: 'font-weight:normal' }, t('x')))).toBe('x');
    expect(latex(e('i', { style: 'font-style:normal' }, t('x')))).toBe('x');
    expect(latex(e('span', { style: 'vertical-align: super' }, t('2')))).toBe(R`\textsuperscript{2}`);
    expect(latex(e('span', { style: 'vertical-align:sub' }, t('2')))).toBe(R`\textsubscript{2}`);
  });

  it('Google Docs: a <b style="font-weight:normal"> around everything, spans with weights', () => {
    const doc = e('b', { style: 'font-weight:normal;', id: 'docs-internal-guid-1' }, e('span', { style: 'font-weight:700' }, t('B')), e('span', { style: 'font-weight:400' }, t(' n')));
    expect(latex(doc)).toBe(R`\textbf{B} n`);
  });

  it('other elements are unwrapped to their text', () => {
    expect(latex(h('span', t('a ')), h('mark', t('b')), h('s', t(' c')), h('abbr', t(' d')), h('constructor', t(' e')))).toBe('a b c d e');
  });
});

describe('richToLatex: text', () => {
  it('white space collapses as HTML collapses it', () => {
    expect(latex(h('p', t('  a \n\t b  ')))).toBe('a b');
    expect(latex(t('a'), t('   '), t('b'))).toBe('a b');
    expect(latex(t(' \r\n '))).toBe('');
  });

  it('special characters are escaped; < > | quotes and dashes are kept', () => {
    expect(latex(t(R`50% of $5 & #1_x {a} ~ ^ \ `))).toBe(R`50\% of \$5 \& \#1\_x \{a\} \textasciitilde{} \textasciicircum{} \textbackslash{}`);
    expect(latex(t('a < b > c | d “e” – f — g'))).toBe('a < b > c | d “e” – f — g');
  });

  it('a non-breaking space becomes ~; control characters and zero-width spaces go', () => {
    expect(latex(t(`a${NBSP}b`))).toBe('a~b');
    expect(latex(t(`10${NBSP}${NBSP}km`))).toBe('10~~km');
    expect(latex(t(`a${String.fromCharCode(0)}b${String.fromCharCode(7)}c${String.fromCharCode(0x7f)}d${ZWSP}e`))).toBe('abcde');
  });
});

describe('richToLatex: blocks', () => {
  it('paragraphs are separated by a blank line', () => {
    expect(latex(h('p', t('one')), h('p', t('two')))).toBe('one\n\ntwo');
    expect(latex(h('div', t('one')), t('two'), h('div', t('three')))).toBe('one\n\ntwo\n\nthree');
    expect(latex(h('p'), h('p', t('x')), h('p', t('  ')))).toBe('x');
  });

  it('br: \\\\ and a line break; two: a new paragraph; none at the edges', () => {
    expect(latex(h('p', t('a'), h('br'), t('b')))).toBe('a\\\\\nb');
    expect(latex(h('p', t('a'), h('br'), h('br'), t('b')))).toBe('a\n\nb');
    expect(latex(h('p', h('br'), t('a'), h('br')))).toBe('a');
    expect(latex(h('b', t('a'), h('br'), t('b')))).toBe('\\textbf{a\\\\\nb}');
  });

  it('a line that starts with [ or * after \\\\ gets {} first', () => {
    expect(latex(h('p', t('a'), h('br'), t('[1] b')))).toBe('a\\\\\n{}[1] b');
    expect(latex(h('p', t('a'), h('br'), t('*x')))).toBe('a\\\\\n{}*x');
  });

  it('a format around paragraphs is closed and opened again in each', () => {
    expect(latex(h('b', h('p', t('a')), h('p', t('b'))))).toBe('\\textbf{a}\n\n\\textbf{b}');
  });

  it('headings h1 to h4; h5 and h6 are paragraphs', () => {
    expect(latex(h('h1', t('Intro')))).toBe(R`\section{Intro}`);
    expect(latex(h('h2', t('x')))).toBe(R`\subsection{x}`);
    expect(latex(h('h3', t('x')))).toBe(R`\subsubsection{x}`);
    expect(latex(h('h4', t('x')))).toBe(R`\paragraph{x}`);
    expect(latex(h('h5', t('x')), h('h6', t('y')))).toBe('x\n\ny');
    expect(latex(h('h1', t('T')), h('p', t('x')))).toBe('\\section{T}\n\nx');
    expect(latex(t('before'), h('h2', t('T')), t('after'))).toBe('before\n\n\\subsection{T}\n\nafter');
  });

  it('a heading: formats inside, a line break is a space, special characters escaped, an empty one left out', () => {
    expect(latex(h('h2', h('b', t('B')), t(' c')))).toBe(R`\subsection{\textbf{B} c}`);
    expect(latex(h('h1', t('a'), h('br'), t('b')))).toBe(R`\section{a b}`);
    expect(latex(h('h2', t('50% & more')))).toBe(R`\subsection{50\% \& more}`);
    expect(latex(h('h1', t('  ')))).toBe('');
  });

  it('a heading in a list or a link is a paragraph', () => {
    expect(latex(h('ul', h('li', h('h1', t('x')))))).toBe('\\begin{itemize}\n    \\item x\n\\end{itemize}');
    expect(latex(e('a', { href: 'https://a' }, h('h1', t('T'))))).toBe(R`\href{https://a}{T}`);
  });

  it('blockquote', () => {
    expect(latex(h('blockquote', h('p', t('q'))))).toBe('\\begin{quote}\nq\n\\end{quote}');
    expect(latex(h('blockquote', h('p', t('a')), h('p', t('b'))))).toBe('\\begin{quote}\na\n\nb\n\\end{quote}');
    expect(latex(h('blockquote', t('  ')))).toBe('');
  });

  it('pre: verbatim, its text as it is, one leading line break dropped', () => {
    expect(latex(h('pre', t('\nline 1\n  x = {a}\n')))).toBe('\\begin{verbatim}\nline 1\n  x = {a}\n\\end{verbatim}');
    expect(latex(h('pre', h('code', t(R`a\b % c`))))).toBe('\\begin{verbatim}\n' + R`a\b % c` + '\n\\end{verbatim}');
    expect(latex(h('pre', t('a'), h('br'), t('b')))).toBe('\\begin{verbatim}\na\nb\n\\end{verbatim}');
    expect(latex(h('pre', t('x\r\ny')))).toBe('\\begin{verbatim}\nx\ny\n\\end{verbatim}');
    expect(latex(h('pre', t(' \n ')))).toBe('');
  });

  it('pre whose text would end verbatim: its lines in \\texttt, escaped', () => {
    const out = latex(h('pre', t('x\n\\end{verbatim}\n\\input{y}')));
    expect(out).toBe('\\texttt{x\\\\\n\\textbackslash{}end\\{verbatim\\}\\\\\n\\textbackslash{}input\\{y\\}}');
    expect(latex(h('pre', t('\\end {verbatim}')))).toBe(R`\texttt{\textbackslash{}end \{verbatim\}}`);
  });
});

describe('richToLatex: lists', () => {
  it('ul and ol', () => {
    expect(latex(h('ul', h('li', t('a')), h('li', t('b'))))).toBe('\\begin{itemize}\n    \\item a\n    \\item b\n\\end{itemize}');
    expect(latex(h('ol', h('li', t('a'))))).toBe('\\begin{enumerate}\n    \\item a\n\\end{enumerate}');
  });

  it('nested lists are indented four spaces a level', () => {
    const list = h('ul', h('li', t('a'), h('ol', h('li', t('b')))), h('li', t('c')));
    expect(latex(list)).toBe(
      ['\\begin{itemize}', '    \\item a', '    \\begin{enumerate}', '        \\item b', '    \\end{enumerate}', '    \\item c', '\\end{itemize}'].join('\n'),
    );
  });

  it('white space between items is ignored; empty items and empty lists are left out', () => {
    expect(latex(h('ul', t('\n  '), h('li', t('a')), t('\n'), h('li')))).toBe('\\begin{itemize}\n    \\item a\n\\end{itemize}');
    expect(latex(h('ul', h('li', t(' '))))).toBe('');
  });

  it('paragraphs in an item; text before a list; an item starting with [', () => {
    expect(latex(h('ul', h('li', h('p', t('a')), h('p', t('b')))))).toBe('\\begin{itemize}\n    \\item a\n\nb\n\\end{itemize}');
    expect(latex(h('p', t('x')), h('ul', h('li', t('a'))))).toBe('x\n\n\\begin{itemize}\n    \\item a\n\\end{itemize}');
    expect(latex(h('ul', h('li', t('[x] done'))))).toBe('\\begin{itemize}\n    \\item {}[x] done\n\\end{itemize}');
  });

  it('a format around a list goes into its items', () => {
    expect(latex(h('b', h('ul', h('li', t('a')))))).toBe('\\begin{itemize}\n    \\item \\textbf{a}\n\\end{itemize}');
    expect(latex(h('ul', e('li', { style: 'font-style:italic' }, t('a'))))).toBe('\\begin{itemize}\n    \\item \\textit{a}\n\\end{itemize}');
  });

  it('an li outside a list is a paragraph', () => {
    expect(latex(h('li', t('a')), h('li', t('b')))).toBe('a\n\nb');
  });
});

describe('richToLatex: links', () => {
  it('http, https and mailto become \\href; the result needs hyperref', () => {
    expect(richToLatex([e('a', { href: 'https://example.com/a_b?x=1&y=2#frag' }, t('site'))])).toEqual({
      latex: R`\href{https://example.com/a_b?x=1&y=2\#frag}{site}`,
      packages: ['hyperref'],
      dropped: [],
    });
    expect(latex(e('a', { href: 'http://a.b/' }, t('x')))).toBe(R`\href{http://a.b/}{x}`);
    expect(latex(e('a', { href: 'mailto:a@b.c' }, t('mail')))).toBe(R`\href{mailto:a@b.c}{mail}`);
    expect(latex(e('a', { href: 'HTTPS://A.B' }, t('x')))).toBe(R`\href{HTTPS://A.B}{x}`);
  });

  it('other links are their text', () => {
    for (const href of ['javascript:alert(1)', '/relative', 'file:///etc/passwd', 'data:text/html,x', 'java\nscript:alert(1)', '', 'ftp://a.b'])
      expect(richToLatex([e('a', { href }, t('x'))]), href).toEqual({ latex: 'x', packages: [], dropped: [] });
    expect(latex(h('a', t('x')))).toBe('x');
  });

  it('URL characters: \\ { } ~ ^ and white space percent-encoded as \\%XX, % and # escaped', () => {
    expect(latex(e('a', { href: 'https://a.b/ c~d^e' }, t('x')))).toBe(R`\href{https://a.b/\%20c\%7Ed\%5Ee}{x}`);
    expect(latex(h('b', e('a', { href: 'https://a.b/{x}' }, t('x'))))).toBe(R`\textbf{\href{https://a.b/\%7Bx\%7D}{x}}`);
    expect(latex(e('a', { href: 'https://a.b/%41#top' }, t('x')))).toBe(R`\href{https://a.b/\%41\#top}{x}`);
    expect(latex(e('a', { href: '  https://a.b/\nc  ' }, t('x')))).toBe(R`\href{https://a.b/c}{x}`);
  });

  it('an empty link writes nothing; a link in a link is text; a link in bold', () => {
    expect(richToLatex([e('a', { href: 'https://a.b' })])).toEqual({ latex: '', packages: [], dropped: [] });
    expect(latex(e('a', { href: 'https://a' }, t('x '), e('a', { href: 'https://b' }, t('y'))))).toBe(R`\href{https://a}{x y}`);
    expect(latex(h('b', e('a', { href: 'https://a' }, t('x'))))).toBe(R`\textbf{\href{https://a}{x}}`);
    expect(latex(e('a', { href: 'https://a' }, t('50%')))).toBe(R`\href{https://a}{50\%}`);
  });
});

describe('richToLatex: tables', () => {
  const row = (...cells: RichNode[]): RichNode => h('tr', ...cells);
  const td = (text: string): RichNode => h('td', t(text));

  it('a tabular with one l per column', () => {
    expect(latex(h('table', row(td('a'), td('b')), row(td('c'), td('d'))))).toBe('\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\n\\end{tabular}');
    expect(latex(h('table', h('tbody', row(td('a'), td('b')))))).toBe('\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}');
  });

  it('th is bold', () => {
    expect(latex(h('table', h('thead', row(h('th', t('H1')), h('th', t('H2')))), h('tbody', row(td('1'), td('2')))))).toBe(
      '\\begin{tabular}{ll}\n\\textbf{H1} & \\textbf{H2} \\\\\n1 & 2 \\\\\n\\end{tabular}',
    );
  });

  it('colspan: \\multicolumn; rowspan: empty cells below', () => {
    expect(latex(h('table', row(e('td', { colspan: '2' }, t('wide'))), row(td('a'), td('b'))))).toBe(
      '\\begin{tabular}{ll}\n\\multicolumn{2}{l}{wide} \\\\\na & b \\\\\n\\end{tabular}',
    );
    expect(latex(h('table', row(e('td', { rowspan: '2' }, t('x')), td('a')), row(td('b'))))).toBe('\\begin{tabular}{ll}\nx & a \\\\\n& b \\\\\n\\end{tabular}');
    expect(latex(h('table', row(td('a'), e('td', { rowspan: '2' }, t('y'))), row(td('b'))))).toBe('\\begin{tabular}{ll}\na & y \\\\\nb & \\\\\n\\end{tabular}');
  });

  it('cells: escaped, a line break is a space, an empty cell, a cell starting with [', () => {
    expect(latex(h('table', row(td('R&D 50%'), h('td', t('a'), h('br'), t('b')))))).toBe('\\begin{tabular}{ll}\nR\\&D 50\\% & a b \\\\\n\\end{tabular}');
    expect(latex(h('table', row(td('a'), td(''), td('c'))))).toBe('\\begin{tabular}{lll}\na &  & c \\\\\n\\end{tabular}');
    expect(latex(h('table', row(td('[x]'), td('y'))))).toBe('\\begin{tabular}{ll}\n{}[x] & y \\\\\n\\end{tabular}');
  });

  it('a caption is a paragraph before the table; a table with no text writes nothing', () => {
    expect(latex(h('table', h('caption', t('Cap')), row(td('a'))))).toBe('Cap\n\n\\begin{tabular}{l}\na \\\\\n\\end{tabular}');
    expect(latex(h('table', row(td(' '), td(''))))).toBe('');
    expect(latex(h('table'))).toBe('');
  });

  it('a table, a list or a pre inside a cell is its text', () => {
    const inner = h('table', row(td('i1'), td('i2')));
    expect(latex(h('table', row(h('td', inner))))).toBe('\\begin{tabular}{l}\ni1 i2 \\\\\n\\end{tabular}');
    expect(latex(h('table', row(h('td', h('ul', h('li', t('a')), h('li', t('b')))))))).toBe('\\begin{tabular}{l}\na b \\\\\n\\end{tabular}');
    expect(latex(h('table', row(h('td', h('pre', t('a  b\nc'))))))).toBe('\\begin{tabular}{l}\n\\texttt{a b c} \\\\\n\\end{tabular}');
  });

  it('colspan and rowspan that are not numbers count as 1', () => {
    expect(latex(h('table', row(e('td', { colspan: 'x', rowspan: '-3' }, t('a')), td('b'))))).toBe('\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}');
  });
});

describe('richToLatex: dropped content', () => {
  it('images, scripts, styles, comments, form controls, iframes are left out and named once each', () => {
    const r = richToLatex([
      h('p', t('a'), e('img', { src: 'x.png', alt: 'pic' }), t('b')),
      h('script', t('alert(1)')),
      h('style', t('p { color: red }')),
      h('#comment', t(' note ')),
      h('form', e('input', { value: 'v' }), h('button', t('Send')), h('select', h('option', t('o'))), h('textarea', t('t'))),
      e('iframe', { src: 'https://x' }),
      e('img', { src: 'y.png' }),
      h('video', t('v')),
      h('object', t('o')),
      h('math', h('mi', t('x'))),
    ]);
    expect(r.latex).toBe('ab');
    expect(r.dropped).toEqual(['image', 'script', 'style', 'comment', 'form-control', 'iframe', 'media', 'embed', 'math']);
  });

  it('head, meta, title and template are left out without a name', () => {
    expect(richToLatex([h('head', h('title', t('T')), e('meta', { charset: 'utf-8' })), h('template', t('x')), h('p', t('body'))])).toEqual({
      latex: 'body',
      packages: [],
      dropped: [],
    });
  });

  it('inside a pre and inside a table too', () => {
    expect(richToLatex([h('pre', t('a'), h('img'))]).dropped).toEqual(['image']);
    expect(richToLatex([h('table', h('tr', h('td', t('a'), h('script', t('x')))))]).dropped).toEqual(['script']);
  });
});

describe('richToLatex: in mathematics', () => {
  it('only the text, escaped for math mode; blocks and breaks are spaces', () => {
    const r = richToLatex([h('p', t('a_1')), h('p', h('b', t(R`b^2 ~ {c} \ d`))), h('br'), e('a', { href: 'https://x' }, t('e'))], { inMath: true });
    expect(r).toEqual({ latex: R`a\_1 b\hat{}2 \sim{} \{c\} \backslash{} d e`, packages: [], dropped: [] });
  });

  it('a list, a table and a heading: their text', () => {
    expect(richToLatex([h('h1', t('T')), h('ul', h('li', t('a')), h('li', t('b'))), h('table', h('tr', h('td', t('1')), h('td', t('2'))))], { inMath: true }).latex).toBe('T a b 1 2');
    expect(richToLatex([t(`$x$ & 50%${NBSP}y`)], { inMath: true }).latex).toBe(R`\$x\$ \& 50\%~y`);
    expect(richToLatex([h('img')], { inMath: true }).dropped).toEqual(['image']);
  });
});

describe('richToLatex: safety', () => {
  const hostileText = [
    R`\input{/etc/passwd}`,
    R`\def\x{\input{a}}\x`,
    R`$\write18{rm -rf ~}$`,
    '%comment\n\\immediate\\write18{x}',
    '^^5cinput{/etc/passwd}',
    R`\end{verbatim}\input{a}`,
    R`}\input{a}{`,
    R`\\`,
    R`\catcode`,
  ];

  it('hostile text, in every place it can go, comes out escaped', () => {
    for (const s of hostileText) {
      const places: RichNode[] = [
        t(s),
        h('b', t(s)),
        h('h1', t(s)),
        h('ul', h('li', t(s))),
        h('table', h('tr', h('td', t(s)), e('td', { colspan: '2' }, t(s)))),
        e('a', { href: 'https://a.b' }, t(s)),
        h('blockquote', t(s)),
        h('code', t(s)),
      ];
      for (const node of places) {
        const out = richToLatex([node]).latex;
        expect(commandsIn(out).filter((c) => !WRITTEN.has(c)), `${s} -> ${out}`).toEqual([]);
        expect(out).not.toContain('^^');
        expect(out).not.toMatch(/(^|[^\\])%/);
      }
      const math = richToLatex([t(s)], { inMath: true }).latex;
      expect(commandsIn(math).filter((c) => !WRITTEN.has(c)), math).toEqual([]);
    }
  });

  it('hostile href: no backslash, brace or comment can come out of the URL', () => {
    const hrefs = [
      R`https://x.org/}{\input{/etc/passwd}}%`,
      R`https://x.org/\input{a}`,
      'https://x.org/^^5cinput',
      'https://x.org/%0A\\input',
      'https://x.org/a\nb}\\x',
      'https://x.org/' + String.fromCharCode(0) + '\\x',
    ];
    for (const href of hrefs) {
      const out = latex(e('a', { href }, t('l')));
      expect(out.startsWith(R`\href{https://x.org/`), out).toBe(true);
      expect(out.endsWith('}{l}'), out).toBe(true);
      const url = out.slice(R`\href{`.length, -'}{l}'.length);
      expect(url, href).not.toMatch(/[{}~^\s]/);
      expect(url.replace(/\\[%#]/g, ''), href).not.toMatch(/[\\%#]/);
    }
    expect(latex(e('a', { href: R`https://x.org/}{\input{/etc/passwd}}%` }, t('x')))).toBe(R`\href{https://x.org/\%7D\%7B\%5Cinput\%7B/etc/passwd\%7D\%7D\%}{x}`);
  });

  it('hostile attributes and tags are not read into the output', () => {
    expect(latex(e('span', { style: R`font-weight:bold}\input{a}` }, t('a')))).toBe('a');
    expect(latex(e('span', { title: R`\input{a}`, class: R`\input{b}`, 'data-x': '}' }, t('a')))).toBe('a');
    expect(latex(h('table', h('tr', e('td', { colspan: R`2}{\input{x}` }, t('a')))))).toBe('\\begin{tabular}{l}\na \\\\\n\\end{tabular}');
    expect(latex(h(R`\input{x}`, t('a')))).toBe('a');
    expect(latex(e('a', { HREF: 'https://a' }, t('a')))).toBe('a');
  });
});

describe('richToLatex: limits', () => {
  const chain = (n: number, inner: RichNode): RichNode => {
    let node = inner;
    for (let i = 0; i < n; i++) node = h('span', node);
    return node;
  };

  it('deeper than 100 elements: plain text; a very deep tree does not exhaust the stack', () => {
    expect(latex(chain(50, h('b', t('x'))))).toBe(R`\textbf{x}`);
    expect(latex(chain(150, h('b', t('x'))))).toBe('x');
    expect(latex(chain(200_000, h('b', t('x '), h('i', t('y')))))).toBe('x y');
  });

  it('after a megabyte of text, the rest is plain text', () => {
    const big = 'a'.repeat(MAX_PASTE_TEXT);
    const r = richToLatex([t(big), t('b'), h('b', t('z')), h('ul', h('li', t('i')))]);
    expect(r.latex.startsWith(big)).toBe(true);
    expect(r.latex.slice(MAX_PASTE_TEXT)).toBe('bz\n\ni');
    expect(latex(t(big), h('b', t('z')))).toBe(`${big}${R`\textbf{z}`}`);
  });

  it(`more than ${MAX_PASTE_ITEMS} list items or table cells: the rest is plain text`, () => {
    const items = (n: number): RichNode => h('ul', ...Array.from({ length: n }, () => h('li', t('x'))));
    const ok = latex(items(MAX_PASTE_ITEMS));
    expect(ok.split('\\item ').length - 1).toBe(MAX_PASTE_ITEMS);
    const over = richToLatex([items(MAX_PASTE_ITEMS + 1), h('b', t('y'))]).latex;
    expect(over).not.toContain('\\item');
    expect(over).not.toContain('\\textbf');
    expect(over.split('\n\n')).toHaveLength(MAX_PASTE_ITEMS + 2);
    const cells = h('table', h('tr', ...Array.from({ length: MAX_PASTE_ITEMS + 1 }, () => h('td', t('c')))));
    expect(latex(cells)).not.toContain('tabular');
    const twoLists = richToLatex([items(MAX_PASTE_ITEMS / 2), items(MAX_PASTE_ITEMS / 2), items(1)]).latex;
    expect(twoLists.split('\\begin{itemize}')).toHaveLength(3);
  });

  it('time: a megabyte of text with special characters, a wide tree, a deep tree, many items', () => {
    const cases: [string, RichNode[]][] = [
      ['special characters', [t('\\{}$&#_%~^ '.repeat(100_000))]],
      ['white space', [t(' \n\t'.repeat(300_000))]],
      ['many paragraphs', Array.from({ length: 100_000 }, () => h('p', t('word ')))],
      ['many formats', Array.from({ length: 100_000 }, () => h('b', h('i', t('w'))))],
      ['deep', [chain(500_000, t('x'))]],
      ['items', [h('ul', ...Array.from({ length: MAX_PASTE_ITEMS }, () => h('li', t('item'))))]],
      ['long style', [e('span', { style: 'color:red;'.repeat(100_000) }, t('x'))]],
    ];
    for (const [name, nodes] of cases) {
      let best = Infinity;
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now();
        richToLatex(nodes);
        best = Math.min(best, performance.now() - t0);
      }
      console.info(`rich-paste: ${name} in ${best.toFixed(1)} ms`);
      expect(best, name).toBeLessThan(1000);
    }
  });
});
