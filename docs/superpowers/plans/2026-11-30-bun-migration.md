# Moving the monorepo from pnpm to Bun: migration plan

Written 2026-11-30. Research only: nothing in the repository was changed. The repository was read at
`/home/storrealbac/Desktop/openleaf/.claude/worktrees/m4` (commit `1610428`). Paths below are relative
to that checkout unless they are URLs.

Tags: **[primary]** = read in the project's own docs, source or tracker. **[secondary]** = read in a
summary or a third party. **[inference]** = my conclusion from the sources cited beside it.

## 1. Summary

**Recommendation.**

1. Use Bun's **isolated** linker, not the hoisted one. It gives every workspace package its own
   `node_modules` with links to its direct dependencies, as pnpm does today. Then the six places that
   import through `../node_modules/<pkg>/…` keep working with no code change.
2. **Upgrade Bun before migrating**, from the installed 1.3.11 (released 2026-03-18) to the current
   1.4.x (1.4.5, released 2026-11-19), and pin it in `packageManager`. Several isolated-linker and
   peer-dependency bugs that matter here were fixed after 1.3.11 (section 9).
3. Migrate the lockfile with `bun pm migrate`, then **prove that no version moved** by comparing every
   `name@version` and its integrity hash in `pnpm-lock.yaml` and `bun.lock` (section 6) before
   anything is installed.
4. Keep `node` in every script for the first pass. Bun runs a script's `node …` and every tool's
   `#!/usr/bin/env node` with the real Node when Node is on `PATH`, so Vitest, Playwright, Storybook,
   React Router, tsc, ESLint, turbo and wrangler stay on Node with no flag.
5. Switch the project's own small servers and scripts to Bun's runtime only in a second, optional
   pass, one script at a time. Keep `apps/relay-node` and every script that drives Playwright on Node.
6. Two pnpm-specific outputs must be rewritten: the licence-notice generator (`apps/web/scripts/notices.ts`
   reads `pnpm-lock.yaml` and writes paths through `node_modules/.pnpm/`) and the release check that
   hashes `pnpm-lock.yaml`.

**Main risks.**

- **A second copy of a singleton package** (`@codemirror/state`, `@codemirror/view`, `yjs`, `react`,
  `vitest`, `vite`, `storybook`, `playwright`). Today pnpm installs exactly one copy of each. Bun's
  isolated linker had a bug that installed peer-dependency packages twice across workspaces; it was
  fixed in 1.4.4, not in 1.3.11. Checked by counting store entries (step 5).
- **Silent version drift** during migration. Bun 1.4.4 changed how peers are chosen. Checked by the
  lockfile comparison (section 6) and the per-workspace direct-dependency listing.
- **Environment leaking into builds.** Bun loads `.env`, `.env.local` and friends automatically for
  `bun run`. A developer's `apps/web/.env.local` could reach the end-to-end test build. Set `env = false`
  in `bunfig.toml` and prove it with a probe (step 2).

## 2. What changes

