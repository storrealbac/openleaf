#!/usr/bin/env bash
# PROPOSED, NOT RUN. infra/texlive/upload-r2.example.sh adapted to the hosting chosen in
# infra/release/README.md (part B, steps 4 and 5): the bucket is served at its custom domain
# https://openleaf-tex.seba.zip through Cloudflare's cache, with no Worker in front.
# Differences, with reasons, in infra/release/proposed/README.md.
#
#   BUCKET=openleaf-texlive bash infra/release/proposed/upload-r2.sh
#
# Needs: rclone with a remote "r2" (provider Cloudflare, endpoint
# https://<account-id>.r2.cloudflarestorage.com, the R2 token's key id and secret, typed in by the
# owner), and infra/texlive/vendor/site/ built, with its Brotli copies in vendor/.br-cache/
# (written by `pnpm --filter @infra/texlive check` or `serve`; the script stops if one is missing).
# The CORS step runs Wrangler from apps/relay, signed in as in README part B, step 2.
set -euo pipefail

BUCKET="${BUCKET:?set BUCKET, e.g. openleaf-texlive}"
APP_ORIGIN="https://openleaf.seba.zip"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
VENDOR="$ROOT/infra/texlive/vendor"
SITE="$VENDOR/site"
BR="$VENDOR/.br-cache/site"
VERSION="$(node -e "process.stdout.write(require('$SITE/manifest.json').version)")"
IMMUTABLE="Cache-Control: public, max-age=31536000, immutable"
DEST="r2:$BUCKET/$VERSION"

# 0. CORS first: R2 answers the custom domain with the bucket's CORS headers, and objects cached
#    before a CORS change keep the old headers until purged
#    (https://developers.cloudflare.com/r2/buckets/cors/). One origin only: the cache key does not
#    include the request's Origin, so a second allowed origin could be served the first one's header.
cors="$(mktemp)"
cat > "$cors" <<JSON
{ "rules": [ { "allowed": { "origins": ["$APP_ORIGIN"], "methods": ["GET", "HEAD"] },
               "exposeHeaders": ["Content-Length", "Content-Encoding"], "maxAgeSeconds": 86400 } ] }
JSON
(cd "$ROOT" && pnpm --filter @app/relay exec wrangler r2 bucket cors set "$BUCKET" --file "$cors")
rm -f "$cors"

echo "uploading $SITE to $DEST"

# 1. Engine and Biber scripts and modules, raw: Cloudflare compresses text and wasm on the way out.
for dir in engine biber; do
  rclone copy "$SITE/$dir" "$DEST/$dir" --copy-links --s3-no-check-bucket \
    --include "*.js" --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"
  rclone copy "$SITE/$dir" "$DEST/$dir" --copy-links --s3-no-check-bucket \
    --include "*.wasm" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/wasm"
done
rclone copyto "$SITE/core/core.js" "$DEST/core/core.js" --copy-links --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"

# 2. The .data files, stored Brotli-compressed under their own names: core.data is 42.8 MB raw and
#    16.4 MB Brotli (infra/texlive/SIZES.md), and Cloudflare does not compress
#    application/octet-stream. R2 sends the stored Content-Encoding back; the first checks look at it.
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

echo "uploaded $DEST/ (VITE_ASSETS_BASE_URL=https://openleaf-tex.seba.zip/$VERSION/)"
