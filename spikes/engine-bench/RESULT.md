# Spike: engine-bench
**Verdict:** GO

All verdict thresholds pass at 1x CPU, in both timing passes. Pass the threshold in either compile mode, wrapper-default full rebuilds or the design's one-pass incremental path. The engine runs without COOP/COEP headers.

One caveat matters more than the timings. In the cold compiles every on-demand TeX file lookup came from a localhost proxy. Against the real remote endpoint, each lookup is a synchronous, serial round trip, and most of them are 404s. On the first-ever compile of `article`, that turned 1.4 s into 9.7 s. See "What surprised us", item 1.

## Question
Is TeXlyre's BusyTeX build fast and small enough for auto-recompile on pdfLaTeX, XeLaTeX and LuaLaTeX, with Biber and CJK fonts? Does it run without cross-origin isolation headers?

## Method
- **Engine.** npm `texlyre-busytex` 1.4.1 (AGPL-3.0-or-later), used as is in its Web Worker mode (`runner.initialize(true)`). Assets come from the pinned release `TeXlyre/texlyre-busytex-build` `build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1` ("Wasm assets (texlyre-busytex v1.4.X)", TeX Live 2026, emscripten 5.0.4). The pinned files are `busytex.wasm`, `busytex.js`, the pipeline and worker JS, `texlive-recommended.{js,data}`, and `biber.{js,wasm,data}`. They are downloaded once into `~/.cache/texwasm-spikes/` and linked into `vendor/`.
- **Data bundle.** I used `recommended`. No bundle covers every test project. `basic` lacks `beamer.cls` and `tikz.sty`. `recommended` has both, plus `fontspec`, but lacks `biblatex` and `xeCJK`. No bundle has the Fandol CJK fonts (checked against `texlive-*.txt`). The rest came from TeXlyre's on-demand endpoint `https://texlive2026.texlyre.org`, the default in their demo page. It was reached only through `server.mjs`, a caching proxy that fetches each file once, serially, and keeps 404s too. After the first smoke runs, every on-demand file in the benchmark came from the proxy's disk cache on localhost.
- **Server.** `server.mjs` sends no COOP/COEP headers and `Cache-Control: no-store` on everything. It counts bytes and requests per run and logs every on-demand lookup to `results/ondemand.jsonl`.
- **Page.** `web/bench-page.js` exposes `bench.compile({project, engine, edit, mode})`.
  - `mode: 'full'` uses the wrapper defaults: a fresh project dir, BibTeX/Biber auto-detected, and the rerun loop on.
  - `mode: 'incremental'` is the design's warm path. The aux files from the previous compile (`.aux .toc .out .bbl .bcf .nav ...`, read back with `runner.readProjectFiles()`) are written back in, and BibTeX, Biber and rerun are off, so the compile is one TeX pass.
  - `edit: true` appends one more `x` before a `%EDIT` marker in a body paragraph.
  - Per-command times come from timestamping the worker's `$ busytex <cmd>` / `$ echo $?` print messages.
- **Runner.** `bench.mjs` uses Playwright 1.65.1 with headless Chromium 159.0.8154.6 and Firefox 159.0. Each case gets a fresh browser context, so there is no IndexedDB and no HTTP cache. Each case runs:
  1. A cold compile in full mode.
  2. Five warm full compiles with no edit.
  3. Five one-character-edit full compiles.
  4. Five one-character-edit incremental compiles.
  5. One more incremental compile, whose PDF is text-checked.
