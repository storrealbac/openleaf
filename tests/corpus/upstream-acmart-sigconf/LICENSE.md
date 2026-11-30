# upstream-acmart-sigconf

ACM's `sigconf` sample as a user gets it from CTAN today, compiled against the
`acmart.cls` in the app's TeX Live tree (v2.16, 2025/08/27). Its companion
`upstream-acmart-sigconf-cls` (the same sample with the matching class bundled)
was compiled with LuaLaTeX and left the corpus when Openleaf stopped offering it.

## Source

- CTAN path: `macros/latex/contrib/acmart/samples/` (`samples.dtx`, `samples.ins`,
  `sample-base.bib`, `sampleteaser.pdf`, `sample-franklin.png`)
- Package: acmart v2.22, 2026-11-24 (CTAN catalogue: 2.22, 2026-11-25).
- Fetched 2026-11-29 from a CTAN mirror.

CTAN ships the samples only as `samples.dtx`; `samples.ins` generates them with
docstrip. `sigconf.tex` here is that generated file:

    node tests/tools/docstrip.mjs samples.dtx all,proceedings,sigconf sigconf.tex

(the options are the ones `samples.ins` gives for `sigconf.tex`). No TeX is
installed on the machine that built the corpus, so `tests/tools/docstrip.mjs`
reimplements docstrip's default behaviour; its output differs from docstrip's
only in comment lines of the header, if at all.

Files:

- `samples.dtx`, `samples.ins`, `sample-base.bib`, `sampleteaser.pdf`,
  `sample-franklin.png`: copied unchanged.
- `sigconf.tex`: generated from `samples.dtx` as above, not edited.

## Engine

XeLaTeX. The samples' `Makefile` sets `ENGINE = lualatex`, and the published
`sigconf.pdf` was produced by luahbtex; Openleaf no longer offers LuaLaTeX, and
acmart also supports XeLaTeX. BibTeX with `ACM-Reference-Format.bst`.

## License

LaTeX Project Public License 1.3 or later. From `acmart.dtx`:

> Copyright 2016-2026, Association for Computing Machinery
> This work may be distributed and/or modified under the conditions of the
> LaTeX Project Public License, either version 1.3 of this license or (at
> your option) any later version.

The CTAN catalogue lists acmart as LPPL 1.3. The generated `sigconf.tex`
carries docstrip's notice: it "may be distributed as long as the original source
files, as listed above, are part of the same distribution", which is why
`samples.dtx` and `samples.ins` are here too.

## Changes

None to upstream files.
