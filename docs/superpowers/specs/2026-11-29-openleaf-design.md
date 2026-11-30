# Openleaf: design and roadmap

Status: approved 2026-11-29. Updated the same day with the M0 spike results and the M1 results (see "M0 results" and "M1 results"). The name is written "Openleaf" (your decision of 2026-11-30; see "Steps only you can do").

## Context

Overleaf's free plan limits compile time and collaborators, and paywalls history and sync. Openleaf is a public, open-source alternative with the same features, but fast and free, because the expensive parts move off our servers:

- LaTeX compiles inside the user's browser (WebAssembly), so there is no compile timeout and no compile server to pay for.
- Projects live in each user's own Google Drive. We store no user content.
- Live collaboration goes through a relay that passes encrypted messages and stores nothing.

The repo is empty (`README.md` only). This document is the design plus the milestone order. Each milestone gets its own detailed implementation plan when it starts.

## Folder organization (hexagonal monorepo)

```
openleaf/
├─ apps/                       deployables: UI and wiring (driving side)
│  ├─ web/                     React Router app
│  │  ├─ app/
│  │  │  ├─ routes/            public pages (prerendered x4 languages), projects, editor, selftest
│  │  │  ├─ features/          workspace, file-tree, compile-log, projects, share, history
│  │  │  ├─ composition/       plugs adapters into ports: production.ts, selftest.ts (fakes)
│  │  │  └─ state/             Zustand view state
│  │  ├─ public/
│  │  ├─ components.json       shadcn config, points at libs/ui
│  │  ├─ react-router.config.ts
│  │  └─ vite.config.ts
│  ├─ relay/                   Cloudflare Worker + Durable Object
│  ├─ relay-node/              same relay for the home server (failover, self-host)
│  └─ storybook/               component gallery; every story also runs as a test
│
├─ packages/                   the hexagon: pure TypeScript, no browser or vendor APIs
│  ├─ domain/                  Project, FileTree, Engine, Diagnostic, Version, Role;
│  │                           log parser, main-file and engine detection, rerun rules
│  ├─ application/
│  │  ├─ use-cases/            CompileProject, ImportZip, ExportZip, OpenProject,
│  │  │                        SaveProject, ShareProject, JoinProject, RecordVersion
│  │  └─ ports/                CompilerPort, ProjectStorePort, ProjectDocumentPort,
│  │                           CollabTransportPort, AuthPort, SharingPort,
│  │                           CryptoPort, ArchivePort
│  └─ relay-core/              wire protocol + room rules, shared by both relays and the client
│
├─ libs/                       adapters (one technology each) and shared UI tech
│  ├─ compiler-busytex/        CompilerPort         -> BusyTeX WASM worker, package cache
│  ├─ storage-local/           ProjectStorePort     -> IndexedDB / OPFS
│  ├─ storage-gdrive/          ProjectStorePort, AuthPort, SharingPort -> Drive API, Picker
│  ├─ collab-yjs/              ProjectDocumentPort  -> Yjs document, history snapshots
│  ├─ transport-relay/         CollabTransportPort  -> encrypted, signed WebSocket, failover
│  ├─ crypto-web/              CryptoPort           -> WebCrypto (AES-GCM, Ed25519)
│  ├─ archive-zip/             ArchivePort          -> fflate
│  ├─ editor/                  CodeMirror 6 + LaTeX language + diagnostics gutter
│  ├─ pdf-viewer/              PDF.js wrapper: flicker-free swap, SyncTeX coordinates
│  ├─ ui/                      shadcn/ui components + Tailwind theme
│  ├─ i18n/                    i18next setup, locales/{en,es,de,fr}
│  ├─ testing/                 a fake adapter for every port + shared contract tests
│  └─ config/                  shared tsconfig, ESLint dependency rules, Tailwind preset
│
├─ infra/
│  ├─ texlive/                 build, prune and index the TeX Live tree; upload to R2
│  └─ selfhost/                docker-compose for the home server
├─ tests/
│  ├─ e2e/                     Playwright: compile, two-browser collaboration
│  └─ corpus/                  real Overleaf templates that must compile
├─ spikes/                     M0 throwaway code and RESULT.md files
├─ docs/superpowers/           design and per-milestone plans
├─ package.json  pnpm-workspace.yaml  turbo.json  tsconfig.base.json
└─ LICENSE (AGPL-3.0)  README.md
```

How the folders map to hexagonal architecture:

| Folder | Role | May import |
|---|---|---|
| `packages/` | Inside the hexagon: domain rules, use cases, ports | `application` imports `domain`. Nothing else |
| `libs/` | Outside the hexagon: one adapter per technology, plus the UI kit | `packages/`, and the shared `ui`, `i18n`, `config`. Never another adapter |
| `apps/` | Deployables: the UI calls use cases, `composition/` plugs adapters into ports | Anything |

One deliberate exception: the editor binds directly to the Yjs adapter (`y-codemirror.next` needs the Yjs text object), because routing every keystroke through a port would cost typing speed. Everything else goes through ports.

## Decisions

Yours (from this conversation):

| Topic | Decision |
|---|---|
| Audience | Public product, anyone signs in with Google |
| Goal | Everything Overleaf has, fast and free |
| Compile | Exact PDF, auto-recompile when typing pauses, no Compile button needed |
| Languages | UI translations, and documents in any script. LaTeX only (no Typst/Markdown) |
| License | Open source |
| Engine | Reuse TeXlyre's BusyTeX build (TeX Live 2026 in WASM) |
| Drive layout | One project file per project |
| Relay | Cloudflare free tier |
| Budget | Free tiers. Home server available as extra |
| Parity order | History, then comments and track changes, then Zotero/Mendeley, then the rest |
| Frontend | A React framework, not the bare library |
| UI components | shadcn/ui |
| Architecture | Hexagonal (ports and adapters) |
| Repo | Monorepo with apps, packages and libs |
| Self-test | The project can test itself, UI and everything |
| First languages | English, Spanish, German, French |

My calls (correct any of these):

| Topic | Call | Reason |
|---|---|---|
| App license | AGPL-3.0 | Forced by the AGPL engine. Same license as Overleaf |
| Google permission | `drive.file` only | Non-sensitive scope: no security assessment, friendly consent screen |
| Sign-in | Google Identity Services token model, no backend | Keeps "nothing on our servers" literal. Token lasts about 1 hour, so the app is local-first and asks to reconnect |
| CRDT | Yjs | Most mature, MIT, best CodeMirror 6 binding |
| Relay privacy | End-to-end encrypted. Room key lives inside the project file in Drive | Relay cannot read content. Drive sharing is the access control |
| Edit rights | Every update is signed. Editors' public keys live in the project file | Only Drive editors can write that file, so Drive viewers cannot edit even though they can read the room key |
| History | Stored inside the project file, not in Drive revisions | Drive drops unpinned revisions after 30 days or 100 revisions, and autosave passes 100 quickly |
| Engines in M1 | pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber | "Any script" is a requirement, and the engine build already includes them |
| File format names | Brand-neutral (working names: `.texproj` file, `.project/` metadata folder) | A product rename then costs nothing in the format |
| Engine/package hosting | Cloudflare R2 behind a custom domain | Engine is 31 MB plus bundles; free egress |
| Home server | Second relay for failover, and a self-host target. Never the only path | Product must not go down with home internet |
| Which React framework | React Router in framework mode, built to static files | Prerenders public pages, keeps the editor client-only, needs no server. Details in Stack |
| `packages/` versus `libs/` | `packages/` is the hexagon, `libs/` is adapters and UI tech | Makes the dependency rule visible in the folder names and checkable by lint |
| Top folder named `apps/`, plural | You wrote `/app` | There are three deployables, and React Router already uses an inner `app/` folder |
| Monorepo tooling | pnpm workspaces + Turborepo | Standard, fast, caches builds and tests per package |
| Self-test tools | Vitest, Storybook, Playwright, and a fake adapter for every port | The ports make an offline, no-account test mode cheap. Details in Self-test |
| German and French strings | First drafts written by Claude Code, then native-speaker review on Weblate | Gets all four languages into M1 without waiting for volunteers |

