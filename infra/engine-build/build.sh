#!/usr/bin/env bash
# WRITTEN, NEVER RUN. Draft for a build machine (see README.md).
# Do not run this on the development computer: it downloads about 7 GB, needs
# about 60 GB of disk and keeps 4 cores busy for about an hour.
#
# Builds the TeX engine the app uses today (TeXlyre BusyTeX, release
# build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1) from its
# sources, following upstream's CI workflow build-wasm.yml step by step, with
# every download pinned and checked. Meant to run inside the container of
# ./Dockerfile (Emscripten 5.0.4); writes everything under $WORK (default /work).
#
# Output: $WORK/out/  busytex.{js,wasm}, busytex_{pipeline,worker,biber}.js,
#         biber.{js,wasm,data}, texlive-basic.{js,data}, versions.txt,
#         SHA256SUMS, build-info.txt
#
# Environment:
#   WORK=/work             where everything goes
#   RECIPE_SHA256=<hex>    expected SHA-256 of the recipe archive (unknown when written:
#                          leave empty on the first run, then record the printed value)
#   ISO_URL=<url>          the TeX Live 2026 ISO (default: CTAN; after TeX Live 2027 is
#                          out, the historic archive, see README.md)
#   KEEP_SOURCES=1         keep the ISO and its extracted repository (differs from upstream's CI)
set -euo pipefail

