export interface Item {
  key: string;
  bases: readonly string[];
  source: string;
  files?: Readonly<Record<string, string>>;
}

const TEXT = String.raw`Plain text, \textbf{bold}, \textit{italic}, \texttt{mono}, \textsc{Small Caps}, \textsf{sans}, \emph{emphasis}.\footnote{A note with $x^{2}$.}
{\footnotesize foot $a^{2}_{i}$} {\small small \textbf{bold} \textit{italic} $a^{2}_{i}+\mathbf{v}$} {\large large \textbf{bold}} {\Large larger}
Inline $a^{2}_{i}+\alpha \leq \beta$, $\mathbf{v}^{\mathbf{w}_{\mathbf{u}}}$, $\mathcal{A}$, $\mathrm{d}x$ and
\[ \sum_{k=0}^{n} \frac{x^{k^{2}}}{k!} = \int_{0}^{1} f(x)\,dx \]
\begin{itemize}\item An item.\end{itemize}`;

const BIB = '@book{knuth, author = {Donald E. Knuth}, title = {The TeXbook}, publisher = {Addison-Wesley}, year = {1984}}\n';

type Kind = 'article' | 'beamer' | 'letter';

function document(kind: Kind, cls: string, clsOptions: string, preamble: string, body: string): string {
  const head = `\\documentclass${clsOptions ? `[${clsOptions}]` : ''}{${cls}}`;
  if (kind === 'beamer') {
    return [
      head,
      preamble,
      '\\title{A Title}\\author{An Author}\\date{A Date}',
      '\\begin{document}',
      '\\begin{frame}\\titlepage\\end{frame}',
      '\\section{One}',
      '\\begin{frame}{A frame}',
      TEXT,
      '\\begin{block}{A block}Text.\\end{block}',
      body,
      '\\end{frame}',
      '\\end{document}',
      '',
    ].join('\n');
  }
  if (kind === 'letter') {
    return [
      head,
      preamble,
      '\\signature{A Name}\\address{An Address}',
      '\\begin{document}',
      '\\begin{letter}{A Recipient}',
      '\\opening{Dear reader,}',
      TEXT,
      body,
      '\\closing{Regards,}',
      '\\end{letter}',
      '\\end{document}',
      '',
    ].join('\n');
  }
  return [
    head,
    preamble,
    '\\begin{document}',
    '\\ifdefined\\maketitle\\title{A Title}\\author{An Author}\\date{A Date}\\maketitle\\fi',
    '\\ifdefined\\section\\section{One}\\fi',
    '\\ifdefined\\subsection\\subsection{Two}\\fi',
    TEXT,
    body,
    '\\end{document}',
    '',
  ].join('\n');
}

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);

const CLASS_KIND: Readonly<Record<string, Kind>> = { beamer: 'beamer', letter: 'letter', scrlttr2: 'letter' };

const CLASSES = words(`
  article report book letter proc slides minimal
  amsart amsbook amsproc memoir
  scrartcl scrreprt scrbook scrlttr2
  extarticle extreport extbook
  beamer standalone
  IEEEtran acmart elsarticle llncs revtex4-2 revtex4-1 svjour3 aastex631 mnras achemso
  apa7 apa6 exam moderncv tufte-handout tufte-book
  ctexart ctexrep ctexbook bxjsarticle ltjsarticle
  a0poster tikzposter europecv europasscv
`);

const SIZED_CLASSES = words('article report book amsart memoir scrartcl scrreprt scrbook extarticle');
const SIZES = ['11pt', '12pt'];
const T1_CLASSES = words('scrartcl scrreprt scrbook');

interface Extra {
  preamble?: string;
  body?: string;
  files?: Readonly<Record<string, string>>;
}

const TIKZ_BODY = String.raw`\begin{tikzpicture}\draw (0,0) -- (1,1) node {x};\end{tikzpicture}`;
const PLOT_BODY = String.raw`\begin{tikzpicture}\begin{axis}\addplot {x^2};\end{axis}\end{tikzpicture}`;

