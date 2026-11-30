# Proposed versions of existing deploy files

Existing deploy files are not edited in place before the day of publishing. These are the versions
proposed for it; the organizer applies them (or passes the same values as flags) on the day.

## `relay.wrangler.jsonc` for `apps/relay/wrangler.jsonc`

| Change | Reason |
|---|---|
| `ALLOWED_ORIGINS` becomes `https://openleaf.seba.zip` only | The current value lists three `http://localhost` origins for tests. In production they would let any local build open rooms on the production relay and spend its daily quota. Writing the origin into the file, instead of `--var` on the command line, keeps a later plain `wrangler deploy` from putting the localhost origins back. Its paths (`main`, `$schema`) are relative to `apps/relay/`, so it is copied over `apps/relay/wrangler.jsonc` on the day, not passed with `--config` from here. The relay's tests run against the localhost origins: after the deploy, restore the development file (`git checkout apps/relay/wrangler.jsonc`), or keep both and pass the origins to the tests separately |
| `workers_dev: true`, `preview_urls: false` stated | The relay must be on `workers.dev` (the zone is not on Cloudflare). Preview URLs would give the relay other addresses that the site does not use |

Everything else is unchanged: the compatibility date, metrics and logs off, the `Room` class and its
SQLite migration.

## `upload-r2.sh` for `infra/texlive/upload-r2.example.sh`

| Change | Reason |
|---|---|
| No `wrangler r2 bucket cors set` step | The bucket is never read by a browser: the Worker `openleaf-texlive` reads it and adds `Access-Control-Allow-Origin` itself |
| No custom domain and no Cache Rule step | Not possible while `seba.zip`'s DNS is not on Cloudflare (R2 needs the zone in the account) |
| `core.data` and `biber.data` uploaded from `vendor/.br-cache` with `Content-Encoding: br` | The example left this open ("Measure which one the zone really serves"). With a Worker in front there is no zone setting to rely on; storing the Brotli bytes makes the first visit 16.4 MB instead of 42.8 MB for the core, and the Worker passes the encoding through |
| The `APP_ORIGIN` variable is gone; the bucket name is the only input | It only fed the CORS rule |
| Paths are taken from the repository root | The script lives in `infra/release/proposed/` |

## `apps/web/wrangler.jsonc`: not used

It configures Workers static assets (Worker `latex-editor-web`), which cannot serve
`openleaf.seba.zip` while its DNS is elsewhere. Pages is deployed by direct upload with command-line
flags only (`wrangler pages deploy ../web/build/client --project-name=openleaf`), so no Pages
configuration file is needed. Keep the file for a future move of the zone to Cloudflare, or delete it
then; it is not changed now.

## `apps/web/public/_headers`: not added

The headers name the TeX files' host and the relay, which depend on the account's `workers.dev`
subdomain, unknown until step 2. A fixed file in `public/` would also apply its policy to the
development and test builds. `make-headers.mjs` writes `build/client/_headers` from
`_headers.template` and the build's variables instead (see `headers.md`).
