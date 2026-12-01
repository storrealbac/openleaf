export const IGNORE = -1;
export const MATH = -2;
export const FLOAT = -10;
export const XX = -20;
export const XXX = -30;
export const XALL = -40;
export const SPECARG = -90;
export const PREAMBLE = -99;
export const TEXT = 1;
export const HEADER_TEXT = 2;
export const OTHER_TEXT = 3;
export const TO_HEADER = 4;
export const TO_FLOAT = 5;
export const TO_INLINE = 6;
export const TO_DISPLAY = 7;
export const OPTION = -1000;
export const NOOPTION = -1001;

export type Counter = 'words' | 'headers' | 'captions' | 'inlineMath' | 'displayMath' | 'headerCount' | 'floatCount';

export type Rule = number | readonly number[];
const O = OPTION;

export const MACROS = new Map<string, Rule>();
const rule = (r: Rule, ...names: string[]): void => {
  for (const n of names) MACROS.set(n, r);
};
rule([TO_HEADER], '\\title');
rule([OTHER_TEXT], '\\thanks');
rule([XXX, XXX], '\\newcommand', '\\renewcommand');
rule([XXX, XXX, XXX], '\\newenvironment', '\\renewenvironment');
rule([OTHER_TEXT], '\\caption');
rule([TEXT], '\\textnormal', '\\textrm', '\\textit', '\\textbf', '\\textsf', '\\texttt', '\\textsc', '\\textsl', '\\textup', '\\textmd',
  '\\makebox', '\\mbox', '\\framebox', '\\fbox', '\\uppercase', '\\lowercase', '\\textsuperscript', '\\textsubscript', '\\citetext');
rule([O, TEXT], '\\item');
rule([O, IGNORE], '\\linebreak', '\\nolinebreak', '\\pagebreak', '\\nopagebreak');
rule(0, '\\maketitle', '\\indent', '\\noindent', '\\centering', '\\raggedright', '\\raggedleft', '\\clearpage', '\\cleardoublepage', '\\newline', '\\newpage',
  '\\smallskip', '\\medskip', '\\bigskip', '\\vfill', '\\hfill', '\\hrulefill', '\\dotfill',
  '\\normalsize', '\\small', '\\footnotesize', '\\scriptsize', '\\tiny', '\\large', '\\Large', '\\LARGE', '\\huge', '\\Huge',
  '\\normalfont', '\\em', '\\rm', '\\it', '\\bf', '\\sf', '\\tt', '\\sc', '\\sl',
  '\\rmfamily', '\\sffamily', '\\ttfamily', '\\upshape', '\\itshape', '\\slshape', '\\scshape', '\\mdseries', '\\bfseries',
  '\\selectfont', '\\tableofcontents', '\\listoftables', '\\listoffigures');
rule(1, '\\begin', '\\end', '\\documentclass', '\\documentstyle', '\\hyphenation', '\\pagestyle', '\\thispagestyle', '\\author', '\\date',
  '\\bibliographystyle', '\\bibliography', '\\pagenumbering', '\\markright', '\\includeonly', '\\includegraphics', '\\special',
  '\\label', '\\ref', '\\pageref', '\\bibitem', '\\eqlabel', '\\eqref', '\\hspace', '\\vspace', '\\addvspace',
  '\\newsavebox', '\\usebox', '\\newlength', '\\newcounter', '\\stepcounter', '\\refstepcounter', '\\usecounter',
  '\\fontfamily', '\\fontseries', '\\alph', '\\arabic', '\\fnsymbol', '\\roman', '\\value', '\\typeout', '\\typein', '\\cline');
rule(2, '\\newfont', '\\newtheorem', '\\sbox', '\\savebox', '\\rule', '\\markboth', '\\setlength', '\\addtolength', '\\settodepth', '\\settoheight',
  '\\settowidth', '\\setcounter', '\\addtocontents', '\\addtocounter', '\\fontsize');
rule(3, '\\addcontentsline');
rule(6, '\\DeclareFontShape');
rule([O, TEXT, IGNORE], '\\cite', '\\nocite', '\\citep', '\\citet', '\\citeauthor', '\\citeyear', '\\citeyearpar',
  '\\citealp', '\\citealt', '\\Citep', '\\Citet', '\\Citealp', '\\Citealt', '\\Citeauthor');
