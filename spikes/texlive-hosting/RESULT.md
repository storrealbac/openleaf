# Spike: texlive-hosting
**Verdict:** GO

Both required projects (`packages` on pdfLaTeX and `fonts` on XeLaTeX) compile with every file outside the preloaded `texlive-basic` bundle fetched from a plain static file tree. The server has no lookup logic. A 535 KB gzip filename index answers lookups in the browser. The WASM and the TeXlyre glue are unchanged: the redirect is about 100 lines of worker JavaScript. Pruned tree: 3.29 GB, 155,957 files, inside R2's 10 GB free storage. Cold compile: 79 fetches for `packages`, 11 for `fonts`. They run strictly one at a time.

## Question

Can TeXlyre's BusyTeX engine compile with every TeX file fetched from a plain static file tree plus a filename index, with no lookup server? How big are that tree and that index?

## Method

**Versions used**
- Engine: `TeXlyre/texlyre-busytex-build` release `build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1` ("Wasm assets (texlyre-busytex v1.4.X)", 2026-08-14). This is the build behind npm `texlyre-busytex@1.4.1`.
- Tree: release `texlive-full-2026.1.0` (2026-08-12), `texmf-dist.tar.zst`, 1,443,469,895 B (= 1,376 MiB, the "1,376 MB" from earlier research). Its SHA-256 matched the published `.sha256`. The tree's `versions.txt` and the engine's name the same TeX Live 2026.0 source and ISO. The upstream build packs this tree with `scheme-full` and already removes `doc/`, `source/`, `scripts/`, `bin/` and `tlpkg/`.
- Software: Playwright 1.65.1 (Chromium build 1255 headless shell, plus a Firefox smoke run), Node 24.14.1, `pdftotext` and `pdffonts` from poppler for the content checks.

**Step 1: how the engine looks up a file it does not have.** Read from `kpse_remote.c`, `kpse_remote.js`, the `Makefile` and `web/busytex_pipeline.js` in the build repo.
- **Link-time wrap.** The build links with `-Wl,--wrap=kpse_find_file`. The wrapper first calls the real `kpse_find_file`, which searches the preloaded MEMFS bundle through kpathsea's own `ls-R`. Only when that returns NULL does it call the JS import `kpse_remote_fetch_js(name, format)`.
- **The JS side** (`KPSE_REMOTE` in `busytex.js`):
  1. It rejects names that contain `/` or are longer than 255 characters.
  2. It checks an in-memory hit table and miss table, keyed by `format/name`.
  3. Otherwise it makes a **synchronous** `XMLHttpRequest` to `${ENV.TEXLIVE_REMOTE_ENDPOINT}/<format>/<encodeURIComponent(name)>`, with `responseType = 'arraybuffer'` and a 30 s timeout.
  4. On 200 it writes the bytes to `/tmp/texlive_remote/<format>_<name>` in MEMFS and returns that path. On 404 it records a miss.
  5. Format 51 (Lua) gets one retry with the last dotted segment of the name.
- **Format numbers** are kpathsea's `kpse_file_format_type`, for example 26 for TeX inputs, 47 for OpenType and 32 for Type 1. The reference server's suffix table is in `texlive-server/server.py`.
- **Fetches are sequential by construction.** The engine is blocked inside a synchronous XHR, so a compile can never have two lookups in flight.
- **XeTeX font names.** XeTeX, patched by `font_index.cpp`, resolves a family name such as "Libertinus Serif" by first looking up `busytex-fontindex.txt` (format 26) through the same hook. It then looks up the face file it picks.
- **Prefetch hook.** The pipeline exposes `write_texlive_remote_files([{name, format, contents}])` (worker message of the same name) and `write_texlive_remote_misses(keys)`. These are the hooks used here for prefetch.

