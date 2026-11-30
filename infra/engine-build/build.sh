#!/usr/bin/env bash
# WRITTEN, NEVER RUN. Runs inside the container of ./Dockerfile; see RUN-LOCAL.md for the exact
# podman commands (memory and CPU limits) and README.md for the recipe.
#
# Builds the TeX engine WITHOUT LuaTeX: TeXlyre BusyTeX (texlyre-busytex-build at 46ebb62, the
# commit of the release the app uses today) with the patches in ./patches applied, so that
# busytex.wasm holds pdfTeX, XeTeX, xdvipdfmx, bibtex8, makeindex and the kpse* tools, and the
# data package holds the formats pdflatex.fmt and xelatex.fmt only. Every download is pinned and
# checked. Writes everything under $WORK (default /work).
#
# Output: $WORK/out/  busytex.{js,wasm}, busytex_{pipeline,worker,biber}.js, biber.{js,wasm,data},
#                     texlive-basic.{js,data}, formats/{pdflatex,xelatex}.fmt, versions.txt,
#                     build-info.txt, SHA256SUMS, check-output.txt
#
# Environment:
#   WORK=/work             where everything goes
#   MAKEFLAGS=-jN          make parallelism (RUN-LOCAL.md: -j4 at 6 GB, -j2 at 4 GB)
#   TREES="basic recommended"
#                          TeX Live trees to install and package. The app uses only texlive-basic;
#                          upstream's smoke test also needs recommended. "basic recommended extra"
#                          reproduces upstream's CI (more disk, time and Node memory).
#   FROM_STEP=N            skip the steps numbered below N (resume; every step is also safe to rerun)
#   SKIP_SMOKE=1           skip step 11 (upstream's smoke test in Node)
#   RECIPE_SHA256=<hex>    expected SHA-256 of the recipe archive (unknown when written: leave empty
#                          on the first run, then record the printed value)
#   ISO_URL=<url>          the TeX Live 2026 ISO (default: CTAN; after TeX Live 2027 is out, the
#                          historic archive, see README.md)
#   KEEP_SOURCES=1         keep the ISO and its extracted repository (differs from upstream's CI)
#   PATCH_DIR=<dir>        default: the patches copied into the image, else ./patches next to this file
set -euo pipefail

WORK=${WORK:-/work}
TREES=${TREES:-basic recommended}
FROM_STEP=${FROM_STEP:-0}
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
# The engine in use today (with LuaTeX), to compare with at the end (never identical: LuaTeX is gone).
STOCK_WASM_SHA256=8d1988fc58cd1611c3cbd6bd986c3e607e5ff44f1d94252207ff7aae4cee72e0

SRC=$WORK/src            # upstream's recipe, patched; the Makefile runs here (build/ and source/ too)
DL=$WORK/downloads       # every download, checked
OUT=$WORK/out
LOGS=$WORK/logs          # one log per make step
LOG=$WORK/build-info.txt # what this script did, appended across runs
HERE=$(cd "$(dirname "$0")" && pwd)
if [ -z "${PATCH_DIR:-}" ]; then
  if [ -f /usr/local/share/openleaf-engine-build/patches/series ]; then PATCH_DIR=/usr/local/share/openleaf-engine-build/patches
  else PATCH_DIR=$HERE/patches; fi
fi
CHECK_OUTPUT=${CHECK_OUTPUT:-}
if [ -z "$CHECK_OUTPUT" ]; then
  for c in /usr/local/share/openleaf-engine-build/check-output.mjs "$HERE/check-output.mjs"; do
    [ -f "$c" ] && { CHECK_OUTPUT=$c; break; }
  done
fi

CURRENT_STEP="start"
STEP_T0=$(date +%s)