WORK=${WORK:-/work}
RECIPE_COMMIT=46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86
RECIPE_URL=https://codeload.github.com/TeXlyre/texlyre-busytex-build/tar.gz/$RECIPE_COMMIT
RECIPE_SHA256=${RECIPE_SHA256:-}
# Upstream fetches the branch archive refs/heads/tags/texlive-2026.0; this is the commit it points to.
TEXLIVE_COMMIT=f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d
TEXLIVE_URL=https://codeload.github.com/TeX-Live/texlive-source/tar.gz/$TEXLIVE_COMMIT
ISO_URL=${ISO_URL:-https://mirror.ctan.org/systems/texlive/Images/texlive2026.iso}
GH=https://github.com/TeXlyre/texlyre-busytex-build/releases/download
NATIVE_TAG=build_native_65ee595ef82aa3dd324db210cd0d2827cc0d426e_31380263152_1
FONTS_TAG=texlive-full-2026.1.0
BIBER_TAG=build_biber_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31801675700_21
EXPECTED_EMSCRIPTEN=5.0.4

# SHA-256 of release assets, as GitHub's release API reports them (read 2026-11-30).
declare -A SHA=(
  [native/busytex]=bb1ceebf056fe84dee0dfa4b5c7900cdc5b35375d0b94eb7970eeb2d22e9d980
  [native/busytex.tar]=bddb19bb7ad386b429b15dcbc2bca0fb37c8191236434fe6f501fa770a96f0f2
  [native/ctangle]=91adc69dc6dd1b683edc0fc1ade539e059d4078e0a9a6acd0e6b1faa615a1c8a
  [native/ctangleboot]=85333e28f9f9523e87cd91da14cf83b1f2516b73252310bd362b936f8f198d86
  [native/otangle]=63226eedb465ae051d1d6673d74827d6163d004d4d2799abfb532b1df85b5774
  [native/tangle]=39d530f1ff639ad066ab9b8c49ca1b01e81613f06fe2c15cda7a61604546a183
  [native/tangleboot]=5eff00e7ccfe461f737190061ca355e23d17e89e1215e665066150810a370df4
  [native/tie]=47ddb74f650b47f558362a84aa20b36004e536a2d606bd1933b075817546fb59
  [native/fixwrites]=e6f7690df23f1e527bab7b1191398eba76cf2847eb070c5411642152af2e8c70
  [native/makecpool]=f581ce2dda45e355d1d9437bf56b20a79f51ae0172b27e65201b04c2dcb9f02b
  [native/splitup]=3ec7e1f7474fa5ef2f8e6b3c219227d82ff7c4420e3ab7725fdd4697956ba452
  [native/web2c]=b6fa26355ed927e6a9956b970f666614ba44eaf796b94b16b51a047d74ad7627
  [fonts/pdftex.map]=fa308280648c0cd8bb271b3526f176d975801f16fb7cb33fa2ebfa5414163252
  [fonts/luaotfload-names.lua.gz]=59da66975a7c04271d63f18e73796cee991d21378230b620864e6e904f093937
  [biber/biber.js]=f097b241ec1dfaff8c43b7c3e242a85c535d4a24b6252288da869d1a8b465c08
  [biber/biber.wasm]=6c2ddccf3b95e06b419d4aee5f88ef10ddec658ce760fabb34d7145371ff18c5
  [biber/biber.data]=9ea1357e6180477479b5edfe17538ba655ebebc03142a195d85fb1d47899df21
  [fontconfig]=dbabc038d41cfc3f14da1b173ae103ba7cc678efb17e091b9e801c6286b3f684
)
# The engine in use today, to compare with at the end (not a pass/fail check).
STOCK_WASM_SHA256=8d1988fc58cd1611c3cbd6bd986c3e607e5ff44f1d94252207ff7aae4cee72e0
STOCK_JS_SHA256=875b87795162cb26b15bd93cffa2e8739bcb900d623ab904029b39402508a1a4

SRC=$WORK/src            # upstream's recipe checkout; the Makefile runs here
DL=$WORK/downloads       # every download, checked
OUT=$WORK/out
LOG=$WORK/build-info.txt

step() { printf '\n==== %s  [%s]\n' "$*" "$(date -u +%H:%M:%S)" | tee -a "$LOG"; }
die() { echo "build.sh: $*" >&2; exit 1; }

# fetch URL DEST [SHA256]: download once (to DEST.part, then rename), check the hash if given.
fetch() {
  local url=$1 dest=$2 want=${3:-}
  mkdir -p "$(dirname "$dest")"
  if [ ! -s "$dest" ]; then
    curl -fL --retry 3 -o "$dest.part" "$url"
    mv "$dest.part" "$dest"
  fi
  local got
  got=$(sha256sum "$dest" | cut -d' ' -f1)
  if [ -n "$want" ] && [ "$got" != "$want" ]; then die "SHA-256 mismatch for $url: $got, expected $want"; fi
  echo "sha256 $got  $url" >> "$LOG"
}

mkdir -p "$WORK" "$DL" "$OUT"
: > "$LOG"

step "0. Toolchain"
emver=$(emcc --version | head -1)
echo "$emver" | tee -a "$LOG"
echo "$emver" | grep -q " $EXPECTED_EMSCRIPTEN " || die "expected Emscripten $EXPECTED_EMSCRIPTEN"
{ uname -a; nproc; free -g; df -h "$WORK"; dpkg-query -W -f '${Package} ${Version}\n' icu-devtools texlive-binaries gperf 2>/dev/null || true; } >> "$LOG"

step "2. Recipe (texlyre-busytex-build $RECIPE_COMMIT)"
fetch "$RECIPE_URL" "$DL/recipe.tar.gz" "$RECIPE_SHA256"
if [ ! -f "$SRC/Makefile" ]; then
  mkdir -p "$SRC"
  tar -xzf "$DL/recipe.tar.gz" -C "$SRC" --strip-components=1
fi
cd "$SRC"

step "3. Native build tools ($NATIVE_TAG)"
# Pre-place and check them; make download-native then skips existing files (wget -nc)
# and only sets modes and links the host's icupkg and pkgdata.
for f in busytex busytex.tar; do
  fetch "$GH/$NATIVE_TAG/$f" "build/native/$f" "${SHA[native/$f]}"
done
for f in ctangle otangle tangle tangleboot ctangleboot tie; do
  fetch "$GH/$NATIVE_TAG/$f" "build/native/texlive/texk/web2c/$f" "${SHA[native/$f]}"
done
for f in fixwrites makecpool splitup web2c; do
  fetch "$GH/$NATIVE_TAG/$f" "build/native/texlive/texk/web2c/web2c/$f" "${SHA[native/$f]}"
done
make URLRELEASE="$GH/$NATIVE_TAG" download-native

step "4. TeX Live sources (texlive-source $TEXLIVE_COMMIT), expat, fontconfig; XeTeX font-index patch"
# The fontconfig archive is checked before make extracts it from the same URL (make re-downloads;
# this only proves the URL still serves the expected bytes).
fetch "$GH/fontconfig-2.13.96/fontconfig-2.13.96.tar.gz" "$DL/fontconfig-2.13.96.tar.gz" "${SHA[fontconfig]}"
fetch "$TEXLIVE_URL" "$DL/texlive-source.tar.gz"
fetch "https://github.com/libexpat/libexpat/releases/download/R_2_5_0/expat-2.5.0.tar.gz" "$DL/expat-2.5.0.tar.gz"
make URL_texlive="$TEXLIVE_URL" EMSCRIPTEN_VERSION="$EXPECTED_EMSCRIPTEN" source/texlive.txt build/versions.txt

step "5. TeX Live 2026 ISO"
mkdir -p source
iso=source/texlive2026.iso
if [ ! -s "$iso" ]; then
  curl -fL --retry 3 -o "$DL/texlive2026.iso.sha512" "$ISO_URL.sha512"
  curl -fL --retry 3 -o "$iso.part" "$ISO_URL"
  mv "$iso.part" "$iso"
  want=$(cut -d' ' -f1 "$DL/texlive2026.iso.sha512")
  got=$(sha512sum "$iso" | cut -d' ' -f1)
  [ "$got" = "$want" ] || die "SHA-512 mismatch for the ISO"
  echo "sha512 $got  $ISO_URL" >> "$LOG"
fi
make source/texmfrepo.txt

step "6. Install TeX Live trees (basic, recommended, extra)"
make build/texlive-basic.txt build/texlive-recommended.txt build/texlive-extra.txt

step "7. Font assets ($FONTS_TAG); drop the ISO and its repository as upstream's CI does"
for f in pdftex.map luaotfload-names.lua.gz; do
  fetch "$GH/$FONTS_TAG/$f" "build/fontassets/$f" "${SHA[fonts/$f]}"
done
make install-font-assets
if [ "${KEEP_SOURCES:-0}" != 1 ]; then rm -rf source/texmfrepo source/texlive2026.iso; fi

step "8. Engine: make wasm (about 41 min at -j4 on upstream's CI)"
make wasm

step "9. Data packages and wasm-built formats"
make build/wasm/texlive-basic.js
make build/wasm/texlive-recommended.js
make build/wasm/texlive-extra.js

step "10. Biber: the pinned release (rebuild instead: see README.md, step 10)"
for f in biber.js biber.wasm biber.data; do
  fetch "$GH/$BIBER_TAG/$f" "build/wasm/$f" "${SHA[biber/$f]}"
done

step "9b/11. dist, postbuild formats, upstream smoke test (order as in build-wasm.yml)"
make dist-wasm
make wasm-postbuild-hyphenation-fmt
make smoke-wasm

step "12. Collect, checksum, compare"
for f in busytex.js busytex.wasm texlive-basic.js texlive-basic.data; do cp "build/wasm/$f" "$OUT/"; done
for f in busytex_pipeline.js busytex_worker.js busytex_biber.js; do cp "web/$f" "$OUT/"; done
for f in biber.js biber.wasm biber.data; do cp "build/wasm/$f" "$OUT/"; done
cp build/versions.txt "$OUT/"
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const d = readFileSync(process.argv[1]);
  let i = 8; const out = [];
  const leb = () => { let v = 0, s = 0, b; do { b = d[i++]; v += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return v; };
  while (i < d.length) { const id = d[i++]; const n = leb(); out.push(`section ${id}: ${n} B`); i += n; }
  console.log(out.join("\n"));
' "$OUT/busytex.wasm" | tee -a "$LOG"
node -e '
  const m = require(process.argv[1]);
  m({ noInitialRun: true, locateFile: (f) => process.argv[2] + "/" + f, print: () => {}, printErr: () => {} })
    .then((M) => { console.log("applets (callMain without arguments):"); M.callMain([]); });
' "$OUT/busytex.js" "$OUT" | tee -a "$LOG" || echo "applet listing failed (non-fatal)" | tee -a "$LOG"
for s in "return KPSE_REMOTE.dir + '/' + format + '_' + safe;" "603979776;"; do
  printf 'engine-patch.ts anchor %s: %s\n' "$s" "$(grep -cF "$s" "$OUT/busytex.js")" | tee -a "$LOG"
done
(cd "$OUT" && sha256sum -- * > SHA256SUMS)
got_wasm=$(sha256sum "$OUT/busytex.wasm" | cut -d' ' -f1)
got_js=$(sha256sum "$OUT/busytex.js" | cut -d' ' -f1)
echo "busytex.wasm $got_wasm (stock $STOCK_WASM_SHA256): $([ "$got_wasm" = "$STOCK_WASM_SHA256" ] && echo identical || echo differs)" | tee -a "$LOG"
echo "busytex.js   $got_js (stock $STOCK_JS_SHA256): $([ "$got_js" = "$STOCK_JS_SHA256" ] && echo identical || echo differs)" | tee -a "$LOG"
cp "$LOG" "$OUT/build-info.txt"
step "done: $OUT"
