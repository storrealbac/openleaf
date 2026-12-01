# Variables for the production build and the Workers

Every variable the static site is built with is **public by nature**: Vite writes it into the
JavaScript that every visitor downloads. None of them may be a secret, and none is. The only
secrets of the whole release are the Cloudflare and R2 credentials used on the day (Wrangler's
login, the R2 key of the upload), which never reach the repository, the build or a Worker.

Found with `grep -rn "import.meta.env" apps/web/app libs/*/src` on 2026-11-30. The app has no
committed environment file: values come from the process environment or from
`apps/web/.env.production.local`, which `apps/web/.gitignore` ignores (`.env.*.local`). The one value
that has a default in the code is the source link (below), so no new file was added for it.

The automatic publication (README part C) reads the same five values from the variables of the
environment `production` on GitHub (Settings, Environments), and its only secrets are
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` there. A value changed in one place must be
changed in the other, and a changed variable reaches the site only with the next publication.

## The site (`apps/web/.env.production.local`, ignored by git)

| Variable | What it is | Where the value comes from | Secret? | Value for openleaf.seba.zip |
|---|---|---|---|---|
| `VITE_SOURCE_REPOSITORY_URL` | The source repository: the AGPL's offer of source, linked from the Licenses page and the footer (`apps/web/app/features/spelling/source-repository.ts`). Must be `https://`. **Unset: the default `https://github.com/storrealbac/openleaf`** (the owner's decision of 2026-11-30); set to an empty value, the page says "the source will be linked here" | The owner's decision | No | leave unset (or set it to the same address) |
| `VITE_ASSETS_BASE_URL` | The folder that holds `manifest.json` of the TeX files, with a trailing slash (`apps/web/app/composition/production.ts`; unset: the development server uses `http://localhost:5190/`, and a build has no default, so `checks.mjs` refuses it) | README part B, steps 4 and 5: the bucket's custom domain and the uploaded version | No | `https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/` |
| `VITE_GOOGLE_CLIENT_ID` | The OAuth client id (web application) for sign-in and Drive. Unset: no Drive, no collaboration | Google Cloud console, Credentials | No: Google puts it in every sign-in URL. It only works from the origins listed on the client | the existing client's id (the owner has it) |
| `VITE_GOOGLE_API_KEY` | The browser API key, used only by Google Picker (`composition/collab.ts`) | Google Cloud console, Credentials | No: a browser key is public by design and is protected by its restrictions: websites `https://openleaf.seba.zip/*` and `https://docs.google.com/*`, API: Google Picker API only | the restricted key (the owner has it) |
| `VITE_GOOGLE_APP_ID` | The Google Cloud project number, for the Picker's `setAppId` | Google Cloud console, project settings | No | the project number (the owner has it) |
| `VITE_RELAY_URLS` | The relays, `wss://` base URLs, comma-separated (`composition/collab.ts`). The home server relay can be added later as a second entry | README part B, step 6: the relay's custom domain | No | `wss://openleaf-relay.seba.zip` |
| `VITE_E2E_HOOKS` | Test hooks for the end-to-end runs | `bun run selftest` sets it | No | **must be unset**; `checks.mjs` refuses a build with it |

The manifest version `tl2026.1.0-b63c4427d457` is `infra/texlive/vendor/site/manifest.json`'s
`version` as built on 2026-11-29; it changes whenever any TeX asset changes, and the upload goes
under it. No address depends on the account's `workers.dev` subdomain any more.

An example file, with no real value (the owner fills in the three Google values):

```sh
# apps/web/.env.production.local (never committed)
VITE_ASSETS_BASE_URL=https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/
VITE_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com
VITE_GOOGLE_API_KEY=<browser key>
VITE_GOOGLE_APP_ID=<project number>
VITE_RELAY_URLS=wss://openleaf-relay.seba.zip
```

`checks.mjs` reads these from its environment (`node --env-file=apps/web/.env.production.local
infra/release/checks.mjs`) and fails while any required one is unset or still holds `<`, or when the
TeX files or a relay are not on `seba.zip`.

## The relay Worker (`apps/relay`)

| Variable | What it is | Value | Secret? |
|---|---|---|---|
| `ALLOWED_ORIGINS` | Exact origins allowed to open a room, comma-separated (`vars`) | `https://openleaf.seba.zip` ([`proposed/relay.wrangler.jsonc`](proposed/relay.wrangler.jsonc)) | No |

Bindings, not variables: `ROOM` (the Durable Object class `Room`). Route: the custom domain
`openleaf-relay.seba.zip`. The relay has no secret.

## The site's Worker (`proposed/web.wrangler.jsonc`)

No variables and no bindings: assets only. Route: the custom domain `openleaf.seba.zip`.

## The TeX files (R2 bucket `openleaf-texlive`)

No Worker. The bucket's CORS policy allows the origin `https://openleaf.seba.zip`, methods `GET` and
`HEAD` ([`proposed/upload-r2.sh`](proposed/upload-r2.sh)). Custom domain `openleaf-tex.seba.zip`.

## The home server relay (later, `infra/selfhost`)

`ALLOWED_ORIGINS=https://openleaf.seba.zip`, `TRUST_PROXY_HEADER`, and the tunnel's `TUNNEL_TOKEN`,
which **is** a secret: it stays in the home server's environment. See `apps/relay-node/README.md`.
Not part of the first day.
