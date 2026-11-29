#!/usr/bin/env bash
# NOT RUN by the spike. Example of publishing the pruned tree and its index to
# Cloudflare R2. Needs the user's Cloudflare account, an R2 bucket, an R2 API
# token for rclone, and a custom domain on Cloudflare (r2.dev is rate-limited
# and not cached, so it is for testing only).
#
# Layout in the bucket (immutable, versioned prefix; a new TeX Live or engine
# build gets a new prefix, old prefixes stay for clients that still use them):
#   tl2026-busytex-46ebb62/texmf/<path in texmf-dist>
#   tl2026-busytex-46ebb62/index/texmf-index.txt.gz
#
# Cost note: every object uploaded is one Class A operation. The pruned tree is
# 155,957 objects, so one full upload uses about 16% of the 1,000,000 free
# Class A operations per month. Re-upload only changed prefixes.
set -euo pipefail

BUCKET="${BUCKET:?set BUCKET to the R2 bucket name}"
APP_ORIGIN="${APP_ORIGIN:?set APP_ORIGIN, e.g. https://app.example.org}"
PREFIX="${PREFIX:-tl2026-busytex-46ebb62}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

# rclone remote "r2" must be configured first (rclone config: provider
# Cloudflare, access key and secret from an R2 API token, endpoint
# https://<account-id>.r2.cloudflarestorage.com).

# 1. Tree files. One year, immutable: the prefix changes when content changes.
#    --copy-links because vendor/texmf-pruned is made of hard links (fine) and
#    vendor/site uses symlinks.
rclone copy "$HERE/vendor/texmf-pruned" "r2:$BUCKET/$PREFIX/texmf" \
  --copy-links --transfers 64 --checkers 64 --s3-no-check-bucket \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  --header-upload "Content-Type: application/octet-stream"

# 2. Index. Stored already gzip-compressed; the worker decompresses it with
#    DecompressionStream, so no Content-Encoding header is needed and no
#    proxy can double-decode it.
rclone copyto "$HERE/vendor/site/index/texmf-index.txt.gz" "r2:$BUCKET/$PREFIX/index/texmf-index.txt.gz" \
  --s3-no-check-bucket \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  --header-upload "Content-Type: application/gzip"

# 3. CORS: the engine's lookups are plain GETs with no custom headers, so no
#    preflight is sent; R2 only has to answer with Access-Control-Allow-Origin.
cat > /tmp/r2-cors.json <<JSON
{
  "rules": [
    { "allowed": { "origins": ["$APP_ORIGIN", "http://localhost:5173"], "methods": ["GET", "HEAD"] } }
  ]
}
JSON
npx wrangler r2 bucket cors set "$BUCKET" --file /tmp/r2-cors.json

# 4. In the Cloudflare dashboard (no CLI step here):
#    - R2 > bucket > Settings > Custom Domains: connect e.g. texlive.example.org.
#    - Caching > Cache Rules: for hostname texlive.example.org, "Eligible for
#      cache" and respect origin Cache-Control. Cloudflare's default cache list
#      covers .otf/.ttf/.gz but NOT .sty/.tex/.tfm/.pfb/.enc/.cfg, which are
#      most of what a compile fetches; without this rule every one of them
#      goes to R2 and counts as a Class B operation.

echo "uploaded to r2:$BUCKET/$PREFIX"
