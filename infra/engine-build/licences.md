# Licences of the engine's parts, and the notices a build would ship

> Written, never run. Not legal advice: a summary for the owner, to be checked
> against each component's own licence file before a release. **[read: …]** =
> read in that source; **[known]** = the component's well-known licence, not
> re-read for this exact version; **[to verify]** = the writer is not sure.

The app is AGPL-3.0-only (`libs/compiler-busytex/package.json`). Every part below
is compatible with distributing it beside an AGPL app; what each needs is its
notice, and for the copyleft parts, the corresponding source.

## The wrapper and the build scripts

| Part | Licence | Source |
|---|---|---|
| `texlyre-busytex-build` (Makefile, `busytex.c`, `kpse_remote.{c,js}`, `font_index.cpp`, `rebuild_fmt_wasm.js`, `web/busytex_pipeline.js`, the XeTeX font-index patch, the Biber build) | AGPL-3.0 (GitHub reports `AGPL-3.0`; the repository does not say "only" or "or later") [to verify]; Copyright (c) 2026 Fares Abawi | [read: upstream `LICENSE`, `NOTICE`, `README.md` at `46ebb62`] |
| BusyTeX, which it is based on (`github.com/busytex/busytex`) | MIT | [read: upstream `NOTICE`: "Original BusyTeX work is MIT licensed"] |
| `texlyre-busytex` npm package 1.4.1 (the JS API) | AGPL-3.0-or-later | [read: `spikes/engine-bench/RESULT.md` on `m0-spikes`] |

A build of our own modifies the AGPL scripts, so the modified scripts are
"corresponding source" of the engine we serve: publish them with the app (this
folder plus any patch file is enough) [read: AGPL-3.0 §6 and §13, in upstream's
`LICENSE`].

## TeX Live programs inside `busytex.wasm`

| Part | Licence | Status |
|---|---|---|
| pdfTeX | GPL-2.0-or-later | [known] |
| XeTeX | MIT (X11-style) | [read: `texk/web2c/xetexdir/COPYING` exists in `texlive-source` at `f26cc5e`; contents not read] [to verify] |
| LuaHBTeX / LuaTeX | GPL-2.0-or-later | [known] |
| MPlib (linked into LuaHBTeX) | LGPL-3.0-or-later | [known] [to verify] |
| Knuth's TeX, web2c, tangle and the WEB sources | Knuth's terms (free use; changed versions may not be called TeX) and web2c's own permissive notices | [known] |
| kpathsea | LGPL-2.1-or-later | [known] |
| xdvipdfmx (dvipdfm-x) | GPL-2.0-or-later | [known] |
| bibtex8 (bibtex-x) | GPL-2.0-or-later | [read: `texk/bibtex-x/COPYING` exists; contents not read] [to verify] |
| makeindex (makeindexk) | its own permissive licence | [read: `texk/makeindexk/COPYING` exists; contents not read] [to verify] |
| SyncTeX parser/writer | MIT | [known] |

## Libraries linked into `busytex.wasm`

From `OBJ_DEPS` and the LuaHBTeX objects of upstream's `Makefile` [read]:

