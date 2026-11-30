# M4g Project Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Row 6 of the Overleaf parity list: a project list with search, the five lists Overleaf has (all, yours, shared with you, archived, trashed), tags, sorting, actions on several projects at once, "make a copy", and a templates gallery.

**Architecture:** What a person does to arrange their list (tags, archived, trashed) belongs to that person, not to the project: Drive has no per-user field that fits, so it is kept in a store of its own behind a port, on the device for now. The rules of the list (search, lists, tags, sort) are pure functions in the domain over one merged view of the device's projects and the Drive listing. A copy is a new project built from the files of the original, never a copy of its Drive file, so history, comments and sharing stay behind. Templates are our own small documents, kept in the repository as plain files, zipped at build time, and opened through the import that already exists.

**Tech Stack:** as M4e. No new runtime dependency is expected.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Overleaf parity", row 6). **Research:** `docs/superpowers/research/2026-11-30-dashboard.md`.

## Folder tree

```
packages/domain/src/
  project-list.ts               the list's rules: search, lists, tags, sort             (Task 1)
packages/application/src/
  ports/organization.ts         OrganizationPort: one person's tags, archived, trashed  (Task 1)
  use-cases/project-list.ts     App.projects: the merged list and its actions           (Task 1)
  use-cases/copy-project.ts     a project from another one's files                      (Task 1)
  testing/memory-organization.ts, organization-suite.ts
libs/storage-local/src/
  organization.ts               OrganizationPort in IndexedDB                           (Task 2)
libs/storage-gdrive/src/        owner in the listing; move to Drive's trash             (Task 2)
libs/storage-gdrive/testing/    the simulator learns both                               (Task 2)
apps/web/templates/             one folder per template: its files and template.json    (Task 3)
apps/web/scripts/               zips the templates and writes their list at build time  (Task 3)
tests/corpus/                   every template compiles                                 (Task 3)
apps/web/app/features/projects/ the dashboard                                           (Task 4)
apps/web/app/features/templates/ the gallery                                            (Task 4)
tests/e2e/120- to 128-                                                                  (Task 4)
```

## Global Constraints

Everything in the "Global Constraints" of the M1, M2, M3b, M4a, M4d and M4e plans still holds (agents run the tests of the packages they own, single-run, one at a time; the organizer runs Storybook, Playwright and the corpus). In addition:

