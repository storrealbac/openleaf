// Public API of @core/application: what the UI calls. The interfaces below are
// fixed by the plan's "Contracts". createApp is implemented in use-cases/.
import type { BibEntry, BibKeyReport, ChatMessage, Diagnostic, FileChange, LabelEntry, ListedProject, Organization, PdfBox, ProjectAccess, TextRange, WordCount } from '@core/domain';
import type { ArchivePort } from './ports/archive';
import type { ChatDocumentFactory } from './ports/chat-document';
import type { AuthPort } from './ports/auth';
import type { CollabTransportPort } from './ports/collab-transport';
import type { CompilerPort } from './ports/compiler';
import type { CryptoPort } from './ports/crypto';
import type { CommentMessage, CommentThread, FileLink, FileTrackedChange, ProjectDocument, ProjectDocumentPort, VersionContent, VersionInfo } from './ports/project-document';
import type { ReferenceSourcePort, ReferenceSourceRef } from './ports/reference-source';
import type { ProjectMeta, ProjectStorePort } from './ports/project-store';
import type { RemoteProjectMeta, RemoteProjectStorePort } from './ports/remote-store';
import type { SharePerson, ShareRole, SharingPort } from './ports/sharing';
import type { PersonalWordsPort } from './ports/personal-words';
import type { OrganizationPort } from './ports/organization';
import type { SpellCheckPort, SpellLanguage } from './ports/spell-check';
import type { PersonalRemotePort } from './ports/personal-remote';
import type { PersonalSyncStorePort } from './ports/personal-sync-store';

export * from './ports/index';
// The domain's types that the session's interfaces use, for the UI.
export type { BibEntry, BibKeyReport, ChatMessage, ChatSegment, FileScan, LabelEntry, ListFilter, ListSort, ListedProject, Organization, PdfBox, Tag, WordCount } from '@core/domain';
export { createApp } from './use-cases/create-app';
// How the session maps the engine's SyncTeX input names to project paths (for tests on real engine output).
export { projectPaths } from './use-cases/locate';
export { readUnencodable, unencodableMessage } from './use-cases/project-session';
// The project file (format 1). The error classes live beside the functions, to
// keep this module free of value imports in both directions; they are exported
// from here unchanged.
export { NewerFormatError, NotAProjectFileError, decodeProjectFile, encodeProjectFile } from './use-cases/project-file';
// ReadOnlyProjectError lives beside the history for the same reason.
export { BEFORE_RESTORE_LABEL, ReadOnlyProjectError } from './use-cases/history';
// NotOwnMessageError lives beside the review for the same reason.
export { NotOwnMessageError, ReviewItemGoneError, SIGNED_OUT_AUTHOR } from './use-cases/review';
// NotLinkedError lives beside the references for the same reason.
export { NotLinkedError } from './use-cases/references';
export { BUILT_IN_WORDS } from './use-cases/spelling';
// ChatError lives beside the chat for the same reason.
export { ChatError } from './use-cases/chat';
// The project list's errors (M4g) live beside it for the same reason.
export { MAX_PROJECT_NAME_LENGTH, NotInTrashError, ProjectNameError, UnknownProjectError, projectNameProblem } from './use-cases/project-list';

export interface Ports {
  compiler: CompilerPort; store: ProjectStorePort; documents: ProjectDocumentPort; archive: ArchivePort; crypto: CryptoPort; auth: AuthPort; remote: RemoteProjectStorePort; transport: CollabTransportPort; sharing: SharingPort; references: ReferenceSourcePort; newId(): string; now(): number;
  /**
   * M4f. Optional until the composition passes them (plan Task 4): without `spellCheck` the spell check is 'unavailable' when
   * switched on; without `personalWords` learned words last as long as the app; without `spellLanguage`, 'en-US'.
   */
  spellCheck?: SpellCheckPort;
  personalWords?: PersonalWordsPort;
  /** The language while a project has none: the one the app was opened in. */
  spellLanguage?: SpellLanguage;
  /** M4g. Optional until the composition passes it (plan Task 4): without it, tags, archived and trashed last as long as the app. */
  organization?: OrganizationPort;
  /**
   * M4i. Optional until the composition passes it (plan Task 2): without it the chat runs on the in-memory
   * ChatDocument of @core/application/fakes, whose bytes the Yjs chat will not read (an empty chat there).
   */
  chats?: ChatDocumentFactory;
  /**
   * M4g Task 6. Optional until the composition passes them: without `personalRemote` the personal sync is always
   * 'off' and turnOn does nothing; without `personalSyncStore` the choice and the base last as long as the app.
   */
  personalRemote?: PersonalRemotePort;
  personalSyncStore?: PersonalSyncStorePort;
}
export type SyncState =
  | { status: 'local-only' }
  | { status: 'synced'; at: number }
  | { status: 'pending' }          // local changes not uploaded yet
  | { status: 'syncing' }
  | { status: 'needs-sign-in' }
  | { status: 'offline' }
  | { status: 'error'; reason: 'remote-full' | 'remote-gone' | 'other'; message: string };
