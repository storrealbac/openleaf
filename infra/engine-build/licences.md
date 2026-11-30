# Licences of the engine without LuaTeX, and the notices it ships

> Written, never built. Not legal advice. **[read: …]** = read in that file at the pinned
> commit (texlive-source `f26cc5e`, texlyre-busytex-build `46ebb62`), on 2026-11-30;
> **[known]** = the component's well-known licence, its text not re-read for this version;
> **[to verify]** = not sure.

The app is AGPL-3.0-only. This page covers what is **compiled into `busytex.wasm`** built by
`build.sh` with `patches/` (no LuaHBTeX), the JavaScript shipped with it, the data package, and
Biber (unchanged). What is in the binary comes from the link line of the patched Makefile
(`build/%/busytex.js`: `OBJ_XETEX OBJ_PDFTEX OBJ_BIBTEX OBJ_DVIPDF OBJ_DEPS OBJ_MAKEINDEX
OBJ_KPATHSEA`, Makefile:79–86 and 376 upstream) and from what each TeX Live program's `am` file
links [read].

## The finding that matters: pplib stays

**pplib is not LuaTeX-only.** XeTeX has read PDF images with pplib since TeX Live 2020:

- `texk/web2c/xetexdir/am/xetex.am:33` `xetex_cppflags += $(PPLIB_INCLUDES)`, `:42`
  `xetex_ldadd += $(PPLIB_LIBS)`, `:54` `xetex_dependencies += $(PPLIB_DEPEND)` [read];
- `texk/web2c/xetexdir/pdfimage.cpp:44` `#include "ppapi.h"`, `:60` and `:151`
  `ppdoc_load(filename)` (page count and boxes of an included PDF, used by `\XeTeXpdffile`, which
  graphicx's `xetex.def` calls for every PDF image) [read];
- `texk/web2c/xetexdir/ChangeLog`, 2020-04-26 (Akira Kakuto): "pdfimage.cpp: use pplib instead of
  poppler", and "am/xetex.am: use pplib instead of poppler" [read];
- `texk/web2c/ac/web2c.ac:47`: `[[xetex], [yes], [yes], [XeTeX], [pplib libpng freetype2 teckit harfbuzz]]` [read].

pdfTeX does not use pplib (`pdftexdir/am/pdftex.am:12`: `$(LIBPNG_LIBS) $(ZLIB_LIBS) $(XPDF_LIBS)
libmd5.a`; web2c.ac:38 `[xpdf libpng zlib]`) and neither does xdvipdfmx (`texk/dvipdfm-x/Makefile.am:168`:
`$(KPATHSEA_LIBS) $(LIBPNG_LIBS) $(ZLIB_LIBS) $(LIBPAPER_LIBS)`; it has its own PDF reader) [read].

So this build keeps `libs/pplib/libpplib.a` in the link (patch 0001 says so), and **the licence
question that led to "no LuaTeX" is not solved by it.** pplib's state [read 2026-11-30]: TeX Live's
copy (`libs/pplib/pplib-src/README.md`: "pplib - PDF disassembling library for LuaTeX … Author:
Paweł Jackowski") has no licence file and no licence statement in its headers (`src/ppapi.h`);
`libs/README:65` names its upstream as `https://github.com/contextgarden/pplib`, for which GitHub's
API reports `"license": null`, and whose top level holds no licence file (`.gitattributes`,
`CMakeLists.txt`, `README.md`, `azure-pipelines.yml`, `doc`, `src`, `zlib`).

Options for the owner (none taken here; each is a separate change):

1. **Ask** Paweł Jackowski or the LuaTeX/ConTeXt team for pplib's licence (the LuaTeX manual and
   TeX Live treat it as free software; nothing in writing was found). Cheapest if answered.
2. **XeLaTeX without PDF images**: build XeTeX with a stub `pdfimage.cpp` that returns "cannot read
   PDF" (drop pplib from the link). `\includegraphics{x.pdf}` would then fail on XeLaTeX only; PNG
   and JPEG still work (`XeTeX_pic.c` reads them itself). A regression users would notice.
3. **Replace pplib in `pdfimage.cpp`** with another reader already in the binary: xpdf (in for
   pdfTeX, GPL-2.0 or GPL-3.0) or xdvipdfmx's own parser. A real porting job (page count, the five
   page boxes, `/Rotate`), then the corpus.
