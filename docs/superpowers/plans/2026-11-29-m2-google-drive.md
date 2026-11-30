# M2 Google Drive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed-in user's projects live in their own Google Drive, one file per project: saved in the background, opened on another device, merged when two devices edited, with versions recorded inside the file. Nothing is stored on our side.

**Architecture:** Local-first. Every edit still lands in the browser's own store first (M1). A sync service in the core pushes the project file to a remote store and merges when the remote moved. Two new ports, `AuthPort` and `RemoteProjectStorePort`, have one adapter, `libs/storage-gdrive`, on Google Identity Services and the Drive v3 REST API. The document port gains versions and merge, implemented on Yjs. Task 1 writes the contracts and fakes; Tasks 2 to 4 run in parallel against them; Task 5 wires the app.

**Tech Stack:** as M1, plus Google Identity Services (token model, scope `drive.file` only) and Drive API v3 over `fetch`.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Storage in Google Drive", "M0 results"). Measured behaviour of Drive: `spikes/drive-share/RESULT.md`. Reference code, read it and do not import it: `spikes/drive-share/web/main.js`.

## Global Constraints

Everything in the M1 plan's "Global Constraints" still holds (`docs/superpowers/plans/2026-11-29-m1-local-editor.md`). In addition:

- The only Google scope is `https://www.googleapis.com/auth/drive.file`.
- A token lives in memory only. It is never written to storage, logs or error messages.
- The app works fully with no Google client id configured and with the user signed out: Drive features are then hidden or inert, and no request goes to Google.
- Sign-in windows open only from a real user gesture. Nothing opens one on a timer, on load or on focus.
- Losing the token, the network or the remote file never loses local work and never blocks editing or compiling.
- No test contacts Google. Adapter and end-to-end tests run against the Drive simulator this plan adds.
- Drive file: name `<project name>.texproj`, MIME type `application/vnd.texproj+zip`, `appProperties` `{ "kind": "texproj", "format": "1" }`. No product name in any of them.
- Timing constants: upload 5,000 ms after the last local save; remote check every 60,000 ms while a project is open; at most 3 merge rounds per sync; retry after a network failure at 5 s, 15 s, then every 60 s; an automatic version at most every 600,000 ms.
- Local ports: Drive simulator for end-to-end tests 5206. End-to-end port from `E2E_PORT` as before.

## Review Focus

1. Two devices edit the same paragraph while offline from each other. Expected: after both sync, both show the same text and both edits are in it (Task 4, Step 3; Task 5, e2e 33).
2. The token expires during a long session. Expected: editing and local saving continue, the status says to sign in, and the upload resumes after sign-in with nothing lost (Task 2, Step 4; Task 5, e2e 34).
3. The remote file was deleted, or the user lost access. Expected: a clear state, the project stays on this device, and it can be saved to Drive again as a new file (Task 2, Step 4; Task 5, e2e 38).
4. A project file over 5 MB. Expected: it uploads through the resumable method and downloads byte for byte (Task 3, Step 3; Task 5, e2e 36).
5. A zip in Drive that is not one of our project files, or one written by a newer format. Expected: refused with a specific error, never opened as an empty project (Task 2, Step 2).

## Contracts

Task 1 creates these verbatim. Every later task codes against them.

`packages/application/src/ports/auth.ts`

```ts
export interface Account { email: string; name: string | null }
export type AuthState =
  | { status: 'signed-out' }
  | { status: 'signing-in' }
  | { status: 'signed-in'; account: Account; expiresAt: number }
  | { status: 'expired'; account: Account };
export class AuthCancelledError extends Error {}
export interface AuthPort {
  getState(): AuthState;
  onState(listener: (s: AuthState) => void): () => void;
  /** Opens the provider's sign-in window. Call it only inside a user gesture. Rejects with AuthCancelledError when the user closes the window. */
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  /** A token valid for at least 60 more seconds, or null. Never opens a window. */
  token(): string | null;
}
```

