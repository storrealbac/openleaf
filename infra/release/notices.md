# Third-party notices: what the site shows and what is still missing

The Licenses page (`/licenses`, in four languages) shows every notice. Its data:

| Part | Where the list is | Where the texts come from |
|---|---|---|
| Openleaf itself (AGPL-3.0-only) and the offer of source | `apps/web/app/features/spelling/components.ts`; the address from `VITE_SOURCE_REPOSITORY_URL` (`source-repository.ts`) | the repository's `LICENSE` |
| 82 npm packages of the build (89 counted, 7 of them with entries of their own) | `third-party.generated.json`, written by `node apps/web/scripts/notices.ts` from `pnpm-lock.yaml` and each package's `package.json`: runtime `dependencies` of `apps/web` and of every workspace package it reaches, followed through their own dependencies; no `devDependencies`; build tools and prerender-only packages left out, each with its reason ([`notices-report.md`](notices-report.md)) | each package's licence and notice files in `node_modules`, read by Vite at build time (`third-party-texts.generated.ts`, `?raw` imports): no copy committed |
| The TeX engine, what is compiled into it, Biber, TeX Live, the templates | `components.ts` | texts that no npm package ships were copied from this machine's `/usr/share/licenses` into [`licenses/`](licenses/) (Fedora 43 packages, each named in its entry); two come from `libs/spell-hunspell/licenses/` (GPL-3.0, Emscripten, LLVM); the engine's AGPL text from `node_modules/texlyre-busytex/LICENSE` |
| The spell check and the Emacs key bindings | as before: `libs/spell-hunspell/src/licenses.ts`, `libs/editor/src/emacs-commands.ts` | as before |

Texts that differ only in copyright lines and spacing are shown once (`licensePage()` in
`licenses.ts`): with the build of 2026-11-30, 62 npm packages share one MIT text, 7 another MIT
wording, 3 a third; the app's AGPL text is the same as `codemirror-lang-latex`'s and
`texlyre-busytex`'s; the LGPL 2.1 and GPL 3 texts are shared between the engine's and the spell
check's entries. Each entry keeps its own copyright line.

TeX Live is described, not listed: one entry says that each of its roughly 4,000 packages has its own
free licence stated in the package, and links to TeX Live's licensing pages
(https://tug.org/texlive/copying.html, LICENSE.TL, LICENSE.CTAN) and CTAN's licence list. The
pruned tree that the site serves has no `doc/` folders, so most packages' licence files are not in
it; the links are the reference.

Not shipped, so not listed: PDF.js's CMaps, standard fonts and WebAssembly image decoders (the
viewer sets no `cMapUrl`, `standardFontDataUrl` or `wasmUrl`); web fonts (the interface uses the
system's fonts: no `@font-face` anywhere); a favicon (none in `apps/web/public`). Icons are
`lucide-react` (ISC), an npm package of the list.

## Missing: must be added before publishing

`checks.mjs` fails while any of these is missing, and the page lists them at the top.

| Component | Licence | What is missing | Where to take it from (not fetched: no network) |
|---|---|---|---|
| musl libc (spell check engine, and TeX engine) | MIT | its `COPYRIGHT` text | musl's source, or Emscripten's `system/lib/libc/musl/COPYRIGHT` |
| BusyTeX (the original build) | MIT | its `LICENSE` with its copyright line | https://github.com/busytex/busytex |
| XeTeX | MIT (X11 style) | its notice | TeX Live source, `texk/web2c/xetexdir/COPYING` |
| TECkit | LGPL-2.1-or-later OR CPL-1.0 | its notice | TeX Live source, `libs/teckit/` |
| zlib | Zlib | its notice (only zlib-ng's text is on this machine, another project) | TeX Live source, `libs/zlib/`, or zlib.net |
| pplib and zziplib | MIT; LGPL-2.0-or-later OR MPL-1.1 | their notices | TeX Live source, `libs/pplib/`, `libs/zziplib/` |
| Biber | Artistic-2.0 | the Artistic License 2.0 text and its copyright line | https://github.com/plk/biber |
| `react-remove-scroll-bar` 2.3.8 | MIT | the package ships no licence file | its repository (theKashey/react-remove-scroll-bar) |

## To confirm

- **What is compiled into the engine.** `components.ts` lists what TeX Live's build of pdfTeX, XeTeX and
  LuaHBTeX needs, plus what the engine build's `versions.txt` names (TeX Live 2026.0 source, expat
  2.5.0, fontconfig 2.13.96, Emscripten 5.0.4). Read the Makefile of TeXlyre/texlyre-busytex-build at
  commit 46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86 and add or remove entries (for example libpaper,
  xpdf in pdfTeX, cairo or pixman for MetaPost).
- **Library texts from Fedora.** They are the licences' texts from Fedora's version of each library
  (named in each note), not from the version in the engine, so their copyright lines can differ.
  Replace them with the texts from TeX Live's source when it is at hand.
- **BibTeX, makeindex, Knuth's TeX.** Short permissive notices in the TeX Live source; covered today
  only by the link to TeX Live's licensing page.
- **Biber's Perl modules.** `biber.data` packs many CPAN modules, mostly under the Perl licence; they
  are not listed one by one.
- **The app's copyright line** ("The Openleaf contributors"): the owner's call (README, question 3).

## When a dependency changes

```sh
node apps/web/scripts/notices.ts     # rewrites the two generated files and notices-report.md
```

Then read `notices-report.md`: a package without a licence file, or with a licence outside MIT, ISC,
BSD, Apache-2.0, 0BSD, CC0, Unlicense, MPL-2.0 (and BlueOak-1.0.0) and the spell check's recorded
ones, is listed under "Needs a look". The two AGPL packages are recorded as looked at and accepted.
