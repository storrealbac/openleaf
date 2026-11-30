# What a build of our own would allow

> **Written, never run.** No figure on this page was measured by building
> anything. **[read: …]** = read in that file or page; **[estimate]** = the
> writer's inference, to be measured on a build machine before anyone relies on it.

Today's baseline, for reference: first visit on pdfLaTeX 25.4 MB Brotli of TeX
assets (engine 8.4, core bundle 16.4, index 0.5) [read: `infra/texlive/SIZES.md`],
27.7 MB with the app [read: design, "M1 results"]; recompile after a one-character
edit 0.33 s (10-page article), of which about 174 ms is the fixed cost of a pass
(process start, loading `pdflatex.fmt`, heap reset) [read:
`spikes/engine-bench/RESULT.md` on `m0-spikes`]; 0.9 to 1.4 GB of extra memory
per tab [read: design, "M0 results"].

Ordered by expected value for M5. "Needs our own build" says whether the gain
is reachable without one.

| # | Option | Gain | Needs our own build |
|---|---|---|---|
| 1 | Leave out tools the app never calls | under 0.1 MB [estimate] | yes; not worth it alone |
| 2 | Smaller or split core: drop the second copy of ICU data, one module per engine | first pdfLaTeX visit 25.4 → about 5–6 MB Brotli [estimate] | partly (2c does not) |
| 3 | Format dumping for the preamble cache | the stock engine already dumps formats | **no** |
| 4 | Fetching several files at once, reading a pack | none from the engine; the pack is JavaScript-side | no |
| 5 | Optimisation level, link-time optimisation, no assertions | 10–25 % faster passes, +0.5–1 MB Brotli [estimate] | yes |
| 6 | Memory settings | removes a load-time patch; about 22 MB less static memory per tab with 2a [estimate] | yes |
| 7 | Threads | none for TeX; costly headers | do not |
| 8 | Debug information | readable engine crash reports at no download cost | yes |
| 9 | Fix at source what the adapter patches today | removes three workarounds | yes |

---

## 1. Leave out engines and tools the app never calls

**What the app calls** [read: `libs/compiler-busytex/src/worker.ts`]: `pdflatex`,
`luahblatex`, `xelatex` then `xdvipdfmx`, `bibtex8`, `makeindex`, and Biber from
its own module. **Never called:** `kpsewhich`, `kpsestat`, `kpseaccess`,
`kpsereadlink`. `luatex` (without HarfBuzz) is not even linked: the link line
uses `OBJ_LUAHBTEX` only [read: upstream `Makefile`, `build/%/busytex.js`].

**Change:** drop `-DBUSYTEX_KPSE` from `OPTS_BUSYTEX_COMPILE_wasm` and
`$(OBJ_KPATHSEA)`'s four `busytex_kpse*.o` from the link (keep `libkpathsea.a`).

**Gain:** the four tools are thin `main()`s over kpathsea, which stays linked for
the engines: under 100 KB raw, under 30 KB Brotli [estimate]. **Risk:** none for
the app; `busytex_pipeline.js` lists applets at start-up and copes with any list
[read: its `report_applet_versions` branch]. Only worth doing together with 2.

## 2. A smaller or split core

### 2a. ICU data shipped twice

**Finding** [read: section headers of `busytex.wasm`, parsed 2026-11-30]: the
wasm's data section is 24,894,339 B of its 32,507,525 B; its code is only
7,573,470 B. The data section's strings include an ICU common-data table of
contents (1,829 `.res` names, 177 `coll/`, 190 `.cnv`), which means TeX Live's
`libicudata.a`, linked through `OBJ_DEPS` [read: `Makefile`], carries the full ICU
data. Our core bundle ships the same data again as `/texlive/icudt78l.dat`
(21.95 MB raw, 7.09 MB Brotli), because `busytex.c` loads that file with
`udata_setCommonData` before XeTeX runs, and XeLaTeX stopped without it ("internal
error; cannot read font names") [read: `infra/texlive/SIZES.md`]. Why the linked
copy does not serve is not known; a plausible cause is the link's
`--unresolved-symbols=ignore-all`, which would hide a data-symbol name mismatch
[estimate, unverified].

**Change, one of:**
- link ICU's stub data library instead of the full one (TeX Live's ICU configure
  `--with-data-packaging=archive`, or link `libicudata` from `icu-build/stubdata`)
  and keep loading `icudt78l.dat`, now **only when XeLaTeX runs** (fetch it on
  first XeLaTeX use, out of the core); or