4. **pdfLaTeX only**: drop XeTeX too. Removes pplib and ICU, HarfBuzz, graphite2, TECkit, fontconfig,
   expat, FreeType (pdfTeX does not need them); upstream already has `make wasm-pdftex`.
   Removes a product feature.

## What is in `busytex.wasm` now

### Programs (TeX Live 2026.0, `texlive-source` `f26cc5e`)

| Part | Licence | Text from |
|---|---|---|
| pdfTeX | GPL-2.0-or-later [known] | GPL-2.0 text (Fedora copy in `infra/release/licenses/gpl-2.0/`; TeX Live has the same text in e.g. `texk/dvipdfm-x/COPYING` [read]) |
| XeTeX | MIT (X11-style) | `texk/web2c/xetexdir/COPYING`, already downloaded with its SHA-256 [read: `infra/release/notices.md`] |
| xdvipdfmx (dvipdfm-x) | GPL-2.0-or-later | `texk/dvipdfm-x/COPYING` is the GPL v2 [read: first lines] |
| bibtex8 (bibtex-x) | GPL-2.0-or-later | `texk/bibtex-x/COPYING` is the GPL v2 [read: first lines] |
| makeindex (makeindexk) | its own permissive "MakeIndex Distribution Notice" (Chen & Harrison, Olivetti, UC Regents) | `texk/makeindexk/COPYING` [read] |
| kpathsea and kpsewhich, kpsestat, kpseaccess, kpsereadlink | LGPL-2.1-or-later | `texk/kpathsea/COPYING.LESSERv2` [read: first lines] |
| web2c's `lib/lib.a`, Knuth's TeX and the WEB change files | Knuth's terms and web2c's permissive notices [known] | the files themselves; TeX Live's `LICENSE.TL` |
| SyncTeX | MIT | header of `texk/web2c/synctexdir/synctex.c` (Jérôme Laurens) [read] |
| libmd5 (L. Peter Deutsch / Aladdin) | Zlib-style permissive | header of `texk/web2c/libmd5/md5.c` [read] |

### Libraries (`OBJ_DEPS` after patch 0001)

| Library | Used by | Licence | Text from |
|---|---|---|---|
| HarfBuzz | XeTeX | MIT ("Old MIT") [known] | Fedora copy today; `libs/harfbuzz/harfbuzz-src/COPYING` at `f26cc5e` [to verify path] |
| graphite2 | XeTeX | LGPL-2.1-or-later, or MPL-2.0, or GPL-2.0-or-later [known] | `libs/graphite2/graphite2-src/COPYING` [read: exists] |
| TECkit | XeTeX | LGPL-2.1-or-later or CPL-0.5-or-later | already downloaded (`infra/release/notices.md`) |
| ICU 78 (code, and the data in the module and in `icudt78l.dat`) | XeTeX | Unicode-3.0 [known] | Fedora copy today; ICU's `LICENSE` in `libs/icu` [to verify path] |
| FreeType 2.14.1 | XeTeX | FTL or GPL-2.0 (choice) [known] | Fedora copy today |
| fontconfig 2.13.96 | XeTeX | MIT-style [known] | Fedora copy today; the archive's `COPYING` |
| expat 2.5.0 | fontconfig | MIT [known] | Fedora copy today; the archive's `COPYING` |
| libpng 1.6.55 | pdfTeX, XeTeX, xdvipdfmx | libpng-2.0 [known] | Fedora copy today |
| zlib 1.3.2 | all | Zlib | already downloaded |
| **pplib 2.05 (libs/README:65)** | **XeTeX** (PDF images) | **not stated anywhere** | **none exists** (above) |
| xpdf 4.06 (modified for pdfTeX) | pdfTeX (PDF images) | GPL-2.0-only or GPL-3.0-only, the user's choice; "NOT … any later version" | `libs/xpdf/xpdf-src/README:30-43`, `COPYING` (GPL v2), `COPYING3` (GPL v3) [read] |
| libpaper 1.1.29 | xdvipdfmx | GPL-2.0 [read: `libs/libpaper/libpaper-src/COPYING` is the GPL v2; "or later" not checked] | that file |
| kpathsea | all | LGPL-2.1-or-later | above |