- **Memory.** Peak memory is the PSS (`/proc/<pid>/smaps_rollup`) summed over the browser's processes, sampled every 250 ms, minus the baseline before the context opened.
- **Content checks.** `pdftotext`/`pdfinfo` on the cold PDF and on the last incremental PDF: `thesis` contains `Zzyzx`, and `cjk` contains `你好世界`.
- **CPU throttle, 4x.** CDP `Emulation.setCPUThrottlingRate` does **not** reach the engine. It throttles only the page's main thread, and the engine runs in a dedicated worker. Sending the command to the worker target returns `"Operation is only supported for pages, not workers"` (`scripts/throttle-check.mjs`: x1 333 ms, page-only x4 341 ms, page+worker x4 348 ms). I throttled at the OS level instead. Chromium puts itself in a systemd user scope (`app-org.chromium.Chromium-<pid>.scope`), and the runner sets `CPUQuota=25%` on that scope (`cpu.max 25000 100000`). The engine is single-threaded, so this approximates a 4x slower CPU.
- **Machine.** Intel Core Ultra 7 255H, 16 threads, 14 GB RAM, Linux. **The machine was shared with three other agents running browsers and servers**, with load average 2.9 to 5.5 during the runs. The main cases ran twice (`results/bench.json` = run 1, `results/bench-run2.json` = run 2), and both are reported below.
- **Test projects.** All self-written; `lipsum` supplies the filler text.

## Numbers

### Main cases, 1x CPU, Chromium (run 1 / run 2)
Times are in ms, and the warm and edit columns are medians of 5. "Cold first PDF" is measured from navigation start to the PDF in hand: page load, engine init (wasm compile plus 201 MB data bundle over localhost) and the first full compile. Cold bytes are raw and uncompressed.

| case | pages | engine init | cold compile | cold first PDF | warm full | edit, full mode | **edit, 1-pass incremental** | cold bytes | cold on-demand lookups (found) | peak PSS delta | SyncTeX |
|---|---|---|---|---|---|---|---|---|---|---|---|
| article/pdflatex | 10 | 2246 / 2103 | 1432 / 1311 | **3729 / 3466** | 1166 / 1126 | 1298 / 1144 | **340 / 320** | 238.3 MB | 31 (2), 0.1 MB | 1211 / 1206 MB | 69 KB |
| beamer/pdflatex | 15 | 2140 / 2110 | 7151 / 4165 | 9332 / 6309 | 3914 / 3865 | 3128 / 3870 | 842 / 781 | 238.0 MB | 19 (4), <0.1 MB | 891 / 887 MB | 22 KB |
| thesis/pdflatex (Biber) | 62 | 2183 / 2182 | 4275 / 4012 | 6490 / 6229 | 4182 / 3975 | 4079 / 3926 | **728 / 704** | 270.8 MB | 43 (17), 1.0 MB | 1238 / 1246 MB | 487 KB |
| thesis/lualatex (Biber) | 62 | 2116 / 5154 | 8887 / 8118 | 11054 / 13307 | 7730 / 7741 | 7683 / 8413 | 1639 / 1608 | 270.8 MB | 75 (18), 1.0 MB | 1156 / 1368 MB | 405 KB |
| cjk/xelatex (Fandol) | 1 | 2146 / 2828 | 2600 / 2548 | 4783 / 5413 | 2312 / 2216 | 2271 / 2236 | 1226 / 1219 | 254.8 MB | 12 (8), 16.8 MB | 1199 / 1256 MB | 1 KB |

`crossOriginIsolated` was `false` in every case, and every case compiled. The content checks passed on both the cold and the incremental PDFs. Raw series are in `results/bench.json` and `results/bench-run2.json`. Noisy numbers, all attributed to machine load:
- beamer's cold compile was 7151 vs 4165 ms between the runs.
- beamer's warm series went 2959 to 4132 ms.
- thesis/lualatex's engine init was 5154 ms in run 2 and about 2100 ms everywhere else.
- Single outliers of +0.9 s appear in several series.

