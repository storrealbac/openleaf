#!/usr/bin/env bash
# PROPOSED, NOT RUN. infra/texlive/upload-r2.example.sh adapted to the hosting chosen in
# infra/release/README.md: the bucket stays private and the Worker openleaf-texlive serves it.
# Differences, with reasons, in infra/release/proposed/README.md.
#
#   BUCKET=openleaf-texlive bash infra/release/proposed/upload-r2.sh
#
# Needs: rclone with a remote "r2" (provider Cloudflare, endpoint
# https://<account-id>.r2.cloudflarestorage.com, the R2 token's key id and secret, typed in by the
# owner), and infra/texlive/vendor/site/ built, with its Brotli copies in vendor/.br-cache/
# (written by `pnpm --filter @infra/texlive check` or `serve`; the script stops if one is missing).
set -euo pipefail

BUCKET="${BUCKET:?set BUCKET, e.g. openleaf-texlive}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
VENDOR="$ROOT/infra/texlive/vendor"
SITE="$VENDOR/site"
BR="$VENDOR/.br-cache/site"
VERSION="$(node -e "process.stdout.write(require('$SITE/manifest.json').version)")"
IMMUTABLE="Cache-Control: public, max-age=31536000, immutable"
DEST="r2:$BUCKET/$VERSION"
echo "uploading $SITE to $DEST"

# 1. Engine and Biber scripts and modules, raw: Cloudflare may compress text and wasm on the way
#    out (not measured on workers.dev; the first checks look at content-encoding).
for dir in engine biber; do
  rclone copy "$SITE/$dir" "$DEST/$dir" --copy-links --s3-no-check-bucket \
    --include "*.js" --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"
  rclone copy "$SITE/$dir" "$DEST/$dir" --copy-links --s3-no-check-bucket \
    --include "*.wasm" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/wasm"
done
rclone copyto "$SITE/core/core.js" "$DEST/core/core.js" --copy-links --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"

# 2. The .data files, stored Brotli-compressed under their own names: core.data is 42.8 MB raw and
#    16.4 MB Brotli (infra/texlive/SIZES.md), and application/octet-stream is not compressed by
#    Cloudflare. The Worker passes Content-Encoding: br through as stored.
for f in core/core.data biber/biber.data; do
  test -f "$BR/$f.br" || { echo "missing $BR/$f.br: run pnpm --filter @infra/texlive check first" >&2; exit 1; }
  rclone copyto "$BR/$f.br" "$DEST/$f" --s3-no-check-bucket \
    --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream" --header-upload "Content-Encoding: br"
done

# 3. Index: gzip, decompressed by the client itself; no Content-Encoding.
rclone copyto "$SITE/index/texmf-index.txt.gz" "$DEST/index/texmf-index.txt.gz" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/gzip"

# 4. Tree: 155,957 objects.
rclone copy "$SITE/texmf/" "$DEST/texmf" --copy-links \
  --transfers 64 --checkers 64 --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream"

# 5. Manifest last, so no client sees a manifest whose files are not there yet. The app fetches it
#    with cache: 'no-cache' (libs/compiler-busytex/src/index.ts), so it revalidates by ETag anyway.
rclone copyto "$SITE/manifest.json" "$DEST/manifest.json" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/json"

echo "uploaded $DEST/ (VITE_ASSETS_BASE_URL=https://openleaf-texlive.<account-subdomain>.workers.dev/$VERSION/)"