- Tags, "archived" and "trashed" are one person's own. They never change a project, its Drive file or what a collaborator sees, and no request to Drive is made for them.
- The store is on the device, and it works with no new Google permission. On 2026-11-30 the user decided that it also follows them between computers: with one more permission (`drive.appdata`, a non-sensitive scope, asked for from a user's action the first time it is wanted) the same record is kept in the app's own hidden folder in the user's Drive and merged with the device's (Task 6). Declined, or signed out: the device's store alone, and the screen says so.
- Nothing here deletes a Drive file for good. "Delete" moves the file to Drive's trash, from which Drive itself removes it after 30 days, and only for a project this account owns. For someone else's project the action is "Leave": this device forgets it, and Drive is not touched.
- Names of projects, tags and owners come from other people: shown as plain text only, cut to a sane length.
- The list stays fast with 500 projects: one Drive listing per visit, search and sort in memory, and no project's content is read to draw the list.
- A template is ours to give: written for this project, dedicated to the public domain (CC0 1.0), so that a document started from it carries no obligation. It may use any class the engine has; it does not copy a class's own sample file.

## Review Focus

1. A project shared by someone else, opened on two devices. Expected: it is in "Shared with you" on both, with its owner's name; tagging or archiving it on one device changes nothing for the owner (Task 1; Task 4, e2e 121, 122).
2. A copy of a project with history, comments, a pending suggestion, a linked Zotero file and collaborators. Expected: the same files and the same PDF text; no versions but its first, no comments, no suggestions (the text is the real text, as in an export), sharing off, no tags; the Zotero link kept; the original untouched (Task 1, Step 3; e2e 124).
3. "Delete" by the owner against "Leave" by a collaborator. Expected: the simulator sees one "move to trash" for the owner and no request at all for the collaborator (Task 2; e2e 123).
4. 500 projects. Expected: the list draws in under 100 ms after the data is there, and typing in the search box never waits (Task 1, Step 1; Task 4, Step 1).
5. Search for `tesis` with a project named "Tésis final" and one named "Hipótesis". Expected: both, since search matches any part of the name without regard to case or accents (Task 1, Step 1).
6. Every template. Expected: it compiles with this project's engine to the page count its record states (Task 3).

## Contracts

`packages/domain/src/project-list.ts`

```ts
export interface ListedProject {
  key: string;                         // 'remote:<Drive file id>' when the project is in Drive, else 'local:<id>'. Tags and flags are kept by it
  localId: string | null;              // null: in Drive, not yet on this device
  remoteId: string | null;
  name: string;
  updatedAt: number;
  owner: { name: string; me: boolean } | null;   // null: only on this device, which makes it yours
  canEdit: boolean;
}
export interface Tag { id: string; name: string; color: string }     // name: 1 to 50 characters, unique without regard to case; color: one of TAG_COLORS
export const TAG_COLORS: readonly string[];
export interface Organization {
  tags: readonly Tag[];
  tagged: Readonly<Record<string, readonly string[]>>;   // project key -> tag ids
  archived: readonly string[];                           // project keys
  trashed: readonly string[];
}
export const EMPTY_ORGANIZATION: Organization;
export type ListFilter = { list: 'all' | 'owned' | 'shared' | 'archived' | 'trashed' } | { tag: string } | { tag: null };   // tag null: the projects with no tag
export type ListSort = { by: 'name' | 'owner' | 'updated'; descending: boolean };
export function visibleProjects(projects: readonly ListedProject[], organization: Organization, view: { filter: ListFilter; sort: ListSort; query: string }): ListedProject[];
export function counts(projects: readonly ListedProject[], organization: Organization): { all: number; owned: number; shared: number; archived: number; trashed: number; byTag: Readonly<Record<string, number>>; untagged: number };
// Pure edits, each returning a new Organization and never throwing on a key or id it does not know:
export function withTag(o: Organization, tag: { name: string; color: string }, newId: string): Organization;   // an existing name (any case) returns o unchanged
export function withTagChanged(o: Organization, id: string, patch: Partial<Pick<Tag, 'name' | 'color'>>): Organization;
export function withoutTag(o: Organization, id: string): Organization;
export function withProjectsTagged(o: Organization, keys: readonly string[], tagId: string, on: boolean): Organization;
export function withProjectsArchived(o: Organization, keys: readonly string[], on: boolean): Organization;   // archiving also takes out of trash
export function withProjectsTrashed(o: Organization, keys: readonly string[], on: boolean): Organization;    // trashing also takes out of the archive
export function withProjectForgotten(o: Organization, key: string): Organization;                            // after a delete or a leave
export function withKeyMoved(o: Organization, from: string, to: string): Organization;                       // a local project was saved to Drive
```

`packages/application/src/ports/organization.ts`

```ts
export interface OrganizationPort {                        // this person's arrangement, on this device
  load(): Promise<Organization>;                           // EMPTY_ORGANIZATION when none was saved; a record it cannot read loads as empty
  update(change: (current: Organization) => Organization): Promise<Organization>;   // read, change and write as one step, also against another tab
  onChange(listener: () => void): () => void;              // also for a change made in another tab
}
```

`packages/application/src/index.ts`

```ts
// RemoteProjectMeta gains:  owner: { name: string; me: boolean } | null     // null when Drive did not say
// RemoteStorePort gains:    trash(remoteId: string): Promise<void>          // to Drive's trash; RemoteGoneError if it is not there any more
// StoredProject.remote gains: owner (as above; a record saved before this loads with null)
export interface ProjectList {
  load(): Promise<{ projects: readonly ListedProject[]; organization: Organization; remote: 'ok' | 'signed-out' | 'offline' | 'error' }>;   // the device's projects merged with Drive's listing
  onChange(listener: () => void): () => void;
  organize(change: (current: Organization) => Organization): Promise<void>;
  rename(key: string, name: string): Promise<void>;
  copy(key: string, name: string): Promise<string>;         // the new project's local id
  deleteOrLeave(key: string): Promise<'deleted' | 'left'>;  // only for a project in the trash list. Owner or device-only: deleted (Drive's trash). Else: left
  exportZip(key: string): Promise<{ name: string; bytes: Uint8Array }>;
}
// App gains:   readonly projects: ProjectList;   createFromTemplate(name: string, zip: Uint8Array): Promise<string>
```

`apps/web/templates/<id>/template.json`

```ts
export interface TemplateRecord {
  id: string;                                   // the folder's name
  category: 'article' | 'report' | 'presentation' | 'letter' | 'cv' | 'poster' | 'assignment' | 'bibliography';
  engine: 'pdflatex' | 'xelatex' | 'lualatex';
  mainFile: string;
  pages: number;                                // what it compiles to; the corpus checks it
  uses: readonly string[];                      // the classes and main packages, shown on the card
}
// Names and descriptions are translation keys `templates:items.<id>.name` and `.description`, in four languages.
```

---

### Task 1: The rules and the use cases (one agent; `packages/` only)

- [ ] **Step 1:** `project-list.ts` with a test for every rule: the five lists exactly as Overleaf defines them (all: neither archived nor trashed; owned and shared split by owner, neither archived nor trashed; archived: archived and not trashed; trashed), a tag's list and the untagged list (neither archived nor trashed), search on any part of the name without regard to case and accents, the three sorts in both directions (owner: mine first, then by name; ties by last change), the counts, and each edit. 500 projects measured.
- [ ] **Step 2:** `OrganizationPort`, `MemoryOrganization`, and its contract suite (two instances on one store stand for two tabs: an `update` in one is seen by the other, and two updates at once lose neither).
- [ ] **Step 3:** `App.projects`: the merged list (one entry for a project that is both on the device and in Drive; a Drive project not on the device is listed and opens as today); `organize`; `rename`; `copy` (Review Focus 2: built from the files of the original as an export sees them, with the settings and file links, and nothing else); `deleteOrLeave` (Review Focus 3; the organization forgets the key); `exportZip`; the key of a device-only project moves when it is saved to Drive. `createFromTemplate`. Fakes updated for `owner` and `trash`. Tests on the fakes.
- [ ] **Step 4:** Tests, `tsc`, ESLint, `pnpm exec turbo run typecheck`. Commit.

### Task 2: The adapters (one agent, after Task 1)

- [ ] **Step 1:** `libs/storage-local`: `OrganizationPort` in IndexedDB, a database of its own, passing the suite in a real browser with two connections; `owner` in the stored link, with an old record loading as null.
- [ ] **Step 2:** `libs/storage-gdrive`: the listing asks for the owner (`owners(displayName, me)`, `ownedByMe`) and maps it; `trash` is `files.update` with `trashed: true`, never `files.delete`, with the errors of a file already gone or not owned mapped. The simulator learns both, with a second account that does not own the file. Read Drive's current reference for both calls and put the URLs beside the code. The adapter's contract suite passes.
- [ ] **Step 3:** Tests, `tsc`, ESLint. Commit.

### Task 3: The templates (one agent, in parallel with Tasks 1 and 2)

- [ ] **Step 1:** Ten to twelve templates in `apps/web/templates/`, written for this project and carrying a CC0 notice in their first lines: an article, a report with chapters (thesis), a conference paper with `IEEEtran`, one with `acmart`, a `beamer` presentation, a letter, a CV, a poster, an assignment, and an article with a `biblatex` bibliography. Each uses only what this project's engine has (check against the corpus documents and the engine's file list), has real structure a person would keep (sections, a figure, a table, a citation where it fits) and short placeholder text.
- [ ] **Step 2:** A build step that zips each folder and writes one list (`templates.json`) into the app's static files, for the dev server, the test build and production alike. Zips are build output, not committed.
- [ ] **Step 3:** Each template is a corpus document with its page count, so `pnpm selftest corpus` proves that every one compiles. Names and descriptions in four languages. A script, for the organizer to run, that writes each template's first page as a small image for its card.
- [ ] **Step 4:** `tsc`, ESLint, translation check. Commit. The organizer runs the corpus and the image script.

