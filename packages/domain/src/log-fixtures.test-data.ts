// Logs for the log parser tests. Hand-written, modelled on real pdfTeX/LuaTeX
// output from TeX Live 2026. Line wrapping at 79 columns is reproduced where it
// matters. Real logs from the app's engine are in log-fixtures.real.test-data.ts
// (log-parser.real.test.ts), which also covers undefined commands in main.tex and
// in an \input file. These remain for what the real ones lack (-file-line-error
// lines, underfull boxes, citation warnings).

/** Undefined references, an overfull and an underfull box; no errors. */
export const WARNINGS = String.raw`This is pdfTeX, Version 3.141592653-2.6-1.40.28 (TeX Live 2026) (preloaded format=pdflatex 2026.11.1)  29 NOV 2026 18:02
entering extended mode
**main.tex
(./main.tex
LaTeX2e <2025-11-01>
(/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2025/01/22 v1.4n Standard LaTeX document class
(/texlive/texmf-dist/tex/latex/base/size10.clo
File: size10.clo 2025/01/22 v1.4n Standard LaTeX file (size option)
))
(/texlive/texmf-dist/tex/latex/hyperref/hyperref.sty
Package: hyperref 2025-07-12 v7.01o Hypertext links for LaTeX
)
(./main.aux)
\openout1 = ` + '`main.aux' + String.raw`'.


LaTeX Warning: Reference ` + '`fig:missing' + String.raw`' on page 1 undefined on input line 40.


LaTeX Warning: Citation ` + '`knuth1984' + String.raw`' on page 1 undefined on input line 42.

Overfull \hbox (12.34567pt too wide) in paragraph at lines 55--58
[]\OT1/cmr/m/n/10 A very long unbreakable word: supercalifragilisticexpialidocious
 []

Underfull \hbox (badness 10000) in paragraph at lines 61--61

 []


Package hyperref Warning: Token not allowed in a PDF string (Unicode):
(hyperref)                removing ` + '`math shift' + String.raw`' on input line 70.

[1

{/texlive/texmf-var/fonts/map/pdftex/updmap/pdftex.map}] (./main.aux)

LaTeX Warning: There were undefined references.


LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.

 )
Output written on main.pdf (1 page, 31234 bytes).
`;

/** A clean second pass of the article: page markers, fonts, images, no warnings. */
export const CLEAN = String.raw`This is pdfTeX, Version 3.141592653-2.6-1.40.28 (TeX Live 2026) (preloaded format=pdflatex 2026.11.1)  29 NOV 2026 18:03
entering extended mode
 restricted \write18 enabled.
**main.tex
(./main.tex
LaTeX2e <2025-11-01>
L3 programming layer <2025-11-14>
(/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2025/01/22 v1.4n Standard LaTeX document class
(/texlive/texmf-dist/tex/latex/base/size11.clo
File: size11.clo 2025/01/22 v1.4n Standard LaTeX file (size option)
))
(/texlive/texmf-dist/tex/latex/graphics/graphicx.sty
Package: graphicx 2024/12/31 v1.2e Enhanced LaTeX Graphics (DPC,SPQR)
(/texlive/texmf-dist/tex/latex/graphics/keyval.sty
Package: keyval 2022/05/29 v1.15 key=value parser (DPC)
\KV@toks@=\toks17
)
(/texlive/texmf-dist/tex/latex/graphics-cfg/graphics.cfg
File: graphics.cfg 2016/06/04 v1.11 sample graphics configuration
)
Package graphics Info: Driver file: pdftex.def on input line 106.
)
(./main.aux)
\openout1 = ` + '`main.aux' + String.raw`'.

(/texlive/texmf-dist/tex/context/base/mkii/supp-pdf.mkii
[Loading MPS to PDF converter (version 2006.09.02).]
\scratchcounter=\count300
)
<figure.png, id=12, 401.5pt x 301.125pt>
File: figure.png Graphic file (type png)
<use figure.png>
Package pdftex.def Info: figure.png  used on input line 30.
(pdftex.def)             Requested size: 200.74998pt x 150.56248pt.
 [1

{/texlive/texmf-var/fonts/map/pdftex/updmap/pdftex.map} <./figure.png>] [2] (./main.bbl) [3] (./main.aux) )
</texlive/texmf-dist/fonts/type1/public/amsfonts/cm/cmbx12.pfb></texlive/texmf-dist/fonts/type1/public/amsfonts/cm/cmr10.pfb>
Output written on main.pdf (3 pages, 98765 bytes).
`;

/** -file-line-error style, with a missing package (fatal) and a LaTeX error. */
export const FILE_LINE_ERROR = String.raw`This is LuaHBTeX, Version 1.22.0 (TeX Live 2026)
 restricted system commands enabled.
(./main.tex
LaTeX2e <2025-11-01>
(/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2025/01/22 v1.4n Standard LaTeX document class
)
./main.tex:3: LaTeX Error: File ` + '`nonexistent.sty' + String.raw`' not found.

Type X to quit or <RETURN> to proceed,
or enter new name. (Default extension: sty)

Enter file name:
./main.tex:3: Emergency stop.
<read *>

l.3 \usepackage
               {nonexistent}^^M
*** (cannot \read from terminal in nonstop modes)
`;

/**
 * A long absolute project path wrapped at 79 columns: the file name is split
 * across two log lines, and the error belongs to chapters/introduction.tex.
 */
export const WRAPPED_PATH = [
  'This is pdfTeX, Version 3.141592653-2.6-1.40.28 (TeX Live 2026)',
  '(/home/web_user/project/main.tex',
  'LaTeX2e <2025-11-01>',
  '(/texlive/texmf-dist/tex/latex/base/report.cls',
  'Document Class: report 2025/01/22 v1.4n Standard LaTeX document class',
  ')',
  // 79 characters, then the rest of the path on the next line.
  `(/home/web_user/project/chapters/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
  'introduction.tex',
  'Chapter 1.',
  '! Undefined control sequence.',
  'l.5 \\foo',
  '         ',
  ') [1] )',
  '',
].join('\n');
