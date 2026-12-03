# Contributing to Openleaf

- Work on a branch and open a pull request: `main` publishes.
- Before you push: `bun run typecheck` in the package you changed, `bun x eslint --max-warnings 0 <paths>`
  from the root, and the tests of the flow you touched.
- The house rules are in [`AGENTS.md`](AGENTS.md), for people and coding agents alike. The one that
  surprises: source files carry no comments, and the reason for a change goes in the commit body.
- Commits, pull requests and everything written in the repository are in English; the `language` workflow
  checks the pull request and its commits.
- German and French need a review by native speakers who write LaTeX
  ([`libs/i18n/README.md`](libs/i18n/README.md)).

## Tools and ports

[`README.md`](README.md#run-it-locally) has the commands that start the app.

Bun installs the packages and launches the scripts; Node runs every tool (Vitest, Playwright,
React Router, tsc, ESLint, turbo, wrangler), because Bun honours their `#!/usr/bin/env node` line. Keep Node
on `PATH`: without it Bun would run those tools itself. Never add `--bun` to these commands.

Ports: web dev 5200, e2e preview 5201, TeX assets 5190.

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
slice only through its `api.ts` and `*-port.ts` files; the shipped code of `use-cases/` reaches a slice the same way; `shared/` imports no slice;
neither a slice nor `shared/` imports the barrels or `use-cases/`;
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

## Privacy of the tooling

Telemetry is off: Turborepo (`TURBO_TELEMETRY_DISABLED`), and `DO_NOT_TRACK=1` in every self-test run and in CI.