# Memory as the container's cgroup sees it (cgroup v2 inside the container's namespace).
mem_report() {
  local peak="?" oom="?" cur="?"
  [ -r /sys/fs/cgroup/memory.peak ] && peak=$(( $(cat /sys/fs/cgroup/memory.peak) / 1048576 ))
  [ -r /sys/fs/cgroup/memory.current ] && cur=$(( $(cat /sys/fs/cgroup/memory.current) / 1048576 ))
  [ -r /sys/fs/cgroup/memory.events ] && oom=$(awk '$1=="oom_kill"{print $2}' /sys/fs/cgroup/memory.events)
  echo "memory: current ${cur} MiB, peak since start ${peak} MiB, oom_kill ${oom} (limit $(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo ?))"
}
step() {
  local now; now=$(date +%s)
  printf '     (%s took %d s; %s)\n' "$CURRENT_STEP" "$((now - STEP_T0))" "$(mem_report)" | tee -a "$LOG"
  CURRENT_STEP=$1
  STEP_T0=$now
  printf '\n==== %s  [%s UTC]  disk free: %s\n' "$*" "$(date -u +%H:%M:%S)" "$(df -h --output=avail "$WORK" | tail -1 | tr -d ' ')" | tee -a "$LOG"
}
on_exit() {
  local rc=$?
  if [ $rc -ne 0 ]; then
    {
      echo
      echo "build.sh: FAILED in step \"$CURRENT_STEP\" (exit $rc)"
      mem_report
      echo "If oom_kill above is not 0, the container's memory limit killed a process in this step:"
      echo "lower MAKEFLAGS (-j) or raise --memory, then resume with FROM_STEP=<this step's number>."
      echo "Logs of make steps: $LOGS/"
    } | tee -a "$LOG" >&2
  fi
}
trap on_exit EXIT
die() { echo "build.sh: $*" >&2; exit 1; }
want() { [ "$1" -ge "$FROM_STEP" ]; }
# run_logged NAME CMD...: run a command, its output to the console and to $LOGS/NAME.log
run_logged() {
  local name=$1; shift
  echo "+ $*" | tee -a "$LOGS/$name.log"
  "$@" 2>&1 | tee -a "$LOGS/$name.log"
}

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

has_tree() { case " $TREES " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }

mkdir -p "$WORK" "$DL" "$OUT" "$LOGS"
{ echo; echo "######## build.sh run $(date -u +%Y-%m-%dT%H:%M:%SZ)  FROM_STEP=$FROM_STEP  TREES=\"$TREES\"  MAKEFLAGS=\"${MAKEFLAGS:-}\""; } >> "$LOG"
has_tree basic || die "TREES must include basic (the app's core bundle and the formats come from it)"

step "0. Toolchain"
emver=$(emcc --version | head -1)
echo "$emver" | tee -a "$LOG"
echo "$emver" | grep -q " $EXPECTED_EMSCRIPTEN " || die "expected Emscripten $EXPECTED_EMSCRIPTEN"
{ uname -a; nproc; free -m; df -h "$WORK"; mem_report; dpkg-query -W -f '${Package} ${Version}\n' icu-devtools texlive-binaries gperf patch 2>/dev/null || true; } >> "$LOG"
command -v patch >/dev/null || die "patch(1) is missing from the image (Dockerfile installs it)"

if want 2; then
step "2. Recipe (texlyre-busytex-build $RECIPE_COMMIT) and the Openleaf patches"
fetch "$RECIPE_URL" "$DL/recipe.tar.gz" "$RECIPE_SHA256"
if [ ! -f "$SRC/Makefile" ]; then
  mkdir -p "$SRC"
  tar -xzf "$DL/recipe.tar.gz" -C "$SRC" --strip-components=1
fi
[ -f "$PATCH_DIR/series" ] || die "no patch series in $PATCH_DIR"
series_sha=$(cd "$PATCH_DIR" && cat $(cat series) | sha256sum | cut -d' ' -f1)
stamp=$SRC/.openleaf-patches
pristine=$SRC/.openleaf-pristine
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$series_sha" ]; then
  echo "patches already applied ($series_sha)" | tee -a "$LOG"
else
  # Keep pristine copies of every file a patch touches, so a changed series can be re-applied.
  targets=$(cd "$PATCH_DIR" && sed -n 's#^+++ b/##p' $(cat series) | sort -u)
  for t in $targets; do
    if [ -f "$stamp" ]; then
      [ -f "$pristine/$t" ] || die "patched before, but no pristine copy of $t: delete $SRC and start again"
      cp "$pristine/$t" "$SRC/$t"
    else
      mkdir -p "$(dirname "$pristine/$t")"
      cp "$SRC/$t" "$pristine/$t"
    fi
  done
  for p in $(cat "$PATCH_DIR/series"); do
    echo "applying $p" | tee -a "$LOG"
    (cd "$SRC" && patch -p1 --forward --batch < "$PATCH_DIR/$p") || die "patch $p does not apply to the recipe at $RECIPE_COMMIT"
    echo "sha256 $(sha256sum "$PATCH_DIR/$p" | cut -d' ' -f1)  patches/$p" >> "$LOG"
  done
  echo "$series_sha" > "$stamp"
