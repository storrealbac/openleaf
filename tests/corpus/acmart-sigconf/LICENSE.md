# acmart-sigconf

## Source

The TeX Live 2026 tree this project uses (`infra/texlive/vendor/texmf-dist/`,
built from TeXlyre's `texlive-full` archive) has no `doc/`, `source/` or
`tlpkg/` folders, so the upstream samples (`doc/latex/acmart/samples/
sample-sigconf.tex`, `sample-base.bib`, `sampleteaser.pdf`) are not in it.
The files here were written for this test. `sample-sigconf.tex` follows the
structure of the upstream sample (rights information, conference block, two
authors with affiliations, abstract, CCS concepts, keywords, teaser figure,
`\received` dates, a booktabs table, math, acknowledgments, BibTeX
bibliography); its prose is new except for a few placeholder lines that are
the template's own conventional filler ("Do Not Use This Code ...", the
"Frequency of Special Characters" table, the bagels acknowledgment).

Files:

- `sample-sigconf.tex`: written for the test.
- `sample-base.bib`: two entries written for the test (bibliographic facts).
- `sampleteaser.png`: a 400x160 color gradient generated for the test with a
  small Python script (the upstream teaser is a PDF photo, not available).

Bibliography: BibTeX (natbib, `\bibliographystyle{ACM-Reference-Format}`,
`bibtex/bst/acmart/ACM-Reference-Format.bst` from the tree). Without a BibTeX
run the citations print as `[?]` and the reference list is empty; the
`mustContain` strings do not depend on BibTeX.

Fonts (pdfLaTeX path of `acmart.cls`): Linux Libertine Type 1 (`libertine`,
`type1=true`), Inconsolata (`zi4`), `newtxmath` with the `libertine` option.
All are in the pruned tree and in the core `pdftex.map`.

## License

- `sample-sigconf.tex`, `sample-base.bib`, `sampleteaser.png`: CC0 1.0.
- Compiles against `tex/latex/acmart/acmart.cls` (v2.16, 2025/08/27) from the
  tree, not copied here. Its header defers the copyright to `acmart.dtx`
  (not in the tree); the CTAN catalogue lists acmart under the LaTeX Project
  Public License 1.3c.

## Changes

None to upstream files; nothing upstream is copied.
