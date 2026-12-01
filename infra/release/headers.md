# Response headers of the site

The draft is [`_headers.template`](_headers.template). [`make-headers.mjs`](make-headers.mjs) fills
in the TeX files' origin and the relays' origins from the build's variables and prints the
`_headers` file that goes into `apps/web/build/client/` before the upload (README, part B, steps 7
and 10). The site is served by Workers static assets on `openleaf.seba.zip` (decided again on
2026-11-30, with the zone on Cloudflare), which applies the file to its static responses
([Workers headers](https://developers.cloudflare.com/workers/static-assets/headers/), page dated
2026-11-12: "Rules are applied in the order they appear in the file", a header set twice has its
values "joined with a comma separator", `! Name` removes a header an earlier rule added, "up to 100
header rules", "Each line ... has a 2,000 character limit"). The TeX files are at
`https://openleaf-tex.seba.zip` and the relay at `wss://openleaf-relay.seba.zip`.

**What `apps/web/scripts/serve-build.mjs` sets today**, the local stand-in for the host: only
`Content-Type`. No policy, no COOP, no caching header. It now also applies `build/client/_headers`
when one exists (added with this draft; the normal and test builds have none, so their behaviour is
unchanged), so the policy can be tried locally with `cd apps/web && bun run preview` after step 7.

Marks used below: **[code]** found in this repository (file cited); **[doc]** read in a document
(cited); **[unconfirmed]** neither: to be checked in the browser on the first day.

## Content Security Policy for the pages

```
default-src 'self';
script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client https://apis.google.com;
style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style;
img-src 'self' blob: data:;
font-src 'self' data:;
connect-src 'self' <TeX files' origin> <relay wss origins> https://www.googleapis.com https://accounts.google.com/gsi/ https://api.zotero.org;
frame-src https://accounts.google.com/gsi/ https://docs.google.com;
worker-src 'self';
manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

| Directive and source | Why | Where |
|---|---|---|
| `script-src 'self'` | The app's own bundles under `/assets/` | Vite build |
| `script-src 'unsafe-inline'` | The prerendered pages carry inline scripts: the theme boot script (`apps/web/app/root.tsx`, `THEME_BOOT_SCRIPT`) and React Router's hydration scripts (seven plain inline scripts and one inline module script in a build of `index.html` read on 2026-11-30). Their content differs per page (loader data), so one static list of hashes cannot cover them. **[code]** To drop it later: a post-build step that hashes each page's inline scripts and writes one rule per prerendered path, plus one for `__spa-fallback.html` and `404.html` (about 30 rules, within the 100) | `root.tsx`; `build/client/index.html` |
| `https://accounts.google.com/gsi/client` (script), `/gsi/` (frame, connect), `/gsi/style` (style) | Google Identity Services. Google's own list: "add `https://accounts.google.com/gsi/client`" to script-src, "`https://accounts.google.com/gsi/`" to frame-src and connect-src, "`https://accounts.google.com/gsi/style`" to style-src | **[code]** `libs/storage-gdrive/src/auth.ts` (`GSI_SCRIPT_URL`); **[doc]** [GIS setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) |
| `https://apis.google.com` (script) | Google's API loader for the Picker, `https://apis.google.com/js/api.js`, then `gapi.load('picker')`. **[unconfirmed]** that every script the loader pulls in comes from `apis.google.com`, and whether the Picker needs `https://www.gstatic.com` or `https://content.googleapis.com` too | **[code]** `libs/storage-gdrive/src/picker.ts` |
| `frame-src https://docs.google.com` | The Picker is an iframe from `docs.google.com`; it is why the API key allows `https://docs.google.com/*` (decision of 2026-11-30). **[unconfirmed]** that no other Google host is framed | design, "Your decisions of 2026-11-30" |
| `connect-src https://www.googleapis.com` | Drive API v3 and its upload endpoint (`https://www.googleapis.com/upload/drive/v3`) | **[code]** `libs/storage-gdrive/src/drive.ts` (`GOOGLE_API_ORIGIN`) |
| `connect-src https://api.zotero.org` | Zotero's API, and nothing else of Zotero's | **[code]** `apps/web/app/composition/references.ts`, `libs/refs-zotero/src/zotero-source.ts`; design, M4 row 3 ("If a Content Security Policy is added, it must allow `https://api.zotero.org`") |
| `connect-src <TeX files' origin>` | `manifest.json` is fetched from the main thread; the engine files and tree from the worker (which has its own policy, below) | **[code]** `libs/compiler-busytex/src/index.ts` (`loadManifest`) |
| `connect-src <relay wss origins>` | The relays' WebSockets, `<relay>/r/<roomId>` | **[code]** `libs/transport-relay/src/relay-transport.ts`, `apps/web/app/composition/collab.ts` |
| `worker-src 'self'` | Three module workers, bundled under `/assets/`: the engine (`libs/compiler-busytex/src/index.ts`), PDF.js (`libs/pdf-viewer/src/documents.ts`), the spell check (`libs/spell-hunspell/src/index.ts`). No worker is built from a `blob:` URL in the production build. **[unconfirmed]** for Vite 8's output | **[code]** |
| `img-src blob: data:` | Image previews are `blob:` URLs (`apps/web/app/features/workspace/EditorPane.tsx`, `features/file-tree/FileTree.tsx`); `data:` for inline SVG and icons in CSS. The PDF is drawn into canvases, not images | **[code]** |
| `style-src 'unsafe-inline'` | Style attributes in React components (for example `libs/pdf-viewer/src/PdfViewer.tsx`, `libs/editor/src/DiffView.tsx`) and the `<style>` elements CodeMirror and sonner insert | **[code]** |
| `font-src 'self' data:` | The interface ships no web font (system fonts); PDF.js loads a PDF's embedded fonts through the FontFace API from bytes. **[unconfirmed]** whether any part asks for a `data:` font; kept to be safe | **[code]** no `@font-face` in `apps/web/app/app.css`, `libs/ui/src/styles` |
| no `'unsafe-eval'` on the pages | Nothing on the main thread evaluates code. PDF.js tries `new Function` once to test for eval support and falls back when the policy refuses it; the console then shows one report. Passing `isEvalSupported: false` in `libs/pdf-viewer/src/documents.ts` would silence it (not changed: not this package's folder) | **[code]** |
| no `'wasm-unsafe-eval'` on the pages | WebAssembly runs only in the workers (engine, spell check). **[unconfirmed]**: if a browser applied the page's policy to its workers instead of their own (the older behaviour of some browsers), the engine would fail: the first checks compile in Chrome and Firefox | **[code]** |
| `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` | Nothing embeds the site; no plugins, no `<base>`, no form posts elsewhere | |

Blob URLs for PDF downloads (`apps/web/app/features/workspace/Workspace.tsx`) are navigations of a
download link, which `connect-src` and `img-src` do not govern.

## Content Security Policy for the workers (`/assets/*`)

```
default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' <TeX files' origin>; connect-src 'self' <TeX files' origin>
```

A dedicated worker loaded from a URL gets the policy delivered with its own script, not the page's.
So the `/assets/*` rules first detach the page policy and then set this one. It applies to every
hashed file, but a policy on a script or stylesheet loaded by a page has no effect.

| Source | Why | Where |
|---|---|---|
| `'unsafe-eval'` | The engine worker fetches BusyTeX's classic scripts from the TeX files' host and runs them with an indirect `eval` (module workers have no `importScripts`) | **[code]** `libs/compiler-busytex/src/worker.ts`, `loadScript` |
| `'wasm-unsafe-eval'` | `busytex.wasm`, `biber.wasm`, `hunspell.wasm` | **[code]** worker files of `libs/compiler-busytex` and `libs/spell-hunspell` |
| `connect-src <TeX origin>` | The engine files, the index, the tree (including the synchronous `XMLHttpRequest` of the engine's lookups) | **[code]** `worker.ts` (`syncGet`), `tree-client.ts` |
| `connect-src 'self'` | The spell check's engine and dictionaries, under `/assets/` | **[code]** `libs/spell-hunspell/src/worker.ts` |

**[unconfirmed]** whether Workers static assets applies two rules for the same pattern (`/assets/*`
twice: detach, then set) in that order; its page says a `!` only removes headers that earlier rules
added, "so the narrower rule must come after the broader one", but does not show the same pattern
twice. If it does not, put
the worker policy in the first `/assets/*` rule after the `!` line, or name the workers' policy on
`/assets/worker-*` only. The first checks read the headers of `/assets/` files.

## Report-only first

`make-headers.mjs --report-only` writes `Content-Security-Policy-Report-Only` instead: the browser
reports each violation in the console and blocks nothing. The plan (open question 1 of the README):
the first deployment to `openleaf.seba.zip` is report-only, the first checks run, the template is
fixed if needed, and the enforced policy is deployed the same day (README, part B, steps 9 to 11).
There is no `workers.dev` stage any more: the site's only address is its custom domain, the one
Google's OAuth client knows. There is no report endpoint (the site has no server); the console is
the report.

**[unconfirmed]** whether `_headers` applies to the `404.html` answer of `not_found_handling`. The
headers page says custom headers "are not applied to responses generated by your Worker code"; the
site has no Worker code, but the page does not mention `not_found_handling`. The first checks read
the headers of `/no-such-page`.

## Cross-Origin-Opener-Policy: `same-origin-allow-popups`

Google sign-in opens Google's own window from a click (`libs/storage-gdrive/src/auth.ts`, the token
model's `requestAccessToken`) and that window answers the page. With `same-origin`, the page and a
cross-origin window it opens are put in different browsing context groups and the answer never
arrives. Google: when FedCM is not in use, set COOP to "`same-origin-allow-popups`"; with FedCM "the
browser directly renders popups and no changes are necessary"
([GIS setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid), read
2026-11-30). The token model's own page says nothing about COOP
([token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)): **[doc,
partly]**. `same-origin-allow-popups` keeps other sites that open Openleaf from scripting it, and
keeps the sign-in window working.

Not set: `Cross-Origin-Embedder-Policy`. The engine needs no cross-origin isolation
(`crossOriginIsolated` was false in every run of the M0 spikes: `spikes/engine-bench/RESULT.md` and
`spikes/texlive-hosting/RESULT.md` at commit 5d5dd45), and COEP would block Google's and the TeX
host's responses unless they sent CORP headers.

## Caching

| Paths | Header | Why |
|---|---|---|
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` | Vite names these files by their content hash; a new build gives new names |
| everything else (`/`, `/es`, `/privacy/`, `/__spa-fallback.html`, `*.data`, `/templates/*`, `/_redirects`) | none set: Workers static assets sends `Cache-Control: public, max-age=0, must-revalidate` and an `ETag` | The HTML names the current hashed files and must be revalidated on every visit. Templates keep fixed names. ([Workers headers](https://developers.cloudflare.com/workers/static-assets/headers/), "Default headers": "`Cache-Control: public, max-age=0, must-revalidate`" when the request has no `Authorization` or `Range` header, and an `ETag` that "is a hash of the static asset file") |

The TeX files (R2, custom domain `openleaf-tex.seba.zip`) carry `Cache-Control: public,
max-age=31536000, immutable` on every object under the version prefix (set at upload), which the
zone's cache rule respects (README, part B, step 5). `manifest.json` is fetched with
`cache: 'no-cache'` by the app, so a new upload under a new version is picked up by the next build
that names it.

## The other headers

`X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin` (the join link
keeps the Drive file id in the fragment, which no referrer carries: `apps/web/app/composition/collab.ts`,
`shareLink`); `Permissions-Policy` turning off what the app never uses; `X-Frame-Options: DENY` for
browsers without `frame-ancestors`; `Strict-Transport-Security: max-age=31536000` without
`includeSubDomains` (it covers `openleaf.seba.zip` only, not the owner's other names). Remove the HSTS
line if the owner prefers not to commit to HTTPS on that name for a year.
