# ieeetran-journal

## Source

The TeX Live 2026 tree this project uses (`infra/texlive/vendor/texmf-dist/`,
built from TeXlyre's `texlive-full` archive) has no `doc/`, `source/` or
`tlpkg/` folders, so the upstream sample `doc/latex/IEEEtran/bare_jrnl.tex`
is not in it. `bare_jrnl.tex` here was written for this test. It follows the
structure of the upstream sample (journal option, `\IEEEPARstart`, abstract,
`IEEEkeywords`, sections, a table, an equation, appendices, a manual
`thebibliography`, biographies) but its text is new.

Files:

- `bare_jrnl.tex`: written for the test.

## License

- `bare_jrnl.tex`: CC0 1.0 (public domain dedication).
- It compiles against `tex/latex/ieeetran/IEEEtran.cls` (V1.8b, 2015/08/26)
  from the tree, which is not copied here. Its header says: "This work is
  distributed under the LaTeX Project Public License (LPPL) version 1.3".

## Changes

None to upstream files; nothing upstream is copied.
