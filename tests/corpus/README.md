# Template corpus

One folder per document, each holding the project files as a user would
upload them, plus `expect.json` (`engine`, `mainFile`, `minPages`,
`mustContain`, and `expectedFailure` for a known failure) and `LICENSE.md`
(source, license, version, changes).

The Playwright spec here imports each folder as a zip, compiles it, and checks
that the PDF has at least `minPages` pages and that `pdftotext` output contains
every `mustContain` string. It saves the engine's raw log next to each result
(`test-results/e2e/corpus-<folder>-corpus/<folder>.log`). A folder with
`expectedFailure` is run with `test.fail()`: it must keep failing, and the run
reports it the day it passes, so the reason can be removed. A folder with
`intermittentFailure` (a reason and regular expressions for the logs of the
known failure) passes when it compiles and is an expected failure when it
fails that known way; any other failure fails. Run with
`bun run selftest --full` (Playwright project `corpus`).

## Gallery templates (`template-<id>`)

The templates of the app's gallery live in `apps/web/templates/<id>/`, not
here: the spec turns each one into a corpus document named `template-<id>`,
built from that folder by `apps/web/scripts/templates.ts` (the same zip the
app serves at `/templates/<id>.zip`). Engine and main file come from the
template's `template.json`, and the PDF must have exactly its `pages`. The
strings each PDF must contain are in `templates.json` here, one entry per
template; a template without an entry fails. To write the gallery's card
images, see `tests/tools/template-previews.mjs`.

To look at one document by hand (PDF, log, screenshot), serve the build on
port 5201 and run `node tests/tools/compile-folder.mjs tests/corpus/<folder> <out-dir>`.

## Upstream samples (`upstream-*`)

Sample documents fetched from CTAN on 2026-11-29 and kept byte for byte, with
the images and `.bib` files they use. Some CTAN packages ship their samples
only inside a `.dtx`; those were generated with `tests/tools/docstrip.mjs`
(the options their `.ins` gives) and the `.dtx` is kept beside them. The
`-cls` variants bundle the class of the same release, as the upstream template
bundles do, to separate a version skew from a real fault.

| Folder | Engine | CTAN source | License | Status |
|---|---|---|---|---|
| `upstream-ieeetran-journal` | pdflatex | `macros/latex/contrib/IEEEtran/bare_jrnl.tex` (V1.4b) | LPPL 1.3 | passes |
| `upstream-acmart-sigconf` | xelatex | `macros/latex/contrib/acmart/samples/samples.dtx` (v2.22) | LPPL 1.3+ | expected failure: tree's acmart v2.16 lacks `\correspondingauthor` (compiled with LuaLaTeX until it was removed; its `minPages` and `mustContain` are to be confirmed on XeLaTeX by the first passing run) |
| `upstream-beamer-solution` | pdflatex | `macros/latex/contrib/beamer/doc/solutions/conference-talks/conference-ornate-20min.en.tex` (v3.78) | GPL 2 with template permission; FDL / LPPL 1.3c | passes |
| `upstream-beamer-example` | pdflatex | `macros/latex/contrib/beamer/doc/examples/a-conference-talk/beamerexample-conference-talk.tex` (v3.78) | LPPL / GPL | passes (a Latin-1 `.tex`, read as windows-1252) |
| `upstream-moderncv` | pdflatex | `macros/latex/contrib/moderncv/template.tex` (v2.6.1) | LPPL 1.3c | expected failure: tree's moderncv v2.5.1 lacks `\postscript` |
| `upstream-moderncv-cls` | pdflatex | the same, with the v2.6.1 class files | LPPL 1.3c | passes |
| `upstream-elsarticle` | pdflatex | `macros/latex/contrib/elsarticle/elsarticle-template-num.tex` (3.5) | LPPL 1.3+ | passes |
| `upstream-cleanthesis` | pdflatex | `macros/latex/contrib/cleanthesis/my-thesis.tex` and its files (0.4.0) | LPPL 1.3+ | passes (Biber's accent macros are decoded correctly since the adapter's UTF-8 fix) |
| `upstream-tufte-handout` | pdflatex | `macros/latex/contrib/tufte-latex/sample-handout.tex` (3.5.2) | Apache 2.0 | passes |
| `upstream-cjkutf8` | pdflatex | `language/chinese/CJK/cjk-4.8.5/examples/CJKutf8.tex` (4.8.5) | GPL 2+ | passes |
| `upstream-xecjk-example` | xelatex | `macros/xetex/latex/xecjk/xeCJK.dtx` (3.10.6), `ex-boundary-register` | LPPL 1.3c+ | expected failure: tree's xeCJK 3.9.1 lacks the option |
| `upstream-arabxetex` | xelatex | `macros/xetex/latex/arabxetex/examples/minimal.tex` (1.2.1) | LPPL 1.3c+ | expected failure: Arabic not extractable from the PDF |