- make the linked copy work (find why `udata_setCommonData` is needed) and drop
  `icudt78l.dat` from the core.
- Either way, trim the data with ICU's data filter (`ICU_DATA_FILTER_FILE`,
  ICU 64 and later) to what XeTeX uses: break iterators, the converters it opens,
  normalisation and character properties; collation, locales and time zones go.

**Gain:** first option: engine 8.4 → about 1.5–2 MB Brotli, and pdfLaTeX visits
no longer pay 7.09 MB for `icudt78l.dat`: about **13 MB Brotli less** for a
pdfLaTeX first visit [estimate: data section minus ICU, compressed like the
rest]. Trimming: `icudt78l.dat` 22 → 3–5 MB raw, about 1–2 MB Brotli [estimate].
Static memory: about 22 MB less per tab [estimate: the size of the duplicate].

**Risk:** medium. XeTeX line breaking (`\XeTeXlinebreaklocale`), encodings read
through ICU converters (`\XeTeXinputencoding`) and bidi depend on data that a
filter could cut; the corpus's XeLaTeX CJK and Arabic documents and the Libertinus
case of `infra/texlive check` are the test. `busytex.c`'s `init_icu_data` fails
silently when the file is missing [read: `busytex.c`], so a missing file shows
only as XeTeX's own error.

### 2b. One module per engine

**Change:** link three modules instead of one: `pdftex.wasm` (pdfTeX, bibtex8,
makeindex, kpathsea, libpng, pplib, zlib, zziplib, xpdf), `xetex.wasm` (XeTeX,
xdvipdfmx, HarfBuzz, graphite2, TECkit, ICU, fontconfig, FreeType),
`luahbtex.wasm` (LuaHBTeX, Lua 5.3, HarfBuzz, mplib). Upstream already has the
first two as targets: `make wasm-pdftex` and `make wasm-xetex`, linked with
`-sASSERTIONS=0` and a 256 MiB cap [read: `Makefile` `OPTS_BUSYTEX_LINK_PDFTEX_wasm`,
`OPTS_BUSYTEX_LINK_XETEX_wasm`], and `busytex_pipeline.js` already accepts a
`pdftex`, `xetex` or `luahbtex` factory in place of `busytex` [read: the
`moduleFactory` choice in `busytex_pipeline.js`]. The pdfTeX target would need
`-DBUSYTEX_BIBTEX8 -DBUSYTEX_MAKEINDEX` and their objects added, and both
targets the memory and export settings of the main link.

**Gain:** a pdfLaTeX-only module of 2–3 MB raw, 0.6–1 MB Brotli [estimate: pdfTeX
and its libraries are a minority of the 7.6 MB of code, and no ICU]. With 2c, a
first pdfLaTeX visit would download about 0.8 (engine) + 3.7 (core) + 0.5
(index) = **5 MB Brotli of TeX assets instead of 25.4** [estimate]; with the app,
about 7 MB instead of 27.7, under the plan's 20 MB budget by a wide margin.

**Risk:** medium. The adapter assumes one module: the worker holds one
`Pipeline`, one file system and one heap; switching engines in a project would
start a second module (another 0.5–1 GB in the worst case [estimate], unless the
first is dropped). Three modules to build and test instead of one. The heap
reset in the pipeline requires all static data to fit in the first 64 MiB [read:
the `mem_header_size` check in `busytex_pipeline.js`]; smaller modules only help.

### 2c. The core bundle split by engine (no engine build needed)

