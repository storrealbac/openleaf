import {
  countWords,
  detectMainFile,
  encodeText,
  mergeAccess,
  normalizePath,
  presenceColor,
  readEngine,
  toBase64url,
  type CompilePlan,
  type Diagnostic,
  type ProjectAccess,
  type TextEncoding,
  type WordCount,
} from '@core/domain';
import type { CollabState, CompileChoices, CompileState, Ports, ProjectRole, ProjectSession, SaveState, SyncState } from '../index';
import { CompilerNetworkError } from '../ports/compiler';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError } from '../ports/remote-store';
import type { SharePerson, ShareRole } from '../ports/sharing';
import type { ProjectDocument, VersionInfo } from '../ports/project-document';
import type { StoredProject } from '../ports/project-store';
import { CollabSession } from './collab';
import { SessionHistory } from './history';
import { SessionReview } from './review';
import { SessionReferences } from './references';
import { SessionLocate } from './locate';
import { SessionIndex } from './project-index';
import { SessionSpelling, spellingPorts } from './spelling';
import { ChatPart, SessionChat, chatFactoryOf, readMarkOf, setReadMarkOf } from './chat';
import { runCompile } from './compile-loop';
import { exportEntries, referencedBlobs, storedProject } from './import-export';
import { RemoteSync, runFinalSync, type FinalSync, type RemoteLink } from './sync';
import { moveProjectKey } from './project-list';

/** The plan's timing constants. */
export const COMPILE_DEBOUNCE_MS = 500;
export const AUTOSAVE_DEBOUNCE_MS = 1000;
/** An automatic version at most this often, and only when something changed. */
export const AUTO_VERSION_MS = 600_000;

type Timer = ReturnType<typeof setTimeout>;

const COLLAB_OFF: CollabState = { status: 'off' };

/** The main file a compile uses: the configured one when it is a LaTeX document, else the one detection finds. */
function mainFileOf(configured: string, texts: ReadonlyMap<string, string>): string | null {
  const text = texts.get(configured);
  return text !== undefined && detectMainFile(new Map([[configured, text]])) !== null ? configured : detectMainFile(texts);
}

const sameEmail = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/** A new room: 24 random bytes of id, 32 of key. */
function newRoom(ports: Pick<Ports, 'crypto'>): { roomId: string; roomKey: string } {
  return { roomId: toBase64url(ports.crypto.randomBytes(24)), roomKey: toBase64url(ports.crypto.randomBytes(32)) };
}

/** The error a run that was meant to upload ended with, for a caller that waits for it. */
function syncFailure(state: SyncState): Error | null {
  switch (state.status) {
    case 'needs-sign-in':
      return new RemoteAuthError('sign in to save the change to Google Drive');
    case 'offline':
      return new RemoteNetworkError('the change could not reach Google Drive');
    case 'error':
      if (state.reason === 'remote-gone') return new RemoteNotFoundError(state.message);
      if (state.reason === 'remote-full') return new RemoteQuotaError(state.message);
      return new Error(state.message);
    default:
      return null;
  }
}

/**
 * The message of the warning a compile gives for a text file holding characters
 * its encoding cannot represent (written as "?"). English, like LaTeX's own
 * messages; the UI recognises it with readUnencodable() and shows it translated.
 */
export function unencodableMessage(count: number, encoding: TextEncoding): string {
  return `${count} character${count === 1 ? '' : 's'} cannot be written in ${encoding}, the encoding of this file, and ${count === 1 ? 'was' : 'were'} replaced with "?"`;
}

const UNENCODABLE = /^(\d+) characters? cannot be written in (utf-8|windows-1252), the encoding of this file, and (?:was|were) replaced with "\?"$/;

/** The count and encoding of an unencodableMessage(), or null for any other message. */
export function readUnencodable(message: string): { count: number; encoding: TextEncoding } | null {
  const m = UNENCODABLE.exec(message);
  return m ? { count: Number(m[1]), encoding: m[2] as TextEncoding } : null;
}

/** A warning for a file whose encoding cannot hold some of its characters, at the first such line. */
function unencodableWarning(path: string, text: string, encoding: TextEncoding, count: number): Diagnostic {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => encodeText(line, encoding).unencodable > 0);
  return { severity: 'warning', file: path, line: index >= 0 ? index + 1 : null, message: unencodableMessage(count, encoding) };
}

/**
 * The message of the note a compile gives for a project that asks for
 * LuaLaTeX (readEngine: replaced), which Openleaf does not offer. English, like
 * unencodableMessage; the UI recognises it with isEngineReplacedMessage() and
 * shows it translated.
 */
export const ENGINE_REPLACED_MESSAGE =
  'This project asks for LuaLaTeX, which Openleaf does not offer, so it is compiled with XeLaTeX instead. Code written for LuaLaTeX only (\\directlua, luacode) stops with an error.';

