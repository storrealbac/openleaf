# upstream-acmart-sigconf-cls

The same `sigconf` sample as `upstream-acmart-sigconf`, with the acmart class and
BibTeX style of the same release in the project, as ACM's own template bundles
do (the samples' `Makefile` copies `acmart.cls` and `ACM-Reference-Format.bst`
next to the sample before compiling).

## Source

- CTAN paths: `macros/latex/contrib/acmart/` (`acmart.dtx`, `acmart.ins`,
  `ACM-Reference-Format.bst`) and `macros/latex/contrib/acmart/samples/`
  (`samples.dtx`, `samples.ins`, `sample-base.bib`, `sampleteaser.pdf`,
  `sample-franklin.png`)
- Package: acmart v2.22, 2026-11-24.
- Fetched 2026-11-29 from a CTAN mirror.

Generated with `tests/tools/docstrip.mjs` (a reimplementation of docstrip's
default behaviour, see `upstream-acmart-sigconf/LICENSE.md`):

    node tests/tools/docstrip.mjs acmart.dtx class acmart.cls
    node tests/tools/docstrip.mjs samples.dtx all,proceedings,sigconf sigconf.tex

with the options `acmart.ins` and `samples.ins` give.

Files:

- `acmart.dtx`, `acmart.ins`, `ACM-Reference-Format.bst`, `samples.dtx`,
  `samples.ins`, `sample-base.bib`, `sampleteaser.pdf`, `sample-franklin.png`:
  copied unchanged.
- `acmart.cls`, `sigconf.tex`: generated as above, not edited.

## License

LaTeX Project Public License 1.3 or later (header of `acmart.dtx`, quoted in
`upstream-acmart-sigconf/LICENSE.md`). The generated files may be distributed
with their sources, which are included.

## Changes

None to upstream files.
