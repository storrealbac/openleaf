#!/usr/bin/env bash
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

cors="$(mktemp)"
cat > "$cors" <<JSON
{ "rules": [ { "allowed": { "origins": ["$APP_ORIGIN"], "methods": ["GET", "HEAD"] },
               "exposeHeaders": ["Content-Length", "Content-Encoding"], "maxAgeSeconds": 86400 } ] }
JSON
(cd "$ROOT/apps/relay" && bun x wrangler r2 bucket cors set "$BUCKET" --file "$cors")
rm -f "$cors"

echo "uploading $SITE to $DEST"

for dir in engine biber; do
  rclone copy "$SITE/$dir" "$DEST/$dir" --copy-links --s3-no-check-bucket \
    --include "*.js" --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"
  rclone copy "$SITE/$dir" "$DEST/$dir" --copy-links --s3-no-check-bucket \
    --include "*.wasm" --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/wasm"
done
rclone copyto "$SITE/core/core.js" "$DEST/core/core.js" --copy-links --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: text/javascript"

for f in core/core.data biber/biber.data; do
  test -f "$BR/$f.br" || { echo "missing $BR/$f.br: run bun run check in infra/texlive first" >&2; exit 1; }
  rclone copyto "$BR/$f.br" "$DEST/$f" --s3-no-check-bucket \
    --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream" --header-upload "Content-Encoding: br"
done

rclone copyto "$SITE/index/texmf-index.txt.gz" "$DEST/index/texmf-index.txt.gz" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/gzip"

rclone copy "$SITE/texmf/" "$DEST/texmf" --copy-links \
  --transfers 64 --checkers 64 --s3-no-check-bucket \
  --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/octet-stream"

rclone copyto "$SITE/manifest.json" "$DEST/manifest.json" \
  --s3-no-check-bucket --header-upload "$IMMUTABLE" --header-upload "Content-Type: application/json"

echo "uploaded $DEST/ (VITE_ASSETS_BASE_URL=https://openleaf-tex.seba.zip/$VERSION/)"
