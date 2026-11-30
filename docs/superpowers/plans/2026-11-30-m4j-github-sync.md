# M4j GitHub Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Row 9 of the Overleaf parity list: link a project to a GitHub repository, then pull and push on request, with one commit per push and a safe answer to a conflict.

**Architecture:** GitHub's sign-in cannot finish in a browser without a server (its token endpoint sends no CORS headers), so each person pastes a fine-grained personal access token limited to one repository, as with Zotero's key: it stays on their device and is never in the project. The API itself answers any origin. A sync compares three things by content: the files at the last sync, the project now, and the branch now. That comparison is a pure function in the domain. A push is one commit made through GitHub's Git database calls and never forced; a pull is one change of the project, recorded as a version first. The link (repository, branch, last synced commit, and the files' fingerprints) is part of the project, so every editor sees it and syncs with a token of their own.

**Tech Stack:** as M4c. No new runtime dependency is expected (`fetch`, Web Crypto's SHA-1 for Git's blob ids).

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Overleaf parity", row 9). **Research:** `docs/superpowers/research/2026-11-30-github-sync.md`.

## Folder tree

```
packages/domain/src/
  git-sync.ts                    the three-way comparison and its plan                    (Task 1)
packages/application/src/
  ports/git-remote.ts            GitRemotePort: one person's access to repositories       (Task 1)
  use-cases/git-sync.ts          ProjectGit on the session: link, status, pull, push      (Task 1)
  testing/fake-git-remote.ts, contracts/git-remote.ts
libs/sync-github/                new adapter: GitHub's REST API, the token on the device  (Task 2)
  src/index.ts  src/http.ts  src/token-store.ts  test/
  testing/server.mjs             a simulator of the calls used, for tests                 (Task 2)
libs/collab-yjs/                 the link in the document                                 (Task 2)
apps/web/app/features/github/    the token dialog, link, status, pull and push            (Task 3)
tests/e2e/150- to 156-                                                                    (Task 3)
```

## Global Constraints

Everything in the "Global Constraints" of the M1, M2, M3b, M4a and M4c plans still holds (agents run the tests of the packages they own, single-run, one at a time; the organizer runs Storybook, Playwright and the corpus). In addition:

- The token is one person's, on one device. It is sent to `api.github.com` and nowhere else, never written into the project, a URL, a log or an error message, kept past a reload only if the user asks, and removed by "Forget token". Nothing is requested from GitHub before a token is given.
- A push never forces. If the branch moved, nothing is written and the user is told to pull first.
- A sync never loses work on either side without the user choosing it. When the same file changed on both sides, nothing is merged silently: the project's version goes to a new branch named with the date and time, the user is told, and the main branch is untouched (as Overleaf does).
- A pull is one change of the project that collaborators receive, made only by an editor, and the project's state before it is recorded as a version named "Before GitHub pull", so it can be undone.
- Only the project's own files are synced: nothing under `.project/`, no history, comments or chat. What cannot be synced (a file over 50 MB, a Git LFS pointer, a submodule, a symbolic link) is listed, left as it is on both sides, and never deleted.
- File names and contents from a repository are another person's: paths are checked as an import checks a zip's (no `..`, no absolute path, the same limits), and nothing from a repository is run.
- Every test runs against the simulator. No test and no agent calls GitHub.

## Review Focus

1. The first link to a repository that already has files, from a project that already has files. Expected: files only here are pushed, files only there are pulled, a file that differs is a conflict, and identical files cost nothing (Task 1, Step 1).
2. A push while a collaborator on another device pushes first. Expected: the second push writes nothing, says that the branch moved, and after a pull succeeds (Task 1, Step 3; Task 2).
3. A text file with Windows line ends or a byte order mark in the repository, edited here on one line. Expected: the push changes that line only; the line ends of the rest are as they were (Task 1, Step 1 and 3).
4. 300 changed files. Expected: one commit, the requests paced under GitHub's limit for creating content, progress shown, and Cancel leaves the branch untouched (Task 2).
5. A token that expired, one without write permission, one for another repository, and one waiting for an organization's approval. Expected: each is told apart and said in words, and none is kept (Task 2; Task 3).
6. An empty repository. Expected: the first push works (GitHub refuses its Git database calls on an empty repository) (Task 2).

## Contracts

`packages/domain/src/git-sync.ts`

