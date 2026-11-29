# M0 Risk Spikes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put measured numbers and a go/no-go verdict on the four technical risks in the design before any product code is written.

**Architecture:** Four independent throwaway spikes, one folder each under `spikes/`, sharing no code and no files. Each ends in a `RESULT.md` with numbers and a verdict. Tasks 1 to 4 run in parallel, one Opus agent per task, each in its own git worktree off branch `m0-spikes`. The organizer (main session) does Task 0 and Task 5.

**Tech Stack:** Node 24.14.1, pnpm 11.0.9, Playwright (headless Chromium, Firefox for smoke), TeXlyre's BusyTeX WASM build, Yjs, WebCrypto, Cloudflare Workers runtime run locally through `wrangler dev`, Google Identity Services + Drive API v3 + Picker.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` (sections "Risks, tested first", "Compile pipeline", "Storage in Google Drive", "Collaboration").

## Global Constraints

- Spike code is throwaway: no abstractions, no shared code between spikes, no monorepo scaffold (that is M1).
- Each spike is a standalone package: `spikes/<name>/package.json` with `"private": true`. Do not create or edit any file outside your own `spikes/<name>/` folder.
- Never commit downloads or build output. Fetched files go in `spikes/<name>/vendor/` or in the shared cache `~/.cache/texwasm-spikes/`. Write to `<file>.part`, then rename, because two agents may want the same file. No committed file over 1 MB.
- No deploys, no account creation, no purchases, no `git push`. Anything that needs the user's accounts, credentials or domain goes under "Steps only the user can do" in `RESULT.md`.
- No project name, user name or email in any request to an outside service (User-Agent, resource names, query strings).
- Community hosts (TeXlyre's endpoints, GitHub releases, CTAN mirrors): fetch each file once, one at a time, and cache it.
- Check every library and API against its current README or official docs before using it. Record the versions used. Where the design's assumption turns out wrong, say so in `RESULT.md`; do not bend the result to fit.
- Commit early and often on your worktree branch with the prefix `spike(<name>):`.
- Timebox: if one obstacle survives about ten attempts, write down what was tried and continue with what can still be measured.
- Machine: Linux x86_64, 14 GB RAM, 800 GB free disk. Browsers come from `pnpm exec playwright install chromium firefox`.

Every spike writes `spikes/<name>/RESULT.md` with exactly these headings:

```markdown
# Spike: <name>
**Verdict:** GO | NO-GO | BLOCKED (waiting on user)
## Question
## Method
## Numbers
## What surprised us
## Steps only the user can do
## How to rerun
```

## Review Focus

Conditions the design implies that a happy-path spike would miss. Each is pinned to a step below.

1. A student laptop is slower than this machine: rerun the compile benchmark at 4x CPU throttle (Task 1, Step 5).
2. A LaTeX error must not hang or poison the warm engine: compile a broken document, then a good one (Task 1, Step 5).
3. Not everyone uses Chromium: smoke-run the engine and the signing code in Firefox (Task 1, Step 5; Task 3, Step 5).
4. A collaborator who joins late must receive a large document through the relay: 1 MB late-join test (Task 3, Step 4).
5. Localhost hides network latency: report request counts and bytes for a cold compile, so real latency can be extrapolated (Task 1, Step 4; Task 4, Step 4).

---

### Task 0: Branch and ignore rules (organizer)

**Files:**
- Create: `.gitignore`

- [ ] **Step 1:** From `main`, create and switch to branch `m0-spikes`.
- [ ] **Step 2:** Create `.gitignore` with: `node_modules/`, `vendor/`, `dist/`, `.wrangler/`, `*.part`, `*.local.*`, `test-results/`, `playwright-report/`, `.DS_Store`.
- [ ] **Step 3:** Commit `chore: add gitignore for spikes`.

### Task 1: Spike `engine-bench` (risk 1)

**Question:** Is TeXlyre's BusyTeX build fast and small enough for auto-recompile on pdfLaTeX, XeLaTeX and LuaLaTeX, with Biber and CJK fonts, and does it run without cross-origin isolation headers?

**Files:**
- Create: `spikes/engine-bench/package.json`
- Create: `spikes/engine-bench/scripts/fetch-engine.mjs` (download engine assets into the shared cache, link into `vendor/`)
- Create: `spikes/engine-bench/server.mjs` (static server that sends no COOP/COEP headers; caching proxy for on-demand TeX files; appends every on-demand request to `results/ondemand.jsonl`)
- Create: `spikes/engine-bench/web/index.html`, `spikes/engine-bench/web/bench-page.js`
- Create: `spikes/engine-bench/projects/{article,beamer,thesis,cjk,broken}/`
- Create: `spikes/engine-bench/bench.mjs` (Playwright runner, writes `results/bench.json`)
- Create: `spikes/engine-bench/RESULT.md`

**Interfaces:** none shared with other tasks.

- [ ] **Step 1: Get the engine.** Read the READMEs of `TeXlyre/texlyre-busytex` and `TeXlyre/texlyre-busytex-build`. Write `fetch-engine.mjs` to download the engine `.wasm`, the smallest data bundle that covers the test projects, and the Biber assets. Record every asset's size, raw and Brotli-compressed, in `results/assets.json`.
- [ ] **Step 2: Write the test projects.** Self-written, or LPPL samples from CTAN with the source noted.
  - `article`: about 10 pages, `amsmath`, `graphicx` with one PNG, `hyperref`, BibTeX. Engine: pdfLaTeX.
  - `beamer`: 15 frames, one TikZ picture. Engine: pdfLaTeX.
  - `thesis`: `report` class, 5 chapter files via `\include`, at least 60 pages, table of contents, `biblatex` with Biber, a `.bib` entry whose author is `Zzyzx`. Engines: pdfLaTeX and LuaLaTeX.
  - `cjk`: XeLaTeX with a CJK font from TeX Live; body contains the string `你好世界`.
  - `broken`: `article` with an undefined control sequence on line 12.
- [ ] **Step 3: Build the page.** `bench-page.js` loads the engine in a Web Worker and exposes `window.bench.compile({ project, engine, edit })`, resolving to `{ ok, pages, log, pdfBytes, synctexBytes, ms }`. `edit: true` appends one character to a body paragraph before compiling. Keep the engine warm between calls if the wrapper allows it, and record whether it does.
- [ ] **Step 4: Write the runner.** `bench.mjs` runs each case in a fresh browser context for the cold number, then five warm repeats. It records per case: page count, cold time to first PDF, median warm recompile, median one-character-edit recompile, bytes transferred cold, count and bytes of on-demand file requests, peak memory, SyncTeX size, `crossOriginIsolated`. Cases: `article`/pdflatex, `beamer`/pdflatex, `thesis`/pdflatex, `thesis`/lualatex, `cjk`/xelatex.
- [ ] **Step 5: Add the edge runs.** (a) `article` and `thesis`/pdflatex again at 4x CPU throttle (CDP `Emulation.setCPUThrottlingRate`). (b) `broken`, then `article`, in the same warm worker: the first must return a diagnostic naming line 12 within 30 s, the second must succeed. (c) `article`/pdflatex once in Firefox.
- [ ] **Step 6: Run and verify.** Run: `pnpm bench`. Extract PDF text to check content: `thesis` text contains `Zzyzx`, `cjk` text contains `你好世界`.
- [ ] **Step 7: Write `RESULT.md`.** Include where the time goes inside one compile (engine start, format load, package loading, typesetting), as far as the log or timers show it. Commit.

**Verdict rule:** GO if, at 1x CPU, the one-character-edit recompile is at most 3,000 ms for `article` and 10,000 ms for `thesis`/pdflatex, cold first PDF for `article` is at most 20,000 ms (local server, download excluded), every case yields the expected content, and step 5(b) passes. Otherwise NO-GO, naming the bottleneck.

### Task 2: Spike `drive-share` (risk 2)

**Question:** Under the `drive.file` scope only, can collaborator B read and write a file that user A created with the app and shared, after approving it once in Google Picker?

This spike cannot finish without the user: it needs a Google Cloud OAuth client and two Google accounts. The agent builds the harness and the instructions; the verdict stays BLOCKED until the user runs the checklist.

**Files:**
- Create: `spikes/drive-share/package.json`
- Create: `spikes/drive-share/web/index.html`, `spikes/drive-share/web/main.js` (no build step, served at `http://localhost:5173`)
- Create: `spikes/drive-share/web/config.example.js` (committed), `config.local.js` (gitignored; holds `clientId`, `apiKey`, `projectNumber`)
- Create: `spikes/drive-share/SETUP.md` (Google Cloud Console steps, click by click)
- Create: `spikes/drive-share/CHECKLIST.md` (the two-account run, about 15 minutes)
- Create: `spikes/drive-share/smoke.mjs` (Playwright: page loads, no console errors, shows "config missing" when `config.local.js` is absent)
- Create: `spikes/drive-share/RESULT.md`

**Interfaces:** none shared with other tasks.

- [ ] **Step 1: Confirm the APIs.** From Google's official docs, confirm the current form of: the Identity Services token client, Drive v3 multipart upload and media update, `permissions.create`, `revisions.list` and `keepForever`, and the Picker option that pre-selects given file ids. Put each doc URL beside the call that uses it.
- [ ] **Step 2: Build the page.** One button per probe. Each appends `{ probe, status, body, at }` to an on-page log, and a "Copy results" button copies the log as JSON.
  1. Sign in with scope `https://www.googleapis.com/auth/drive.file`; log `expires_in`.
  2. Create a small binary file named `spike-<timestamp>.texproj`; log its id and `headRevisionId`.
  3. Share it with an email as `writer` (and, separately, as `reader`), notification email off.
  4. Open by id from `?file=<id>` before any Picker approval. Expected for B: not found.
  5. Open Picker pre-selected on that id; after approval, read metadata and content. Expected: 200.
  6. Write new content as B. Expected: 200 and a new `headRevisionId`.
  7. Reload, sign in again, read without Picker. Expected: still 200.
  8. As a `reader`, try to write. Expected: 403.
  9. Request a new token with an empty `prompt`; note whether a popup appears.
  10. With the file shared as "anyone with the link", read it with the API key and no sign-in.
  11. List revisions after three writes; set `keepForever` on one.
  12. Folder probe: A creates a folder with one file in it and shares the folder; B approves the folder in Picker and lists its children. Record whether B sees the file.
- [ ] **Step 3: Write `SETUP.md` and `CHECKLIST.md`.** The checklist names which account does which probe in which order, and ends with "paste the copied JSON into `results/account-a.json` and `results/account-b.json`".
- [ ] **Step 4: Run the smoke test.** Run: `pnpm smoke`. Expected: pass.
- [ ] **Step 5: Write `RESULT.md`** with verdict BLOCKED, the expected outcome of every probe, and what each unexpected outcome would change in the design. Commit.

**Verdict rule (applied by the organizer after the user's run):** GO if probes 4, 5, 6, 7 and 8 behave as expected.

### Task 3: Spike `relay` (risk 3)

**Question:** Can a relay that stores nothing carry end-to-end encrypted, signed Yjs sync between browsers, what does an hour of typing cost against the Durable Objects free plan, and does failover to a second relay work?

**Files:**
- Create: `spikes/relay/package.json`
- Create: `spikes/relay/worker/src/index.ts`, `spikes/relay/worker/wrangler.jsonc` (Worker + one Durable Object class using the WebSocket Hibernation API; no storage calls)
- Create: `spikes/relay/node-relay/server.mjs` (same wire behavior on Node)
- Create: `spikes/relay/client/index.html`, `spikes/relay/client/provider.js` (Yjs sync + awareness, AES-GCM encryption, Ed25519 signatures, send batching, relay URL list)
- Create: `spikes/relay/sim.mjs` (Playwright: N browser contexts typing)
- Create: `spikes/relay/RESULT.md`

**Interfaces:** none shared with other tasks.

- [ ] **Step 1: Confirm the platform facts.** From Cloudflare's docs, confirm the current free-plan Durable Objects limits, how incoming WebSocket messages are billed, the WebSocket message size limit, and when a hibernatable object stops accruing duration. Record the numbers and URLs.
- [ ] **Step 2: Build both relays.** Behavior: join room by URL path, broadcast each binary message to every other socket in the room, hold nothing after the last socket closes. Limits: 32 peers per room, 256 KiB per message, 50 messages per second per socket; over a limit, close that socket.
- [ ] **Step 3: Build the client.** Room key and signing keys come from the URL fragment for the spike. Every outgoing message is signed, then encrypted. A receiver drops anything that fails decryption, fails the signature, or is signed by a key not in its allowed list. Sends are batched over a configurable window.
- [ ] **Step 4: Write the simulation.** Each client types 5 characters per second at its own position and moves its cursor. Runs: 2 clients and 5 clients, 5 minutes each, three times, at batching windows 0, 50, 100, 200 and 500 ms. After each run assert all documents are identical. Record messages and bytes per client per minute, the gaps between messages, and added latency per window. Extra runs: a tampered message and a message from an unknown key are dropped; a late joiner receives a 1 MB document; with the Worker relay stopped mid-session, clients move to the Node relay and converge again; the same when the Worker relay answers every new connection with HTTP 429 (the over-cap case).
- [ ] **Step 5: Firefox check.** Run the 2-client simulation once in Firefox to confirm AES-GCM and Ed25519 work there.
- [ ] **Step 6: Project the cost.** From Step 1's rules and Step 4's counts, compute billable requests and awake seconds per active 5-typist room-hour for each batching window, and the room-hours per day the free plan then allows. State which limit binds.
- [ ] **Step 7: Write `RESULT.md`.** Under "Steps only the user can do", give the exact commands to deploy the Worker and read real usage, since local runs cannot measure billing. Commit.

**Verdict rule:** GO if every run converges, the tamper and unknown-key tests pass, failover reconverges within 10 s, the late joiner gets the 1 MB document, and some batching window with added latency at most 200 ms projects to at most 4,000 billable requests per active 5-typist room-hour.

### Task 4: Spike `texlive-hosting` (risk 4)

**Question:** Can the engine compile with every TeX file fetched from a plain static file tree plus a filename index, with no lookup server, and how big is that tree?

Timing of compiles is Task 1's job. This spike is about serving files.

**Files:**
- Create: `spikes/texlive-hosting/package.json`
- Create: `spikes/texlive-hosting/scripts/fetch-tree.mjs` (download the TeX Live tree matching the engine build into the shared cache, extract to `vendor/texmf-dist/`)
- Create: `spikes/texlive-hosting/scripts/prune.mjs` (remove what the engine never reads at compile time; print sizes before and after, by top-level folder)
- Create: `spikes/texlive-hosting/scripts/build-index.mjs` (lookup name to relative path, same resolution order as kpathsea's `ls-R`)
- Create: `spikes/texlive-hosting/web/` (page + worker wiring the engine's file lookups to index + static fetch)
- Create: `spikes/texlive-hosting/projects/{packages,fonts}/`
- Create: `spikes/texlive-hosting/run.mjs` (Playwright runner, writes `results/fetches.json`)
- Create: `spikes/texlive-hosting/scripts/upload-r2.example.sh` (not run: upload command, versioned prefix, cache and CORS settings)
- Create: `spikes/texlive-hosting/RESULT.md`

**Interfaces:** none shared with other tasks.

- [ ] **Step 1: Learn the lookup hook.** Read how `texlyre-busytex` asks for a file it does not have: the request shape, whether the call is synchronous, whether requests are sequential. Record it.
- [ ] **Step 2: Fetch and prune the tree.** Record total size and file count before and after pruning, and the size of each top-level folder.
- [ ] **Step 3: Build the index.** Record its size raw, gzip and Brotli. If it exceeds 5 MB compressed, split it (for example by file type) and record the split sizes.
- [ ] **Step 4: Compile from the static tree.** Serve `vendor/texmf-dist/` and the index with a static file server that has no lookup logic. Missing-file lookups must be answered from the index without a network request. Projects: `packages` (pdfLaTeX, uses `tikz`, `siunitx`, `booktabs`, `listings`) and `fonts` (XeLaTeX with an OpenType font taken from the tree). Record per cold compile: number of fetches, bytes, number of index-answered misses, and whether fetches ran one at a time.
- [ ] **Step 5: Try a prefetch.** Save the list of files the first compile used. On a second cold run, fetch that list in parallel before compiling. Record the change in fetch round trips.
- [ ] **Step 6: Price the hosting.** Look up R2's current free storage and per-GB rate. State whether the pruned tree fits free storage, and the monthly cost if not. Write `upload-r2.example.sh`.
- [ ] **Step 7: Write `RESULT.md`.** Commit.

**Verdict rule:** GO if both projects compile with zero server-side lookup logic, and the report gives the pruned size, the index size and the cold-compile fetch count. NO-GO if the engine cannot be pointed at a static tree without patching its WASM build; say what the patch would be.

### Task 5: Collect and decide (organizer)

**Files:**
- Create: `spikes/SUMMARY.md`
- Modify: `docs/superpowers/specs/2026-11-29-openleaf-design.md` (on `main`: replace estimates with measured numbers)

- [ ] **Step 1:** Read each `RESULT.md`, rerun each spike's main command, and compare the output with the reported numbers.
- [ ] **Step 2:** Merge the four worktree branches into `m0-spikes`.
- [ ] **Step 3:** Write `spikes/SUMMARY.md`: one row per risk (verdict, the two or three numbers that matter, design change if any), then one merged list of steps only the user can do, in order.
- [ ] **Step 4:** Report to the user. After their Drive run, apply Task 2's verdict rule.
- [ ] **Step 5:** On `main`, update the design with the measured numbers and any design change, and commit.
