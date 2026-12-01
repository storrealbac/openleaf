# Openleaf: design and roadmap

Status: approved 2026-11-29. Updated the same day with the M0 spike results and the M1 results (see "M0 results" and "M1 results"). The name is written "Openleaf" (your decision of 2026-11-30; see "Steps only you can do"). On 2026-12-01 Storybook, its stories and the components layer of the self-test were removed (your decision; `2026-12-01-auto-deploy-design.md`): what this document says about them is history.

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
│  │  ├─ features/<slice>/     one use case with the port, fake, contract suite and tests only it
│  │  │                        uses (compile/, locate/, references/, review/, history/, project-index/, spelling/, chat/, project-list/, personal-sync/, drive-sync/, collab/)
│  │  ├─ shared/               what two or more slices use: ProjectStorePort, ProjectDocumentPort,
│  │  │                        RemoteProjectStorePort, AuthPort, CryptoPort, ArchivePort with their
│  │  │                        fakes and contract suites; the shared errors and ProjectRole;
│  │  │                        project-storage/, the owner of the stored formats (StoredProject, .texproj)
│  │  ├─ use-cases/            the session that orchestrates every slice (project-session.ts),
│  │  │                        createApp, and the integration tests that run through them
│  │  ├─ ports/                index.ts only: the public list of every port, re-exported from
│  │  │                        shared/ports/ and the slices' *-port.ts files
│  │  └─ testing/              the public fakes and contract suites (index.ts, fakes.ts), re-exported
│  │                           from the slices' testing/ folders, and inMemoryPorts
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
├─ package.json  bun.lock  bunfig.toml  turbo.json  tsconfig.base.json
└─ LICENSE (AGPL-3.0)  README.md
```

How the folders map to hexagonal architecture:

| Folder | Role | May import |
|---|---|---|
| `packages/` | Inside the hexagon: domain rules, use cases, ports | `application` imports `domain`. Nothing else |
| `libs/` | Outside the hexagon: one adapter per technology, plus the UI kit | `packages/`, and the shared `ui`, `i18n`, `config`. Never another adapter |
| `apps/` | Deployables: the UI calls use cases, `composition/` plugs adapters into ports | Anything |

Inside `application`, a slice imports its own files, `shared/` and `domain`, and another slice only through its `api.ts` and `*-port.ts` files; `shared/` imports no slice, neither imports the barrels or `use-cases/`, and shipped code imports no `testing/` folder (`openleaf/boundaries`, with its known exceptions listed in the rule).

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
| Monorepo tooling | Bun workspaces + Turborepo (pnpm until 2026-11-30, see "The move to Bun") | Bun installs the packages and launches every script; the test tools themselves run on Node. Turborepo caches builds and tests per package |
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

Ports live in `packages/application/src`: the ones two or more flows share in `shared/ports/`, the others beside their use case as `features/<slice>/*-port.ts`; `ports/index.ts` re-exports them all. Each has one adapter at first, except storage, which has two:

- `CompilerPort`: `run(tool, files, mainFile) -> { exitCode, log, outputs }`, one tool run that an abort signal can end. Adapter: BusyTeX.
- `ProjectStorePort`: `list`, `open`, `save(snapshot, baseRevision)`. Adapters: browser storage, Google Drive.
- `ProjectDocumentPort`: the live project (file tree, text, history snapshots, merge). Adapter: Yjs.
- `CollabTransportPort`: sync and presence over an encrypted, signed channel. Adapter: relay WebSocket.
- `AuthPort`, `SharingPort`, `CryptoPort`, `ArchivePort`: Google sign-in, Drive sharing, WebCrypto, zip.

A composition passes every port to `createApp` (`Ports` in `packages/application/src/index.ts`). One that leaves a port out, or a store without read marks, or a personal sync store without `update`, or a spell language that is not one, gets `MissingPortError` naming each, before anything is built or called; the core never puts an in-memory stand-in in its place. A page without Google Drive says so with `personalRemote: null` (the personal sync stays off). The self-test page and the tests pass `inMemoryPorts()` from `@core/application/fakes`.

### Compile pipeline

- One warm worker keeps the engine loaded and mirrors project files into its virtual file system. Only changed files are rewritten between compiles.
- Trigger: debounce after the last local or remote edit. If a compile is running, mark dirty and rerun when it ends.
- While a compile runs, the PDF pane shows each finished pass's PDF. It never goes back to an older PDF than one it showed: a compile whose later pass fails ends on its last shown pass. Jumps between source and PDF wait for the SyncTeX data the compile ends with, so they never use an older PDF's positions.
- Leaving a project never waits for its compile (changed 2026-12-01): `close()` ends the compile, saves the last edits, records the close version and makes the last Drive run at once, and nothing of the compile is shown or stored afterwards. Ending a compile frees the page's one engine, also from a TeX run that never ends (a loop such as `\def\a{\a}\a`): the run's worker is terminated, the runs waiting behind it go on, and the next run or warm-up starts a fresh worker from the browser's caches. So the next project in the tab compiles. A compile that only waits for the engine to load, or for its turn, stops waiting and leaves the engine as it is. There is no timeout on a run.
- Loading the engine has a limit on silence, not on time (2026-12-01): when a download of it (the manifest, the scripts, the engine, the core bundle, the index) is unfinished and no byte arrives for 60 s, the load fails as a failed download does, so the PDF pane shows the network notice with "Try again", and a retry loads from the start. Once everything is downloaded, a slow device may take any time to start the engine.
- A compile can be stopped in its own project too: while one runs, the top bar shows Stop beside the status, and the command palette offers it. The run ends as above; the PDF shown stays (a pass of the stopped compile included, with its positions for jumps), the status says the compile was stopped, and nothing compiles by itself until the next change or Recompile, not even for edits typed before the stop. A stopped compile is neither an error nor a finished compile: the problems listed and the download counts stay those of the last finished one.
- A latexmk-style loop in JS, owned by the app and not by the engine wrapper: run the engine, run BibTeX/Biber/makeindex only when their inputs changed, rerun until the aux files are stable. The loop reads the aux files back after each compile and passes them in again, so a normal edit is one pass. Measured: one pass takes 0.33 s for a 10-page article where the wrapper's default three passes take 1.2 s.
- Biber runs only when the `.bcf` file changed. One run costs 2.5 to 6 s.
- Package and font files: looked up through a static filename index (535 KB gzipped), fetched from our R2 tree. A lookup for a file that does not exist is answered from the index with no network request. Fetched files persist in the browser across sessions (Cache API or OPFS) and are registered with the engine again on load.
- Prefetch: the engine fetches one file at a time, so each project saves the list of TeX files it used, and the app fetches that list in parallel when the project opens. Measured at 50 ms network delay: 4.9 s down to 1.3 s.
- First visit: the engine is 10 MB compressed, but TeXlyre's `recommended` data bundle is 146 MB compressed. M1 builds a small core bundle (format files and configuration) and takes everything else from the static tree.
- Output: PDF to the viewer (keep scroll position, re-render changed pages only), log parsed into editor annotations, SyncTeX for jump between source and PDF.
- Speed work later: preamble format caching keyed by preamble hash, our own engine build.

### Storage in Google Drive

- A project is one zip-based file in the user's Drive: sources in normal Overleaf layout, plus a metadata folder holding the manifest (main file, engine, room id, room key, editors' public keys, format version) and the Yjs document.
- Every edit lands in IndexedDB first. Drive sync is a background queue, so an expired Google token never loses work. A request to Drive belongs to the account signed in when the operation it is part of began (a save reads the revision, then writes): after a sign-out, or a sign-in as another account, the rest of that operation is not sent, and it ends as "not signed in". A new token of the same account goes on with it.
- Save: check Drive's `headRevisionId` against the last one seen. If it moved, download, merge the Yjs states, save again. Drive v3 has no conditional write, so this check is ours. Files over 5 MB use the resumable upload method, which Drive requires above that size.
- History lives in the Yjs document: garbage collection off, automatic snapshots during editing, named versions as labeled snapshots, authors from the signed updates. Binary files record add, remove and replace; old binary contents are kept only for named versions. Drive revisions stay as a coarse backup only.
- Open risks, measured in M2: figure-heavy projects make every save re-upload the whole file (fallback: split text and assets into two files), and the Yjs document grows with history (fallback: squash history older than a chosen age).

### Collaboration

- Share: the owner adds people with Drive sharing (`permissions.create`) and sends the project link, which carries the Drive file id.
- Join: the collaborator opens the link and signs in. Google Picker opens showing only that file (Picker can filter by file id but cannot pre-select), the collaborator clicks it and then Select, once. The app then loads the project and reads the room id and key from it. The approval persists: after a reload and a new sign-in the file opens with no Picker. The page belongs to the newest account: an answer (the file, "not found", a failure) to an open that another account started is dropped, stores no copy, and the account signed in now starts its own. The Picker closes, and its request ends, as soon as the account that asked is no longer signed in (signed out here or in another tab, expired, or another account), also while its script still loads.
- Join, second path: the embedded Picker did not load in Brave with its default Shields (it asked to sign in again, then reported a developer-key error), and worked with Shields off. Browsers that block third-party cookies are likely to behave the same. So the Picker cannot be the only way in: the app also registers with Drive's "Open with", where the collaborator opens the file from Google Drive itself and no embedded Google page is involved. When the Picker cannot load, the app says so and points to that path. A Picker that has said `loaded` stays open for as long as the person takes; one that sent the page something else, but not `loaded` and no answer, is closed after 60 seconds. A Picker that has not said `loaded` 8 seconds after it opened counts as blocked, whatever blocks it: measured on the published site on 2026-11-30, a working Picker said it after 0.64 s, and in Brave with Shields on Google's frame showed its own sign-in page, sent the page nothing in 60 s, and its "Sign in" button opened a second window whose Select did nothing. The app then closes the Picker and shows an alert that names content blockers and third-party cookies in general, tells the person to close that second window, and has "Try again".
- Live sync: Yjs updates and cursors, AES-GCM encrypted with the room key, broadcast by the relay. Peers sync with each other through it; the relay never merges or stores. Sends are batched over a 200 to 250 ms window (or an adaptive one); shorter windows do not reduce message count at normal typing speed. Updates over 256 KiB are split into chunks, each signed.
- Late join: only one peer answers a newcomer's sync request, the elected Drive saver. With every peer answering, a 1 MB document cost the joiner 3.1 MB.
- Edit rights: each editor's browser creates a signing key pair and writes the public key into the project file in Drive. Peers drop any content update whose signature does not match a listed key, and learn new keys only by re-reading the file from Drive. Sync requests and cursor positions are accepted from anyone holding the room key, so viewers see live changes but cannot make any.
- Saving to Drive: one elected editor (lowest client id with a valid token) writes on debounce. Others stand by and take over if it leaves.
- Removing a collaborator: remove in Drive, delete their public key, rotate the room key.
- Relay protection: Cloudflare Turnstile on join, caps per IP, peers per room, message size and rate.
- Relay redundancy: the client keeps one socket per relay (Cloudflare and the home server) and sends local changes to all of them. Plain failover splits the room when the Worker refuses new connections but keeps old ones, which is what running out of the free request quota looks like. If no relay answers, the app drops to solo editing with Drive saves and says so.
- Heartbeat: a client that has heard nothing for a while pings the relay, which answers without waking the Durable Object. A frozen relay is otherwise never detected. Measured: 0.11 s to recover from a dead relay, 5 s from a frozen one on a visible page. Browsers delay the timers of a hidden page, so there a wait that ended late proves nothing and the client asks again: a frozen relay is found as soon as one wait runs on time, at the latest soon after the page is shown again.
- Refusal: a relay refuses a full room, or too many connections from one address, by accepting the socket and closing it at once with a code, because a browser cannot read the status of a refused upgrade. So the browser opens the socket before it closes it, and the client does not take that opening at its word: a new socket counts as open with the relay's first message, or after it stayed open for 50 ms, by when the close frame sent right behind the upgrade has arrived. A refused relay is shown as refused and tried again after a minute; on that retry only an answer to the heartbeat sent on opening counts. A relay that refuses therefore never shows as open and never sets off a resync. What it costs: the first frame on a good connection leaves at most 50 ms later, and a background tab whose timers run once a minute counts a connection it makes in a silent room as open only at the next minute. A close frame held back longer than 50 ms by a lost packet would still show the relay as open for that moment. The retry relies on the runtime of the Durable Object not answering the heartbeat on a socket the relay has closed, awake or evicted: the tests of `apps/relay` show that in the local Workers runtime and its source says the same, Cloudflare's documentation does not mention the case, and the deployed relay has not been asked.
- Foreign origin: a relay answers a page whose origin is not in its list with 403 at the upgrade, so such a page never gets a socket. A browser hides that status, so the client cannot tell it from a relay that is not there: it shows no relay and tries again on the normal delays (1, 2, 5, 15, then 30 s). That is accepted, because a wrong origin list is a deployment fault that no retry mends.
- Vanished sockets: a network that disappears without a close (a closed laptop, a change of Wi-Fi) leaves its socket at the relay, where it would hold a place under the caps. The Cloudflare relay looks for such sockets when someone joins, before it applies the caps: one that gave no sign of life for 5 minutes (no frame, no heartbeat answered, joined longer ago) is closed and not counted. Nothing wakes the Durable Object for it, and the 5 minutes are more than two heartbeats of a throttled background tab. A client that is in fact alive (a page its browser had frozen) takes the close as a lost connection and connects again. The Node relay pings every socket each 30 s and drops one that missed a ping; and when a cap is about to refuse someone it first pings the members of the room, waits up to 5 s for their answers with the newcomer's connection not yet open, drops the ones that gave none and applies the cap again, so a vanished socket never refuses a live person. When every member answers, the refusal comes after one round trip.

Refined while building M3 (plan `docs/superpowers/plans/2026-11-30-m3b-collaboration.md`):

- The access list is not live. The room id, the room key and the editors' public keys are in `.project/access.json` inside the project file, not in the live document. A change reaches other people only when they read the file from Drive, so after someone is removed the new room key never travels through the old room. From the moment it rotates, the editor who rotates applies nothing that the removed keys sign, also while the new list is on its way to Drive; when that write fails it trusts them again until the next try, and asks them for what it dropped. It stays in the old room until it knows that Drive holds the new list (from the write's answer, or from its next read when that answer was lost or the write was refused and merged with another), and then sends there `moved`, which carries only the new epoch: the others re-read Drive at once and follow, instead of waiting for their own check a minute later. When no relay is open at that moment the editor who rotates goes on in the new room at once, and for a minute says `moved` in the old one as soon as a relay of it opens, and again to whoever joins there. An owner that closes the project before that write's answer says `moved` as it leaves (with no relay open it waits a second for one); when the write reaches Drive only after that, the others learn it at their own check. Until that read ends, the others hold the updates that arrive in the old room, then apply the ones signed by keys still listed and drop the rest, so what the removed person writes after `moved` reaches no one who stays. The hold loses nothing of an editor who stays: when the read fails (2 s after it ended), does not answer (30 s after `moved`) or the held updates pass 4 MB, they are applied with the old list, as before; a session that closes first applies them too. A hold starts at most once a minute. Between the write to Drive and `moved`, and when `moved` does not arrive, the others still trust the old list.
- Saving is an optimisation, not a lock. One elected editor uploads and announces each save; the others record it without downloading. A changed access list (someone removed, a key added) never waits for that editor: whoever changed it uploads it, and tries again when the write fails. If two believe they are the saver, both upload and M2's revision check and merge resolve it.
- The room heals itself. Editors announce what they hold every 10 s; anyone who lacks part of it asks that editor. A late joiner asks once and one editor answers. A peer that fell silent (a throttled background tab) is greeted and resynced when it is heard again.
- A session joins the room only after it has read Drive in that session, so it starts from the last save and knows its role. The role is stored with the project, so a viewer cannot type even in the first second and an editor offline is still an editor.
- Binary files travel through the room unsigned: their name is their SHA-256 hash and the receiver checks it. That hash is the only test: bytes that match a hash the files use are kept whichever room they came through, also one the session has left since (after a removal, for example), because the same bytes would come from any other source (decided 2026-12-01). What is typed, the announcements and every other message go ahead of the chunks of a binary that wait in the sender's queue, so text never waits for an image; while both wait, one frame in five is a chunk. A session that still lacks one after asking one editor, then everyone, asks again on its own, 30 s later, then 1, 2 and 4 minutes, then every 5 minutes, and not while a copy is still arriving or being hashed; a quiet room, where no update comes to set off a new request, still heals. One copy is meant to be enough: a receiver does not ask for a binary whose bytes follow the update that names it (it gives them 1.5 s to start arriving, and longer while another binary is arriving), and it asks no one else while a copy of it is arriving or being hashed; a sender asked by a session whose copy is still in its queue, or left it less than a second ago, sends no second one. A copy cut by a lost connection, the sender's or the receiver's, is not waited for. No message says that a session has a binary, so a copy that is already queued is never withdrawn, and when everyone is asked each editor who has the binary sends it. A copy being received is kept while its chunks keep coming less than 2 minutes apart, so a background tab that sends a few chunks a minute still completes it.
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
- The token lived in memory only, so a page reload asked for a new sign-in. Changed on 2026-12-01, when you reported it ("hago F5 y se va"): the sign-in is kept in the browser's localStorage under `google-session`, and a reload starts signed in with no window and no request. Google documents no silent renewal and gives no refresh token, so the hour stays: 60 s before the token's end, the moment the app stops using it, the sign-in becomes "expired" everywhere at once (the account menu, the sync banner and the share link's page say the same), the app takes the token out of the storage and keeps only the account, a reload then starts as "expired", and the next sign-in is one click with no account chooser. Sign-out empties the storage, in every open tab of the browser; it also wins over an extra permission (the personal sync's) still being asked for in another tab, which is cancelled there and stores nothing. A sign-in window open in another tab is left to finish. A tab does not take over a session another tab stored; it keeps its own until a reload. The Privacy page said "never saved in the browser" in four languages; it now says what is kept, for how long, and that sign-out removes it. The cost: for up to an hour the token (limited to the files this app created or opened) can be read by whoever uses that browser profile or by a script injected into the page, which is why sign-out removes it and the content policy stays enforced. `sessionStorage` (this tab only) was the other choice; it would ask for a sign-in in every new tab.
- One project open in two tabs of this browser is supported (formal review, cx7): what one tab saves, the other merges before it saves. Two tabs that open the same Drive file at the same moment end in one project on the device, the one stored first (cx12): the check and the new record are one transaction.
- Two writers of one project in this browser (two tabs, or a tab and the dashboard's rename or "Save to Google Drive") each save the whole project. Until 2026-12-01 the later save replaced the earlier one: text typed in one tab, a rename or a Drive link disappeared from the device (formal review, project-record-two-writers). Now every save names the project's write counter as its writer last read or wrote it, and the browser's database compares and writes in one transaction. A writer that finds the project changed merges the stored copy in (text, images, access list, chat; of two Drive links, or a link and none, the one the person chose last, see below) and saves again, so the open tab also shows the other's text; a rename that finds it deleted fails and brings nothing back. A save at page hide cannot wait for that comparison: it writes at once and gets back what it replaced, which is merged and saved again while the page lives. Measured in Chromium on 2026-12-01: a page that goes while a checked save still waits for its read lost that save and the urgent one behind it, 15 times of 15, so the last edits were gone. Now the urgent save has nothing in front of it that waits for the page: it first aborts this tab's transactions on the project database that wait for a read, and they run again behind it; a checked save of the same session counts as saved by it, one of another writer in the tab finds the project changed and merges, and a page that goes while an autosave is at the database saves urgently though nothing was typed since. A transaction of another tab can still be in front of it. A project saved without a counter (before it existed, or by a tab of the older version kept open across the update) counts as saved at its time of saving: it opens and saves as usual, and a later save of the older tab is found and merged. The window left: a tab closed within a second of typing, in which another writer had saved since that tab last saved, overwrites that writer's last save if that writer is gone too. A tab that types after the project was deleted in another tab still brings it back with what it typed: decided on 2026-12-01 (formal review cx4), because nothing typed is lost. A "Save to Google Drive" does not bring it back: deleting a project forever while its file is being made (from the dashboard's row menu, for one) wins, the file just made goes to Drive's trash, and the message says the project was deleted meanwhile (VERDICT-after-b2). A delete that finds the project linked since it was listed takes that file to the trash as well, also when the link is stored in the last moment before the removal: the store says which link the record it removed had (project-list-actions cx2).
- "Save to Google Drive" makes one Drive file per project (formal review, drive-link-lifecycle and project-record-two-writers). Until 2026-12-01 a session closed while Drive created the file dropped the answer: the file stayed in Drive with no link on the device, the message still said the project was saved, and the next "Save to Google Drive" made a second file. A tab opened before another tab or the dashboard linked the project also made a second file, and the last run after close could link the project again to a file the user had just chosen to forget. Now a link first reads the stored project and takes a link it finds there instead of creating a file. Once the create request has left, a close does not drop the answer: the link is stored all the same; a close before that ends the link with an error, and nothing is created. When the device cannot store the link (its storage is full, for one), "Save to Google Drive" fails with a message, the file just made goes to Drive's trash and the session goes on as before the click, open or closed, unless an urgent save of the session (a hidden or closing page) stored the link meanwhile: then it is kept. The new link is compared and written in one step with the write counter; when another writer stored a link first, that one stays and the file just made goes to Drive's trash. The last run after close keeps a link that changed since it started, be it another file, none, or another revision of the same file that a session opened meanwhile has synced (if that one is older, the next sync pulls), and gives its access list to no other file. The stored project also holds when the person last chose where it is saved ("Save to Google Drive", "Save as a new file", "Keep on this device"; `linkChosenAt`, this device's clock, set when the choice is stored). When two sessions of one project name two Drive files, or a file and none, the last choice stays, whichever session saves last: a session that merges a later choice leaves its own file for the chosen one (with its access list), or becomes device-only, and stops syncing the old file. "Keep on this device" therefore counts for every open tab, and wins over a "Save as a new file" still being made in another tab, whose file goes to Drive's trash and which is told it failed. An older version of the app, in a tab kept open across an update, drops that time when it saves; the tabs of the new version keep their choice. Between two links with no such order the one stored first stays. A create whose answer is lost leaves no duplicate: the app first asks Drive for the new file's id (`files.generateIds`), creates the file with it and keeps the id for the next "Save to Google Drive" of that session; Drive answers 409 when the file was made after all, and the project takes that file: it reads it and merges before it writes, so nothing saved into it meanwhile is lost. What still leaves one unlinked file in Drive: a create whose answer is lost and that is not tried again in that session, a trash that fails, a browser closed between Drive's create and the stored link, and three sessions of one project in the same few milliseconds (one stores a link, a second writes it over as it is hidden and repairs it, and a third stores its own in between).
- Drive has no conditional write. The adapter reads the revision and then writes, so another device can slip a write into that window (one round trip plus the upload). The later writer overwrites it; the earlier device finds its revision stale at its next save, merges and uploads again. Nothing is lost while that device still syncs once more.
- The Drive simulator switch used by the end-to-end tests exists only in a build made with `VITE_E2E_HOOKS=1`, which `pnpm selftest` sets. A deployed build has no such switch.

Open after M2:

- Against real Google Drive, still to run: opening a project on a second device, a merge between two devices, a token that expires, and other browsers. Safari may block the first sign-in window, because Google's script is loaded inside the click; M3 adds a preload when the pointer reaches the button.
- An edit made less than 5 s before leaving the workspace reaches Drive only the next time the project is opened. Fixed in M3's core task, which finishes the upload after `close()`.
- A project renamed from the project list is renamed in Drive only when it is next opened. Same task.
- The project list reads every stored project, binary files included, to learn which are in Drive. M3 adds the link to the list entry.
- A create that fails with a server error after Drive stored the file can leave a duplicate. Pre-generated file ids would prevent it. Fixed on 2026-12-01 with those ids (above); the calls follow Google's documentation and the Drive simulator, and have not run against real Drive yet.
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
| 5 | `\ref`/`\cite` autocomplete, spell check, symbol palette, Vim/Emacs keys. **Built 2026-11-30**, see "M4 results" (spell check has its own plan, `2026-11-30-m4f-spell-check.md`, and its own record) | Client-side, CodeMirror extensions. Spell check: Hunspell in WebAssembly with dictionaries as static files |
| 6 | Project dashboard: search, tags, archive, copy, templates gallery. **Built 2026-11-30**, see "M4 results" | Tags, archive and trash are one person's own: kept in the browser and, when the user allows it, in a hidden settings file in their Drive (not in `appProperties`, which would have shown them to collaborators); templates as static zips |
| 7 | Visual (rich text) editor. **Built 2026-11-30**, see "M4 results" | CodeMirror decorations over the same source, as Overleaf does |
| 8 | Chat. **Built 2026-11-30**, see "M4 results" | Messages in a second Yjs document beside the project's, carried by the same room and saved in the same project file |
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
- Rejecting a deletion brings back the very characters that were removed, not a copy, so a comment that was on them covers them again, on every collaborator's copy too. When several people reject a deletion at the same moment, each with the part of it their copy had, every character is back once and in its order, on every copy, also when one of them closes or reloads the page before the copies meet (a randomized test with three copies, reloads and undo). Until 2026-12-01 characters could be lost for good in that case, or be there twice, in every published version.
- A word typed letter by letter is one suggestion; a sentence removed with Backspace is one deletion with the sentence in order. Text typed inside another person's pending insertion is that person's own suggestion.
- Undo of a tracked edit removes its suggestion and redo brings it back. An undo step never mixes edits made with tracking on and off. Accepting and rejecting are not undoable. So "Accept all", "Reject all" and deleting a thread act only on what their confirmation showed: when a collaborator's suggestion or reply arrives while it is open, confirming changes nothing and the dialog shows what is there now, with a line saying so.
- A suggestion is accepted or rejected as the reviewer's screen has it (formal review, tracked-changes cx2 to cx4). Until 2026-12-01, what its author was adding to it at that moment went with it: text typed in it or at its ends became accepted text that nobody had reviewed (or stayed as plain text after a rejection), and characters removed next to a deletion, or from the author's own insertion while it was accepted, were gone for good. Now what the reviewer had not seen becomes a new pending suggestion of the author, on every copy, and what the reviewer had seen never does. An insertion that someone else is typing inside of is accepted or rejected whole, and only what they type is pending (until then the part after their text stayed pending although it had been reviewed). The author's open editor makes it when it learns of the decision, from a short note that accepting and rejecting leave in the removed record (older versions ignore it). Not covered: the author closes or reloads the page before the decision reaches it, or the reviewer uses an older version; then the late text stays as plain text and the late removal stays, and the history has the text from before.
- Deleting a comment thread deletes it for everyone, with every reply in it, also one a collaborator sent at that moment that had not reached you yet: it disappears for them too and cannot be brought back (history does not version comments). The same for a message deleted in one window while it is edited in another. This is a decision (formal review, tracked-changes cx7, 2026-12-01): a deletion is deliberate, and a late reply does not undo it. (A reply that reaches you while the confirmation is open is the case above: confirming then changes nothing.)
- The rules of tracked edits are pure functions with a randomized test: random edits by two authors, then every suggestion rejected in a random order must give back the original text. It found three faults in the first version of the rules.
- Found on the way and fixed for every user of the editor: a selection on the cursor's line was hidden by the line's own highlight; a file's marks were not drawn until the first edit after opening.
- Open: a character that two people bring back at once, and that one of them removes again before the copies meet, is back in the text (it may stand beside its place), and that second removal stays listed until someone accepts or rejects it, which changes nothing. Bringing removed characters back relies on Yjs internals that its public interface does not offer. Only editors comment: Drive's "commenter" role is a viewer here, because a comment changes the project file. History does not version comments or suggestions. A thread whose text was deleted stays, detached, with the quote of what it was on. The editor's selection colour gives 3.5:1 against some syntax colours in the light theme; it was so before and raising it would make the selection hard to see.

**Row 3, Zotero** (plan `2026-11-30-m4c-zotero.md`, research `docs/superpowers/research/2026-11-30-reference-managers.md`), built 2026-11-30 and tested together with row 4: see the figures there. Every test runs against a simulator of Zotero's API; a run against the real service needs a key of your own and has not been made.

- What it does: you paste a Zotero API key (a read-only one is enough, and the dialog says how to create it), choose your library or a group library, then a collection or the whole library, BibTeX or BibLaTeX, and a file name. The references become a `.bib` file in the project that stays linked to Zotero. A linked file is read-only in the editor, under a bar that says where it comes from and who refreshed it when. "Refresh" brings the changes in, or says that nothing changed. A file you upload onto a linked one (after "replace?") takes its place as an ordinary file: it is unlinked, so a later "Refresh" never replaces what you uploaded (formal review, 2026-12-01; until then it kept the link). A merge from Drive is not an upload and keeps the link.
- The key is this person's and this device's. The app sends it to `api.zotero.org` and nowhere else, never writes it into the project or into Drive, and keeps it past a reload only if "Remember on this device" is ticked. "Forget key" removes it, also from every other open tab of the browser: each one drops its key and ends a restore, a wait to try again or a check of a pasted key still running there, which neither connects nor is stored (formal review, 2026-12-01; until then such a tab went on with the forgotten key). A check ended this way says that the key was forgotten, not that it was wrong. "Forget key" is offered whenever the device holds a key: with the key form too, when the key could not be checked at the page's start (Zotero out of reach) or when the browser refused to remove it. A removal the browser refuses says so, disconnects every tab all the same, and can be asked for again (until 2026-12-01 the button was gone with the account, and the key stayed). Linked files stay as they are. Nothing is requested from Zotero before you connect.
- A collaborator sees the file as linked and reads it like any other file. To refresh it they connect a key of their own, and Zotero decides what that key may read.
- A fetch writes once: the file changes when everything has arrived, as one change that collaborators receive. A cancelled or failed fetch leaves the project as it was, with no file. 2,500 entries arrive in pages with a moving count.
- Fetches that cross (formal review, references-refresh). Until 2026-12-01 a refresh that ended last wrote its export even when another person's refresh had meanwhile written a newer version of the library, so the file lost entries; and "New file from Zotero" onto a free name replaced a file a collaborator created or renamed to that name during the fetch, without asking. Now a refresh written over by someone else during its fetch writes only a newer library version than theirs, else it says nothing changed; and a new linked file is written only if the name is still free (or still holds the file you agreed to replace), else the dialog shows an error and the other file stays. A replace also stops, with the same error, when during its fetch the file was linked to another source, unlinked, removed or renamed away: it is no longer the file you confirmed, and what is there stays. It also stops, before anything is fetched, when that happened between the question "replace?" and your answer, or when the name you chose as free was taken by then. A replace that ends after someone else brought the same source (library, collection, format) to a newer version writes nothing older: the newer text stays, and the dialog says done with that file's entries. Losing the right to edit at any moment of a fetch cancels it, and nothing is written even if the right comes back before it ends; a fetch whose dialog or bar goes away is cancelled too.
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

**Row 5, spell check** (plan `2026-11-30-m4f-spell-check.md`, research `docs/superpowers/research/2026-11-30-spell-check.md`), built 2026-11-30. Tested together with the other rows built that day: see "How rows 5 to 8 were tested" below.

- What it does: in a `.tex` file the editor marks misspelled words of the running text with a wavy underline. On a marked word, the context menu, Shift+F10 or `Ctrl+.` opens a menu with up to 8 suggestions and "Add to my words"; `Ctrl+Alt+.` and `Ctrl+Alt+,` go to the next and the previous misspelling, and each is announced with its place ("Misspelling “teh”, 2 of 5"). The editor settings have the switch "Check spelling", the project's language (English US, English UK, Spanish, German, French), and "My words" with a way to remove each word. The command palette has the language, on and off, and "My words". A "Licenses" page shows the notice of the engine and of each dictionary.
- On by default (your decision of 2026-11-30). The switch belongs to this browser, for every project; the language belongs to the project and reaches every collaborator; an editor changes it, a viewer only sees it. "My words" belong to this browser, for every project and language, and also go to your Drive when you allow it (row 6).
- Nothing leaves the browser. Words are checked by Hunspell compiled to WebAssembly, in a worker on the device. The only requests are for the engine and the dictionary of the language in use, from our own site. Nothing is downloaded while the switch is off, and nothing before the first compile has started (or 3 s passed without one) and the browser is idle, so the first compile is never slowed. e2e 114 checks that with the switch off no file of the spell check is requested.
- What is checked: the running text, and the text arguments of commands (headings and their short form, captions, footnotes, `\emph`, `\textbf`, `\item[…]`, the second argument of `\href`, `\text{}` inside a formula). An unknown command's `{…}` arguments are read as text, as texcount and Overleaf read them. What is skipped: command and environment names, labels, citation keys, file paths, URLs, `\texttt`, `\foreignlanguage`, formulas, comments, verbatim and code, the preamble except the text arguments there (`\title`), and everything after `\end{document}`.
- A word is never checked in pieces: a word with a command or a brace inside it (`caf\'e`, `Stra{\ss}e`, `hy\-phen`) is skipped whole. Also skipped: words with a digit, one-letter words, words joined by `.`, `_` or `@` (file names, identifiers, addresses), and words over 100 characters.
- The reader of the text never throws and runs in linear time: 27 kinds of hostile input of about a megabyte each must finish under 500 ms in the test. One megabyte of ordinary prose (136,276 words) is read in 14 ms on this machine; the plan's budget was 50 ms.
- When words are checked: after a pause of 1 second in the edits, the user's or a collaborator's. The words of the whole file are found once per pause, when the browser is idle; only the words on the visible lines whose answer is not known yet are sent to the worker; scrolling sends the newly visible ones without reading the file again. A word being typed is not marked until the pause. A mark moves with the text and goes at once when its word is edited, so no answer is ever drawn on the wrong word.
- A word is right when the engine, "My words" or a built-in list of 42 LaTeX words (`LaTeX`, `BibTeX`, `TikZ`, `Overleaf`, `Openleaf`, …) says so. A learned or built-in word also passes with its first letter in capitals and with a possessive `'s` (`kubernetes` learned: `Kubernetes` passes, not the other way round).
- A suggestion chosen from the menu is a typed replacement: one undo step, and a tracked change while track changes is on (e2e 111). A read-only editor checks nothing.
- "My words": at most 10,000 words of at most 100 characters each, case kept (`Kubernetes` and `kubernetes` are two words), never in the project and never seen by a collaborator (e2e 112). Two tabs see each other's changes at once.
- If WebAssembly, the engine or a dictionary cannot be loaded, the editor works as before, with no marks, and one quiet note at the foot of the editor says so, with "Try again" and a way to hide it: never a dialog (e2e 115). A load shorter than 400 ms shows no note.
- The engine was chosen by measuring two packages in a worker in headless Chromium: `hunspell-wasm` 0.3.0 against `hunspell-asm` 4.0.2. `hunspell-wasm` won because its code runs unchanged in a module worker; `hunspell-asm` is a little smaller and faster but runs in a browser only through a bundler's conversion, carries its `.wasm` inside its JavaScript, and its Hunspell dates from January 2020. With `hunspell-wasm`: ready in 25 to 44 ms, 17.4 MB of memory, 220,000 (German) to 810,000 (Spanish) words checked a second, one suggestion in 1 to 46 ms. German compounds cost more: one suggestion for `Donaudampfschifffahrt` takes 100 ms. German passes the plan's test (`Lebenslauf`, `Muttersprache`, `Berufserfahrung` right; `Lebenslaauf` wrong, with `Lebenslauf` first among its suggestions).
- Bytes with Brotli: the engine 264 KB (its glue 16 KB more, inside the worker's chunk); the dictionaries, `.aff` and `.dic` together, 167 KB English (US and UK each), 196 KB Spanish, 269 KB German, 287 KB French. A first use downloads the engine once and one dictionary.
- Licences: Hunspell taken under LGPL-2.1-or-later; English (SCOWL) under its permissive notices; Spanish under GPL-3.0-or-later; German under GPL-3.0-only; French under MPL-2.0. Emscripten's runtime, musl and libc++, which are compiled into the engine, are listed too.
- Found on the way and fixed: the site answers a request for a file that a later deploy removed with the app's page and status 200, which would have reached Hunspell as a dictionary; every file is now checked before use and such a page makes spell check "unavailable". The French dictionary gave its suggestions with a typographic apostrophe; they now use the plain one that LaTeX source has. The engine's package ships no copyright line; it was taken from Hunspell's own repository.
- Open: the text inside `\iffalse … \fi` and other conditionals is checked as text; a `\begin{otherlanguage}` passage is checked in the project's language; user macros are known only through the tables. A project has one language. There is no grammar check. The Emscripten licence text was copied from another package's copy and not compared with Emscripten's own file.

**Row 6, project dashboard** (plan `2026-11-30-m4g-dashboard.md`, with its Task 6, personal data in the user's Drive; research `docs/superpowers/research/2026-11-30-dashboard.md`), built 2026-11-30. Tested together with the other rows built that day: see "How rows 5 to 8 were tested" below.

- What it does: one project list, with the projects of this browser and of your Drive together. A side list holds the five lists Overleaf has (all projects, your projects, shared with you, archived, trashed) with their counts, then your tags with "No tag". A search box finds any part of a name. The table shows name, owner and last change, sorted by any of the three in both directions, 20 rows at a time with "Show more". One project can be renamed, copied and downloaded. Several selected projects can be downloaded (one zip each), archived, trashed, restored and tagged at once; from the trash list they are deleted or left. "New project" opens a gallery of templates.
- Tags, archive and trash belong to one person. They never change a project, its Drive file or what a collaborator sees, and no request goes to Drive for them (e2e 121, 122). A tag has a name of 1 to 50 characters, unique without regard to case, and one of nine preset colours, as in Overleaf. At most 200 tags, 50 tags on one project, and 5,000 projects in each of the lists.
- Search ignores case and accents and folds the letters that Unicode does not take apart (`ß` finds `ss`, `æ` finds `ae`, `ø` finds `o`), so `tesis` finds "Tésis final" and "Hipótesis". Names sort as a person expects, numbers as numbers ("Chapter 2" before "Chapter 10"), the same on every machine (no locale is used). Names of projects and owners come from other people: shown as text only, cut to 200 characters.
- With 500 projects and 20 tags, each list is computed in under 0.7 ms and the counts in 0.14 ms (the test asserts under 50 ms).
- "Delete" is only offered from the trash list. For a project you own, its Drive file goes to Drive's trash (Drive keeps it 30 days) and then it leaves this browser; if Drive refuses or cannot be reached, nothing is removed. For someone else's project the action is "Leave": it leaves your list and this browser, and nothing is sent to Drive (e2e 123). A project deleted from Drive keeps its place in the trash list and its tags in your data, with nothing left to show: another computer of yours that still has a copy keeps it in its own trash (it never becomes active there by itself, and nothing there is deleted), and a file you take back out of Drive's trash comes back in the trash list. Delete and Leave act on what the row names now, on this device and in the newest listing: a project saved to Drive in another tab since the row was drawn is deleted with its Drive file, and a row that names nothing any more is refused, never "deleted" (formal review, project-list-actions cx3, cx4, cx6, cx7). Restored in another tab while it is being deleted or left, a project keeps its copy in this browser: the restore wins until that copy is removed (decided 2026-12-01, cx1); a file that Drive's trash took by then stays there, and the editor then offers to keep the project in this browser or to save it as a new file. Nothing here deletes a Drive file for good.
- "Make a copy" builds a new project in this browser from the files of the original as an export sees them (a pending tracked insertion is in the text, a pending deletion is not), with the main file, the engine, the spell check language and the links of Zotero files. History, comments, suggestions, sharing, the Drive link and the tags stay with the original, which is only read. A viewer may copy. The copy reaches Drive when you save it there.
- A project's name has 1 to 150 characters, Overleaf's limit.
- A project saved to Drive keeps its tags and flags: they move from the browser's key to the Drive key. One whose Drive file is gone keeps its tags and its place in the archive, not in the trash, through "Keep on this device" and "Save as a new file": they are copied to its new key, and the old one keeps its own for a computer that still has the project under it (decided 2026-12-01, project-list-actions cx9). When the owner is not known (a link stored before this row, read offline), a project you can edit counts as yours and one you can only read as someone else's, until the next listing names the owner.
- Templates: eleven, written for this project and dedicated to the public domain (CC0 1.0), each saying so in its first lines: article, thesis or report, IEEE conference paper, ACM conference paper, presentation (Beamer), formal letter (KOMA-Script), CV (moderncv), poster (tikzposter), homework, article with biblatex, article in Spanish. All compile with pdfLaTeX; the thesis is 12 pages, the presentation 8, the article and the Spanish article 2 each, the others 1. Each card has an image of the first page and what the template uses, in eight categories. The zips are made at build time, the same bytes for the same input, and every template is a corpus document, so the self-test proves that it compiles to its page count.
- **Your tags, archive, trash and personal words in your Drive** (your decision of 2026-11-30). One switch, "Keep my tags and my words in my Google Drive", on the dashboard and in the editor settings. It asks Google for one more permission, `drive.appdata`: a hidden folder in your Drive that only this app sees. Declined, or signed out: everything keeps working in this browser, and the switch says so (e2e 129b). While a Google window opened from the switch is open, the switch is disabled and says what it waits for, in whichever of the two places it is shown by then; a declined switch is disabled, too, while the sign-in window is open (that window was opened without asking for the permission). Answered in Google's window by another account than the one signed in: the signed-in account stays as it was, nothing is turned on, and the switch says that another account was chosen. Turning it off deletes nothing anywhere.
- The file there, `openleaf-personal.json`, holds tag names and colours, Drive file ids and words: no project name, no email. A project that exists only in one browser never goes into it. No request goes to that folder before the permission is given.
- The sync is a three-way merge against what the last sync wrote, so nothing either computer added is lost: a tag renamed on both sides takes Drive's name; a tag deleted on one side and changed on the other stays; two computers that each made a tag "Thesis" end with one. A randomized test makes random changes on two devices offline and syncs them in random order: both must end equal and lose nothing (e2e 129a, 129c).
- When it syncs: after sign-in, 2 s after a change, every 5 minutes to pick up another computer's changes, and 30 s after a failure; never two at once in one tab. Every tab of the browser reads the switch and the last sync's base from the browser's store before each step, not from its own copy: turned off (or declined) in one tab, from the moment the browser has stored that choice (normally a few milliseconds after the click) no other tab writes to Drive again or turns it back on (a sync of another tab that read the switch before that moment may still make its one write: decided 2026-12-01), and a word removed here is not put back by another tab's older base. A sync belongs to the account signed in when it started: a sign-out, or a sign-in as another account, stops it before it writes to Drive, and nothing of one account's base reaches another's file. Once its own write to Drive has succeeded, a sign-out or another tab's "off" no longer stops it: it still writes the browser's copy and saves the base for its account, so that a removal made later on another computer is not taken for an addition here; a sign-in as another account by then still stops it. Only the answer in Google's window (or a permission taken back while signed in) counts as declined: a request for the permission that a sign-out (in this tab or another), another sign-in or a later Google window ended decides nothing, and the switch is again what it was; a sign-out, an expired sign-in or a sign-in in progress during a sync leaves the switch on, a "no permission" that answers a request sent before the present sign-in, which has the permission, makes the sync run again instead, and a sync that was turned off (in this tab or another) stays off, even when a sign-in after it no longer carries the permission. Drive has no conditional write, so the file's revision is compared right before the upload, and a sync tries again from the read at most 5 times. Two computers that both create the file keep the oldest, the same on both. A file written by a newer version of the app is read for nothing and never overwritten. Before a sync writes what it merged into the browser, it stores that in its own record; a page closed or reloaded before the base is saved leaves it there, and the next page (or another open tab, at its next sync) ends that write and saves the base first, so that nothing the sync brought is taken for a change made here: neither an item written to this browser and then removed on another computer comes back, nor one not yet written is removed from Drive (not while another account is signed in).
- Found on the way and fixed: a project a person had left came back at the next Drive listing; it is now remembered as left, kept in the same personal data, until the person opens it again on purpose (share link, "Open with", the picker). The poster template broke a line before `[2]` in its references (TeX read it as a break with a length); four templates' page counts were corrected to what they compile to.
- Open: the sync has only run against the Drive simulator; no real account has turned it on yet (the consent screen lists the new scope since 2026-11-30, added at your request). Between the revision check and the upload there is a gap of a few milliseconds in which two computers of one person could overwrite each other; the project file has the same gap. A file that lost the race to be "the oldest" stays in the hidden folder unused; nothing there is ever deleted. Two narrow windows can still bring back an item removed on purpose: a tab closed after Drive took an item added here and before the browser stored it (while Drive answers, and some milliseconds more), followed by its removal on another computer before this browser syncs again; and two tabs of one browser syncing at the same moment while the person removes, within that second, an item the other tab has just brought. No template uses XeLaTeX or LuaLaTeX.

**Row 7, visual editor** (plan `2026-11-30-m4h-visual-editor.md`, research `docs/superpowers/research/2026-11-30-visual-editor.md`), built 2026-11-30. Tested together with the other rows built that day: see "How rows 5 to 8 were tested" below.

- What it does: a "Code | Visual" switch in the editor's tab bar. In visual mode the same LaTeX source is drawn: headings at seven levels (part to subparagraph), eight text styles (bold, italic, emphasis, underline, monospace, small capitals, superscript, subscript), citations, references, labels and footnotes as small chips with their key or text, `\href` and `\url`, `~` and `\\`, quiet labels on the begin and end lines of seven environments (figure, table, quote, center, abstract, verbatim, document), lists with their markers and numbers (itemize, enumerate, description, nested), formulas typeset by MathJax, the preamble folded into one line, the title block, figures with the project's image, and tables as a grid. Wherever the cursor or the selection is, that construct shows its source.
- A formatting toolbar above the text, in both modes: a text style select (normal text, section, subsection, subsubsection, paragraph) and 13 buttons in five groups (bold, italic; bulleted and numbered list, indent, outdent; inline and displayed formula; link, citation, cross-reference; insert figure, insert table). When the toolbar is narrow the least used fold into "More formatting". It is one tab stop with the arrow keys inside, and shows the state at the cursor. `Ctrl+B` and `Ctrl+I` (Cmd on macOS) make bold and italic.
- "Insert figure": choose an image of the project or upload one into a chosen folder, width 25 to 100% of the text width in steps of 5 (80% by default), placement (here, top, bottom, page of floats), caption and label. "Insert table": 1 to 20 rows and columns, a header row, borders none, all, or booktabs rules. Both insert on lines of their own, as one undo step. A caption is LaTeX as typed; only what would break the document is refused (unbalanced braces, a bare `%`, a final `\`). A label is refused with spaces, braces, a comma or special characters, or when the project already has it.
- The table grid: one click edits a cell; Tab goes to the next cell and, in the last one, adds a row; 14 actions in a flat toolbar (row above and below, column left and right, delete row and column, align left, centre and right, borders on and off, merge, split, edit the source), each disabled with its reason when it cannot apply. A table the grid cannot read with certainty stays source, with the reason said: a table inside it, `\multirow`, a column type it does not know, unbalanced braces or cells, verbatim, more than 100 columns or 1,000 rows, or a table that shares its line with other text. Every change goes through one function that reads the table again from the current text and checks the result; a cell text that would add a `&` or `\\` is not saved, and the cell says why.
- Pasting formatted text (from a word processor or a web page) arrives as LaTeX: bold, italic, underline, monospace, superscript and subscript, headings, lists, links, quotes, code and tables. A small control after the paste offers "Keep formatting" and "Paste as plain text"; `Ctrl+Alt+V` reaches it, and `Ctrl+Shift+V` pastes plain text directly. Images, media, scripts, form fields, embedded pages and MathML are left out, and the announcement says so. Inside a formula the text is pasted as math text.
- The mode belongs to this browser, applies to every open LaTeX file at once and survives a reload; it never reaches a collaborator. A viewer may use visual mode, sees everything drawn and has no toolbar (e2e 136). A file that is not LaTeX stays in code, and the switch says why.
- The rules: the text never changes, only how it is drawn. Switching modes, moving the cursor and drawing leave no edit in the history (e2e 130). A construct is drawn while no selection touches it; the cursor steps over hidden markup. While the mouse button is down nothing appears or hides, so a drag does not make the text jump. In a read-only editor everything is drawn.
- Anything the visual mode cannot draw with certainty stays source: an unknown command, a shape it does not expect, a formula MathJax rejects, an image inside a line of text, unusual `\includegraphics` options. It never guesses.
- A comment, a tracked insertion or deletion, an error mark or a line the app has just jumped to shows the source of the construct it lies on, in every editor, so none of them is ever hidden. Bold applied from the toolbar with track changes on is two tracked insertions, `\textbf{` and `}`, shown as source until accepted (e2e 134).
- Formatting commands insert or remove markup only, never words; they are refused where they would break the document (a range whose braces do not balance, that cuts a command, group, environment, formula or comment in two, or that crosses a paragraph break; bold across paragraphs is applied per paragraph).
- The preamble runs from `\documentclass` to the line before `\begin{document}`. It opens with a click, with Enter on its line, or when the cursor is put inside it; the arrow keys step over it and over other fully drawn lines, as in Overleaf. A list's `\begin` and `\end` lines are shown together while the cursor is on either. The title block is plain text made from `\title`, `\author` and `\date`; it is left as source whenever LaTeX's result is not certain (an option on `\title`, several `\author`, `\affil`, a second `\maketitle`).
- Figures: PNG and JPEG of the project are shown at the width the figure asks for, never wider than the text; a box of the right width holds the place while the image loads. Only the project's own files are used, as `blob:` URLs; the editor never fetches anything.
- Formulas: MathJax 4.1.3 is downloaded only when visual mode first draws a formula; in code mode not one MathJax file is requested (e2e 132). Its files are ours, in our own hashed chunks. The preamble's `\newcommand`, `\renewcommand`, `\def`, `\DeclareMathOperator` and `\newenvironment` are applied, and never leak from one project to another; a formula that defines something is typeset in a context of its own. Packages: base, ams, newcommand, mathtools, boldsymbol, configmacros; anything else (`\href`, colours, `\require`) makes the formula stay source with a quiet mark. A collaborator's edit inside a formula redraws it without moving this user's view or cursor (e2e 135).
- Bytes: output in CHTML, not SVG: 226 modules, 1,035,127 bytes raw before minifying; SVG would be 1,882,101 bytes and 12.4 MB of font data. CHTML then fetches on demand, per character range, one of 40 data files (964,491 bytes in all) and only the font faces a page uses (105 faces, 840 bytes to 94 KB each).
- Speed: on a generated chapter of 5,000 lines with 300 formulas, the test requires a cursor move under 16 ms (median), a mode switch under 1 s, and no slice of typesetting over 50 ms. Measured on this machine, with a stand-in renderer: the first drawing takes 9 ms, a cursor move 1.4 ms (median; 3.6 ms at most), a mode switch 8 to 99 ms. The selection's work is done only for the constructs the old or new selection touches, instead of rebuilding the document as Overleaf does.
- Adapted from Overleaf (AGPL-3.0, this project's licence) at commit `e039ad26c5bf5422eb57b89fc7e57c75055e631d` (2026-09-17), `services/web/frontend/js/features/source-editor/`: the node groups, the decoration walk, the selection rule, list markers, Enter in lists, the formula widget, the preamble and title widgets, figures, the paste handler and its menu, the table grid, the bold/italic toggle (its tests ported), headings and list commands, and two pure models (`tabular.ts`, `rich-paste.ts`). All were modified, and each file says so at its top; `libs/editor/src/visual/NOTICE.md` lists every file with what changed. MathJax and its font are Apache-2.0; the New Computer Modern glyphs are under the GUST Font License, whose text no package ships and was downloaded.
- Found on the way and fixed, in the first test run: a table's toolbar reached with Shift+Tab had every button disabled (the selection was dropped while the focus moved); pasting HTML with 200,000 unclosed tags froze the page for about 45 s inside the browser's own HTML parser (50,000: 3 s), so a clipboard that leaves more than 2,000 tags open is now pasted as its plain text, found in one pass over the string before parsing; the mark left by the plain-text paste key did not end on a key that a keymap takes; `\DeclareMathOperator*` lost its arguments when the preamble's definitions were collected for the formulas; Tab in a new, empty list item made the nested list but left the cursor after it, so the next words landed outside the list (found by the end-to-end test of lists).
- Settled in that run: the arrow keys step over the folded preamble and other fully drawn lines, as in Overleaf; a list's `\begin` and `\end` lines show together; a paste whose conversion equals its plain text is an ordinary paste and announces nothing.
- Open: theorems and colours are not drawn. A PDF or SVG image is a placeholder with its name; the plan wanted a PDF's first page drawn. `\graphicspath` is not followed. The table grid has no captions, booktabs switch, column widths, copy and paste of cells or table deletion; a column with a set width keeps its alignment in the source. The insert dialogs say when `graphicx` or `booktabs` is needed but do not add it to the preamble. The editor has underline and monospace commands, but the toolbar has no button for them. In Vim mode `Ctrl+B` and `Ctrl+I`, and in Emacs mode `Ctrl+B`, keep their own meaning on Linux and Windows; the toolbar and the palette still format. The time for 300 real formulas with MathJax was not measured ("not yet run"); the speed test uses a stand-in renderer. Formatted paste and the table grid are covered by unit tests and stories only, with no end-to-end spec. The plan put the symbol palette's toggle in the toolbar; it stays in the editor's tab bar, beside the mode switch.

**Row 8, chat** (plan `2026-11-30-m4i-chat.md`, research `docs/superpowers/research/2026-11-30-chat.md`), built 2026-11-30. Tested together with the other rows built that day: see "How rows 5 to 8 were tested" below.

- What it does: a "Chat" button in the top bar opens a pane beside the editor. While the pane is closed or the page is hidden, the button counts the unread messages (in its accessible name too) and the page's title starts with the count, "(1) " (e2e 143). Messages are grouped by day and by author (one group while the same person writes less than 5 minutes apart); the last 50 are shown, and "Show N earlier messages" adds 50 more. A message over 1,200 characters is cut, with "Show all". Enter sends, Shift+Enter breaks the line; the count of characters appears from 9,000 on. An author edits their own messages (marked "edited"); an edit counts as later than the one it replaces, whatever the clocks of the two devices say (formal review, 2026-12-01). Any editor deletes any message after a confirmation that says it goes for everyone. A viewer reads, with one line saying only editors write. The command palette shows and hides the chat.
- Links are made only for `https:` and `mailto:` and open in a new tab with no opener and no referrer. A formula between `$…$`, `\(…\)`, `\[…\]` or `$$…$$` on one line is typeset with the visual mode's MathJax, fetched on first need; "$5 and $6" stays text. A message is never HTML: markup, a `javascript:` link and `\href` in a formula come out as text (e2e 145).
- A project that is not shared has a chat too, kept with the project in this browser and in its file. Offline, a message is kept and sent when the connection is back; three editors, one of them offline, end with the same messages in the same order, none lost, none twice (e2e 141).
- Limits, checked where a message is written and again on every copy: 10,000 characters a message; 30 messages a minute and 300 an hour from one author; at most 5,000 messages and 2 MB kept, the oldest going first. The rate is counted by the messages' own times, not their arrival, so every copy hides the same ones. A message dated more than 5 minutes ahead of this device's clock is kept and shown when its time comes.
- The chat is a second Yjs document beside the project's, carried by the same room under the same signatures and saved in the same project file, as the part `.project/chat.bin`. A message must be signed by an editor in the access list, and the room refuses a chat change whose messages name an author other than its signer. So a message is written under the email the access list gives this device's key, whatever the account is at that moment (a sign-in window open, a sign-out in another tab, another account), and under the account's only when the key is not in the list; where neither gives one, the message is not posted, the box keeps its text and says to sign in (formal review, 2026-12-01; until then such a message, and every later one of that session, was refused by the others without a word). A viewer whose page is forced to send a message changes nothing on any page or in the file (e2e 142).
- Every copy computes the list shown from the same data with the same function, so copies that hold the same messages show the same list in the same order, whatever order they arrived in. Two versions of one message that disagree on author or time are a collision or a forgery, and the message is not shown at all.
- The chat is not content of the project: a chat-only change marks no file as changed, compiles nothing and makes no version; the chat is not in an export or in a copy (e2e 145). The saved form holds only the messages shown and the last 5,000 removed ids, so a deleted message is gone from the next saved file (e2e 144).
- What this browser has read is its own: a mark kept in a database of its own, never in the chat and never sent; it only moves forward, in the store and in each tab, so a tab that read less never takes back what another tab read, nor its own count. A message that arrives with the pane closed counts as unread also when it is dated before the mark (written offline, or under a clock behind another's), once, until the pane is shown; this is not kept past a reload, and such a message may count in one tab although another displayed it (formal review, 2026-12-01; until then it never counted). A page that is shown again reads the mark of the store again, so what another open tab read counts no more (until then it was read once, at open). One's own messages never count as unread.
- A chat written by a newer version of the app is kept byte for byte and written back unchanged; this version shows that it cannot read it and takes no messages.
- Size: 5,000 messages of 100 characters are 1.14 MB saved (229 bytes a message) and are read back in 48 ms; posting one sends 243 bytes, editing one 265, removing one 76.
- Found on the way and fixed: above 99 unread messages the button showed "99+" while its name for assistive technology gave the exact number, so the text on the button was not part of its name (the accessibility check refuses that); the name now says "more than 99". With the chat button in it, the top bar no longer fitted in German at 1024 px and pushed its last control out of the window; the project's name now gives way first.
- Open: no notification outside the page. Viewers never post (the plan leaves posting by named viewers for later). History does not version the chat. A version of the app from before this row would drop the chat part at its next save; no such version was ever published, and a later part that an older version must not lose will need the file's format number raised, which makes older versions refuse the file. Older messages come with a button, not by scrolling up as the plan said. The plan's figure "the pane opens in under 100 ms with 5,000 messages" is drawn in a story but not measured.

**Speed, the two cheap parts, and the preparation for publishing** (plan `2026-11-30-m5-speed.md`, "Scope decided by the owner"), written 2026-11-30. Tested together with the other rows built that day: see "How rows 5 to 8 were tested" below.

- What changes for a user: the public pages (landing, privacy, licences) load no editor code, no core and no engine. The editor loads the PDF viewer only when there is a PDF to show, and preloads it while a compile runs. Fourteen parts load the first time they are opened: the PDF viewer, history with its diff view, review panel, chat, share dialog, word count, the editor settings, "New file from Zotero", the command palette, the symbol palette, the formatting toolbar, the "Insert figure" and "Insert table" dialogs, and the template gallery. Pointing at or focusing the control that opens a part starts its download.
- A part that is still on its way shows a small "Loading…" note after 400 ms (nothing for a short wait), without taking the focus; a part that fails to arrive says so in its place, with "Try again" and "Close". React's own `lazy` was not used because a failed download could not be tried again without a reload.
- No bundler rule groups modules by hand, so no library can exist twice in two chunks.
- A size check in the self-test's static layer measures the compressed JavaScript and CSS each page needs from the last build, against budgets set a few percent above the first measured build. It fails if the PDF viewer is no longer split. Without a build it passes and says so. A new end-to-end spec, 150, checks that the landing page requests none of the editor's code.
- Measured on 2026-11-30, compressed with gzip: the landing page needs 238 KB of JavaScript and CSS, the projects page 504 KB, the editor 765 KB, the editor with a PDF 1,268 KB. The plan's targets were 200 KB for the landing page and 1.2 MB for the editor with a PDF: both are missed, by 38 KB and 68 KB. The landing page was 292 KB before the component kit was marked free of side effects for the bundler (it carried the whole kit, with the command palette's and the toasts' libraries); what is left is React with the router (109 KB), the translation library with the header's language menu (77 KB), the style sheet and the theme menu. In the editor's first load no file holds the diff view, PDF.js, the spell checker or MathJax, and Yjs is in exactly one file.
- Found on the way and fixed: the size check's own pattern for imports took minutes on a real minified file of a few megabytes (nested repetition); it now reads the code once and the check takes under a second.
- The engine build of our own: a recipe written in `infra/engine-build/` and never run (a container, a script and a workflow for a hosted machine, kept out of `.github/` so it never runs by accident). From upstream's own run: about 55 minutes on a 4-core, 16 GB machine, plus 14 minutes if Biber is rebuilt; about 60 GB of disk (estimate). The advice for you: build our own, but not yet. The preamble cache does not need it (the stock engine already dumps formats); the largest saving, the ICU data shipped twice and one engine per module, would bring a first pdfLaTeX visit from 25.4 MB to about 5 to 6 MB (estimate).
- The Licenses page shows every notice the shipped code asks for: the app (AGPL-3.0, with its copyright line and the link to its source), 112 npm packages, 25 other components (the TeX engine and the libraries compiled into it, TeX Live, the templates), the spell check's 9 entries, MathJax's 3 and the Emacs keys. Texts that differ only in their copyright lines are shown once. The texts are read at build time from the files themselves; nothing is fetched from another site.
- Publishing, written and not run: the site as Workers static assets at `openleaf.seba.zip`, the TeX files from R2 on a custom domain behind Cloudflare's cache, the relay on Durable Objects. With the zone at Cloudflare the site and the TeX files no longer count against the 100,000 Worker requests a day; what binds first is the relay, about 28 fully active room-hours a day. One TeX Live version in R2 is 3.36 GB; even if every request missed the cache, the free reads would cover about 105,000 first visits a month.
- `infra/release/checks.mjs` is the last check before an upload: it builds nothing and contacts nothing, and fails on a missing variable, a test hook in the build, a localhost address, a file over 25 MiB, more than 20,000 files, a missing notice text, notices made from an older lockfile, or a Licenses page without a source link.
- The Privacy page and the landing page were rewritten. Both still described the first milestone: "There is no account and no sign-in", "Your documents never leave your browser", and a list of features that stopped at compiling and zips. The Privacy page now says what the code does with Google sign-in and Drive, sharing and the relay (what it can and cannot see), comments, chat and history, Zotero, spell check, what the browser stores, and which other services are contacted and when; its writer traced every factual sentence to a file and line. The landing page names what the app does now in four groups and claims nothing about data that the Privacy page does not. Both, and the Licenses page, now fit a phone's width in the four languages (the header and a licence note's long address pushed them sideways), which an end-to-end test measures at 360 and 390 px.
- Bun: done the same evening, see "The move to Bun" below.
- Open, for you before publishing: read the Privacy page (it is a public statement: it names no operator and no contact address, and says nothing of Cloudflare's or Google's own logging); the German and French texts of both pages need a native reader.
- Open: the other three tasks of the plan (the performance layer, the preamble as a format, the starter pack for a first visit) wait until after publishing, by your decision. The Vim and Emacs packages are still in the editor's first load (the plan wanted them on demand: the editor library has to change first); the spell check settings and the personal sync setting are pulled into the editor's first load by one small import; the Zotero account dialog loads with any linked file; the projects and join pages still load Yjs and the zip library. Whether the history's diff view is really out of the editor's chunk must be checked on the first build. No notice text is missing since the evening of 2026-11-30, and `checks.mjs` passes its 12 checks without a build: pplib (compiled into LuaHBTeX and into XeTeX) is listed as GPL-2.0-or-later on the word of Debian's copyright file for texlive-bin, because neither its author's repository nor TeX Live's copy states a licence; xpdf (in pdfTeX) and libpaper (in xdvipdfmx), linked into the engine and absent from the first pass, were added with their texts from TeX Live's source. Not yet recorded: Perl's copyright holders, the licences of the Perl modules inside Biber, which Biber version the engine carries, and whether the list of libraries compiled into the engine matches its Makefile. Five questions for you remain in the publishing plan (the Content Security Policy on the first deployment, development origins on the production client, the registrar's parking wildcard, what the DNS inventory finds, the day of the name server change).

**How rows 5 to 8 were tested.** These rows and the speed work were written in parallel on 2026-11-30 by agents that ran no test (the machine had frozen under parallel test runs), then tested by one process, one suite at a time. With them `pnpm selftest --full` passes all six layers: stories 2,990 of 2,990, end-to-end 126 of 126, corpus 35 (the 11 templates added; the same five upstream documents fail as before). Not in one uninterrupted command: in the whole run the static, core and end-to-end layers passed, and three layers failed for reasons outside the product (a test's 5 s limit and the build's prerender step ran out of time while an install and an agent's checks ran beside the run; one German picture had changed with a text), and each passed when run again alone.

- First runs of code that had never run. Unit suites: green except the editor library, where 29 tests of the visual mode failed: 4 were defects of the editor (listed in row 7) and 25 were mistakes of tests written blind, such as a search for the letter "b" that found the one in `\begin`. Stories: 2 real failures in 2,990 (the chat button's name, and a story whose click had no place), and 21 pictures that changed as expected with the new toolbar and chat button. End-to-end: 15 of the 31 new tests failed, 7 of them because a relay started for a manual trial sat on the tests' port, 7 through mistakes of the tests, and 1 through a defect (Tab in an empty list item); in the whole layer then 3 of 125, one a defect (the top bar in German at 1024 px), one a test's timing, one a dropped connection to the Drive simulator that did not come back.
- Twice a browser test layer ran this 15 GB machine out of memory; the second time the system's out-of-memory killer ended the terminal and the session with it. The cause: the story layer has ten browser projects that all start at once, and `--maxWorkers` does not limit them. The self-test now runs the ten one after the other and limits Turborepo to two tasks at once (`SELFTEST_CONCURRENCY` raises it), with tests that hold both rules; the lowest free memory seen during a whole run since was 3.3 GB. Later, with the owner's browser holding 5.6 GB, two libraries' tests together (one of them the TeX engine's) still left only 1.4 GB, and a watchdog stopped the run before the system did: packages' tests now run one at a time by default (2.0 GB at the lowest).
- Open: a story's picture is taken of the page's first screen only, so on a page taller than the window (the landing page, the Privacy page) the rest is blank in the reference and is not compared. One story ("Drive error" on the projects page) once failed to settle for its picture in about 25 runs.

**The move to Bun** (plan `2026-11-30-bun-migration.md`), done 2026-11-30, after everything above was green under pnpm. `bun run selftest --full` passes all six layers in one run, with nothing replayed from Turborepo's cache: stories 2,990 of 2,990, end-to-end 126 of 126, corpus 35, the same counts as under pnpm.

- What changed: Bun 1.4.5 installs the packages (`bun.lock`, with the isolated layout, so each package still has its own `node_modules` of links as under pnpm) and launches every script (`bun run`, `bun x`). What did not: every tool still runs on Node 24 (TypeScript, ESLint, Vitest and its browser mode, Storybook's tests, Playwright, React Router and Vite, Turborepo, Wrangler), because Bun honours each tool's own `#!/usr/bin/env node` line, and the project's own scripts still start with `node`. `bunfig.toml` turns off Bun's reading of `.env` files, so a developer's local settings cannot leak into a test build.
- The move changed the tool and not one version: the lockfile was converted, not resolved again, and a script compared every package of the two lockfiles: 780 on each side, none only in one, no integrity hash different. The versions each workspace package gets for its direct dependencies were listed before and after: identical.
- The licence notices are generated from `bun.lock` now and came out the same: 107 packages, every field equal once the store's folder name is left out of the paths.
- Found on the way: Bun keeps two copies of Vitest where pnpm kept one (Storybook's package gets its own, because its peers differ). Each package runs its own Vitest in its own process, and every layer passes; the libraries that must be single in one page (`@codemirror/state`, Yjs, React) are single. The plan's own script for comparing lockfiles read a package's optional peers as packages; corrected before use.
- Open: the continuous-integration workflow and the self-host image are rewritten for Bun and have not run yet (nothing is pushed). pnpm's lockfile and workspace file are deleted; to go back, the commit before the merge of `bun-migration` still installs with pnpm. Bun 1.3.11 is kept on this computer as `~/.bun/bin/bun-1.3.11`.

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
| LuaTeX (evening of 2026-11-30) | **Kept: the app offers pdfLaTeX, XeLaTeX and LuaLaTeX.** For about an hour it did not. I told you that pplib, a library with no licence text published by its author, was compiled only into LuaHBTeX, and on that you chose "sin LuaTeX, creo que no es necesario". That statement of mine was wrong: XeTeX links pplib too, and has read PDF images with it since TeX Live 2021 (`texk/web2c/xetexdir/pdfimage.cpp`, `xetexdir/am/xetex.am`), so an engine without LuaTeX would still hold it. The licence question was settled another way: Debian's copyright file for its texlive-bin package records `libs/pplib/*` as GPL-2+, "Copyright (C) 2019-2023 Paweł Jackowski", and the Licenses page lists it so, saying where the statement comes from. Told this, you chose "Mantener los tres". The removal was reverted (it stays on the branch `worktree-agent-a2f0b58f778a4ae8c`), and the site is published with the engine build tested all day. The recipe for an own engine without LuaHBTeX (`infra/engine-build/`, on the branch `worktree-agent-ac6417d296aaa27f9`) was written and never run; it is not needed for publishing |
| The Privacy page | Published as rewritten on 2026-11-30 ("Sí, publícala así"). It names no operator and no contact |
| The DNS move, done 2026-11-30 | You asked me to make the change in your signed-in Porkbun session. The zone `seba.zip` is on Cloudflare (Free plan), active since 21:45 UTC, with the four Google Workspace mail records copied and compared answer for answer before the name servers were changed; Porkbun's parking page was not copied. To go back: Porkbun's "Use Our Default Nameservers" |
| Google Cloud console, done 2026-11-30 | With your yes for these two changes: `https://openleaf.seba.zip` is an authorized JavaScript origin of the OAuth client and an allowed site of the API key. The app stays in Testing: only listed test users can sign in |
| Bun's version | You asked me to upgrade it myself: 1.3.11 to 1.4.5 with `bun upgrade` (the old binary is kept as `~/.bun/bin/bun-1.3.11`) |

### Published, 2026-11-30

The site is live at `https://openleaf.seba.zip` since the evening of 2026-11-30, by your word that evening ("demosle", then "reintenta" and "listo" for R2). Everything runs in your Cloudflare account, on the Free plan.

| Part | Where | What it is |
|---|---|---|
| The site | `https://openleaf.seba.zip` | Worker `openleaf-web`, static files only (346 files, 23 MB) |
| The TeX files | `https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/` | R2 bucket `openleaf-texlive` (155,969 objects, 3.36 GB of the free 10 GB) on its custom domain, behind Cloudflare's cache |
| The relay | `wss://openleaf-relay.seba.zip` | Worker `openleaf-relay` with one Durable Object class; it accepts the site's origin only |

How the day went, in the order of `infra/release/README.md` part B:

- R2: I could not turn it on (the Cloudflare connection I use has no billing permission, and your browser was signed out of the dashboard); you turned it on yourself.
- The bucket, its CORS rule, the custom domain, the cache rule and Smart Tiered Cache: made through the Cloudflare API.
- The upload: rclone was not on the computer, so I wrote `infra/release/upload-r2.mjs` (Node only). It used an R2 key limited to that bucket, made for 24 hours in your dashboard; its secret went from the page to a file through the clipboard and never through this conversation. 153,176 objects in 19 minutes, none failed; the bucket was then compared with the folder object by object. The key was deleted afterwards and checked to be refused.
- The relay and the site: deployed with Wrangler. Cloudflare asked for a `workers.dev` subdomain first and made one by itself (`sebastian-torrealba.workers.dev`); neither Worker uses it.

What the first builds and the live site showed, each fixed the same evening:

| Found | Cause | Fix |
|---|---|---|
| Share, then "Save to Google Drive", ended in "Application Error" (you reported it from the live site) | During a project's first upload the sync state says "syncing" before the Drive file exists; the dialog took that for "in Drive" and asked who the file is shared with, and that call threw instead of rejecting | The session says whether its file exists (`isLinked`); the dialog shows "not in Drive", with the button busy, until it does; the call rejects. A core test, a unit test and e2e 151, which was seen to fail without the fix |
| `/projects`, `/p/<id>`, `/selftest`, `/join` and `/open` were redirected to `/__spa-fallback` | Cloudflare answers a rewrite to an `.html` file with a redirect to its address without `.html` (the plan had this as "not confirmed") | The rules name `/__spa-fallback`; the local server that stands in for the host in the tests now answers the same way |
| Cloudflare added its Web Analytics script to every page, against the Privacy page's "no analytics code" | A new zone has it on by itself, although the setting read "off" | Set off explicitly, with network error reports; plain `http://` now redirects to `https://`. The live check fails if the script comes back |
| The first production build carried `http://localhost:5190/` | It was the fallback of the TeX files' address | Only the development server has that address now, from the committed `apps/web/.env.development`; the code has no default. Since 2026-12-01 a build without `VITE_ASSETS_BASE_URL` or `VITE_RELAY_URLS` (empty means no collaboration) stops with a `ConfigError`, and a page that has an invalid value turns that service off instead of using another address (`apps/web/app/config.ts`) |
| 30 of 35 corpus documents failed in the last self-test run | My own doing: I wrote the production settings file while the run was going, and the corpus layer's build read the published address from it | The self-test's build states its own address. Run again alone: 35 of 35 |

Tested: the whole self-test on the tree with three engines and the new licence entries (static, core, adapters, components, the 126 end-to-end tests; the corpus layer on its second run, as said above), and `node infra/release/live-check.mjs` against the live site with the policy enforced: 32 of 32 (every public page in its language, the offer of source, `/selftest`, a new project compiled on pdfLaTeX, XeLaTeX and LuaLaTeX, the TeX files with their CORS and Brotli headers, no policy violation and no error in the console). After the last fixes the whole self-test ran once more in one piece on the published commit (`f88855c`): all six layers pass, with 127 end-to-end tests and 35 corpus documents. A first try of that run was stopped by the memory watchdog four minutes in (free memory under 2 GB), not by a test. On GitHub the same commit fails its check on one story, "Cursor In Bold", which clicks before the page has settled on the slower machine there; it passes here in every run.

Open after publishing:

- The checks that need your account, on the live site: sign in with Google, save to Drive and reload, share with a second account (it must be a test user while the app is in Testing), "Open with" from Drive, Zotero with your key. The policy is enforced now; it allows Google's sign-in and Picker addresses as `infra/release/headers.md` lists them, and only your own sign-in can prove it.
- The source link. The Licenses page and the footer point to `https://github.com/storrealbac/openleaf`, which is private: a visitor gets "not found". The AGPL's offer of source is not met until the repository is public; that is your decision.
- Mail for `seba.zip` after the name server move: the checks at 1, 6, 24 and 72 hours.
- The day after: the relay's and R2's usage against `infra/release/limits.md`.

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

`bun run selftest` (`pnpm selftest` until 2026-11-30) runs every layer below in order, prints one pass/fail table, and exits non-zero on any failure. Layers 1 to 6 need no Google account, no Cloudflare account and no network: self-test mode plugs fake adapters into the ports (`composition/selftest.ts`), and the engine files for tests are a pinned subset downloaded once and cached.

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
- Done rule: a work package is done only when `bun run selftest` passes and its output is attached, with screenshots for UI work. The organizer reruns it before merging.
- What runs at once (since 2026-11-30, after two runs out of memory on a 15 GB machine): the story layer runs its ten browser projects one after the other, Turborepo runs two type checks or one package's tests at a time, and `SELFTEST_CONCURRENCY` raises both on a larger machine. The self-test runs alone: an install or a type check beside it has failed layers for nothing.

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
- Done means self-tested: an agent reports a package only after `bun run selftest` passes, with the output attached and screenshots for UI work.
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
- Amended 2026-12-01, after a third run out of memory under fourteen agents that each ran a model checker beside the end-to-end tests: the rule in force is the one in `AGENTS.md` ("Rules for every agent"). One heavy command at a time on the whole machine, behind one lock: an agent runs single test files, its own package's type check and the lint through that lock; the suites (`bun run selftest`, `turbo run test`, Playwright) and the engine's tests are the organizer's, run when no agent is working. The organizer caps the session's memory at 5 GB and runs three or four agents at a time. Where the bullets above say that agents run no tests, or that an agent is done only after `bun run selftest` passes, this bullet replaces them.

## After approval

1. Commit this design to `docs/superpowers/specs/2026-11-29-openleaf-design.md` directly on `main`.
2. Organizer writes the M0 implementation plan and commits it on `main`.
3. Organizer launches the four M0 spike agents in parallel on branch `m0-spikes`.
4. Organizer reviews the results and brings you the numbers, a go/no-go per risk, and the list of steps only you can do.
5. Revisit this design with the spike numbers before starting M1.