fi
fi
cd "$SRC"

if want 3; then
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
run_logged 03-native make URLRELEASE="$GH/$NATIVE_TAG" download-native
fi

if want 4; then
step "4. TeX Live sources (texlive-source $TEXLIVE_COMMIT), expat, fontconfig; XeTeX font-index patch"
# The fontconfig archive is checked before make extracts it from the same URL (make re-downloads;
# this only proves the URL still serves the expected bytes).
fetch "$GH/fontconfig-2.13.96/fontconfig-2.13.96.tar.gz" "$DL/fontconfig-2.13.96.tar.gz" "${SHA[fontconfig]}"
fetch "$TEXLIVE_URL" "$DL/texlive-source.tar.gz"
fetch "https://github.com/libexpat/libexpat/releases/download/R_2_5_0/expat-2.5.0.tar.gz" "$DL/expat-2.5.0.tar.gz"
run_logged 04-sources make URL_texlive="$TEXLIVE_URL" EMSCRIPTEN_VERSION="$EXPECTED_EMSCRIPTEN" source/texlive.txt build/versions.txt
fi

if want 5; then
step "5. TeX Live 2026 ISO"
if [ -f source/texmfrepo.txt ]; then
  echo "source/texmfrepo.txt exists: the ISO was already extracted (and maybe deleted in step 7); skipping" | tee -a "$LOG"
else
  mkdir -p source
  iso=source/texlive2026.iso
  if [ ! -s "$iso" ]; then
    curl -fL --retry 3 -o "$DL/texlive2026.iso.sha512" "$ISO_URL.sha512"
    curl -fL --retry 3 -C - -o "$iso.part" "$ISO_URL"
    mv "$iso.part" "$iso"
  fi
  want_sha=$(cut -d' ' -f1 "$DL/texlive2026.iso.sha512")
  got_sha=$(sha512sum "$iso" | cut -d' ' -f1)
  [ "$got_sha" = "$want_sha" ] || die "SHA-512 mismatch for the ISO (delete $SRC/$iso to download it again)"
  echo "sha512 $got_sha  $ISO_URL" >> "$LOG"
  run_logged 05-iso make source/texmfrepo.txt
fi
fi

if want 6; then
step "6. Install TeX Live trees ($TREES)"
for t in $TREES; do run_logged 06-trees make "build/texlive-$t.txt"; done
fi

if want 7; then
step "7. Font assets ($FONTS_TAG); drop the ISO and its repository as upstream's CI does"
for f in pdftex.map luaotfload-names.lua.gz; do
  fetch "$GH/$FONTS_TAG/$f" "build/fontassets/$f" "${SHA[fonts/$f]}"
done
run_logged 07-fonts make TREES="$TREES" install-font-assets
if [ "${KEEP_SOURCES:-0}" != 1 ]; then rm -rf source/texmfrepo source/texlive2026.iso; fi
fi

if want 8; then
step "8. Engine: make wasm (upstream: 40 min 38 s at -j4 on a 4-vCPU runner, with LuaTeX)"
run_logged 08-wasm make wasm
fi

if want 9; then
step "9. Data packages and wasm-built formats (pdflatex.fmt, xelatex.fmt)"
for t in $TREES; do run_logged 09-packages make "build/wasm/texlive-$t.js"; done
run_logged 09-packages make dist-wasm
run_logged 09-packages make TREES="$TREES" wasm-postbuild-hyphenation-fmt
fi

if want 10; then
step "10. Biber: the pinned release (unchanged; LuaTeX plays no part in it)"
for f in biber.js biber.wasm biber.data; do
  fetch "$GH/$BIBER_TAG/$f" "build/wasm/$f" "${SHA[biber/$f]}"
done
fi

if want 11 && [ "${SKIP_SMOKE:-0}" != 1 ]; then
step "11. Upstream's smoke test (patched: pdflatex, xelatex, xelatex fontspec, xelatex remote font)"
if has_tree recommended; then
  run_logged 11-smoke make smoke-wasm
else
  # smoke-wasm needs texlive-recommended.js; run its parts on the basic tree alone.
  # The fontspec case may fail here only because fontspec is not in the basic tree.
  run_logged 11-smoke sh scripts/check_font_assets.sh wasm build/wasm/busytex.wasm
  run_logged 11-smoke bash scripts/test_wasm.sh build/wasm/busytex.js build/wasm/texlive-basic.js \
    || echo "smoke test failed on the basic tree alone; see $LOGS/11-smoke.log (fontspec is not in basic)" | tee -a "$LOG"
