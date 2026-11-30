# Third-party notices: what the site shows and what is still missing

The Licenses page (`/licenses`, in four languages) shows every notice. Its data:

| Part | Where the list is | Where the texts come from |
|---|---|---|
| Openleaf itself (AGPL-3.0-only), its copyright line and the offer of source | `apps/web/app/features/spelling/components.ts` (copyright: `Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors`); the address from `VITE_SOURCE_REPOSITORY_URL`, default `https://github.com/storrealbac/openleaf` (`source-repository.ts`) | the repository's `LICENSE` |
| 98 npm packages of the build (107 counted, 9 of them with entries of their own) | `third-party.generated.json`, written by `node apps/web/scripts/notices.ts` from `bun.lock` and each package's `package.json` ([`notices-report.md`](notices-report.md)) | each package's licence and notice files in `node_modules`, read by Vite at build time (`third-party-texts.generated.ts`, `?raw` imports); for a package that ships none, the text listed in the script's `DOWNLOADED` (today `react-remove-scroll-bar`) |
| The TeX engine, what is compiled into it, Biber, TeX Live, the templates | `components.ts` | in [`licenses/`](licenses/): texts copied from this machine's `/usr/share/licenses` (Fedora 43, named in each entry) and texts downloaded on 2026-11-30 from each project's own repository (below); four from `libs/spell-hunspell/licenses/` (GPL-3.0, Emscripten, LLVM, musl); the engine's AGPL text from `node_modules/texlyre-busytex/LICENSE` |
| The spell check | `libs/spell-hunspell/src/licenses.ts` | `libs/spell-hunspell/licenses/` |
| MathJax and its New Computer Modern font (the visual mode's formulas) | `libs/math/src/licenses.ts` (`MATH_LICENSES`), shown with the editor since 2026-11-30 | `libs/math/licenses/` |
| The Emacs key bindings | `libs/editor/src/emacs-commands.ts` | the notice kept in that file |

Texts that differ only in copyright lines and spacing are shown once (`licensePage()` in
`licenses.ts`); each entry keeps its own copyright line.

TeX Live is described, not listed: one entry links to TeX Live's licensing pages and CTAN's licence
list. BusyTeX (the upstream of the engine build) has no licence file at all: its entry quotes the
"License" section of its README and links to it (below).

## Downloaded on 2026-11-30 (the owner's decision 4)

Text files only, from each project's own repository, each checked to be text and to be what its name
says (first lines read), recorded here and in the entry's note. `apps/web/test/spelling.test.ts`
checks each file's SHA-256 and that the page shows it as committed.

| Component | Stored at | URL | SHA-256 |
|---|---|---|---|
| musl libc (spell check engine, and TeX engine) | `libs/spell-hunspell/licenses/musl/COPYRIGHT` | https://git.musl-libc.org/cgit/musl/plain/COPYRIGHT?h=v1.2.5 (the release Emscripten carries; Emscripten 5.0.4's own copy, https://raw.githubusercontent.com/emscripten-core/emscripten/5.0.4/system/lib/libc/musl/COPYRIGHT, has the same hash and was not kept) | `f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af` |
| BusyTeX, TeXlyre build (the fork the engine is built from): its NOTICE | `infra/release/licenses/texlyre-busytex-build/NOTICE` | https://raw.githubusercontent.com/TeXlyre/texlyre-busytex-build/46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86/NOTICE | `984c51c84d462e27d93386f65a07c4e7177f18a1b2f9c8d8c4b2f343e89f0c56` |
| the same fork's LICENSE (AGPL-3.0) | not stored: byte for byte the `LICENSE` of the npm package `texlyre-busytex` 1.4.1, already shown | https://raw.githubusercontent.com/TeXlyre/texlyre-busytex-build/46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86/LICENSE | `8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef` |
| XeTeX | `infra/release/licenses/xetex/COPYING` | https://raw.githubusercontent.com/TeX-Live/texlive-source/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d/texk/web2c/xetexdir/COPYING | `5bf166af469a06c013cb1c5613cdb54007eecb37c145b3ea71bb08bf34b474ff` |
| TECkit | `infra/release/licenses/teckit/LICENSING.txt` (with the LGPL 2.1 text already in `licenses/lgpl-2.1/`) | https://raw.githubusercontent.com/TeX-Live/texlive-source/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d/libs/teckit/TECkit-src/license/LICENSING.txt | `a152c5165bcd7ef08f4a5911517de106cbc7b2a3fb448d07923dc84ca1711bf8` |
| zlib | `infra/release/licenses/zlib/LICENSE` | https://raw.githubusercontent.com/TeX-Live/texlive-source/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d/libs/zlib/zlib-src/LICENSE | `e32ff4e00d9d94930537635291da39e7e612703334bf6fde8c7f1686fe8a45a2` |
| zziplib (LGPL 2 or later, or MPL 1.1: both shown) | `infra/release/licenses/zziplib/COPYING.LIB` | https://raw.githubusercontent.com/TeX-Live/texlive-source/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d/libs/zziplib/zziplib-src/docs/COPYING.LIB | `94b03f1a60a7fd5007149530626a895a6ef5a8b9342abfd56860c5f3956f5d23` |
| | `infra/release/licenses/zziplib/COPYING.MPL` | https://raw.githubusercontent.com/TeX-Live/texlive-source/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d/libs/zziplib/zziplib-src/docs/COPYING.MPL | `c2aa7d58cebd24cb877bbf11d6b13a4bb7cd08b9d7db5d3037ca06c46bf4cfd8` |
| Biber (Artistic-2.0) | `infra/release/licenses/biber/LICENSE` | https://raw.githubusercontent.com/plk/biber/v2.23/LICENSE (unchanged since commit 7d55cb0, 2024-01-01) | `1da8132a33ae111b58f18063fa00c3c6fa5abb2ad46a39970a10446edd8c790e` |
| `react-remove-scroll-bar` 2.3.8 (MIT) | `infra/release/licenses/react-remove-scroll-bar/LICENSE` | https://raw.githubusercontent.com/theKashey/react-remove-scroll-bar/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE (the repository has no 2.3.8 tag; the file was added after 2.3.7 by this commit and is unchanged since) | `a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84` |

The TeX Live texts come from TeX-Live/texlive-source (the TeX Live team's Git mirror of its
Subversion repository), branch `tags/texlive-2026.0`, commit `f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d`:
the release the engine build names (TeX Live 2026.0 source).

Corrections made while reading them: TECkit is offered under the LGPL 2.1 or later **or the Common
Public License 0.5** or later (the first pass said CPL-1.0); "pplib and zziplib" are now two
entries, because only zziplib has a licence text.

## Missing: must be added before publishing

`checks.mjs` fails while any of these is missing, and the page lists them at the top.

| Component | What is missing | Why it was not downloaded |
|---|---|---|
| pplib (in LuaHBTeX and in XeTeX, which reads PDF images with it) | settled on 2026-11-30 | Its author's repository and TeX Live's copy (`libs/pplib/pplib-src`, v2.2) have no licence file and no licence statement. Debian's copyright file for texlive-bin (`https://metadata.ftp-master.debian.org/changelogs/main/t/texlive-bin/unstable_copyright`) records `libs/pplib/*` as GPL-2+, "Copyright (C) 2019-2023 Paweł Jackowski": the page lists it so, with the GPL-2 text, and says where the statement comes from. Also added that day, both linked into the engine and missing from the first pass: xpdf (pdfTeX; GPL v2 or v3, both texts) and libpaper (xdvipdfmx; GPL v2). |

Not missing, but with nothing to download:

- **BusyTeX (upstream, MIT).** https://github.com/busytex/busytex has no `LICENSE` file and names no
  copyright holder; GitHub reports no licence for it. Its README's "License" section is the whole
  grant: "MIT - applies only to the code and scripts in the repo, not to the published binaries".
  The entry quotes it and links to it (`notices: []`); the fork's NOTICE, shown with the TeXlyre
  build, says "Original BusyTeX work is MIT licensed".

## To confirm

- **What is compiled into the engine.** Read the Makefile of TeXlyre/texlyre-busytex-build at commit
  46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86 and add or remove entries (libpaper, xpdf, cairo or pixman).
- **Library texts from Fedora** (FreeType, HarfBuzz, ICU, graphite2, libpng, expat, fontconfig, Lua,
  Perl, GPL 2, LGPL 2.1, LGPL 3): the licences' texts from Fedora's versions. They can now be replaced
  by the copies in TeX Live's source at the commit above, the same way as the texts downloaded today.
- **Which Biber** the engine build carries (its LICENSE is the same since 2.20).
- **BibTeX, makeindex, Knuth's TeX**, and **Biber's Perl modules**: covered only by links today.

## When a dependency changes

```sh
node apps/web/scripts/notices.ts     # rewrites the two generated files and notices-report.md
```

Then read `notices-report.md`: a package without a licence file, or with a licence outside MIT, ISC,
BSD, Apache-2.0, 0BSD, CC0, Unlicense, MPL-2.0 and BlueOak-1.0.0, is listed under "Needs a look".
Packages with entries of their own (the spell check, MathJax, the Emacs bindings) are reviewed in
their own lists.
