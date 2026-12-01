<p align="center">
  <a href="https://openleaf.seba.zip">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/wordmark-dark.svg">
      <img src=".github/readme/wordmark.svg" alt="Openleaf" width="300">
    </picture>
  </a>
</p>

<p align="center">
  <b>A LaTeX editor that compiles in your browser.</b><br>
  No account, no queue, no compile timeout.
</p>

<p align="center">
  <a href="https://openleaf.seba.zip"><b>Open the editor</b></a> ·
  <a href="https://openleaf.seba.zip/privacy">Privacy</a> ·
  <a href="https://openleaf.seba.zip/licenses">Licenses</a>
</p>

<p align="center">
  <a href="https://github.com/storrealbac/openleaf/actions/workflows/selftest.yml"><img src="https://github.com/storrealbac/openleaf/actions/workflows/selftest.yml/badge.svg?branch=main" alt="selftest"></a>
</p>

<p align="center">
  <a href="https://openleaf.seba.zip">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/editor-dark.png">
      <img src=".github/readme/editor-light.png" alt="The Openleaf editor: the files of a project, the LaTeX source of an article and its compiled PDF, side by side" width="900">
    </picture>
  </a>
</p>

Openleaf runs TeX Live 2026 inside the browser tab, as WebAssembly. Your document compiles on your own
computer, for as long as it needs, and no server ever receives it. Projects are kept in the browser and, if
you choose, in your own Google Drive. The site itself is static files.

Free software under the AGPL-3.0. Not affiliated with Overleaf; it imports the zips Overleaf exports.

## What you get

**Compiling**

- pdfLaTeX, XeLaTeX and LuaLaTeX, with BibTeX and Biber.
- The TeX Live 2026 tree, about 156,000 files: the browser fetches the ones a document asks for and keeps
  them in its cache.
- Auto-compile, draft mode, stopping at the first error.
- Errors and warnings read from the log, each with its file and line.
- A jump from a line of the source to its place in the PDF, and back.
- A word count, counted the way texcount counts.

**Writing**

- Code mode: CodeMirror 6 with LaTeX highlighting, find and replace, folding, and completion of commands,
  labels, citations and files from the whole project.
- Visual mode: headings, styled text, lists, formulas, tables and figures drawn in place, over the same source.
- Vim and Emacs key bindings.
- A palette of math symbols and a command palette.
- Spell check on your device, in English (US and UK), Spanish, German and French.

**Working together**

- Sharing by email through Google Drive, as an editor or a viewer.
- Live editing with cursors, comments, tracked changes and chat.
- A history of versions: name one, compare two, restore a version or a single file.
- Encryption in the browser: the relay forwards frames it cannot read.

**Projects**

- A gallery of templates, dedicated to the public domain: article, thesis, IEEE and ACM papers, Beamer
  slides, letter, CV, poster, homework.
- Zip import (for example a project exported from Overleaf), zip export, PDF download.
- Tags, archive and trash.
- References from Zotero: a library or a collection linked as a `.bib` file (BibTeX or BibLaTeX) that you
  refresh when it changes.

The interface is in English, Spanish, German and French, light or dark.

## Where your data goes

```mermaid
flowchart TB
  site["Static site"] -->|"the app"| browser
  tex["TeX file server"] -->|"packages and fonts, on demand"| browser
  subgraph browser["Your browser"]
    direction LR
    engine["TeX Live 2026 (WebAssembly)"]
    editor["Editor and PDF viewer"]
    store[("Projects (IndexedDB)")]
    editor --> engine
    editor --> store
  end
  browser <-->|"encrypted frames"| relay["Relay"]
  browser <-->|"only if you sign in"| drive["Your Google Drive"]
  browser -->|"only with your key"| zotero["Zotero"]
```