/** Whether a diagnostic's message is the note of ENGINE_REPLACED_MESSAGE. */
export function isEngineReplacedMessage(message: string): boolean {
  return message === ENGINE_REPLACED_MESSAGE;
}

/** A warning on no file and no line: a note about the whole project, not an error (the error count leaves it out). */
function engineReplacedWarning(): Diagnostic {
  return { severity: 'warning', file: null, line: null, message: ENGINE_REPLACED_MESSAGE };
}

/** The settings a compile depends on (all but the spell check language). */
function compileSettingsKey(document: ProjectDocument): string {
  const { name, mainFile, engine } = document.getSettings();
  return JSON.stringify([name, mainFile, engine]);
}

export async function openSession(ports: Ports, id: string): Promise<ProjectSession> {
  const stored = await ports.store.load(id);
  if (!stored) throw new Error(`project not found: ${id}`);
  const session = new Session(ports, id, ports.documents.decode(stored.state), stored);
  session.startSync();
  return session;
}

/**
 * A project open in the editor. Owns the compile scheduling (debounce, one
 * compile at a time, one follow-up compile for edits made during a compile),
 * autosave (debounced; flushed on close), automatic versions, the remote
 * sync (sync.ts), and the collaboration room (collab.ts), neither of which
 * ever holds up any of the others.
 *
 * Collaboration (M3b): a linked project whose access list exists joins its
 * room once this session has read the remote file (decision 5), when a relay
 * is configured and the device key is available. The room decides who saves;
 * this class turns that into the sync's standby, records a peer's `saved`,
 * registers this device's key when it is an editor not yet listed (rule 10),
 * rotates the room when someone is removed (rule 11), and makes automatic
 * versions only when it is the saver or alone (rule 9).
 */
class Session implements ProjectSession {
  private readonly blobs: Map<string, Uint8Array>;
  private aux: ReadonlyMap<string, Uint8Array>;
  private prefetch: readonly string[];
  /** The remote link every local save writes; the sync service changes it through storeLink. */
  private remote: StoredProject['remote'];
  private readonly sync: RemoteSync;
  /** Null when no relay is configured. */
  private readonly collab: CollabSession | null = null;
  private deviceKey: Uint8Array | null = null;
  /** A run of the sync read the remote file in this session (decision 5: joining starts from Drive). */
  private readRemote = false;
  private registering = false;
  /** This browser lacks the algorithms: collaboration stays off. */
  private cryptoMissing = false;
  private lastCanSave: boolean | null = null;
  private collabState: CollabState = COLLAB_OFF;
  private readonly collabListeners = new Set<(s: CollabState) => void>();
  private authOff: (() => void) | null = null;
  private versionTimer: Timer | null = null;
  private changedSinceVersion = false;
  private plan: CompilePlan | undefined;
  private pdf: Uint8Array | null = null;
  private synctex: Uint8Array | null = null;
  /** This device's compile choices for this project (M4d): saved with it, never in the document. */
  private choices: CompileChoices;

  private state: CompileState = { status: 'idle' };
  private readonly listeners = new Set<(s: CompileState) => void>();
  private autoCompile = true;
  private compileTimer: Timer | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private engineReady = false;

  private saveTimer: Timer | null = null;
  private dirty = false;
  /** Settles when every save started so far has settled; never rejects. */
  private saving: Promise<void> = Promise.resolve();
  private saveSeq = 0;
  private saveState: SaveState = { status: 'saved' };
  private readonly saveListeners = new Set<(s: SaveState) => void>();

  private closed = false;
  private closing: Promise<void> | null = null;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeReview: () => void;
  private readonly unsubscribeChat: () => void;
  /** M4i: the chat part (the document, or a part this version cannot read). */
  private readonly chatPart: ChatPart;
  readonly chat: SessionChat;
  readonly history: SessionHistory;
  readonly review: SessionReview;
  readonly locate: SessionLocate;
  readonly references: SessionReferences;
  readonly index: SessionIndex;
  readonly spelling: SessionSpelling;
  /** The settings a compile reads, as last seen: a change of the others (the spell check language) compiles nothing. */
  private compiledSettings: string;

