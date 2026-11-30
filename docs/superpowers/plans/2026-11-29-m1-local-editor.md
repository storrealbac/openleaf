# M1 Local Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A LaTeX editor that runs entirely in the browser with no sign-in: edit, auto-compile on pdfLaTeX, XeLaTeX and LuaLaTeX with BibTeX and Biber, see the PDF, see errors on the right lines, import and export Overleaf zips, in four UI languages, with projects saved in the browser.

**Architecture:** Hexagonal monorepo. `packages/` holds the pure TypeScript core (domain rules, use cases, port interfaces). `libs/` holds one adapter per technology plus the UI kit. `apps/web` is the React Router app that plugs adapters into ports. Task 1 creates every package with its contract; Tasks 2 to 9 then run in parallel, one agent per folder, each coding against those contracts; Task 10 wires the app.

**Tech Stack:** pnpm workspaces + Turborepo, TypeScript (strict), React 19, React Router (framework mode, `ssr: false` + `prerender`), Vite, Tailwind CSS + shadcn/ui, CodeMirror 6 + `codemirror-lang-latex`, Yjs + `y-codemirror.next`, PDF.js, i18next + react-i18next, fflate, `texlyre-busytex` 1.4.1, Vitest (Node and browser mode), Storybook, Playwright 1.65.1.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md`. Measured background: `spikes/SUMMARY.md`. Reference code (throwaway, read it, do not import it): `spikes/engine-bench/`, `spikes/texlive-hosting/`.

## Global Constraints

- Node 24.14.1, pnpm 11.0.9. All dependency versions pinned exactly (no `^` or `~`).
- Package names: `@core/domain`, `@core/application`, `@lib/<folder>`, `@app/<folder>`, `@infra/texlive`. Workspace globs: `apps/*`, `packages/*`, `libs/*`, `infra/*`. Packages are consumed as TypeScript source through `exports`; no per-package build step.
- Import rules, enforced by lint: `packages/*` import nothing outside `packages/` (`@core/application` may import `@core/domain`). `libs/*` may import `packages/*` and the shared `@lib/ui`, `@lib/i18n`, `@lib/config`; never another adapter. `apps/*` may import anything.
- shadcn/ui components live only in `libs/ui`. Other code imports them from `@lib/ui`.
- Every user-visible string goes through `@lib/i18n`. Each new key is added in `en`, `es`, `de` and `fr` in the same commit.
- TypeScript `strict`, no `any`, no default exports, no `// @ts-ignore`.
- Tests first: write the failing test, see it fail, implement, see it pass, commit.
- Parallel tasks (2 to 9): write only inside your own folders. Do not edit root files, another task's folder, or `packages/application/src/ports/`. If a contract is wrong or missing something, do not change it: finish what you can and report the problem. Add any new dependency to your own `package.json` only, and do not commit `pnpm-lock.yaml`; the organizer regenerates it.
- Local ports: web dev server 5200, e2e preview 5201, TeX assets 5190, Storybook 6006. Port 5173 belongs to the Drive spike.
- Large files never enter git: TeX Live tree, engine binaries and bundles stay under gitignored `vendor/` folders or `~/.cache/texwasm-spikes/`.
- No deploys, no `git push`, no account or resource creation. Those are listed for the user.
- No project name, user name or email in any request to an outside service.
- License: AGPL-3.0-only for all packages.
- Timing constants: compile debounce 500 ms, autosave debounce 1,000 ms, at most 5 engine passes per compile.

## Review Focus

Inputs and conditions the spec implies that happy-path tests miss. Each is pinned to a test below.

1. A real-world zip: one top-level folder, `__MACOSX/` junk, backslash paths, a Latin-1 `.tex` file. Expected: clean import, Latin-1 bytes preserved exactly (Task 2, Step 4; Task 10, e2e 3).
2. A LaTeX error, then a fix. Expected: the last good PDF stays visible, the error points at the right line, the next compile succeeds (Task 3, Step 3; Task 10, e2e 2).
3. Typing while a compile runs. Expected: the final PDF matches the final text; an older result never replaces a newer one (Task 2, Step 6; Task 10, e2e 7).
4. A TeX file fetch that fails mid-compile. Expected: a network error distinct from a LaTeX error, and a working retry (Task 3, Step 5; Task 10, e2e 8).
5. A 20 MB image. Expected: saved, restored after reload, exported byte-identical (Task 7, Step 2; Task 10, e2e 9).

## Contracts

Task 1 creates these files verbatim. Every later task codes against them.

`packages/domain/src/types.ts`

```ts
export type EngineKind = 'pdflatex' | 'xelatex' | 'lualatex';
export type Tool = EngineKind | 'bibtex' | 'biber' | 'makeindex';
export type Severity = 'error' | 'warning' | 'info';
export interface Diagnostic { severity: Severity; file: string | null; line: number | null; message: string }
export interface ImportPlan {
  texts: ReadonlyMap<string, string>;
  binaries: ReadonlyMap<string, Uint8Array>;
  mainFile: string | null;
  engine: EngineKind;
  skipped: readonly string[];
}
/** What the planner sees after a tool ran: every project and aux file as it now stands. */
export interface RunObservation { tool: Tool; exitCode: number; log: string; files: ReadonlyMap<string, Uint8Array> }
export interface CompilePlan { readonly engine: EngineKind; readonly mainFile: string; readonly memory: unknown }
```

`packages/domain/src/index.ts` (signatures; Task 1 ships stubs that throw `Error('not implemented')`)

```ts
export function normalizePath(raw: string): string;                 // throws InvalidPathError
export function isTextPath(path: string): boolean;
export function decodeUtf8Strict(bytes: Uint8Array): string | null; // null when not valid UTF-8
export function fingerprint(bytes: Uint8Array): string;             // fast, synchronous, not cryptographic
export function parseLatexLog(log: string, mainFile: string): Diagnostic[];
export function detectMainFile(texts: ReadonlyMap<string, string>): string | null;
export function detectEngine(texts: ReadonlyMap<string, string>, mainFile: string): EngineKind;
export function planImport(entries: readonly { path: string; bytes: Uint8Array }[]): ImportPlan;
export function latexmkrcFor(engine: EngineKind): string | null;    // null for pdflatex
export function startPlan(engine: EngineKind, mainFile: string, previous?: CompilePlan): CompilePlan;
export function nextStep(plan: CompilePlan, last: RunObservation | null): { step: Tool | null; plan: CompilePlan };
```

`packages/application/src/ports/compiler.ts`

```ts
import type { Tool } from '@core/domain';
export interface ToolRun {
  tool: Tool;
  mainFile: string;
  /** Sources plus aux files carried over from earlier runs, keyed by project-relative path. */
  files: ReadonlyMap<string, Uint8Array>;
  /** TeX Live files this project fetched before; the adapter fetches them in parallel first. */
  prefetch?: readonly string[];
}
export interface ToolResult {
  exitCode: number;
  log: string;
  /** Files the tool wrote or changed (.aux, .toc, .bbl, .bcf, .pdf, .synctex.gz ...). */
  outputs: ReadonlyMap<string, Uint8Array>;
  /** TeX Live files fetched from the tree during this run or its prefetch. */
  fetchedTexFiles: readonly string[];
  /** Files fetched one at a time during the run itself, after the prefetch. */
  treeFetches: number;
  ms: number;
}
export class CompilerNetworkError extends Error {}
export interface CompilerPort {
  warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void>;
  run(req: ToolRun): Promise<ToolResult>;   // rejects with CompilerNetworkError when a needed download fails
  dispose(): void;
}
```

`packages/application/src/ports/project-document.ts`

```ts
import type { EngineKind } from '@core/domain';
export type DocEntry = { kind: 'text' } | { kind: 'binary'; hash: string; size: number };
export interface ProjectSettings { name: string; mainFile: string; engine: EngineKind }
export interface ProjectDocument {
  listFiles(): ReadonlyMap<string, DocEntry>;
  readText(path: string): string;
  createText(path: string, text: string): void;
  setBinary(path: string, hash: string, size: number): void;
  rename(from: string, to: string): void;    // a file, or a folder prefix
  remove(path: string): void;                // a file, or a folder prefix
  getSettings(): ProjectSettings;
  setSettings(patch: Partial<ProjectSettings>): void;
  onChange(listener: (e: { paths: ReadonlySet<string>; settings: boolean }) => void): () => void;
  encode(): Uint8Array;
  destroy(): void;
}
export interface ProjectDocumentPort {
  create(settings: ProjectSettings): ProjectDocument;
  decode(state: Uint8Array): ProjectDocument;
}
```

`packages/application/src/ports/project-store.ts`

```ts
export interface ProjectMeta { id: string; name: string; updatedAt: number; sizeBytes: number }
export interface StoredProject {
  meta: ProjectMeta;
  state: Uint8Array;                              // ProjectDocument.encode()
  blobs: ReadonlyMap<string, Uint8Array>;         // binary file contents by sha256 hex
  aux: ReadonlyMap<string, Uint8Array>;           // aux files carried between compiles
  prefetch: readonly string[];
}
export interface ProjectStorePort {
  list(): Promise<ProjectMeta[]>;                 // newest first
  load(id: string): Promise<StoredProject | null>;
  save(project: StoredProject): Promise<void>;    // upsert by meta.id
  remove(id: string): Promise<void>;
}
```

`packages/application/src/ports/archive.ts` and `crypto.ts`

```ts
export interface ArchiveEntry { path: string; bytes: Uint8Array }
export interface ArchivePort {
  unzip(bytes: Uint8Array): Promise<ArchiveEntry[]>;          // files only
  zip(entries: readonly ArchiveEntry[]): Promise<Uint8Array>;
}
export interface CryptoPort { sha256Hex(bytes: Uint8Array): Promise<string> }
```

`packages/application/src/index.ts` (what the UI calls)

```ts
export interface Ports { compiler: CompilerPort; store: ProjectStorePort; documents: ProjectDocumentPort; archive: ArchivePort; crypto: CryptoPort; newId(): string; now(): number }
export function createApp(ports: Ports): App;
export interface App {
  listProjects(): Promise<ProjectMeta[]>;
  createProject(name: string): Promise<string>;                       // blank project with a main.tex
  importZip(name: string, zip: Uint8Array): Promise<{ id: string; skipped: readonly string[] }>;
  removeProject(id: string): Promise<void>;
  openProject(id: string): Promise<ProjectSession>;
}
export type CompileState =
  | { status: 'idle' }
  | { status: 'loading-engine'; loadedBytes: number; totalBytes: number | null }
  | { status: 'compiling'; pass: number; pdf: Uint8Array | null }
  | { status: 'done'; outcome: 'ok' | 'latex-error' | 'no-main-file' | 'network-error'; pdf: Uint8Array | null; synctex: Uint8Array | null; diagnostics: readonly Diagnostic[]; log: string; passes: number; ms: number };