### Task 4: The screens and end-to-end tests (one agent, after Tasks 1 to 3)

- [ ] **Step 1:** The dashboard: a side list (the five lists with their counts, then the tags with "new tag", rename, colour and delete), a search box, a table (select, name, owner, last change, row actions) with the three sorts, a bar of actions for the selection (download, archive, trash, restore, tags, and in the trash list "delete" or "leave" with a confirmation that says what happens in Drive), rename and "make a copy" for one project, and 20 rows at a time with "show more". The Drive section of today becomes part of the one list. Every state: empty, loading, signed out, offline, Drive error, nothing found.
- [ ] **Step 2:** The gallery, from "New project": categories, a card per template with its image, what it uses and the note that the template is free of any condition; choosing one creates the project and opens it.
- [ ] **Step 3:** Stories for every state, four languages, light and dark, and the list at 1024 px in German.
- [ ] **Step 4: End-to-end tests:**
  120. Search narrows the list by any part of a name, without regard to case and accents; clearing it brings the list back.
  121. A tag is made, put on two projects, filtered by, renamed, recoloured and deleted; it survives a reload; a second account sharing one of the projects sees no tag.
  122. Archive and trash move a project between the lists and back, survive a reload, send nothing to Drive, and leave a collaborator's list as it was.
  123. From the trash list, the owner's "Delete" moves the Drive file to Drive's trash and takes the project off the device; a collaborator's "Leave" takes it off their device and sends nothing to Drive.
  124. Review Focus 2: "make a copy".
  125. The three sorts in both directions; "Your projects" and "Shared with you" split by owner, with the owner's name shown.
  126. Three selected projects are archived in one action and downloaded as three zips.
  127. A project from the presentation template compiles and shows its title; every template's card opens.
  128. With the keyboard only: select a row, tag it and archive it. German at 1024 px fits.