fi
fi

step "12. Collect, checksum, check"
rm -rf "$OUT" && mkdir -p "$OUT/formats"
for f in busytex.js busytex.wasm texlive-basic.js texlive-basic.data biber.js biber.wasm biber.data; do cp "build/wasm/$f" "$OUT/"; done
for f in busytex_pipeline.js busytex_worker.js busytex_biber.js; do cp "web/$f" "$OUT/"; done
cp build/versions.txt "$OUT/"
fmtdir=build/texlive-basic/texmf-dist/texmf-var/web2c
cp "$fmtdir/pdftex/pdflatex.fmt" "$fmtdir/xetex/xelatex.fmt" "$OUT/formats/"
[ ! -e "$fmtdir/luahbtex/luahblatex.fmt" ] || echo "WARNING: $fmtdir/luahbtex/luahblatex.fmt exists (not copied)" | tee -a "$LOG"
{
  echo "recipe $RECIPE_COMMIT + patches: $(tr '\n' ' ' < "$PATCH_DIR/series")"
  echo "texlive-source $TEXLIVE_COMMIT; trees: $TREES; MAKEFLAGS=${MAKEFLAGS:-}"
  echo "-- LuaTeX archives in the build tree (none expected: never built, so never linked):"
  for a in libs/lua53/.libs/libtexlua53.a libs/zziplib/libzzip.a texk/web2c/busytex_libluahbtex.a \
           texk/web2c/libluahbtexspecific.a texk/web2c/libluaharfbuzz.a texk/web2c/libff.a \
           texk/web2c/libmplibcore.a texk/web2c/libluamisc.a texk/web2c/libluasocket.a \
           texk/web2c/libluaffi.a texk/web2c/libunilib.a texk/web2c/libmputil.a texk/web2c/luatexdir/luahbtex-luatex.o; do
    [ -e "build/wasm/texlive/$a" ] && echo "   PRESENT build/wasm/texlive/$a" || echo "   absent  $a"
  done
  NM=$(dirname "$(command -v emcc)")/../bin/llvm-nm
  [ -x "$NM" ] || NM=$(command -v llvm-nm || true)
  if [ -n "$NM" ]; then
    echo "-- pplib: defined in libpplib.a, referenced by XeTeX (why pplib stays):"
    echo "   ppdoc_load defined in libs/pplib/libpplib.a: $("$NM" --defined-only build/wasm/texlive/libs/pplib/libpplib.a 2>/dev/null | grep -c ' ppdoc_load$' || true)"
    echo "   ppdoc_load undefined in texk/web2c/busytex_libxetex.a: $("$NM" --undefined-only build/wasm/texlive/texk/web2c/busytex_libxetex.a 2>/dev/null | grep -c 'ppdoc_load' || true)"
    echo "   ppdoc_load in busytex_libpdftex.a: $("$NM" build/wasm/texlive/texk/web2c/busytex_libpdftex.a 2>/dev/null | grep -c 'ppdoc_load' || true) (0 expected: pdfTeX uses xpdf)"
  fi
} | tee -a "$LOG"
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
  m({ noInitialRun: true, locateFile: (f) => process.argv[2] + "/" + f, print: (t) => console.log(t), printErr: () => {} })
    .then((M) => { console.log("applets (callMain without arguments):"); M.callMain([]); });
' "$OUT/busytex.js" "$OUT" | tee -a "$LOG" || echo "applet listing failed (non-fatal)" | tee -a "$LOG"
got_wasm=$(sha256sum "$OUT/busytex.wasm" | cut -d' ' -f1)
echo "busytex.wasm $got_wasm (stock, with LuaTeX: $STOCK_WASM_SHA256)" | tee -a "$LOG"
cp "$LOG" "$OUT/build-info.txt"
(cd "$OUT" && find . -type f ! -name SHA256SUMS -printf '%P\n' | sort | xargs sha256sum > SHA256SUMS)
check_rc=0
if [ -n "$CHECK_OUTPUT" ]; then
  node "$CHECK_OUTPUT" "$OUT" 2>&1 | tee "$OUT/check-output.txt" || check_rc=$?
else
  echo "check-output.mjs not found; run it on the host: node infra/engine-build/check-output.mjs $OUT" | tee -a "$LOG"
fi
CURRENT_STEP="done"
step "done: $OUT"
[ "$check_rc" = 0 ] || die "check-output.mjs found failures: see $OUT/check-output.txt"
