# Openleaf

A LaTeX editor that runs entirely in the browser. Design: `docs/superpowers/specs/2026-11-29-openleaf-design.md`.
Current plan: `docs/superpowers/plans/2026-11-29-m1-local-editor.md`. License: AGPL-3.0-only (`LICENSE`).

## Requirements

Node 24.14.1 and Bun 1.4.5. Playwright's Chromium (and Firefox, for optional runs): `bun x playwright install chromium`.

Bun installs the packages and launches the scripts; Node runs every tool (Vitest, Playwright, Storybook,
React Router, tsc, ESLint, turbo, wrangler), because Bun honours their `#!/usr/bin/env node` line. Keep Node
on `PATH`: without it Bun would run those tools itself. Never add `--bun` to these commands.

```sh
bun install
bun run selftest          # static, core, adapters, components, e2e; prints one table
bun run selftest --full   # also the template corpus
bun run selftest core e2e # only the named layers
bun run dev               # web app on http://localhost:5200
bun run storybook         # component gallery on http://localhost:6006
bun run i18n:check        # every language has every key
```

Ports: web dev 5200, e2e preview 5201, TeX assets 5190, Storybook 6006. Port 5173 is left to the Drive spike.

## Layout (hexagonal monorepo)

| Folder | Role | May import |
|---|---|---|
| `packages/domain`, `packages/application` (`@core/*`) | The hexagon: pure TypeScript domain rules, use cases, port interfaces | `application` imports `domain`; nothing else, no vendor package (`vitest` only in tests and `src/testing/`) |
| `libs/*` (`@lib/*`) | One adapter per technology, plus the shared `ui`, `i18n`, `config` | `@core/*`, `@lib/ui`, `@lib/i18n`, `@lib/config`; never another adapter |
| `apps/web`, `apps/storybook` (`@app/*`) | Deployables and wiring | anything |
| `infra/*` (`@infra/*`) | Asset builds (TeX Live tree, engine bundle) | anything |
| `tests/e2e`, `tests/corpus` | Playwright | anything |

The import rules are the ESLint rule `openleaf/boundaries` (`libs/config/eslint/boundaries.js`), proved by
`libs/config/test/boundaries.test.mjs`. Relative paths that climb into another package count too.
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

## Stories and the components layer

Put `*.stories.tsx` next to the component, in `libs/<name>/src/` or `apps/web/app/features/<feature>/`.
`apps/storybook` collects them. Use CSF 3 with `import type { Meta, StoryObj } from '@storybook/react-vite'`
and `export default meta`. Stories render inside the i18n provider (toolbar: language) and the theme
class (toolbar: light/dark).

`bun run selftest components` (or `cd apps/storybook && bun run test`) runs every story twice
(projects `storybook-light`, `storybook-dark`) in headless Chromium and, per story:
renders it, runs its `play` function, fails on any axe-core accessibility violation
(`parameters.a11y.test = 'error'`), and compares a screenshot of the page with
`__screenshots__/<file>/<story>-<theme>-chromium-linux.png` next to the story file.
A new story fails once while its reference is written; look at the image, then run again.
After an intended visual change: `cd apps/storybook && bun run test:update`, look at the
images, commit them. CI (`CI=true`) skips the pixel comparison, since references are
recorded on developer machines; set `STORYBOOK_SCREENSHOTS=off` to skip it locally.

## UI kit and translations

shadcn/ui components (style `base-nova` on Base UI, Tailwind CSS v4) live only in `libs/ui`;
import them from `@lib/ui`. Add one with `bun x shadcn@4.23.1 add <name>` inside `libs/ui`,
then pin any new dependency exactly and export it from `libs/ui/src/index.ts`.
Theme tokens: `libs/ui/src/styles/globals.css` (light on `:root`, dark on `.dark`).

Every user-visible string goes through `@lib/i18n` (`useT()`); ESLint rejects literal JSX text
outside tests and stories. Catalogs: `libs/i18n/locales/{en,es,de,fr}/*.json`.

## Privacy of the tooling

Telemetry is off: Storybook (`core.disableTelemetry`, `--disable-telemetry`), Turborepo
(`TURBO_TELEMETRY_DISABLED`), and `DO_NOT_TRACK=1` in every self-test run and in CI.