| Library | Licence |
|---|---|
| HarfBuzz | MIT ("Old MIT") [known] |
| graphite2 | LGPL-2.1-or-later, or MPL-2.0, or GPL-2.0-or-later (choice) [known] |
| TECkit | LGPL-2.1-or-later or CPL-1.0 (choice) [known] [to verify] |
| ICU 78 (code and the data shipped as `icudt78l.dat`) | Unicode-3.0 (ICU licence) [known] |
| FreeType | FreeType Licence (FTL) or GPL-2.0 (choice) [known] |
| fontconfig 2.13.96 | MIT-style (fontconfig's own) [known] |
| expat 2.5.0 | MIT [known] |
| libpng | libpng-2.0 [known] |
| zlib | Zlib [known] |
| zziplib | LGPL-2.0-or-later or MPL-1.1 (choice) [known] |
| libpaper | GPL-2.0 [to verify] |
| pplib | MIT [known] [to verify] |
| xpdf (parts used by pdfTeX) | GPL-2.0 or GPL-3.0 [known] |
| Lua 5.3 | MIT [known] |
| luasocket, luaffi, luamisc parts | MIT [known] [to verify for luamisc] |
| libff (FontForge parts used by LuaTeX) | BSD-3-Clause [to verify] |
| md5 (L. Peter Deutsch) | Zlib-style [known] |

## Emscripten's runtime and system libraries

Linked into every Emscripten output [known; see `LICENSE` in the emscripten repository]:

| Part | Licence |
|---|---|
| Emscripten's JS runtime and its own C code (`busytex.js` glue) | MIT or University of Illinois/NCSA (choice) |
| musl libc (Emscripten's libc) | MIT |
| libc++, libc++abi, compiler-rt (LLVM) | Apache-2.0 WITH LLVM-exception |
| dlmalloc (Emscripten's default malloc) | CC0 / public domain |

The Apache-2.0 parts require their notice to be passed on; the LLVM exception
waives that for binaries compiled with them, but shipping the notice costs
nothing.

## Biber (`biber.{js,wasm,data}`)

[read: upstream `biber/README.md`, `biber/modules.txt`, `biber/fetch_sources.sh`]

| Part | Licence |
|---|---|
| Perl 5.38.2 | Artistic-1.0-Perl or GPL-1.0-or-later (choice) [known] |
| emperl5 (WebPerl's Emscripten port, branch `emperl_v5.30.0`) | same as Perl [known] [to verify] |
| Biber 2.22 | Artistic-2.0 [known] |
| CPAN modules in `modules.txt` (Class::XSAccessor, Clone, DateTime, …, Text::BibTeX 0.89, Unicode::LineBreak 2019.001, XML::LibXML 2.0134) and the pure-Perl tree copied from Ubuntu's `biber` package | mostly "same terms as Perl itself"; each module's own `LICENSE`/POD governs [to verify per module] |
| btparse (inside Text::BibTeX) | same as Perl [to verify] |
| sombok (inside Unicode::LineBreak) | Artistic or GPL (same as Perl) [to verify] |
| libxml2 2.9.14 | MIT [known] |

## Data shipped with the engine

| Part | Licence |
|---|---|
| Formats (`pdflatex.fmt`, `xelatex.fmt`, `luahblatex.fmt`) | generated from the LaTeX kernel (LPPL-1.3c), babel and hyphenation patterns (each its own, mostly LPPL or MIT-like) [known] |
| TeX Live tree served from R2 | per package; TeX Live's own summary: all of it is free software by the Debian Free Software Guidelines [known: `tug.org/texlive/copying.html`] |
| `pdftex.map`, `luaotfload-names.lua.gz` (generated) | derived data; the fonts themselves keep their licences (OFL, LPPL, GUST, …) |

## What a build of our own would ship as notices

1. A `THIRD-PARTY-NOTICES` text served next to the engine (for example
   `engine/NOTICES.txt` beside `busytex.wasm` in the R2 tree) with: the AGPL
   notice and copyright of TeXlyre-BusyTeX, the MIT notice of BusyTeX, the GPL
   and LGPL notices of the TeX Live programs and libraries above with the full
   texts of GPL-2.0, GPL-3.0, LGPL-2.1, LGPL-3.0, the FreeType, ICU (Unicode-3.0),
   libpng, zlib, MIT and BSD texts, Emscripten's MIT/NCSA and LLVM's Apache-2.0
   with exception, and for Biber the Perl, Artistic and libxml2 texts.
2. A written offer, or better a link, to the corresponding source: the exact
   commits of `texlive-source`, `texlyre-busytex-build` and our changes, the
   ISO's name and checksum, and the CPAN dist versions; `build-info.txt` from
   `build.sh` records most of this per build.
3. An entry for the engine on the app's licences page
   (`apps/web/app/routes/licenses.tsx`, which today lists the spell-check
   dictionaries) pointing to the notices file.

None of this is new to building our own: serving TeXlyre's binaries already
requires items 1 and 3, and item 2 can point to TeXlyre's repository and release.
Only our own changes add our own source to the offer.