Today's core holds all three formats and the ICU data for every visitor [read:
`SIZES.md`]. A pdfLaTeX visit needs `pdflatex.fmt` (3.32 MB Brotli), `pdftex.map`
(0.37), configuration and `ls-R`: about **3.7 MB instead of 16.4** [read: the
per-file sizes in `SIZES.md`; sum by the writer]. This is a change to
`infra/texlive/scripts/build-core.mjs` and the adapter's loader, and belongs with
M5 Task 3; it is listed here because it is half of the gain of 2b and needs no
build machine.

## 3. Format dumping and loading for the preamble cache (M5 Task 2)

**Finding:** the stock engine can already do it. Upstream builds the formats it
ships **with the wasm engine itself**, in Node, by `rebuild_fmt_wasm.js`:
`pdftex -ini -etex -jobname=pdflatex -progname=pdflatex pdflatex.ini`, the same
for `xetex`, and `luahbtex -ini -jobname=luahblatex -progname=luahblatex
lualatex.ini`, then reads the `.fmt` back from the virtual file system [read:
upstream `rebuild_fmt_wasm.js`, `Makefile` `build/wasm/texlive-%.fmt-rebuilt`].
In upstream's CI that step, for three formats in three trees including copying
each tree into memory, took 1 min 51 s [read: run `31802832436`]. Loading a
format by path is what the adapter does on every run (`--fmt <path>`) [read:
`worker.ts`]. So Task 2 does not wait on this task.

What `libs/compiler-busytex` needs from the engine, all present in the stock
build [read: the sources above; not run here]:

1. **`-ini`** with a first line that loads the base format: run
   `pdflatex -ini -jobname=<key> -translate-file=cp227.tcx "&pdflatex" mylatexformat.ltx "main.tex"`
   (or a generated `\input` of the preamble followed by `\dump`). `&pdflatex`
   is looked up by kpathsea as a format (kpse format number 10, `.fmt`); the core's
   `ls-R` must list `texmf-var/web2c/pdftex/pdflatex.fmt` or the lookup falls
   through to the tree hook, which answers 404 (the served tree has no
   `texmf-var` [read: `infra/texlive/README.md`]). Alternatively copy the base
   format next to the job and name it by path.
2. **`\dump`**: writes `<jobname>.fmt` into the working directory of the virtual
   file system, where the worker's `readTree` already collects new files
   [read: `worker.ts` `changedOutputs`].
3. **Loading a format from the virtual file system by name or path**: write the
   cached bytes to, say, `/formats/<key>.fmt` and pass `--fmt /formats/<key>.fmt`
   (as today for the stock formats), with the same `-translate-file` as at dump time.
4. The same engine binary for dump and load; a format records the engine's
   build, so `formatKey` must include the engine's hash (the plan's
   `engineVersion`), and any engine change, including one from this folder,
   invalidates every cached format.

What our own build could add here, none of it required: formats built with the
`-translate-file=cp227.tcx` that `fmtutil.cnf` gives pdfLaTeX, so the adapter
stops passing it on every run (it was missing from upstream's build [read:
`worker.ts` comment; `rebuild_fmt_wasm.js` args]); and a higher memory cap set at
link time (option 6), since a dump holds the preamble's whole state. Format
sizes today: 3.37 MB (pdfLaTeX), 5.95 MB (XeLaTeX), 5.65 MB (LuaLaTeX) raw,
already compressed inside [read: `SIZES.md`]; a preamble format is the base plus
the preamble's packages, 4–8 MB [estimate], which bounds the browser-side cache
per project.

