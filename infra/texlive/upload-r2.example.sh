#!/usr/bin/env bash
# NOT RUN. Example of publishing vendor/site/ to Cloudflare R2 under a versioned
# prefix. Needs the user's Cloudflare account, an R2 bucket, an R2 API token for
# rclone, and a custom domain on the bucket (r2.dev is rate-limited and not
# cached, so it is for testing only).
#
# Layout in the bucket (immutable: a new asset set gets a new prefix, old
# prefixes stay for clients that still use them):
#   <version>/manifest.json
#   <version>/engine/  <version>/core/  <version>/biber/  <version>/index/
#   <version>/texmf/<path in texmf-dist>
# <version> is manifest.json's "version", which changes whenever any asset changes.
# The app is configured with https://<domain>/<version>/ as its asset base URL.
#
# Cost: each object is one Class A operation. The tree is 155,957 objects, about
# 16% of the 1,000,000 free Class A operations per month, and about 3.4 GB of the
# 10 GB free storage per uploaded version.
set -euo pipefail

BUCKET="${BUCKET:?set BUCKET to the R2 bucket name}"
APP_ORIGIN="${APP_ORIGIN:?set APP_ORIGIN, e.g. https://app.example.org}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SITE="$HERE/vendor/site"
VERSION="$(node -e "process.stdout.write(require('$SITE/manifest.json').version)")"
IMMUTABLE="Cache-Control: public, max-age=31536000, immutable"

# rclone remote "r2" must exist (rclone config: provider Cloudflare, access key
# and secret from an R2 API token, endpoint https://<account-id>.r2.cloudflarestorage.com).
# --copy-links: vendor/site links to the shared cache and to vendor/texmf-pruned.

# 1. Engine, core and Biber, with the types the browser needs (the wasm must be
#    application/wasm for WebAssembly.compileStreaming). Cloudflare compresses
#    text and wasm on the fly but not application/octet-stream, so the .data files
#    would go out uncompressed (core.data: 42.8 MB instead of 16.4 MB). Either
#    store them with a type Cloudflare compresses, or upload Brotli copies
#    (vendor/.br-cache/site/...) with "Content-Encoding: br". Measure which one
#    the zone really serves before relying on it.
for dir in engine core biber; do
  rclone copy "$SITE/$dir" "r2:$BUCKET/$VERSION/$dir" --copy-links --s3-no-check-bucket \
    --include "*.js" --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"
  rclone copy "$SITE/$dir" "r2:$BUCKET/$VERSION/$dir" --copy-links --s3-no-check-bucket \
    --include "*.wasm" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/wasm"
  rclone copy "$SITE/$dir" "r2:$BUCKET/$VERSION/$dir" --copy-links --s3-no-check-bucket \
    --include "*.data" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream"
done

# 2. Index: stored gzip-compressed; the client decompresses it itself, so no
#    Content-Encoding header (a proxy could otherwise decode it twice).
rclone copyto "$SITE/index/texmf-index.txt.gz" "r2:$BUCKET/$VERSION/index/texmf-index.txt.gz" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/gzip"

# 3. Tree.
rclone copy "$SITE/texmf/" "r2:$BUCKET/$VERSION/texmf" --copy-links \
  --transfers 64 --checkers 64 --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream"

# 4. Manifest last, so a client never sees a manifest whose files are not there yet.
rclone copyto "$SITE/manifest.json" "r2:$BUCKET/$VERSION/manifest.json" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/json"

# 5. CORS: plain GETs with no custom headers, so no preflight; R2 only has to
#    answer with Access-Control-Allow-Origin.
cors="$(mktemp)"
cat > "$cors" <<JSON
{ "rules": [ { "allowed": { "origins": ["$APP_ORIGIN", "http://localhost:5200"], "methods": ["GET", "HEAD"] },
               "exposeHeaders": ["Content-Length", "Content-Encoding"] } ] }
JSON
npx wrangler r2 bucket cors set "$BUCKET" --file "$cors"
rm -f "$cors"

# 6. In the Cloudflare dashboard (no CLI step here):
#    - R2 > bucket > Settings > Custom Domains: connect e.g. texlive.example.org.
#    - Caching > Cache Rules: for that hostname, "Eligible for cache" and respect
#      origin Cache-Control. Cloudflare's default cache list does not include
#      .sty, .tex, .tfm, .pfb, .enc or .cfg, which are most of what a compile
#      fetches; without the rule each of them is a Class B read from R2.

echo "uploaded r2:$BUCKET/$VERSION/ (asset base URL: https://<domain>/$VERSION/)"
