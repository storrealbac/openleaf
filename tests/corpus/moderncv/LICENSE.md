# moderncv

## Source

The TeX Live 2026 tree this project uses (`infra/texlive/vendor/texmf-dist/`,
built from TeXlyre's `texlive-full` archive) has no `doc/`, `source/` or
`tlpkg/` folders, so `doc/latex/moderncv/examples/template.tex` and its
`picture.jpg` are not in it. `template.tex` here was written for this test
following the structure of the upstream template (`sans` option, classic
style, blue color, personal data with `\born`, `\address`, `\phone`,
`\email`, `\homepage`, `\social`, `\extrainfo`, `\photo`, `\quote`, then
sections with `\cventry`, `\cvitemwithcomment`, `\cvdoubleitem`, `\cvitem`,
`\cvlistitem`). Its content is new.

Engine: pdfLaTeX. moderncv 2.5.1 picks Font Awesome 5 icons under pdfTeX
(`moderncviconssymbols.sty`; academicons need XeTeX/LuaTeX and are skipped).
`fontawesome5` Type 1 fonts and the T1 (cm-super) text fonts it loads are in
the pruned tree and in the core `pdftex.map`.

Files:

- `template.tex`: written for the test.
- `picture.png`: a 120x150 color gradient generated for the test, standing in
  for the upstream `picture.jpg` (`\photo{picture}`).

## License

- `template.tex`, `picture.png`: CC0 1.0.
- Compiles against `tex/latex/moderncv/` (v2.5.1, 2026-01-31) from the tree,
  not copied here. Its header says: "This work may be distributed and/or
  modified under the conditions of the LaTeX Project Public License version
  1.3c".

## Changes

None to upstream files; nothing upstream is copied.