xpdf and libpaper were in the stock engine too, and are **missing from the Licenses page today**
(`components.ts` has no entry for either; `infra/release/notices.md` "To confirm" asked exactly
this). The Makefile settles it: both are linked; cairo and pixman are not (no `libcairo`/`libpixman`
in `OBJ_DEPS`).

### Emscripten's runtime (unchanged)

Emscripten's JS glue and C runtime (MIT or NCSA), musl (MIT), libc++/libc++abi/compiler-rt
(Apache-2.0 WITH LLVM-exception), dlmalloc (CC0). Texts already on the page.

## What left the binary with LuaHBTeX

Each is linked only through `$(OBJ_LUAHBTEX)` or the `lua53`/`zziplib` entries of `OBJ_DEPS`
(Makefile:77, 86 upstream), which patch 0001 removes; TeX Live links them only into the Lua
engines [read: `texk/web2c/luatexdir/am/luatex.am:97–110`, `web2c.ac:39–42`].

| Component | Licence | On the Licenses page today |
|---|---|---|
| LuaHBTeX (luatex, luahbtex objects) | GPL-2.0-or-later | named in the `texlive-programs` entry's text |
| Lua 5.3 (`libtexlua53`) | MIT | entry `lua` |
| zziplib (`libzzip`, LuaTeX's `zip` module) | LGPL-2.0-or-later or MPL-1.1 | entry `zziplib` |
| MPlib (`libmplibcore`, `libmputil`, `lmplib`) | LGPL-3.0-or-later [known] | no entry |
| luaharfbuzz (`libluaharfbuzz`, `libluaharfbuzzsubset`) | MIT [known] | no entry |
| libff (FontForge parts, luafontloader) and `libunilib` | BSD-3-Clause [to verify] | no entry |
| luasocket, luaffi, LPeg, luafilesystem, slnunicode and other `libluamisc` parts | MIT [known] | no entry |

**GMP and MPFR were never in the engine**: TeX Live links them only into the standalone `mpost`
(`mplibdir/am/mplib.am:24`, through `libmplibextramath`), not into LuaTeX's `libmplibcore`, and
upstream's link line names neither [read]. The `gmp-mpfr` entry is wrong today and goes either way.

HarfBuzz, libpng, zlib and kpathsea were shared with LuaHBTeX and stay for XeTeX/pdfTeX.

## Data and scripts shipped with the engine

| Part | Licence |
|---|---|
| `busytex_pipeline.js`, `busytex_worker.js`, `busytex_biber.js`, `kpse_remote.{c,js}`, `font_index.cpp`, `busytex.c`, the Makefile and scripts | AGPL-3.0 (texlyre-busytex-build; NOTICE: original BusyTeX work MIT) [read: upstream `LICENSE`, `NOTICE`] |
| **Our patches** (`patches/0001`–`0004`) | modify AGPL-3.0 files: they are corresponding source of the served engine, published with the app's source (this folder) |
| Formats `pdflatex.fmt`, `xelatex.fmt` | generated from the LaTeX kernel (LPPL-1.3c), babel, hyphenation patterns [known]; `luahblatex.fmt` is gone |
| `pdftex.map` (generated) | derived data |
| `luaotfload-names.lua.gz`, `language.dat.lua` | LuaTeX-only data still packed in `texlive-basic.data` by upstream's `install-font-assets` (unchanged); the core bundle should stop taking them (README.md, "After the build") |
| Biber, Perl, CPAN modules, libxml2 | unchanged (same pinned release, same SHA-256) |

## Anything with an unstated licence?

**One: pplib**, still linked, for XeTeX. Nothing else in the list above lacks a licence. Weaker
points, each with a licence but a text not yet taken from the exact version: HarfBuzz, ICU,
FreeType, libpng, fontconfig, expat (Fedora texts today, `notices.md` "To confirm"), libpaper
("or later" not checked), libff [to verify, but it leaves].
