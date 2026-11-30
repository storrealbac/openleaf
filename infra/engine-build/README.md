# infra/engine-build

> **Status: written, never run.** Nothing here has been built, tested or run on
> any machine (M5 plan, Task 5: "write-only"; the development computer froze on
> 2026-11-30 under parallel load). Every command below is a recipe for a separate
> build machine. Figures carry their source: **[read: …]** means read in that file
> or page, **[estimate]** means inferred by the writer and not measured.

> **2026-11-30, the owner's decision: no LuaTeX.** `build.sh` now builds the engine **without
> LuaHBTeX** (pdfTeX, XeTeX, xdvipdfmx, bibtex8, makeindex; formats `pdflatex.fmt`, `xelatex.fmt`),
> applying `patches/` to upstream's scripts. Run it on this computer with `RUN-LOCAL.md`. What comes
> out, where it goes and what the rest of the repository must change: section 3 below.
> **pplib stays**: XeTeX links it for PDF images (`licences.md`, first section).

What is here:

| File | What |
|---|---|
| `README.md` | the engine in use today, and the recipe to build it ourselves (this file) |
| `Dockerfile` | the build container (draft, never built) |
| `build.sh` | the recipe as one script, run inside that container (draft, never run) |
| `workflow.yml` | the same on a hosted build machine (GitHub Actions); kept here, **not** under `.github/`, so it never runs by accident |
| `options.md` | what a build of our own would allow, each with its gain, cost and risk |
| `decision.md` | for the owner: build our own or keep the stock engine |
| `licences.md` | licences of the engine without LuaTeX, and what left with LuaHBTeX |
| `patches/` | `0001`–`0004` and `series`: the changes to upstream's Makefile, `rebuild_fmt_wasm.js`, `web/busytex_pipeline.js`, `scripts/test_wasm.sh` (each with a header: what, why, evidence) |
| `RUN-LOCAL.md` | the exact Podman commands for this computer, with memory and CPU limits |
| `check-output.mjs` | checks the output without a browser (wasm validity, strings, pipeline, formats, sizes) |
| `install-output.sh` | copies the output where `infra/texlive` reads the engine |

---

## 1. The engine today

### What it is

One WebAssembly module, `busytex.wasm`, holding several TeX Live programs behind
one `main()` (a "busybox" multiplexer: `busytex.c`), plus Emscripten's JavaScript
glue `busytex.js`. Biber is a second, separate module (a Perl interpreter with
Biber in it).

| | Value | Source |
|---|---|---|
| Upstream project | **TeXlyre BusyTeX**, `github.com/TeXlyre/texlyre-busytex-build`, a fork of `github.com/busytex/busytex` | [read: `infra/texlive/scripts/lib.mjs`; upstream `NOTICE`] |
| Release used | `build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1`, named "Wasm assets (texlyre-busytex v1.4.X)" | [read: `infra/texlive/scripts/lib.mjs` `ENGINE_TAG`] |
| Built from | upstream commit `46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86` ("Bumped Biber version for compatibility", 2026-08-14), workflow `build-wasm`, run `31802832436`, attempt 1 | [read: GitHub API `repos/TeXlyre/texlyre-busytex-build/actions/runs/31802832436`] |
| JS wrapper (npm) | `texlyre-busytex` 1.4.1 | [read: `libs/compiler-busytex/package.json`] |
| TeX Live source | `TeX-Live/texlive-source`, archive of branch `tags/texlive-2026.0`, today at commit `f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d` ("texlive-2026.0 tag based on r78235", 2026-03-01; svn r78236) | [read: upstream `Makefile` `URL_texlive`; GitHub API for the branch] |
| TeX Live packages (formats, config) | `texlive2026.iso` from `mirror.ctan.org/systems/texlive/Images/`, installed with `install-tl` (schemes basic, recommended, extra) | [read: upstream `Makefile` `URL_texlive_full_iso`, `build/texlive-%.txt`] |
| Other C sources | expat 2.5.0; fontconfig 2.13.96 (archive re-hosted by TeXlyre, sha256 `dbabc038d41cfc3f14da1b173ae103ba7cc678efb17e091b9e801c6286b3f684`) | [read: `versions.txt` of the release; release `fontconfig-2.13.96` digest] |
| Emscripten | **5.0.4** | [read: `versions.txt` of the release; `build-wasm.yml` `EMSCRIPTEN_VERSION`] |
| Programs inside | `pdftex`/`pdflatex`, `luahbtex`/`luahblatex`, `xetex`/`xelatex`, `xdvipdfmx`, `bibtex8`, `makeindex`, `kpsewhich`, `kpsestat`, `kpseaccess`, `kpsereadlink` | [read: upstream `busytex.c`, `README.md`, `Makefile` link line] |
| Biber | separate module: Biber 2.22 on Perl 5.38.2, release `build_biber_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31801675700_21` (same commit), copied into the engine release | [read: release body "biber 2.22 on perl 5.38.2, wasm"; identical sha256 in both releases] |
| How we got it | downloaded once by `infra/texlive/scripts/fetch.mjs` from the release into `~/.cache/texwasm-spikes/`; nothing rebuilt | [read: `infra/texlive/README.md`] |

### Its files, sizes and checksums

SHA-256 values are GitHub's release-asset digests; the copies in
`~/.cache/texwasm-spikes/build_wasm_46ebb…_1/` hash to the same values [read:
`sha256sum` of the cached files, 2026-11-30].