  constructor(
    private readonly ports: Ports,
    readonly id: string,
    readonly document: ProjectDocument,
    stored: StoredProject,
  ) {
    this.blobs = new Map(stored.blobs);
    this.aux = new Map(stored.aux);
    this.prefetch = [...stored.prefetch];
    this.remote = stored.remote ? { ...stored.remote } : null;
    // A record saved before M4d has no compile field: both false.
    this.choices = { stopOnFirstError: stored.compile?.stopOnFirstError === true, draft: stored.compile?.draft === true };
    // A record saved before M4i has no chat: an empty one.
    this.chatPart = new ChatPart(chatFactoryOf(ports), stored.chat);
    this.locate = new SessionLocate({
      archive: ports.archive,
      hasText: (path) => document.listFiles().get(path)?.kind === 'text',
      schedule: (task) => {
        setTimeout(task, 0);
      },
    });
    this.sync = new RemoteSync(
      ports,
      {
        document,
        chat: this.chatPart,
        blobs: this.blobs,
        addBlobs: (blobs) => {
          for (const [hash, bytes] of blobs) if (!this.blobs.has(hash)) this.blobs.set(hash, bytes.slice());
        },
        storeLink: (link) => this.storeLink(link),
        merged: () => this.history.check(),
        accessChanged: (access) => this.accessChanged(access),
        roleKnown: () => this.collabChanged(),
        uploaded: (revision, fp) => this.uploaded(revision, fp),
      },
      this.remote,
      { access: stored.access },
    );
    this.sync.onState((s) => this.syncStateChanged(s));
    if (ports.transport.relayCount > 0) {
      this.collab = new CollabSession(
        {
          document,
          chat: this.chatPart.doc,
          crypto: ports.crypto,
          transport: ports.transport,
          now: () => ports.now(),
          role: () => this.getRole(),
          canSave: () => this.canSave(),
          hasBlob: (hash) => this.blobs.has(hash),
          blob: (hash) => this.blobs.get(hash),
          addBlob: (hash, bytes) => this.blobArrived(hash, bytes),
          peerSaved: (revision, fp) => {
            if (this.getRole() === 'editor') this.sync.recordSaved(revision, fp);
          },
          rereadAccess: (urgent) => this.sync.refreshAccess(urgent),
          changed: () => this.collabChanged(),
          applied: () => this.remoteApplied(),
        },
      );
      this.authOff = ports.auth.onState(() => {
        this.noteCanSave();
        this.collabChanged();
      });
    }
    this.history = new SessionHistory({
      document,
      role: () => this.getRole(),
      hasBlob: (hash) => this.blobs.has(hash),
      recordVersion: (label) => this.recordVersion(label),
      labelled: () => {
        this.markDirty();
        this.sync.noteChange();
      },
      assertOpen: () => this.assertOpen(),
    });
    this.review = new SessionReview({
      document,
      role: () => this.getRole(),
      account: () => this.author() ?? null,
      now: () => ports.now(),
      assertOpen: () => this.assertOpen(),
    });
    this.references = new SessionReferences({
      document,
      source: ports.references,
      role: () => this.getRole(),
      author: () => this.review.author(),
      now: () => ports.now(),
      assertOpen: () => this.assertOpen(),
    });
    // The project index (M4e): built in tasks after the editor opens, then one file at a time after a pause (project-index.ts).
    this.index = new SessionIndex({
      document,
      references: this.references,
      schedule: (task) => {
        setTimeout(task, 0);
      },
    });
    // The spell check (M4f): nothing is loaded until the editor switches it on (spelling.ts).
    this.spelling = new SessionSpelling({
      document,
      ...spellingPorts(ports),
      role: () => this.getRole(),
      assertOpen: () => this.assertOpen(),
    });
    this.chat = new SessionChat({
      part: this.chatPart,
      role: () => this.getRole(),
      account: () => {
        const s = ports.auth.getState();
        return 'account' in s ? s.account : null;
      },
      now: () => ports.now(),
      newId: () => ports.newId(),
      readMark: () => readMarkOf(ports.store, id),
      setReadMark: (mark) => setReadMarkOf(ports.store, id, mark),
      assertOpen: () => this.assertOpen(),
    });
    // The chat (M4i) is saved and uploaded like any change, here, from a collaborator or from Drive; it is not content:
    // it compiles nothing, makes no version and tells the history nothing.
    this.unsubscribeChat = this.chatPart.doc.onChange(() => {
      if (this.closed) return;
      this.markDirty();
      this.sync.noteChange();
    });
    this.compiledSettings = compileSettingsKey(document);
    this.unsubscribe = document.onChange((e) => {
      if (e.paths.size === 0 && !e.settings) return;
      this.markDirty();
      this.sync.noteChange();
      this.noteVersionChange();
      const settings = compileSettingsKey(document);
      const compiles = e.paths.size > 0 || settings !== this.compiledSettings;
      this.compiledSettings = settings;
      if (this.autoCompile && compiles) this.scheduleCompile();
    });
    // Review data (M4b) is saved and uploaded like any change, here, from a collaborator or from Drive; it compiles nothing.
    this.unsubscribeReview = document.review.onChange(() => {
      if (this.closed) return;
      this.markDirty();
      this.sync.noteChange();
    });
  }

