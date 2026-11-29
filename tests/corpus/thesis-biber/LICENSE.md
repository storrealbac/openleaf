# thesis-biber

## Source

Assembled for this test. TeX Live has no ready-made multi-file biblatex
thesis sample, and the tree this project uses (`infra/texlive/vendor/
texmf-dist/`, built from TeXlyre's `texlive-full` archive) has no `doc/`
folder at all, so biblatex's `doc/latex/biblatex/examples/*.tex` are not in
it. The tree does ship `bibtex/bib/biblatex/biblatex/biblatex-examples.bib`,
but this project brings its own `references.bib` instead, as a user's
upload would.

Files:

- `main.tex`: report class, `\input{chapters/abstract}`,
  `\include{chapters/introduction}`, `\include{chapters/background}`,
  `biblatex` with `backend=biber,style=authoryear`, `\printbibliography`.
- `chapters/abstract.tex`, `chapters/introduction.tex`,
  `chapters/background.tex`: chapter files.
- `references.bib`: four entries (bibliographic facts for real books and
  the Biber manual), written for the test.
- `figure.png`: a 300x200 color gradient generated for the test.

Pages: about 6 (title, abstract, contents, two chapters, bibliography).
`minPages` is 5.

`mustContain` "Bringhurst" appears only when Biber has run: the name is not
in the prose, and without a `.bbl` the citations print as bold keys
(`bring:style`) and the bibliography is empty.

## License

- All files in this folder: CC0 1.0.
- Compiles against biblatex 3.21 (`tex/latex/biblatex/`, header: "LaTeX
  Project Public License (LPPL), version 1.3c") and `lmodern`, `babel`,
  `csquotes`, `graphicx` from the tree, none copied here.

## Changes

None to upstream files; nothing upstream is copied.