## Approaches considered

1. Engine. (a) Reuse TeXlyre's BusyTeX build: works today with pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber, SyncTeX; AGPL. (b) Own TeX Live build from upstream BusyTeX scripts: license freedom, weeks of delay, no Biber. (c) New engine in Rust: multi-year compatibility effort. Picked (a), wrapped behind our own `Compiler` interface so (b) stays possible as a later speed project.
2. Drive layout. (a) One project file: works with documented `drive.file` behavior, atomic saves. (b) Folder of plain files: transparent, but collaborators' browsers probably cannot read a shared folder's contents under `drive.file` (undocumented). (c) Full Drive scope: restricted-scope review and a scary consent screen. Picked (a).
3. Relay. (a) Cloudflare Durable Object: reliable on campus networks, free tier. (b) WebRTC peer-to-peer: cheapest at scale, fails on some networks without TURN. (c) Home server only: single point of failure. Picked (a), with (c) as failover, behind a transport interface so (b) can be added later.

## Architecture

```
Browser tab
├─ UI shell (file tree, editor, PDF pane, i18n)
├─ Project model (Yjs doc: file tree + text files; binary files by content hash)
├─ Compiler worker  ── BusyTeX WASM ──> PDF, log, SyncTeX
│     └─ package and font files fetched on demand, cached in the browser
├─ ProjectStore
│     ├─ LocalStore (IndexedDB/OPFS): always written first
│     └─ DriveStore (Drive API v3): background sync of the project file
└─ CollabTransport ── encrypted WebSocket ──> Relay (Durable Object, stores nothing)
                                              └─ failover: same relay on the home server

Static hosting on Cloudflare: prerendered public pages + client-only editor,
plus an R2 bucket (engine, TeX Live files)
```

Ports live in `packages/application/ports`. Each has one adapter at first, except storage, which has two:

- `CompilerPort`: `compile(files, mainFile, engine) -> { pdf, log, synctex, diagnostics }`. Adapter: BusyTeX.
- `ProjectStorePort`: `list`, `open`, `save(snapshot, baseRevision)`. Adapters: browser storage, Google Drive.
- `ProjectDocumentPort`: the live project (file tree, text, history snapshots, merge). Adapter: Yjs.
- `CollabTransportPort`: sync and presence over an encrypted, signed channel. Adapter: relay WebSocket.
- `AuthPort`, `SharingPort`, `CryptoPort`, `ArchivePort`: Google sign-in, Drive sharing, WebCrypto, zip.

### Compile pipeline

- One warm worker keeps the engine loaded and mirrors project files into its virtual file system. Only changed files are rewritten between compiles.
- Trigger: debounce after the last local or remote edit. If a compile is running, mark dirty and rerun when it ends.
- A latexmk-style loop in JS, owned by the app and not by the engine wrapper: run the engine, run BibTeX/Biber/makeindex only when their inputs changed, rerun until the aux files are stable. The loop reads the aux files back after each compile and passes them in again, so a normal edit is one pass. Measured: one pass takes 0.33 s for a 10-page article where the wrapper's default three passes take 1.2 s.
- Biber runs only when the `.bcf` file changed. One run costs 2.5 to 6 s.
- Package and font files: looked up through a static filename index (535 KB gzipped), fetched from our R2 tree. A lookup for a file that does not exist is answered from the index with no network request. Fetched files persist in the browser across sessions (Cache API or OPFS) and are registered with the engine again on load.
- Prefetch: the engine fetches one file at a time, so each project saves the list of TeX files it used, and the app fetches that list in parallel when the project opens. Measured at 50 ms network delay: 4.9 s down to 1.3 s.
- First visit: the engine is 10 MB compressed, but TeXlyre's `recommended` data bundle is 146 MB compressed. M1 builds a small core bundle (format files and configuration) and takes everything else from the static tree.
- Output: PDF to the viewer (keep scroll position, re-render changed pages only), log parsed into editor annotations, SyncTeX for jump between source and PDF.
- Speed work later: preamble format caching keyed by preamble hash, our own engine build.

### Storage in Google Drive

- A project is one zip-based file in the user's Drive: sources in normal Overleaf layout, plus a metadata folder holding the manifest (main file, engine, room id, room key, editors' public keys, format version) and the Yjs document.
- Every edit lands in IndexedDB first. Drive sync is a background queue, so an expired Google token never loses work.
- Save: check Drive's `headRevisionId` against the last one seen. If it moved, download, merge the Yjs states, save again. Drive v3 has no conditional write, so this check is ours. Files over 5 MB use the resumable upload method, which Drive requires above that size.
- History lives in the Yjs document: garbage collection off, automatic snapshots during editing, named versions as labeled snapshots, authors from the signed updates. Binary files record add, remove and replace; old binary contents are kept only for named versions. Drive revisions stay as a coarse backup only.
- Open risks, measured in M2: figure-heavy projects make every save re-upload the whole file (fallback: split text and assets into two files), and the Yjs document grows with history (fallback: squash history older than a chosen age).

### Collaboration

- Share: the owner adds people with Drive sharing (`permissions.create`) and sends the project link, which carries the Drive file id.
- Join: the collaborator opens the link and signs in. Google Picker opens showing only that file (Picker can filter by file id but cannot pre-select), the collaborator clicks it and then Select, once. The app then loads the project and reads the room id and key from it. The approval persists: after a reload and a new sign-in the file opens with no Picker.
- Join, second path: the embedded Picker did not load in Brave with its default Shields (it asked to sign in again, then reported a developer-key error), and worked with Shields off. Browsers that block third-party cookies are likely to behave the same. So the Picker cannot be the only way in: the app also registers with Drive's "Open with", where the collaborator opens the file from Google Drive itself and no embedded Google page is involved. When the Picker cannot load, the app says so and points to that path.
- Live sync: Yjs updates and cursors, AES-GCM encrypted with the room key, broadcast by the relay. Peers sync with each other through it; the relay never merges or stores. Sends are batched over a 200 to 250 ms window (or an adaptive one); shorter windows do not reduce message count at normal typing speed. Updates over 256 KiB are split into chunks, each signed.
- Late join: only one peer answers a newcomer's sync request, the elected Drive saver. With every peer answering, a 1 MB document cost the joiner 3.1 MB.
- Edit rights: each editor's browser creates a signing key pair and writes the public key into the project file in Drive. Peers drop any content update whose signature does not match a listed key, and learn new keys only by re-reading the file from Drive. Sync requests and cursor positions are accepted from anyone holding the room key, so viewers see live changes but cannot make any.
- Saving to Drive: one elected editor (lowest client id with a valid token) writes on debounce. Others stand by and take over if it leaves.
- Removing a collaborator: remove in Drive, delete their public key, rotate the room key.
- Relay protection: Cloudflare Turnstile on join, caps per IP, peers per room, message size and rate.
- Relay redundancy: the client keeps one socket per relay (Cloudflare and the home server) and sends local changes to all of them. Plain failover splits the room when the Worker refuses new connections but keeps old ones, which is what running out of the free request quota looks like. If no relay answers, the app drops to solo editing with Drive saves and says so.
- Heartbeat: a client that has heard nothing for a while pings the relay, which answers without waking the Durable Object. A frozen relay is otherwise never detected. Measured: 0.11 s to recover from a dead relay, 5 s from a frozen one.