```ts
export interface SyncedFile { blob: string; content: string }     // blob: Git's id of the bytes in the repository; content: this project's own fingerprint of the file at that sync
export type SyncBase = Readonly<Record<string, SyncedFile>>;       // by path, at the last sync. Empty for a first link
export interface SyncPlan {
  push: readonly { path: string; change: 'add' | 'modify' | 'delete' }[];      // changed here only
  pull: readonly { path: string; change: 'add' | 'modify' | 'delete' }[];      // changed there only
  conflicts: readonly { path: string; here: 'modify' | 'delete' | 'add'; there: 'modify' | 'delete' | 'add' }[];
  same: number;
}
export function planSync(base: SyncBase, here: Readonly<Record<string, string>>, there: Readonly<Record<string, string>>): SyncPlan;
//   here: path -> content fingerprint now;  there: path -> blob id now. A file new on both sides with the same bytes is "same" once its blob id is known.
export function gitBlobHeader(byteLength: number): Uint8Array;     // "blob <n>\0": the id is SHA-1 of this followed by the bytes
export function safeRepoPath(path: string): string | null;         // null: not a path this project accepts
export function conflictBranchName(at: Date): string;              // 'openleaf-2026-11-30-1542'
```

`packages/application/src/ports/git-remote.ts`

```ts
export class GitAuthError extends Error {}        // no token, a wrong or expired one
export class GitPermissionError extends Error {}  // the token cannot read or write this repository, or awaits approval
export class GitNotFoundError extends Error {}    // the repository or the branch
export class GitMovedError extends Error {}       // the branch is not where the push expected it
export class GitLimitError extends Error {}       // rate limit: retryAfterMs
export interface GitRepoRef { owner: string; repo: string; branch: string }
export interface GitTreeEntry { path: string; blob: string; size: number; kind: 'file' | 'unsupported' }   // unsupported: LFS pointer, submodule, symbolic link
export interface GitRemotePort {
  connect(token: string, opts: { remember: boolean }): Promise<{ login: string }>;
  restore(): Promise<{ login: string } | null>;
  forget(): Promise<void>;
  onAccount(listener: () => void): () => void;
  repository(ref: { owner: string; repo: string }): Promise<{ defaultBranch: string; canPush: boolean; empty: boolean; private: boolean }>;
  head(ref: GitRepoRef): Promise<{ commit: string } | null>;                        // null: an empty repository
  tree(ref: GitRepoRef, commit: string): Promise<readonly GitTreeEntry[]>;
  blob(ref: GitRepoRef, id: string, opts?: { signal?: AbortSignal }): Promise<Uint8Array>;
  commit(ref: GitRepoRef, change: {
    parent: string | null;                                                          // the commit the push is based on; null for an empty repository
    message: string;
    write: ReadonlyMap<string, Uint8Array>;  remove: readonly string[];
    branch?: string;                                                                // another branch to create from `parent` and write to (the conflict branch)
  }, opts?: { signal?: AbortSignal; onProgress?(p: { done: number; total: number }): void }): Promise<{ commit: string; blobs: ReadonlyMap<string, string> }>;   // GitMovedError if the branch is not at `parent`
}
```

`packages/application/src/index.ts`

```ts
export interface GitLink { owner: string; repo: string; branch: string; commit: string | null; files: SyncBase; syncedAt: number | null; syncedBy: string | null }
export interface ProjectGit {
  link(): GitLink | null;                                           // part of the project: every member sees it
  onChange(listener: () => void): () => void;
  connect(ref: GitRepoRef): Promise<void>;                          // editors. Checks the repository with this device's token; writes the link with an empty base
  disconnect(): void;                                               // editors. Removes the link; the repository is untouched
  status(opts?: { signal?: AbortSignal }): Promise<SyncPlan & { unsupported: readonly string[] }>;   // reads the branch; changes nothing
  pull(opts?: { signal?: AbortSignal; onProgress?(p: { done: number; total: number }): void }): Promise<{ pulled: number; conflicts: number }>;
  push(message: string, opts?: { signal?: AbortSignal; onProgress?(p: { done: number; total: number }): void }): Promise<{ commit: string; pushed: number } | { conflictBranch: string; conflicts: number }>;
}
// ProjectSession gains:   readonly git: ProjectGit
// App gains:              readonly git: GitRemotePort;   importFromGit(ref: GitRepoRef, name: string): Promise<string>   // a new project from a repository, linked
```

---

### Task 1: The rules and the session (one agent; `packages/` only)