export interface RemoteListing { remote: RemoteProjectMeta; localId: string | null }   // localId when the project is already on this device
export interface ProjectFileContent {
  state: Uint8Array;
  blobs: ReadonlyMap<string, Uint8Array>;
  access: ProjectAccess | null;      // file `.project/access.json`; absent means null
  chat: Uint8Array | null;           // file `.project/chat.bin` as it is (M4i); absent means null
}
export type ProjectRole = 'editor' | 'viewer';   // viewer: the project is linked and its remote file says canEdit false
export interface CollabPeer { id: string; name: string; color: string; role: ProjectRole; path: string | null }
export type CollabState =
  | { status: 'off' }                                              // sharing is not turned on, or no relay is configured
  | { status: 'connecting' }
  | { status: 'live'; relaysOpen: number; relayCount: number; peers: readonly CollabPeer[]; saver: 'me' | 'peer' | 'none' }
  | { status: 'unreachable'; reason: 'no-relay' | 'room-full' }    // editing and Drive saves go on alone
  | { status: 'access-lost' };                                     // the room moved and this account can no longer read the file
/**
 * The project list (M4g): the device's projects merged with Drive's listing,
 * and this person's arrangement of them (tags, archived, trashed). The rules
 * of the lists, search and sort are visibleProjects and counts in
 * @core/domain; the edits of the arrangement are its with* functions, passed
 * to organize(). See use-cases/project-list.ts.
 *
 * Keys: 'remote:<Drive file id>' when the project has a Drive file, else
 * 'local:<id>' (projectKey). A project both on the device and in the listing
 * is one entry (localId and remoteId both set); a Drive file not on the device
 * has localId null and opens with openRemoteProject(remoteId) as before. When
 * a device-only project is saved to Drive, its tags and flags move to its new
 * key with it. Owner: null only for a device-only project (yours); a Drive
 * project whose owner neither the listing nor the stored link tells is shown
 * as yours when this account may edit it, else as someone else's, with name ''.
 *
 * The errors of the ports are passed on unchanged; a name that cannot be one
 * is a ProjectNameError, a key that names no project an UnknownProjectError.
 */
export interface ProjectList {
  load(): Promise<{ projects: readonly ListedProject[]; organization: Organization; remote: 'ok' | 'signed-out' | 'offline' | 'error' }>;   // the device's projects merged with Drive's listing
  /** The organization changed (here or in another tab), or a project was added, renamed or removed through this app. Call load() again. */
  onChange(listener: () => void): () => void;
  organize(change: (current: Organization) => Organization): Promise<void>;
  /** Editors only (else ReadOnlyProjectError). Renames on this device at once (a project in Drive only is fetched first); Drive's copy follows in the background. */
  rename(key: string, name: string): Promise<void>;
  /** "Make a copy": a new device-only project from the files, settings and file links of the original, and nothing else; a viewer may copy. */
  copy(key: string, name: string): Promise<string>;         // the new project's local id
  /**
   * Only for a project in the trash list (else NotInTrashError, nothing touched). Owner or device-only: deleted (its
   * Drive file, if any, to Drive's trash first; if that fails nothing is removed and the error is passed on). Else: left
   * (this device's copy goes, no request to Drive). The organization forgets the key last.
   */
  deleteOrLeave(key: string): Promise<'deleted' | 'left'>;
  /** The project as an export (as ProjectSession.exportZip) and its name (the screen makes the file name); a project in Drive only is downloaded, not stored. */
  exportZip(key: string): Promise<{ name: string; bytes: Uint8Array }>;
}
export interface App {
  readonly auth: AuthPort;
  /** M4g. */
  readonly projects: ProjectList;
  /** M4g. A new device project from a template's zip, through the same import as importZip; the local id. */
  createFromTemplate(name: string, zip: Uint8Array): Promise<string>;
  /** The reference manager account (M4c): connecting and forgetting belong to the device, not to one project. */
  readonly references: ReferenceSourcePort;
  listRemoteProjects(): Promise<RemoteListing[]>;
  openRemoteProject(remoteId: string): Promise<string>;   // downloads it, stores it linked, returns the local id
  listProjects(): Promise<ProjectMeta[]>;
  createProject(name: string): Promise<string>;                       // blank project with a main.tex
  importZip(name: string, zip: Uint8Array): Promise<{ id: string; skipped: readonly string[] }>;
  removeProject(id: string): Promise<void>;
  openProject(id: string): Promise<ProjectSession>;
  requestRemoteAccess(remoteId: string): Promise<'granted' | 'cancelled'>;
  /** M4g Task 6: this person's tags, archive, trash, left projects and personal words, kept in their Google Drive too. */
  readonly personalSync: PersonalSync;
}
export type CompileState =
  | { status: 'idle' }
  | { status: 'loading-engine'; loadedBytes: number; totalBytes: number | null }
  | { status: 'compiling'; pass: number; pdf: Uint8Array | null }
  | { status: 'done'; outcome: 'ok' | 'latex-error' | 'no-main-file' | 'network-error'; pdf: Uint8Array | null;
      /** True when the PDF shown was written by this compile; false when it is kept from an earlier one, or there is none. */
      pdfFresh: boolean;
      synctex: Uint8Array | null; diagnostics: readonly Diagnostic[]; log: string; passes: number; ms: number };