const EXTRAS: Readonly<Record<string, Extra>> = {
  amssymb: { body: String.raw`$\mathbb{R}^{\mathbb{N}} \leqslant \mathfrak{g} \square$` },
  amsfonts: { body: String.raw`$\mathbb{R}^{\mathbb{N}} \mathfrak{g}$` },
  amsthm: { preamble: String.raw`\newtheorem{thm}{Theorem}`, body: String.raw`\begin{thm}A.\end{thm}\begin{proof}B.\end{proof}` },
  mathrsfs: { body: String.raw`$\mathscr{A}_{\mathscr{B}}$` },
  bbm: { body: String.raw`$\mathbbm{1}_{\mathbbm{1}}$` },
  dsfont: { body: String.raw`$\mathds{1}_{\mathds{1}}$` },
  bm: { body: String.raw`$\bm{x}_{\bm{y}}+\bm{\alpha}$` },
  stmaryrd: { body: String.raw`$\llbracket x \rrbracket$` },
  wasysym: { body: String.raw`\smiley` },
  pifont: { body: String.raw`\ding{51}` },
  marvosym: { body: String.raw`\Letter` },
  fontawesome: { body: String.raw`\faGithub` },
  fontawesome5: { body: String.raw`\faGithub` },
  textcomp: { body: String.raw`\texteuro\ \textdegree` },
  eurosym: { body: String.raw`\euro` },
  hyperref: { body: String.raw`\url{https://example.org} \href{https://example.org}{a link}` },
  url: { body: String.raw`\url{https://example.org}` },
  xurl: { body: String.raw`\url{https://example.org}` },
  siunitx: { body: String.raw`\qty{1.5}{\metre\per\second} \num{1.5e3} \unit{\kilo\gram}` },
  listings: { body: String.raw`\lstloadlanguages{Python,C++,Java,Matlab,bash,[LaTeX]TeX,SQL,HTML,R,C}` },
  tikz: { body: TIKZ_BODY },
  pgfplots: { preamble: String.raw`\pgfplotsset{compat=1.18}`, body: PLOT_BODY },
  'tikz-cd': { body: String.raw`\begin{tikzcd}A \arrow[r] & B\end{tikzcd}` },
  circuitikz: { body: String.raw`\begin{circuitikz}\draw (0,0) to[R] (2,0);\end{circuitikz}` },
  forest: { body: String.raw`\begin{forest}[a [b] [c]]\end{forest}` },
  tcolorbox: { body: String.raw`\begin{tcolorbox}Text.\end{tcolorbox}` },
  mdframed: { body: String.raw`\begin{mdframed}Text.\end{mdframed}` },
  todonotes: { body: String.raw`\todo{A note}` },
  natbib: { body: String.raw`\citep{knuth}\bibliographystyle{plainnat}\bibliography{refs}`, files: { 'refs.bib': BIB } },
  biblatex: { preamble: String.raw`\addbibresource{refs.bib}`, body: String.raw`\cite{knuth}\printbibliography`, files: { 'refs.bib': BIB } },
  algorithm2e: { body: String.raw`\begin{algorithm}\KwIn{x}\While{a}{b\;}\caption{A}\end{algorithm}` },
  algpseudocode: { body: String.raw`\begin{algorithmic}[1]\State $x\gets 1$\While{$x$}\State y\EndWhile\end{algorithmic}` },
  algorithmic: { body: String.raw`\begin{algorithmic}\STATE $x$\end{algorithmic}` },
  mhchem: { body: String.raw`\ce{H2O + CO2}` },
  chemfig: { body: String.raw`\chemfig{A-B}` },
  CJKutf8: { body: String.raw`\begin{CJK}{UTF8}{gbsn}你好\end{CJK}` },
  glossaries: { preamble: String.raw`\makeglossaries\newglossaryentry{a}{name=a,description={b}}`, body: String.raw`\gls{a}` },
  lettrine: { body: String.raw`\lettrine{A}{ word}` },
  ulem: { body: String.raw`\uline{under}` },
  soul: { body: String.raw`\hl{high}` },
  lipsum: { body: String.raw`\lipsum[1]` },
  blindtext: { body: String.raw`\blindtext` },
  cancel: { body: String.raw`$\cancel{x}$` },
  physics: { body: String.raw`$\dv{x}{t} \bra{a}\ket{b}$` },
  mathtools: { body: String.raw`$\coloneqq \mathclap{x}$` },
  nicematrix: { body: String.raw`$\begin{pNiceMatrix}a&b\\c&d\end{pNiceMatrix}$` },
  tabularray: { body: String.raw`\begin{tblr}{ll}a&b\end{tblr}` },
  qrcode: { body: String.raw`\qrcode{x}` },
  enumitem: { body: String.raw`\begin{enumerate}[label=(\alph*)]\item A\end{enumerate}` },
};

