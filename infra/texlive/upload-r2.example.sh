#!/usr/bin/env bash
set -euo pipefail

BUCKET="${BUCKET:?set BUCKET to the R2 bucket name}"
APP_ORIGIN="${APP_ORIGIN:?set APP_ORIGIN, e.g. https://app.example.org}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SITE="$HERE/vendor/site"
VERSION="$(node -e "process.stdout.write(require('$SITE/manifest.json').version)")"
IMMUTABLE="Cache-Control: public, max-age=31536000, immutable"

for dir in engine core biber; do
  rclone copy "$SITE/$dir" "r2:$BUCKET/$VERSION/$dir" --copy-links --s3-no-check-bucket \
    --include "*.js" --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"
  rclone copy "$SITE/$dir" "r2:$BUCKET/$VERSION/$dir" --copy-links --s3-no-check-bucket \
    --include "*.wasm" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/wasm"
  rclone copy "$SITE/$dir" "r2:$BUCKET/$VERSION/$dir" --copy-links --s3-no-check-bucket \
    --include "*.data" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream"
done

rclone copyto "$SITE/index/texmf-index.txt.gz" "r2:$BUCKET/$VERSION/index/texmf-index.txt.gz" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/gzip"

rclone copy "$SITE/texmf/" "r2:$BUCKET/$VERSION/texmf" --copy-links \
  --transfers 64 --checkers 64 --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream"

rclone copyto "$SITE/manifest.json" "r2:$BUCKET/$VERSION/manifest.json" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/json"

cors="$(mktemp)"
cat > "$cors" <<JSON
{ "rules": [ { "allowed": { "origins": ["$APP_ORIGIN", "http://localhost:5200"], "methods": ["GET", "HEAD"] },
               "exposeHeaders": ["Content-Length", "Content-Encoding"] } ] }
JSON
npx wrangler r2 bucket cors set "$BUCKET" --file "$cors"
rm -f "$cors"

echo "uploaded r2:$BUCKET/$VERSION/ (asset base URL: https://<domain>/$VERSION/)"