export type SaveState =
  | { status: 'saved' }
  | { status: 'unsaved' }
  | { status: 'saving' }
  | { status: 'error'; reason: 'storage-full' | 'other'; message: string };
export interface ProjectHistory {
  list(): readonly VersionInfo[];                                   // newest first; reads no version's content
  onChange(listener: () => void): () => void;                       // a version was added or renamed, here, by a collaborator, or by a merge from Drive
  read(id: string): VersionContent;
  changes(from: string | null, to: string | null): readonly FileChange[];   // null: the first empty state for `from`, the project as it is now for `to`
  create(label: string): VersionInfo;                               // editors only. A named version of the project now
  label(id: string, label: string | null): void;                    // editors only
  restore(id: string): { skipped: readonly string[] };              // editors only. skipped: binary files whose old content this device does not hold
  restoreFile(id: string, path: string): { restored: boolean };     // editors only. false when it is such a binary file
}
/**
 * Comments and track changes (M4b), on the document's review section. Reading is
 * open to everyone; every change is one change of the document, saved and
 * uploaded like an edit, and compiled after only when the text changed (a
 * rejection). See use-cases/review.ts.
 */
export interface ProjectReview {
  threads(path?: string): readonly CommentThread[];
  changes(path?: string): readonly FileTrackedChange[];
  isTracking(): boolean;
  onChange(listener: () => void): () => void;   // threads, suggestions or the switch changed (here, by a collaborator, by a merge from Drive), or the text changed (ranges move)
  /** The author this session writes under: the account's name, else its email, else SIGNED_OUT_AUTHOR; cut as the document stores it. */
  author(): string;
  // Every member below that takes an id throws ReviewItemGoneError when that thread, message or suggestion is not there (a collaborator may just have removed it), changing nothing.
  // Editors only; a viewer gets ReadOnlyProjectError and nothing changes. The author is the account's name (else its email, else SIGNED_OUT_AUTHOR).
  startThread(path: string, range: TextRange, text: string): CommentThread;
  reply(threadId: string, text: string): CommentMessage;
  editMessage(threadId: string, messageId: string, text: string): void;      // one's own messages only, else NotOwnMessageError
  deleteMessage(threadId: string, messageId: string): void;                  // one's own messages only, else NotOwnMessageError
  setResolved(threadId: string, resolved: boolean): void;
  deleteThread(threadId: string): void;
  setTracking(on: boolean): void;
  accept(changeId: string): void;
  reject(changeId: string): void;
  acceptAll(path?: string): number;      // how many; one change
  rejectAll(path?: string): number;      // how many; one change
}
/**
 * Linked reference files (M4c): a `.bib` file fetched from the user's
 * reference manager, with its link (FileLink) in the document. See
 * use-cases/references.ts.
 *
 * A fetch writes once: the file's text and its link change together, in one
 * change of the document, only once the whole export has arrived. A cancelled
 * or failed fetch changes nothing. The errors of the port (ReferenceAuthError,
 * ReferenceNetworkError, ReferenceNotFoundError, ReferenceBusyError, the
 * signal's reason) are passed on unchanged. The key is this device's
 * (App.references): it never enters the session, the document or an error.
 */