const PACKAGES = words(`
  inputenc fontenc textcomp babel csquotes microtype geometry fancyhdr setspace parskip indentfirst
  titlesec titling tocloft titletoc tocbibind appendix abstract authblk multicol ragged2e lipsum blindtext
  hyperref url xurl bookmark cleveref nameref varioref hypcap footmisc footnote endnotes
  enumitem enumerate paralist
  amsmath amssymb amsfonts amsthm amscd mathtools bm bbm dsfont mathrsfs cancel esint physics siunitx nicefrac xfrac
  units stmaryrd wasysym latexsym thmtools ntheorem mathdots empheq cases upgreek gensymb textgreek braket tensor
  commath mhchem chemfig chemformula chemmacros
  graphicx graphics xcolor color tikz pgf pgfplots pgfplotstable tikz-cd circuitikz pgfgantt forest tikz-qtree
  tkz-euclide float caption subcaption subfig wrapfig rotating lscape pdflscape pdfpages epstopdf overpic adjustbox
  trimclip standalone import subfiles placeins afterpage floatrow sidecap eso-pic background draftwatermark
  transparent tcolorbox mdframed framed fancybox
  booktabs array tabularx tabulary longtable multirow makecell colortbl dcolumn threeparttable tabu supertabular
  xltabular hhline diagbox arydshln ltxtable nicematrix tabularray bigstrut
  listings minted verbatim fancyvrb moreverb algorithm algorithmic algorithmicx algpseudocode algpseudocodex
  algorithm2e alltt
  natbib biblatex cite bibentry chapterbib apacite backref
  lmodern times mathptmx helvet courier palatino mathpazo newtxtext newtxmath newpxtext newpxmath libertine
  libertinus libertinust1math charter XCharter bookman avant utopia fourier kpfonts cmbright ccfonts eulervm euler
  inconsolata zi4 sourcecodepro sourcesanspro sourceserifpro FiraSans FiraMono roboto lato opensans noto
  ebgaramond garamondx cochineal tgtermes tgpagella tgheros tgbonum tgschola tgadventor tgcursor txfonts pxfonts
  stix stix2 mlmodern anyfontsize fix-cm type1cm bera beramono dejavu DejaVuSansMono fontawesome fontawesome5
  pifont marvosym eurosym ulem soul contour lettrine relsize scalefnt
  fontspec unicode-math polyglossia xeCJK xunicode xltxtra luatexja luacode ctex CJKutf8 CJK mathspec realscripts
  etoolbox xparse expl3 xstring ifthen calc xspace kvoptions pgffor pgfkeys pgfmath iftex ifpdf ifxetex ifluatex
  environ xkeyval keyval comment todonotes changes lineno datetime datetime2 fmtcount lastpage totcount changepage
  emptypage glossaries acronym acro nomencl makeidx imakeidx hyphenat needspace mfirstuc textcase xpatch silence
  scrextend scrlayer-scrpage scrhack marginnote layout showframe showkeys crop hyperxmp qrcode
  epigraph quotchap fncychap minitoc chngcntr tasks xsim verse dirtree tikzpagenodes tikzsymbols smartdiagram
  pgf-pie bytefield
`);

const OPTIONS: Readonly<Record<string, readonly string[]>> = {
  inputenc: ['utf8', 'latin1'],
  fontenc: ['T1', 'T2A', 'LGR'],
  xcolor: ['dvipsnames', 'table', 'svgnames', 'x11names'],
  biblatex: ['backend=biber', 'backend=bibtex', 'style=apa', 'style=ieee', 'style=authoryear', 'style=numeric', 'style=alphabetic'],
  tcolorbox: ['most'],
  algorithm2e: ['ruled', 'linesnumbered'],
  glossaries: ['acronym'],
  babel: words(`
    english american british UKenglish USenglish australian canadian spanish mexican french francais german ngerman
    austrian naustrian italian portuguese portuges brazilian brazil dutch catalan galician basque russian ukrainian
    polish czech slovak hungarian magyar romanian bulgarian greek turkish swedish danish norsk nynorsk finnish
    icelandic croatian serbian slovene estonian latvian lithuanian latin esperanto indonesian vietnamese
  `),
};

const TIKZ_LIBRARIES = words(`
  arrows arrows.meta positioning calc shapes shapes.geometric shapes.misc shapes.symbols shapes.arrows
  shapes.multipart shapes.callouts decorations decorations.pathreplacing decorations.pathmorphing
  decorations.markings decorations.text decorations.shapes decorations.fractals patterns patterns.meta backgrounds
  fit matrix chains trees graphs automata petri mindmap shadows shadows.blur fadings shadings intersections through
  angles quotes babel plotmarks scopes spy topaths external fixedpointarithmetic fpu math calendar er folding
  lindenmayersystems datavisualization 3d perspective bending svg.path turtle cd tikzmark
  circuits.logic.US circuits.logic.IEC circuits.ee.IEC
`);