Refined while building M3 (plan `docs/superpowers/plans/2026-11-30-m3b-collaboration.md`):

- The access list is not live. The room id, the room key and the editors' public keys are in `.project/access.json` inside the project file, not in the live document. A change reaches other people only when they read the file from Drive, so after someone is removed the new room key never travels through the old room.
- Saving is an optimisation, not a lock. One elected editor uploads and announces each save; the others record it without downloading. If two believe they are the saver, both upload and M2's revision check and merge resolve it.
- The room heals itself. Editors announce what they hold every 10 s; anyone who lacks part of it asks that editor. A late joiner asks once and one editor answers. A peer that fell silent (a throttled background tab) is greeted and resynced when it is heard again.
- A session joins the room only after it has read Drive in that session, so it starts from the last save and knows its role. The role is stored with the project, so a viewer cannot type even in the first second and an editor offline is still an editor.
- Binary files travel through the room unsigned: their name is their SHA-256 hash and the receiver checks it.
- An editor's announcement is refused when it is a copy of an old one (a counter that must rise, a time within 60 s), so a departed editor cannot be brought back by replaying its frames.
- Wire layout: one version byte, a random 12-byte nonce, then AES-256-GCM ciphertext with the room id and epoch as associated data. Signed messages carry the signer's key and an Ed25519 signature over the room, the epoch, the type, the sender, the chunk position and the chunk.
- Not built in M3: Cloudflare Turnstile at the relay, and anonymous read-only links.

### Import and export

- Import: drop an Overleaf zip. Detect the main file (`\documentclass`) and the engine (`latexmkrc`, `% !TEX program`, `fontspec` use), then let the user confirm.
- Export: zip of sources only, metadata folder stripped, with a `latexmkrc` when the engine is not pdfLaTeX. It uploads straight into Overleaf.
- "Overleaf-ready" is a test suite: a corpus of real templates (IEEE, ACM, Beamer, a thesis with Biber, moderncv, a CJK document, an Arabic document) must compile in a headless browser in CI.

### Languages

- UI: English, Spanish, German and French in the first version. Every string goes through the i18n layer from day one, ICU plurals, lazy-loaded per language, RTL-safe CSS (logical properties).
- Public pages (landing, privacy policy, templates) are prerendered once per language, each under its own URL prefix.
- Documents: XeLaTeX and LuaLaTeX selectable per project. Fonts come from the TeX Live tree on demand; users can also add font files to a project.

### Stack

You asked for web research on this. Results (versions as of 2026-11-29):

| Part | Pick | Main reason | Strongest counter-argument |
|---|---|---|---|
| UI library | React 19 + TypeScript | Overleaf and TeXlyre both use React. Largest contributor pool and deepest ecosystem for panes, menus, command palette | Solid and Svelte update long-lived state more cheaply. Mitigated: our heavy state lives in Yjs and CodeMirror, outside the framework |
| React framework | React Router, framework mode (`ssr: false` plus `prerender`) | Builds to plain static files: public pages become HTML at build time, editor routes stay client-only behind a fallback page. No server. Vite-based, so workers and WASM load the same way | Next.js is more popular, but its static export drops internationalized routing and open-ended dynamic routes, and its strengths need a server. TanStack Start reached 1.0 only recently, and how its SPA mode combines with partial prerendering is less clearly documented |
| Build | Vite 8, through React Router's Vite plugin | Current standard, bundles workers | Engine `.wasm` and data files must stay out of the bundler and load at runtime from a versioned URL |
| Code editor | CodeMirror 6 + `y-codemirror.next` + `codemirror-lang-latex` | Overleaf uses CodeMirror 6. Maintained Yjs binding, works on touch, LaTeX grammar with completion and linter | The LaTeX package is AGPL. Fine for us, since the app is AGPL. Monaco has no mobile support and a stale Yjs binding |
| PDF viewer | PDF.js | Used by Overleaf and TeXlyre. Page viewport transform covers SyncTeX clicks | No built-in flicker-free reload: render the new PDF off-screen, swap, restore scroll ourselves |
| Translations | i18next + react-i18next, translated on Weblate (libre plan) | Lazy loading per language. Same library as Overleaf | Lingui or Paraglide give smaller bundles and compile-time checks |
| Zip | fflate | Small, streaming | zip.js has Zip64 and more frequent releases |
| UI components | shadcn/ui on Tailwind CSS, kept in `libs/ui` | Your call. Its Resizable, Command, Dialog, Context Menu and Sidebar components cover the panes, command palette, menus and file-tree shell | Components are copied into the repo, so updates are manual |
| View state (my call) | Zustand | Small, works outside React for worker messages | None significant |
| App hosting | Cloudflare Workers static assets | Free asset requests, header control, rewrites unknown paths to the editor's fallback page | 25 MiB per-file cap, so the 31 MB engine cannot live here |
| Engine + TeX files | Cloudflare R2 behind a custom domain, as a pre-extracted TeX Live tree (3.29 GB, 155,957 files) plus a filename index. No lookup server | Takes large files, free egress, CDN cache, fits the 10 GB free storage | `r2.dev` URLs are rate-limited and uncached, so a domain is required. A Cache Rule must mark the hostname cacheable, because Cloudflare does not cache `.sty`, `.tex` or `.tfm` files by default |
| GitHub Pages | Not used for the app | 100 GB/month soft bandwidth cap, no header control | Still fine for a docs site |

BusyTeX's build flags show no threads, so it should not need cross-origin isolation headers. That is a reading of the Makefile; spike 1 confirms it or not.

## Risks, tested first

| # | Risk | Spike that settles it |
|---|---|---|
| 1 | No published browser compile benchmarks. Fonts for XeLaTeX/LuaLaTeX need on-demand fetching | Compile 4 real projects with BusyTeX: an article, a Beamer deck, a thesis with Biber, a CJK document on XeLaTeX. Record first-load bytes, cold time, warm recompile time |
| 2 | `drive.file` sharing flow is thinly documented | Two Google accounts: A creates and shares a file, B opens the link, approves in Picker, reads and writes it |
| 3 | Relay free-plan caps: 100,000 requests/day (20 incoming messages count as 1) and 13,000 GB-s/day of awake time. Over the cap it fails for everyone until midnight UTC | Two browsers typing through an encrypted Durable Object relay. Measure requests and awake time per hour, then force the over-cap error and confirm failover to a second relay |
| 4 | Serving a multi-GB TeX Live tree statically. It may exceed R2's 10 GB free storage | R2 bucket on a custom domain plus filename index, tree pruned of docs and sources. Measure size, per-file fetch latency and cold compile. If it exceeds 10 GB, extra R2 storage is billed per GB at cents per month |
| 5 | The working name is close to "Overleaf" | You confirm or change the name before buying the domain |
| 6 | Google brand verification takes time and needs a domain and privacy policy | Start it at the beginning of M2 |
| 7 | Phones may not have the memory for a 31 MB engine plus bundles | Desktop-first. Decide mobile scope after spike 1 |

### M0 results

Measured on 2026-11-29. Details, method and the full list of design changes are in `spikes/SUMMARY.md` and `spikes/<name>/RESULT.md` on branch `m0-spikes`.

