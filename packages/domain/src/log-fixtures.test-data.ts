// Logs for the log parser tests. Hand-written, modelled on real pdfTeX
// output from TeX Live 2026 (the spike recorded only a two-line excerpt of the
// `broken` project: `! Undefined control sequence.` / `l.12 \thisMacroIsUndefined`).
// Line wrapping at 79 columns is reproduced where it matters. Real logs from the
// app's engine are in log-fixtures.real.test-data.ts (log-parser.real.test.ts);
// they agree with these on every behaviour both cover. These remain for what the
// real ones lack (-file-line-error lines, underfull boxes, citation warnings).

/** spikes/engine-bench/projects/broken: \thisMacroIsUndefined on line 12 of main.tex. */
export const UNDEFINED_IN_MAIN = String.raw`This is pdfTeX, Version 3.141592653-2.6-1.40.28 (TeX Live 2026) (preloaded format=pdflatex 2026.11.1)  29 NOV 2026 18:00
entering extended mode
 restricted \write18 enabled.
 %&-line parsing enabled.
**main.tex
(./main.tex
LaTeX2e <2025-11-01>
L3 programming layer <2025-11-14>
(/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2025/01/22 v1.4n Standard LaTeX document class
(/texlive/texmf-dist/tex/latex/base/size10.clo
File: size10.clo 2025/01/22 v1.4n Standard LaTeX file (size option)
)
\c@part=\count275
\c@section=\count276
)
(/texlive/texmf-dist/tex/latex/amsmath/amsmath.sty
Package: amsmath 2025/07/09 v2.17z AMS math features
\@mathmargin=\skip51

For additional information on amsmath, use the ` + '`?' + String.raw`' option.
(/texlive/texmf-dist/tex/latex/amsmath/amstext.sty
Package: amstext 2024/11/17 v2.01 AMS text
) (/texlive/texmf-dist/tex/latex/amsmath/amsopn.sty
Package: amsopn 2022/04/08 v2.04 operator names
)
LaTeX Info: Redefining \[ on input line 2953.
)
(/texlive/texmf-dist/tex/latex/l3backend/l3backend-pdftex.def
File: l3backend-pdftex.def 2025-10-09 L3 backend support: PDF output (pdfTeX)
\l__color_backend_stack_int=\count287
)
No file main.aux.
\openout1 = ` + '`main.aux' + String.raw`'.

LaTeX Font Info:    Checking defaults for OML/cmm/m/it on input line 7.
LaTeX Font Info:    ... okay on input line 7.
! Undefined control sequence.
l.12 \thisMacroIsUndefined

The control sequence at the end of the top line
of your error message was never \def'ed. If you have
misspelled it (e.g., ` + '`\\hobx' + String.raw`'), type ` + '`I' + String.raw`' and the correct
spelling (e.g., ` + '`I\\hbox' + String.raw`'). Otherwise just continue,
and I'll forget about whatever was undefined.

[1

{/texlive/texmf-var/fonts/map/pdftex/updmap/pdftex.map}] (./main.aux) )
Here is how much of TeX's memory you used:
 2453 strings out of 469513
 39462 string characters out of 5466432

Output written on main.pdf (1 page, 46219 bytes).
PDF statistics:
 41 PDF objects out of 1000 (max. 8388607)
 0 words of extra memory for PDF output out of 10000 (max. 10000000)
`;

/** The error sits in sections/intro.tex, which main.tex pulls in with \input. */
export const UNDEFINED_IN_INPUT = String.raw`This is pdfTeX, Version 3.141592653-2.6-1.40.28 (TeX Live 2026) (preloaded format=pdflatex 2026.11.1)  29 NOV 2026 18:01
entering extended mode
**main.tex
(./main.tex
LaTeX2e <2025-11-01>
(/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2025/01/22 v1.4n Standard LaTeX document class
(/texlive/texmf-dist/tex/latex/base/size10.clo
File: size10.clo 2025/01/22 v1.4n Standard LaTeX file (size option)
))
(./main.aux)
\openout1 = ` + '`main.aux' + String.raw`'.

 (./sections/intro.tex
! Undefined control sequence.
l.7 Some text with \undefinedThing
                                   in the middle.
The control sequence at the end of the top line
of your error message was never \def'ed.

) [1

{/texlive/texmf-var/fonts/map/pdftex/updmap/pdftex.map}] (./main.aux) )
Output written on main.pdf (1 page, 18842 bytes).
`;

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
export const FILE_LINE_ERROR = String.raw`This is pdfTeX, Version 3.141592653-2.6-1.40.29 (TeX Live 2026)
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