export interface ProjectReferences {
  links(): ReadonlyMap<string, FileLink>;
  /** A link changed (here, by a collaborator, by a merge from Drive), or a `.bib` file did (entries() reads anew). */
  onChange(listener: () => void): () => void;
  /**
   * Editors only (else ReadOnlyProjectError, and nothing is fetched). Fetches the source and writes it to `path`, a
   * `.bib` path: a new file, or replacing the text of the text file there after the caller confirmed (a binary file
   * there is refused before fetching). `entries`: what the BibTeX reader finds in the text.
   */
  link(path: string, source: ReferenceSourceRef, names: { library: string; collection: string | null }, opts?: { signal?: AbortSignal; onProgress?(done: number, total: number | null): void }): Promise<{ entries: number; keys: BibKeyReport }>;
  /**
   * Editors only, with this device's own key (none: the port's ReferenceAuthError). 'unchanged' when the service says
   * nothing changed since the link's version, or the text it sends is the file's text: then nothing is touched. A file
   * not linked, or unlinked, removed or linked elsewhere during the fetch: NotLinkedError, nothing written.
   */
  refresh(path: string, opts?: { signal?: AbortSignal; onProgress?(done: number, total: number | null): void }): Promise<{ status: 'unchanged' } | { status: 'updated'; entries: number; keys: BibKeyReport }>;
  /** Editors only. The file stays, as an ordinary file; a file with no link is left alone. */
  unlink(path: string): void;
  /** Every entry of every `.bib` file of the project (linked or not), by path then line: read once and kept until one of those files changes. */
  entries(): readonly (BibEntry & { path: string })[];
}
/**
 * Source to PDF and back (M4d), from the SyncTeX data of the compile whose PDF
 * is shown. Read after the compile's result is shown, in slices; see
 * use-cases/locate.ts. Lines are 1-based, columns 0-based, PDF places in
 * points from the bottom left of a 1-based page.
 */
export interface ProjectLocate {
  available(): boolean;                                                    // the last compile left SyncTeX data and it was read
  onChange(listener: () => void): () => void;                              // it became available, or changed with a new compile
  toPdf(path: string, line: number, column?: number): PdfBox | null;       // path: a project file
  toSource(page: number, x: number, y: number): { path: string; line: number; column: number | null } | null;   // null also when the place is in a file outside the project (a class or package file)
}
/**
 * The project index (M4e): every label, bibliography entry and file of the
 * project, for completion. Read from memory; kept current by scanning only the
 * file that changed, after a pause. See use-cases/project-index.ts.
 *
 * Each list is the same array object while nothing changed (for
 * useSyncExternalStore), and never throws. Keys and contexts are text other
 * people wrote: plain text only, already cut (scanLatex in @core/domain).
 */
export interface IndexedLabel extends LabelEntry { path: string }
export interface ProjectIndex {
  labels(): readonly IndexedLabel[];                                   // every text file, in file then line order
  citations(): readonly (BibEntry & { path: string })[];               // the same data as references.entries()
  files(): readonly { path: string; kind: 'text' | 'binary' }[];
  duplicateLabels(): readonly string[];
  onChange(listener: () => void): () => void;                          // after a pause in the edits, here or from a collaborator
  /** The first build is done (until then the lists hold what is known so far); onChange fires once when it is. */
  ready(): boolean;
}
/**
 * The spell check (M4f): the project's language, this device's switch and
 * checker, and this person's own words. The editor finds the words
 * (spellWords in @core/domain) and asks check(). See use-cases/spelling.ts.
 */
export type SpellingStatus = 'off' | 'loading' | 'ready' | 'unavailable';
/** The same object while nothing changed (for useSyncExternalStore). progress: while 'loading', once the engine reports it. */
export interface SpellingState { status: SpellingStatus; language: SpellLanguage; progress: { loaded: number; total: number | null } | null }
export interface ProjectSpelling {
  state(): SpellingState;
  onChange(listener: () => void): () => void;                              // state, language, or the personal words changed
  setEnabled(on: boolean): void;                                           // the device's switch. Off: nothing is loaded and the checker is closed
  setLanguage(language: SpellLanguage): void;                              // editors only (else ReadOnlyProjectError): written into the project's settings, so collaborators get it
  check(words: readonly string[]): Promise<readonly boolean[]>;            // right if the engine, the personal words or the built-in list says so. All true while not ready
  suggest(word: string): Promise<readonly string[]>;                       // best first, at most 8; none while not ready
  learn(word: string): Promise<void>;                                      // PersonalWordError for a word that cannot be one (personalWordProblem)
  unlearn(word: string): Promise<void>;
  learned(): readonly string[];                                            // sorted by code unit; the same array while unchanged
}
/**
 * The project's chat (M4i). Everyone in the project reads it; editors write.
 * A message is plain text: show it through chatSegments (@core/domain), never
 * as HTML. Works the same with sharing off (kept on the device and in the
 * file) and offline (kept, and sent when the room is back).
 */
