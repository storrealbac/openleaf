// Public API of @core/application: what the UI calls. The interfaces below are
// fixed by the plan's "Contracts". createApp is implemented in use-cases/.
import type { ListedProject, Organization, ProjectAccess, WordCount } from '@core/domain';
import type { ArchivePort } from './shared/ports/archive';
import type { ChatDocumentFactory } from './features/chat/chat-document-port';
import type { AuthPort } from './shared/ports/auth';
import type { CollabTransportPort } from './ports/collab-transport';
import type { CompileChoices, CompileState } from './features/compile/api';
import type { CompilerPort } from './features/compile/compiler-port';
import type { ProjectLocate } from './features/locate/api';
import type { CryptoPort } from './shared/ports/crypto';
import type { ProjectDocument, ProjectDocumentPort, VersionInfo } from './shared/ports/project-document';
import type { ProjectReferences } from './features/references/api';
import type { ProjectReview } from './features/review/api';
import type { ProjectHistory } from './features/history/api';
import type { ProjectIndex } from './features/project-index/api';
import type { ProjectSpelling } from './features/spelling/api';
import type { ProjectChat } from './features/chat/api';
import type { ReferenceSourcePort } from './features/references/reference-source-port';
import type { ProjectMeta, ProjectStorePort } from './shared/ports/project-store';
import type { RemoteProjectMeta, RemoteProjectStorePort } from './shared/ports/remote-store';
import type { SharePerson, ShareRole, SharingPort } from './ports/sharing';
import type { PersonalWordsPort } from './features/spelling/personal-words-port';
import type { OrganizationPort } from './ports/organization';
import type { SpellCheckPort, SpellLanguage } from './features/spelling/spell-check-port';
import type { PersonalRemotePort } from './ports/personal-remote';
import type { PersonalSyncStorePort } from './ports/personal-sync-store';
import type { ProjectRole } from './shared/roles';

export * from './ports/index';
export type { CompileChoices, CompileState } from './features/compile/api';
export type { ProjectLocate } from './features/locate/api';
export type { ProjectReferences } from './features/references/api';
export type { ProjectReview } from './features/review/api';
export type { ProjectHistory } from './features/history/api';
export type { IndexedLabel, ProjectIndex } from './features/project-index/api';
export type { ProjectSpelling, SpellingState, SpellingStatus } from './features/spelling/api';
export type { ProjectChat } from './features/chat/api';
export type { ProjectRole } from './shared/roles';
// The domain's types that the session's interfaces use, for the UI.
export type { BibEntry, BibKeyReport, ChatMessage, ChatSegment, FileScan, LabelEntry, ListFilter, ListSort, ListedProject, Organization, PdfBox, Tag, WordCount } from '@core/domain';
export { MissingPortError, createApp } from './use-cases/create-app';
// How the session maps the engine's SyncTeX input names to project paths (for tests on real engine output).
export { projectPaths } from './features/locate/locate';
export { readUnencodable, unencodableMessage } from './use-cases/project-session';
// The project file (format 1). The error classes live beside the functions, to
// keep this module free of value imports in both directions; they are exported
// from here unchanged.
export { NewerFormatError, NotAProjectFileError, decodeProjectFile, encodeProjectFile } from './use-cases/project-file';
// The errors several slices throw (a viewer's change, someone else's message) live in shared/.
export { NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR } from './shared/errors';
export { BEFORE_RESTORE_LABEL } from './features/history/history';
export { ReviewItemGoneError } from './features/review/review';
// NotLinkedError lives beside the references for the same reason.
export { NotLinkedError } from './features/references/references';
export { BUILT_IN_WORDS } from './features/spelling/spelling';
// ChatError lives beside the chat for the same reason.
export { ChatError } from './features/chat/chat';
// The project list's errors (M4g) live beside it for the same reason.
export { MAX_PROJECT_NAME_LENGTH, NotInTrashError, ProjectNameError, UnknownProjectError, projectNameProblem } from './use-cases/project-list';

/**
 * What a composition hands to createApp. Every member is required, and the store must have readMark and setReadMark:
 * the core puts no stand-in in the place of a port that is left out. createApp checks this before it builds or calls
 * anything (a composition in JavaScript, or one cast past the type checker) and throws MissingPortError naming every
 * port that is missing or, for spellLanguage, not a SpellLanguage. Tests and the self-test page pass the in-memory
 * ports of @core/application/fakes explicitly.
 */
export interface Ports {
  compiler: CompilerPort; store: ProjectStorePort; documents: ProjectDocumentPort; archive: ArchivePort; crypto: CryptoPort; auth: AuthPort; remote: RemoteProjectStorePort; transport: CollabTransportPort; sharing: SharingPort; references: ReferenceSourcePort; newId(): string; now(): number;
  /** The spell check engine and this person's own words. */
  spellCheck: SpellCheckPort;
  personalWords: PersonalWordsPort;
  /** The language while a project has none: the one the app was opened in. Must be a SpellLanguage. */
  spellLanguage: SpellLanguage;
  /** Tags, archived, trashed and left projects of the project list. */
  organization: OrganizationPort;
  /** How the chat is kept: the chat's bytes are only readable by the same factory, so a page and its tests must agree. */
  chats: ChatDocumentFactory;
  /**
   * This person's own data in their Google Drive. null states a page without Google Drive: the personal sync is
   * then always 'off' and turnOn does nothing. The key is required all the same, so leaving it out is an error, not
   * a page without Drive.
   */
  personalRemote: PersonalRemotePort | null;
  /** This device's choice of the personal sync and the base of its last merge. */
  personalSyncStore: PersonalSyncStorePort;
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
  readonly projects: ProjectList;
  /** A new device project from a template's zip, through the same import as importZip; the local id. */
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
  /** This person's tags, archive, trash, left projects and personal words, kept in their Google Drive too. */
  readonly personalSync: PersonalSync;
}
export type SaveState =
  | { status: 'saved' }
  | { status: 'unsaved' }
  | { status: 'saving' }
  | { status: 'error'; reason: 'storage-full' | 'other'; message: string };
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
 * in their Google Drive and merged with this device's. See use-cases/personal-sync.ts.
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