| File or kind of file | What changes | Why |
| --- | --- | --- |
| `package.json` (root) | Add `"workspaces": ["apps/*","packages/*","libs/*","infra/*"]` (written by `bun pm migrate`); `"packageManager": "bun@1.4.5"`; add `"trustedDependencies": ["esbuild","workerd"]`; scripts `dev`, `storybook`, `i18n:check` stop calling `pnpm --filter` | Bun reads workspaces from `package.json`, not `pnpm-workspace.yaml` [primary] (https://unpkg.com/bun-types@1.3.11/docs/pm/cli/install.mdx, "pnpm migration"). turbo needs the workspaces and the lockfile [primary] (https://turborepo.dev/docs/crafting-your-repository/structuring-a-repository). Bun does not migrate pnpm 11's `allowBuilds` (section 3.4). |
| `bunfig.toml` (new, root) | `telemetry = false`, `env = false`, `[install] linker = "isolated"`, `exact = true` | Linker made explicit; `exact` replaces `saveExact: true` from `pnpm-workspace.yaml:7`; `.env` loading off (section 3.6). Keys: [primary] https://unpkg.com/bun-types@1.3.11/docs/runtime/bunfig.mdx |
| `bun.lock` (new) / `pnpm-lock.yaml`, `pnpm-workspace.yaml` (removed last) | Lockfile replaced | Section 6 |
| `libs/testing/src/layers.ts` | Every step with `command: 'pnpm'` (lines 26, 41, 51, 52, 53, 69, 78, 91) becomes `bun x <tool>` or `bun run <script>` with a working directory; add an optional `cwd` to `Step` | The self-test runner spawns the package manager |
| `libs/testing/bin/selftest.mjs` | `relayTests` (line 56) uses `bun x turbo`; `spawn(...)` uses `cwd: join(root, step.cwd ?? '.')`; header comment | Same |
| `apps/web/scripts/notices.ts` | Read `bun.lock` instead of `pnpm-lock.yaml` (lines 244–257); comments at 11–12, 93, 325, 358, 387 | It parses pnpm's lockfile and its output paths go through `node_modules/.pnpm/` |
| `apps/web/app/features/spelling/licenses.ts:188` | Regex `^node_modules\/\.pnpm\/[^/]+\/node_modules\/` becomes `^node_modules\/\.(?:pnpm|bun)\/[^/]+\/node_modules\/`; comments at 7, 51 | Strips the store prefix for display |
| `apps/web/app/features/spelling/third-party.generated.json`, `third-party-texts.generated.ts`, `infra/release/notices-report.md` | Regenerated by `node apps/web/scripts/notices.ts` | 81 `?raw` imports point into `node_modules/.pnpm/...` and would not exist |
| `infra/release/checks.mjs:72-73,107` | Hash `bun.lock`; texts say `bun.lock`; build hint | It hashes `pnpm-lock.yaml` |
| `.github/workflows/selftest.yml` | `pnpm/action-setup` → `oven-sh/setup-bun@v2`; keep `actions/setup-node` with Node 24.14.1 but drop `cache: pnpm`; `bun install --frozen-lockfile`; `bun x playwright install --with-deps chromium`; `bun run selftest static core components` | setup-bun reads the version from `packageManager` when none is given [primary] (https://github.com/oven-sh/setup-bun) |
| `infra/selfhost/Dockerfile` | Replace corepack/pnpm with a copied Bun binary; `bun install --frozen-lockfile --production --ignore-scripts --filter @app/relay-node`; copy `bun.lock`, not `pnpm-workspace.yaml` | It installs with pnpm. The file says it was never built (line 3) |
| READMEs: `README.md`, `apps/relay/README.md`, `apps/relay-node/README.md`, `apps/web/README.md`, `infra/texlive/README.md`, `infra/release/README.md`, `infra/engine-build/README.md`, `libs/i18n/README.md`, `tests/corpus/README.md` | Commands rewritten (table in step 8) | They give pnpm commands |
| Comments naming pnpm | `apps/relay/tsconfig.json:3`, `apps/storybook/vitest.config.ts:12`, `apps/web/app/composition/drive.ts:20`, `references.ts:14`, `apps/web/wrangler.jsonc:4`, `infra/release/texlive-worker/wrangler.jsonc:3`, `infra/release/proposed/upload-r2.sh:11,39`, `infra/release/env.md:20`, `infra/release/headers.md:14`, `infra/release/notices.md:8`, `infra/texlive/scripts/check.mjs:43`, `infra/texlive/SIZES.md:3`, `libs/compiler-busytex/scripts/*.gen.ts`, `libs/compiler-busytex/test/default-prefetch.test.ts:21`, `libs/compiler-busytex/test/global-setup.ts:5,16`, `libs/i18n/src/setup.ts:137`, `libs/i18n/test/use-t.test.tsx:2`, `libs/spell-hunspell/src/assets.ts:11`, `libs/spell-hunspell/test/bench/engines.measure.ts:5`, `tests/e2e/playwright.config.ts:3-9,52`, `tests/e2e/drive.ts:10-11`, `tests/tools/template-previews.mjs:6` | Text only. Two are test-failure messages (`default-prefetch.test.ts:21`, `global-setup.ts:16`) that tell a person what to run |
| `docs/superpowers/specs/2026-11-29-openleaf-design.md` | Line 68 (tree), 123 ("pnpm workspaces + Turborepo"), the done rule (515, 534) and the self-test description (499) | Current rules name `pnpm selftest`. Older plans under `docs/superpowers/plans/` record past work: leave them |
| `spikes/*` | Nothing | Not in the workspace globs; each has its own `pnpm-lock.yaml` |
| `.gitignore`, `turbo.json`, `tsconfig*.json`, Vite and Vitest configs | Nothing | `node_modules/` already ignored; nothing in them names pnpm or `.pnpm` |

## 3. Findings

### 3.1 Bun versions and dates

- Bun 1.3.11 was released 2026-03-18; the current release is 1.4.5, 2026-11-19 [primary]
  (https://github.com/oven-sh/bun/releases). Docs on bun.com describe the current release; I read the
  1.3.11 docs from the `bun-types@1.3.11` package (https://unpkg.com/bun-types@1.3.11/docs/).
- From 1.4.0 the lockfile version changed: turbo had to add support for "bun lockfile version 2"
  (vercel/turborepo#13117, opened 2026-06-21, closed 2026-06-23) and version 3 (#13740, merged
  2026-08-14) [primary]. So a `bun.lock` written by 1.4.x is not for 1.3.11 [inference]. Everyone must
  use the pinned version.

### 3.2 Workspaces, `workspace:*`, `--filter`, catalogs

- Workspaces are a `workspaces` array in the root `package.json`; `workspace:*` is supported [primary]
  (https://bun.com/docs/pm/workspaces). The pnpm migration writes `pnpm-workspace.yaml`'s `packages`
  into `package.json` [primary] (https://unpkg.com/bun-types@1.3.11/docs/pm/cli/install.mdx, "Workspace
  Configuration").
- `--filter` works for `bun install`, `bun outdated` and running scripts [primary]
  (https://unpkg.com/bun-types@1.3.11/docs/pm/filter.mdx). `bun run --filter` respects dependency order
  and shows a live terminal view; in 1.3.11 `--elide-lines` defaults to 10 [primary]
  (https://unpkg.com/bun-types@1.3.11/docs/snippets/cli/run.mdx, line 31). For a dev server or a
  self-test step, run the script from the package's folder instead (`cd apps/web && bun run dev`), so
  the output is not cut [inference].
- Catalogs: `workspaces.catalog` / `catalogs` or top-level `catalog` in the root `package.json`;
  `catalog:` and `catalog:<name>` [primary] (https://bun.com/docs/pm/catalogs). This repository uses
  none (`pnpm-workspace.yaml` has `packages`, `saveExact`, `allowBuilds` only).

### 3.3 Lockfile and the migration from pnpm

- `bun.lock` is a text lockfile [primary] (https://unpkg.com/bun-types@1.3.11/docs/pm/lockfile.mdx).
  It is JSON with trailing commas [inference from the same page's link to
  https://bun.com/blog/bun-lock-text-lockfile; I did not open that post].
- Migration is automatic when `bun.lock` is absent; `pnpm-lock.yaml` stays unmodified; it keeps
  versions, resolution information, peer relations and patched dependencies; it moves `overrides` and
  `patchedDependencies` into `package.json`; it needs pnpm lockfile version 7 or higher; "there is
  currently no opt-out flag" [primary] (https://unpkg.com/bun-types@1.3.11/docs/pm/cli/install.mdx,
  "pnpm migration"). This lockfile is version 9.0 (`pnpm-lock.yaml:1`), which 1.3.11 accepts (it rejects
  only `< 7`) [primary] (https://github.com/oven-sh/bun/blob/bun-v1.3.11/src/install/pnpm.zig, lines
  103–133).
- `bun pm migrate` converts a lockfile **without installing** [primary]
  (https://unpkg.com/bun-types@1.3.11/docs/pm/cli/pm.mdx, "migrate"). Use it, so the comparison can
  run before anything touches `node_modules`.
- A pnpm migration sets `configVersion = 1`, which means the isolated linker in a workspace [primary]
  (https://unpkg.com/bun-types@1.3.11/docs/pm/isolated-installs.mdx, "Default behavior").
- Fixed after 1.3.11: "`bun pm migrate` left `trustedDependencies` out of `bun.lock`" (1.4.4) [primary]
  (https://bun.com/blog/bun-v1.4.4).

### 3.4 Lifecycle scripts: `trustedDependencies` against `allowBuilds`

- Only two installed packages have install scripts: `esbuild@0.28.2` and `workerd@1.20261127.1`, both
  `postinstall: node install.js` [primary] (scan of every `package.json` under
  `node_modules/.pnpm/`, run read-only on the checkout). No `binding.gyp` anywhere. Playwright,
  `@playwright/test` and sharp have no install script here, so Playwright's browsers are installed by
  a separate command, as today (`.github/workflows/selftest.yml:32`).
- pnpm 11 allows them through `allowBuilds` in `pnpm-workspace.yaml:9-13` [primary] (and
  `spikes/relay/RESULT.md:130` records that pnpm 11 ignores `pnpm.onlyBuiltDependencies`).
- Bun runs no dependency lifecycle script unless the package is in `trustedDependencies`; by default it
  trusts a built-in list [primary] (https://unpkg.com/bun-types@1.3.11/docs/pm/lifecycle.mdx). Both
  `esbuild` (line 162) and `workerd` (line 359) are on the 1.3.11 list [primary]
  (https://github.com/oven-sh/bun/blob/bun-v1.3.11/src/install/default-trusted-dependencies.txt).
- An explicit `trustedDependencies` array **replaces** the default list [secondary] (search summary of
  https://bun.com/docs/pm/lifecycle and https://bun.com/docs/guides/install/trusted). Bun's pnpm
  migration copies `onlyBuiltDependencies` into `trustedDependencies` in current source [primary]
  (https://github.com/oven-sh/bun/blob/main/src/install/pnpm.rs), but nothing in the source reads pnpm
  11's `allowBuilds` (code search for `allowBuilds` in oven-sh/bun found nothing) [primary, negative
  result]. So write `"trustedDependencies": ["esbuild", "workerd"]` by hand. It mirrors `allowBuilds`
  exactly and stops any other package from running scripts [inference].

### 3.5 Install layout: isolated linker

- Turned on by `bun install --linker isolated` or `[install] linker = "isolated"` in `bunfig.toml`
  [primary] (https://unpkg.com/bun-types@1.3.11/docs/pm/isolated-installs.mdx).
- Store: `node_modules/.bun/<name>@<version>/node_modules/<name>`, scoped names with `+`
  (`@scope+pkg@1.0.0`); top-level entries are symlinks into the store; workspace packages are
  symlinked to their source folders; a package with peers gets a directory name that encodes them
  [primary] (same page). Current docs show the peer part as a hash suffix,
  `package@1.0.0+f8a822eca018d0a1` [primary] (https://bun.com/docs/pm/isolated-installs).
- **Each workspace package gets its own `node_modules` with symlinks to its dependencies**: "Bun
  installs the package into the root `node_modules/.bun` store and symlinks it from the workspace's own
  `node_modules`" [primary] (https://github.com/oven-sh/bun/blob/main/docs/guides/install/workspaces.mdx).
  The root `node_modules` holds only the root's own dependencies (a workspace package is not linked
  there unless the root depends on it) [secondary]
  (https://forum.rescript-lang.org/t/rescript-12-monorepo-with-bun/7005,
  https://github.com/rescript-lang/end-to-end/issues/2).
- Like pnpm's hidden hoisting, 1.3.11 keeps a hidden fallback (`hidden_hoisted`) for packages inside
  the store [primary] (https://github.com/oven-sh/bun/blob/bun-v1.3.11/src/install/isolated_install.zig,
  lines 420–528). Current docs name it `node_modules/.bun/node_modules` and let `install.hoist = false`
  remove it [primary] (https://bun.com/docs/pm/isolated-installs).
- Files are hard-linked from Bun's cache on Linux [primary] (1.3.11 isolated-installs page, "Backend
  strategies"). The 1.4 "global virtual store" is opt-in (`install.globalStore`, default `false`)
  [primary] (https://bun.com/1.4). Leave it off: one closed issue shows a platform package in the
  global store not resolvable from a prerender chunk (oven-sh/bun#48042, closed 2026-11-06) [primary].

### 3.6 `bun run`, `--bun`, `bunx`, shebangs, `.ts`, `.mjs`, `.env`

- "By default, Bun respects this shebang and executes the script with `node`"; `--bun` overrides it
  [primary] (https://unpkg.com/bun-types@1.3.11/docs/runtime/index.mdx, lines 129–140). Same for `bunx`
  [primary] (https://bun.com/docs/pm/bunx).
- What decides it: Bun adds a temporary `node` → `bun` link to `PATH` only when `--bun` is given **or no
  `node` is found** (`needs_to_force_bun = force_using_bun or !found_node`) [primary]
  (https://github.com/oven-sh/bun/blob/bun-v1.3.11/src/cli/run_command.zig, lines 872–933). So with
  Node 24 on `PATH`, a script `node scripts/x.mjs` runs on Node, and so does every tool below
  [inference]. Never pass `--bun` to these scripts.
- Every tool this repository calls has `#!/usr/bin/env node` in its entry file: `turbo/bin/turbo`,
  `typescript/bin/tsc`, `eslint/bin/eslint.js`, `playwright/cli.js`, `@react-router/dev/bin.cjs`,
  `vitest/vitest.mjs`, `storybook/dist/bin/dispatcher.js`, `wrangler/bin/wrangler.js` [primary] (read
  in the installed packages under `node_modules/`).
- Scripts run in a subshell: bash, then sh, then zsh on Linux; Bun's own shell on Windows; `--shell`
  chooses [primary] (https://bun.com/docs/cli/run). The root scripts' `VAR=1 turbo …` prefixes keep
  working [inference].
- `pre`/`post` scripts run; a failing `pre` stops the script [primary] (same page). The repository has
  none [primary] (section 2 listing).
- Bun runs `.ts`, `.tsx`, `.js`, `.mjs` directly and supports `import.meta.dirname` and
  `import.meta.filename` as aliases [primary]
  (https://unpkg.com/bun-types@1.3.11/docs/runtime/module-resolution.mdx, lines 367–371).
- Bun loads `.env`, `.env.<NODE_ENV>`, `.env.local` automatically [primary]
  (https://unpkg.com/bun-types@1.3.11/docs/runtime/environment-variables.mdx, lines 10–14) and
  `env = false` in `bunfig.toml` turns it off [primary] (bunfig page, "env"). `apps/web/.gitignore:2-3`
  expects developers to keep `.env.local` files. Whether a file in the shell's environment wins over a
  `.env` value, and whether the root `bunfig.toml` applies when turbo runs `bun run` inside
  `apps/web`, the docs do not say. Step 2 tests both.

### 3.7 Node API compatibility of the project's own scripts

Bun 1.3.11 compatibility page [primary] (https://unpkg.com/bun-types@1.3.11/docs/runtime/nodejs-compat.mdx):
`fs` green (92% of Node's tests), `http` green ("outgoing client request body is buffered"), `os`,
`path` green, `stream` green, `url` green, `zlib` green (98%), `net` green, `child_process` yellow
(no `proc.gid`/`uid`, no `Stream` export, IPC cannot send socket handles), `crypto` yellow (missing
`secureHeapUsed`, `setEngine`, `setFips`), `module` yellow (missing `syncBuiltinESMExports`,
`Module#load()`, `module.register`), `worker_threads` yellow (some `Worker` options). `zlib.crc32`,
`deflateRawSync` and `brotliCompressSync` exist in 1.3.11 [primary]
(https://github.com/oven-sh/bun/blob/bun-v1.3.11/src/js/node/zlib.ts, lines 5, 822, 832);
`zlib.crc32(data, undefined)` threw until 1.4.4 [primary] (https://bun.com/blog/bun-v1.4.4).

| Script | `node:` modules and packages it imports (read with grep) | On Bun's runtime |
| --- | --- | --- |
| `apps/web/scripts/serve-build.mjs` (Playwright `webServer`, `preview`) | fs, fs/promises, http, path | Can run as is [inference] |
| `apps/web/scripts/write-404.mjs` | fs, path | Can run as is |
| `apps/web/scripts/templates.ts` (in `dev` and `build`) | fs, path, url, zlib (`crc32`, `deflateRawSync`) | Runs; its zips are "the same bytes on the same Node (zlib) version" (line 13), so Bun may give other bytes. Output is ignored by git (`apps/web/.gitignore:5-6`). Keep on Node so builds stay byte-identical [inference] |
| `apps/web/scripts/notices.ts` | crypto (`createHash`), fs, path | Can run as is; must be rewritten for `bun.lock` anyway |
| `apps/web/scripts/measure-first-visit.mjs` | playwright | Keep on Node (Playwright supports Node) |
| `libs/storage-gdrive/testing/server.mjs` (+ `simulator.ts`) | http | Can run as is |
| `libs/refs-zotero/testing/server.mjs` (+ `simulator.ts`) | http | Can run as is |
| `libs/compiler-busytex/scripts/asset-server.mjs` | fs, http, path, url | Can run as is |
| `libs/i18n/scripts/check.mjs` | fs, path | Can run as is |
| `libs/math/scripts/font-files.mjs` | fs, url | Can run as is |
| `libs/spell-hunspell/scripts/sizes.mjs` | fs, module (`createRequire`), path, zlib | Can run as is |
| `libs/spell-hunspell/scripts/build-check.mjs` | fs, module, os, path; runs a Vite build | Keep on Node (it is a build tool run) |
| `libs/testing/bin/selftest.mjs` (+ `src/layers.ts`) | child_process (`spawn`, `stdio: 'inherit'`), fs, path | Can run as is |
| `infra/texlive/scripts/{fetch,prune,build-index,build-core,build-manifest,basic-bundle,serve}.mjs`, `lib.mjs` | child_process (`execFileSync` tar), crypto, fs, http, os, path, stream, stream/promises, url, zlib (`brotliCompressSync`, `gzipSync`) | Run, but compressed asset bytes may differ from Node's zlib/brotli build, which would change hashes recorded for the published TeX Live tree. Keep on Node [inference] |
| `infra/texlive/scripts/check.mjs` | child_process (`spawn(process.execPath)`), fs, http, path, playwright | Keep on Node: Playwright, and `process.execPath` would be Bun |
| `infra/release/checks.mjs`, `make-headers.mjs` | crypto, fs, path, url; imports `.ts` files | Can run as is |
| `tests/tools/compile-folder.mjs`, `template-previews.mjs` | child_process, fs, os, path, playwright | Keep on Node |
| `tests/tools/docstrip.mjs` | fs, path | Can run as is |
| `apps/relay-node/src/main.ts`, `relay.ts` | http, net (type), stream (type), `ws` (`WebSocketServer` with `noServer`, `handleUpgrade`, `ping`, `pong`, `terminate`, `maxPayload`) | **Keep on Node.** Bun replaces the `ws` package with its own "hardcoded module" that wraps Bun's WebSocket [primary] (https://github.com/oven-sh/bun/blob/bun-v1.3.11/src/js/thirdparty/ws.js, lines 1–4, 263–266, 1045–1051). It is the self-host image's runtime (`infra/selfhost/Dockerfile:25`), and e2e 40–52 start it with `process.execPath`, which is Node inside Playwright (`tests/e2e/relays.ts:72`) |

### 3.8 Turborepo with Bun

- Bun 1.2+ is "Stable" in turbo's support table [primary]
  (https://turborepo.dev/docs/getting-started/support-policy). turbo needs the workspaces and a
  lockfile (`bun.lock`) [primary] (https://turborepo.dev/docs/crafting-your-repository/structuring-a-repository).
  It reads the manager from `packageManager` (or `devEngines.packageManager`) [inference from the same
  page and vercel/turborepo#14358, closed 2026-10-04, "rejects Bun devEngines"].
- turbo runs package tasks with the `bun` command [primary]
  (https://github.com/vercel/turborepo/blob/main/crates/turborepo-repository/src/package_manager/mod.rs,
  `command()`), that is `bun run <task>` in each package [inference].
- turbo 2.11.13 (2026-11-18) is after the lockfile-v2/v3 support (2026-06-23, 2026-08-14) [primary]
  (https://github.com/vercel/turborepo/releases).
- `turbo prune` supports Bun since vercel/turborepo#10175 [secondary] (search summary). Open:
  #15079 (2026-11-19, prune `--docker` with Bun moves a nested entry wrongly) and #15145 (2026-11-25,
  turbo's `bun.lock` reader treats a bare exact version as a caret range) [primary]. The repository
  does not use `turbo prune`; #15145 can only affect how turbo hashes dependencies, and `test` and
  `typecheck` have `cache: false` (`turbo.json:7-11`) [inference].

## 4. Install layout decision: isolated

**Decision: isolated.** It reproduces pnpm's layout: each workspace package sees only its declared
dependencies, through its own `node_modules`. The hoisted layout would break six places at once and
would let packages import what they do not declare.

Consequences for each layout-dependent place found:

| Place | What it relies on | Isolated | Hoisted (for comparison) |
| --- | --- | --- | --- |
| `libs/spell-hunspell/src/assets.ts:16-25` (`../node_modules/dictionary-*/index.{aff,dic}?url`) | The package's own `node_modules/dictionary-*` | Works: the link exists. Change only the comment at line 11 | Breaks: the folders would be at the root |
| `libs/spell-hunspell/test/licenses.test.ts:6-20` (`../node_modules/hunspell-wasm/COPYING?raw`, `dictionary-*/license?raw`) | Same | Works | Breaks |
| `libs/spell-hunspell/scripts/sizes.mjs:9-11` | `createRequire` with `paths: [<pkg>/node_modules]` | Works | Works only through Node's walk up |
| `libs/math/optimize-deps.js:33` (`readdirSync('./node_modules/@mathjax/mathjax-newcm-font/mjs/chtml/dynamic/')`) | `libs/math/node_modules/@mathjax/...`; used by `libs/math/vitest.config.ts:41` and `apps/web/vite.config.ts:17` | Works | Breaks |
| `libs/math/scripts/font-files.mjs:10` | Same | Works | Breaks |
| `libs/math/test/licenses.test.ts:6` (`../node_modules/@mathjax/src/LICENSE?raw`) | Same | Works | Breaks |
| `apps/web/vite.config.ts:17` (`mathOptimizeDeps('@lib/math')`, Vite's `@lib/math > @mathjax/…` form) | Vite resolving MathJax from `@lib/math` | Works as with pnpm [inference] | Works |
| `apps/web/scripts/notices.ts` (walk up `node_modules`, `realpathSync`, `pnpm-lock.yaml`) | pnpm's store and lockfile | Paths become `node_modules/.bun/<name>@<ver>[+hash]/node_modules/<name>/…`; the walk-up still works; the lockfile reader must change | Paths become `node_modules/<name>/…`; reader must change |
| `apps/web/app/features/spelling/licenses.ts:188` | Regex on `.pnpm` | Widen to `.(pnpm|bun)` | Regex no longer needed |
| `apps/web/app/features/spelling/third-party-texts.generated.ts` (81 `?raw` imports), `third-party.generated.json` | Paths into `.pnpm` | Regenerate | Regenerate |
| `apps/web/test/spelling.test.ts:251-256` | Reads each listed licence path | Works after regeneration | Same |
| `infra/release/checks.mjs:72-76` | Hash of `pnpm-lock.yaml`; files exist | Hash `bun.lock` | Same |
| `libs/i18n/test/codemirror.test.ts:10-15` (`createRequire(import.meta.url)`, `require.resolve('@codemirror/<pkg>')`) | `@codemirror/*` are devDependencies of `libs/i18n` | Works | Works |
| `tests/e2e/chat.ts:142`, `tests/e2e/room.ts:168` (`createRequire(libs/collab-yjs/package.json)`) | `yjs` etc. are dependencies of `libs/collab-yjs` | Works | Works |
| `libs/spell-hunspell/scripts/build-check.mjs:11-12` (`require.resolve('vite', { paths: [require.resolve('vitest/package.json')] })`) | vite reachable from vitest's real folder | Works: vitest's store folder links vite [inference] | Works |
| `apps/relay/wrangler.jsonc:4`, `infra/release/proposed/relay.wrangler.jsonc:7` (`$schema` into `./node_modules/wrangler/`) | Editor hint only | Works (wrangler is a direct devDependency of `apps/relay`) | Breaks the hint |
| `apps/web/wrangler.jsonc:14` (`$schema` into `node_modules/wrangler`) | `apps/web` does not depend on wrangler | Already broken under pnpm; editor hint only | Works by accident |
| `infra/selfhost/Dockerfile:11-17` | Root `node_modules` plus `apps/relay-node` with its own `node_modules` | Copy `node_modules`, `packages/relay-core`, `apps/relay-node` as today; whether Bun's links are relative or absolute is not documented (section 10) | Different copy set |
| CodeMirror single instance (`libs/collab-yjs/vitest.config.ts:6-9`) | One copy of `@codemirror/state` on disk, plus Vite pre-bundling it up front | Expected one store folder (no peers); checked in step 5 | Expected one copy |

**How single instances are guaranteed today.**

1. One version only: every workspace pins `@codemirror/state` 6.7.6 and `@codemirror/view` 6.44.2
   exactly, and `pnpm-lock.yaml` has one `packages` entry for each (lines 1114, 1120) [primary].
2. One copy on disk: `node_modules/.pnpm` holds exactly one folder each for `@codemirror+state`,
   `@codemirror+view`, `@codemirror+language`, `@lezer+common`, `yjs`, `y-codemirror.next`, `react`,
   `react-dom`, `vite`, `vitest`, `@vitest+browser`, `@vitest+browser-playwright`, `storybook`,
   `playwright`, `playwright-core` [primary] (`ls node_modules/.pnpm` on the checkout). Vite follows
   symlinks to one real path, so one folder means one module instance [inference].
3. One optimizer run: `libs/collab-yjs/vitest.config.ts:6-9` pre-bundles `yjs`, `y-codemirror.next`,
   `y-protocols/awareness`, `@codemirror/state`, `@codemirror/view`, because a mid-run discovery
   "reloads the test page and can load two copies of @codemirror/state" [primary]. The same pattern is
   in `libs/math/optimize-deps.js:1-6`, `libs/pdf-viewer/vitest.config.ts`, `apps/storybook/vitest.config.ts`
   and `apps/web/vite.config.ts`.

Point 3 does not depend on the package manager. Points 1 and 2 must be re-checked after the move. With
Bun ≥ 1.4.4 the known cause of duplicates ("peer-dependency packages were installed twice across
workspaces") is fixed [primary] (https://bun.com/blog/bun-v1.4.4); 1.3.11 does not have that fix.

Duplicate versions that already exist (for knowing what "normal" looks like): pnpm installs two
versions of `@vitest/spy`/`@vitest/utils`/`@vitest/pretty-format` (3.2.4 for `@vitest/expect@3.2.4`
under `storybook`, 5.1.2 for Vitest), `@types/node` (18.19.130 under `miniflare`, 24.19.4), `ws`
(8.21.0 under `miniflare`, 8.23.1), `cn` (0.2.6 under `@shadcn/registry`, 0.5.2), `zod`, and about 60
small utilities [primary] (`pnpm-lock.yaml` lines 4966, 5935, 6368, 6566, 7323, 7767, 7881). Bun must
show the same pairs, no more.

## 5. Steps

Each step ends with a check. Run cheap checks first. Run any test layer alone, one at a time (the
machine froze once when several ran together). Work on a new branch from the tested pnpm state.

### Step 0. Baseline under pnpm (as the decision of 2026-11-30 requires)

```sh
git switch -c bun-migration
pnpm install --frozen-lockfile
pnpm selftest --full 2>&1 | tee ~/bun-migration/baseline-selftest.txt
ls node_modules/.pnpm | sort > ~/bun-migration/pnpm-store.txt
node ~/bun-migration/direct-deps.mjs . > ~/bun-migration/pnpm-direct.tsv   # script in section 6
cp pnpm-lock.yaml ~/bun-migration/
```

Works when: the table is all PASS; the three files exist. Keep them outside the repository.

### Step 1. Install the pinned Bun

```sh
bun upgrade            # to the current release; or a fixed one:
curl -fsSL https://bun.com/install | bash -s "bun-v1.4.5"
bun --version          # 1.4.5
node --version         # v24.14.1 or later
```

Works when: both versions print. (Install command form: [primary]
https://github.com/oven-sh/bun/releases, release notes "To install".)

### Step 2. `bunfig.toml` and three probes

Create `bunfig.toml` at the root:

```toml
telemetry = false
env = false

[install]
linker = "isolated"
exact = true
```

Probes, in a scratch folder outside the repository (`/tmp/bunprobe`):

```sh
mkdir -p /tmp/bunprobe/sub && cd /tmp/bunprobe
printf 'telemetry = false\nenv = false\n' > bunfig.toml
printf 'PROBE=from-dotenv\n' > .env; cp .env sub/.env
echo '{"name":"p","private":true,"workspaces":["sub"],"scripts":{"rt":"node -p \"typeof process.versions.bun\"","env":"node -p \"process.env.PROBE\""}}' > package.json
echo '{"name":"s","scripts":{"env":"node -p \"process.env.PROBE\""}}' > sub/package.json
bun run rt          # expect: undefined   (the script ran on Node)
bun run env         # expect: undefined   (env = false works at the root)
cd sub && bun run env   # expect: undefined; "from-dotenv" means the root bunfig does not apply in a subfolder
```

Works when: all three print `undefined`. If the last prints `from-dotenv`, also add `env = false` in a
`bunfig.toml` inside `apps/web` (the only package with `.env` files today), and record it.

### Step 3. Migrate the lockfile without installing

```sh
bun pm migrate
git status --short     # expect: bun.lock new, package.json modified
git diff package.json  # expect: a "workspaces" array with the four globs, nothing else
```

Then edit the root `package.json` by hand:

```json
"packageManager": "bun@1.4.5",
"trustedDependencies": ["esbuild", "workerd"],
```

```sh
bun install --lockfile-only
```

Works when: `bun.lock` exists, `package.json` differs only by `workspaces`, `packageManager` and
`trustedDependencies`. If `bun pm migrate` refuses the pnpm 11 lockfile, stop: see "Not settled".

### Step 4. Compare versions (section 6)

```sh
node ~/bun-migration/compare-locks.mjs ~/bun-migration/pnpm-lock.yaml bun.lock
```

Works when: it prints `only in pnpm: 0`, `only in bun: 0`, `integrity differs: 0`. Any other result
stops the migration until each line is explained.

### Step 5. Clean install and layout checks

```sh
find . -name node_modules -type d -prune -not -path './spikes/*' -exec rm -rf {} +
bun install --frozen-lockfile
bun pm untrusted                      # expect: nothing listed
```

Cheap layout checks:

```sh
ls -l libs/spell-hunspell/node_modules/dictionary-de          # a link into node_modules/.bun/
ls libs/math/node_modules/@mathjax/mathjax-newcm-font/mjs/chtml/dynamic | head -3
for p in '@codemirror+state@' '@codemirror+view@' '@codemirror+language@' '@lezer+common@' 'yjs@' \
         'y-codemirror.next@' 'react@' 'react-dom@' 'vite@' 'vitest@' '@vitest+browser@' \
         '@vitest+browser-playwright@' 'storybook@' 'playwright@' 'playwright-core@'; do
  printf '%-30s %s\n' "$p" "$(ls node_modules/.bun | grep -c "^$p")"
done                                                           # every line: 1
node -e 'for (const d of ["libs/editor","libs/collab-yjs","libs/i18n","libs/ui"]) { const r = require("module").createRequire(require("path").resolve(d, "package.json")); try { console.log(d, require("fs").realpathSync(require("path").dirname(r.resolve("@codemirror/state/package.json")))) } catch (e) { console.log(d, "not a dependency") } }'
                                                               # every path the same
node ~/bun-migration/direct-deps.mjs . > ~/bun-migration/bun-direct.tsv
diff ~/bun-migration/pnpm-direct.tsv ~/bun-migration/bun-direct.tsv   # expect: no output
ls node_modules/.bun | grep -E '^(esbuild|workerd)@'
node_modules/.bun/workerd@*/node_modules/workerd/bin/workerd --version   # binary was downloaded
bun x tsc --version && bun x turbo --version && bun x playwright --version
```

Works when: every count is 1, the four realpaths are equal (or "not a dependency"), the direct
dependency listing is identical, workerd prints a version. If a count is 2, run
`bun pm ls --all | grep <name>` to see who pulled the second copy.

### Step 6. Self-test runner and root scripts

Changes:

- `libs/testing/src/layers.ts`: add `cwd?: string` to `Step`. Then:
  - `TEST_BUILD`: `command: 'bun', args: ['run', 'build'], cwd: 'apps/web'` (env unchanged).
  - `turbo(...)`: `command: 'bun', args: ['x', 'turbo', 'run', task, ...]`.
  - `tsc tests/`: `['x', 'tsc', '-p', 'tests/tsconfig.json']`; `eslint`: `['x', 'eslint', '--max-warnings', '0', '.']`.
  - `i18n check`: `args: ['run', 'check'], cwd: 'libs/i18n'`.
  - `storybook tests`: `args: ['run', 'test'], cwd: 'apps/storybook'`.
  - Playwright steps: `['x', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.ts', '--project=e2e']` (and `corpus`).
- `libs/testing/bin/selftest.mjs`: `relayTests` uses `bun x turbo`; `spawn(step.command, step.args, { cwd: join(root, step.cwd ?? '.'), … })`; first comment line `bun run selftest`.
- Root `package.json`: `"dev": "cd apps/web && bun run dev"`, `"storybook": "cd apps/storybook && bun run storybook"`, `"i18n:check": "cd libs/i18n && bun run check"`. `selftest*`, `lint`, `typecheck`, `test` stay.

Checks, cheap first:

```sh
cd libs/testing && bun run typecheck && bun run test && cd ../..    # layers.test.ts
bun run i18n:check
bun run selftest static         # turbo typecheck, tsc tests/, eslint, i18n
```

Works when: all pass; the static layer reports the same as the baseline table.

### Step 7. Licence notices

- `apps/web/scripts/notices.ts`: replace `lockfileKeys()` with a reader of `bun.lock`:

  ```ts
  function lockfileKeys(): Set<string> {
    const text = readFileSync(join(ROOT, 'bun.lock'), 'utf8');
    const lock = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1')) as { packages: Record<string, unknown[]> };
    const keys = new Set<string>();
    for (const entry of Object.values(lock.packages)) {
      const id = entry[0];
      if (typeof id === 'string' && !id.includes('@workspace:')) keys.add(id);
    }
    return keys;
  }
  ```

  and hash `bun.lock` at line 256; update comments and the report texts (11–12, 93, 325, 358, 387).
- `apps/web/app/features/spelling/licenses.ts:188`: `/^node_modules\/\.(?:pnpm|bun)\/[^/]+\/node_modules\//`.
- `infra/release/checks.mjs:72-73`: `bun.lock`.
- Regenerate: `node apps/web/scripts/notices.ts`.

Checks:

```sh
node -e 'const j=require("./apps/web/app/features/spelling/third-party.generated.json"); console.log(j.packages.length, j.unresolved.length, j.packages.filter(p=>!p.inLockfile).length)'
# expect: the same package count as before (82 + entries of their own, see infra/release/notices.md:8), 0, 0
git diff --stat apps/web/app/features/spelling/ infra/release/notices-report.md
cd apps/web && bun run test && cd ../..   # spelling.test.ts reads every licence file
```

Compare the old and new JSON ignoring paths: same `name`, `version`, `license`, `copyright`, file
count per package. A command:

```sh
for r in HEAD WORKTREE; do
  if [ $r = HEAD ]; then git show HEAD:apps/web/app/features/spelling/third-party.generated.json; else cat apps/web/app/features/spelling/third-party.generated.json; fi |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const p of JSON.parse(s).packages)console.log(p.name,p.version,p.license,p.files.length,JSON.stringify(p.copyright))})' > /tmp/notices-$r.txt
done; diff /tmp/notices-HEAD.txt /tmp/notices-WORKTREE.txt   # expect: no output
```

### Step 8. CI, Dockerfile, READMEs, comments

`.github/workflows/selftest.yml`:

```yaml
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2          # version from "packageManager"
      - uses: actions/setup-node@v4
        with:
          node-version: 24.14.1
      - run: bun install --frozen-lockfile
      - name: Install Chromium for Vitest browser mode
        run: bun x playwright install --with-deps chromium
      - run: bun run selftest static core components
```

`infra/selfhost/Dockerfile` (build stage):

```dockerfile
FROM node:24.14.1-bookworm-slim AS build
ENV DO_NOT_TRACK=1
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --production --ignore-scripts --filter @app/relay-node
```

and in the run stage copy `package.json` (no `pnpm-workspace.yaml`). Runtime stays Node.

Command translations for the READMEs and comments:

| pnpm | Bun |
| --- | --- |
| `pnpm install` | `bun install` |
| `pnpm install --frozen-lockfile` | `bun install --frozen-lockfile` |
| `pnpm selftest …` | `bun run selftest …` |
| `pnpm dev` / `pnpm storybook` / `pnpm i18n:check` | `bun run dev` / `bun run storybook` / `bun run i18n:check` |
| `pnpm --filter <pkg> <script>` | `cd <folder> && bun run <script>` (or `bun run --filter <pkg> <script>`) |
| `pnpm --filter A --filter B test` | `bun run --filter A --filter B test` |
| `pnpm exec <tool>` | `bun x <tool>` |
| `pnpm --filter @app/relay exec wrangler …` | `cd apps/relay && bun x wrangler …` |
| `pnpm dlx shadcn@4.23.1 add <name>` | `bun x shadcn@4.23.1 add <name>` (in `libs/ui`) |
| `pnpm exec playwright install chromium` | `bun x playwright install chromium` |

Checks: `git grep -n -i pnpm -- ':!docs/superpowers/plans' ':!spikes' ':!docs/superpowers/research'`
prints only the intended history lines. Build the Docker image only if the owner wants it now.

### Step 9. Expensive checks, one layer at a time

```sh
bun run selftest core
bun run selftest adapters
bun run selftest components
bun run selftest e2e
bun run selftest corpus
```

Works when: each layer is PASS with the same counts as `baseline-selftest.txt` (stories, e2e tests,
corpus documents). Then once `bun run selftest --full`, alone on an idle machine, as the decision of
2026-11-30 requires.

### Step 10. Remove pnpm

```sh
git rm pnpm-lock.yaml pnpm-workspace.yaml
find . -name node_modules -type d -prune -not -path './spikes/*' -exec rm -rf {} +
bun install --frozen-lockfile && bun run selftest static core
```

Works when: both layers pass with no pnpm file left. Push, and check that the CI run passes.

### Step 11 (optional). Own scripts on Bun's runtime

Only if the owner wants Bun to execute, not only launch, the project's own scripts. One script per
commit, each with its own check:

| Change | Check |
| --- | --- |
| `tests/e2e/playwright.config.ts` webServer commands: `node ../../apps/web/scripts/serve-build.mjs` → `bun …`, the two simulators likewise | `bun run selftest e2e` |
| `libs/storage-gdrive/package.json`, `libs/refs-zotero/package.json` `simulator` scripts → `bun testing/server.mjs …` | start it, `curl localhost:5206/__sim/health` |
| `libs/compiler-busytex` `serve-test-assets`, `infra/texlive` `serve` → `bun …` | fetch a file from the server |
| `apps/web` `preview` → `bun scripts/serve-build.mjs --port 5201` | open the page |
| root `selftest*` → `bun libs/testing/bin/selftest.mjs …` | `bun run selftest static` |
| `libs/i18n` `check`, `infra/release/checks.mjs` | run each, compare output with Node's |

Leave on Node: `apps/relay-node` (`start`, Dockerfile, e2e spawn), `apps/web` `dev`/`build`/`templates`
(`templates.ts` output bytes), `infra/texlive` asset builders and `check`, Playwright-driving tools,
`libs/spell-hunspell/scripts/build-check.mjs`, `apps/web/scripts/notices.ts` (no gain).

## 6. What to compare before and after

**A. Every resolved version and its hash (lockfile against lockfile).** Save as
`~/bun-migration/compare-locks.mjs`, run with Node:

```js
// node compare-locks.mjs pnpm-lock.yaml bun.lock
import { readFileSync } from 'node:fs';
const [pnpmPath, bunPath] = process.argv.slice(2);

function fromPnpm(text) {
  const section = text.slice(text.indexOf('\npackages:\n'), text.indexOf('\nsnapshots:\n'));
  const out = new Map();
  let key = null;
  for (const line of section.split('\n')) {
    const k = /^ {2}'?(.+?)'?:\s*$/.exec(line);
    if (k) { key = k[1]; out.set(key, null); continue; }
    const i = /integrity: (sha\d+-[A-Za-z0-9+/=]+)/.exec(line);
    if (i && key) out.set(key, i[1]);
  }
  return out;
}

function fromBun(text) {
  const lock = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
  const out = new Map();
  for (const entry of Object.values(lock.packages)) {
    const id = entry[0];
    if (typeof id !== 'string' || id.includes('@workspace:')) continue;
    out.set(id, entry.find((x) => typeof x === 'string' && /^sha\d+-/.test(x)) ?? null);
  }
  return out;
}

const a = fromPnpm(readFileSync(pnpmPath, 'utf8'));
const b = fromBun(readFileSync(bunPath, 'utf8'));
const onlyA = [...a.keys()].filter((k) => !b.has(k)).sort();
const onlyB = [...b.keys()].filter((k) => !a.has(k)).sort();
const differ = [...a.keys()].filter((k) => b.has(k) && a.get(k) && b.get(k) && a.get(k) !== b.get(k)).sort();
console.log(`pnpm: ${a.size}  bun: ${b.size}`);
console.log(`only in pnpm: ${onlyA.length}\n${onlyA.join('\n')}`);
console.log(`only in bun: ${onlyB.length}\n${onlyB.join('\n')}`);
console.log(`integrity differs: ${differ.length}\n${differ.join('\n')}`);
```

The pnpm side is the `packages:` section of a version-9 lockfile: key `name@version`, line
`resolution: {integrity: …}` (`pnpm-lock.yaml:866-880`) [primary]. The Bun side is each `packages`
entry's first element `name@version` and its `sha512-…` string [inference from the lockfile format;
check one entry by eye before trusting the script].

**B. What each workspace resolves directly (installed tree against installed tree).** Save as
`~/bun-migration/direct-deps.mjs`; run in step 0 under pnpm and in step 5 under Bun, then `diff`:

```js
// node direct-deps.mjs <repo root>  ->  folder, field, name, installed version
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2] ?? '.';
const dirs = ['.'];
for (const area of ['apps', 'libs', 'packages', 'infra'])
  for (const name of readdirSync(join(root, area)).sort())
    if (existsSync(join(root, area, name, 'package.json'))) dirs.push(`${area}/${name}`);
for (const dir of dirs) {
  const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies'])
    for (const name of Object.keys(pkg[field] ?? {}).sort()) {
      const file = join(root, dir, 'node_modules', name, 'package.json');
      const version = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).version : 'MISSING';
      console.log(`${dir}\t${field}\t${name}\t${version}`);
    }
}
```

**C. Number of copies per `name@version` on disk.** pnpm: `ls node_modules/.pnpm` (folder
`name@version_peers`, `/` written `+`). Bun: `ls node_modules/.bun` (folder `name@version+hash`). Strip
the peer part and count:

```sh
ls node_modules/.pnpm | sed -E 's/_.*//' | sort | uniq -c | awk '$1>1' > /tmp/pnpm-copies.txt
ls node_modules/.bun  | sed -E 's/\+[0-9a-f]{16}$//' | sort | uniq -c | awk '$1>1' > /tmp/bun-copies.txt
```

Peer variants are where the two managers may legitimately differ. Read the Bun list: no singleton
from step 5 may appear in it.

**D. Test results.** Same PASS table and the same counts as `baseline-selftest.txt`.

## 7. How to go back

Before step 10, nothing pnpm needs is gone:

```sh
git switch <previous branch>            # or: git checkout -- . && git clean -fd bunfig.toml bun.lock
find . -name node_modules -type d -prune -not -path './spikes/*' -exec rm -rf {} +
pnpm install --frozen-lockfile
pnpm selftest static core
```

After step 10, revert the migration commits (`git revert <range>`), then the same three commands.
Bun's cache (`~/.bun/install/cache`) can stay; pnpm does not read it.

## 8. Known problems (dates; status against 1.3.11, released 2026-03-18)

| Problem | Link | Dates | In 1.3.11? |
| --- | --- | --- | --- |
| `bun install` hangs in a monorepo with the isolated linker | https://github.com/oven-sh/bun/issues/22846 | opened 2025-09-21, closed 2026-04-17 | Not fixed in 1.3.11 (closed later) |
| Isolated linker duplicates packages with circular peer dependencies | https://github.com/oven-sh/bun/issues/29343 | reported on 1.3.12, closed 2026-10-14 | Not fixed |
| Peer-dependency packages installed twice across workspaces (isolated) | https://bun.com/blog/bun-v1.4.4 | fixed in 1.4.4 (2026-10-22) | Not fixed |
| Linkers now check peer ranges against the copy each dependent gets | https://github.com/oven-sh/bun/pull/41936 | merged 2026-10-15 | Not in 1.3.11 |
| Peers resolved in their turn (changes which version is picked) | https://github.com/oven-sh/bun/pull/45909 | merged 2026-10-20 | Not in 1.3.11; reason for the step 4 comparison |
| Upgrading to 1.4.4 leaves an old store entry behind; can bring back the duplicate | https://github.com/oven-sh/bun/issues/46611 | open since 2026-10-23 | Open. Reason for the clean install in step 5 |
| Isolated linker duplicates Expo modules after the #29343 fix | https://github.com/oven-sh/bun/issues/46208 | open since 2026-10-20 | Open; Expo-specific |
| `@types/*` in the hidden hoist folder resolves to the wrong version in a monorepo with two versions | https://github.com/oven-sh/bun/issues/25336 | open since 2025-12-04 | Open. Here: `@types/node` 18 and 24. A wrong one would show in `typecheck` |
| Package-local `.bin` link for a peer dependency sometimes missing (isolated) | https://github.com/oven-sh/bun/issues/30209 | open since 2026-05-04 | Open |
| `--frozen-lockfile` did not fail on manifest drift | https://github.com/oven-sh/bun/pull/33632 | merged 2026-09-08 | Not in 1.3.11 |
| `bun remove` leaves the package linked (isolated) | https://github.com/oven-sh/bun/issues/26305 | open since 2026-01-20; 1.4.4 notes "removed dependencies stayed linked" as fixed | Not in 1.3.11 |
| `--frozen-lockfile` applies a transitive `overrides` entry nondeterministically | https://github.com/oven-sh/bun/issues/39883 | open since 2026-08-21 | Open; this repository has no overrides |
| Playwright `chromium.launch()` under Bun's runtime | https://github.com/oven-sh/bun/issues/15679 | 2024-12-10 to 2026-08-12 | Not in 1.3.11; irrelevant while Playwright runs on Node |
| `playwright install` hangs on arm64 Docker under Bun 1.2 | https://github.com/oven-sh/bun/issues/16708 | open since 2025-01-24 | Open; irrelevant on Node (x86_64 here) |
| Vitest browser mode, headed Chromium hangs on macOS under Bun | https://github.com/oven-sh/bun/issues/29711 | open since 2026-04-25 | Open; Vitest stays on Node, headless, Linux |
| "Support Vitest" / "Support Storybook" as Bun runtime | https://github.com/oven-sh/bun/issues/4145, https://github.com/oven-sh/bun/issues/3794 | open since 2023 | Open; the reason these stay on Node |
| wrangler `createTestHarness()` hangs under Bun | https://github.com/cloudflare/workers-sdk/issues/15717 | 2026-09-18 to 2026-10-19 | Irrelevant: wrangler stays on Node |
| turbo: Bun lockfile version 2 unsupported | https://github.com/vercel/turborepo/issues/13117 | 2026-06-21 to 2026-06-23 | Fixed in turbo; 2.11.13 has it |
| turbo: Bun isolated installs unstable with a shadcn/Tailwind template | https://github.com/vercel/turborepo/issues/11047 | 2025-11-04 to 2025-11-12 | Closed; I did not read why |
| turbo reads exact versions in `bun.lock` as caret ranges | https://github.com/vercel/turborepo/issues/15145 | open since 2026-11-25 | Open; affects turbo's own lockfile analysis only |
| turbo `prune --docker` with Bun misplaces a nested entry | https://github.com/vercel/turborepo/issues/15079 | open since 2026-11-19 | Open; prune is not used |
| Global store: platform package not resolvable from a prerender chunk | https://github.com/oven-sh/bun/issues/48042 | closed 2026-11-06 | Global store is not in 1.3.11 and stays off |

Searched and found nothing specific to Bun as the installer for: Vite 8, React Router framework mode
(prerendering, `typegen`), Storybook 10, Vitest 5 browser mode with Playwright (searches in
oven-sh/bun, vitejs/vite, vitest-dev/vitest, storybookjs/storybook, remix-run/react-router,
microsoft/playwright on 2026-11-30). Absence of an issue is not proof.

## 9. What stays on Node, and the Node requirement

- Stays on Node, with no flag, because `bun run` and `bun x` honour `#!/usr/bin/env node` when Node is on
  `PATH` (section 3.6): `vitest` (Node tests, browser mode, Storybook's addon, the Workers pool in
  `apps/relay`), `playwright test` and `playwright install`, `storybook`, `react-router build`/`typegen`/
  `dev` (and the Vite they load), `tsc`, `eslint`, `turbo` (its Node launcher then runs the native
  binary), `wrangler`. turbo runs each package's script through `bun run`, and those scripts start
  these tools, so they stay on Node too [inference].
- Never use `bun --bun run …` or `bun x --bun …` for them.
- Contributors still need **Node ≥ 24.14.1** (`package.json:7-9`), plus the pinned Bun. Node 24 is
  also what runs `.ts` files directly in `node scripts/templates.ts`, `node apps/relay-node/src/main.ts`
  and `node apps/web/scripts/notices.ts` (type stripping).
- If Node is missing, Bun silently runs these tools on Bun instead (section 3.6). Add a line to the
  README; optionally a first check in `selftest.mjs` that `process.versions.bun` is undefined in a
  spawned `node -p` (fails loudly instead).

## 10. Not settled

1. **Bun version.** The owner has 1.3.11. I recommend 1.4.5 (newest, 11 days old) or at least 1.4.4
   for the isolated-linker and peer fixes. I could not run either. Whether 1.3.11 would produce a
   correct install for this repository is unknown; its known bugs (section 8) say "probably, but with
   avoidable risk".
2. **`bun pm migrate` on a pnpm 11 lockfile.** pnpm 11 still writes `lockfileVersion: '9.0'`, which Bun
   accepts. Whether pnpm 11 adds fields Bun's migrator rejects, I could not test (I may not run Bun).
3. **`.env` precedence and `bunfig.toml` scope.** Whether a variable already set (for example
   `VITE_GOOGLE_CLIENT_ID=''` from `layers.ts:28`) beats a `.env.local` value, and whether the root
   `bunfig.toml` applies when turbo runs `bun run` inside a package. Step 2's probe settles it.
4. **The `node` shim rule in 1.4.x.** I read it in 1.3.11's Zig source. Bun 1.4 is rewritten (current
   source is Rust); the docs still say shebangs are honoured. Step 2's `rt` probe settles it.
5. **Exact `bun.lock` entry shape** (first element `name@version`, hash as a later string) is inferred,
   not read in a specification. Check one entry by eye before trusting `compare-locks.mjs`.
6. **Whether Bun's store links are relative or absolute.** It matters only for the Dockerfile, which
   copies `node_modules` between stages at the same path (`/app`), so either works there [inference].
   Not documented.
7. **`bun install --production --filter @app/relay-node`** installing `@core/relay-core` and `ws` but
   nothing else: documented for `--filter` and `--production` separately, not together. Test when the
   self-host image is first built.
8. **Whether peer-variant folders** (for example `vitest@5.1.2+hash`) come out as one per package as
   under pnpm. Section 6 C and step 5 measure it; I could not.
9. **`bun --cwd <dir> run <script>`.** I believe `--cwd` is a global Bun flag but did not confirm it in
   the 1.3.11 run docs, so the plan uses `cd <dir> && bun run …` and a `cwd` field in the self-test steps.
10. **Bun's zlib/brotli output against Node's.** Not compared; the plan keeps byte-sensitive scripts on
    Node instead.

## Notes on how this was made

- Repository read only with `ls`, `cat`, `grep`, `git log`/`show`/`grep` and read-only `node -e`.
- `bun --version` was the only Bun command run (prints 1.3.11).
- To read the docs that ship with 1.3.11, I downloaded the `bun-types@1.3.11` npm tarball into
  `/tmp/bt1311` and deleted it afterwards. That was the one write outside this file.