export interface ProjectChat {
  messages(): readonly ChatMessage[];                               // oldest first, the same order on every client; the same array while nothing changed
  onChange(listener: () => void): () => void;                       // messages, or this device's read mark, changed
  canPost(): boolean;                                               // an editor (and a chat this version can read)
  post(text: string): void;                                         // ReadOnlyProjectError for a viewer; ChatError for an empty or too long text, or too many too fast
  edit(id: string, text: string): void;                             // the author only (NotOwnMessageError); a removed id: nothing
  remove(id: string): void;                                         // an editor, any message; a removed id: nothing
  unread(): number;  markRead(): void;                              // this device's
}
/** How this device compiles this project (M4d). Both false by default: a compile goes on past errors, and reads images. */
export interface CompileChoices { stopOnFirstError: boolean; draft: boolean }
export interface ProjectSession {
  readonly id: string;
  readonly document: ProjectDocument;
  readonly history: ProjectHistory;
  readonly review: ProjectReview;
  readonly locate: ProjectLocate;
  readonly references: ProjectReferences;
  readonly index: ProjectIndex;
  readonly spelling: ProjectSpelling;
  /** M4i: the project's chat. */
  readonly chat: ProjectChat;
  /** The project's words, from its main file through \input and \include, with texcount's rules (@core/domain countWords). */
  wordCount(): WordCount;
  getCompileChoices(): CompileChoices;
  /** Saved with the project on this device, never in the shared document; a change compiles again, once. */
  setCompileChoices(patch: Partial<CompileChoices>): void;
  getCompileState(): CompileState;
  onCompileState(listener: (s: CompileState) => void): () => void;
  getSaveState(): SaveState;
  onSaveState(listener: (s: SaveState) => void): () => void;
  addBinary(path: string, bytes: Uint8Array): Promise<void>;
  readBinary(path: string): Uint8Array;
  exportZip(): Promise<Uint8Array>;
  setAutoCompile(on: boolean): void;
  compileNow(): void;
  flush(): Promise<void>;
  close(): Promise<void>;
  getSyncState(): SyncState;
  onSyncState(listener: (s: SyncState) => void): () => void;
  linkToRemote(): Promise<void>;        // first upload: creates the remote file
  isLinked(): boolean;                  // true once the remote file exists; false on this device only and during the first upload
  unlinkFromRemote(): Promise<void>;    // keeps the local project, forgets the remote file
  syncNow(): Promise<void>;
  createVersion(label?: string): VersionInfo;
  getRole(): ProjectRole;
  getCollabState(): CollabState;
  onCollabState(listener: (s: CollabState) => void): () => void;
  isShared(): boolean;
  enableSharing(): Promise<void>;        // linked projects and editors only: makes the room, lists this device's key, uploads now
  people(): Promise<SharePerson[]>;
  invite(email: string, role: ShareRole): Promise<SharePerson>;              // turns sharing on first when needed
  setPersonRole(personId: string, role: ShareRole): Promise<SharePerson>;    // to viewer: also removes their keys and rotates the room
  removePerson(personId: string): Promise<void>;                             // provider first, then keys out, room rotated, upload now
}
/**
 * One person's own data (the organization of the project list and the personal words) kept in the app's hidden folder
 * in their Google Drive and merged with this device's (M4g, Task 6). See use-cases/personal-sync.ts.
 *
 * - off: this device does not sync (its choice, remembered on the device).
 * - syncing: a sync runs (or is about to, right after sign-in).
 * - synced: the last sync succeeded, at syncedAt.
 * - offline: signed out, the sign-in expired, or Drive unreachable: the device keeps working; the next chance syncs.
 * - declined: the permission was declined (or taken back); nothing asks again until turnOn().
 * - error: reason 'newer-app' (Drive holds a document of a newer version of the app: left alone, not overwritten),
 *   'remote-full' (Drive is full), 'other' (also: turnOn's window could not open).
 * The same object while nothing changed (for useSyncExternalStore).
 */
export type PersonalSyncStatus = 'off' | 'syncing' | 'synced' | 'offline' | 'declined' | 'error';
export interface PersonalSyncState { status: PersonalSyncStatus; syncedAt: number | null; reason?: 'newer-app' | 'remote-full' | 'other' }
export interface PersonalSync {
  state(): PersonalSyncState;
  onChange(listener: () => void): () => void;
  turnOn(): Promise<void>;    // from a user's action: asks for the permission, then merges and writes. Never rejects
  turnOff(): void;            // this device stops syncing; nothing is deleted anywhere
}