`packages/application/src/ports/remote-store.ts`

```ts
export interface RemoteProjectMeta { remoteId: string; name: string; modifiedAt: number; revision: string; sizeBytes: number }
export class RemoteAuthError extends Error {}      // no valid token, or the provider rejected it
export class RemoteNetworkError extends Error {}
export class RemoteNotFoundError extends Error {}  // deleted, or access removed
export class RemoteQuotaError extends Error {}     // the user's storage is full, or still rate-limited after retries
export interface RemoteProjectStorePort {
  list(): Promise<RemoteProjectMeta[]>;            // newest first
  download(remoteId: string): Promise<{ meta: RemoteProjectMeta; bytes: Uint8Array }>;
  create(name: string, bytes: Uint8Array): Promise<RemoteProjectMeta>;
  /** Writes only if the remote revision still equals expectedRevision. Otherwise changes nothing and returns the current meta. */
  update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }>;
  rename(remoteId: string, name: string): Promise<RemoteProjectMeta>;
  trash(remoteId: string): Promise<void>;
}
```

`packages/application/src/ports/project-document.ts`, additions

```ts
export interface VersionInfo { id: string; at: number; label: string | null }
export type VersionFile = { kind: 'text'; text: string; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
export interface VersionContent { settings: ProjectSettings; files: ReadonlyMap<string, VersionFile> }
export class DifferentProjectError extends Error {}
// ProjectDocument gains:
//   listVersions(): readonly VersionInfo[];                  // oldest first
//   createVersion(at: number, label?: string): VersionInfo;  // records the current state. With no label and no change since the last version, returns that version
//   labelVersion(id: string, label: string | null): void;
//   readVersion(id: string): VersionContent;
//   restoreVersion(id: string): void;                        // makes files and settings equal to that version, as new changes
//   merge(state: Uint8Array): void;                          // merges another encoded state of the same project and fires onChange. Throws DifferentProjectError otherwise
//   referencedHashes(): ReadonlySet<string>;                 // binary hashes used by the current files or by any labelled version
```

`packages/application/src/ports/project-store.ts`, addition to `StoredProject`

```ts
  /** The Drive file this project is saved to, and what was last synced. Null for a project that only lives on this device. */
  remote: { remoteId: string; revision: string; syncedAt: number; syncedFingerprint: string } | null;
```

`packages/application/src/index.ts`, additions

```ts
// Ports gains:  auth: AuthPort; remote: RemoteProjectStorePort;
export type SyncState =
  | { status: 'local-only' }
  | { status: 'synced'; at: number }
  | { status: 'pending' }          // local changes not uploaded yet
  | { status: 'syncing' }
  | { status: 'needs-sign-in' }
  | { status: 'offline' }
  | { status: 'error'; reason: 'remote-full' | 'remote-gone' | 'other'; message: string };
export interface RemoteListing { remote: RemoteProjectMeta; localId: string | null }   // localId when the project is already on this device
// App gains:
//   readonly auth: AuthPort;
//   listRemoteProjects(): Promise<RemoteListing[]>;
//   openRemoteProject(remoteId: string): Promise<string>;   // downloads it, stores it linked, returns the local id
// ProjectSession gains:
//   getSyncState(): SyncState;
//   onSyncState(listener: (s: SyncState) => void): () => void;
//   linkToRemote(): Promise<void>;        // first upload: creates the remote file
//   unlinkFromRemote(): Promise<void>;    // keeps the local project, forgets the remote file
//   syncNow(): Promise<void>;
//   createVersion(label?: string): VersionInfo;
export class NotAProjectFileError extends Error {}
export class NewerFormatError extends Error {}
export interface ProjectFileContent { state: Uint8Array; blobs: ReadonlyMap<string, Uint8Array> }
export function encodeProjectFile(ports: Pick<Ports, 'archive' | 'documents'>, content: ProjectFileContent, savedAt: number): Promise<Uint8Array>;
export function decodeProjectFile(ports: Pick<Ports, 'archive' | 'documents'>, bytes: Uint8Array): Promise<ProjectFileContent>;
```