| Risk | Verdict | Result |
|---|---|---|
| 1. Compile speed | GO | Recompile after a one-character edit: 0.33 s (10-page article) and 0.74 s (62-page thesis with Biber) on pdfLaTeX, 1.6 s on LuaLaTeX, 1.2 s for a CJK page on XeLaTeX. Cold first PDF 3.6 to 6.2 s on pdfLaTeX. At 4x slower CPU: 1.4 s and 3.0 s. Works in Firefox, needs no cross-origin isolation headers |
| 2. Drive sharing | GO, with the second join path now in "Collaboration" | Run with two Workspace accounts on different domains. Before approval the collaborator gets 404 and an empty file list. After one Picker approval: read 200, write 200 with a new revision, and the approval survives a reload. A file shared as reader rejects writes with 403. Sharing from the app works under `drive.file`. The Picker failed with Brave Shields on. Not run: token renewal with an empty prompt, public read with the API key, revisions, and folder approval |
| 3. Relay | GO, with the changes now in "Collaboration" | Every run converged. A 200 ms send window projects to 2,305 billable requests per 5-typist room-hour, an estimated 28 to 43 fully active room-hours per day on the free plan. Real billing is unmeasured until a deployed run |
| 4. TeX Live hosting | GO | The engine compiles from a plain static tree plus a client-side index. Tree 3.29 GB, R2 cost $0 per month. Latency on real R2 is unmeasured until the bucket and domain exist |
| 7. Phones | Decided | Each tab uses 0.9 to 1.4 GB of extra memory. Desktop first; phones will not compile |

## Milestones

