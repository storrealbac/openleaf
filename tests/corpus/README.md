# Template corpus

One folder per document, each holding the project files as a user would
upload them, plus `expect.json` (`engine`, `mainFile`, `minPages`,
`mustContain`) and `LICENSE.md` (source, license, changes).

The Playwright spec here imports each folder as a zip, compiles it, and checks
that the PDF has at least `minPages` pages and that `pdftotext` output contains
every `mustContain` string. Run with `pnpm selftest --full` (Playwright
project `corpus`).

| Folder | Engine | Source | License |
|---|---|---|---|
| `ieeetran-journal` | pdflatex | Written for the test after IEEEtran's `bare_jrnl.tex`; uses `IEEEtran.cls` V1.8b from the tree | CC0 1.0 (class: LPPL 1.3) |
| `acmart-sigconf` | pdflatex | Written for the test after acmart's `sample-sigconf.tex`; BibTeX with `ACM-Reference-Format.bst`; generated teaser PNG | CC0 1.0 (class: LPPL 1.3c) |
| `beamer-deck` | pdflatex | Written for the test after beamer's conference-talk solution template; Madrid theme | CC0 1.0 (class: LPPL 1.3c / GPL 2+) |
| `thesis-biber` | pdflatex | Assembled for the test: report class, `\input`/`\include` chapters, biblatex with Biber, own `.bib`, generated PNG | CC0 1.0 (biblatex: LPPL 1.3c) |
| `moderncv` | pdflatex | Written for the test after moderncv's `examples/template.tex`; generated photo PNG | CC0 1.0 (class: LPPL 1.3c) |
| `cjk-xecjk` | xelatex | Written for the test: xeCJK with the Fandol fonts from the tree | CC0 1.0 (xeCJK: LPPL 1.3c; Fandol: GPL + font exception) |
| `arabic` | xelatex | Written for the test: polyglossia + bidi, Amiri by family name | CC0 1.0 (Amiri: OFL 1.1) |
| `lualatex-fontspec` | lualatex | Written for the test: fontspec, Libertinus by family name | CC0 1.0 (Libertinus: OFL 1.1) |

The TeX Live tree the app ships (`infra/texlive/vendor/texmf-dist/`, from
TeXlyre's `texlive-full` archive) has no `doc/`, `source/` or `tlpkg/`, so the
upstream sample documents are not in it; every document here was written or
assembled for the test, following the structure of the named upstream sample.
Classes, packages and fonts come from the tree and are not copied.