| Part | What it does | What it sees |
|---|---|---|
| The site | Serves the app as static files | What any website sees of a request |
| The TeX file server | Serves the engine and the TeX Live files | Which files your browser asks for; never a document |
| The relay | Forwards live edits, cursors and chat between the people in a project | Your IP address, a random room code, and when and how much is sent. Every frame is encrypted (AES-GCM) with the project's room key, which the relay never gets. It stores nothing |
| Google Drive | Only if you sign in: keeps the projects you save there, and decides who may open a shared one | The files the app created or that you opened with it (scope `drive.file`) |
| Zotero | Only if you connect a key: gives your references | The requests made with your key |

Each browser signs its changes with an Ed25519 key that never leaves it, so the others in a project can check
whose changes they are. There is no analytics, advertising or tracking code. The whole account is on the
[Privacy page](https://openleaf.seba.zip/privacy).

## Run it locally

You need Node 24.14.1 and Bun 1.4.5.

```sh
bun install
(cd infra/texlive && bun run prepare-assets)   # once: downloads TeX Live 2026 and builds infra/texlive/vendor/site/, about 3.4 GB
(cd infra/texlive && bun run serve)            # the TeX files on http://localhost:5190; leave it running
bun run dev                                    # the app on http://localhost:5200, in another terminal
```

That is the editor with projects in the browser. Google Drive, sharing and live editing are off until you
give the app a Google OAuth client id and a relay: [`apps/web/README.md`](apps/web/README.md), "Settings".
A relay for your machine is `cd apps/relay-node && ALLOWED_ORIGINS=http://localhost:5200 bun run start`.

Bun installs the packages and launches the scripts; Node runs every tool (Vitest, Playwright,
React Router, tsc, ESLint, turbo, wrangler), because Bun honours their `#!/usr/bin/env node` line. Keep Node
on `PATH`: without it Bun would run those tools itself. Never add `--bun` to these commands.

Ports: web dev 5200, e2e preview 5201, TeX assets 5190. Port 5173 is left to the Drive spike.

## Tests

The tests need Playwright's Chromium (and Firefox, for optional runs): `bun x playwright install chromium`.

```sh
bun run selftest          # static, core, adapters, e2e; prints one table
bun run selftest --full   # also the template corpus
bun run selftest core e2e # only the named layers
bun run i18n:check        # every language has every key
```

| Layer | What it checks |
|---|---|
| `static` | Types, import rules, untranslated strings, missing translations, bundle size |
| `core` | Domain rules and use cases against fakes (Node) |
| `adapters` | Adapter contract suites and library tests (real Chromium) |
| `e2e` | The built app in headless Chromium (Playwright) |
| `corpus` | Real templates compile to the expected PDF (Playwright); only with `--full` |

The app tests itself too: `/selftest` runs its checks in the browser you open it with
([on the live site](https://openleaf.seba.zip/selftest)).

## Layout (hexagonal monorepo)

| Folder | Role | May import |
|---|---|---|
| `packages/domain`, `packages/application` (`@core/*`) | The hexagon: pure TypeScript domain rules, use cases, port interfaces; in `application`, `src/features/<slice>/` holds one use case with its own port, fake and contract suite | `application` imports `domain`; nothing else, no vendor package (`vitest` only in tests and in a `testing/` folder under `src/`) |
| `libs/*` (`@lib/*`) | One adapter per technology, plus the shared `ui`, `i18n`, `config` | `@core/*`, `@lib/ui`, `@lib/i18n`, `@lib/config`; never another adapter |
| `apps/web`, `apps/relay`, `apps/relay-node` (`@app/*`) | Deployables and wiring | anything |
| `infra/*` (`@infra/*`) | Asset builds (TeX Live tree, engine bundle), the release, the self-hosted relay | anything |
| `tests/e2e`, `tests/corpus` | Playwright | anything |

The adapters, one technology each:

| Adapter | Technology |
|---|---|
| `libs/compiler-busytex` | The TeX engine: [texlyre-busytex](https://github.com/TeXlyre/texlyre-busytex), TeX Live 2026 in WebAssembly |
| `libs/editor` | CodeMirror 6, with the visual mode and the Vim and Emacs key bindings |
| `libs/pdf-viewer` | PDF.js |
| `libs/math` | MathJax, for the formulas of the visual mode |
| `libs/spell-hunspell` | Hunspell in WebAssembly and its dictionaries |
| `libs/collab-yjs`, `libs/transport-relay`, `libs/crypto-web` | Live editing: Yjs documents, the socket to the relay, Web Crypto |
| `libs/storage-local`, `libs/storage-gdrive` | Projects in IndexedDB and in Google Drive |
| `libs/refs-zotero` | The Zotero API |
| `libs/archive-zip` | Zip import and export (fflate) |

The import rules are the ESLint rule `openleaf/boundaries` (`libs/config/eslint/boundaries.js`), proved by
`libs/config/test/boundaries.test.mjs`. Relative paths that climb into another package count too.
In `packages/application/src`, a slice (`features/<slice>/`) imports its own files, `shared/` and `@core/domain`, and another
slice only through its `api.ts` and `*-port.ts` files; `shared/` imports no slice; neither imports the barrels or `use-cases/`;
shipped code imports no `testing/` folder (`libs/config/test/slice-boundaries.test.mjs`).

Rules born of past bugs, each proved by a test beside it:

- `openleaf/no-unhandled-chain`: a discarded `.then`/`.finally` chain handles its rejection.
- `no-restricted-imports` in `apps/web/app`: PDF.js, MathJax, Hunspell, the engine and every catalog only where
  they belong (`libs/config/eslint/web-entries.js`).
- `no-restricted-properties` in tests: `indexedDB.deleteDatabase` only in a `test/databases.ts` helper.

Configuration rules (`libs/config/eslint/configuration.js`):

- `openleaf/config-read-once`: `import.meta.env` and `process.env` only in `apps/web/app/config.ts` and
  `apps/relay-node/src/main.ts`.
- `openleaf/no-fallback-destination`: no address literal stands in for a missing value.
- `openleaf/test-hooks-in-composition`: the end-to-end `window.__<name>` globals only in
  `apps/web/app/composition/page-hooks.ts`.

`spikes/` is throwaway M0 code: outside the workspace, lint and tests.

Packages are consumed as TypeScript source through `exports`; there is no per-package build.

## Working in one package

Every package has `test` (`vitest run`) and `typecheck` scripts:

```sh
cd libs/editor && bun run test
cd libs/editor && bun run typecheck
bun run --filter @core/domain --filter @core/application test
```

- **Node tests** (`packages/*`, `libs/config`, `libs/i18n`, `libs/testing`, `libs/ui`, `apps/web`):
  `vitest.config.ts` uses `nodeTest()` from `@lib/config/vitest/node`.
  Files: `src/**/*.test.ts(x)` and `test/**/*.test.ts(x)`.
- **Browser-mode tests** (`libs/compiler-busytex`, `storage-local`, `collab-yjs`, `crypto-web`, `archive-zip`,
  `editor`, `pdf-viewer`): `vitest.config.ts` uses `browserTest()` from `@lib/config/vitest/browser`
  (Vitest browser mode, Playwright provider, headless Chromium). In tests,
  `import { page, userEvent } from 'vitest/browser'`; render React with
  `import { render } from 'vitest-browser-react'`. Pass `browserTest({ browsers: ['chromium', 'firefox'] })`
  to add Firefox.
- **Contract suites and fakes** come from `@core/application/testing`: `compilerContract`,
  `projectStoreContract`, `projectDocumentContract`, `archiveContract`, `cryptoContract`, and
  `FakeCompiler`, `MemoryProjectStore`, `MemoryProjectDocumentPort`, `FakeArchive`, `FakeCrypto`.
  An adapter proves itself with, for example, `archiveContract(() => createZipArchive())` in a test file.
- **Every port is required.** `createApp` throws `MissingPortError` (its `missing` lists the names) for a
  composition that leaves one out, and builds nothing; no in-memory stand-in takes its place. Tests and the
  self-test page pass `inMemoryPorts()` from `@core/application/fakes` for the ports they are not about (no spell
  check engine, the chat, organization, personal words and sync choice in memory, `personalRemote: null`).

## UI kit and translations

shadcn/ui components (style `base-nova` on Base UI, Tailwind CSS v4) live only in `libs/ui`;
import them from `@lib/ui`. Add one with `bun x shadcn@4.23.1 add <name>` inside `libs/ui`,
then pin any new dependency exactly and export it from `libs/ui/src/index.ts`.
Theme tokens: `libs/ui/src/styles/globals.css` (light on `:root`, dark on `.dark`).

Every user-visible string goes through `@lib/i18n` (`useT()`); ESLint rejects literal JSX text
outside tests. Catalogs: `libs/i18n/locales/{en,es,de,fr}/*.json`.

## Hosting your own

Three parts, none of which holds a document:

1. **The site**: `cd apps/web && bun run build` writes static files to `apps/web/build/client`. The build
   must be given `VITE_ASSETS_BASE_URL` (where the TeX files are) and `VITE_RELAY_URLS` (empty builds a site
   without live editing); every variable is in [`apps/web/README.md`](apps/web/README.md). The host must
   apply the rewrites of `_redirects` and should send the headers of
   [`infra/release/headers.md`](infra/release/headers.md).
2. **The TeX files**: `infra/texlive/vendor/site/` on any static host that answers the site's origin with
   CORS headers and caches for a long time; the files never change under a version
   ([`infra/texlive/README.md`](infra/texlive/README.md)).
3. **The relay**, only for live editing: a Cloudflare Worker with a Durable Object
   ([`apps/relay`](apps/relay/README.md)), or the same relay on Node
   ([`apps/relay-node`](apps/relay-node/README.md)), which `infra/selfhost` runs in a container:

   ```sh
   cd infra/selfhost && ALLOWED_ORIGINS=https://<your-site> docker compose up -d --build   # 127.0.0.1:8788
   ```

Google Drive and sharing need a Google Cloud OAuth client of your own that lists your site's origin.

[openleaf.seba.zip](https://openleaf.seba.zip) runs on Cloudflare's free plan: Workers static assets, an R2
bucket for the TeX files and a Worker for the relay. [`infra/release/README.md`](infra/release/README.md) is
that deployment, step by step. A push to `main` publishes the site after a green self-test
(`.github/workflows/deploy.yml`).

If you serve a changed Openleaf to others, the AGPL asks you to offer them its source: set
`VITE_SOURCE_REPOSITORY_URL` to your repository, and the Licenses page and the footer link it.

## Contributing

- Work on a branch and open a pull request: `main` publishes.
- Before you push: `bun run typecheck` in the package you changed, `bun x eslint --max-warnings 0 <paths>`
  from the root, and the tests of the flow you touched.
- The house rules are in [`AGENTS.md`](AGENTS.md), for people and coding agents alike. The one that
  surprises: source files carry no comments, and the reason for a change goes in the commit body.
- German and French need a review by native speakers who write LaTeX
  ([`libs/i18n/README.md`](libs/i18n/README.md)).

## Privacy of the tooling

Telemetry is off: Turborepo (`TURBO_TELEMETRY_DISABLED`), and `DO_NOT_TRACK=1` in every self-test run and in CI.

## License

[AGPL-3.0-only](LICENSE). Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors.

The templates of the gallery are dedicated to the public domain (CC0 1.0). The TeX engine, the TeX Live
files, the editor, the PDF viewer, the spell checker and its dictionaries come from others under their own
licenses: the [Licenses page](https://openleaf.seba.zip/licenses) shows every notice.