Estimates are rough and assume serial work. Parallel agents shorten the build time; your own steps (accounts, domain, Google's review) then set the pace.

| # | Milestone | What works at the end | Estimate |
|---|---|---|---|
| M0 | Risk spikes (throwaway code in `spikes/`) | Numbers for risks 1 to 4, go/no-go on each. Done 2026-11-29 except the Drive two-account run | 3 to 4 days |
| M1 | Local editor | No sign-in: edit, auto-compile on all three engines with BibTeX and Biber, PDF, error annotations, file tree, zip import/export, UI in English, Spanish, German and French, projects saved in the browser. Small core bundle with the rest of TeX Live fetched from the static tree, per-project prefetch. `pnpm selftest` green including the template corpus, `/selftest` page live. Deployed publicly | 1 to 2 weeks |
| M2 | Google Drive | Sign in, project list, open/save project file, autosave, conflict merge, history recorded in the file. Built 2026-11-30 and run against real Google Drive | 1 to 2 weeks, plus Google's review time |
| M3 | Live collaboration | Share, join, live cursors and typing, encrypted relay, signed updates, single-writer saves, offline merge, relay failover. Built 2026-11-30 against local relays and simulated accounts; not yet run with real accounts | about 2 weeks |
| M4 | Overleaf parity | Everything in the parity table below, in that order | ongoing, one feature at a time |
| M5 | Speed | Preamble caching, prefetch, smaller bundles, own engine build | open-ended |

### M1 results

Built on 2026-11-29 on branch `m1-local-editor`, not yet deployed. `pnpm selftest --full` passes all six layers: static, core, adapters, components, end-to-end and corpus.

| What | Measured |
|---|---|
| First visit, cold browser to first PDF | 2.2 s locally, 3.2 s with 50 ms of network delay, 27.7 MB received (TeX assets 25.5 MB, app 2.2 MB) |
| First-visit TeX assets | 25.4 MB Brotli for pdfLaTeX (engine 8.4, core bundle 16.4). TeXlyre's smallest stock bundle alone is 92.8 MB raw |
| Reopen a project after reload | 1.6 to 1.8 s, no TeX file fetched one at a time |
| End-to-end tests | 28 of 28 in Chromium, with the real engine. The first 10 also pass in Firefox, which is slower (1.4 min against 50 s) and peaks higher in memory (2.25 GB against 1.66 GB) |
| Corpus, documents written for the test | 9 of 9 compile |
| Corpus, unmodified upstream samples from CTAN | 10 of 15 compile. It was 7 of 15 when they were first added |

Three defects the upstream samples exposed, now fixed:

| Defect | Cause found | Fix |
|---|---|---|
| Biber wrote an accent macro from a `.bib` file (`J{\"u}rgens`) as a double-encoded combining character, and pdfLaTeX stopped | The XML library inside the compiled Perl was built without UTF-8 strings. Biber reads its macro table and the `.bcf` through it | A small Perl module, loaded before Biber, marks those strings as characters. pdfLaTeX also writes UTF-8 to the `.bcf` |
| A `.tex` file that was not UTF-8 was stored as binary, so it could not be the main file or be edited | The import rule in the original M1 plan | Each text file carries its encoding (`utf-8` or `windows-1252`) and is written back in it |
| LuaLaTeX ran out of memory on acmart 2.22 in most runs | The engine's WebAssembly heap was capped at 576 MiB by the build | The ceiling is raised to 2 GiB as the engine loads. A runaway document can now take that much before failing |

Why five upstream samples still fail. Each stays in the corpus as an expected failure with its cause, so the test reports the day it starts passing:

| Cause | Samples | Whose problem |
|---|---|---|
| Arabic text set with XeLaTeX renders correctly but cannot be extracted from the PDF | arabxetex | `xdvipdfmx` does not map glyphs reached through the multiple substitutions the tree's Amiri font uses. Not fixable from the adapter; an upstream fix or another Arabic font would be needed. Not compared against a native TeX Live |
| The mirrored tree is TeX Live 2026 as frozen at its release, so some packages are older than CTAN today (acmart 2.16, moderncv 2.5.1, xeCJK 3.9.1) | acmart, moderncv, xeCJK | Same on any yearly TeX Live, Overleaf included. A project that ships its own class works |
| The sample asks for a font family TeX Live does not have | fontspec example | Fails the same on a native TeX Live |

Open after M1:

- "Overleaf-ready" holds for 10 of 15 upstream samples. The Arabic text extraction defect is the one open engine fault; the other four failures are version or font mismatches that a native TeX Live shares.
- A save issued at page hide now reaches IndexedDB (reload lost the edit 10 times in 10 before, 0 in 20 after). A browser crash or power cut can still lose up to the one-second autosave delay.
- A character typed into a Latin-1 file that the encoding cannot hold is written as `?` and reported in a compile warning. There is no "convert to UTF-8" action yet.
- The end-to-end tests were written after the screens, not before. Specs added later found five bugs.
- Firefox runs the first 10 end-to-end tests only; the newer 18 and the corpus have not run there, and neither have the Biber and memory fixes.
- German and French are first drafts awaiting native review.
- Deployment is configured but unverified: the Workers routing file, the 404 page, and the upload of the core bundle pre-compressed (Cloudflare does not compress `application/octet-stream`).
- The engine's JavaScript is fetched from the asset origin and evaluated, so a Content Security Policy would need `unsafe-eval`. Decide before deploying whether to serve that JavaScript from the app's own origin instead.
- The default prefetch lists and the captured engine logs must be regenerated whenever the TeX assets are rebuilt. Only the prefetch list has a test that fails when stale.
- Two people creating the same file path at the same time: one text is hidden. Harmless with one user; must be handled in M3.

### M2 results

Built on 2026-11-29 and 2026-11-30 on branch `m2-google-drive`, not yet deployed. `pnpm selftest --full` passes all six layers against a Drive simulator, and the run against real Google Drive with your account passed on 2026-11-30 (table below).

| What | Measured |
|---|---|
| Self-test | Static pass (394 translation keys in each of 4 languages). Core 236 tests. Adapters: Drive 94, Yjs document 88, local store 30. Stories 456 of 456 (200 new reference screenshots: 25 Drive states in 4 languages, light and dark). End-to-end 38 of 38. Corpus 24, with the same 5 expected failures as M1 |
| Can the new tests fail | Six rules broken on purpose, one at a time (the core ignoring a stale answer from Drive, a rejected token treated as "offline", the adapter never comparing revisions, a trashed file opening normally, garbage collection left on, merging another project). Each time the matching tests failed |
| History size | An 8 KB text after 2,000 edits and 50 versions encodes to 75.9 KB; 28.7 KB of that is the edits, the rest the versions |
| Requests to Google before sign-in | None. Checked in the real browser on the dev server: the page with the sign-in button made 0 requests to any Google host |

The run against real Google Drive, on 2026-11-30, in Brave, signed in with your Workspace account, the app on `http://localhost:5173`:

| Step | Result |
|---|---|
| Sign in from the button | The Google window opened both times; it was not blocked as a popup. Your own click, as always |
| Save a new project to Drive | One file `prueba-ñandú-tildes.texproj` appeared in "My Drive", accents intact. Created with one multipart request |
| Edit, then wait | The status went "Not in Drive yet", then "Saved to Google Drive". One read of the revision, then one media upload |
| Add a 6 MB file | Uploaded through the resumable method: the session request, then the upload, both 200. The browser can read the session address that Google returns |
| Move the file to the trash in Google Drive | The app said "No longer in Google Drive", kept the project, and offered "Save as a new file" and "Keep in this browser only" |
| Every request to Google in the session | Status 200. Three metadata reads in all, so the file name was never rewritten in a loop |

Not covered by that run: a second device opening the project from Drive, two devices merging, token expiry after an hour, Firefox and Safari.

How it works, where the plan left a choice:

- One status line. A local save that is not done comes first, then the Drive state. "Saved in this browser" and "Saved to Google Drive" are different texts and only one is shown.
- The project name decides the Drive file's name (`<name>.texproj`). A file renamed in Google Drive is renamed back at the next sync.
- A trashed or unshared Drive file leaves the project on the device, editable, with "save as a new file".
- The token lives in memory only. After a page reload the user signs in again; Google documents no silent renewal.
- Drive has no conditional write. The adapter reads the revision and then writes, so another device can slip a write into that window (one round trip plus the upload). The later writer overwrites it; the earlier device finds its revision stale at its next save, merges and uploads again. Nothing is lost while that device still syncs once more.
- The Drive simulator switch used by the end-to-end tests exists only in a build made with `VITE_E2E_HOOKS=1`, which `pnpm selftest` sets. A deployed build has no such switch.

Open after M2:

- Against real Google Drive, still to run: opening a project on a second device, a merge between two devices, a token that expires, and other browsers. Safari may block the first sign-in window, because Google's script is loaded inside the click; M3 adds a preload when the pointer reaches the button.
- An edit made less than 5 s before leaving the workspace reaches Drive only the next time the project is opened. Fixed in M3's core task, which finishes the upload after `close()`.
- A project renamed from the project list is renamed in Drive only when it is next opened. Same task.
- The project list reads every stored project, binary files included, to learn which are in Drive. M3 adds the link to the list entry.
- A create that fails with a server error after Drive stored the file can leave a duplicate. Pre-generated file ids would prevent it.
- One French story once failed to give a stable screenshot within 5 s while four agents loaded the machine; it passed on the next two runs.
- The control "Back to projects" is a link exposed with the button role. It works, but a screen reader announces a button.
- German and French strings added here are first drafts awaiting native review, as in M1.
- Google's review of the app for the public (brand verification) has not been started; until then only the test users added in the Google Cloud console can sign in.

### M3 results

Built on 2026-11-30 on branch `m3-collaboration`, not deployed. Every test ran against local relays and the Drive simulator with three simulated accounts. Nothing has run yet with two real Google accounts or a deployed relay.

| What | Measured |
|---|---|
| Core (collaboration session, sync, project file) | 384 tests |
| Relay rules, Node relay, Cloudflare relay | 56, 20 and 21 tests. Both relays pass the same behaviour suite |
| Relay client and crypto adapters | 46 and 38 tests, with the published AES-GCM (NIST) and Ed25519 (RFC 8032) vectors |
| Document, editor, local store, Drive adapters | 136, 27, 44 and 165 tests |
| Stories | 740 of 740, with 308 new or regenerated reference screenshots |
| End-to-end | 51 of 51 in Chromium: 13 new ones with two Node relays and three accounts (share, join through the chooser, live typing both ways, an image through the room, cursors with names, a viewer who cannot type, one saver, saver takeover, a relay killed and both killed, offline merge, removing a person, a late joiner on a 1 MB document, "Open with", and a raw socket in the room that sees no readable text) |
| Can the tests fail | More than 30 rules broken on purpose across the tasks, each caught: any signer trusted, signature not verified, unsigned content accepted, no replay check, the new key sent into the old room, a viewer signing, a lone session sending, a readable frame, decryption without associated data, every signature accepted, no heartbeat, a peer overwriting another's presence, the read-only editor accepting input, the simulator opening an unapproved file |

Found and fixed on the way:

- Cloudflare delivers binary WebSocket frames as `Blob` from compatibility date 2026-03-17; the relay's test client dropped every frame until it asked for `ArrayBuffer`.
- Yjs half-applies an update whose bytes are cut short. The document adapter now checks the whole update before applying any of it.
- Two rules against replayed editor announcements had no test; removing them broke nothing. They now have tests that seal a captured announcement again with a fresh nonce.
- When every peer fell silent without leaving, a room never recovered. Sessions now keep announcing for two minutes after losing their peers by timeout and greet a session they hear again.
- The removal confirmation was hidden behind the Share dialog; the people button's accessible name did not contain its visible text; one note failed colour contrast. All three were caught by the story tests, not by review.

Open after M3:

- **A run with real accounts and a deployed relay.** It needs: the relay deployed (Cloudflare account) or run on your home server, its address in `VITE_RELAY_URLS`, `VITE_GOOGLE_API_KEY` and `VITE_GOOGLE_APP_ID` for the file chooser, and a second Google account as collaborator.
- The file chooser's API key must also allow `https://docs.google.com/*` (Google's documentation); without it the chooser reports an invalid developer key, which is probably what was seen in Brave. Not changed in the console yet.
- "Open with" from Google Drive needs a real https address, the `drive.install` scope added to the consent screen, and the Drive UI integration settings. Whether it appears without a Marketplace listing while the app is in testing is unconfirmed.
- Presence is not signed. Someone who holds the room key, which every viewer does, could show up under an editor's presence id and be listed as an editor. They still cannot change the document.
- A project opened offline does not join its room until Drive answers.
- If each of two people can reach only a different relay, they do not see each other until one relay is reachable by both; Drive merging still applies.
- The saver cannot upload while it lacks the bytes of a binary file that another person just added; it uploads once they arrive.
- The relay reports "room full" and "too many connections from this address" as the same state.
- Healing after a throttled background tab is covered by core tests with simulated silence, not by a browser test.
- The "Open with" page does not check that the Google account Drive names is the one signed in; with another account it answers "not found" and names the account it tried.
- Real cost on Cloudflare's free plan is still the estimate from M0.
- German, French and Spanish strings added here are first drafts.