### Edge runs
| check | result |
|---|---|
| (a) article/pdflatex at 4x CPU | init 10342, cold compile 6616, cold first PDF **17101**; warm full 4893; edit full 4820; edit 1-pass **1407** (median of 3) |
| (a) thesis/pdflatex at 4x CPU | init 10570, cold compile 21209, cold first PDF 32117; warm full 17095; edit full 17191; edit 1-pass **2998** (median of 3) |
| (b) `broken`, then `article`, same warm worker | **PASS**. `broken` fails in 322 ms with exit code 1, and the log contains `! Undefined control sequence.` / `l.12 \thisMacroIsUndefined`. The next `article` compile succeeds (1248 ms, 10 pages, text OK). |
| (c) article/pdflatex in Firefox 159 | **works**. Init 1633, cold compile 1458, cold first PDF 3297; warm full 1227; edit 1-pass 356. Peak memory not measured (the PSS sampler is Chromium-only). |
| COOP/COEP | No headers sent; `crossOriginIsolated === false`; everything works. |
| Engine stays warm between calls | Yes. The wrapper keeps one worker and one instantiated module. Data-package files and fetched remote files stay in the worker's memory file system. Between commands it zeroes the wasm heap and restores a 64 MB header (`HEAPU8.fill(0)`). |
| SyncTeX | Returned for every successful compile (`result.synctex`, gzip): 69 KB for the 10-page article, 487 KB for the 62-page thesis. |

### Where the time goes (warm worker, Chromium, 1x)
- **Engine start**, once per tab: 2.1 to 2.3 s on localhost. This covers compiling the 32.5 MB wasm, fetching and unpacking the 201 MB data bundle into the in-memory FS, and running every applet once with `--version`. At 4x CPU it is 10.3 to 10.6 s.
- **One pdfLaTeX pass, by probe:**
  - `\documentclass{article}` with one word: **174 ms**. This is process start, loading `pdflatex.fmt` and the memory reset.
  - Plus the article preamble (fontenc, amsmath, amssymb, graphicx, lipsum, hyperref): **286 ms**, so about 110 ms of package loading.
  - Plus 10 pages of body: **344 ms**, so about 60 ms of typesetting.
- **The same minimal document in the other engines:** LuaLaTeX 419 ms, XeLaTeX 1000 ms. XeLaTeX's fixed cost is about 1 s per pass, for one page, before `xdvipdfmx`.
- **A full-mode compile is several passes.** Some cold per-command splits:
  - article: pdflatex 464, bibtex8 17, pdflatex 320, 286, 282.
  - thesis/pdflatex: pdflatex 873, **biber 2835**, pdflatex 695, 682, 720.
  - thesis/lualatex: luahblatex 2287, **biber 5981**, then 1825, 1696, 1704.
  - In edit recompiles, Biber still costs 2.5 s (pdfLaTeX case) to 5.3 s (LuaLaTeX case) each time, because a fresh perl instance is created per run.
- **Asset sizes, raw / Brotli q9 / gzip 9** (`results/assets.json`):
  - `busytex.wasm`: 32.5 / 10.0 / 13.1 MB
  - `texlive-recommended.data`: 201.2 / 145.9 / 163.0 MB (it barely compresses)
  - `texlive-recommended.js`: 3.9 / 0.8 / 0.9 MB
  - `biber.wasm`: 9.6 / 2.6 / 3.6 MB
  - `biber.data`: 21.1 / 10.2 / 11.6 MB
  - `biber.js`: 1.1 / 0.2 MB
  - Cold first load without Biber is 238 MB raw, about 157 MB with Brotli. Biber adds 32 MB raw (about 13 MB Brotli), loaded the first time a `.bcf` appears.
- **Returning visitor** (`results/revisit.json`, same context, 2nd and 3rd visit): Emscripten's IndexedDB preload cache skips the 201 MB data download. Init drops from 2072 to 1721 ms. Bytes drop from 238 MB to 37 MB, all of it the wasm and JS, because this server sends `no-store`; a real deploy would HTTP-cache those too.
- **Real remote endpoint, the first-ever lookups** (`results/ondemand.jsonl`, `cache: "miss"`): over all runs, 121 upstream fetches were made, 30 returned 200 and 91 returned 404. Median latency was 224 ms, p90 263 ms, total 42.6 s. The largest files were the three Fandol OTFs, 4.9 to 5.8 MB each.

