# First-visit sizes

Measured by the `check` script of `infra/texlive` (`cd infra/texlive && bun run check`) on 2026-11-29, manifest version
`tl2026.1.0-b63c4427d457`. Each row is one first-ever visit: a fresh headless
Chromium context (empty HTTP cache, new worker), the assets loaded cross-origin
from `serve` on port 5190, and one engine pass. Bytes come from the asset
server's request log. "Brotli" is what went over the wire: `serve` sends every
file Brotli-compressed (q11) except the index, which is stored as gzip.

## Totals per engine

| Case | Requests | Tree fetches | Raw bytes | Brotli bytes |
|---|---:|---:|---:|---:|
| pdfLaTeX, hello world | 14 | 4 | 76,262,282 | **25,394,628** |
| XeLaTeX, hello world | 20 | 10 | 76,443,091 | **25,439,918** |
| LuaLaTeX, hello world | 71 | 61 | 81,056,052 | **26,082,294** |
| XeLaTeX, `\setmainfont{Libertinus Serif}` | 32 | 22 | 78,424,258 | 26,380,896 |
| LuaLaTeX, `\setmainfont{Libertinus Serif}` | 84 | 74 | 82,574,693 | 26,931,058 |

Target: a first pdfLaTeX hello world transfers at most 45 MB Brotli. Measured:
25.4 MB. For comparison, the stock `texlive-basic` bundle alone is 92.8 MB raw,
and `texlive-recommended` is 201 MB raw, 146 MB Brotli.

## By part (pdfLaTeX hello world)

| Part | Requests | Raw | Brotli |
|---|---:|---:|---:|
| `manifest.json` | 1 | 1,102 | 334 |
| `engine/` (wasm 32.5 MB raw / 8.4 MB br, plus JS) | 5 | 32,821,649 | 8,429,337 |
| `index/texmf-index.txt.gz` | 1 | 535,151 | 535,151 |
| `core/` (`core.data`, and `core.js` twice) | 3 | 42,809,374 | 16,386,323 |
| tree files | 4 | 95,006 | 43,483 |

`core.js` is requested twice by the check worker because the stock pipeline's
package resolver fetches the loader text a second time; the compiler adapter
passes an empty resolver list and avoids that (6.6 KB raw).

## Inside the core (42.8 MB raw, 16.4 MB Brotli as one file)

Brotli q9 per file, measured separately:

| File | Raw | Brotli | Why it is in the core |
|---|---:|---:|---|
| `/texlive/icudt78l.dat` | 21.95 MB | 7.09 MB | XeTeX opens it from `ICU_DATA`; without it XeLaTeX stops with "internal error; cannot read font names" (measured) |
| `xelatex.fmt` | 5.95 MB | 3.82 MB | opened by absolute path (`--fmt`) |
| `luahblatex.fmt` | 5.65 MB | 3.11 MB | opened by absolute path (`--fmt`) |
| `pdflatex.fmt` | 3.37 MB | 3.32 MB | opened by absolute path (`--fmt`) |
| `pdftex.map` | 5.54 MB | 0.37 MB | updmap output, only in `texmf-var` |
| `luaotfload-names.lua.gz` | 0.25 MB | 0.25 MB | luaotfload opens it from `TEXMFCACHE` by path |
| configuration, `ls-R`, language files | < 0.1 MB | | see `scripts/build-core.mjs` |

## Biber (loaded only when a `.bcf` appears)

| File | Raw | Brotli |
|---|---:|---:|
| `biber/biber.wasm` | 9,644,474 | 2,187,134 |
| `biber/biber.data` | 21,079,910 | 9,361,817 |
| `biber/biber.js` | 1,069,103 | 197,665 |

Exact Brotli sizes for every asset are in `vendor/site/manifest.json` under `sizes`.

## Tree

| | Bytes | Files |
|---|---:|---:|
| Archive (`texmf-dist.tar.zst`) | 1,443,469,895 | 1 |
| Extracted | 3,760,384,132 | 180,816 |
| Pruned (served as `texmf/`) | 3,292,771,507 | 155,957 |
| Index, gzip -9 | 535,151 | 7,109 directories |