### Overleaf parity (M4 order)

Your target is everything Overleaf has. Your first three picks lead; the rest is my ordering by value per effort.

| Order | Feature | How it works without our servers |
|---|---|---|
| 1 | Full project history: browse, diff, restore, named versions. **Built 2026-11-30**, see "M4 results" | UI over the snapshots already recorded in the project file since M2 |
| 2 | Comments and track changes. **Built 2026-11-30**, see "M4 results" | Stored in the Yjs document as anchored ranges, so they sync and save like text |
| 3 | Zotero and Mendeley. **Zotero built 2026-11-30; Mendeley not built**, see "M4 results" | Zotero: user's API key, called from the browser. Mendeley: checked, see the research note |
| 4 | SyncTeX, stop-on-error, draft mode, word count. **Built 2026-11-30**, see "M4 results" | Engine already emits SyncTeX. Word count is a port of `texcount`'s rules |
| 5 | `\ref`/`\cite` autocomplete, spell check, symbol palette, Vim/Emacs keys. **Built 2026-11-30 except spell check**, see "M4 results"; spell check has its own plan (`2026-11-30-m4f-spell-check.md`) | Client-side, CodeMirror extensions. Spell check: Hunspell in WebAssembly with dictionaries as static files |
| 6 | Project dashboard: search, tags, archive, copy, templates gallery | Drive file metadata (`appProperties`); templates as static zips |
| 7 | Visual (rich text) editor | CodeMirror decorations over the same source, as Overleaf does |
| 8 | Chat | Messages in the Yjs document |
| 9 | GitHub sync. **Not built: dropped by your decision on 2026-11-30** | It would have needed a token pasted by each user, because GitHub's sign-in cannot finish in a page without a server. What was found is in `docs/superpowers/research/2026-11-30-github-sync.md` |

### M4 results

Built on branch `m4-parity`, one feature at a time, each with its own plan under `docs/superpowers/plans/`.

**Row 1, project history** (plan `2026-11-30-m4a-history.md`), built 2026-11-30. `pnpm selftest --full` passes all six layers with it: end-to-end 59 of 59, stories 894 of 894, corpus 24.

- What it does: a History view in the workspace lists the versions by day with their time, name and who recorded them; a selected version shows the files that changed against the version before it, the current state or any other version, with a diff in one or two columns; an editor names a version, restores a whole version or one file; a viewer browses and compares only.
- A restore is a new change that collaborators receive, and before it the session records the present as a version named "Before restore", which keeps its images, so a restore can itself be undone.
- A file renamed and edited shows as one "renamed" entry, because versions identify files by a stable id, not by path.
- Opening the list of 500 versions reads the content of none; selecting one reads that version and the one before it.
- An image replaced since an unnamed version cannot be brought back (M2 keeps old binary contents only for named versions): the restore leaves it as it is and lists it as skipped.
- The diff view's colours: every syntax colour reaches 4.5:1 on every diff background (worst 4.56 in light, 4.82 in dark), changed characters carry a bar underneath instead of a darker fill, and a test computes the contrast from the same constants.
- Open: a single collapsed stretch in the diff opens only with the mouse (the keyboard has "show all"); nothing marks which words changed inside a line beyond the bar; the name "Before restore" is stored in English and translated only when shown; history does not version comments.

**Row 2, comments and track changes** (plan `2026-11-30-m4b-review.md`), built 2026-11-30. `pnpm selftest --full` passes all six layers with it: end-to-end 69 of 69, stories 1,118 of 1,118, corpus 24.

- What it does: an editor comments on a selection, replies, edits and deletes their own messages, resolves and reopens a thread. With track changes on, a switch shared by the whole project, every edit is a suggestion that any editor accepts or rejects, one at a time or all in a file. A review panel beside the editor lists the open file's threads and suggestions in text order; the file tree counts them per file; a viewer sees everything and changes nothing.
- The file's text is always the real text. A pending insertion is in it and in the PDF; a pending deletion is out of it, shown struck through in the editor, with its removed text kept in the record. So compiling, exporting and history did not change, and the exported zip holds no review data.
- Rejecting a deletion brings back the very characters that were removed, not a copy, so a comment that was on them covers them again, on every collaborator's copy too.
- A word typed letter by letter is one suggestion; a sentence removed with Backspace is one deletion with the sentence in order. Text typed inside another person's pending insertion is that person's own suggestion.
- Undo of a tracked edit removes its suggestion and redo brings it back. An undo step never mixes edits made with tracking on and off. Accepting and rejecting are not undoable.
- The rules of tracked edits are pure functions with a randomized test: random edits by two authors, then every suggestion rejected in a random order must give back the original text. It found three faults in the first version of the rules.
- Found on the way and fixed for every user of the editor: a selection on the cursor's line was hidden by the line's own highlight; a file's marks were not drawn until the first edit after opening.
- Open: if two people reject the same deletion at the same moment and their copies hold it split differently, its text could appear twice (the ordinary case, the same record on both, is tested). Bringing removed characters back relies on Yjs internals that its public interface does not offer. Only editors comment: Drive's "commenter" role is a viewer here, because a comment changes the project file. History does not version comments or suggestions. A thread whose text was deleted stays, detached, with the quote of what it was on. The editor's selection colour gives 3.5:1 against some syntax colours in the light theme; it was so before and raising it would make the selection hard to see.

**Row 3, Zotero** (plan `2026-11-30-m4c-zotero.md`, research `docs/superpowers/research/2026-11-30-reference-managers.md`), built 2026-11-30 and tested together with row 4: see the figures there. Every test runs against a simulator of Zotero's API; a run against the real service needs a key of your own and has not been made.

- What it does: you paste a Zotero API key (a read-only one is enough, and the dialog says how to create it), choose your library or a group library, then a collection or the whole library, BibTeX or BibLaTeX, and a file name. The references become a `.bib` file in the project that stays linked to Zotero. A linked file is read-only in the editor, under a bar that says where it comes from and who refreshed it when. "Refresh" brings the changes in, or says that nothing changed.
- The key is this person's and this device's. The app sends it to `api.zotero.org` and nowhere else, never writes it into the project or into Drive, and keeps it past a reload only if "Remember on this device" is ticked. "Forget key" removes it; linked files stay as they are. Nothing is requested from Zotero before you connect.
- A collaborator sees the file as linked and reads it like any other file. To refresh it they connect a key of their own, and Zotero decides what that key may read.
- A fetch writes once: the file changes when everything has arrived, as one change that collaborators receive. A cancelled or failed fetch leaves the project as it was, with no file. 2,500 entries arrive in pages with a moving count.
- After a fetch the citation keys are checked, and three things are reported: a key used by more than one entry, keys that differ only in capital letters (BibTeX takes them for one), and keys that look made up by Zotero from author, title and year (such a key changes when its entry changes, which breaks the `\cite` that uses it).
- A collection deleted in Zotero: "Refresh" says so, and the file and its link stay.
- **Mendeley is not built.** It could work with no server of ours, but only through a sign-in flow that the current security guidance advises against and that asks the user to sign in again every hour, and Mendeley's terms forbid products "that may compete with Mendeley" in broad words. On 2026-11-30 you decided not to build it.
- Open: a collection comes without its subcollections (the dialog says so; the whole library has everything). The bar names the account, not whether the library is personal or a group's. A "not found" does not say whether the library or the collection is gone. There is no command palette entry for the Zotero dialogs. The privacy page, when written, must mention the remembered key. If a Content Security Policy is added, it must allow `https://api.zotero.org`.

