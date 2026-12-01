# Variables for the production build and the Workers

Every variable the static site is built with is **public by nature**: Vite writes it into the
JavaScript that every visitor downloads. None of them may be a secret, and none is. The only
secrets of the whole release are the Cloudflare and R2 credentials used on the day (Wrangler's
login, the R2 key of the upload), which never reach the repository, the build or a Worker.

The app reads them in one place, `apps/web/app/config.ts` (`git grep -n "import.meta.env" -- apps/web/app`
finds nothing else), and the same parsers check them in three more places: `vite build` stops before it
writes anything (the plugin in `apps/web/vite.config.ts`), and `checks.mjs`, `make-headers.mjs` and
`deploy.mjs` import them. A value that does not parse is a `ConfigError` that names the variable and
the reason (it may print a relay or repository address, never a Google value). A build must be given
`VITE_ASSETS_BASE_URL` and `VITE_RELAY_URLS` (an empty relay list is a build without collaboration, on
purpose); unset, it stops with a `ConfigError` that says so.

Values for a build come from the process environment or from `apps/web/.env.production.local`, which
`apps/web/.gitignore` ignores (`.env.*.local`). The one committed environment file,
`apps/web/.env.development`, holds the development server's TeX files' address
(`http://localhost:5190/`); Vite never reads it for a build. The one value that has a default in the
code is the source link (below).

The automatic publication (README part C) reads the same five values from the variables of the
environment `production` on GitHub (Settings, Environments), and its only secrets are
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` there. A value changed in one place must be
changed in the other, and a changed variable reaches the site only with the next publication.

## The site (`apps/web/.env.production.local`, ignored by git)

| Variable | What it is | Where the value comes from | Secret? | Value for openleaf.seba.zip |
|---|---|---|---|---|
| `VITE_SOURCE_REPOSITORY_URL` | The source repository: the AGPL's offer of source, linked from the Licenses page and the footer (`apps/web/app/config.ts`, shown by `features/spelling/source-repository.ts`). Must be `https://`, without a user name: anything else stops the build with a `ConfigError`. **Unset: the default `https://github.com/storrealbac/openleaf`** (the owner's decision of 2026-11-30); set to an empty value, the page says "the source will be linked here" | The owner's decision | No | leave unset (or set it to the same address) |
| `VITE_ASSETS_BASE_URL` | The folder that holds `manifest.json` of the TeX files, with a trailing slash (`apps/web/app/config.ts`). No default in the code: the development server gets `http://localhost:5190/` from `apps/web/.env.development`; a build stops without it, or with a value that is not an `http(s)://` address. A page that has no valid one anyway never asks its own origin: its first compile and `/selftest` show the `ConfigError`. `checks.mjs` also wants `https://` on `seba.zip` | README part B, steps 4 and 5: the bucket's custom domain and the uploaded version | No | `https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/` |
| `VITE_GOOGLE_CLIENT_ID` | The OAuth client id (web application) for sign-in and Drive. Unset: no Drive, no collaboration | Google Cloud console, Credentials | No: Google puts it in every sign-in URL. It only works from the origins listed on the client | the existing client's id (the owner has it) |
| `VITE_GOOGLE_API_KEY` | The browser API key, used only by Google Picker (`composition/collab.ts`) | Google Cloud console, Credentials | No: a browser key is public by design and is protected by its restrictions: websites `https://openleaf.seba.zip/*` and `https://docs.google.com/*`, API: Google Picker API only | the restricted key (the owner has it) |
| `VITE_GOOGLE_APP_ID` | The Google Cloud project number, for the Picker's `setAppId` | Google Cloud console, project settings | No | the project number (the owner has it) |
| `VITE_RELAY_URLS` | The relays, `wss://` origins, comma-separated (`apps/web/app/config.ts`, used by `composition/collab.ts`). A trailing slash is removed; an entry that is not a `wss://` origin (another scheme, `ws://` in a production build, a path, a query or fragment, a user name, a blank or repeated entry) stops the build with a `ConfigError` naming the entry. A page that has an invalid list anyway opens no socket at all, hides Share and shows the error on `/selftest`. It must name the relay that `deploy.mjs` publishes (the custom domain in `proposed/relay.wrangler.jsonc`), or `deploy.mjs` stops with a `PublishedRelayError` before it publishes anything. After publishing the relay it asks every entry for `https://<host>/health`: no answer from the published relay puts its previous version back, no answer from another entry is a printed warning. The home server relay can be added later as a second entry | README part B, step 6: the relay's custom domain | No | `wss://openleaf-relay.seba.zip` |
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
infra/release/checks.mjs`) and fails while any required one is unset or still holds `<`, when the relay
list or the source address is one the app would refuse, or when the TeX files or a relay are not on
`seba.zip`.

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
