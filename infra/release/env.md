# Variables for the production build and the Workers

Every variable the static site is built with is **public by nature**: Vite writes it into the
JavaScript that every visitor downloads. None of them may be a secret, and none is. The only
secrets of the whole release are the Cloudflare and R2 credentials used on the day (Wrangler's
login, the rclone token), which never reach the repository, the build or a Worker.

Found with `grep -rn "import.meta.env" apps/web/app libs/*/src` on 2026-11-30.

## The site (`apps/web/.env.production.local`, ignored by git)

| Variable | What it is | Where the value comes from | Secret? | Value for openleaf.seba.zip |
|---|---|---|---|---|
| `VITE_SOURCE_REPOSITORY_URL` | The public source repository: the AGPL's offer of source, linked from the Licenses page and the footer (`apps/web/app/features/spelling/source-repository.ts`). Must be `https://` | The owner's decision | No | **not decided** |
| `VITE_ASSETS_BASE_URL` | The folder that holds `manifest.json` of the TeX files, with a trailing slash (`apps/web/app/composition/production.ts`; unset: `http://localhost:5190/`, which `checks.mjs` refuses) | Step 7 of the README: the TeX files' Worker and the uploaded version | No | `https://openleaf-texlive.<account-subdomain>.workers.dev/tl2026.1.0-b63c4427d457/` |
| `VITE_GOOGLE_CLIENT_ID` | The OAuth client id (web application) for sign-in and Drive (`composition/production.ts`, `drive.ts`). Unset: no Drive, no collaboration | Google Cloud console, Credentials | No: Google puts it in every sign-in URL. It only works from the origins listed on the client | the existing client's id (the owner has it) |
| `VITE_GOOGLE_API_KEY` | The browser API key, used only by Google Picker (`composition/collab.ts`) | Google Cloud console, Credentials | No: a browser key is public by design and is protected by its restrictions: websites `https://openleaf.seba.zip/*` and `https://docs.google.com/*`, API: Google Picker API only | the restricted key (the owner has it) |
| `VITE_GOOGLE_APP_ID` | The Google Cloud project number, for the Picker's `setAppId` (required with `drive.file`) | Google Cloud console, project settings | No | the project number (the owner has it) |
| `VITE_RELAY_URLS` | The relays, `wss://` base URLs, comma-separated (`composition/collab.ts`). The home server relay can be added later as a second entry | Step 8: the relay Worker | No | `wss://openleaf-relay.<account-subdomain>.workers.dev` |
| `VITE_E2E_HOOKS` | Test hooks for the end-to-end runs (`composition/drive.ts`, `references.ts`) | `pnpm selftest` sets it | No | **must be unset**; `checks.mjs` refuses a build with it |

`<account-subdomain>` is the `workers.dev` subdomain chosen in step 2; nothing is known about it
today. The manifest version `tl2026.1.0-b63c4427d457` is `infra/texlive/vendor/site/manifest.json`'s
`version` as built on 2026-11-29 (and the version `libs/compiler-busytex/src/default-prefetch.json`
was recorded on); it changes whenever any TeX asset changes, and the upload goes under it.

An example file, with no real value (the owner fills in the three Google values):

```sh
# apps/web/.env.production.local (never committed)
VITE_SOURCE_REPOSITORY_URL=https://<host>/<owner>/openleaf
VITE_ASSETS_BASE_URL=https://openleaf-texlive.<account-subdomain>.workers.dev/tl2026.1.0-b63c4427d457/
VITE_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com
VITE_GOOGLE_API_KEY=<browser key>
VITE_GOOGLE_APP_ID=<project number>
VITE_RELAY_URLS=wss://openleaf-relay.<account-subdomain>.workers.dev
```

`checks.mjs` reads these from its environment (`node --env-file=apps/web/.env.production.local
infra/release/checks.mjs`) and fails while any is unset or still holds `<`.

## The relay Worker (`apps/relay`)

| Variable | What it is | Value | Secret? |
|---|---|---|---|
| `ALLOWED_ORIGINS` | Exact origins allowed to open a room, comma-separated (`apps/relay/wrangler.jsonc`, `vars`) | `https://openleaf.seba.zip` | No |

Bindings, not variables: `ROOM` (the Durable Object class `Room`). The relay has no secret.

## The TeX files' Worker (`infra/release/texlive-worker`)

| Variable | What it is | Value | Secret? |
|---|---|---|---|
| `ALLOWED_ORIGINS` | Origins answered with `Access-Control-Allow-Origin` (others get the file without it, so a browser on another site cannot read it) | `https://openleaf.seba.zip` (add `http://localhost:5200` only if development should use the production files) | No |

Binding: `TEXLIVE`, the bucket `openleaf-texlive`, read only by the code. No secret.

## The home server relay (later, `infra/selfhost`)

`ALLOWED_ORIGINS=https://openleaf.seba.zip`, `TRUST_PROXY_HEADER`, and the tunnel's `TUNNEL_TOKEN`,
which **is** a secret (it lets anyone run the tunnel): it stays in the home server's environment.
See `apps/relay-node/README.md`. Not part of the first day.