- [ ] **Step 5:** `tsc`, ESLint, translation check. Commit. The organizer runs the story and end-to-end layers.

### Task 6: Personal data in the user's Drive (one agent, after Tasks 1 and 2 and after the personal words of the spell check plan)

Decided by the user on 2026-11-30: tags, archived, trashed and the spell check's personal words follow the user between computers.

Contracts:

```ts
// packages/domain/src/personal-data.ts
export interface PersonalData { organization: Organization; words: readonly string[] }
export const EMPTY_PERSONAL_DATA: PersonalData;
export function mergePersonalData(base: PersonalData, device: PersonalData, drive: PersonalData): PersonalData;
//   Three-way, by content: what either side added since the base is kept; what either side removed since the base is removed, unless the
//   other side changed it; a tag renamed or recoloured on both sides takes the Drive's value. Never throws on data it does not know.
export function parsePersonalData(json: unknown): PersonalData;      // tolerant: anything it cannot read becomes empty or is dropped, with the limits of tags and words applied

// packages/application/src/ports/personal-remote.ts
export interface PersonalRemotePort {                                // one small JSON document in the app's own hidden folder in the user's Drive
  granted(): boolean;                                                // the extra permission was given in this session
  request(): Promise<'granted' | 'declined'>;                        // asks Google for it. Only ever called from a user's action
  read(): Promise<{ data: PersonalData; revision: string } | null>;  // null: nothing saved yet
  write(data: PersonalData, expectedRevision: string | null): Promise<{ saved: boolean; revision: string }>;   // saved false: someone wrote first; read again
}

// packages/application/src/index.ts
export interface PersonalSync {
  state(): { status: 'off' | 'syncing' | 'synced' | 'offline' | 'declined' | 'error'; syncedAt: number | null };
  onChange(listener: () => void): () => void;
  turnOn(): Promise<void>;    // from a user's action: asks for the permission, then merges and writes
  turnOff(): void;            // this device stops syncing; nothing is deleted anywhere
}
// App gains:   readonly personalSync: PersonalSync
```

- [ ] **Step 1 (`packages/`):** `mergePersonalData` with a test per case and a randomized test (two devices make random changes offline, then sync in a random order: both end equal, and nothing either added is lost). `PersonalSync`: after sign-in when it is on, and a moment after each change of the organization or the words, it reads Drive's document, merges it with the device's against the base kept from the last sync, writes the result to both, and retries from the read when Drive's revision moved. Offline or signed out: nothing is lost and the next chance syncs. Never more than one sync at a time. `FakePersonalRemote` and its contract suite.
- [ ] **Step 2 (`libs/storage-gdrive`, `libs/storage-local`):** the port on Drive's application data folder (`spaces=appDataFolder`, one file found by name, written with a revision check), the incremental permission request through Google Identity Services, and the simulator's support for both, with an account that declines. Read Drive's current guide for the application data folder and the token model's guide for adding a scope, and put the URLs beside the code. The base of the last sync kept on the device. No request to that folder is ever made before the permission was given (asserted).
- [ ] **Step 3 (`apps/web`):** in the dashboard and in the editor settings, one switch "Keep my tags and my words in my Google Drive" with what it means in one sentence, the state, and what happens when it is off. Stories. End-to-end tests against the simulator: 129a. two browsers of one account end with the same tags, archive and words after each changes something; 129b. a declined permission leaves everything working on the device and says so; 129c. two devices change the same tag offline and neither change is lost.
- [ ] **Step 4:** The consent screen of the Google Cloud project needs the scope added before a real account can give it (the user asked the organizer to add it). The privacy page says what is kept in that folder.

### Task 5: Integrate and report (organizer)

- [ ] **Step 1:** Launch Tasks 1 and 3 together; then Task 2; then Task 4. As each reports: review, rerun its tests, break a rule on purpose, merge into `m4-parity`.
- [ ] **Step 2:** The corpus with the templates, the image script, the story and end-to-end layers, alone; reference screenshots; look at them. Record the feature in the design and move on to row 7.