export interface ProjectSession {
  readonly id: string;
  readonly document: ProjectDocument;
  getCompileState(): CompileState;
  onCompileState(listener: (s: CompileState) => void): () => void;
  addBinary(path: string, bytes: Uint8Array): Promise<void>;
  readBinary(path: string): Uint8Array;
  exportZip(): Promise<Uint8Array>;
  setAutoCompile(on: boolean): void;
  compileNow(): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}
```

Added after the parallel phase, because a failed autosave had no way to reach the user (Task 10a implements it, Task 10b shows it):

```ts
export type SaveState =
  | { status: 'saved' }
  | { status: 'unsaved' }
  | { status: 'saving' }
  | { status: 'error'; reason: 'storage-full' | 'other'; message: string };
// ProjectSession gains:
//   getSaveState(): SaveState;
//   onSaveState(listener: (s: SaveState) => void): () => void;
```

A store rejection whose `name` is `'QuotaExceededError'` maps to `reason: 'storage-full'`. After an error the session retries on the next change and on `flush()`.

Added after the upstream corpus showed that the original rule was wrong. The plan first said a `.tex` file that is not valid UTF-8 stays binary. That kept its bytes but left a Latin-1 `main.tex` unable to be opened, edited or chosen as the main file. Each text file now carries its encoding:

```ts
// @core/domain
export type TextEncoding = 'utf-8' | 'windows-1252';
export function decodeText(bytes: Uint8Array, encoding: TextEncoding): string;
export function encodeText(text: string, encoding: TextEncoding): { bytes: Uint8Array; unencodable: number };
// ImportPlan gains:
//   encodings: ReadonlyMap<string, TextEncoding>;   // only for texts that are not UTF-8