- [ ] **Step 1:** `git-sync.ts` with a test per case of the three-way table (unchanged, changed here, changed there, changed on both to the same bytes, to different bytes, deleted on one side and changed on the other, added on both) and Review Focus 1 and 3. Text is pushed as the bytes it had in the repository except where the user changed it: decide how a file's line ends and byte order mark are remembered and say so. `safeRepoPath` with the import's rules.
- [ ] **Step 2:** `GitRemotePort`, `FakeGitRemote` (an in-memory repository with branches and a commit log, with failures and a moved branch that tests can set), and a contract suite.
- [ ] **Step 3:** `ProjectGit`: the link in the document; `status`; `pull` (the version recorded first; one change; conflicts left untouched and counted; the base updated only for what was applied); `push` (never past a conflict: the conflict branch instead; `GitMovedError` passed on with nothing written; the base updated in the same change as the result); a viewer refused; cancel leaves the project and the link as they were; `importFromGit`. Tests on the fakes, including Review Focus 2 with two sessions.
- [ ] **Step 4:** Tests, `tsc`, ESLint, `pnpm exec turbo run typecheck`. Commit.

### Task 2: The GitHub adapter (one agent, after Task 1)

- [ ] **Step 1:** Read GitHub's current reference for every call used (repository, ref, commit, tree with `recursive`, blob, create blob, create tree with `base_tree`, create commit, update ref without `force`, the contents call for an empty repository) and put the URLs beside the code. `libs/sync-github`: the port over `fetch`, with the token store (IndexedDB, a database of its own, as the Zotero key store), every error mapped (Review Focus 5), the rate limit headers honoured, blob creation paced (Review Focus 4), a truncated tree read in parts, Git's blob id computed with Web Crypto.
- [ ] **Step 2:** The simulator (`testing/server.mjs`, loopback only, a port of its own): repositories, branches, the calls above, tokens with different permissions, an empty repository, a branch that moves between two requests, a rate limit, and a log of requests that tests can read. The adapter passes the contract suite against it in a real browser. No request carries a token before `connect`, and none goes to another host (asserted).
- [ ] **Step 3:** `libs/collab-yjs`: the link in the document, with its contract cases.
- [ ] **Step 4:** Tests, `tsc`, ESLint. Commit.

### Task 3: The screens and end-to-end tests (one agent, after Task 2)

- [ ] **Step 1:** A GitHub dialog from the workspace's menu: the token (what it is for, the steps to create a fine-grained token for one repository with "Contents: Read and write", a link to GitHub's page, show and hide, remember on this device, forget); linking to `owner/repo` and a branch; the status as three lists (to push, to pull, in conflict) with the files that cannot be synced; "Pull" and "Push" with a commit message, progress and Cancel; the result in words, with a link to the commit or to the conflict branch. "New project from GitHub" in the project list. For a viewer: the link and its state, no actions. GitHub's mark is used unmodified and smaller than the app's own, as its guidelines ask.
- [ ] **Step 2:** Stories for every state, four languages, light and dark.
- [ ] **Step 3: End-to-end tests** (against the simulator):
  150. Nothing is requested before a token is given; a wrong token is refused; a good one shows the account; "Forget token" removes it and a reload sends none.
  151. A project is linked to an empty repository and pushed: one commit holds its files, text and image, byte for byte.
  152. A file changed in the repository is pulled into the project and the PDF shows it; "Before GitHub pull" is in the history and restores the earlier state.
  153. A file changed on both sides: nothing is merged, the project's version is on a new branch, the main branch is untouched, and the dialog says so.
  154. The branch moves between status and push: nothing is written, the user is told to pull, and after the pull the push succeeds.
  155. A second account in the project sees the link, cannot sync without a token of its own, and with one pushes its edit.
  156. A new project from a repository has its files and compiles; an LFS pointer in it is listed as not synced and stays in the repository after a push.
- [ ] **Step 4:** `tsc`, ESLint, translation check. Commit. The organizer runs the story and end-to-end layers.

### Task 4: Integrate and report (organizer)

- [ ] **Step 1:** Launch Task 1; then Task 2; then Task 3. As each reports: review (outside hosts and where the token goes first), rerun its tests, break a rule on purpose, merge into `m4-parity`.
- [ ] **Step 2:** The story and end-to-end layers, alone; reference screenshots; look at them. Record the feature in the design. A run against the real GitHub needs a token of the user's own, pasted by them.

### Later (not in this plan)

- Choosing per file between the two versions, and a three-way merge of text files.
- Sign-in without a pasted token: it needs one small function on a server that holds a client secret. The user's decision.
- GitHub Enterprise and other Git hosts.