**Row 4, compile tools** (plan `2026-11-30-m4d-compile-tools.md`), built 2026-11-30. `pnpm selftest --full` with rows 3 and 4 passed five of its six layers (stories 1,710 of 1,710; corpus 24, the same documents passing and the same five failing as before the change of default below) and 80 of 82 end-to-end tests. After the two fixes listed below the end-to-end layer was run again whole, 82 of 82, and the stories again, 1,710 of 1,710.

- What it does: a double click on the PDF opens the source at the line that set that text, in whichever file it is (tested through `\input` three levels deep). "Show in PDF" on a source line scrolls the PDF to the right page and rings the text. When nothing matches, a short note says so and nothing moves. The Recompile control has two choices, "stop at the first error" and "draft", and the PDF pane says so while either is on. A word count dialog gives the words of the text, of headings, of captions and footnotes, the number of formulas, the words per file, and the `\input` files it could not find.
- **Changed default: a compile now goes on past errors** and shows the PDF it could make, with the errors listed, as Overleaf does. Before, the engine stopped at the first error and the last good PDF stayed; that is now the "stop at the first error" choice. The PDF pane tells the three cases apart: a fresh PDF, a fresh PDF made in spite of errors, and an older PDF kept because the compile made none. On 2026-11-30 you confirmed this default.
- The two choices belong to this device and this project. They survive a reload, are not written into the shared document, and do not change a collaborator's compile.
- Draft mode leaves the images out and keeps their boxes, through the graphics package's own draft switch, so the page breaks stay where they are. Measured with pdfLaTeX on a 16 MB image: 729 ms normal, 237 ms draft. A document that loads no graphics package compiles exactly as before.
- The jump in both directions is a parser of SyncTeX data in the domain, tested on data from the three engines made by this project's own engine. A source line that set nothing answers with the nearest of the next three lines that did, so a click on a `\section` or `\begin` line still lands. A compile result is shown before its SyncTeX data is read; the jump is available a moment later.
- The word count is a port of texcount 3.1.1's parser and rule tables, each rule with a test. Unlike texcount's default it follows `\input` and `\include`, each file once.
- Found on the way and fixed: an error for a missing package had no line, and now has the line TeX had reached, with the jump to it; in German at 1024 px the top bar clipped the main file's name by two pixels.
- Open: the word count could not be compared with the real `texcount`, because none is installed here, so "within 2%" is unmeasured. From the keyboard, "where does this come from" asks about the centre of the view only, not a chosen word. After edits made since the last compile, a jump maps lines against a copy of the text taken when that compile started: right for lines that were not touched, approximate inside text that was rewritten. SyncTeX data has no page height, so it is read from the PDF.

**Row 5, editor aids, without spell check** (plan `2026-11-30-m4e-editor-aids.md`), built 2026-11-30. `pnpm selftest --full` passes all six layers with it: end-to-end 88 of 88, stories 1,858 of 1,858, corpus 24.

- What it does: after `\ref{`, `\cite{`, `\includegraphics{`, `\input{` and their families the editor offers the project's labels, bibliography entries and files. A label comes with the heading, caption or equation it points at; a citation with its author, year and title; a file with the path the command wants. In a list such as `\cite{a,b}` each key is completed alone. A symbol palette below the editor holds 138 symbols in seven groups, found by name in the user's language or by command, inserted at the cursor, with the package a symbol needs said beside it. The editor has Vim and Emacs keys, a font size, line wrapping and "suggest while typing", in a settings dialog.
- The lists come from an index of the whole project that reads only the file that changed, after a pause of 300 ms, so a label a collaborator typed is offered without a compile. Measured: 200 files with 2,000 labels are scanned in 10 ms; with 5,000 bibliography entries the list opens 23 ms after the brace and filtering costs 0.2 ms a keystroke.
- The settings belong to the device. They are kept in the browser, apply to every open file at once, follow in another tab at once, and never reach the project, Drive or a collaborator.
- In Vim and Emacs modes, undo goes through the editor's own history, so it works with collaboration; a collaborator's typing does not disturb a command in progress or get into what Vim's `.` repeats; a read-only editor cannot be changed by any command. In Emacs mode on Linux and Windows three of the app's shortcuts mean what Emacs means inside the editor (`Ctrl+S`, `Ctrl+K`, `Ctrl+Shift+P`); the settings list them, and the commands stay in the palette.
- Found on the way and fixed, each with a test: `Ctrl+Enter` compiled but also put a blank line into the document (so since M1); a jump to a line made while a file opens was undone by the editor's own start-up; an editor in a hidden tab lost its place when the font size changed; `Ctrl+Shift+K` opened the command palette as well as deleting a line; inserting a symbol opened the completion list over it. The Emacs package loses all its keys when built with this project's bundler: they are bound again in our code, with the package's MIT notice.
- Open: Vim's own messages are in English, and its `:w` saves nothing (saving is automatic). Emacs `M-y` does nothing while collaborating. Vim's block cursor keeps the package's red. German search does not match "ss" to "ß". Some German and French strings are first drafts. The palette's row of groups is cut off at narrow widths.

**Your decisions of 2026-11-30** (asked as questions with options):