Project file, format 1. A zip holding:

- every current file at its own path, text in the file's encoding, so the file opens as an ordinary zip and uploads into Overleaf as it is;
- `.project/manifest.json`: `{ "format": 1, "name", "mainFile", "engine", "savedAt" }`;
- `.project/document.bin`: the document state. It is the authority; the plain files are a readable copy;
- `.project/blobs/<sha256>`: contents of binaries that only a labelled version still uses.

A zip without `.project/document.bin` is refused with `NotAProjectFileError`. A manifest whose `format` is above 1 is refused with `NewerFormatError`.

`packages/application/src/testing/` gains `FakeAuth` (sign in, expire and cancel on demand), `MemoryRemoteStore` (real revision semantics; can be told to fail with each of the four errors, and to change behind the caller's back), versions and merge in `MemoryProjectDocument`, and the suites `authContract` and `remoteProjectStoreContract`. `projectDocumentContract` and `projectStoreContract` gain cases for the additions. The in-memory document merges whole files (the later write of a file wins); merging inside one text is tested on the Yjs adapter only.

---

### Task 0: Branch (organizer)

- [ ] **Step 1:** Create `m2-google-drive` from `m1-local-editor` and merge `main` into it.

### Task 1: Contracts, fakes and suites (one agent, runs alone)

**Files:**
- Create: `packages/application/src/ports/auth.ts`, `ports/remote-store.ts`; update `ports/project-document.ts`, `ports/project-store.ts`, `ports/index.ts`, `src/index.ts`
- Update: `packages/application/src/testing/` (fakes and suites listed in "Contracts")
- Create: `libs/storage-gdrive/` (package `@lib/storage-gdrive`: `package.json`, `tsconfig.json`, browser-mode Vitest config, `src/index.ts` exporting stubs `createGoogleAuth` and `createDriveStore` that throw)
- Update, minimally, so the workspace still typechecks and every existing test passes: `libs/collab-yjs` and `libs/storage-local` (new members as stubs that throw "not implemented"; `remote` read and written as `null`), the session and `createApp` (new members as stubs), `apps/web` compositions (pass `FakeAuth` and `MemoryRemoteStore`)

- [ ] **Step 1:** Write the contract files verbatim, then the fakes, then the suites. Each fake passes its suites: `pnpm --filter @core/application test`.
- [ ] **Step 2:** Check that each new suite can fail: break the fake in one way per suite (for example an `update` that ignores `expectedRevision`), see the suite fail, restore it. List what you tried in the report.
- [ ] **Step 3:** Add the stubs named above. The existing adapter contract tests must keep passing; mark the new contract cases for `collab-yjs` and `storage-local` as expected failures (`test.fails`) with the task number that removes the mark.
- [ ] **Step 4:** Run: `pnpm selftest static core adapters components`. Expected: all PASS. Commit; final commit `feat(core): contracts for accounts, the remote store, versions and merge`.

### Task 2: Core: project file, sync, versions in the session

**Files:**
- Create: `packages/application/src/use-cases/project-file.ts`, `sync.ts`, tests beside each
- Update: `use-cases/project-session.ts`, `create-app.ts`, their tests

**Interfaces:** consumes the ports and fakes from Task 1. Produces working `encodeProjectFile`, `decodeProjectFile`, and every `App` and `ProjectSession` member added in "Contracts".

- [ ] **Step 1: Project file.** Tests: encode then decode gives the same document state and blobs; the zip holds each current file at its path with its exact bytes (a Latin-1 file included); a blob used only by a labelled version is under `.project/blobs/`; a blob no version or file uses is not in the zip.
- [ ] **Step 2: Refusals.** Tests: a plain zip gives `NotAProjectFileError`; `"format": 2` gives `NewerFormatError`; a corrupt `document.bin` gives `NotAProjectFileError`; none of them produces a project.
- [ ] **Step 3: Link and upload.** With the fakes and fake timers. Tests: `linkToRemote` creates one remote file named after the project and stores `remote` locally; a later edit uploads once, 5,000 ms after the local save; edits during an upload cause exactly one more; the state goes `pending`, `syncing`, `synced`; renaming the project renames the remote file.
- [ ] **Step 4: When things go wrong.** Tests: the remote moved (`update` returns `saved: false`): the session downloads, merges, saves locally, uploads again, and both sides' files are present; three such rounds in a row end in `error`; `RemoteAuthError` gives `needs-sign-in`, keeps the changes pending, and the upload resumes when `FakeAuth` signs in again; `RemoteNetworkError` gives `offline` and retries at 5 s, 15 s, 60 s; `RemoteNotFoundError` gives `error` with `remote-gone`, and `linkToRemote` then creates a new file; `RemoteQuotaError` gives `remote-full`; in every case local saving and compiling carry on, and `close()` leaves no timer running.
- [ ] **Step 5: Other devices.** Tests: `listRemoteProjects` marks the ones already on this device; `openRemoteProject` downloads, stores the project with `remote` set, and opening it again does not download twice; while a project is open, a remote change is picked up within 60,000 ms and by `syncNow`, and merged.
- [ ] **Step 6: Versions.** Tests: an automatic version is made at most every 600,000 ms and only when something changed; `close()` makes one when there are changes since the last; `createVersion('draft 1')` is labelled; saving keeps the blobs in `referencedHashes()` and drops the rest.
- [ ] **Step 7:** Run: `pnpm --filter @core/domain --filter @core/application test`. Commit.

### Task 3: Adapter `libs/storage-gdrive`

**Files:**
- Create: `libs/storage-gdrive/src/auth.ts`, `drive.ts`, `http.ts`; `libs/storage-gdrive/testing/simulator.ts` (the Drive rules, usable in a browser test and in Node), `testing/server.mjs` (the simulator as an HTTP server, port from argument), exported as `@lib/storage-gdrive/testing`; tests in `test/`

**Interfaces:** produces `createGoogleAuth(opts: { clientId: string; loadScript?: () => Promise<GoogleIdentity> }): AuthPort` and `createDriveStore(opts: { auth: AuthPort; baseUrl?: string }): RemoteProjectStorePort`. `baseUrl` defaults to Google's; tests and end-to-end runs point it at the simulator.

- [ ] **Step 1: Read first.** `spikes/drive-share/RESULT.md` and `web/main.js` show the calls that worked against real Drive. Confirm each call you use against Google's current docs and put the doc URL beside it.
- [ ] **Step 2: Simulator.** It implements, with Drive's real rules, only what the adapter uses: list by `appProperties`, metadata and content download, multipart create, media update, resumable create and update, rename, trash, `headRevisionId` changing on every content write, 401 for a missing or unknown token, 404 for an unknown or trashed id, 403 with Drive's quota reasons on demand. Test the simulator on its own.
- [ ] **Step 3: Store.** `remoteProjectStoreContract` against the adapter on the simulator, failing first. Extra tests: a file of 5 MB or less goes multipart and a larger one resumable (assert on the requests the simulator saw), and a 12 MB file round-trips byte for byte; `update` with a stale revision writes nothing; 401 gives `RemoteAuthError`; a network failure gives `RemoteNetworkError`; a rate-limit answer is retried with backoff and only then becomes `RemoteQuotaError`; the token never appears in a thrown message.
- [ ] **Step 4: Auth.** `authContract` against the adapter with a stand-in for Google's script. Tests: `signIn` requests exactly the `drive.file` scope; closing the window rejects with `AuthCancelledError`; the state becomes `expired` at `expiresAt` without any window opening; `token()` returns null inside the last 60 seconds; the script is not loaded until `signIn` is first called.
- [ ] **Step 5:** Run the package tests. Commit.

### Task 4: `libs/collab-yjs` versions and merge, `libs/storage-local` remote link

- [ ] **Step 1:** Remove the expected-failure marks from Task 1 and make the new `projectDocumentContract` and `projectStoreContract` cases pass.
- [ ] **Step 2: Versions on Yjs.** Garbage collection off; a version is a snapshot plus its settings and file list. Tests: `readVersion` returns the text as it was after later edits, renames and deletions; `restoreVersion` brings the text back as new changes that undo can revert and that another peer receives; a document saved by M1 (no versions, collection on) opens, and versions start from then; encoded size after 2,000 edits and 50 versions is recorded in the report.
- [ ] **Step 3: Merge.** Tests: two copies of one project edit the same paragraph apart, then merge both ways: identical text holding both edits; one renames a file while the other edits it: the edit is in the renamed file; merging the same state twice changes nothing; a state from another project throws `DifferentProjectError`; documents saved by M1 have no project key, so decide and test what `merge` does with them.
- [ ] **Step 4: Local store.** `remote` is saved and loaded; a project saved by M1 loads with `remote: null`, with no migration step.
- [ ] **Step 5:** Run both packages' tests. Commit.

### Task 5: Wire the app, end-to-end tests (one agent, after Tasks 2 to 4 are merged)

**Files:** `apps/web/` (compositions, an account control, Drive sections in the project list, sync status in the workspace), new keys in `libs/i18n/locales/` in four languages, `tests/e2e/30-` to `38-`, stories for every new state.

- [ ] **Step 1: Composition.** Production plugs in `createGoogleAuth` and `createDriveStore` when `VITE_GOOGLE_CLIENT_ID` is set, and inert stand-ins when it is not. The self-test composition uses `createDriveStore` pointed at the simulator server on port 5206, with `FakeAuth`, and exposes a test hook to sign in, expire the token and take the simulator down.
- [ ] **Step 2: Screens.** An account control (sign in, the account's address, sign out). On the project list: each project shows whether it is on this device only or in Drive; "Save to Google Drive" on a local project; a section listing Drive projects not yet on this device, each with Open. In the workspace: one status for saving and syncing, with the long explanations in a tooltip or banner (sign in to sync, offline, no longer in Drive with "save as a new file"); `syncNow` when the tab regains focus. Nothing of this shows when no client id is configured.
- [ ] **Step 3: End-to-end tests**, each failing first, with the real adapter against the simulator server:
  30. Sign in, save a project to Drive: the simulator holds one `.texproj` file; the status says it is saved to Drive.
  31. A second browser context with empty storage signs in, sees that project, opens it, and its PDF text matches.
  32. An edit in the first context reaches the second after it regains focus.
  33. Both contexts edit the same paragraph, then sync: both show the same text with both edits.
  34. The token expires: editing and local saving go on, the status asks to sign in, and after signing in the upload completes.
  35. The simulator goes down: the status says offline; when it returns the change is uploaded.
  36. A project with a 12 MB image saves to Drive and opens in the second context byte for byte.
  37. The file downloaded from the simulator, unzipped, holds the sources at their paths and imports as a plain zip.
  38. The remote file is trashed: the status says so, the project is still editable, and "save as a new file" works.
- [ ] **Step 4:** Run: `pnpm selftest --full`. Look at the screenshots of each new state in four languages, light and dark. Commit.

### Task 6: Integrate and report (organizer)

- [ ] **Step 1:** After Task 1: review, rerun the self-test, merge, launch Tasks 2 to 4 together.
- [ ] **Step 2:** As each reports: review, rerun its tests, merge. After the last: install, commit the lockfile, run the self-test.
- [ ] **Step 3:** Launch Task 5. When it reports: rerun `pnpm selftest --full`, look at the screenshots, merge.
- [ ] **Step 4:** Write the checklist for the one thing no test covers, a run against real Google Drive with the owner's account, and record M2 in the design.