  /** Starts the remote sync of a linked project and loads the device key; called once the session is built. */
  startSync(): void {
    this.sync.start();
    if (!this.collab) return;
    this.ports.crypto.deviceKey().then(
      (key) => {
        if (this.closed) return;
        this.deviceKey = key;
        this.collab?.setDeviceKey(key);
        this.maybeJoin();
      },
      () => {
        // No AES-GCM or Ed25519 here: collaboration stays off, editing and Drive saves go on.
        this.cryptoMissing = true;
        this.collabChanged();
      },
    );
    this.collabChanged();
  }

  getCompileState(): CompileState {
    return this.state;
  }

  onCompileState(listener: (s: CompileState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSaveState(): SaveState {
    return this.saveState;
  }

  onSaveState(listener: (s: SaveState) => void): () => void {
    this.saveListeners.add(listener);
    return () => {
      this.saveListeners.delete(listener);
    };
  }

  // --- remote sync and versions ---

  getSyncState(): SyncState {
    return this.sync.getState();
  }

  onSyncState(listener: (s: SyncState) => void): () => void {
    return this.sync.onState(listener);
  }

  linkToRemote(): Promise<void> {
    return this.sync.linkToRemote();
  }

  unlinkFromRemote(): Promise<void> {
    return this.sync.unlinkFromRemote();
  }

  syncNow(): Promise<void> {
    return this.sync.syncNow();
  }

  createVersion(label?: string): VersionInfo {
    this.assertOpen();
    return this.recordVersion(label);
  }

  // --- collaboration ---

  /** Viewer once a remote answer said canEdit false; editor otherwise (an unlinked project, or not known yet). */
  getRole(): ProjectRole {
    return this.sync.getCanEdit() === false ? 'viewer' : 'editor';
  }

  getCollabState(): CollabState {
    return this.collabState;
  }

  onCollabState(listener: (s: CollabState) => void): () => void {
    this.collabListeners.add(listener);
    return () => {
      this.collabListeners.delete(listener);
    };
  }

  isShared(): boolean {
    return this.sync.getAccess() !== null;
  }

  async enableSharing(): Promise<void> {
    this.assertOpen();
    const link = this.sync.getLink();
    if (!link) throw new Error('save the project to Google Drive before sharing it');
    if (this.getRole() === 'viewer') throw new Error('a viewer cannot turn sharing on');
    if (this.sync.getAccess()) return;
    const email = this.accountEmail();
    if (email === null) throw new RemoteAuthError('sign in before sharing');
    const key = this.deviceKey ?? (await this.ports.crypto.deviceKey());
    this.assertOpen();
    if (this.sync.getAccess()) return;
    this.deviceKey ??= key;
    this.collab?.setDeviceKey(key);
    const access: ProjectAccess = {
      ...newRoom(this.ports),
      epoch: 1,
      editors: [{ publicKey: toBase64url(key), email, addedAt: this.ports.now() }],
      removed: [],
    };
    await this.changeAccess(access);
  }

  people(): Promise<SharePerson[]> {
    return this.ports.sharing.people(this.remoteId());
  }

  async invite(email: string, role: ShareRole): Promise<SharePerson> {
    this.assertOpen();
    const remoteId = this.remoteId();
    if (!this.sync.getAccess()) await this.enableSharing();
    return this.ports.sharing.invite(remoteId, email, role);
  }

  async setPersonRole(personId: string, role: ShareRole): Promise<SharePerson> {
    this.assertOpen();
    const person = await this.ports.sharing.setRole(this.remoteId(), personId, role);
    if (role === 'viewer') await this.rotate(person.email);
    return person;
  }

  async removePerson(personId: string): Promise<void> {
    this.assertOpen();
    const remoteId = this.remoteId();
    const person = (await this.ports.sharing.people(remoteId)).find((p) => p.id === personId) ?? null;
    // The provider first: until it agrees, nothing changes here.
    await this.ports.sharing.remove(remoteId, personId);
    await this.rotate(person?.email ?? null);
  }

  private remoteId(): string {
    const link = this.sync.getLink();
    if (!link) throw new Error('the project is not saved to Google Drive');
    return link.remoteId;
  }

  private accountEmail(): string | null {
    const s = this.ports.auth.getState();
    return s.status === 'signed-in' || s.status === 'expired' ? s.account.email : null;
  }

  /**
   * Rule 11: that person's keys out (into `removed`), a new room id and key,
   * epoch plus one, uploaded now. On success the upload hook sends `moved` in
   * the old room and joins the new one.
   */
  private async rotate(email: string | null): Promise<void> {
    const access = this.sync.getAccess();
    if (!access) return;
    const now = this.ports.now();
    const removed = access.editors.filter((e) => sameEmail(e.email, email)).map((e) => ({ publicKey: e.publicKey, at: Math.max(now, e.addedAt + 1) }));
    const next = mergeAccess(access, { ...newRoom(this.ports), epoch: access.epoch + 1, editors: [], removed });
    await this.changeAccess(next);
  }

  /** An access list changed here: stored, uploaded now; rejects when the upload did not succeed. */
  private async changeAccess(access: ProjectAccess): Promise<void> {
    this.markDirty();
    await this.sync.setAccess(access);
    this.collabChanged();
    const failure = syncFailure(this.sync.getState());
    if (failure) throw failure;
    this.maybeJoin();
  }

  /** An editor with a token, whose sync is not waiting for a sign-in. */
  private canSave(): boolean {
    return this.getRole() === 'editor' && this.ports.auth.token() !== null && this.sync.getState().status !== 'needs-sign-in';
  }

  /** Joins the room once everything it needs is there: an access list read from Drive in this session, a known role, the device key. */
  private maybeJoin(): void {
    const collab = this.collab;
    const access = this.sync.getAccess();
    if (!collab || this.closed || collab.isLost() || !access || !this.readRemote || !this.deviceKey) return;
    if (this.sync.getCanEdit() === null) return;
    if (this.getRole() === 'editor') this.register(access, this.deviceKey);
    if (!collab.isJoined()) {
      const s = this.ports.auth.getState();
      const name = 'account' in s ? (s.account.name ?? s.account.email) : 'Anonymous';
      this.document.presence.setUser({ name, color: presenceColor('account' in s ? s.account.email : collab.sessionId) });
      collab.join(access);
    }
    this.collabChanged();
  }

  /** Rule 10: an editor not listed adds its device key with the account's email and uploads. */
  private register(access: ProjectAccess, key: Uint8Array): void {
    const publicKey = toBase64url(key);
    if (this.registering || access.editors.some((e) => e.publicKey === publicKey)) return;
    const email = this.accountEmail();
    if (email === null) return;
    this.registering = true;
    const next = mergeAccess(access, { ...access, editors: [{ publicKey, email, addedAt: this.ports.now() }], removed: [] });
    this.markDirty();
    void this.sync.setAccess(next).finally(() => {
      this.registering = false;
    });
  }

  /** A merge with the remote file changed the access list: new keys, maybe a new room. */
  private accessChanged(access: ProjectAccess | null): void {
    if (!this.collab) return;
    if (!access) {
      void this.collab.leave();
      return;
    }
    this.collab.setAccess(access);
    // After a rotation by someone else this device's key may need listing again (it is, unless removed).
    if (this.readRemote && this.deviceKey && this.getRole() === 'editor') this.register(access, this.deviceKey);
  }

  /** An upload went through: tell the room, and move rooms when the uploaded list names a new one. */
  private uploaded(revision: string, fp: string): void {
    const collab = this.collab;
    const access = this.sync.getAccess();
    if (!collab) return;
    if (access && collab.isJoined() && collab.roomId() !== access.roomId) {
      void collab.moveTo(access).then(() => collab.saved(revision, fp));
      return;
    }
    collab.saved(revision, fp);
  }

  private syncStateChanged(s: SyncState): void {
    if (this.closed) return;
    if ((s.status === 'synced' || s.status === 'pending') && !this.readRemote && this.sync.getCanEdit() !== null) {
      this.readRemote = true;
      this.maybeJoin();
    }
    if (s.status === 'error' && s.reason === 'remote-gone' && this.sync.getAccess() && this.collab) {
      // The room moved away from this account, or the file is gone: leave the room for good.
      this.collab.lose();
    }
    this.noteCanSave();
    this.collabChanged();
  }

  /** Rule 5: an editor announces when canSave changes (a token came or went, a sign-in is needed). */
  private noteCanSave(): void {
    const now = this.canSave();
    if (now === this.lastCanSave) return;
    this.lastCanSave = now;
    this.collab?.canSaveChanged();
  }

  /** Who saves decides the sync's standby; the collaboration state goes to the listeners when it changed. */
  private collabChanged(): void {
    if (this.closed) return;
    const collab = this.collab;
    const access = this.sync.getAccess();
    this.sync.setStandby(collab !== null && collab.isJoined() && collab.saver() === 'peer');
    let next: CollabState;
    if (!collab || this.cryptoMissing || !access || !this.sync.getLink()) next = collab?.isLost() ? { status: 'access-lost' } : COLLAB_OFF;
    else if (collab.isLost()) next = { status: 'access-lost' };
    else if (!collab.isJoined()) next = { status: 'connecting' };
    else next = collab.state();
    if (JSON.stringify(next) === JSON.stringify(this.collabState)) return;
    this.collabState = next;
    for (const listener of [...this.collabListeners]) listener(next);
  }

  /** Rule 9: in a room, only the saver makes automatic versions; a viewer makes none. */
  private makesVersions(): boolean {
    if (this.getRole() === 'viewer') return false;
    const collab = this.collab;
    return !collab || !collab.isJoined() || !collab.knowsPeer() || collab.saver() === 'me';
  }

  /** A binary arrived through the room: kept, saved locally, and compiled with. */
  private blobArrived(hash: string, bytes: Uint8Array): void {
    if (this.closed || this.blobs.has(hash)) return;
    this.blobs.set(hash, bytes.slice());
    this.markDirty();
    if (this.autoCompile) this.scheduleCompile();
  }

  async addBinary(path: string, bytes: Uint8Array): Promise<void> {
    this.assertOpen();
    const normalized = normalizePath(path);
    const copy = bytes.slice();
    const hash = await this.ports.crypto.sha256Hex(copy);
    this.assertOpen();
    this.blobs.set(hash, copy);
    this.document.setBinary(normalized, hash, copy.length);
    // Rule 12: the others compile with it without waiting for a Drive save.
    this.collab?.offerBlob(hash);
  }

  readBinary(path: string): Uint8Array {
    const entry = this.document.listFiles().get(path);
    if (!entry || entry.kind !== 'binary') throw new Error(`no binary file at ${path}`);
    const bytes = this.blobs.get(entry.hash);
    if (!bytes) throw new Error(`missing content for ${path} (${entry.hash})`);
    return bytes.slice();
  }

  async exportZip(): Promise<Uint8Array> {
    this.assertOpen();
    return this.ports.archive.zip(exportEntries(this.document, this.blobs));
  }

  // --- compile tools (M4d) ---

  wordCount(): WordCount {
    const texts = new Map<string, string>();
    for (const [path, entry] of this.document.listFiles()) if (entry.kind === 'text') texts.set(path, this.document.readText(path));
    const main = mainFileOf(this.document.getSettings().mainFile, texts);
    if (main === null) return { words: 0, headers: 0, captions: 0, inlineMath: 0, displayMath: 0, perFile: new Map(), missing: [] };
    return countWords(texts, main);
  }

  getCompileChoices(): CompileChoices {
    return { ...this.choices };
  }

  setCompileChoices(patch: Partial<CompileChoices>): void {
    this.assertOpen();
    const next: CompileChoices = {
      stopOnFirstError: patch.stopOnFirstError ?? this.choices.stopOnFirstError,
      draft: patch.draft ?? this.choices.draft,
    };
    if (next.stopOnFirstError === this.choices.stopOnFirstError && next.draft === this.choices.draft) return;
    this.choices = next;
    // Saved on this device now, like the remote link; the sync and the room never see it.
    this.dirty = true;
    this.save().catch(() => {});
    this.compileNow();
  }

  setAutoCompile(on: boolean): void {
    this.autoCompile = on;
    if (!on && this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
  }

  compileNow(): void {
    if (this.closed) return;
    if (this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
    this.requestCompile();
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    // save() reaches the store before the first await below: see save().
    if (this.dirty) await this.save();
    await this.saving;
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = this.doClose();
    return this.closing;
  }

  private async doClose(): Promise<void> {
    // Who saves, as the room saw it just before leaving (rule 9 and the last run below).
    const versions = this.makesVersions();
    const saverOrAlone = !this.collab || !this.collab.isJoined() || !this.collab.knowsPeer() || this.collab.saver() === 'me';
    this.closed = true;
    this.history.close();
    this.review.close();
    this.references.close();
    this.index.close();
    this.spelling.close();
    this.locate.close();
    this.chat.close();
    this.unsubscribeReview();
    this.unsubscribeChat();
    // The remote never delays close: the sync stops its timers and listeners and drops a run in flight.
    this.sync.close();
    this.authOff?.();
    this.authOff = null;
    this.listeners.clear();
    this.saveListeners.clear();
    this.collabListeners.clear();
    this.unsubscribe();
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.rerun = false;
    // A version of the changes since the last one; the flush below saves it. A
    // document that cannot record one must not stop close() from saving the changes.
    try {
      if (this.changedSinceVersion && versions) this.recordVersion();
    } catch {
      // The changes are still saved below; only the version is missing.
    }
    if (this.versionTimer !== null) clearTimeout(this.versionTimer);
    this.versionTimer = null;
    try {
      await this.running;
      // The room gets what waits in the send window and `leaving`; only crypto is awaited, never a relay.
      await this.collab?.close().catch(() => {});
      await this.flush();
    } finally {
      let last: FinalSync | null;
      try {
        last = this.lastRun(saverOrAlone);
      } catch {
        last = null;
      }
      this.document.destroy();
      this.chatPart.destroy();
      // Content not yet in Drive goes there in one last run that close() does not wait for.
      if (last) void runFinalSync(this.ports, last);
    }
  }

  /** What the last run after close needs, or null when it has nothing to do or may not run. */
  private lastRun(saverOrAlone: boolean): FinalSync | null {
    const link = this.sync.getLink();
    const access = this.sync.getAccess();
    if (!link || !saverOrAlone || this.getRole() === 'viewer' || this.ports.auth.token() === null) return null;
    const state = this.sync.getState();
    if (state.status === 'error' && state.reason === 'remote-gone') return null;
    if (this.sync.fingerprint() === link.syncedFingerprint) return null;
    return { id: this.id, state: this.document.encode(), blobs: referencedBlobs(this.document, this.blobs), link, access, canEdit: this.sync.getCanEdit(), chat: this.chatPart.bytes() };
  }

  // --- compile scheduling ---

  private scheduleCompile(): void {
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      this.requestCompile();
    }, COMPILE_DEBOUNCE_MS);
  }

  private requestCompile(): void {
    if (this.closed) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = this.compileOnce()
      .catch((error: unknown) => {
        // runCompile never throws; this catches failures reading the project itself.
        const message = error instanceof Error ? error.message : String(error);
        this.emit(this.doneState('latex-error', message, [{ severity: 'error', file: null, line: null, message }]));
      })
      .finally(() => {
        this.running = null;
        const again = this.rerun;
        this.rerun = false;
        // A pending debounce timer will start the next compile itself.
        if (again && !this.closed && this.compileTimer === null) this.requestCompile();
      });
  }

  private async compileOnce(): Promise<void> {
    const settings = this.document.getSettings();
    // A project that asks for LuaLaTeX is compiled with XeLaTeX; the stored setting is only read, never rewritten here.
    const { engine, replaced } = readEngine(settings.engine);
    const files = this.document.listFiles();
    const texts = new Map<string, string>();
    const sources = new Map<string, Uint8Array>();
    // Each text file goes to the engine in its own encoding; characters it cannot hold become "?".
    const warnings: Diagnostic[] = [];
    for (const [path, entry] of files) {
      if (entry.kind === 'text') {
        const text = this.document.readText(path);
        texts.set(path, text);
        const { bytes, unencodable } = encodeText(text, entry.encoding);
        sources.set(path, bytes);
        if (unencodable > 0) warnings.push(unencodableWarning(path, text, entry.encoding, unencodable));
      } else {
        const bytes = this.blobs.get(entry.hash);
        if (bytes) sources.set(path, bytes);
      }
    }

    const mainFile = mainFileOf(settings.mainFile, texts);
    if (mainFile === null) {
      this.emit(this.doneState('no-main-file', ''));
      return;
    }

    if (!this.engineReady) {
      try {
        this.emit({ status: 'loading-engine', loadedBytes: 0, totalBytes: null });
        await this.ports.compiler.warmUp((p) => {
          if (!this.closed) this.emit({ status: 'loading-engine', loadedBytes: p.loadedBytes, totalBytes: p.totalBytes });
        });
        if (this.closed) return;
        this.engineReady = true;
      } catch (error) {
        if (this.closed) return;
        const message = error instanceof Error ? error.message : String(error);
        const network = error instanceof CompilerNetworkError;
        this.emit(
          this.doneState(network ? 'network-error' : 'latex-error', message, network ? [] : [{ severity: 'error', file: null, line: null, message }]),
        );
        return;
      }
    }

    const out = await runCompile({
      compiler: this.ports.compiler,
      engine,
      mainFile,
      sources,
      aux: this.aux,
      prefetch: this.prefetch,
      plan: this.plan,
      previousPdf: this.pdf,
      previousSynctex: this.synctex,
      // The choices as they are when the compile starts; a change during it compiles again.
      options: { haltOnError: this.choices.stopOnFirstError, draft: this.choices.draft },
      onPass: (pass, pdf) => this.emit({ status: 'compiling', pass, pdf }),
      isCancelled: () => this.closed,
    });
    if (!out || this.closed) return;

    const auxChanged = out.aux !== this.aux;
    const prefetchChanged = out.prefetch.length !== this.prefetch.length;
    this.aux = out.aux;
    this.plan = out.plan;
    this.prefetch = out.prefetch;
    this.pdf = out.state.pdf;
    this.synctex = out.state.synctex;
    this.emit(
      // The note that the engine was replaced: once per compile (not per pass), before LaTeX's own messages.
      (replaced || warnings.length > 0) && out.state.status === 'done'
        ? { ...out.state, diagnostics: [...(replaced ? [engineReplacedWarning()] : []), ...out.state.diagnostics, ...warnings] }
        : out.state,
    );
    // After the result is shown: the SyncTeX data is read in later tasks (locate.ts).
    this.locate.shown(out.state.pdf, out.state.synctex, mainFile);
    if (auxChanged || prefetchChanged) this.markDirty();
  }

  private doneState(
    outcome: 'latex-error' | 'no-main-file' | 'network-error',
    log: string,
    diagnostics: Extract<CompileState, { status: 'done' }>['diagnostics'] = [],
  ): CompileState {
    return { status: 'done', outcome, pdf: this.pdf, pdfFresh: false, synctex: this.synctex, diagnostics, log, passes: 0, ms: 0 };
  }

  private emit(state: CompileState): void {
    if (this.closed) return;
    this.state = state;
    for (const listener of [...this.listeners]) listener(state);
  }

  // --- versions ---

  private noteVersionChange(): void {
    this.changedSinceVersion = true;
    if (this.versionTimer !== null || this.closed) return;
    this.versionTimer = setTimeout(() => {
      this.versionTimer = null;
      if (this.changedSinceVersion && !this.closed && this.makesVersions()) this.recordVersion();
    }, AUTO_VERSION_MS);
  }

  /**
   * Peers' updates were applied. A version or a label among them (say, a name
   * given on another device) is saved here and, by the saver, uploaded, even
   * when no file changed; and the history tells its listeners.
   */
  private remoteApplied(): void {
    if (this.closed || !this.history.check()) return;
    this.markDirty();
    this.sync.noteChange();
  }

  /** Who records a version: the account's name, or its email; nobody when signed out. */
  private author(): string | undefined {
    const s = this.ports.auth.getState();
    if (!('account' in s)) return undefined;
    return s.account.name !== null && s.account.name !== '' ? s.account.name : s.account.email;
  }

  /** Records a version now; a new one is saved locally and uploaded like any change. */
  private recordVersion(label?: string): VersionInfo {
    const last = this.document.listVersions().at(-1)?.id;
    const version = this.document.createVersion(this.ports.now(), label, this.author());
    this.changedSinceVersion = false;
    if (this.versionTimer !== null) clearTimeout(this.versionTimer);
    this.versionTimer = null;
    if (version.id !== last) {
      this.markDirty();
      this.sync.noteChange();
    }
    this.history.check();
    return version;
  }

  // --- remote link ---

  /** Stores the project with this link at once. Never rejects: a failed local save shows in the save state. */
  private storeLink(link: RemoteLink | null): Promise<void> {
    const wasLinked = this.remote !== null;
    this.remote = link ? { ...link } : null;
    // M4g: a device-only project just got its Drive file. Its key becomes 'remote:<id>', so its tags and flags move
    // with it, right after the link is stored (until then the list still knows it by its device key; a move cut short
    // is finished by the next ProjectList.load()).
    const moveKey = !wasLinked && link !== null ? () => moveProjectKey(this.ports, this.id, link.remoteId) : () => Promise.resolve();
    if (this.closed) return moveKey();
    this.dirty = true;
    return this.save().catch(() => {}).then(moveKey);
  }

  // --- autosave ---

  private markDirty(): void {
    this.dirty = true;
    if (this.closed) return;
    // An error stays visible until a save succeeds; 'saving' turns into 'unsaved' when it ends.
    if (this.saveState.status === 'saved') this.emitSave({ status: 'unsaved' });
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      // A failed autosave keeps the project dirty; the next change or flush() retries.
      this.save().catch(() => {});
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  /**
   * Hands the store a snapshot of the project before returning, even while an
   * earlier save is still running: at page hide no later task may run, so the
   * save must not wait for anything. The store applies overlapping saves in call
   * order, and each snapshot holds every change so far, so only the latest save
   * decides the save state.
   */
  private save(): Promise<void> {
    if (!this.dirty) return this.saving;
    this.dirty = false;
    const seq = ++this.saveSeq;
    this.emitSave({ status: 'saving' });
    let stored: Promise<void>;
    try {
      stored = this.ports.store.save(
        storedProject(this.ports, this.id, this.document, this.blobs, this.aux, this.prefetch, this.remote, this.sync.getAccess(), this.choices, this.chatPart.bytes()),
      );
    } catch (error) {
      stored = Promise.reject(error);
    }
    const done = stored.then(
      () => {
        if (seq === this.saveSeq) this.emitSave(this.dirty ? { status: 'unsaved' } : { status: 'saved' });
        this.sync.noteSaved();
      },
      (error: unknown) => {
        if (seq === this.saveSeq) {
          this.dirty = true;
          this.emitSave(saveError(error));
        }
        // A full local store does not hold up the remote copy.
        this.sync.noteSaved();
        throw error;
      },
    );
    this.saving = Promise.all([this.saving, done.catch(() => {})]).then(() => {});
    return done;
  }

  private emitSave(state: SaveState): void {
    this.saveState = state;
    if (this.closed) return;
    for (const listener of [...this.saveListeners]) listener(state);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('project session is closed');
  }
}

/** A store rejection named QuotaExceededError (IndexedDB, Cache API, localStorage) means the browser's storage is full. */
function saveError(error: unknown): SaveState {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  const message = error instanceof Error ? error.message : String(error);
  return { status: 'error', reason: name === 'QuotaExceededError' ? 'storage-full' : 'other', message };
}