| Topic | Decision |
|---|---|
| Mendeley | Not built. Zotero only |
| A compile with an error | Goes on and shows the PDF it could make, as now. "Stop at the first error" stays a choice |
| GitHub sync (row 9) | Not built |
| Spell check | On by default |
| Tags, archived and trashed projects, and the personal dictionary | Kept on the device and, when the user gives one more Google permission (the app's own hidden settings folder in Drive, a non-sensitive scope), also in the user's Drive, so they follow the user to another computer. Without the permission they stay on the device |
| The Drive file picker | The API key gets `https://docs.google.com/*` as an allowed site. You asked me to make that change, and to add the new scope to the consent screen, in the Google Cloud console |
| Name | Written "Openleaf" |
| Speed (M5) | Before publishing, only what costs little: the app's code split so each page loads what it shows, and the recipe for an engine build of our own, written and not run. The preamble cache and the starter pack wait until after publishing |
| Source code | The app links to `https://github.com/storrealbac/openleaf` as its source (the licence asks for it). The repository itself stays unpublished for now: you publish it later, when the code is less green. Nothing is pushed until you say so |
| Licence texts | I may download the licence texts that no installed package ships, from each project's own repository, recording where each came from |
| The app's copyright line | "Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors" |
| Bun | Bun replaces pnpm for installing and for running the project's own scripts and local servers; the test tools (Playwright, Vitest) keep using Node underneath. Done after everything written so far is tested and green under pnpm, then the whole self-test is run again on Bun to compare |
| Where it is published | `https://openleaf.seba.zip`, a subdomain of a domain you already own, hosted in your Cloudflare account. First decision (morning): the domain's DNS stays at Porkbun with one CNAME record. **Changed the same afternoon: the domain's name servers move to Cloudflare**, because the TeX files could otherwise only be served through a Worker with a daily request limit (about 1,000 first visits a day on the free plan). With the zone at Cloudflare the TeX files get an address of their own with Cloudflare's cache. The move touches the whole domain, mail included, so it is done with you present, after every existing record has been copied and checked |
| When it is published | Only when everything is built (the visual editor and the chat included). The DNS record is created that same day, after the Cloudflare project exists and has the domain, so that the name never points at a project that is not yours |

Three Overleaf behaviors that cannot be copied one to one:

- Anonymous link editing. Every editor needs a Google account, because access is Drive sharing. Anonymous read-only viewing of a link-shared project is likely possible (public Drive files can be read with an API key); verify when built.
- Git bridge (a `git clone` URL per project). It needs a server that holds the repository. GitHub sync covers the use case.
- Dropbox sync. Out of scope; Drive is the storage.

## Steps only you can do

1. The name: on 2026-11-30 you chose the spelling "Openleaf". It is still close to "Overleaf", and a rename after the domain and Google verification costs a restart of both, so confirm it once more before step 2.
2. The domain: decided on 2026-11-30. The site will be `https://openleaf.seba.zip`, and the domain's name servers move from Porkbun to Cloudflare (see "Your decisions of 2026-11-30"). Nothing to buy. On the day of publishing: the zone is added in Cloudflare with every existing record copied and checked (mail first), you change the name servers at Porkbun, and the Google API key and the OAuth client get the new address, which I will ask you about.
3. Create the Cloudflare account and R2 bucket (may ask for a card even on the free tier).
4. Done on 2026-11-29: the Google Cloud project exists under the owner's own domain organization, with the Drive and Picker APIs on, a consent screen in External and Testing mode with the `drive.file` scope, two test users, a web OAuth client for `http://localhost:5173` and a restricted API key. Still to do there before launch: add the production origin to the OAuth client, a key restricted to the production origin, and brand verification.

## Self-test

Your requirement: the project can test itself, UI and everything, with no human in the loop. Agents, CI and contributors all use the same command.

`pnpm selftest` runs every layer below in order, prints one pass/fail table, and exits non-zero on any failure. Layers 1 to 6 need no Google account, no Cloudflare account and no network: self-test mode plugs fake adapters into the ports (`composition/selftest.ts`), and the engine files for tests are a pinned subset downloaded once and cached.

| Layer | What it proves | Tool | When |
|---|---|---|---|
| 1. Static | Types, the hexagon's import rules, no untranslated UI string, no missing key in es/de/fr | TypeScript, ESLint | every change |
| 2. Core | Domain rules and use cases, run against fake adapters | Vitest | every change |
| 3. Adapters | Each real adapter passes the same contract tests as its fake | Vitest in a real Chromium | every change |
| 4. Components | Every shadcn-based component and feature view renders in 4 languages, light and dark, passes accessibility checks, and matches its reference screenshot | Storybook stories run as tests | every change |
| 5. Whole app | The real UI in a headless browser with the real engine: create a project, type, read the text back from the PDF; zip round trip; two browsers collaborate through a local relay; a viewer cannot edit; token expiry and reconnect; offline merge; relay failover | Playwright | every change |
| 6. Corpus | Real Overleaf templates compile to the expected page count | Playwright | before merging to `main`, and nightly |
| 7. Live | The deployed site, real Drive with two test accounts, the real relay | Playwright, needs secrets | after each deploy |

How agents test the UI themselves:

- Layers 4 and 5 save a screenshot of every key screen. The implementing agent opens them and compares them with the intended layout before reporting.
- For exploratory checks, an agent drives the running self-test build with the Playwright browser tools: click, type, read the page, read the console.
- Done rule: a work package is done only when `pnpm selftest` passes and its output is attached, with screenshots for UI work. The organizer reruns it before merging.

In-app self-test page: the product has a `/selftest` route. One button checks the visitor's own browser: WebAssembly, storage, crypto, engine download and a hello-world compile with timings, the package server, a relay echo, and Google reachability. The result can be copied into a bug report. Layer 7 opens this page on the deployed site.

### Specific assertions

- M0: each spike ends with a short written result (numbers, pass/fail) in `spikes/<name>/RESULT.md`.
- M1 onward: Playwright runs the template corpus in headless Chromium and asserts a PDF with the expected page count and no fatal log errors.
- Storage: unit tests against a fake Drive, plus a manual two-account checklist. A simulated six months of edits checks project-file growth.
- Collaboration: Playwright with two browser contexts typing into one project; assert both converge, an unsigned update is dropped, and the relay wrote nothing to storage. Relay unit tests run in the Workers test runtime.
- Architecture: CI fails when `packages/` imports from `libs/` or `apps/`, or when one adapter in `libs/` imports another. Use cases are unit-tested with fake adapters, no browser needed.
- i18n: CI fails on any UI string that bypasses the i18n layer and on missing keys in Spanish, German or French.

## How the work is run

Your instructions: use multiple agents, Fable organizes, Opus implements, and superpowers documents do not go in a branch.

- Organizer: the main session on Fable 5.2. It writes each milestone's implementation plan, splits it into work packages that share no files, briefs the agents, reviews every result, integrates, and reports to you.
- Implementers: Opus subagents (`model: "opus"`), one per work package, launched in parallel. Each works in its own git worktree, so parallel edits cannot collide.
- Done means self-tested: an agent reports a package only after `pnpm selftest` passes, with the output attached and screenshots for UI work.
- Changed on 2026-11-29, at your instruction: agents no longer run tests, because several agents running test suites at once overloaded your computer (14 GB of memory, load average 46). An agent writes its tests, traces them by hand, and runs only the type check and the linter. The organizer runs the suites, alone and one at a time, when no agent is working, and breaks rules on purpose to confirm that the new tests can fail. At most two agents work at once.
- Review: the organizer reads each diff and reruns the self-test before merging. Larger packages also get a separate Opus reviewer that sees the code, not the implementer's summary.
- Documents: this design and every per-milestone plan are committed directly on `main`, never in a feature branch.
- Code: each milestone has one branch (`m0-spikes`, `m1-local-editor`, ...). Agent worktrees branch off it and the organizer merges them back. Nothing is pushed until you ask.

Fan-out per milestone (final split is set in each milestone's plan):

| Milestone | Parallel Opus agents |
|---|---|
| M0 | 4, one per spike: engine benchmark, Drive sharing flow, relay, TeX Live hosting. Each builds up to the point where your credentials are needed and lists exactly what it needs from you |
| M1 | 1 agent scaffolds the monorepo, the ports, `libs/ui` and the self-test harness (`libs/testing`, Storybook, Playwright, the `selftest` command) first. Then 6 in parallel, one folder each: `packages/domain` + use cases, `libs/compiler-busytex`, `libs/editor`, `libs/pdf-viewer`, `libs/archive-zip` + `libs/storage-local`, `libs/i18n` with the four languages. Then 1 agent wires `apps/web` and the template-corpus CI |
| M2 | 3: `libs/storage-gdrive`, `libs/collab-yjs` with the project file format and history, project list UI in `apps/web` |
| M3 | 3: `packages/relay-core` + `apps/relay` + `apps/relay-node`, `libs/transport-relay` + `libs/crypto-web`, share/join UI in `apps/web` |
| M4 | 1 to 3 per feature, features in table order |

- Amended 2026-11-30, after the owner's computer ran out of memory and froze while a story test run and three agents' own tests ran together: on this machine at most one thing runs tests at any moment. Agents write code and tests without running them (their own package's type check and lint only), in as many parallel agents as the work allows, and the organizer runs every test alone, one suite at a time, when no agent is working, sending failures back to the agent that wrote the code. The story layer is run with a limited number of browsers.

## After approval

1. Commit this design to `docs/superpowers/specs/2026-11-29-openleaf-design.md` directly on `main`.
2. Organizer writes the M0 implementation plan and commits it on `main`.
3. Organizer launches the four M0 spike agents in parallel on branch `m0-spikes`.
4. Organizer reviews the results and brings you the numbers, a go/no-go per risk, and the list of steps only you can do.
5. Revisit this design with the spike numbers before starting M1.
