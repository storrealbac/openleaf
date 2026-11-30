# Publishing Openleaf at https://openleaf.seba.zip

Prepared on 2026-11-30. **Nothing here has been run.** No account was created, nothing was
deployed or uploaded, and no DNS record was changed. Every command below is for a person to run on
the day of publishing, in this order. Each step says who runs it, what it creates, what it costs,
and how to undo it.

- **the owner**: the owner of the Cloudflare account, the domain `seba.zip` and the Google Cloud
  project, alone (passwords, payment details and tokens are only theirs).
- **the organizer, with the owner present**: the organizer types, the owner watches and approves
  anything that signs in or spends.

The other files of this folder:

| File | What it is |
|---|---|
| [`env.md`](env.md) | Every build and Worker variable: what it is, where its value comes from, which are secrets |
| [`headers.md`](headers.md), [`_headers.template`](_headers.template), [`make-headers.mjs`](make-headers.mjs) | The response headers the site needs: Content Security Policy, COOP, caching; the script fills the template from the build's variables |
| [`limits.md`](limits.md) | The free-tier limits that matter, against what this app needs, with the sums |
| [`checks.mjs`](checks.mjs) | Checks the repository and a finished build before upload; prints what fails, exits non-zero |
| [`notices.md`](notices.md), [`notices-report.md`](notices-report.md), [`licenses/`](licenses/) | Third-party notices: what the Licenses page shows, what is still missing |
| [`texlive-worker/`](texlive-worker/) | Draft of the Worker that serves the TeX files from R2 (step 7) |
| [`proposed/`](proposed/) | Proposed versions of existing deploy files, each with the reason for every change |

## The decisions this plan rests on

### The site: Cloudflare Pages, not Workers static assets

The domain's DNS stays at the registrar, with one CNAME record for `openleaf`. That decides it:

- **Workers custom domains need the zone on Cloudflare.** Cloudflare's page: you need "An active
  Cloudflare zone", and you "cannot create a Custom Domain on a hostname with an existing CNAME DNS
  record or on a zone you do not own."
  ([Workers, Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
  read 2026-11-30.) Workers routes also attach to a zone on Cloudflare. A Worker with static assets
  would only be reachable at `*.workers.dev`.
- **Pages takes a subdomain whose DNS is elsewhere.** "it is not necessary for your site to be a
  Cloudflare zone": you add a CNAME record at your DNS provider pointing to `<project>.pages.dev`.
  Only apex domains must be Cloudflare zones; "Subdomains do not require this."
  ([Pages, Custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/),
  read 2026-11-30.)
- What Pages gives up against Workers static assets matters little here: both cap a file at 25 MiB
  and the Free plan at 20,000 files
  ([Pages limits](https://developers.cloudflare.com/pages/platform/limits/),
  [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)); on Pages "requests
  to static assets are free and unlimited"
  ([Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/)); Pages
  reads the same `_redirects` (200 rewrites) and `_headers` files
  ([redirects](https://developers.cloudflare.com/pages/configuration/redirects/),
  [headers](https://developers.cloudflare.com/pages/configuration/headers/)). The site has no
  server code, so Pages Functions are not used and no request counts against the Workers quota.
- How Pages answers a path, compared with `apps/web/scripts/serve-build.mjs` (which "behaves like the
  production host"): a file if one matches; the `_redirects` rewrites (`/p/*`, `/projects`, ...
  to `/__spa-fallback.html`, status 200); otherwise the closest `404.html` with status 404, because
  "A top-level `404.html` disables the fallback"
  ([Serving Pages](https://developers.cloudflare.com/pages/configuration/serving-pages/)). That is the
  same behaviour. **Two differences, unconfirmed until the first deployment:** Pages "will also
  redirect HTML pages to their extension-less counterparts" (`/privacy/index.html` is served at
  `/privacy/`, and a request for `/privacy` may get a redirect there first), and whether a 200
  rewrite whose target is a `.html` file is served directly or redirected. The first checks below
  test both.
- `apps/web/wrangler.jsonc` (a Workers static assets configuration, Worker `latex-editor-web`) stays
  as it is and is not used on the day. The Pages deploy is a direct upload of `apps/web/build/client`.

### The TeX files: R2 behind a Worker on `workers.dev`, because the zone is not at Cloudflare

The design planned R2 "behind a custom domain". That is not possible here:

- "The domain being used must have been added as a zone in the same account as the R2 bucket", and a
  domain not on Cloudflare needs "a partial (CNAME) setup"
  ([R2 public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/)). "A CNAME setup
  (partial) is only available to customers on a Business or Enterprise plan"
  ([Partial setup](https://developers.cloudflare.com/dns/zone-setups/partial-setup/)). **Confirmed:
  no R2 custom domain on `seba.zip` while its DNS stays at the registrar.**
- The `r2.dev` address is "intended for non-production traffic", "rate-limited", without caching,
  and a CNAME to it "is an unsupported access path" (same R2 page).
- The 155,957 files exceed Pages' and Workers static assets' 20,000 files on the Free plan, and the
  100,000 of the paid plans. The engine (32.5 MB) and the core bundle (42.8 MB) exceed 25 MiB.

So the TeX files are served by a small Worker, `openleaf-texlive`, that reads the bucket through an
R2 binding and answers at `https://openleaf-texlive.<account-subdomain>.workers.dev/`
([workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)). Its
draft is in [`texlive-worker/`](texlive-worker/). What this costs on the free tier, and where it
stops being free, is in [`limits.md`](limits.md): **every TeX file request is one Worker request out
of the account's 100,000 a day, shared with the relay.** Not confirmed: whether the Cache API works
on `workers.dev` (Cloudflare's page only says that Workers on custom domains have functional `cache`
operations, [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)); the Worker
tries it and works without it.

The alternative, if that budget proves too small, is in "Questions for the owner" at the end: put
any domain's DNS on Cloudflare (a free full setup) and give the bucket a custom domain there, which
takes the TeX files off the Worker quota and puts them in Cloudflare's cache.

### The relay: the existing Worker on `workers.dev`

`apps/relay` as it is, deployed at `wss://openleaf-relay.<account-subdomain>.workers.dev`. It accepts
only `https://openleaf.seba.zip` (`ALLOWED_ORIGINS`). A Worker on `workers.dev` needs no zone.

## The day, in order

Before starting: a computer with this repository at the commit to publish, `pnpm install` done,
`rclone` installed, and `infra/texlive/vendor/site/` built (`pnpm --filter @infra/texlive
prepare-assets`, about 3.4 GB; it exists in the main checkout as of 2026-11-30, manifest version
`tl2026.1.0-b63c4427d457`). Wrangler is installed in `apps/relay`; every `wrangler` command below runs
through `pnpm --filter @app/relay exec`, so paths are relative to `apps/relay/`.
`WRANGLER_SEND_METRICS=false` keeps Wrangler from sending usage data.

### 1. The source repository's address (the owner)

Decide the public address of the source repository and push the commit being published there. The
AGPL asks that every user of the network service can get the source (section 13); the Licenses page
and the footer link to it, and `checks.mjs` fails without it.
Creates: a public repository. Costs: nothing. Undo: make it private (the site then breaks its offer).

### 2. Cloudflare account and its `workers.dev` subdomain (the owner)

Sign up at https://dash.cloudflare.com/sign-up, then Workers & Pages, which asks once for the
account's `workers.dev` subdomain (`<account-subdomain>.workers.dev`). Choose it with care: it is in
the TeX files' and the relay's addresses, which are built into the site. Note it in `env.md`'s table.
Creates: the account. Costs: nothing. Undo: the subdomain can be changed in Workers & Pages,
Account details (every address built from it then changes); the account can be deleted from its
profile.

### 3. Turn on R2 (the owner)

Dashboard, R2 Object Storage, "Purchase R2" / enable on the Free plan. It may ask for a payment card
even on the free tier (the design's "Steps only you can do", 3). Creates: R2 on the account.
Costs: nothing within 10 GB-month, 1 million Class A and 10 million Class B operations a month
([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). Undo: delete the buckets; R2 itself
can stay on.

### 4. Sign Wrangler in (the organizer, with the owner present)

```sh
pnpm --filter @app/relay exec wrangler login
pnpm --filter @app/relay exec wrangler whoami     # the owner checks the account name
```

Opens a browser window where the owner approves. Creates: an OAuth token in Wrangler's
configuration folder on this computer. Costs: nothing. Undo: `pnpm --filter @app/relay exec wrangler
logout` (and remove the authorization under the profile's API tokens).

### 5. The bucket (the organizer, with the owner present)

```sh
pnpm --filter @app/relay exec wrangler r2 bucket create openleaf-texlive
```

Creates: the empty bucket `openleaf-texlive` (private: no public access, no `r2.dev` address).
Costs: nothing. Undo: `pnpm --filter @app/relay exec wrangler r2 bucket delete openleaf-texlive`
(only once it is empty: `rclone purge r2:openleaf-texlive`).

### 6. Upload the TeX files (the owner creates the token; the organizer runs the upload)

1. The owner: dashboard, R2 Object Storage, Manage API tokens, Create API token: permission "Object
   Read & Write", applied to the bucket `openleaf-texlive` only. It shows an access key id and a
   secret once. The owner types them into `rclone config` (new remote `r2`, provider Cloudflare,
   endpoint `https://<account-id>.r2.cloudflarestorage.com`); they are not written anywhere else.
2. The organizer:

   ```sh
   BUCKET=openleaf-texlive bash infra/release/proposed/upload-r2.sh
   ```

   That is `infra/texlive/upload-r2.example.sh` with the changes this hosting needs (no CORS rule
   on the bucket and no custom domain, since the Worker answers; the `.data` files stored
   Brotli-compressed); [`proposed/README.md`](proposed/README.md) gives each reason.

Creates: about 155,975 objects under `tl2026.1.0-b63c4427d457/`, 3.4 GB. Takes: hours (156,000
small uploads). Costs: about 156,000 Class A operations, 16% of the month's free million; 3.4 of the
free 10 GB-month. Undo: `rclone purge r2:openleaf-texlive/tl2026.1.0-b63c4427d457`; revoke the token
under Manage API tokens once the upload is done.

### 7. The TeX files' Worker (the organizer, with the owner present)

```sh
pnpm --filter @app/relay exec wrangler deploy --config ../../infra/release/texlive-worker/wrangler.jsonc
curl -sI -H 'Origin: https://openleaf.seba.zip' \
  https://openleaf-texlive.<account-subdomain>.workers.dev/tl2026.1.0-b63c4427d457/manifest.json
# expect 200, access-control-allow-origin: https://openleaf.seba.zip, cache-control ... immutable
```

Creates: the Worker `openleaf-texlive` with a read binding to the bucket, at
`https://openleaf-texlive.<account-subdomain>.workers.dev`. Costs: nothing; each request is one of
the account's 100,000 Worker requests a day and one R2 Class B read ([`limits.md`](limits.md)).
Undo: `pnpm --filter @app/relay exec wrangler delete --config ../../infra/release/texlive-worker/wrangler.jsonc`.

### 8. The relay (the organizer, with the owner present)

```sh
pnpm --filter @app/relay exec wrangler deploy --var ALLOWED_ORIGINS:https://openleaf.seba.zip
curl https://openleaf-relay.<account-subdomain>.workers.dev/health    # expect: ok
```

(Or copy the proposed `proposed/relay.wrangler.jsonc` over `apps/relay/wrangler.jsonc` and run a
plain `wrangler deploy`: it writes the same origin into the file instead of a flag, so a later
deploy cannot put the localhost origins back; [`proposed/README.md`](proposed/README.md) says how to
keep the tests' file.)
Creates: the Worker `openleaf-relay` and its Durable Object class `Room` (SQLite-backed, the only
kind on the Free plan; it stays empty), at `wss://openleaf-relay.<account-subdomain>.workers.dev`.
Costs: nothing within 100,000 Durable Object requests and 13,000 GB-s a day
([Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
Undo: `pnpm --filter @app/relay exec wrangler delete`.

### 9. Build the site with the production variables (the organizer)

1. Write `apps/web/.env.production.local` (ignored by git, read by Vite for `vite build`) with every
   variable of [`env.md`](env.md). Do **not** set `VITE_E2E_HOOKS`.
2. Bring the notices up to date and build:

   ```sh
   node apps/web/scripts/notices.ts          # rewrites the notices data; commit it if it changed
   pnpm --filter @app/web build              # apps/web/build/client
   node --env-file=apps/web/.env.production.local infra/release/make-headers.mjs > apps/web/build/client/_headers
   node --env-file=apps/web/.env.production.local infra/release/checks.mjs
   ```

   `checks.mjs` must print no failure. It refuses: a file over 25 MiB, more than 20,000 files, a
   missing notice (it lists them: they are known today, see [`notices.md`](notices.md)), no source
   address, a `localhost` address in the built files, an unset variable.

Creates: files on this computer only. Costs: nothing. Undo: delete `apps/web/build`.

### 10. The Pages project and the first upload (the organizer, with the owner present)

```sh
pnpm --filter @app/relay exec wrangler pages project create openleaf --production-branch=main
pnpm --filter @app/relay exec wrangler pages deploy ../web/build/client --project-name=openleaf --branch=main
```

Creates: the Pages project `openleaf` and its production deployment at `https://openleaf.pages.dev`
(if that name is taken, Cloudflare gives the project another `*.pages.dev` name: use the one it
prints from here on). A Direct Upload project "cannot switch to Git integration later"
([Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)). Costs:
nothing. Undo: dashboard, Workers & Pages, `openleaf`, Settings, Delete project — **only after step
11's CNAME record is deleted** (see there).

Check `https://openleaf.pages.dev` now with the first checks below, except sign-in (Google does not
know that origin, and should not: it is temporary).

### 11. Attach `openleaf.seba.zip` (the organizer in the dashboard, then the owner at the registrar)

1. Dashboard, Workers & Pages, `openleaf`, Custom domains, Set up a custom domain: `openleaf.seba.zip`.
   Cloudflare then shows the record to create: `openleaf` CNAME `openleaf.pages.dev`.
2. Then, and only then, the owner at the registrar of `seba.zip`: one record, name `openleaf`, type
   CNAME, value `openleaf.pages.dev` (the project's own `*.pages.dev` name). If the zone has CAA
   records, they must allow Cloudflare's certificate authorities (Cloudflare's list: letsencrypt.org,
   pki.goog, ssl.com) or the certificate fails (Pages custom domains, "Known issues").
3. Wait until the dashboard shows the domain Active with its certificate.

**Why the CNAME comes last.** Cloudflare's own order is "Add the domain ... before adding the CNAME";
a CNAME made first fails with error 522 (Pages custom domains). There is also a takeover risk: a
CNAME that points at a `*.pages.dev` name whose project does not yet exist, or no longer exists,
could be claimed by whoever creates a Pages project of that name and adds `openleaf.seba.zip` to it,
and Cloudflare would then serve their site on the owner's name. Once our project holds both the
`pages.dev` name and the custom domain, nobody else can attach it. For the same reason, the undo goes
in the opposite order: **delete the CNAME at the registrar first**, then remove the domain from the
project (Custom domains, the domain's menu, Remove domain), then delete the project if wanted.
Costs: nothing (the domain is already the owner's).

### 12. Google Cloud console (the owner)

In the project that holds the OAuth client (the design's "Steps only you can do", 4):

1. **OAuth client** (APIs & Services, Credentials, the Web client): Authorized JavaScript origins, add
   `https://openleaf.seba.zip`. No redirect URI: the token model opens Google's own window. Keep the
   localhost origins for development, or use a separate client for development.
2. **API key for the Picker** (Credentials, the browser key): Application restrictions, Websites:
   `https://openleaf.seba.zip/*` and `https://docs.google.com/*` (the decision of 2026-11-30); API
   restrictions: the Google Picker API. Its value becomes `VITE_GOOGLE_API_KEY`.
3. **Branding** (OAuth consent screen): app name "Openleaf", support email, logo; home page
   `https://openleaf.seba.zip/`, privacy policy `https://openleaf.seba.zip/privacy`; authorized
   domain `seba.zip`. Google: "You must verify that you own all domains listed in your Authorized
   domains section", using Google Search Console
   ([verification requirements](https://support.google.com/cloud/answer/13464321)). Search Console
   verifies a domain with a TXT record: one more record at the registrar, which the owner adds.
4. **Data access** (scopes): `https://www.googleapis.com/auth/drive.file` and
   `https://www.googleapis.com/auth/drive.install` (the button that adds the app to Drive's "Open
   with", `libs/storage-gdrive/src/auth.ts`). If the settings folder decided on 2026-11-30 is built
   by then, also its scope (`drive.appdata`). All three are non-sensitive scopes.
5. **Drive UI integration** (APIs & Services, Google Drive API, Drive UI integration): application
   name and icons; Open URL `https://openleaf.seba.zip/open` (Drive adds `?state=...`, read by
   `libs/storage-gdrive/src/open-with.ts`); default MIME type `application/vnd.texproj+zip` and file
   extension `texproj` (`libs/storage-gdrive/src/drive.ts`).
6. **Audience**: publish from Testing to In production ("Apps in development, testing or staging are
   not applicable for verification"), then "Prepare for Verification"
   ([brand verification](https://support.google.com/cloud/answer/13461325)). What Google will ask
   for: an app name and logo; a home page "hosted on a verified domain you own" that "must describe
   your app's functionality" and "can not be only a login page", and links the privacy policy; a
   privacy policy on the same domain that "must disclose how your app accesses, uses, stores, and/or
   shares Google user data" (the privacy page must therefore be final, including Zotero's remembered
   key); the authorized domain verified in Search Console. Google gives no timeline; it writes to the
   project's owners and editors by email.

Creates: settings only. Costs: nothing. Undo: remove the origin, the website and the scopes; move
the app back to Testing.

### 13. First checks on the live site (the organizer, with the owner present)

Open `https://openleaf.seba.zip` in Chrome and in Firefox with the developer tools open.

- [ ] `/`, `/es`, `/de`, `/fr`, `/privacy`, `/licenses` and `/es/licenses` load, in their language,
      with status 200 (a redirect to a trailing slash first is acceptable; note it).
- [ ] `/licenses` shows the source link (not "the source will be linked here") and the footer's
      "Source code" link goes to the repository.
- [ ] `/projects` and `/p/anything` load the app with status 200 (the `_redirects` rewrites), and
      `/no-such-page` shows the app's "not found" page with status 404.
- [ ] Response headers of `/` and of a file under `/assets/`: the Content Security Policy,
      `Cross-Origin-Opener-Policy: same-origin-allow-popups`, and `Cache-Control` (immutable on
      `/assets/`, revalidated on HTML) as in [`headers.md`](headers.md). The console shows no
      `Content-Security-Policy` violation in any check below.
- [ ] `/selftest`: every check passes (WebAssembly, storage, crypto, engine download and a
      hello-world compile, the package server, a relay echo, Google reachability).
- [ ] A new project compiles a pdfLaTeX, a XeLaTeX and a LuaLaTeX document; the network panel shows
      the TeX files from `openleaf-texlive.<account-subdomain>.workers.dev` with
      `content-encoding: br` on `core.data`, and a reload fetches none of them again.
- [ ] Spell check underlines a misspelt word, in English and in German.
- [ ] Sign in with Google: the window opens, closes, and the account appears (this is where a wrong
      COOP breaks it). Save to Drive; reload; the project is still there.
- [ ] Share a project with a second account; open the link in another browser profile; approve with
      the Picker (Chrome, and Brave with Shields up: expect the "Open with" path to be offered);
      type in both and see the text and the cursors.
- [ ] Drive's "Open with" opens a `.texproj` file in Openleaf.
- [ ] Zotero: connect a read-only key and import a collection (needs a key of the owner's).
- [ ] The next day: Workers & Pages, the two Workers, Metrics: requests of the first day, against
      [`limits.md`](limits.md).

## Questions for the owner

1. **The source repository's address** (`VITE_SOURCE_REPOSITORY_URL`). Nothing can be published
   without it: the AGPL's offer of source, the Licenses page and the footer depend on it, and
   `checks.mjs` fails until it is set. The source of the engine build is TeXlyre's public repository;
   the app's own changes to it are in this repository.
2. **The TeX files' host.** The plan uses a Worker on `workers.dev` because `seba.zip`'s DNS stays at
   the registrar. Its cost is Worker requests: about 1,000 first visits a day before the free 100,000
   run out, and the relay shares that count ([`limits.md`](limits.md)). Would you rather (a) keep it
   and move to Workers Paid ($5 a month) if it fills, (b) put a domain's DNS on Cloudflare (a free
   full setup: `seba.zip` itself, or a second domain for about $10 a year) so the bucket gets a custom
   domain, Cloudflare's cache and no Worker requests, or (c) accept the cap?
3. **The copyright line of the app.** The Licenses page says "The Openleaf contributors". Should it
   name a person or year instead?
4. **The missing notices** ([`notices.md`](notices.md)): they block publishing. Taking them from the
   upstream repositories needs network access this preparation did not have. May the organizer fetch
   them (licence files only, from the projects' own repositories)?
5. **The Content Security Policy on day one:** enforced, or `Content-Security-Policy-Report-Only` for
   the first day while the checks run? This plan proposes report-only for the first deployment to
   `*.pages.dev`, then enforced before the CNAME is created ([`headers.md`](headers.md)).
6. **Development keys.** Keep `http://localhost:5200` on the production OAuth client and API key, or
   create a separate development client?
