# Proposed versions of existing deploy files

Existing deploy files are not edited in place before the day of publishing. These are the versions
proposed for it; the organizer applies them on the day. Rewritten on 2026-11-30 for the zone
`seba.zip` on Cloudflare (the owner's decision of that day).

## `web.wrangler.jsonc`: the site on Workers static assets (new)

Deployed with `--config` from this folder, so `apps/web/wrangler.jsonc` stays as it is.

| Against `apps/web/wrangler.jsonc` | Reason |
|---|---|
| `name`: `openleaf-web` instead of `latex-editor-web` | The app's name; the Worker's name appears in the dashboard only |
| `routes`: custom domain `openleaf.seba.zip` | The zone is on Cloudflare: "To add a Custom Domain, you must have: An active Cloudflare zone" ([Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)). Cloudflare creates the DNS record and the certificate |
| `workers_dev: false`, `preview_urls: false` | The site has one address; Google's OAuth client and API key only know that one |
| `assets.directory` relative to this file | The file lives in `infra/release/proposed/` |
| `send_metrics: false`, `observability` off | As the relay: no usage data from Wrangler, no request logs (paths carry project ids) |
| `not_found_handling: 404-page`, `html_handling: auto-trailing-slash` unchanged | Same behaviour as `apps/web/scripts/serve-build.mjs` for files and folders (`/privacy/`), see README part B, "The site" |

The site has no Worker script, only assets: "Requests to static assets are free and unlimited"
([Workers static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)).
`_headers` and `_redirects` "are supported natively in Workers with static assets"
([Migrate from Pages](https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/)).

## `relay.wrangler.jsonc` for `apps/relay/wrangler.jsonc`

| Change | Reason |
|---|---|
| `ALLOWED_ORIGINS` becomes `https://openleaf.seba.zip` only | The current value lists three `http://localhost` origins for tests. In production they would let any local build open rooms on the production relay and spend its daily quota. Writing the origin into the file, instead of `--var` on the command line, keeps a later plain `wrangler deploy` from putting the localhost origins back. Its paths (`main`, `$schema`) are relative to `apps/relay/`, so it is copied over `apps/relay/wrangler.jsonc` on the day, not passed with `--config` from here. The relay's tests run against the localhost origins: after the deploy, restore the development file (`git checkout apps/relay/wrangler.jsonc`) |
| `routes`: custom domain `openleaf-relay.seba.zip`; `workers_dev: false`, `preview_urls: false` | The zone is on Cloudflare, so the relay gets an address on the owner's domain that does not depend on the account's `workers.dev` subdomain, and no other address (README part B, "The relay") |

Everything else is unchanged: the compatibility date, metrics and logs off, the `Room` class and its
SQLite migration.

## `upload-r2.sh` for `infra/texlive/upload-r2.example.sh`

| Change | Reason |
|---|---|
| The CORS policy is set first, with the one origin `https://openleaf.seba.zip` | R2 answers its custom domain with the bucket's CORS headers; "any existing cached assets will not reflect the CORS response headers until they are refreshed in cache" ([R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)), so it is set before anything is read. `http://localhost:5200` is left out: the cache does not key on `Origin`, so a second origin could be served the first one's header (not confirmed either way; one origin avoids the question) |
| The custom domain and the cache rule are dashboard steps (README part B, step 5), not in the script | They need the zone; no Wrangler command was used for them in this plan |
| `core.data` and `biber.data` uploaded from `vendor/.br-cache` with `Content-Encoding: br` | The example left this open ("Measure which one the zone really serves"). Cloudflare does not compress `application/octet-stream`; storing the Brotli bytes makes the first visit 16.4 MB instead of 42.8 MB for the core. The first checks confirm that the encoding arrives |
| `APP_ORIGIN` fixed in the script; the bucket name is the only input | One site |
| Paths are taken from the repository root | The script lives in `infra/release/proposed/` |

## `apps/web/public/_headers`: not added

A fixed file in `public/` would also apply its policy to the development and test builds.
`make-headers.mjs` writes `build/client/_headers` from `_headers.template` and the build's variables
instead (see `headers.md`).

## Superseded on 2026-11-30

- `infra/release/texlive-worker/` (a Worker reading the bucket at `*.workers.dev`): removed. It
  existed only because R2 cannot have a custom domain on a zone outside Cloudflare; with the zone on
  Cloudflare the bucket is served at its own custom domain, cached, with no Worker requests.
- The Pages project and its CNAME record at the registrar: replaced by Workers static assets with a
  custom domain (README part B, "The site").