rule([IGNORE, TEXT], '\\parbox', '\\raisebox');
rule([OTHER_TEXT], '\\marginpar', '\\footnote', '\\footnotetext');
rule([TO_HEADER], '\\part', '\\chapter', '\\section', '\\subsection', '\\subsubsection', '\\paragraph', '\\subparagraph');
rule([XXX, XXX, TEXT], '\\multicolumn');
rule(1, 'beginthebibliography', 'beginlrbox', 'beginminipage');
rule(2, 'beginlist');
rule([IGNORE], 'beginletter');
rule([XXX], 'begintabular');
rule([IGNORE, XXX], 'begintabular*');
rule([O, TEXT], 'begintheorem', 'beginthm', 'beginlemma', 'begindefinition', 'begincorollary', 'beginexample', 'beginproof', 'beginpf');
rule([NOOPTION], 'beginverbatim');

export const PREAMBLE_MACROS = new Map<string, Rule>([
  ['\\title', [TO_HEADER]],
  ['\\thanks', [OTHER_TEXT]],
  ['\\newcommand', [XXX, XXX]],
  ['\\renewcommand', [XXX, XXX]],
  ['\\newenvironment', [XXX, XXX, XXX]],
  ['\\renewenvironment', [XXX, XXX, XXX]],
]);
export const FLOAT_MACROS = new Map<string, Rule>([['\\caption', [OTHER_TEXT]]]);
export const PACKAGE_MACROS = new Set(['\\usepackage', '\\RequirePackage']);

export const ENVIRONMENTS = new Map<string, number>();
const envir = (state: number, ...names: string[]): void => {
  for (const n of names) ENVIRONMENTS.set(n, state);
};
envir(IGNORE, 'titlepage', 'tabbing', 'tabular', 'tabular*', 'thebibliography', 'lrbox');
envir(TEXT, 'document', 'letter', 'center', 'flushleft', 'flushright', 'abstract', 'quote', 'quotation', 'verse', 'minipage',
  'description', 'enumerate', 'itemize', 'list', 'theorem', 'thm', 'lemma', 'definition', 'corollary', 'example', 'proof', 'pf');
envir(TO_INLINE, 'math');
envir(TO_DISPLAY, 'displaymath', 'equation', 'equation*', 'eqnarray', 'eqnarray*', 'align', 'align*');
envir(TO_FLOAT, 'float', 'picture', 'figure', 'figure*', 'table', 'table*');
envir(XALL, 'verbatim', 'tikzpicture');

export type CountRule = number | readonly Counter[];
export const MACRO_COUNTS = new Map<string, CountRule>([
  ['\\LaTeX', 1],
  ['\\TeX', 1],
  ['beginabstract', ['headerCount', 'headers']],
]);

export type IncludeKind = 'input' | 'texfile' | 'file';
export const FILE_INCLUDES = new Map<string, IncludeKind>([
  ['\\input', 'input'],
  ['\\include', 'texfile'],
]);