**What was needed to point it at a static tree.** No WASM patch and no patch to TeXlyre's JS. `web/static-worker.js` does four things:
1. It subclasses the worker's global `XMLHttpRequest` before calling `importScripts('busytex_worker.js')`.
2. It sets `remote_endpoint` to the marker `https://static-index.invalid/`.
3. For URLs under the marker, it parses `<format>/<name>` and resolves it against the index. The algorithm copies `server.py`: exact basename, case-insensitive, then name plus each of the format's suffixes. Ties go to a per-format folder preference, for example `tex/latex/` before `tex/generic/` for pdfLaTeX.
4. A name not in the index gets an instant 404 with no request. A name in the index gets a synchronous GET of `<texmfBase>/<real path>`.

All other XHRs, such as Emscripten's `.data` download, pass through unchanged. The page drives the stock worker protocol directly. The npm wrapper sends the same messages, but it hard-codes `${busytexBasePath}/busytex_worker.js` as the worker URL, so the product would need that file name to point at this worker.

**Steps 2 and 3.** `scripts/fetch-tree.mjs` downloads the tree and extracts it. `scripts/prune.mjs` builds `vendor/texmf-pruned/` (hard links), dropping only folders that no binary in the build can read; each rule records its reason. `scripts/build-index.mjs` writes a flattened `ls-R`: one line per directory, `dir\tfile\tfile…`.

**Steps 4 and 5.** `scripts/static-server.mjs` serves `vendor/site/` by path only. It sends no COOP/COEP headers, logs every request and has an optional fixed delay. `run.mjs` does the following for each project:
- a cold compile in a fresh browser context, with an empty HTTP cache, a new worker and empty engine caches;
- saves the list of tree files it fetched;
- runs a second cold compile in another fresh context, fetching that list in parallel (16 lanes) and registering it with `write_texlive_remote_files` before compiling.

Counts come from the worker's own log and are checked against the server's log. PDF text is checked with `pdftotext`. Compiles are a single TeX pass (`rerun: false`); later passes hit the in-memory cache and fetch nothing.

**Runs**
- Same origin.
- Tree on a second origin (port 5185, CORS `*`).
- 50 ms simulated round trip on every tree response.
- Unpruned-tree control.
- Firefox.
- Projects: `packages` (pdfLaTeX: `tikz` with two libraries, `siunitx`, `booktabs`, `listings`, T1 fonts); `fonts` (XeLaTeX: TeX Gyre Pagella by file name, Libertinus Serif by family name); plus an extra `beamer` deck (Madrid theme, TikZ, booktabs) to see a heavier class.

**Step 6.** R2 pricing from <https://developers.cloudflare.com/r2/pricing/>, public-bucket rules from <https://developers.cloudflare.com/r2/buckets/public-buckets/>, the CORS format from <https://developers.cloudflare.com/r2/buckets/cors/>, and default cache behaviour from <https://developers.cloudflare.com/cache/concepts/default-cache-behavior/>. All read on 2026-11-29.

## Numbers

### Tree

| | Bytes | Files |
|---|---:|---:|
| Download (`texmf-dist.tar.zst`) | 1,443,469,895 | 1 |
| Extracted, before pruning | 3,760,384,132 | 180,816 |
| After pruning | 3,292,771,507 | 155,957 |

Pruning saves 12.4% of the bytes. Almost everything left is fonts the engines can use.

Size by top-level folder (MB = 10^6 B):