**Risk:** the known non-dumpable cases are not engine faults: fontspec and
luaotfload state on LuaLaTeX, packages that open files or write at load time.
LuaLaTeX formats embed Lua bytecode; upstream deliberately rebuilds them with the
wasm engine because native ones are not portable [read: `Makefile` comment "Never
include native Lua* formats into wasm"], which also means a LuaLaTeX preamble
format must come from this same wasm engine, as it would.

## 4. Fetching several files at once, or reading a pack

**How it works today:** when kpathsea finds nothing, `kpse_remote.c` calls
`kpse_remote_fetch_js`, which makes one **synchronous** XHR for one name
[read: upstream `kpse_remote.c`, `kpse_remote.js`]; the worker intercepts it and
answers from memory, the index (no request for an absent file) or a synchronous
GET of the tree [read: `worker.ts` `LookupXhr`]. TeX asks for files one at a time
because its control flow is sequential: no build can ask for the next file before
TeX knows its name.

**So the parallelism has to be outside the engine**, and already is: the
per-project prefetch list is fetched in parallel before a run (4.9 s → 1.3 s at
50 ms delay [read: design, "Compile pipeline"]), and M5 Task 3's pack is fetched
and written into the virtual file system (or the tree client's memory) before the
first run. Neither needs the engine changed.

**What a build could add, and why not:**
- Make the lookup asynchronous (Emscripten's Asyncify, or JavaScript Promise
  Integration) so the worker uses `fetch()` instead of synchronous XHR. No speed
  gain (the engine still waits for each file), Asyncify adds code and slows every
  call that can suspend (Emscripten documents a typical code-size overhead around
  50 % [read: emscripten.org, "Asyncify" docs; figure not re-checked for 5.0.4]),
  and JSPI is not in every browser the app supports [estimate]. Not recommended.
- A native-side negative cache: the JavaScript index already answers misses
  without a request, in microseconds. No gain.

**Gain:** 0 from the engine. **Risk of trying:** high cost, no benefit.

## 5. Optimisation level and link-time options

**Today:** `-Oz` everywhere, no `-flto`, `-sASSERTIONS=1` [read: `Makefile`].

**Change:** `-O2` or `-O3` for the engines' objects (keep `-Oz` for libraries
that are not hot: ICU, fontconfig, expat), `-sASSERTIONS=0`, then measure; try
`-flto` last.

**Gain:** 10–25 % less CPU time per pass for CPU-bound work (typesetting, Lua,
font shaping) [estimate: typical gap between `-Oz` and `-O2` for interpreter-like
C code]; on the 0.33 s recompile, perhaps 30–60 ms. Cost: code 7.6 MB → 9–12 MB
raw, +0.5–1 MB Brotli [estimate]. `ASSERTIONS=0` makes the glue smaller (the JS is
271 KB today) and drops some run-time checks: a few percent [estimate].

**Risk:** `-O2` low. `-flto` high: the build renames hundreds of symbols per
engine with `-D` macros so that several TeX engines can share one binary
(`PDFTEX_REDEFINE`, `LUATEX_REDEFINE`, …), wraps `kpse_find_file` with
`-Wl,--wrap`, and ignores unresolved symbols; LTO interacts with `--wrap` and with
symbol resolution in ways that may break silently [estimate]. Assertions off
loses some error text when the engine misuses the runtime.

Note: a part of the fixed 174 ms per pass is not compiled code but the
pipeline's heap reset (`HEAPU8.fill(0)` over the whole grown heap, then the
first 64 MiB restored) [read: `worker.ts` `exec`, spike RESULT "Engine stays
warm"]; that is the adapter's to measure and narrow, not the build's.

## 6. Memory growth, and the 0.9 to 1.4 GB per tab

**Today:** 64 MiB initial, 576 MiB maximum, growth on [read: `Makefile`]; the
adapter raises the maximum to 2 GiB as the engine loads, patching both the wasm
memory section and `getHeapMax` in `busytex.js`, because LuaLaTeX with acmart
2.22 ran out of memory [read: `engine-patch.ts`, design "M1 results"].

**Change:** link with `-sMAXIMUM_MEMORY=2147483648` (or `4GB`, which Emscripten's
wasm32 glue supports when told at link time [read: Emscripten settings reference,
`MAXIMUM_MEMORY`; not re-checked for 5.0.4]); keep `-sALLOW_MEMORY_GROWTH=1`; with
option 2a, about 22 MB less static data per instance [estimate].

**What it does to the 0.9–1.4 GB:** that figure was measured in M0 with
TeXlyre's 201 MB `recommended` bundle unpacked into the virtual file system
[read: spike RESULT, "Method" and "Memory"]; M1's core is 42.8 MB, so today's
figure is probably lower and Task 1 should measure it again. WebAssembly memory
never shrinks: after one large run the heap stays at its peak for the life of the
worker. A build cannot change that; the adapter can (a fresh worker after a run
whose heap passed a threshold). A higher maximum makes a runaway document cost
more before it fails.

**Gain:** removes `wasmMemoryPatchStream` and its `content-length` removal from
the load path (small: one pass over the first bytes of the stream); about 22 MB
per tab with 2a [estimate]. **Risk:** low; `engine-patch.ts` refuses an engine
whose limits are not the stock ones, so it must learn the new value in the same
change.

## 7. Threads

TeX, BibTeX, makeindex and xdvipdfmx are single-threaded; there is no parallel
work inside a pass for threads to do. Threads in WebAssembly need
`SharedArrayBuffer`, which browsers give only to a cross-origin-isolated page:
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`) on the app's
pages, and `Cross-Origin-Resource-Policy` or CORS on every asset, including the
engine and tree files served from R2. `COOP: same-origin` cuts the page off from
popups it opens, which Google sign-in and the Drive Picker use (M2); the app
works today without isolation [read: spike RESULT, "COOP/COEP is not needed"].

**Gain:** none for compile time [estimate]. **Cost:** the headers above, a risk
to Google sign-in, larger and slightly slower code (atomics). **Recommendation:**
do not. Upstream's fontconfig `-pthread` flag could be dropped to remove the
`atomics` feature the module declares; cosmetic.

## 8. Debug information for better error reports

**Today:** no name section, no DWARF [read: section list of `busytex.wasm`]; an
engine crash surfaces as "engine crashed running pdflatex: RuntimeError: …" with
`wasm-function[N]` frames [read: `worker.ts` `RunFailure`].

**Change:** link with `--emit-symbol-map` (a text file mapping function indices
to names, shipped next to the engine and fetched only when a crash is reported),
or `-g2`/`--profiling-funcs` for a name section inside the module.

**Gain:** crash reports with function names (for example `zlinebreak`,
`hb_shape_plan_execute`). Symbol map: no cost to normal loads. Name section:
+1–2 MB raw, +0.3–0.6 MB Brotli on every first visit [estimate]. Full DWARF
(`-g`): tens of MB, only as a separate file (`-gseparate-dwarf`), for local
debugging. **Risk:** none with the symbol map. **Recommendation:** symbol map.

## 9. Fix at source what the adapter patches at load

[read: `libs/compiler-busytex/src/engine-patch.ts`, `biber-utf8.ts`, `worker.ts`]

| Workaround today | At source | Gain |
|---|---|---|
| `KPSE_REMOTE.pathFor` saves fetched files as `<format>_<name>`; LuaTeX then names fonts `3_cmr10`. Patched in `busytex.js` text at load | change `kpse_remote.js` to `<format>/<name>` | one text patch less; the adapter's guard against an unexpected engine stays |
| Heap cap 576 MiB, patched in the wasm and in `busytex.js` | option 6 | removes the streamed wasm patch |
| `pdflatex.fmt` built without `cp227.tcx`; the adapter passes `-translate-file` on every run | pass it in `rebuild_fmt_wasm.js` as `fmtutil.cnf` does | one flag less, formats as native TeX Live makes them |
| Biber's XML::LibXML 2.0134 built without `HAVE_UTF8`; a Perl module re-marks strings as characters | build XML::LibXML with UTF-8 support (`biber/build_xs.sh`, `modules.txt`) | removes `biber-utf8.ts`; Biber's text handling as native |

**Risk:** low each, but every one changes what the adapter's guards expect, so
each lands with its adapter change and a corpus run.

---

## Not explored

- **Biber's 2.5 to 6 s per run** [read: design, "Compile pipeline"]: a new Perl
  instance loads Biber's module tree each time. Keeping one Perl instance warm
  between runs, or pre-initialising its heap after module loading, could save
  most of it [estimate]; neither is supported by Emscripten out of the box and
  both would need work on Perl's teardown. Worth its own investigation if Biber
  time matters.
- **XeLaTeX's 1 s fixed cost per pass** [read: spike RESULT]: unprofiled. A build
  with the symbol map (option 8) and a profiler run would say whether it is
  fontconfig start-up, ICU data loading (2a) or format loading.