`biber-latex-accents` is the reduced case of the Biber fault, written for the
test. It passes since that fix and stays as a regression test.

## Removed with LuaLaTeX

Openleaf compiles with pdfLaTeX and XeLaTeX only; a project that asks for
LuaLaTeX is compiled with XeLaTeX, with a note in the log
(`tests/e2e/151-lualatex-project-falls-back.spec.ts`). These documents were
compiled with LuaLaTeX and left the corpus on 2026-11-30:

| Folder | Was | Why it left |
|---|---|---|
| `upstream-fontspec-lualatex` | `macros/unicodetex/latex/fontspec/fontspec-example.tex` (2.9h), expected failure (no font family "Inconsolata") | an upstream sample for LuaLaTeX |
| `upstream-luaotfload-shaper` | `macros/luatex/generic/luaotfload/shaper-demo.tex`, passed (HarfBuzz, Urdu Nastaliq) | luaotfload runs only in LuaTeX |
| `upstream-acmart-sigconf-cls` | `upstream-acmart-sigconf` with `acmart.cls` v2.22 bundled, passed (it needed more than the engine's original 576 MiB heap) | its result on XeLaTeX is not known, and the corpus has no way to hold an expectation still to be confirmed |
| `lualatex-fontspec` | written for the test: fontspec, Libertinus by family name through luaotfload | a LuaLaTeX sample; XeLaTeX loading a font by family name is covered by `arabic` and `libs/compiler-busytex/test/fonts.test.ts` |

## Written for the test

| Folder | Engine | Source | License |
|---|---|---|---|
| `ieeetran-journal` | pdflatex | Written for the test after IEEEtran's `bare_jrnl.tex`; uses `IEEEtran.cls` V1.8b from the tree | CC0 1.0 (class: LPPL 1.3) |
| `acmart-sigconf` | pdflatex | Written for the test after acmart's `sample-sigconf.tex`; BibTeX with `ACM-Reference-Format.bst`; generated teaser PNG | CC0 1.0 (class: LPPL 1.3c) |
| `beamer-deck` | pdflatex | Written for the test after beamer's conference-talk solution template; Madrid theme | CC0 1.0 (class: LPPL 1.3c / GPL 2+) |
| `thesis-biber` | pdflatex | Assembled for the test: report class, `\input`/`\include` chapters, biblatex with Biber, own `.bib`, generated PNG | CC0 1.0 (biblatex: LPPL 1.3c) |
| `moderncv` | pdflatex | Written for the test after moderncv's `examples/template.tex`; generated photo PNG | CC0 1.0 (class: LPPL 1.3c) |
| `cjk-xecjk` | xelatex | Written for the test: xeCJK with the Fandol fonts from the tree | CC0 1.0 (xeCJK: LPPL 1.3c; Fandol: GPL + font exception) |
| `arabic` | xelatex | Written for the test: polyglossia + bidi, Amiri by family name | CC0 1.0 (Amiri: OFL 1.1) |

The TeX Live tree the app ships (`infra/texlive/vendor/texmf-dist/`, from
TeXlyre's `texlive-full` archive) has no `doc/`, `source/` or `tlpkg/`, so the
upstream sample documents are not in it; every document here was written or
assembled for the test, following the structure of the named upstream sample.
Classes, packages and fonts come from the tree and are not copied.
