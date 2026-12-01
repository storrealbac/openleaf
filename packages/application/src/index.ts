// Public API of @core/application: what the UI calls. The interfaces below are
// fixed by the plan's "Contracts". createApp is implemented in use-cases/.
import type { WordCount } from '@core/domain';
import type { ArchivePort } from './shared/ports/archive';
import type { ChatDocumentFactory } from './features/chat/chat-document-port';
import type { AuthPort } from './shared/ports/auth';
import type { CollabTransportPort } from './features/collab/collab-transport-port';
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
import type { ProjectList } from './features/project-list/api';
import type { PersonalSync } from './features/personal-sync/api';
import type { RemoteListing, SyncState } from './features/drive-sync/api';
import type { CollabState } from './features/collab/api';
import type { ReferenceSourcePort } from './features/references/reference-source-port';
import type { ProjectMeta, ProjectStorePort } from './shared/ports/project-store';
import type { RemoteProjectStorePort } from './shared/ports/remote-store';
import type { SharePerson, ShareRole, SharingPort } from './features/collab/sharing-port';
import type { PersonalWordsPort } from './features/spelling/personal-words-port';
import type { OrganizationPort } from './features/project-list/organization-port';
import type { SpellCheckPort, SpellLanguage } from './features/spelling/spell-check-port';
import type { PersonalRemotePort } from './features/personal-sync/personal-remote-port';
import type { PersonalSyncStorePort } from './features/personal-sync/personal-sync-store-port';
import type { ProjectRole } from './shared/roles';

export * from './ports/index';
export type { CompileChoices, CompileState } from './features/compile/api';
export type { ProjectLocate } from './features/locate/api';
export type { LinkTarget, ProjectReferences } from './features/references/api';
export type { ProjectReview } from './features/review/api';
export type { ProjectHistory } from './features/history/api';
export type { IndexedLabel, ProjectIndex } from './features/project-index/api';
export type { ProjectSpelling, SpellingState, SpellingStatus } from './features/spelling/api';
export type { ProjectChat } from './features/chat/api';
export type { ProjectList } from './features/project-list/api';
export type { PersonalSync, PersonalSyncState, PersonalSyncStatus } from './features/personal-sync/api';
export type { RemoteListing, SyncState } from './features/drive-sync/api';
export type { CollabPeer, CollabState } from './features/collab/api';
export type { ProjectRole } from './shared/roles';
export type { ProjectFileContent } from './shared/project-storage/types';
// The domain's types that the session's interfaces use, for the UI.
export type { BibEntry, BibKeyReport, ChatMessage, ChatSegment, FileScan, LabelEntry, ListFilter, ListSort, ListedProject, Organization, PdfBox, Tag, WordCount } from '@core/domain';
export { MissingPortError, createApp } from './use-cases/create-app';
// How the session maps the engine's SyncTeX input names to project paths (for tests on real engine output).
export { projectPaths } from './features/locate/locate';
export { readUnencodable, unencodableMessage } from './use-cases/project-session';
// The project file (format 1). The error classes live beside the functions, to
// keep this module free of value imports in both directions; they are exported
// from here unchanged.
export { NewerFormatError, NotAProjectFileError, decodeProjectFile, encodeProjectFile } from './shared/project-storage/project-file';
// The errors several slices throw (a viewer's change, someone else's message) live in shared/.
export { NotOwnMessageError, ProjectDeletedError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR } from './shared/errors';
export { holdAccount, type AccountHold } from './shared/account-hold';
export { BEFORE_RESTORE_LABEL } from './features/history/history';
export { ReviewItemGoneError } from './features/review/review';
// NotLinkedError and LinkTargetChangedError live beside the references for the same reason.
export { LinkTargetChangedError, NotLinkedError } from './features/references/references';
export { BUILT_IN_WORDS } from './features/spelling/spelling';
// ChatError lives beside the chat for the same reason.
export { ChatError } from './features/chat/chat';
// The project list's errors (M4g) live beside it for the same reason.
export { MAX_PROJECT_NAME_LENGTH, NotInTrashError, ProjectNameError, UnknownProjectError, projectNameProblem } from './features/project-list/project-list';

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
export interface App {
  readonly auth: AuthPort;
  readonly projects: ProjectList;
  /** A new device project from a template's zip, through the same import as importZip; the local id. */
  createFromTemplate(name: string, zip: Uint8Array): Promise<string>;
  /** The reference manager account (M4c): connecting and forgetting belong to the device, not to one project. */
  readonly references: ReferenceSourcePort;
  listRemoteProjects(): Promise<RemoteListing[]>;
  /**
   * Downloads it, stores it linked, returns the local id. For the account signed in now: once that account signs out, or
   * another one signs in, it stores nothing and rejects with RemoteAuthError.
   */
  openRemoteProject(remoteId: string): Promise<string>;
  listProjects(): Promise<ProjectMeta[]>;
  createProject(name: string): Promise<string>;                       // blank project with a main.tex
  importZip(name: string, zip: Uint8Array): Promise<{ id: string; skipped: readonly string[] }>;
  removeProject(id: string): Promise<void>;
  openProject(id: string): Promise<ProjectSession>;
  /** Last Drive runs on their way (counted from the leave on), or waiting for Drive to answer a removal, and first uploads left on their way: of projects whose session closed, or that the list renamed, with changes not in Drive yet. None waits for its run, so a page that goes now ends it (the next open uploads). */
  lastRunsInFlight(): number;
  /** Opens the provider's chooser (SharingPort.requestAccess). When `signal` aborts it closes, and the answer is 'cancelled'. */
  requestRemoteAccess(remoteId: string, signal?: AbortSignal): Promise<'granted' | 'cancelled'>;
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
  /** This device refused a save, and has stored none with all changes since. The save state does not tell: it is 'saving' while the next one is tried. */
  hasRefusedSave(): boolean;
  addBinary(path: string, bytes: Uint8Array): Promise<void>;
  readBinary(path: string): Uint8Array;
  exportZip(): Promise<Uint8Array>;
  setAutoCompile(on: boolean): void;
  compileNow(): void;
  /** Ends the compile that runs, if any: the PDF shown stays, and nothing compiles until the next change or compileNow(). */
  stopCompile(): void;
  flush(): Promise<void>;
  close(): Promise<void>;
  getSyncState(): SyncState;
  onSyncState(listener: (s: SyncState) => void): () => void;
  /**
   * Something this device holds is not in the remote file: an edit (also one not saved here yet), what is left to upload
   * of an earlier session, or an upload on its way, the first one too. False for a project on this device only, for one
   * whose remote file is gone, and for a viewer. The sync state does not tell: a failed check has the state of a failed upload.
   */
  hasUnsynced(): boolean;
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
