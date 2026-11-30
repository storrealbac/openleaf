#!/usr/bin/env bash
# WRITTEN, NEVER RUN. Installs the output of build.sh where infra/texlive reads the engine from.
#
#   infra/engine-build/install-output.sh <out folder> [--tag <name>] [--force] [--dry-run]
#
# <out folder>  build.sh's $WORK/out (for RUN-LOCAL.md: ~/engine-work/out)
# --tag         the folder name under the TeX asset cache (default: openleaf-noluatex-<first 12 hex of
#               the new busytex.wasm's SHA-256>). infra/texlive/scripts/lib.mjs ENGINE_TAG must then name it.
# --force       overwrite files that already exist there (refused otherwise)
# --dry-run     print what would be copied, copy nothing
#
# Where things go, and why there: infra/texlive never reads the engine from the repository or from
# the npm package texlyre-busytex (libs/compiler-busytex only declares it; nothing imports its files).
# scripts/fetch.mjs downloads the engine release into the shared cache
#   ${TEXWASM_CACHE:-~/.cache/texwasm-spikes}/<ENGINE_TAG>/
# and every later step reads it there by file name (lib.mjs cachedEngineFile):
#   build-manifest.mjs  links engine/ and biber/ of vendor/site/ to those files
#   build-core.mjs      cuts vendor/site/core/core.data out of texlive-basic.{js,data}
# So installing = filling a new cache folder with the same file names; switching = changing ENGINE_TAG
# (a one-line change for the other agent, listed in README.md) and running prepare-assets. The stock
# folder is left untouched, so going back is changing ENGINE_TAG back.
set -euo pipefail

usage() { sed -n '2,10p' "$0"; exit 2; }
OUT=""
TAG=""
FORCE=0
DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG=${2:?--tag needs a name}; shift 2 ;;
    --force) FORCE=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage ;;
    -*) echo "unknown option $1" >&2; usage ;;
    *) [ -z "$OUT" ] || usage; OUT=$1; shift ;;
  esac
done
[ -n "$OUT" ] || usage
[ -d "$OUT" ] || { echo "install-output: no folder $OUT" >&2; exit 1; }

# The files infra/texlive/scripts/lib.mjs names: ENGINE_FILES, BIBER_FILES, BASIC_FILES, plus the record.
FILES=(busytex.js busytex.wasm busytex_pipeline.js busytex_worker.js busytex_biber.js
       biber.js biber.wasm biber.data
       texlive-basic.js texlive-basic.data
       versions.txt)
OPTIONAL=(build-info.txt SHA256SUMS)

for f in "${FILES[@]}"; do
  [ -s "$OUT/$f" ] || { echo "install-output: $OUT/$f is missing or empty; nothing installed" >&2; exit 1; }
done

# Refuse an engine that still holds LuaTeX: a quick check of three strings (check-output.mjs does the full one).
for s in 'This is LuaHBTeX, Version' 'luaopen_' 'luahblatex'; do
  if grep -qaF -- "$s" "$OUT/busytex.wasm"; then
    echo "install-output: busytex.wasm contains \"$s\": this is not the engine without LuaTeX; nothing installed" >&2
    exit 1
  fi
done
grep -qaF -- 'This is pdfTeX, Version' "$OUT/busytex.wasm" || { echo "install-output: busytex.wasm has no pdfTeX banner" >&2; exit 1; }
grep -qaF -- 'This is XeTeX, Version' "$OUT/busytex.wasm" || { echo "install-output: busytex.wasm has no XeTeX banner" >&2; exit 1; }

WASM_SHA=$(sha256sum "$OUT/busytex.wasm" | cut -d' ' -f1)
TAG=${TAG:-openleaf-noluatex-${WASM_SHA:0:12}}
case "$TAG" in */*|.*|"") echo "install-output: bad tag $TAG" >&2; exit 1 ;; esac
CACHE=${TEXWASM_CACHE:-$HOME/.cache/texwasm-spikes}
DEST=$CACHE/$TAG
STOCK_TAG=build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1
[ "$TAG" != "$STOCK_TAG" ] || { echo "install-output: refusing to write into the stock engine's folder $STOCK_TAG" >&2; exit 1; }

# Refuse to overwrite without --force.
existing=()
for f in "${FILES[@]}" "${OPTIONAL[@]}"; do
  [ -e "$DEST/$f" ] && existing+=("$f")
done
if [ ${#existing[@]} -gt 0 ] && [ "$FORCE" != 1 ]; then
  echo "install-output: $DEST already holds: ${existing[*]}" >&2
  echo "install-output: pass --force to overwrite, or --tag <other name>" >&2
  exit 1
fi

echo "installing into $DEST"
printf '%-22s %14s  %s\n' file bytes sha256
[ "$DRY" = 1 ] || mkdir -p "$DEST"
for f in "${FILES[@]}" "${OPTIONAL[@]}"; do
  [ -e "$OUT/$f" ] || continue
  size=$(stat -c %s "$OUT/$f")
  sum=$(sha256sum "$OUT/$f" | cut -d' ' -f1)
  printf '%-22s %14s  %s\n' "$f" "$size" "$sum"
  if [ "$DRY" != 1 ]; then
    cp -f "$OUT/$f" "$DEST/$f.part.$$"
    mv -f "$DEST/$f.part.$$" "$DEST/$f"
  fi
done

if [ "$DRY" = 1 ]; then echo "(dry run: nothing copied)"; exit 0; fi
# Check what landed.
for f in "${FILES[@]}"; do
  cmp -s "$OUT/$f" "$DEST/$f" || { echo "install-output: $DEST/$f differs from $OUT/$f after copying" >&2; exit 1; }
done

cat <<EOF

Installed. Next (by hand, or by the agent that switches the app; see README.md, "After the build"):
  1. infra/texlive/scripts/lib.mjs: ENGINE_TAG = '$TAG'
  2. infra/texlive/scripts/build-core.mjs: drop luahblatex.fmt (and the other LuaTeX-only core files) from CORE,
     or build-core stops with "not in texlive-basic: .../luahblatex.fmt"
  3. pnpm --filter @infra/texlive prepare-assets   (fetch.mjs finds every file in the cache and downloads nothing)
  4. node infra/engine-build/check-output.mjs "$DEST"
To go back: ENGINE_TAG = '$STOCK_TAG' and prepare-assets again.
EOF
