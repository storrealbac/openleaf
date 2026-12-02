# First visit: bytes and seconds to the first PDF

Measured 2026-11-29 with `node apps/web/scripts/measure-first-visit.mjs` against the
built app (`serve-build.mjs` on 5201) and the real TeX assets (manifest
`tl2026.1.0-b63c4427d457`), headless Chromium, a fresh profile each run. The
script opens `/projects`, creates a blank project (pdfLaTeX, `\maketitle` only)
and stops the clock when the compile status reports `ok`. Then it reloads and
measures the reopened project's first compile.

Bytes are what the browser received (headers plus compressed bodies), from the
page and its workers. Both asset servers send Brotli.

| Case | Seconds to first PDF | Bytes | Requests | One-at-a-time tree fetches |
|---|---|---|---|---|
| No delay (asset server on 5190) | 2.2 | 27.7 MB (app 2.2, TeX assets 25.5) | 50 | 12 |
| 50 ms per response (`serve --delay 50` on 5192), run 2 | 3.2 | 27.7 MB (app 2.2, TeX assets 25.5) | 50 | 12 |
| 50 ms per response, run 3 | 3.1 | 27.7 MB | 50 | 12 |
| Reload, 50 ms (project reopened, first compile) | 1.6 to 1.8 | 27.6 MB | 31 | 0 |

Notes:

- The very first run against the new 5192 server took 160.6 s. That server
  Brotli-compresses each file at quality 11 on its first request and caches the
  result (`vendor/.br-cache/`), so it spent the time compressing the 75 MB engine
  and core bundle. Runs 2 and 3 are the representative numbers. A real host
  (R2) serves precompressed or uncompressed files and has no such cost.
- The reload downloads the engine again because the local asset servers send
  `cache-control: no-store`. With the immutable cache headers the R2 upload sets
  (`infra/release/upload-r2.mjs`), the reload would fetch close to nothing.
  The reload's compile still made 0 one-at-a-time fetches: the TeX Live files came
  from the Cache API and the project's saved prefetch list.
- The app's own 2.2 MB includes the bundled i18n catalogs for the prerendered
  pages and PDF.js; it was not optimized in this task.
- Times are on localhost: they show the engine start-up and compile cost, not a
  real network. At a real connection's bandwidth the 25.5 MB of TeX assets
  dominate (about 20 s at 10 Mbit/s); the engine download progress is shown in the
  PDF pane during that time.

## A report with TikZ on the published host (2026-12-02)

A 12-page report (article, Babel Spanish, T1 fonts, amsmath, algorithms, TikZ with six
libraries, hyperref), imported as a zip into a fresh profile of headless Chromium, TeX
files from `openleaf-tex.seba.zip` over a connection with a 160 ms round trip. The first
compile reads 216 tree files.

| Build | Seconds to the first PDF | Of which pass 1 | One-at-a-time tree fetches | Tree files requested |
|---|---|---|---|---|
| Before (`61cd07c`), files not yet in Cloudflare's cache | 103.1 | 95.7 | 211 | 216 |
| Before, the same files now in Cloudflare's cache | 62.8 | 53.1 | 211 | 216 |
| With the recorded package files requested ahead | 12.6 | 4.3 | 9 | 253 |

The engine's own download is 7 to 8 s of each row. A recompile takes 0.9 s in all three.