## What surprised us
1. **On-demand lookups are synchronous, serial, and mostly 404s. This is the real cold-start bottleneck.**
   - The engine calls a synchronous XHR (`GET <endpoint>/<kpse-format>/<name>`, 30 s timeout) for every file kpathsea cannot find locally, one at a time.
   - Most lookups are for files that exist nowhere: optional `.cfg` files, `.vf` files for every font, and even the project's own `main.aux`/`main.bbl` before they exist.
   - The `article` cold compile made 31 lookups and 29 of them were 404. Against the real endpoint (about 220 ms per round trip from here), that first compile took **9.7 s instead of 1.4 s**.
   - Misses are remembered only in the worker's memory. The wrapper has `writeTexliveRemoteMisses` / `writeTexliveRemoteFiles` to preload them, but nothing persists them by default.
   - The design must answer misses from a local filename index, with no network (Task 4), and must persist fetched files and misses across sessions.
2. **The wrapper does not keep aux files between compiles.** Each compile remounts the project dir. In full mode that means every recompile runs 3 or more TeX passes, plus BibTeX/Biber when a bibliography is present: about 1.2 s for article and 4 s for thesis. Feeding the previous aux files back in with `rerun: false` brings an edit recompile down to one pass, 0.3 s for article and 0.7 s for thesis. The design's "aux files persist, a normal edit is one pass" works, but OpenLeaf has to implement it; the wrapper does not.
3. **Biber is slow, 2.5 to 6 s per run.** A fresh perl wasm instance starts every time. Run it only when the `.bcf` changes, as the design already says.
4. **XeLaTeX has about 1 s of fixed cost per pass**, against 0.17 s for pdfLaTeX and 0.42 s for LuaLaTeX. Even a one-page CJK edit recompile is about 1.2 s.
5. **Memory is about 0.9 to 1.4 GB of extra PSS per tab.** This weighs on risk 7 (phones).
6. **CDP CPU throttling does not reach Web Workers**, so the plan's throttle method was replaced by a systemd CPU quota (see Method). At 4x, the incremental edit recompiles still pass the 1x thresholds: article 1.4 s, thesis 3.0 s. Cold first PDF is 17 s for article. Full-mode thesis recompiles are 17 s, too slow for auto-recompile without the incremental path.
7. **XeTeX/LuaTeX fonts.** The README says these work "only when TeX Live Server is pointed to". In practice:
   - LuaLaTeX with Latin Modern needed no remote fonts.
   - XeLaTeX found the Fandol OTFs by file name through the normal remote kpse lookup (format 47). 16.8 MB of fonts arrived on demand.
   - Lookups by font *name*, through fontconfig or the luaotfload database, were not tested.
8. **COOP/COEP is not needed.** This is confirmed in Chromium and Firefox.
9. **A bundle choice is unavoidable.** `basic` (88.5 MB) would fetch beamer and TikZ on demand. `recommended` (201 MB, about 146 MB with Brotli) is a large first download that compresses poorly. A static tree with on-demand fetch, plus the IndexedDB cache, may beat any bundle for first-load bytes. That is Task 4's question.

## Steps only the user can do
None for this spike. Before OpenLeaf relies on `texlive2026.texlyre.org` in production (it should not; see surprise 1), someone would have to ask TeXlyre about using their community endpoint. The design already plans its own R2 tree instead.

## How to rerun
```sh
cd spikes/engine-bench
pnpm install                      # playwright 1.65.1, texlyre-busytex 1.4.1
pnpm fetch                        # assets -> ~/.cache/texwasm-spikes, results/assets.json
node scripts/make-png.mjs; node scripts/make-thesis.mjs   # only if the projects were removed
pnpm bench                        # starts server.mjs on :5181 if needed; writes results/bench.json
node bench.mjs --skip-edge --out results/bench-run2.json  # second timing pass
node server.mjs & node scripts/revisit.mjs                # returning-visitor numbers
node scripts/summarize.mjs [results/bench.json]           # tables used above
```
The 4x runs need a systemd user session with the `cpu` controller delegated (Fedora's default). Set `REMOTE_OFFLINE=1` on `server.mjs` to serve on-demand files only from the cache and never contact TeXlyre's host.