export interface PackageRules {
  macros?: Readonly<Record<string, Rule>>;
  counts?: Readonly<Record<string, CountRule>>;
  envirs?: Readonly<Record<string, number>>;
  includes?: Readonly<Record<string, IncludeKind>>;
  sub?: readonly string[];
}
const COLOR: Readonly<Record<string, Rule>> = {
  '\\textcolor': [IGNORE, TEXT], '\\color': 1, '\\pagecolor': 1, '\\normalcolor': 0,
  '\\colorbox': [IGNORE, TEXT], '\\fcolorbox': [IGNORE, IGNORE, TEXT], '\\definecolor': 3,
};
export const PACKAGES: Readonly<Record<string, PackageRules>> = {
  alltt: { envirs: { alltt: XALL } },
  babel: {
    envirs: { otherlanguage: TEXT, 'otherlanguage*': TEXT },
    macros: { '\\selectlanguage': 1, '\\foreignlanguage': [IGNORE, TEXT], beginotherlanguage: 1, 'beginotherlanguage*': 1 },
  },
  comment: { envirs: { comment: XXX } },
  color: { macros: COLOR },
  endnotes: { macros: { '\\endnote': [OTHER_TEXT], '\\endnotetext': [OTHER_TEXT], '\\addtoendnotetext': [OTHER_TEXT] } },
  etoolbox: { macros: { '\\apptocmd': [XXX, IGNORE, IGNORE, IGNORE], '\\pretocmd': [XXX, IGNORE, IGNORE, IGNORE], '\\patchcmd': [XXX, XXX, XXX, IGNORE, IGNORE] } },
  fancyhdr: { macros: { '\\fancyhf': 1, '\\lhead': 1, '\\chead': 1, '\\rhead': 1, '\\lfoot': 1, '\\cfoot': 1, '\\rfoot': 1 } },
  geometry: { macros: { '\\geometry': 1, '\\newgeometry': 1, '\\restoregeometry': 0, '\\savegeometry': 1, '\\loadgeometry': 1 } },
  graphicx: {
    macros: {
      '\\DeclareGraphicsExtensions': 1, '\\graphicspath': 1, '\\includegraphics': [O, IGNORE, IGNORE],
      '\\includegraphics*': [O, IGNORE, O, IGNORE, O, IGNORE, IGNORE], '\\rotatebox': 1, '\\scalebox': 1, '\\reflectbox': 1, '\\resizebox': 1,
    },
  },
  hyperref: {
    macros: {
      '\\hyperref': [O, IGNORE, TEXT], '\\url': 1, '\\nolinkurl': 1, '\\href': [IGNORE, TEXT], '\\hyperlink': [IGNORE, TEXT], '\\hypertarget': [IGNORE, TEXT],
      '\\hyperbaseurl': 1, '\\hyperimage': [IGNORE, TEXT], '\\hyperdef': [IGNORE, IGNORE, TEXT], '\\phantomsection': 0, '\\autoref': 1, '\\autopageref': 1,
      '\\hypersetup': 1, '\\urlstyle': 1, '\\pdfbookmark': 2, '\\currentpdfbookmark': 2, '\\subpdfbookmark': 2, '\\belowpdfbookmark': 2,
      '\\pdfstringref': 2, '\\texorpdfstring': [TEXT, IGNORE], '\\hypercalcbp': 1, '\\Acrobatmenu': 2,
    },
    counts: { '\\url': 1, '\\nolinkurl': 1 },
  },
  inputenc: { macros: { '\\inputencoding': 1 } },
  listings: { envirs: { lstlisting: XALL }, macros: { '\\lstset': [IGNORE], '\\lstinputlisting': [IGNORE] } },
  psfig: { macros: { '\\psfig': 1 } },
  sectsty: {
    macros: {
      '\\allsectionsfont': 1, '\\partfont': 1, '\\chapterfont': 1, '\\sectionfont': 1, '\\subsectionfont': 1, '\\subsubsectionfont': 1,
      '\\paragraphfont': 1, '\\subparagraphfont': 1, '\\minisecfont': 1, '\\partnumberfont': 1, '\\parttitlefont': 1,
      '\\chapternumberfont': 1, '\\chaptertitlefont': 1, '\\nohang': 0,
    },
  },
  setspace: { macros: { '\\url': 1 }, envirs: { singlespace: TEXT, 'singlespace*': TEXT, onehalfspace: TEXT, doublespace: TEXT, spacing: TEXT } },
  subfiles: { includes: { '\\subfile': 'file' } },
  url: { macros: { '\\url': 1, '\\urldef': 2, '\\urlstyle': 1, '\\DeclareUrlCommand': [IGNORE, XXX] } },
  wrapfig: { envirs: { wrapfigure: TO_FLOAT, wraptable: TO_FLOAT }, macros: { beginwrapfigure: 2, beginwraptable: 2 } },
  xcolor: { macros: { ...COLOR, '\\colorlet': 2 } },
  xparse: { sub: ['etoolbox'] },
};

export const LOGOGRAM = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Hangul}';
export const LETTER_MACROS: readonly string[] = 'ae AE o O aa AA oe OE ss alpha beta gamma delta epsilon zeta eta theta iota kappa lamda mu nu xi pi rho sigma tau upsilon phi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'.split(' ');
