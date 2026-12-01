#!/usr/bin/env bash
set -euo pipefail

BUCKET="${BUCKET:?set BUCKET to the R2 bucket name}"
APP_ORIGIN="${APP_ORIGIN:?set APP_ORIGIN, e.g. https://app.example.org}"
PREFIX="${PREFIX:-tl2026-busytex-46ebb62}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

rclone copy "$HERE/vendor/texmf-pruned" "r2:$BUCKET/$PREFIX/texmf" \
  --copy-links --transfers 64 --checkers 64 --s3-no-check-bucket \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  --header-upload "Content-Type: application/octet-stream"

rclone copyto "$HERE/vendor/site/index/texmf-index.txt.gz" "r2:$BUCKET/$PREFIX/index/texmf-index.txt.gz" \
  --s3-no-check-bucket \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  --header-upload "Content-Type: application/gzip"

cat > /tmp/r2-cors.json <<JSON
{
  "rules": [
    { "allowed": { "origins": ["$APP_ORIGIN", "http://localhost:5173"], "methods": ["GET", "HEAD"] } }
  ]
}
JSON
npx wrangler r2 bucket cors set "$BUCKET" --file /tmp/r2-cors.json

echo "uploaded to r2:$BUCKET/$PREFIX"