| File | Raw bytes | Brotli on the wire | SHA-256 |
|---|---:|---:|---|
| `busytex.wasm` | 32,507,525 | 8.4 MB (q11) [read: `infra/texlive/SIZES.md`]; 10.0 MB at q9 [read: `spikes/engine-bench/RESULT.md` on `m0-spikes`] | `8d1988fc58cd1611c3cbd6bd986c3e607e5ff44f1d94252207ff7aae4cee72e0` |
| `busytex.js` | 271,047 | (in the 8.4 MB engine total) | `875b87795162cb26b15bd93cffa2e8739bcb900d623ab904029b39402508a1a4` |
| `busytex_pipeline.js` | 36,266 | | `4855e8fec24e8df952e1080d902791752bcdf283f4fae15811c371dd3ba3389e` |
| `busytex_worker.js` | 3,123 | | `80eca56a2eb015bdfbebff26e539dd793407b73b6c1cd351170e6fdb6e17c39a` |
| `busytex_biber.js` | 3,688 | | `e1a3ff55a120e392d3a7ef27f1bff1978c7a9d5978999296e39e1cfeac01d923` |
| `biber.wasm` | 9,644,474 | 2,187,134 [read: `SIZES.md`] | `6c2ddccf3b95e06b419d4aee5f88ef10ddec658ce760fabb34d7145371ff18c5` |
| `biber.data` | 21,079,910 | 9,361,817 | `9ea1357e6180477479b5edfe17538ba655ebebc03142a195d85fb1d47899df21` |
| `biber.js` | 1,069,103 | 197,665 | `f097b241ec1dfaff8c43b7c3e242a85c535d4a24b6252288da869d1a8b465c08` |
| `texlive-basic.data` (source of our core bundle's formats) | 92,785,062 | not served | `ccb35d98d77cbaf988e1481f8538709f72166196785cf6b8785eabe6c8fb2993` |

Inside `busytex.wasm` [read: its section headers, parsed with a short Python
script on 2026-11-30]: code section **7,573,470 B**, data section **24,894,339 B**,
no name or debug sections, one custom section `target_features`
(`atomics`, `bulk-memory`, `mutable-globals`, `sign-ext`, …). The data section
holds an ICU data table: its strings include 1,829 `.res` names, 177 `coll/` and
190 `.cnv` entries [read: `grep -c` on the file]. See `options.md`, option 2:
the same ICU data is shipped a second time as `/texlive/icudt78l.dat` in our core
bundle (21.95 MB raw, 7.09 MB Brotli) [read: `infra/texlive/SIZES.md`].

First visit today, pdfLaTeX: 25.4 MB Brotli of TeX assets, of which the engine is
8.4 MB and the core bundle 16.4 MB [read: `infra/texlive/SIZES.md`]; 27.7 MB with
the app [read: design, "M1 results"].

### The build options that decide what it is

All [read: upstream `Makefile` at `46ebb62`, unless said otherwise]:

| Option | Value | What it means for us |
|---|---|---|
| Optimisation | `-Oz` for every wasm object (`CFLAGS_OPT_wasm`) | smallest code, not the fastest |
| Link-time optimisation | none (no `-flto`) | |
| Memory | `-sINITIAL_MEMORY=67108864` (64 MiB), `-sMAXIMUM_MEMORY=603979776` (576 MiB), `-sALLOW_MEMORY_GROWTH=1`, `-sSTACK_SIZE=5242880` | the 576 MiB cap is what `libs/compiler-busytex/src/engine-patch.ts` raises to 2 GiB at load |
| Threads | none at link; fontconfig is compiled with `-pthread` (`CFLAGS_FONTCONFIG_wasm`), which is why `atomics` appears in `target_features`; the memory is **not shared** (flags byte 1) [read: `engine-patch.ts` checks it] | no `SharedArrayBuffer`, no cross-origin isolation headers; confirmed in Chromium and Firefox [read: `spikes/engine-bench/RESULT.md`] |
| Runtime | `-sEXIT_RUNTIME=0 -sINVOKE_RUN=0 -sMODULARIZE=1 -sEXPORT_NAME=busytex -sFORCE_FILESYSTEM=1 -sLZ4=1` | one instance stays warm; `busytex_pipeline.js` zeroes the heap and restores its first 64 MiB after each command |
| Assertions | `-sASSERTIONS=1` | runtime checks in the shipped glue (size and a little speed) |
| Undefined symbols | `-sERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--unresolved-symbols=ignore-all` | a missing symbol is not a link error; it traps at run time |
| Exports | `_main`, `_flush_streams`; runtime `callMain`, `FS`, `ENV`, `LZ4`, `PATH`, `HEAP*`, `FS_create*`, `FS_unlink` | `callMainWithRedirects` is added by `busytex_pipeline.js` |
| File lookups | `-Wl,--wrap=kpse_find_file` with `kpse_remote.c` and `--js-library kpse_remote.js`: when kpathsea finds nothing, a **synchronous XHR** asks `${TEXLIVE_REMOTE_ENDPOINT}/<format>/<name>`; one file per request | `libs/compiler-busytex/src/worker.ts` answers those XHRs from the index and tree (`LookupXhr`) |
| Virtual file system | Emscripten MEMFS; data packages made with `file_packager.py --lz4 --use-preload-cache` | our core bundle replaces those packages (`infra/texlive/scripts/build-core.mjs`) |
| Formats | built **by the wasm engine itself**, in Node, by `rebuild_fmt_wasm.js`: `pdftex -ini -etex -jobname=pdflatex -progname=pdflatex pdflatex.ini`, `xetex -ini -etex … xelatex.ini`, `luahbtex -ini -jobname=luahblatex … lualatex.ini` | **`-ini` and `\dump` work in the stock engine**; this matters for M5 Task 2 (see `options.md`, option 3). The pdfLaTeX format is made without `-translate-file=cp227.tcx`, which is why `worker.ts` passes it on every run |
| XeTeX patch | `scripts/patch_xetex_font_index.py` wires a font-name index (`font_index.cpp`, `busytex-fontindex.txt`) into XeTeX's fontconfig font manager | the only source patch applied to TeX Live itself [read: `Makefile` `source/texlive.patched`] |
| Configure | `--disable-all-pkgs --enable-static --disable-shared --enable-dump-share --without-system-*` (everything bundled), `--with-banner-add=_texlyre_busytexwasm` | |

Where upstream's documentation and scripts disagree, this recipe follows the
scripts:

- The README installs Emscripten with `emsdk install tot` (tip of tree); the CI
  workflow and `scripts/build-wasm.sh` pin **5.0.4**, and the release's
  `versions.txt` records 5.0.4. Trust 5.0.4.
- The README uses `MAKEFLAGS=-j8`; the CI uses `-j4`. Timings below are at `-j4`.
- The README builds the native tools (`make native`); the CI and
  `scripts/build-wasm.sh` download them from release
  `build_native_65ee595ef82aa3dd324db210cd0d2827cc0d426e_31380263152_1`.

---

## 2. The recipe

### Build machine

- x86_64 Linux with Docker or Podman. **Not the development computer.**
- 4 cores, 16 GB RAM: upstream's CI runs on GitHub's `ubuntu-24.04` runner at
  `-j4` [read: `build-wasm.yml`]; GitHub's standard runner for public
  repositories has 4 vCPUs and 16 GB RAM [read: GitHub docs, "GitHub-hosted
  runners", standard runners]. With 8 GB use `-j2` [estimate].
- Disk: **60 GB free** [estimate]. Upstream's job first deletes .NET, Android,
  GHC and Docker images to make room (4 min 18 s) [read: run `31802832436`, step
  "Free disk space"]; the ISO alone is "6+ GB" [read: `Makefile`], its extracted
  copy as much again, the three `install-tl` trees and the native plus wasm build
  trees come on top.
- Network: about 7 GB down (ISO, sources, container image of 848 MB) [estimate,
  from the sizes above].

### Pins

| What | Pin |
|---|---|
| Recipe (Makefile, patches, wrapper sources) | `TeXlyre/texlyre-busytex-build` at commit `46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86`, as `https://codeload.github.com/TeXlyre/texlyre-busytex-build/tar.gz/46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86` (archive SHA-256 not recorded: record it on the first fetch) |
| Container | `docker.io/emscripten/emsdk:5.0.4`, linux/amd64 digest `sha256:61aa4ca6e3dcdf0cfce9c3018767a0698bdc0f7ff72ca5982a0536c5caff93f7` (index digest `sha256:ef91f658e0104636cf40a702c99169273969cf04d939f4f08e5d0223965d5788`) [read: Docker Hub API, 2026-11-30]. Upstream's own local script uses this image (`scripts/build-wasm.sh`); its CI instead installs 5.0.4 with `mymindstorm/setup-emsdk@v13` on `ubuntu-24.04` |
| TeX Live source | `https://codeload.github.com/TeX-Live/texlive-source/tar.gz/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d`. Upstream downloads the **branch** archive `refs/heads/tags/texlive-2026.0`, which could move; we pin the commit it points to today |
| TeX Live ISO | `texlive2026.iso`, checked against CTAN's `texlive2026.iso.sha512` next to it. **It leaves `mirror.ctan.org` when TeX Live 2027 is released** (spring 2027 [estimate]); after that use `https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/` or keep our own copy. Upstream also publishes the ISO's file list as release asset `texmfrepo.txt` (sha256 `c836410202ccf8dfcc6571b9de2be5a6cdd34eae4bc88dc3599f0a57e618b564`) to compare against |
| expat | `https://github.com/libexpat/libexpat/releases/download/R_2_5_0/expat-2.5.0.tar.gz` (checksum not recorded upstream: record it) |
| fontconfig | `https://github.com/TeXlyre/texlyre-busytex-build/releases/download/fontconfig-2.13.96/fontconfig-2.13.96.tar.gz`, sha256 `dbabc038d41cfc3f14da1b173ae103ba7cc678efb17e091b9e801c6286b3f684` |
| Native build tools (`busytex`, `busytex.tar`, `tangle`, `ctangle`, `otangle`, `tangleboot`, `ctangleboot`, `tie`, `fixwrites`, `makecpool`, `splitup`, `web2c`) | release `build_native_65ee595ef82aa3dd324db210cd0d2827cc0d426e_31380263152_1`; SHA-256 of each in `build.sh`. Or build them: `alpine:3.21.7`, `make source/texlive.txt build/versions.txt && make native` [read: `build-native.yml`], 12 min 6 s on the CI runner [read: run `31380263152`] |
| Font assets | `pdftex.map` (sha256 `fa308280648c0cd8bb271b3526f176d975801f16fb7cb33fa2ebfa5414163252`) and `luaotfload-names.lua.gz` (sha256 `59da66975a7c04271d63f18e73796cee991d21378230b620864e6e904f093937`) from release `texlive-full-2026.1.0`. Which release run `31802832436` was given as input is **not recorded**; `texlive-full-2026.1.0` is the only one carrying these files, and its `pdftex.map` has the size (5,541,513 B) of the one in our core [read: `SIZES.md` 5.54 MB] |
| Biber | reuse release `build_biber_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31801675700_21` (checksums above), or rebuild: see step 10 |

### Steps

Times are from upstream's CI run `31802832436` on `ubuntu-24.04` at `-j4`
[read: GitHub API, job step timestamps], unless marked [estimate].

| # | Step | Command (inside the container; `build.sh` runs them in order) | Produces | Time | Disk |
|---|---|---|---|---|---|
| 1 | Build the container | `docker build -t openleaf-engine-build infra/engine-build` | image with Emscripten 5.0.4 and the host tools (`gperf p7zip-full icu-devtools libarchive-tools libnsl-dev dos2unix bubblewrap texlive-binaries fonts-dejavu-core`, `fonttools`) | 2–5 min [estimate; CI's apt step took 24 s, emsdk setup 40 s] | 0.9 GB image [read: Docker Hub size] |
| 2 | Fetch the recipe | download the pinned archive into `/work/src`, check, unpack, apply `patches/` (in `series` order, `patch -p1`, once: a stamp holds the series' SHA-256, pristine copies allow re-applying) | upstream's Makefile and scripts, without LuaHBTeX | < 1 min | 10 MB |
| 3 | Native tools | download the 13 files of the native release into `build/native/…`, check each SHA-256, then `make URLRELEASE=… download-native` (it skips files already there) | host `tangle`, `web2c` and friends that turn TeX's WEB sources into C | 5 s (CI) | 55 MB |
| 4 | TeX Live sources | `make source/texlive.txt build/versions.txt` (with `URL_texlive` overridden to the pinned commit), which also runs `scripts/patch_xetex_font_index.py` | `source/texlive` (patched), `source/expat`, `source/fontconfig`, `build/versions.txt` | 17 s | 1 GB [estimate] |
| 5 | ISO | download `texlive2026.iso` into `source/`, check SHA-512, `make source/texmfrepo.txt` | the TeX Live package repository extracted | 1 min 54 s (CI, download and extract) | 12–14 GB [estimate] |
| 6 | Install TeX Live trees | `make build/texlive-$t.txt` for each tree of `TREES` (default `basic recommended`; upstream also `extra`) | three `install-tl` trees with native formats, hyphenation, `language.dat`; Lua formats removed | 4 min 1 s | 6–8 GB [estimate] |
| 7 | Font assets | put the two pinned files in `build/fontassets/`, `make install-font-assets`; then delete `source/texmfrepo` and the ISO, as upstream's CI does here. Note: `wasm-postbuild-hyphenation-fmt` (step 9) looks for `ruhyphen` and `ukrhyph` archives in `source/texmfrepo` and silently skips them when absent (`ls … 2>/dev/null`), so in the CI build that made our engine they were most likely skipped; deleting here reproduces that, keeping the folder would change the formats | `pdftex.map`, luaotfload name database and `luaotfload.conf` in each tree; 12–14 GB freed | 1 s + 2 s | — |
| 8 | Engine | `MAKEFLAGS=-j4 make wasm` | `build/wasm/busytex.js`, `build/wasm/busytex.wasm` (no LuaHBTeX, Lua, MPlib, zziplib); also the wasm-built formats `pdflatex.fmt`, `xelatex.fmt` for the basic tree (`rebuild_fmt_wasm.js`) | **40 min 38 s** with LuaTeX; less without [estimate] | 15–20 GB [estimate] |
| 9 | Data packages | `make build/wasm/texlive-$t.js` for each tree, `make dist-wasm`, then `make TREES=… wasm-postbuild-hyphenation-fmt` | `texlive-*.{js,data}` with formats rebuilt by the wasm engine (extra hyphenation added) | 9 s + 1 min 51 s | 1 GB |
| 10 | Biber | reuse the pinned release (default), or in a second container: `ubuntu-24.04` + `apt-get install build-essential curl xz-utils autoconf automake libtool pkg-config biber`, Emscripten 5.0.4, `AR=emar make wasm-biber` [read: `build-biber-wasm.yml`] | `biber.{js,wasm,data}` | 9 min 18 s for the build step, 14 min the job [read: run `31801675700`] | 3 GB [estimate] |
| 11 | Upstream's smoke test | `make smoke-wasm` (patch 0004: no LuaLaTeX cases) | pdfLaTeX, XeLaTeX, XeLaTeX+fontspec and XeLaTeX remote-font checks pass | 31 s | — |
| 12 | Collect and check | copy to `/work/out` (with `formats/`), record which LuaTeX archives exist (none expected) and where `ppdoc_load` is defined and used, the wasm section sizes, the applet list, `SHA256SUMS`, then `check-output.mjs` | `/work/out` | 2–3 min | — |

Total: about **55 minutes** wall time for the engine job on the CI runner
(13:01:21 to 13:56:33) [read], plus 14 minutes for Biber if rebuilt [read].
Peak memory: under 16 GB at `-j4`, since it ran on that runner [read: the
runner size]; the final `wasm-ld` link of the whole multiplexer is the largest
single process, 3–6 GB [estimate].

### Checking the result against the engine in use

On the build machine (none of it on the development computer):

1. **Same program.** `busytex.js` with no arguments prints the applet list; it must be the list above. `pdftex --version`, `xetex --version` must print the same versions as today's engine, and `luahbtex` must be gone (`check-output.mjs` checks the list compiled into the binary) (the pipeline records them as `applet_versions` at start-up).
2. **Same entry points.** `busytex.js` must contain, once each, the two strings `libs/compiler-busytex/src/engine-patch.ts` replaces (`KPSE_REMOTE.pathFor`, and `getHeapMax` returning 603979776), and `busytex.wasm` one non-shared memory with a 576 MiB maximum. If they are missing the adapter refuses the engine (that is its purpose). A build that changes them on purpose (`options.md`, options 7 and 8) must come with the matching change to `engine-patch.ts`.
3. **Same bytes, if lucky.** Compare SHA-256 with the table above. A different hash is expected (paths, timestamps, the ISO and tree date) and is not a failure; compare the section sizes instead (code 7,573,470 B, data 24,894,339 B): without LuaTeX both shrink, the code by roughly a quarter [estimate]; `check-output.mjs` prints both.
4. **Our assets.** Put the new files in the cache folder under a new tag (`~/.cache/texwasm-spikes/<new tag>/`), point `ENGINE_TAG` in `infra/texlive/scripts/lib.mjs` at it on a branch, run `pnpm --filter @infra/texlive prepare-assets` then `pnpm --filter @infra/texlive check`: the three cases left once the LuaLaTeX ones are removed (pdfLaTeX, XeLaTeX hello world; XeLaTeX with Libertinus by family name) must pass, and first-visit bytes must not grow.
5. **The corpus.** `pnpm --filter @lib/compiler-busytex test`, then `pnpm selftest --full`, alone on an idle machine (plan, "Global Constraints"): every corpus document and template compiles to the same page count and text as with the stock engine; the five expected upstream failures stay the five expected failures; the captured logs and default prefetch lists are regenerated (`libs/compiler-busytex` scripts `capture-logs`, `default-prefetch`).
6. **Speed.** Task 1's performance layer, before and after; keep the new engine only if no figure is worse by more than the spread of its runs.

Steps 4 to 6 run the engine and the test suites, so they belong on a machine
where that is safe, one at a time.

---

## 3. The build without LuaTeX (owner's decision, 2026-11-30)

### What the patches remove, and the evidence

All upstream references are to `TeXlyre/texlyre-busytex-build` at `46ebb62` (`Makefile` line
numbers before patching) and `TeX-Live/texlive-source` at `f26cc5e`.

| Patch | Removes |
|---|---|
| `0001-makefile-drop-luahbtex.patch` | `-DBUSYTEX_LUATEX` (so `busytex.c` has no `luahbtex`/`luahblatex` applet: its code is already behind `#ifdef BUSYTEX_LUATEX`, lines 33–35, 104–107, 139–146, so `busytex.c` needs no patch); `$(OBJ_LUAHBTEX)` from the link (line 376); `zziplib` and `lua53` from `OBJ_DEPS` (line 86) and from `texlivedependencies` (lines 583, 591); `busytex_libluahbtex.a` from `busytexapplets` (line 612). Adds `TREES` for `install-font-assets` and `wasm-postbuild-hyphenation-fmt` |
| `0002-rebuild-fmt-drop-luahblatex.patch` | the `luahbtex/luahblatex.fmt` entry of `rebuild_fmt_wasm.js` (lines 80, 85–88), which would otherwise call a missing applet and stop the build |
| `0003-pipeline-drop-lua-drivers.patch` | from `web/busytex_pipeline.js`: `fmt.luahbtex`/`fmt.luatex` (211–212), their verbose flags, the drivers `luahbtex_bibtex8`/`luatex_bibtex8` (251, 603–606, 614–615), the `luahbtex` module factory (421) |
| `0004-smoke-test-drop-lua-cases.patch` | the four LuaLaTeX cases of `scripts/test_wasm.sh` (89, 91, 94–99, 105–110) |

Which library goes and which stays, checked against TeX Live's own link lines:

| Library | Linked into | Evidence | Here |
|---|---|---|---|
| Lua 5.3 (`libtexlua53`) | LuaTeX only | `texk/web2c/luatexdir/am/libluatex.am:10` `LUA_LIBS = $(LUA53_LIBS)`, used only by `luatex_LDADD`/`luahbtex_LDADD` (`luatexdir/am/luatex.am:106,109`); `web2c.ac:39–42` lists `lua53` for the Lua engines only | **gone** |
| zziplib | LuaTeX only | `luatexdir/am/luatex.am:98,102` (`$(ZZIPLIB_LIBS)` in `luatex_postldadd`/`luahbtex_postldadd`); `web2c.ac:39–42`; not in `pdftex.am:12`, `xetex.am:35–44`, `dvipdfm-x/Makefile.am:168` | **gone** |
| MPlib (`libmplibcore`, `libmputil`), libff, `libunilib`, `libluamisc`, `libluasocket`, `libluaffi`, `libluaharfbuzz(subset)`, `libluahbtexspecific`, `luatexdir/*.o` | LuaTeX only | `luatexdir/am/luatex.am:97–110`; upstream `OBJ_LUAHBTEX` (Makefile:77) | **gone** |
| GMP, MPFR | standalone `mpost` only, never LuaTeX | `mplibdir/am/mplib.am:24`; not in upstream's link line | were never in the engine |
| **pplib** | **XeTeX** and LuaTeX | `xetexdir/am/xetex.am:33,42,54`; `xetexdir/pdfimage.cpp:44,60,151`; `web2c.ac:47`; `xetexdir/ChangeLog` 2020-04-26 | **stays** (`licences.md`) |
| HarfBuzz, graphite2, TECkit, ICU, FreeType, fontconfig, expat | XeTeX | `xetex.am:24–43,63–64`; `web2c/configure.ac:288` "XeTeX, but not LuaTeX, needs icu and graphite" | stay |
| libpng, zlib | pdfTeX, XeTeX, xdvipdfmx | `pdftex.am:12`, `xetex.am:40,43`, `dvipdfm-x/Makefile.am:168` | stay |
| xpdf | pdfTeX | `pdftex.am:12` | stays |
| libpaper | xdvipdfmx | `dvipdfm-x/Makefile.am:168`, `dvipdfm-x/configure.ac:57` | stays |
| libmd5, web2c `lib/lib.a`, kpathsea | all engines | `OBJ_PDFTEX`, `OBJ_XETEX` (Makefile:79–80) | stay |

Configure flags: none changed. Upstream passes `--disable-all-pkgs`, which already makes every
web2c engine `enable_<prog>=no` (`m4/kpse-setup.m4:29,166`); every library directory is still
*configured* (`_KPSE_RECURSE`, `m4/kpse-setup.m4:300–307`: "assume all directories present will be
configured, but only make if the package is enabled") and the Makefile *makes* each library by
name. Removing the names (patch 0001) is what stops lua53 and zziplib from being compiled;
`--disable-luatex …` would add nothing.

Kept on purpose (one change at a time): `-Oz`, `ASSERTIONS=1`, the 576 MiB memory cap, the ICU
data in the module, the four kpse tools, the install profiles with `collection-luatex` (the
*native* busytex builds the trees and their Lua formats are deleted, `Makefile:540–544`),
`install-font-assets` still copying the luaotfload database. Nothing from `options.md` was free
and riskless enough to add: dropping the kpse tools (option 1) stays a separate change.

### After the build: what comes out and where it goes

`infra/texlive` reads the engine only from the cache folder named by `ENGINE_TAG`
(`infra/texlive/scripts/lib.mjs:16,30`; `fetch.mjs` downloads into it, `build-manifest.mjs` links
`vendor/site/engine/` and `vendor/site/biber/` to it, `build-core.mjs` cuts `vendor/site/core/` out of
`texlive-basic.*`). Nothing is loaded from the npm package `texlyre-busytex`.
`install-output.sh <out> [--tag T] [--force]` fills `~/.cache/texwasm-spikes/<T>/` (default
`T = openleaf-noluatex-<sha12 of busytex.wasm>`), refuses to overwrite without `--force`, prints size
and SHA-256 of each file, and refuses a `busytex.wasm` that still holds LuaTeX strings.

| Output (`/work/out`) | Replaces (in the cache folder of the tag) | Served as |
|---|---|---|
| `busytex.wasm` | `busytex.wasm` of `build_wasm_46ebb62…_1` | `vendor/site/engine/busytex.wasm` |
| `busytex.js` | `busytex.js` | `vendor/site/engine/busytex.js` (patched at load by `engine-patch.ts`; both anchors kept) |
| `busytex_pipeline.js` (patch 0003) | `busytex_pipeline.js` | `vendor/site/engine/busytex_pipeline.js` |
| `busytex_worker.js`, `busytex_biber.js` | same names (unchanged upstream files) | `vendor/site/engine/` |
| `biber.{js,wasm,data}` | same (the same release, same SHA-256) | `vendor/site/biber/` |
| `texlive-basic.{js,data}` (formats `pdflatex.fmt`, `xelatex.fmt`; no `luahblatex.fmt`) | same | not served: `build-core.mjs` cuts `vendor/site/core/core.{js,data}` from it |
| `formats/pdflatex.fmt`, `formats/xelatex.fmt` | — (copies for inspection; the same bytes are in `texlive-basic.data`) | inside `core.data` |
| `versions.txt`, `build-info.txt`, `SHA256SUMS` | `versions.txt` | not served (the record) |

### What the rest of the repository must change (for the agent that switches the app)

Not done here. Line numbers as of `m4-parity` (2026-11-30). Product decision to take first, and
recorded here as a recommendation: **existing projects whose settings say `lualatex`** (Yjs
documents, imported zips with `% !TEX program = lualatex`, `$pdf_mode = 4`, `\directlua`,
`luacode`) cannot compile any more. Recommended: read a stored `lualatex` as `xelatex` (closest:
Unicode and OpenType through fontspec) and tell the user once; documents that call Lua
(`\directlua`, `luacode`) then fail with TeX's own "Undefined control sequence", which the log
panel already shows.

**Switch the engine (`infra/texlive`)**
- `scripts/lib.mjs:16` `ENGINE_TAG` → the tag `install-output.sh` printed. `:14–15` comment.
- `scripts/build-core.mjs:35` remove the `luahblatex.fmt` entry (else "not in texlive-basic").
  `:50–53` remove the luaotfload font-name database (LuaTeX-only). `:39` `/texlive/texmfcnf.lua`
  is read only by Lua-based lookup: remove after checking pdfTeX/XeTeX never open it. `:54–55`
  keep the `tex/generic/config/` prefix (language.dat, language.def), fix the comment
  ("LuaLaTeX loads patterns…"); `language.dat.lua` inside it is LuaTeX-only and tiny.
- `scripts/check.mjs:9–10,37,39` drop the two LuaLaTeX cases. `check/page.html:10` drop
  `lualatex: 'luahbtex_bibtex8'` (patch 0003 refuses that driver). `check/worker.js:37` drop the
  `lualatex` search order (`:29–30,43` format 50/51 suffixes may stay: kpathsea formats, harmless).
- `README.md:52` "three formats" → two; `:59` drop "the luaotfload font-name database"; `:76–84`
  check cases: three left. `SIZES.md:16,18` LuaLaTeX rows, `:46` `luahblatex.fmt` row, `:49`
  luaotfload row: remove, then re-measure everything with `check` (engine and core shrink).
- `scripts/prune.mjs:34` reason text names LuaTeX (cosmetic). Optional, separate change: prune
  `tex/luatex/`, `tex/lualatex/` from the served tree after checking the corpus never fetches them.

**Adapter (`libs/compiler-busytex`)**
- `src/worker.ts:61` `fmt: { pdftex; xetex }` (no `luahbtex`); `:297` `ENGINES` without
  `lualatex`; `:475–478` remove the `lualatex` case (or make it a clear `RunFailure` if the type
  still allows it).
- `src/protocol.ts:19` `'pdflatex' | 'xelatex'`. `src/tree-client.ts:20` `TexEngine` without
  `lualatex`, `:26` its search order; `:15–16,32` format 50/51 entries can stay.
- `src/engine-patch.ts:1–16` comments: patch 1 was for LuaTeX's font naming but stays (worker's
  extension aliases and `tree-client.ts:84` depend on the `<format>/<name>` layout); patch 2's
  reason was LuaLaTeX/acmart: keep the 2 GiB ceiling (harmless) or drop it with its test, owner's
  call. The anchors are unchanged in the new `busytex.js` (`check-output.mjs` checks).
- `src/default-prefetch.json:23–85` the `lualatex` list goes; regenerate with `default-prefetch`
  (`scripts/default-prefetch.gen.ts:15,19`), `version` (`:2`) changes with the manifest.
- `scripts/capture-logs.gen.ts:13`, `scripts/capture-synctex.gen.ts:15`: `ENGINES` without lualatex.
- Tests: `test/memory.test.ts` (whole file: LuaLaTeX 640 MiB; delete, or rewrite on XeLaTeX if
  the 2 GiB ceiling stays); `test/fonts.test.ts:3,33–35,49`; `test/default-prefetch.test.ts:4,24,29`;
  `test/draft.test.ts:13,108`; `test/errors.test.ts:14`; `test/synctex-real.test.ts:13`;
  `test/support.ts:53` (comment). `package.json:20` `texlyre-busytex` stays only for its LICENSE
  shown on the Licenses page (`components.ts:83`); nothing imports it.

**Domain and application (`packages/`)**
- `domain/src/types.ts:1` `EngineKind = 'pdflatex' | 'xelatex'` (this drives most of the rest).
- `domain/src/detect.ts:8–9,76` (luacode/`\directlua` → see the recommendation above), `:83–88`
  `latexmkrcFor('lualatex')`, `:101` `$pdf_mode = 4` → xelatex or "unsupported";
  `domain/src/compile-plan.ts:72`.
- `application/src/use-cases/compile-loop.ts:39`; `application/src/testing/fake-compiler.ts:7`;
  `application/src/testing/contracts/compiler.ts:64`; contracts using `engine: 'lualatex'` as a
  sample value: `project-document.ts:228`, `project-document-history.ts:337`,
  `project-document-versions.ts:182,264,274` (use `xelatex`).
- `application/src/use-cases/spelling.ts:53` keeps the words (spell-check vocabulary, not engines).
- Domain tests and data: `detect.test.ts:48–49,60,64,81–85,111–113`; `import-plan.test.ts:85`;
  `compile-plan.test.ts:179`; `log-parser.real.test.ts:9` and `log-fixtures.real.test-data.ts:39–54`
  (the `lualatex/*` logs); `synctex.test.ts:6`, `synctex.real.test-data.ts:14`,
  `synctex.positions.test-data.ts:33,68`, `synctex-inputs.test.ts:10`,
  `synctex-inputs.real.test-data.ts:15`, `synctex-inputs.positions.test-data.ts:21`;
  `application/.../import-export.test.ts:143–145`; `compile-tools.test.ts:26`.
  `log-fixtures.test-data.ts:188` (a hand-written LuaHBTeX log) may stay: the parser should still
  read such logs. Comments naming LuaTeX in `synctex.ts:24,33,167`, `pdf-pages.test.ts:27` are
  history, no change needed.
- `libs/collab-yjs/src/document.ts:131` `ENGINES` (decides how a stored `lualatex` is read: the
  migration above); `libs/collab-yjs/test/document.test.ts:29,42`.

**App and UI (`apps/web`, `libs/ui`, `libs/i18n`)**
- `apps/web/app/features/workspace/Workspace.tsx:86,500`; `CommandPalette.tsx:12`;
  `templates/catalog.ts:33`; `apps/web/scripts/templates.ts:26` (all 11 templates are pdflatex, none
  to move); `visual/insert-latex.ts:18` comment.
- `libs/ui/src/components/select.stories.tsx:11`.
- `libs/i18n/locales/{en,es,de,fr}/common.json:50` `engines.lualatex` and
  `same-as-english.json:6`; `{en,es,de,fr}/landing.json:49` "pdfLaTeX, XeLaTeX and LuaLaTeX";
  `{en,es,de,fr}/editor.json:20` engine hint naming LuaLaTeX.
- `apps/web/app/features/spelling/third-party.generated.json:2101` is texlyre-busytex's npm
  description: generated, leave it.

**Licences (`apps/web/app/features/spelling/components.ts`, `infra/release`)** — `licences.md` has the evidence
- Leave the page: `lua` (`:242–253`), `zziplib` (`:266–280`), `gmp-mpfr` (`:281–295`, never in the
  engine). Delete `infra/release/licenses/lua/mit.txt`, `infra/release/licenses/zziplib/*`,
  `infra/release/licenses/lgpl-3.0/COPYING.LESSERv3` (used only by `gmp-mpfr`); `apps/web/test/spelling.test.ts:265–266`;
  `infra/release/notices.md:35–36,45–46`.
- **Stays, text changes**: `pplib` (`:254–265`): `what` → "PDF reading library used by XeTeX for
  PDF images"; still `notices: null`, still missing (`spelling.test.ts:351–352` stays true;
  `notices.md:54` "pplib (in LuaHBTeX)" → "in XeTeX").
- Stay unchanged in substance: `xetex`, `teckit`, `freetype`, `harfbuzz`, `icu`, `graphite2`,
  `libpng`, `zlib`, `expat`, `fontconfig`, `emscripten-engine`, `musl-engine`, `libcxx-engine`,
  `biber`, `perl`, `texlive`.
- Edit: header comment `:24–29` (the list is now confirmed against the Makefile; LuaHBTeX gone);
  `:52` `IN_ENGINE` ("not confirmed against the engine build's Makefile" → confirmed);
  `:53` `BUILD` and `busytex-texlyre` `:73–86` (now "built by Openleaf from texlyre-busytex-build
  46ebb62 with infra/engine-build/patches"; `what` without LuaHBTeX); `texlive-programs` `:105`
  "pdfTeX, LuaHBTeX, dvipdfmx and xdvipdfmx" → "pdfTeX, xdvipdfmx, bibtex8 (GPL-2.0-or-later)" plus
  kpathsea.
- Add (linked today and tomorrow, missing from the page): **xpdf** (pdfTeX; GPL-2.0-only OR
  GPL-3.0-only; texts `libs/xpdf/xpdf-src/COPYING`, `COPYING3`), **libpaper** (xdvipdfmx; GPL-2.0;
  `libs/libpaper/libpaper-src/COPYING`); optionally SyncTeX (MIT), makeindex's notice, libmd5.
  Settles `infra/release/notices.md:66–67` ("add or remove entries (libpaper, xpdf, cairo or
  pixman)": cairo and pixman are not linked).
- `infra/release/README.md:408` (pplib example stays valid), `:475` checklist "a LuaLaTeX
  document" → remove; `infra/release/limits.md:51` "5 / 10 / 61" → pdfLaTeX / XeLaTeX only.

**Tests and corpus (`tests/`)**
- Corpus entries on LuaLaTeX: `tests/corpus/lualatex-fontspec`, `upstream-fontspec-lualatex`,
  `upstream-luaotfload-shaper`, `upstream-acmart-sigconf`, `upstream-acmart-sigconf-cls` (their
  `expect.json` say `lualatex`): move to `xelatex` where the document allows (fontspec,
  acmart) and re-baseline, delete where it cannot (`luaotfload-shaper` is a LuaTeX/HarfBuzz demo);
  `tests/corpus/README.md:45–46,57–58,74`.
- `tests/corpus/corpus.spec.ts:15,41`; `tests/tools/compile-folder.mjs:24`;
  `tests/tools/template-previews.mjs:30`.
- Corpus sources that merely mention LuaTeX (`xeCJK.dtx`, `acmart.dtx`, `moderncv*.sty`, …) are
  third-party text: no change.

### What is most likely to fail first, and how it shows

1. **Step 2, a patch does not apply** — "patch … does not apply to the recipe at 46ebb62": the
   archive is not the commit the patches were written against (they were checked against the
   files at that commit by a script that applies the hunks; GNU patch itself was not run).
2. **Step 8, out of memory** — `oom_kill` > 0 in `build-info.txt`, "Killed"/`Error 137` in
   `logs/08-wasm.log`. Use RUN-LOCAL.md setting B and `FROM_STEP=8`.
3. **Step 8, a symbol the LuaTeX objects used to provide** — the link itself cannot fail on it
   (`--unresolved-symbols=ignore-all`), so it shows in step 8's format dump or step 11 as
   `Aborted(missing function: <name>)` / `RuntimeError: unreachable`, or in `check-output.mjs` as
   "NEW imports". Fix: add the archive that defines it (probably `lib/lib.a` or `libmd5.a` order) to
   `OBJ_PDFTEX`/`OBJ_XETEX`, not LuaTeX back.
4. **Step 8, `make wasm` asks for a LuaTeX target anyway** — `No rule to make target …/lua53/…`
   or `…libzzip.a`: some prerequisite still names them (e.g. a rule not covered by patch 0001);
   the error names the rule.
5. **Step 9, format dump** — `Format file … was not created` with the format's log (patch 0002
   prints it): a pdfTeX/XeTeX run that crashed, usually item 3.
6. **Step 11, fontspec case** — only when `TREES` lacks `recommended`.
7. **Upstream drift** — the ISO leaving `mirror.ctan.org` (README.md, pins); the emsdk image tag is
   pinned by digest, the apt packages are not.