// @core/application, ports/project-document.ts
export type DocEntry = { kind: 'text'; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
//   createText(path: string, text: string, encoding?: TextEncoding): void;   // default 'utf-8'
```

On import, a file with a text extension that is not valid UTF-8 becomes text in `windows-1252` when every byte decodes to a printable character, tab or line break; anything else stays binary. A file keeps its encoding through edits and renames, compiling and exporting write it in that encoding, and an unedited file exports byte for byte as imported. A character the encoding cannot represent is replaced and reported in a compile diagnostic, never dropped silently.

`packages/application/src/testing/` (exported as `@core/application/testing`): `FakeCompiler` (scriptable results; default returns a one-page PDF), `MemoryProjectStore`, `MemoryProjectDocumentPort`, and one contract suite per port: `compilerContract`, `projectStoreContract`, `projectDocumentContract`, `archiveContract`, `cryptoContract`. Each suite is a function taking a factory for the adapter under test and registering Vitest tests. Fakes live beside the ports, not in `libs/testing`, so the core's tests import nothing outward.

TeX asset layout, shared by Tasks 3, 4 and 10. `manifest.json` at the asset base URL:

```json
{ "version": "tl2026.1.0-r1",
  "engine": { "dir": "engine/" },
  "core":   { "data": "core/core.data", "loader": "core/core.js" },
  "biber":  { "dir": "biber/" },
  "index":  "index/texmf-index.txt.gz",
  "texmf":  "texmf/",
  "sizes":  { "engine/busytex.wasm": { "raw": 0, "br": 0 } } }
```

All values are URLs relative to the manifest. `version` changes whenever any asset changes, and browser caches are keyed by it.

---

### Task 0: Branch (organizer)

- [ ] **Step 1:** Create `m1-local-editor` from `m0-spikes`, merge `main` into it, so the spikes and the current design and plan are all present.

### Task 1: Scaffold, contracts, UI kit, self-test harness (one agent, runs alone)

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `LICENSE` (AGPL-3.0 text), `README.md`, `.github/workflows/selftest.yml`
- Create: `libs/config/` (tsconfig presets, ESLint flat config with the import rules, the no-literal-string rule for JSX, Tailwind preset, Vitest presets)
- Create: `packages/domain/` and `packages/application/` with every file in "Contracts"
- Create: `libs/ui/` (shadcn init; components: button, input, label, dialog, alert-dialog, dropdown-menu, context-menu, command, resizable, tabs, tooltip, select, switch, scroll-area, separator, badge, progress, sonner, skeleton)
- Create: one package folder with `package.json`, `tsconfig.json`, `src/index.ts` for each of: `libs/compiler-busytex`, `libs/storage-local`, `libs/collab-yjs`, `libs/crypto-web`, `libs/archive-zip`, `libs/editor`, `libs/pdf-viewer`, `libs/i18n`, `libs/testing`
- Create: `apps/web/` (React Router framework mode, `ssr: false`, `prerender` for `/`, one placeholder route, Tailwind wired to `libs/ui`, `components.json`)
- Create: `apps/storybook/` (collects `*.stories.tsx` from `libs/*` and `apps/web/app/features/`)
- Create: `tests/e2e/` (Playwright config, one placeholder test against the built app on port 5201)
- Create: `libs/testing/bin/selftest.mjs`

**Interfaces:**
- Produces: everything in "Contracts"; root scripts `selftest`, `selftest:static`, `selftest:core`, `selftest:adapters`, `selftest:components`, `selftest:e2e`, `selftest:corpus`, `dev` (web on 5200), `storybook`, `i18n:check`.

- [ ] **Step 1: Workspace.** Root files and `libs/config`. Declare in each package's `package.json` the dependencies named in "Tech Stack" for that package, at the latest stable versions, pinned exactly. Run `pnpm install`.
- [ ] **Step 2: Import-rule test first.** Add `libs/config/test/boundaries.test.mjs`: it lints three fixture files and asserts that `packages/` importing `@lib/ui` fails, `libs/editor` importing `@lib/pdf-viewer` fails, and `libs/editor` importing `@lib/ui` passes. Run it, see it fail, write the ESLint config, see it pass.
- [ ] **Step 3: Contracts.** Create the contract files verbatim, the domain stubs, the fakes, and the five contract suites. Each fake passes its own suite: `pnpm --filter @core/application test`.
- [ ] **Step 4: UI kit and app shell.** shadcn components in `libs/ui`, light and dark themes, one story per component. The placeholder route renders a `Button` from `@lib/ui`.
- [ ] **Step 5: Self-test runner.** `selftest.mjs` runs the layers in order (static, core, adapters, components, e2e; corpus only with `--full`), prints one table with layer, status and duration, and exits non-zero on any failure. Story tests render every story in light and dark, run an accessibility check, and compare a stored screenshot. Check the current Storybook and Vitest docs for the supported way to do this.
- [ ] **Step 6: Verify.** Run: `pnpm selftest`. Expected: every layer PASS on the skeleton. Then break one import rule on purpose, confirm the static layer fails, and revert.
- [ ] **Step 7:** Commit in small steps; final commit `chore: scaffold monorepo, contracts and self-test harness`.

### Task 2: Core: `packages/domain` and `packages/application`

**Files:**
- Modify: `packages/domain/src/` (one file per function group: `paths.ts`, `text.ts`, `log-parser.ts`, `detect.ts`, `import-plan.ts`, `compile-plan.ts`), tests beside each
- Create: `packages/application/src/use-cases/` (`create-app.ts`, `project-session.ts`, `compile-loop.ts`, `import-export.ts`), tests beside each
- Do not modify: `packages/application/src/ports/`

**Interfaces:**
- Consumes: the port interfaces and fakes from Task 1.
- Produces: working implementations of every function in `packages/domain/src/index.ts` and of `createApp`.

- [ ] **Step 1: Paths and text.** Tests: `normalizePath('a\\b/./c.tex') === 'a/b/c.tex'`; `'../x'`, `'/abs'`, `''` throw `InvalidPathError`; `decodeUtf8Strict` of bytes `E9` (Latin-1 é) is `null`; `fingerprint` differs for inputs differing in one byte.
- [ ] **Step 2: Log parser.** Tests on recorded logs (take real ones from `spikes/engine-bench/results/`): an undefined control sequence on line 12 of `main.tex` gives `{ severity: 'error', file: 'main.tex', line: 12 }`; an error inside an `\input` file reports that file; `LaTeX Warning: Reference ... on input line 40` gives a warning on line 40; overfull boxes are `info`; a clean log gives no errors.
- [ ] **Step 3: Detection.** `detectMainFile`: only files with an uncommented `\documentclass` qualify; prefer `main.tex`, then files in the root, then the shortest path. `detectEngine` precedence: `latexmkrc` (`$pdf_mode = 4` is lualatex, `5` is xelatex), then `% !TEX program = ...`, then packages (`fontspec`, `xeCJK`, `polyglossia`, `ctex` give xelatex; `luacode` or `\directlua` give lualatex), else pdflatex.
- [ ] **Step 4: Import plan.** Test with one zip listing: `proj/main.tex`, `proj\\sec\\a.tex`, `proj/fig.png`, `proj/old.tex` (Latin-1 bytes), `__MACOSX/proj/._main.tex`, `proj/.DS_Store`, `proj/.project/manifest.json`. Expected: texts `main.tex`, `sec/a.tex`; binaries `fig.png` and `old.tex` (bytes identical); the last three skipped; common root stripped.
- [ ] **Step 5: Compile plan.** Rules: the first step is the engine. After an engine run: a `.bcf` whose fingerprint differs from the one at the last Biber run gives `biber`; a main `.aux` with `\bibdata` whose citation lines or `.bib` inputs changed since the last BibTeX run gives `bibtex`; an `.idx` changed since the last makeindex gives `makeindex`; after any of those, the engine again; otherwise the engine again only if an aux-type file (`.aux .toc .lof .lot .out .nav .snm .bbl .ind`) changed during that run. A non-zero engine exit ends the plan. Never more than 5 engine runs. `startPlan(..., previous)` carries the memory over, so a body-text edit that changes no aux file is exactly one engine run. Tests: one per rule, plus that carry-over case.
- [ ] **Step 6: Session and compile loop.** With `FakeCompiler` and fake timers. Tests: a document change triggers one compile 500 ms later; changes during a compile start exactly one more compile after it ends, and the state never goes back to an older PDF; `compiling` state carries the PDF of pass 1 while pass 2 runs; no file with `\documentclass` gives `outcome: 'no-main-file'` without calling the compiler; `CompilerNetworkError` gives `outcome: 'network-error'`; a LaTeX error keeps the previous PDF in the state; aux outputs are passed back in on the next run; `fetchedTexFiles` accumulate into the saved `prefetch`; autosave writes 1,000 ms after the last change; `close()` during a compile resolves and emits nothing afterwards.
- [ ] **Step 7: Import and export.** `importZip` uses `planImport`, stores binaries by `sha256Hex`, sets main file and engine. `exportZip` writes texts as UTF-8 and binaries, adds a `latexmkrc` from `latexmkrcFor` when the engine is not pdfLaTeX and the project has none. Test: import then export then import gives the same paths and bytes.
- [ ] **Step 8:** Run: `pnpm --filter @core/domain --filter @core/application test`. Expected: all pass, no test skipped. Commit.

### Task 3: Adapter `libs/compiler-busytex`

**Files:**
- Create: `libs/compiler-busytex/src/index.ts`, `src/worker.ts`, `src/tree-client.ts` (index lookup, fetch, persistent cache), tests in `test/` (Vitest browser mode)
- Create: `libs/compiler-busytex/scripts/dev-assets.mjs` (builds a local asset folder in the manifest layout from the spike scripts, for this package's own tests)

**Interfaces:**
- Consumes: `CompilerPort`, `compilerContract`; the asset `manifest.json` layout.
- Produces: `createBusytexCompiler(opts: { assetsBaseUrl: string }): CompilerPort`.

- [ ] **Step 1:** Read `spikes/engine-bench/RESULT.md`, `spikes/engine-bench/web/bench-page.js`, `spikes/texlive-hosting/RESULT.md` and `spikes/texlive-hosting/web/static-worker.js`. They show the engine's API, the synchronous lookup hook, and how to answer it from an index.
- [ ] **Step 2:** `compilerContract` against the adapter, failing first. Cases in the suite: hello world on each of the three engines returns outputs with a `.pdf` starting `%PDF`; `bibtex` after a pdfLaTeX run with a citation produces a `.bbl`; `biber` after a run with `biblatex` produces a `.bbl`.
- [ ] **Step 3:** One run per `run()` call with `rerun` and bibliography handling switched off in the wrapper; the passes are the caller's job. Test: a document with an undefined command on line 3 returns a non-zero `exitCode` and a log containing `l.3`, and the next `run()` on a good document succeeds in the same worker.
- [ ] **Step 4:** Tree client: a name absent from the index is answered without a network request; fetched files go into the Cache API under the manifest `version` and are handed back to the engine on the next page load; `prefetch` names are fetched in parallel before the run. Tests: a document using `tikz` has `treeFetches > 0` on the first run in a fresh profile, and `treeFetches === 0` on a second run given the first run's `fetchedTexFiles` as `prefetch`; no request reaches the server for a missing optional file.
- [ ] **Step 5:** Network failure: with the tree URL blocked, `run()` rejects with `CompilerNetworkError`; unblocked, the next `run()` succeeds.
- [ ] **Step 6:** `warmUp` reports download progress. Run: `pnpm --filter @lib/compiler-busytex test`. Commit.

### Task 4: `infra/texlive`: tree, index, core bundle, asset server

**Files:**
- Create: `infra/texlive/package.json`, `scripts/fetch.mjs`, `prune.mjs`, `build-index.mjs`, `build-core.mjs`, `build-manifest.mjs`, `serve.mjs` (port 5190, CORS, optional `--delay <ms>`), `check.mjs`, `upload-r2.example.sh`, `README.md`, `SIZES.md`

**Interfaces:**
- Consumes: the manifest layout; spike scripts in `spikes/texlive-hosting/scripts/` as the starting point.
- Produces: `pnpm --filter @infra/texlive prepare-assets` (idempotent; builds `infra/texlive/vendor/site/` in the manifest layout, reusing `~/.cache/texwasm-spikes/`), `serve`, and `check`.

- [ ] **Step 1:** Port fetch, prune and index from the spike. Keep its pruning rules, including the removal of `tex/latex-dev`.
- [ ] **Step 2: Core bundle.** Find out what the engine must have before its first lookup can work (format files for the three engines, `texmf.cnf`, font maps, fontconfig configuration) and build `core/core.data` plus its loader holding only that. Everything else comes from the tree. Target: a first-ever compile of a hello-world article on pdfLaTeX transfers at most 45 MB Brotli-compressed in total (engine, core, index, fetched files). If a custom bundle cannot be made to boot within the timebox, ship TeXlyre's `texlive-basic` bundle as `core`, and record the gap and what blocked it.
- [ ] **Step 3: `check.mjs`.** Headless Chromium against `serve`: hello world compiles on all three engines from these assets, and a XeLaTeX document loads a font by family name. Record first-visit bytes per engine, raw and Brotli, in `SIZES.md`.
- [ ] **Step 4:** `build-manifest.mjs` writes `manifest.json` with real sizes. `upload-r2.example.sh` uploads under a versioned prefix with long-lived immutable cache headers; it is written, not run.
- [ ] **Step 5:** Run: `pnpm --filter @infra/texlive prepare-assets && pnpm --filter @infra/texlive check`. Commit.

### Task 5: UI library `libs/editor`

**Files:**
- Create: `libs/editor/src/LatexEditor.tsx`, `src/extensions.ts`, `src/diagnostics.ts`, `src/theme.ts`, `src/LatexEditor.stories.tsx`, tests in `test/`

**Interfaces:**
- Produces:

```ts
export interface EditorDiagnostic { line: number; severity: Severity; message: string }
export interface EditorApi { revealLine(line: number): void; focus(): void }
export interface LatexEditorProps {
  binding?: Extension;          // supplies the document content, for example a Yjs binding
  initialText?: string;         // used when there is no binding
  diagnostics: readonly EditorDiagnostic[];
  readOnly?: boolean;
  theme: 'light' | 'dark';
  ariaLabel: string;            // accessible name of the editing area
  phrases?: Readonly<Record<string, string>>;   // translations for CodeMirror's own panels (EditorState.phrases)
  onReady?(api: EditorApi): void;
}
export function LatexEditor(props: LatexEditorProps): JSX.Element;
```

The editor does not import `@lib/i18n` and adds no translation keys: `libs/i18n` belongs to Task 9 during the parallel phase. Text comes in through `ariaLabel` and `phrases`; Task 10 passes the translated values.

- [ ] **Step 1:** Tests (browser mode): typing `\begin{` offers environment completions; a diagnostic on line 12 shows a gutter marker on line 12 with its message; `revealLine(200)` scrolls line 200 into view; `readOnly` rejects input; with a `binding`, `initialText` is ignored.
- [ ] **Step 2:** Implement with CodeMirror 6 and `codemirror-lang-latex`: highlighting, line numbers, bracket matching, search, soft wrap, completion, lint gutter, light and dark themes matching `libs/ui` tokens.
- [ ] **Step 3:** Stories: empty, long document, with diagnostics, read-only; light and dark. Run the package tests and `pnpm selftest:components`. Commit.

### Task 6: UI library `libs/pdf-viewer`

**Files:**
- Create: `libs/pdf-viewer/src/PdfViewer.tsx`, `src/render-queue.ts`, `src/PdfViewer.stories.tsx`, `test/fixtures/` (two small PDFs), tests in `test/`

**Interfaces:**
- Produces:

```ts
export interface PdfViewerProps {
  pdf: Uint8Array | null;
  theme: 'light' | 'dark';
  labels: PdfViewerLabels;
  onPointClick?(p: { page: number; x: number; y: number }): void;   // PDF points, origin bottom-left
}
export function PdfViewer(props: PdfViewerProps): JSX.Element;
```

- [ ] **Step 1:** Tests (browser mode): a 3-page PDF shows page 1 and reports 3 pages; only pages near the viewport are rendered; replacing `pdf` with a new document while scrolled to page 2 keeps page 2 in view and never shows a blank frame (sample the canvas during the swap); zoom in, zoom out and fit-width work; a click reports the right page and coordinates for a known point; `pdf: null` shows the empty state.
- [ ] **Step 2:** Implement with PDF.js: render the new document off-screen, swap when its visible pages are ready, restore scroll by page and offset. Toolbar from `@lib/ui`. All text comes in through `labels`: `export interface PdfViewerLabels { toolbar: string; zoomIn: string; zoomOut: string; fitWidth: string; empty: string; pageStatus(page: number, total: number): string }`. The viewer does not import `@lib/i18n` and adds no translation keys; Task 10 passes the translated values.
- [ ] **Step 3:** Stories and component self-test. Commit.

### Task 7: Adapters `libs/archive-zip`, `libs/storage-local`, `libs/crypto-web`

**Interfaces:**
- Consumes: `ArchivePort`, `ProjectStorePort`, `CryptoPort` and their contract suites.
- Produces: `createZipArchive(): ArchivePort`, `createIndexedDbStore(dbName?: string): ProjectStorePort`, `createWebCrypto(): CryptoPort`.

- [ ] **Step 1:** Each adapter runs its contract suite in browser mode, failing first, then implemented (fflate; IndexedDB; `crypto.subtle`).
- [ ] **Step 2:** Extra tests. Zip: a 5,000-entry archive round-trips; an entry named `a\\b.tex` comes back as given (normalizing is the core's job). Store: a project with a 20 MB blob saves and loads byte-identical; saving again with the same blob does not rewrite it; `list()` is newest first; `remove` deletes its blobs.
- [ ] **Step 3:** Run the three packages' tests. Commit.

### Task 8: Adapter `libs/collab-yjs`

**Interfaces:**
- Consumes: `ProjectDocumentPort`, `projectDocumentContract`.
- Produces: `createYjsDocuments(): ProjectDocumentPort`, and `editorBinding(document: ProjectDocument, path: string): Extension`, which throws when the document did not come from this adapter.

- [ ] **Step 1:** Contract suite, failing first, then implemented on one `Y.Doc` per project: a map of path to `Y.Text` or binary reference, and a settings map.
- [ ] **Step 2:** Extra tests: `encode()` then `decode()` preserves files, settings and text; renaming a folder prefix moves every file under it and keeps each file's text; `onChange` reports exactly the touched paths; text typed through an editor using `editorBinding` appears in `readText`, and undo reverts only that editor's changes.
- [ ] **Step 3:** Run the package tests. Commit.

### Task 9: `libs/i18n` and the four languages

**Files:**
- Create: `libs/i18n/src/index.ts` (`initI18n`, `useT`, `LanguageSwitcher`, `supportedLanguages`), `locales/{en,es,de,fr}/{common,projects,editor,compile,files,selftest,landing,privacy}.json`, `scripts/check.mjs`

- [ ] **Step 1:** `check.mjs` fails when any language lacks a key that `en` has, has a key `en` lacks, or leaves a value identical to English for a string longer than three words. Test it on fixtures first.
- [ ] **Step 2:** i18next setup: language from a stored choice, else the browser, else `en`; namespaces loaded on demand; plural forms through `Intl.PluralRules`; `document.documentElement.lang` kept in sync.
- [ ] **Step 3:** Write the catalogs for the M1 surface: project list (new, import, delete with confirmation, empty state), editor shell (file tree actions, engine names, main file, auto-compile, recompile, download PDF, export), compile states and outcomes including the network error, the PDF toolbar (`toolbar`, `zoomIn`, `zoomOut`, `fitWidth`, `empty`, `pageStatus` with page and total), the editor's accessible name and CodeMirror's own panel phrases (search and replace, go to line, diagnostics; take the exact English phrase strings from the CodeMirror packages), self-test page, a landing page and a privacy page that says plainly that nothing leaves the browser in this version. German and French are first drafts for later native review; say so in `libs/i18n/README.md`.
- [ ] **Step 4:** Run: `pnpm i18n:check` and the package tests. Commit.

### Task 10a: Integration fixes found in the parallel phase (one agent, alongside Task 10b)

Folders: `libs/compiler-busytex/`, `packages/`, `libs/storage-local/`, `libs/collab-yjs/` (only if the stronger contract case fails there), and `libs/editor/package.json`. Local port: 5191 only.

- [ ] **Step 1: Compiler on the real assets.** The adapter's tests use `infra/texlive`'s built site instead of their own dev assets: the asset folder comes from `TEX_ASSETS_DIR` (default `infra/texlive/vendor/site`), served by the package's own test server on 5191 with its block controls. Delete `scripts/dev-assets.mjs`. `compilerContract` must pass for all three engines on the small core bundle.
- [ ] **Step 2: XeLaTeX default font.** With the small core, XeTeX asks for a font without an extension, the engine saves it under that name, and `xdvipdfmx` then fails to find it with its extension. `aliasExtension()` in `infra/texlive/check/worker.js` shows the fix. Tests, failing first: XeLaTeX hello world with the default font; a XeLaTeX document loading a font by family name; a LuaLaTeX document loading a font by family name.
- [ ] **Step 3: Default prefetch per engine.** A first LuaLaTeX compile makes 61 to 74 fetches one at a time. Ship, per engine, the list of tree files a hello-world document reads, and fetch it in parallel before that engine's first run. Test: in a fresh profile, hello world on each engine reports `treeFetches` of at most 3.
- [ ] **Step 4: Save state.** Implement `SaveState` from "Contracts" in the session. Tests with a failing fake store: a rejected autosave gives `error` with the right `reason`; the next change retries; success gives `saved`; `flush()` still rejects with the store's error.
- [ ] **Step 5: One call, one event.** Add a case to `projectDocumentContract`: a folder rename touching several files produces exactly one change event. The in-memory fake and the Yjs adapter must both pass it.
- [ ] **Step 6: Real logs.** Capture real engine logs through the adapter (undefined command in the main file, and in an `\input` file; a missing package; an undefined reference; an overfull box; one each on pdfLaTeX, XeLaTeX and LuaLaTeX) into the domain's log fixtures. Fix the parser wherever a real log disagrees with it, and check its line-wrap width against what the engine writes.
- [ ] **Step 7: Names and comments.** No product name in storage identifiers: neutral defaults for the IndexedDB database name and the Cache API cache name. Correct the `fetchedTexFiles` comment in the compiler port to say what the adapter returns: every tree file the run read, wherever it came from. Remove unused dependencies from `libs/editor/package.json`.
- [ ] **Step 8:** Run the tests of every package touched, then `pnpm selftest static core adapters`. Commit.

### Task 10b: Wire `apps/web`, end-to-end tests, corpus (one agent, alongside Task 10a)

Folders: `apps/web/`, `tests/`, `apps/storybook/`, and new keys in `libs/i18n/locales/`. Local ports: 5201 for the built app, 5202 for a dev server. The organizer runs the asset server on 5190 and a dev server on 5200 from the main checkout; do not start another on those ports.

**Files:**
- Create: `apps/web/app/composition/production.ts`, `selftest.ts`; `app/state/`; `app/features/{projects,workspace,file-tree,compile-log,settings,selftest}/` with stories; `app/routes/` (`/` and `/privacy` prerendered under ``, `/es`, `/de`, `/fr`; `/projects`; `/p/:id`; `/selftest`); `apps/web/wrangler.jsonc` (static assets, single-page-application fallback; not deployed)
- Create: `tests/e2e/*.spec.ts`, `tests/corpus/<name>/` with `expect.json`

- [ ] **Step 0: Assets and composition.** Composition reads the asset base URL from `VITE_ASSETS_BASE_URL` (default `http://localhost:5190/`). `production.ts` plugs in the real adapters; `selftest.ts` is the same except where a test needs a fake. Call `compileNow()` after opening a project: the session does not compile on open. Show the save state from "Contracts" once Task 10a is merged (the organizer will say when; until then build everything else). Close an editor whose file was removed. Story tests for the app's feature views run in all four languages as well as light and dark.
- [ ] **Step 1: Screens.** `/projects`: list, new, import by button and by drop, delete with confirmation, language and theme switch. `/p/:id`: three resizable panes (file tree, editor, PDF); top bar with project name, compile status, engine, main file, auto-compile, recompile, download PDF, export zip; a log panel listing diagnostics (click jumps to the line) and the raw log; file tree with new file, rename, delete, upload; engine download progress on first use; image preview for binary files; command palette. The editor's `ariaLabel` and `phrases` and the PDF viewer's `labels` are filled from `@lib/i18n` here.
- [ ] **Step 2: End-to-end tests**, each failing first, against the built app with the real engine and local assets:
  1. Create a project, type a section title, read that title back from the PDF's text.
  2. Add an undefined command: the log panel shows an error on that line, clicking it reveals the line, the previous PDF is still shown; remove it: the error clears.
  3. Import the Review Focus zip, compile, export, import the export: same paths and bytes.
  4. A CJK document on XeLaTeX: the PDF text contains `你好世界`.
  5. Reload: the project is still there, and its first compile reports `treeFetches === 0`.
  6. Switch through the four languages: visible strings and `<html lang>` change.
  7. Type `AAA`, then `BBB` while compiling: the final PDF contains `BBB`.
  8. Block the tree URL: the status shows the network error text, not a LaTeX error; unblock and recompile: success.
  9. Upload a 20 MB image, reload, export: the image is byte-identical.
  10. `/selftest`: every check that applies to M1 passes; relay and Google checks show "not configured".
- [ ] **Step 3: Corpus.** One folder per document, taken from the TeX Live tree's own sample files where possible, each with its license noted: IEEEtran journal sample, acmart sample, a Beamer deck, a thesis with Biber, moderncv, a CJK document, an Arabic document, a LuaLaTeX document loading a font by family name. `expect.json`: `{ engine, mainFile, minPages, mustContain }`. Run: `pnpm selftest --full`.
- [ ] **Step 4: First visit.** Measure and record in `apps/web/FIRST-VISIT.md`: bytes and seconds from a cold browser to the first PDF of a new project, at no delay and with `serve --delay 50`.
- [ ] **Step 5:** Open the saved screenshots of every screen in the four languages, light and dark, and fix what looks wrong. Commit.

### Task 11: Integrate and report (organizer)

- [ ] **Step 1:** After Task 1: review, rerun `pnpm selftest`, merge into `m1-local-editor`, then launch Tasks 2 to 9 together.
- [ ] **Step 2:** As each of Tasks 2 to 9 reports: review the diff, rerun its tests, merge. After the last: `pnpm install`, commit `pnpm-lock.yaml`, run `pnpm selftest`. Resolve any reported contract problem before Task 10.
- [ ] **Step 3:** Launch Tasks 10a and 10b together. Merge 10a when it reports, then tell 10b to merge `m1-local-editor` into its branch. When 10b reports: rerun `pnpm selftest --full`, look at the screenshots, merge.
- [ ] **Step 4:** Report to the user with screenshots, the first-visit numbers, any corpus document that does not compile and why, and the steps only they can do to deploy (domain, R2 bucket and upload, Cache Rule, Workers deploy).