| Folder | Before | After | Files before / after |
|---|---:|---:|---:|
| fonts/ | 2,965.6 | 2,685.1 | 136,454 / 126,068 |
| tex/ | 632.5 | 556.1 | 32,615 / 28,488 |
| texmf-var/ | 86.6 | 0 | 84 / 0 |
| bibtex/ | 29.2 | 29.2 | 499 / 499 |
| metapost/ | 14.7 | 14.7 | 604 / 604 (kept: LuaLaTeX's mplib reads it) |
| tex4ht/ | 13.2 | 0 | 9,266 / 0 |
| dvips/ | 7.0 | 7.0 | 205 / 205 |
| ls-R | 4.5 | 0 | 1 / 0 |
| xindy/, asymptote/, omega/, metafont/, pbibtex/ | 6.5 | 0 | 957 / 0 |
| busytex-fontindex.txt | 0.4 | 0.4 | 1 / 1 (kept: XeTeX needs it) |
| web2c/, makeindex/, dvipdfmx/, others | 0.3 | 0.3 | small |

Largest subfolders, all kept: `fonts/type1` 759.3, `fonts/tfm` 587.5, `fonts/truetype` 512.0, `fonts/opentype` 501.3, `tex/latex` 399.9, `fonts/vf` 202.5, `tex/generic` 74.1 MB.

Largest removals:
- `fonts/afm` 205.5 MB (no engine reads AFM)
- `texmf-var` 86.6 MB (native formats and caches; the engine uses its own from `texlive-basic.data`)
- `fonts/source` 71.4 MB (METAFONT sources; `mktexpk` cannot run: no `fork()`)
- `tex/context` 70.4 MB (no luametatex in the build)
- `tex4ht` 13.2 MB
- `tex/latex-dev` 6.0 MB

The full list with reasons is in `results/tree.json` and `scripts/prune.mjs`.

**Control run.** The unpruned tree produced exactly the same lookup sequence and resolved paths for all three projects (`results/fetches-unpruned.json`).

### Index (pruned tree; `results/index.json`)

| Format | Raw | gzip -9 | Brotli q11 |
|---|---:|---:|---:|
| Line format (shipped) | 3,882,928 B | **535,151 B** | **344,210 B** |
| Same data as JSON `{name: path}` | 11,984,652 B | 1,040,009 B | 624,935 B |
| Unpruned tree, line format | 4,318,993 B | 616,685 B | 394,848 B |

- It covers 7,109 directories and 155,957 files.
- Basenames that occur in more than one folder: **64 after pruning, 606 before.** Most of the 606 come from `tex/latex-dev` and `tex/context`.
- The index is far below the 5 MB split threshold, so it is not split. A split by kind, for reference: tex/bib/makeindex 114 KB Brotli, fonts 226 KB, other 4 KB.
- Load time in the worker: about 73 ms locally, covering fetch, gunzip (`DecompressionStream`) and parsing into a 155,821-key `Map`.

### Cold compile, files from the static tree (Chromium, same origin, `results/fetches.json`)

| Project | Tree fetches | Tree bytes | Misses answered by index (0 requests) | Server 404s | One at a time? |
|---|---:|---:|---:|---:|---|
| packages / pdfLaTeX | **79** | 2,710,439 | 14 | 0 | yes, 0 overlaps |
| fonts / XeLaTeX | **11** | 2,507,518 | 7 | 0 | yes, 0 overlaps |
| beamer / pdfLaTeX (extra) | **124** | 1,736,362 | 13 | 0 | yes, 0 overlaps |

What the fetches are:
- **packages:** 74 TeX inputs (2.10 MB), 4 Type 1 `.pfb` (cm-super, 0.61 MB), 1 `.enc`.
- **fonts:** 4 TeX inputs (0.54 MB, of which `busytex-fontindex.txt` is 374,619 B) and 7 `.otf` (1.96 MB). The 7 `.otf` are 3 Pagella faces plus 4 Libertinus faces: fontspec probes bold and italic of a family it loads by name.
- **beamer:** 122 TeX inputs, 2 `.tfm`.

**Bytes every cold session pays before any tree file, from the server log:**

| File | Bytes |
|---|---:|
| `busytex.wasm` | 32,507,525 |
| `texlive-basic.data` | 92,785,062 |
| `texlive-basic.js` | 2,091,651 (requested **twice**) |
| `busytex.js` | 271,047 |
| Worker and pipeline scripts | about 52 KB |
| Index | 535,151 |

That totals about 130.3 MB. All of it is static, so this is a load-time figure for spike 1, not a lookup cost.

Other observations:
- `crossOriginIsolated` was `false` in every run, and everything worked.
- The tree on a second origin, answering only `Access-Control-Allow-Origin: *`, gave identical counts. These plain GETs send no preflight.
- Firefox gave identical counts and correct PDFs for all three projects. Its one console error is an unlabelled `JSHandle@object` during a prefetch run.

### Prefetch (step 5)

Round trips during the compile went from N to **0** in every project: 79 to 0, 11 to 0, 124 to 0. The prefetch itself is N requests in parallel.

| Project | Local (0 ms added): compile without → with prefetch | Prefetch phase | 50 ms simulated RTT: compile without → prefetch + compile |
|---|---|---:|---|
| packages | 700 → 521 ms | 32 ms | **4,853 ms → 740 + 577 = 1,317 ms** |
| fonts | 1,260 → 1,352 ms | 13 ms | 1,878 ms → 113 + 1,174 = 1,287 ms |
| beamer | 1,061 → 808 ms | 43 ms | **7,581 ms → 1,098 + 782 = 1,880 ms** |

With 50 ms added, the time the engine spent blocked in fetches was 4,219 ms for `packages` (79 × about 53 ms) and 6,627 ms for `beamer` (124 × about 53 ms). So the cold cost without prefetch is close to **N × RTT**.

The prefetch phase at 50 ms (740 ms for 79 files) is close to ⌈79/6⌉ × 50 ms. That fits Chrome's 6-connections-per-host limit on this HTTP/1.1 test server; this is an inference from the numbers, not measured separately. Over HTTP/2 or HTTP/3, which a Cloudflare custom domain serves, all lanes share one connection, so a prefetch should approach one RTT plus transfer time. That is not measured here.

**Extrapolation for real R2** (not measured here):
- Cold, no prefetch: about N × (RTT + per-file time). At a 30 ms edge RTT, `packages` would add about 2.4 s and `beamer` about 3.7 s.
- With a prefetch list: about a few RTTs plus about 1.7 to 2.7 MB of transfer.

### Hosting price (step 6)

R2 rates as read on 2026-11-29:
- Free each month: 10 GB-month of storage, 1 M Class A operations, 10 M Class B operations.
- Beyond that: $0.015 per GB-month, Class A $4.50 per million, Class B $0.36 per million.
- Egress is free.
- `GetObject` is Class B; `PutObject` is Class A.

What follows for this tree:
- **Storage:** the pruned tree (3.29 GB) fits the free 10 GB, and so does the unpruned tree (3.76 GB). With engine assets (`texlive-basic` 93 MB, wasm 33 MB, and if needed `texlive-recommended` 201 MB and `texlive-extra` 342 MB) it is about 3.9 GB, still free. The same tree stored at three TeX Live versions at once would be about 10 GB and cross the limit. Each extra GB-month is $0.015.
- **Class A:** one full upload is 155,957 `PutObject` calls, about 16% of the monthly free Class A allowance.
- **Class B:** a cold `beamer` compile is 124 `GetObject` calls if it misses Cloudflare's cache. 10 M free Class B calls cover about 80,000 such cold compiles a month. Beyond that the cost is $0.36 per million.

`scripts/upload-r2.example.sh` (not run) holds the upload with a versioned prefix, `Cache-Control: immutable`, CORS, and the cache rule that is needed (see below).

## What surprised us

1. **Siglum's "static hosting alone cannot provide on-demand packages" is about their design, not about static hosting.** Siglum's proxy routes (`/api/fetch/<pkg>`, `/api/texlive/<pkg>`, `/api/ctan-pkg/<pkg>`, per `docs/self-hosting.md` and `docs/ctan-proxy.md` at commit 328cd9f) work per package. On request they download upstream TeX Live or CTAN archives (`.tar.xz`, `.zip`), unpack and normalize them, and resolve them through a server-side "file index for fast reverse lookups". That needs a server because the source is upstream archives, not extracted files. If we pre-extract the whole tree once and ship the reverse index to the client (535 KB), the server's job disappears. This spike shows that working with BusyTeX's per-file hook. The claim would hold for an open-ended source that is not mirrored, such as newer CTAN releases than the tree's.
2. **TeXlyre's own lookup server is a thin wrapper over a filename index.** `server.py` is a `{lowercased basename: path}` dict built by `os.walk`, plus a suffix fallback per format. It takes the *first* `os.walk` hit for duplicate names, which depends on directory order. In the unpruned tree, `tex/latex-dev` (LaTeX pre-releases with the same names as `tex/latex/base`) could win. Removing `latex-dev` and `context` cut ambiguous names from 606 to 64.
3. **There is no parallelism inside a compile.** The hook is a synchronous XHR inside the engine's call stack, so a cold compile costs one full round trip per new file. Only a prefetch list (known in advance, or saved from the last compile) gets parallel fetches. Changing that would need an async build (Asyncify or JSPI), which is a WASM rebuild. For the product: save each project's fetch list with the project, prefetch it when the project opens, and keep fetched files in a persistent browser cache (Cache API or OPFS) that is re-registered with `write_texlive_remote_files`. The engine's own cache is MEMFS and dies with the worker.
4. **The index saves round trips a server would cost.** Each project had 7 to 14 "file not found" lookups, such as `lstlocal.cfg`, `.fontspec` files and `.vf` probes. A lookup server answers each with a 404 round trip; the index answers them in microseconds.
5. **Cloudflare does not cache most TeX files by default.** Its default cache list includes `.otf`, `.ttf` and `.gz`, but not `.sty`, `.tex`, `.tfm`, `.pfb`, `.enc` or `.cfg`. Without a Cache Rule marking the TeX hostname "eligible for cache", nearly every cold-compile fetch goes to R2 and counts as Class B.
6. **Pruning barely helps.** 88% of the tree is fonts (`type1`, `tfm`, `truetype`, `opentype`, `vf`) that the engines can load. The free storage tier, not pruning, is what makes the cost zero.
7. **XeLaTeX font lookup by family name costs more than the font.** It fetches the 375 KB `busytex-fontindex.txt` once per session, and fontspec then pulls 4 faces of the family (1.30 MB) to load one regular face.
8. **Smaller findings.**
   - `texlive-basic.js` (2.09 MB) is requested twice per session: once by the pipeline's package resolver and once by the script loader.
   - The hook rejects any name containing `/`, so `\input{dir/file}` cannot reach a file in the tree that is outside the preloaded bundle. Not tested.
   - The npm wrapper hard-codes the worker file name.

## Steps only the user can do

1. Create an R2 bucket and an R2 API token, and connect a custom domain on Cloudflare (r2.dev is rate-limited and uncached).
2. Add a Cache Rule for that hostname ("Eligible for cache", respect origin `Cache-Control`).
3. Run `scripts/upload-r2.example.sh` with `BUCKET`, `APP_ORIGIN` and an `rclone` remote named `r2`. Expect about 156k objects and 3.3 GB.
4. Measure real latency: run `node run.mjs --texmf-base https://<domain>/<prefix>/texmf/ --out fetches-r2.json`.
   Run it twice: once with a cold Cloudflare cache, once with a warm one. Record per-file time, which is `localFetchMs` divided by the fetch count, and the prefetch phase time over HTTP/2.
5. After a week of real use, read the Class B operation count in the R2 dashboard.

## How to rerun

```sh
cd spikes/texlive-hosting
pnpm install
node scripts/fetch-tree.mjs        # ~1.45 GB into ~/.cache/texwasm-spikes/, extracts to vendor/texmf-dist
node scripts/prune.mjs             # vendor/texmf-pruned + results/tree.json
node scripts/build-index.mjs       # vendor/site/ + results/index.json
node run.mjs                       # results/fetches.json (port 5184)
node run.mjs --cross-origin --out fetches-cross-origin.json   # tree on port 5185
node run.mjs --delay 50 --out fetches-delay50.json            # 50 ms per tree response
node run.mjs --firefox --out fetches-firefox.json
# control: node scripts/build-index.mjs texmf-dist && node run.mjs --out fetches-unpruned.json && node scripts/build-index.mjs
```