const PGFPLOTS_LIBRARIES = words('fillbetween groupplots statistics dateplot polar colormaps colorbrewer patchplots ternary smithchart units');

const BEAMER: Readonly<Record<string, readonly string[]>> = {
  theme: words(`
    default Madrid Berlin Warsaw CambridgeUS Copenhagen Singapore Boadilla AnnArbor Antibes Bergen Berkeley
    Darmstadt Dresden Frankfurt Goettingen Hannover Ilmenau JuanLesPins Luebeck Malmoe Marburg Montpellier
    PaloAlto Pittsburgh Rochester Szeged metropolis
  `),
  colortheme: words('default beaver crane dolphin orchid rose seagull seahorse whale wolverine albatross beetle dove fly lily monarca spruce'),
  fonttheme: words('default serif professionalfonts structurebold structureitalicserif structuresmallcapsserif'),
  innertheme: words('default circles rectangles rounded inmargin'),
  outertheme: words('default infolines miniframes smoothbars sidebar split shadow tree smoothtree'),
};

const POLYGLOSSIA_LANGUAGES = words(`
  english spanish french german italian portuguese dutch catalan russian ukrainian polish czech greek turkish
  swedish danish finnish latin arabic hebrew
`);

function usePackage(name: string, option?: string): string {
  return `\\usepackage${option ? `[${option}]` : ''}{${name}}`;
}

export function items(): Item[] {
  const out: Item[] = [];
  for (const cls of CLASSES) {
    const kind = CLASS_KIND[cls] ?? 'article';
    out.push({ key: `class:${cls}`, bases: [], source: document(kind, cls, '', '', '') });
  }
  for (const cls of SIZED_CLASSES) {
    for (const size of SIZES) {
      out.push({ key: `class:${cls}[${size}]`, bases: [`class:${cls}`], source: document('article', cls, size, '', '') });
    }
  }
  for (const name of PACKAGES) {
    const extra = EXTRAS[name] ?? {};
    const item = (key: string, bases: string[], option?: string): Item => ({
      key,
      bases,
      source: document('article', 'article', '', [usePackage(name, option), extra.preamble ?? ''].join('\n'), extra.body ?? ''),
      ...(extra.files ? { files: extra.files } : {}),
    });
    out.push(item(`pkg:${name}`, ['class:article']));
    for (const option of OPTIONS[name] ?? []) out.push(item(`pkg:${name}[${option}]`, ['class:article', `pkg:${name}`], option));
  }
  const t1 = usePackage('fontenc', 'T1');
  for (const cls of SIZED_CLASSES) {
    for (const size of SIZES) {
      out.push({
        key: `class:${cls}[${size}]&pkg:fontenc[T1]`,
        bases: [`class:${cls}[${size}]`, 'pkg:fontenc[T1]'],
        source: document('article', cls, size, t1, ''),
      });
    }
  }
  for (const cls of T1_CLASSES) {
    out.push({ key: `class:${cls}&pkg:fontenc[T1]`, bases: [`class:${cls}`, 'pkg:fontenc[T1]'], source: document('article', cls, '', t1, '') });
  }
  for (const library of TIKZ_LIBRARIES) {
    out.push({
      key: `tikz:${library}`,
      bases: ['class:article', 'pkg:tikz'],
      source: document('article', 'article', '', `\\usepackage{tikz}\n\\usetikzlibrary{${library}}`, TIKZ_BODY),
    });
  }
  for (const library of PGFPLOTS_LIBRARIES) {
    out.push({
      key: `pgfplots:${library}`,
      bases: ['class:article', 'pkg:pgfplots'],
      source: document('article', 'article', '', `\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n\\usepgfplotslibrary{${library}}`, PLOT_BODY),
    });
  }
  for (const [kind, names] of Object.entries(BEAMER)) {
    for (const name of names) {
      out.push({ key: `${kind}:${name}`, bases: ['class:beamer'], source: document('beamer', 'beamer', '', `\\use${kind}{${name}}`, '') });
    }
  }
  for (const language of POLYGLOSSIA_LANGUAGES) {
    out.push({
      key: `language:${language}`,
      bases: ['class:article', 'pkg:polyglossia'],
      source: document('article', 'article', '', `\\usepackage{polyglossia}\n\\setdefaultlanguage{${language}}`, ''),
    });
  }
  return out;
}
