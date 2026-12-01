import {
  countWords,
  detectMainFile,
  encodeText,
  mergeAccess,
  normalizePath,
  presenceColor,
  toBase64url,
  type CompilePlan,
  type Diagnostic,
  type ProjectAccess,
  type TextEncoding,
  type WordCount,
} from '@core/domain';
import type { CollabState, CompileChoices, CompileState, Ports, ProjectRole, ProjectSession, SaveState, SyncState } from '../index';
import { abortable } from '../features/compile/abortable';
import { CompilerNetworkError } from '../features/compile/compiler-port';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError } from '../shared/ports/remote-store';
import { ProjectDeletedError } from '../shared/errors';
import { settledWithin } from '../shared/settled-within';
import type { SharePerson, ShareRole } from '../features/collab/sharing-port';
import type { ProjectDocument, VersionInfo } from '../shared/ports/project-document';
import type { StoredProject } from '../shared/ports/project-store';
import { CollabSession } from '../features/collab/collab';
import { SessionHistory } from '../features/history/history';
import { SessionReview } from '../features/review/review';
import { SessionReferences } from '../features/references/references';
import { SessionLocate } from '../features/locate/locate';
import { SessionIndex } from '../features/project-index/project-index';
import { SessionSpelling, spellingPorts } from '../features/spelling/spelling';
import { ChatPart, SessionChat } from '../features/chat/chat';
import { runCompile } from '../features/compile/compile-loop';
import { MAX_SAVE_ROUNDS, exportEntries, referencedBlobs, storedProject } from '../shared/project-storage/import-export';
import { RemoteSync } from '../features/drive-sync/sync';
import type { FinalSync, RemoteLink } from '../features/drive-sync/api';
import { copyProjectKey, moveProjectKey } from '../features/project-list/project-list';

/** The plan's timing constants. */
export const COMPILE_DEBOUNCE_MS = 500;
export const AUTOSAVE_DEBOUNCE_MS = 1000;
/** An automatic version at most this often, and only when something changed. */
export const AUTO_VERSION_MS = 600_000;
/** How long a closed session goes on waiting, from the leave on, for Drive to answer a removal. */
export const CLOSE_ANSWER_MS = 5_000;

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

/** The settings a compile depends on (all but the spell check language). */
function compileSettingsKey(document: ProjectDocument): string {
  const { name, mainFile, engine } = document.getSettings();
  return JSON.stringify([name, mainFile, engine]);
}

/** What the app that opens a session does for it. */
export interface SessionApp {
  /** "Save to Google Drive" (or "Save as a new file") stored its link, maybe after the session closed: the project list changed. */
  linkStored(): void;
  /** The one last Drive run after a session closed with changes not in Drive yet (runFinalSync). Never rejects. */
  finalSync(last: FinalSync): Promise<void>;
  /** Until this settles, something of a closed session is on its way to Drive: it counts as a last run does. */
  waits(run: Promise<unknown>): void;
}

export async function openSession(ports: Ports, id: string, app: SessionApp): Promise<ProjectSession> {
  const stored = await ports.store.load(id);
  if (!stored) throw new Error(`project not found: ${id}`);
  const session = new Session(ports, id, ports.documents.decode(stored.state), stored, app);
  session.startSync();
  return session;
}

/**
 * A project open in the editor. Owns the compile scheduling (debounce, one
 * compile at a time, one follow-up compile for edits made during a compile;
 * a stop ends the compile and drops what was due),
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
  /** When the person last chose where the project is saved, the choice `remote` is (StoredProject.linkChosenAt). */
  private linkChosenAt: number;
  /** The last such choice when the "Save to Google Drive" in flight began: a "Keep on this device" after it wins. */
  private linkBeganAt = 0;
  private readonly sync: RemoteSync;
  /** Null when no relay is configured. */
  private readonly collab: CollabSession | null = null;
  private deviceKey: Uint8Array | null = null;
  /** The run that read the remote file in this session (RemoteSync.hasRead) has been seen to end: the room was joined then, if there was one. */
  private readSeen = false;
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
  /** Aborted to end the compile in flight, whatever it waits for; null while none runs. */
  private cancel: AbortController | null = null;
  private rerun = false;
  private engineReady = false;

  private saveTimer: Timer | null = null;
  private dirty = false;
  /** Settles when every save started so far has settled; never rejects. */
  private saving: Promise<void> = Promise.resolve();
  private saveSeq = 0;
  /** The store's write counter for this project, as this session last read or wrote it (see SaveCheck). */
  private writes: number;
  /**
   * The counter of the last record this session itself wrote (null until it writes one). Unlike `writes`, a merge
   * never sets it: the urgent save's follow-up tells this session's own record from another writer's by it.
   */
  private wrote: number | null = null;
  /** The saves to the store, one after the other: each names the counter the one before it left. Never rejects. */
  private writing: Promise<void> = Promise.resolve();
  /**
   * Another writer's choice of where the project is saved that an urgent save of this session wrote over, until that
   * save's follow-up merges it back. A claim that runs meanwhile finds the record without it and keeps it as stored
   * first. Only one later than this session's: an earlier link is the one this session's replaces, or one its own
   * session is still claiming (a link counts as chosen once its claim is stored).
   */
  private erased: LinkChoice | null = null;
  /**
   * Settles when the store has answered every urgent save issued so far, so `erased` says what they wrote over. A
   * claim waits for it after its read: the store answers an urgent save after a read created later (its blobs take a
   * second transaction). Never rejects, and waits for no save's turn (`writing`), so a claim waiting for it cannot
   * wait for itself.
   */
  private urgentAnswers: Promise<void> = Promise.resolve();
  /** A save waiting for its turn; a save asked for meanwhile is this one (it takes its snapshot when it starts). */
  private nextSave: Promise<void> | null = null;
  /** Counts the snapshots handed to the store: a failed save leaves the project dirty unless a later one holds its changes. */
  private snapshots = 0;
  /**
   * The snapshot of a checked save that the store has not answered yet (null: none). Its transaction waits for a read,
   * and would be lost with the page: a flush meanwhile saves urgently, though nothing was changed since.
   */
  private unanswered: number | null = null;
  /** This session's name in the store's checks (SaveCheck.writer): its urgent saves hold what its checked ones hold. */
  private readonly writer = Symbol('project session');
  private saveState: SaveState = { status: 'saved' };
  /** A save was refused, and none with all changes was stored since. */
  private refusedSave = false;
  private readonly saveListeners = new Set<(s: SaveState) => void>();

  private closed = false;
  /** Removals (and roles taken down) that Drive has not answered yet; none rejects. */
  private readonly takingRights = new Set<Promise<void>>();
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
    private readonly app: SessionApp,
  ) {
    this.blobs = new Map(stored.blobs);
    this.aux = new Map(stored.aux);
    this.prefetch = [...stored.prefetch];
    this.remote = stored.remote ? { ...stored.remote } : null;
    this.linkChosenAt = stored.linkChosenAt ?? 0;
    this.writes = stored.writes ?? 0;
    // A record saved before M4d has no compile field: both false.
    this.choices = { stopOnFirstError: stored.compile?.stopOnFirstError === true, draft: stored.compile?.draft === true };
    // A record saved before M4i has no chat: an empty one.
    this.chatPart = new ChatPart(ports.chats, stored.chat);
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
        storedLink: () => this.storedLink(),
        claimLink: async (link, known) => {
          const kept = await this.claimLink(link, known);
          try {
            this.app.linkStored();
          } catch {
            // A listener's own error: the link is stored all the same, and must not be taken for one that was not.
          }
          return kept;
        },
        merged: () => this.history.check(),
        accessChanged: (access, ownRoom) => this.accessChanged(access, ownRoom),
        inDrive: (access) => void this.moveIfRotated(access)?.catch(() => {}),
        roleKnown: () => {
          this.references.roleChanged();
          this.collabChanged();
        },
        uploaded: (revision, fp, access) => this.uploaded(revision, fp, access),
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
      shared: () => this.isShared(),
      listedEmail: () => this.listedEmail(),
      now: () => ports.now(),
      newId: () => ports.newId(),
      readMark: () => ports.store.readMark(id),
      setReadMark: (mark) => ports.store.setReadMark(id, mark),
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

  hasRefusedSave(): boolean {
    return this.refusedSave;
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

  hasUnsynced(): boolean {
    return this.takingRights.size > 0 || this.sync.hasUnsynced();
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

  /**
   * True once the project has a file on the remote. False while it is on this device only and
   * during its first upload, when the sync state already says "syncing": nothing can be asked
   * about the file yet.
   */
  isLinked(): boolean {
    return this.sync.getLink() !== null;
  }

  /** Rejects when the project has no remote file (see isLinked). Async on purpose: it must never throw to its caller. */
  async people(): Promise<SharePerson[]> {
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
    const asked = this.ports.sharing.setRole(this.remoteId(), personId, role);
    return role === 'viewer' ? this.takeRights(asked, (person) => person.email) : asked;
  }

  async removePerson(personId: string): Promise<void> {
    this.assertOpen();
    const remoteId = this.remoteId();
    const removal = async (): Promise<string | null> => {
      const person = (await this.ports.sharing.people(remoteId)).find((p) => p.id === personId) ?? null;
      await this.ports.sharing.remove(remoteId, personId);
      return person?.email ?? null;
    };
    await this.takeRights(removal(), (email) => email);
  }

  /**
   * The provider first: until it agrees, nothing changes here. In the same step as its answer the room rotates and the
   * new list is on its way to the device and to the file. A session closed meanwhile waits for the answer for a while
   * (CLOSE_ANSWER_MS), and the new list goes in a last run of its own; what is later than that, or what that run cannot
   * write, is in the stored record, and the next open writes it.
   */
  private async takeRights<T>(asked: Promise<T>, email: (answer: T) => string | null): Promise<T> {
    let written: Promise<void> = Promise.resolve();
    const answered = asked.then(async (answer) => {
      written = this.rotate(email(answer));
      written.catch(() => {});
      // Stored now, not after the autosave's pause: the page may go. With something typed, in a save of it; else alone,
      // so that a project deleted meanwhile does not come back by this answer.
      if (this.closed) await this.storeAccess();
      else if (this.dirty) this.save().catch(() => {});
      else void this.storeAccess();
      return answer;
    });
    const settled = answered.then(
      () => {},
      () => {},
    );
    this.takingRights.add(settled);
    try {
      const answer = await answered;
      await written;
      return answer;
    } finally {
      this.takingRights.delete(settled);
    }
  }

  /**
   * The access list into the record as stored, when nothing else of this session is to be saved (a closed session's
   * text is stored by the flushes of close()): a project deleted meanwhile stays deleted. Never rejects; what an open
   * session could not store goes with its next save.
   */
  private storeAccess(): Promise<void> {
    const run = this.writing.then(async () => {
      for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
        const access = this.sync.getAccess();
        const stored = await this.ports.store.load(this.id);
        // Deleted, or saved elsewhere since: the list belongs to the file it was made for.
        if (!access || !stored || stored.remote?.remoteId !== this.sync.getLink()?.remoteId) return;
        const result = await this.ports.store.save({ ...stored, access: stored.access ? mergeAccess(stored.access, access) : access }, { writes: stored.writes ?? 0 });
        // Nobody else wrote since this session did: the record is this session's last save with the list.
        if (result?.status === 'saved' && (stored.writes ?? 0) === this.writes) this.writes = this.wrote = result.writes;
        if (result?.status !== 'changed') return;
      }
      throw new Error('the project kept changing in another tab');
    });
    this.writing = run.catch(() => {
      if (!this.closed) this.markDirty();
    });
    return this.writing;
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
    await this.writeAccess(next);
  }

  /** An access list changed here: stored, uploaded now; rejects when the upload did not succeed. */
  private changeAccess(access: ProjectAccess): Promise<void> {
    this.markDirty();
    return this.writeAccess(access);
  }

  /** As changeAccess, for a caller that stores it itself (takeRights). */
  private async writeAccess(access: ProjectAccess): Promise<void> {
    const written = this.sync.setAccess(access);
    // A rotation counts from now on, not from the upload's answer: the keys it removes are not trusted any more.
    this.notePending();
    await written;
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
    // Decision 5: joining starts from Drive, whether what is here could be written there or not.
    if (!collab || this.closed || collab.isLost() || !access || !this.sync.hasRead() || !this.deviceKey) return;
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

  /** The email the access list gives this device's key, which is how the others check what it signs; null when it gives none. */
  private listedEmail(): string | null {
    const access = this.sync.getAccess();
    if (!access || !this.deviceKey) return null;
    const publicKey = toBase64url(this.deviceKey);
    return access.editors.find((e) => e.publicKey === publicKey)?.email ?? null;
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
    // setAccess never rejects; the catch only keeps a surprise from going unhandled.
    void this.sync
      .setAccess(next)
      .catch(() => {})
      .finally(() => {
        this.registering = false;
      });
  }

  /** A merge with the remote file changed the access list: new keys, maybe a new room. */
  private accessChanged(access: ProjectAccess | null, ownRoom = false): void {
    // A closing session still merges what another writer stored (save()), but its room is gone.
    if (!this.collab || this.closed) return;
    // No list, or one of a file that this session has not read: it is in no room until Drive has answered (decision 5).
    if (!access || !this.sync.hasRead()) {
      void this.collab.leave();
      return;
    }
    // This device's rotation: the room stays until an answer shows that Drive holds it (moveIfRotated), where moveTo
    // sends `moved` into it. Moving now would say nothing there, and the editors in it would stay with the removed
    // person until their own Drive check.
    const rotating = ownRoom && this.collab.isJoined() && this.collab.roomId() !== access.roomId;
    if (rotating) this.notePending();
    else this.collab.setAccess(access);
    // After a rotation by someone else this device's key may need listing again (it is, unless removed).
    if (this.deviceKey && this.getRole() === 'editor') this.register(access, this.deviceKey);
    // Sharing turned on in another tab or on another device, after this session's first read of Drive.
    if (!this.collab.isJoined()) this.maybeJoin();
  }

  /**
   * Drive holds this access list. When it names a later room than the one joined, this device made that room (someone
   * else's is joined at the merge), and this is the answer that says it is in Drive, whether the upload's own or a
   * download after that one was lost: the session moves. Null when there is nothing to move to.
   */
  private moveIfRotated(inDrive: ProjectAccess): Promise<void> | null {
    const collab = this.collab;
    const epoch = collab?.epoch() ?? null;
    if (!collab || this.closed || epoch === null || collab.roomId() === inDrive.roomId) return null;
    const access = this.sync.getAccess();
    const sameRoom = access !== null && access.roomId === inDrive.roomId;
    // On equal epochs (two rotations at once) only the room both lists name is the one that stays.
    if (inDrive.epoch < epoch || (inDrive.epoch === epoch && !sameRoom)) return null;
    const move = collab.moveTo(sameRoom ? access : inDrive);
    // Another rotation may already be on its way after this one.
    this.notePending();
    return move;
  }

  /** An upload went through: tell the room, and move rooms when the list it wrote names a new one (a list changed here meanwhile is not in Drive yet). */
  private uploaded(revision: string, fp: string, access: ProjectAccess | null): void {
    const collab = this.collab;
    if (!collab) return;
    const move = access ? this.moveIfRotated(access) : null;
    if (!move) {
      collab.saved(revision, fp);
      return;
    }
    // A move that failed tells the room nothing; the room's own state shows it.
    void move.then(
      () => collab.saved(revision, fp),
      () => {},
    );
  }

  /** The room hears which access list is on its way to Drive, or that its write failed: the sync tries again later. */
  private notePending(): void {
    this.collab?.setPending(syncFailure(this.sync.getState()) ? null : this.sync.getAccess());
  }

  private syncStateChanged(s: SyncState): void {
    if (this.closed) return;
    this.notePending();
    if (!this.sync.hasRead()) this.readSeen = false;
    else if (!this.readSeen && s.status !== 'syncing' && this.sync.getCanEdit() !== null) {
      this.readSeen = true;
      this.maybeJoin();
    }
    if (s.status === 'error' && s.reason === 'remote-gone' && this.sync.getAccess() && this.collab) {
      // The room moved away from this account, or the file is gone: leave the room for good.
      this.collab.lose();
    }
    // A link taken from another writer's record brings its role without roleKnown.
    this.references.roleChanged();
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

  stopCompile(): void {
    if (this.closed || !this.cancel) return;
    // What is due already (an edit typed before, a follow-up) compiles with the next change or compileNow().
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.rerun = false;
    this.cancel.abort();
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    // The urgent save reaches the store before the first await below: see saveUrgent().
    if (this.dirty || this.unanswered === this.snapshots) await this.saveUrgent();
    await this.saving;
  }

  close(): Promise<void> {
    if (!this.closing) {
      // What is not in Drive yet counts for the question before the tab goes from now on, not from the last run on; a
      // first upload on its way, whose link is still stored after the close, until then.
      const unsynced = this.hasUnsynced();
      const linking = this.sync.linkInFlight();
      this.closing = this.doClose();
      if (unsynced) this.app.waits(this.closing);
      if (linking) this.app.waits(linking);
    }
    return this.closing;
  }

  private async doClose(): Promise<void> {
    // What the room holds back is applied before this session stops saving.
    this.collab?.applyHeld();
    // Who makes the version, as the room saw it just before leaving (rule 9).
    const versions = this.makesVersions();
    this.closed = true;
    // Drive has not answered a removal yet: a last run of its own waits for it, for a while, and the tab asks before it goes.
    const answers = this.takingRights.size > 0 ? settledWithin(Promise.all(this.takingRights), CLOSE_ANSWER_MS) : null;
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
    // The page has one engine: this project's compile leaves it now, so the next project's finds it free.
    this.cancel?.abort();
    // A version of the changes since the last one; the flushes below save it. A
    // document that cannot record one must not stop close() from saving the changes.
    try {
      if (this.changedSinceVersion && versions) this.recordVersion();
    } catch {
      // The changes are still saved below; only the version is missing.
    }
    if (this.versionTimer !== null) clearTimeout(this.versionTimer);
    this.versionTimer = null;
    // Stored now, in this task: the page may go while the room's goodbye below is sealed or waits for a relay.
    const stored = this.flush().catch(() => {});
    try {
      // No wait for the compile in flight, cancelled above: what it ends with is dropped, and nothing of it
      // may keep the flush and the last Drive run from happening.
      // The room gets what waits in the send window and `leaving`; only crypto is awaited, never a relay. The exception:
      // a rotation whose answer this session will not see is told to the room, with a second for a relay to open.
      await this.collab?.close(this.sync.getAccess()).catch(() => {});
      // What was merged while leaving; and a first flush that failed is tried again, and its error is close()'s.
      await stored;
      await this.flush();
    } finally {
      // Content not yet in Drive goes there in one last run that close() does not wait for, and that waits for no
      // answer. Whoever the saver is: the room may still count one whose tab or connection is gone, and what this session
      // was told is saved leaves nothing to write.
      const last = this.lastRun();
      const run = last ? this.app.finalSync(last) : Promise.resolve();
      let list: FinalSync | null = null;
      if (answers) {
        await answers;
        // The list without whoever Drive just removed, when that answer is here by now.
        list = this.sync.accessPending() ? this.lastRun() : null;
      }
      this.document.destroy();
      this.chatPart.destroy();
      if (list) this.app.waits(this.listRun(list, run));
    }
  }

  /**
   * The last run of an access list that came after the one of the content (`before`): after it, from the link it left.
   * None for a project deleted meanwhile.
   */
  private async listRun(list: FinalSync, before: Promise<void>): Promise<void> {
    await before;
    const stored = await this.ports.store.load(this.id).catch(() => undefined);
    if (stored === null) return;
    await this.app.finalSync(stored?.remote?.remoteId === list.link.remoteId ? { ...list, link: stored.remote } : list);
  }

  /** What the last run after close needs, or null when it has nothing to do, may not run or cannot be made. */
  private lastRun(): FinalSync | null {
    try {
      return this.finalContent();
    } catch {
      return null;
    }
  }

  private finalContent(): FinalSync | null {
    // The link as stored: the flush may have merged in a newer revision another session synced, which the run starts from.
    const link = this.remote;
    const access = this.sync.getAccess();
    if (!link || this.getRole() === 'viewer' || this.ports.auth.token() === null) return null;
    // Another file than this session synced, or none: another session saved the project elsewhere, or let the file go.
    if (this.sync.getLink()?.remoteId !== link.remoteId) return null;
    const state = this.sync.getState();
    if (state.status === 'error' && state.reason === 'remote-gone') return null;
    if (this.sync.fingerprint() === link.syncedFingerprint) return null;
    return { id: this.id, state: this.document.encode(), blobs: referencedBlobs(this.document, this.blobs), link, access, canEdit: this.sync.getCanEdit(), chat: this.chatPart.bytes(), after: this.sync.ended() };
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
    const cancel = new AbortController();
    this.cancel = cancel;
    this.running = this.compileOnce(cancel.signal)
      .catch((error: unknown) => {
        // runCompile never throws; this catches failures reading the project itself.
        const message = error instanceof Error ? error.message : String(error);
        this.emit(this.doneState('latex-error', message, [{ severity: 'error', file: null, line: null, message }]));
      })
      .finally(() => {
        this.running = null;
        this.cancel = null;
        const again = this.rerun;
        this.rerun = false;
        // A pending debounce timer will start the next compile itself.
        if (again && !this.closed && this.compileTimer === null) this.requestCompile();
      });
  }

  private async compileOnce(signal: AbortSignal): Promise<void> {
    const settings = this.document.getSettings();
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
        this.emit({ status: 'loading-engine', loadedBytes: 0, totalBytes: null, pdf: this.pdf });
        // A cancelled compile stops waiting; the engine goes on loading, for the page's next compile.
        await abortable(
          this.ports.compiler.warmUp((p) => {
            if (!signal.aborted) this.emit({ status: 'loading-engine', loadedBytes: p.loadedBytes, totalBytes: p.totalBytes, pdf: this.pdf });
          }),
          signal,
        );
        this.engineReady = true;
      } catch (error) {
        if (signal.aborted) {
          this.compileStopped(this.pdf, this.synctex, mainFile);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const network = error instanceof CompilerNetworkError;
        const state = this.doneState(network ? 'network-error' : 'latex-error', message, network ? [] : [{ severity: 'error', file: null, line: null, message }]);
        this.emit(network && error.appPartMissing ? { ...state, appPartMissing: true } : state);
        return;
      }
    }

    /** What the pane shows while this compile runs, with the SyncTeX data of that PDF. */
    let shown = { pdf: this.pdf, synctex: this.synctex };
    const out = await runCompile({
      compiler: this.ports.compiler,
      engine: settings.engine,
      mainFile,
      sources,
      aux: this.aux,
      prefetch: this.prefetch,
      plan: this.plan,
      previousPdf: this.pdf,
      previousSynctex: this.synctex,
      // The choices as they are when the compile starts; a change during it compiles again.
      options: { haltOnError: this.choices.stopOnFirstError, draft: this.choices.draft },
      onPass: (pass, pdf, synctex) => {
        shown = { pdf, synctex };
        this.emit({ status: 'compiling', pass, pdf });
        // A pass's PDF is shown before its compile ends; the locate data on hand is an older PDF's,
        // so jumps wait for the data this compile ends with (shown below).
        if (pdf !== this.pdf) this.locate.shown(pdf, null, mainFile);
      },
      signal,
    });
    if (!out || signal.aborted) {
      this.compileStopped(shown.pdf, shown.synctex, mainFile);
      return;
    }

    const auxChanged = out.aux !== this.aux;
    const prefetchChanged = out.prefetch.length !== this.prefetch.length;
    this.aux = out.aux;
    this.plan = out.plan;
    this.prefetch = out.prefetch;
    this.pdf = out.state.pdf;
    this.synctex = out.state.synctex;
    this.emit(
      warnings.length > 0 && out.state.status === 'done'
        ? { ...out.state, diagnostics: [...out.state.diagnostics, ...warnings] }
        : out.state,
    );
    // After the result is shown: the SyncTeX data is read in later tasks (locate.ts).
    this.locate.shown(out.state.pdf, out.state.synctex, mainFile);
    if (auxChanged || prefetchChanged) this.markDirty();
  }

  /**
   * The compile was cancelled. By stopCompile(): what the pane shows stays, also when it is a pass of this compile, so
   * an older PDF never returns; the aux files and the plan stay the last finished compile's. By close(): nothing.
   */
  private compileStopped(pdf: Uint8Array | null, synctex: Uint8Array | null, mainFile: string): void {
    if (this.closed) return;
    const pdfFresh = pdf !== this.pdf;
    this.pdf = pdf;
    this.synctex = synctex;
    // Ending the run ended the engine: the next compile loads it again, and says so.
    this.engineReady = false;
    this.emit({ status: 'stopped', pdf, pdfFresh });
    this.locate.shown(pdf, synctex, mainFile);
  }

  private doneState(
    outcome: 'latex-error' | 'no-main-file' | 'network-error',
    log: string,
    diagnostics: Extract<CompileState, { status: 'done' }>['diagnostics'] = [],
  ): Extract<CompileState, { status: 'done' }> {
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
    const before = this.remote;
    this.remote = link ? { ...link } : null;
    // Null only from "Keep on this device": the person's choice, later than any this session knows.
    if (!link) this.linkChosenAt = laterChoice(this.ports.now(), this.linkChosenAt);
    const keyFollows = () => this.keyFollows(before, link);
    if (this.closed) return keyFollows();
    this.dirty = true;
    return this.save().catch(() => {}).then(keyFollows);
  }

  /**
   * M4g: the project's key in the list is its Drive file's id, else its id on this device. A device-only project that
   * got its Drive file: its tags and flags move with it, right after the link is stored (until then the list still knows
   * it by its device key; a move cut short is finished by the next ProjectList.load()). One that let go of its file, or
   * got another: its tags and its place in the archive are kept under the new key too. Never rejects.
   */
  private keyFollows(from: RemoteLink | null, to: RemoteLink | null): Promise<void> {
    if (from?.remoteId === to?.remoteId) return Promise.resolve();
    if (from) return copyProjectKey(this.ports, `remote:${from.remoteId}`, to ? `remote:${to.remoteId}` : `local:${this.id}`);
    return to ? moveProjectKey(this.ports, this.id, to.remoteId) : Promise.resolve();
  }

  /**
   * The Drive link stored for this project now, read before "Save to Google Drive" creates a file: the dashboard or
   * another tab may have stored one since this session opened. A link to another file than this session's becomes
   * this session's (its sync takes it). Null when there is none, when the record cannot be read, and for one chosen
   * before this session's own choice (a file let go here, stored again by an older version of the app). Rejects with
   * ProjectDeletedError when the project was removed from the device.
   */
  private async storedLink(): Promise<RemoteLink | null> {
    this.linkBeganAt = this.linkChosenAt;
    let stored: StoredProject | null;
    try {
      stored = await this.ports.store.load(this.id);
    } catch {
      return null;
    }
    if (!stored) throw projectDeleted(this.id);
    const { remote, at } = choiceOf(stored);
    this.linkBeganAt = Math.max(this.linkChosenAt, at);
    if (!remote || at < this.linkChosenAt) return null;
    if (remote.remoteId !== this.remote?.remoteId) {
      this.remote = { ...remote };
      this.linkChosenAt = at;
    }
    return remote;
  }

  /**
   * Stores the link of a Drive file this session just created, unless the record holds a link to another file than
   * `known` (the gone one this link replaces): then the stored link stays, becomes this session's, and is returned.
   * Null when the person chose "Keep on this device" in another session since this link began. Compared and written in
   * one step (the write counter), after this session's own saves. An open session stores the whole project with the
   * link, as storeLink does; a closed one (closed while Drive created the file) puts the link into the record as
   * stored, since its flush saves its content. Either way without an access list: a new file starts unshared. When the
   * store fails, the session gives up the link it took for the claim, so no later save of its own carries it; an urgent
   * save issued before that (a close's flush or a hidden page's, while the claim wrote) may have stored it all the
   * same: then the link is kept. Otherwise it rejects with the store's error (ProjectDeletedError when the project was
   * removed from the device meanwhile, or one saying the link was not stored), and the file goes to Drive's trash.
   */
  private async claimLink(link: RemoteLink, known: string | null): Promise<RemoteLink | null> {
    const start: { remote: RemoteLink | null } = { remote: this.remote };
    const run = this.writing.then(() => this.claimStored(link, known, start));
    this.writing = run.then(
      () => {},
      () => {},
    );
    // A project deleted meanwhile is no failed save of what is here: the caller says what happened.
    const stored = run.then(
      () => {},
      (error: unknown) => {
        if (!(error instanceof ProjectDeletedError)) throw error;
      },
    );
    if (this.closed) stored.catch(() => {});
    else this.track(stored).catch(() => {});
    let failure: unknown = null;
    const claim = await run.catch((error: unknown) => {
      failure = error;
      return null;
    });
    if (claim) return claim.kept;
    // Given up first, then read: an urgent save issued from now on carries the link the session had before, and one
    // issued earlier has landed by the time this read runs (the store answers in the order saves were issued).
    if (this.remote?.remoteId === link.remoteId) this.remote = start.remote ? { ...start.remote } : null;
    const record = await this.ports.store.load(this.id).catch(() => null);
    if (record?.remote?.remoteId !== link.remoteId) throw failure ?? new Error('the Drive link could not be stored on this device');
    // An urgent save stored it: the record names this file, which must then stay in Drive.
    this.remote = { ...record.remote };
    if (!this.closed) {
      // That save held it as not chosen yet, and one issued since may have stored the link the session had before.
      this.linkChosenAt = laterChoice(this.ports.now(), this.linkChosenAt, record.linkChosenAt ?? 0);
      this.dirty = true;
      this.save().catch(() => {});
    }
    await this.keyFollows(start.remote, link);
    return link;
  }

  /**
   * The claim against the store: the link the record keeps. Null when the record changed every round; rejects when it
   * is gone (ProjectDeletedError) or the store fails. `start` gets the link the session held when the claim began,
   * before it takes the new one.
   */
  private async claimStored(link: RemoteLink, known: string | null, start: { remote: RemoteLink | null }): Promise<{ kept: RemoteLink | null } | null> {
    start.remote = this.remote;
    for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
      const stored = await this.ports.store.load(this.id);
      await this.urgentAnswers;
      if (!stored) throw projectDeleted(this.id);
      const theirs = choiceOf(stored);
      // What another writer chose last: the record's, or what an urgent save of this session wrote over (see `erased`),
      // whatever that save stored in its place (no link, the file this one replaces, or this new file, taken by a claim
      // whose write was then refused). It stays when it is a link to another file (it was stored first), or none and
      // chosen since this link began ("Keep on this device"); this session's new file then goes to Drive's trash.
      const last = this.erased && this.erased.at > theirs.at ? this.erased : theirs;
      const stays = last.remote
        ? last.remote.remoteId !== link.remoteId && last.remote.remoteId !== known && last.at >= this.linkBeganAt
        : last.at > this.linkBeganAt;
      if (stays && last === theirs) {
        this.remote = theirs.remote;
        this.linkChosenAt = theirs.at;
        return { kept: theirs.remote && { ...theirs.remote } };
      }
      const target: LinkChoice = stays ? last : { remote: link, at: laterChoice(this.ports.now(), this.linkChosenAt, last.at) };
      let result: Awaited<ReturnType<typeof this.ports.store.save>>;
      // The session takes the link before the write is issued: an urgent save (close, page hide) issued while it runs
      // lands after it and must carry the link too, or it writes the record back without it. It counts as chosen
      // (linkChosenAt) once it is stored: another session that meets it in the record before that keeps its own.
      this.remote = target.remote && { ...target.remote };
      if (this.closed) {
        // A new file starts unshared: the stored access list belongs to the file this link replaces.
        const access = stays && target.remote ? stored.access : null;
        result = await this.ports.store.save({ ...stored, remote: target.remote && { ...target.remote }, access, linkChosenAt: target.at }, { writes: stored.writes ?? 0, writer: this.writer });
        // Nobody else wrote since this session did: the record is this session's last save with the link.
        if (result?.status === 'saved' && (stored.writes ?? 0) === this.writes) this.writes = this.wrote = result.writes;
      } else {
        result = await this.saveWithLink(stored, target);
      }
      if (result?.status === 'changed') continue;
      if (result?.status === 'gone') throw projectDeleted(this.id);
      this.linkChosenAt = target.at;
      if (target.remote) await this.keyFollows(start.remote, target.remote);
      return { kept: target.remote && { ...target.remote } };
    }
    return null;
  }

  /**
   * The whole project with this link, checked against the record as just loaded: what another writer saved since this
   * session did is merged in first, as a save does. The stored content and the link's fingerprint then agree.
   */
  private async saveWithLink(stored: StoredProject, link: LinkChoice): Promise<Awaited<ReturnType<typeof this.ports.store.save>>> {
    // A link that is not stored leaves nothing to save that was not there before: what is merged in below is stored
    // already, and a project deleted meanwhile must not be put back by the close of a session in which nothing was typed.
    const wasDirty = this.dirty;
    if ((stored.writes ?? 0) !== this.writes) {
      // Not its access list: that belongs to the file this new one replaces, and a new file starts unshared.
      this.absorb({ ...stored, access: null });
      this.writes = stored.writes ?? 0;
    }
    // After the merge, which may have taken the stored link: the session holds this one from now on (see claimStored).
    this.remote = link.remote && { ...link.remote };
    this.dirty = false;
    const taken = this.snapshots + 1;
    let result: Awaited<ReturnType<typeof this.ports.store.save>>;
    try {
      const issued = this.ports.store.save(this.snapshot(link.at), { writes: this.writes, writer: this.writer });
      if (wasDirty) this.unanswered = taken;
      result = await issued;
    } catch (error) {
      if (taken === this.snapshots && wasDirty) this.dirty = true;
      throw error;
    } finally {
      this.unanswered = null;
    }
    if (result?.status === 'saved') this.writes = this.wrote = result.writes;
    else if (result && wasDirty) this.dirty = true;
    return result;
  }

  // --- autosave ---

  private markDirty(): void {
    this.dirty = true;
    if (this.closed) return;
    // An error stays visible until the next save starts; 'saving' turns into 'unsaved' when it ends.
    if (this.saveState.status === 'saved') this.emitSave({ status: 'unsaved' });
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      // A failed autosave keeps the project dirty; the next change or flush() retries.
      this.save().catch(() => {});
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  /**
   * Saves the project, checked against the store's write counter: another writer of the record (another tab, the
   * dashboard's rename or "Save to Google Drive") that saved since this session last read or wrote it is merged in
   * first (mergeStored), so neither drops what the other saved. One save at a time, in call order; a save asked for
   * while one waits is that one. Not for page hide (the store reads before it writes): flush() saves urgently.
   */
  private save(): Promise<void> {
    if (!this.dirty) return this.saving;
    if (this.nextSave) return this.nextSave;
    const run = this.writing.then(() => {
      this.nextSave = null;
      return this.saveChecked();
    });
    this.writing = run.catch(() => {});
    this.nextSave = this.track(run);
    return this.nextSave;
  }

  /**
   * Hands the store a snapshot of the project before returning, even while an earlier save is still running: at
   * page hide no later task may run, so this save must not wait for anything. The store writes it whatever the
   * counter, before this session's checked save that still waits for its read (which then counts as saved by it), and
   * gives back the record it replaced when another writer had saved since; while the page lives, that record is merged
   * in and the project saved again, checked.
   */
  private saveUrgent(): Promise<void> {
    this.dirty = false;
    const taken = this.snapshots + 1;
    const chosenAt = this.linkChosenAt;
    let issued: ReturnType<typeof this.ports.store.save>;
    try {
      issued = this.ports.store.save(this.snapshot(), { writes: this.writes, urgent: true, writer: this.writer });
    } catch (error) {
      issued = Promise.reject(error);
    }
    // Known as soon as the store answers, not when the follow-up's turn comes: a claim running meanwhile (chained
    // before the follow-up) must not take the record without this link for a record that never had one.
    let erased: LinkChoice | null = null;
    const answered = issued.then(
      (result) => {
        if (result?.status !== 'saved') return;
        const replaced = result.overwritten;
        // A record of this session itself never holds a later choice than the session.
        if (!replaced || (replaced.linkChosenAt ?? 0) <= this.linkChosenAt) return;
        erased = this.erased = choiceOf(replaced);
      },
      () => {},
    );
    this.urgentAnswers = Promise.all([this.urgentAnswers, answered]).then(() => {});
    const run = this.writing.then(
      () => issued,
      () => issued,
    ).then(
      async (result) => {
        // The record it replaced is merged in below, its link with it.
        if (erased && this.erased === erased) this.erased = null;
        if (!result || result.status !== 'saved') return;
        const own = this.wrote;
        this.writes = this.wrote = result.writes;
        // Null: the record had been removed and this save put it back (see putBack()). A record this session itself
        // wrote last (its earlier save was still running when this one was issued): nothing of another writer's. Not
        // `writes`: a merge that loaded another writer's record sets that one to the other writer's counter.
        if (!result.overwritten || result.overwritten.writes === own) {
          // A claim stored its link after this save took its snapshot, which holds that link as not chosen yet.
          if (this.linkChosenAt <= chosenAt) return;
          this.dirty = true;
          await this.saveChecked();
          return;
        }
        this.absorb(result.overwritten);
        // Its blobs are still stored: the record as it is now brings them, and the counter to save against.
        await this.mergeStored();
        this.dirty = true;
        await this.saveChecked();
      },
      (error: unknown) => {
        if (taken === this.snapshots) this.dirty = true;
        throw error;
      },
    );
    this.writing = run.catch(() => {});
    return this.track(run);
  }

  /** Saves until the store took the snapshot; merges what another writer stored in between. */
  private async saveChecked(): Promise<void> {
    for (let round = 1; this.dirty; round++) {
      this.dirty = false;
      const taken = this.snapshots + 1;
      let result: Awaited<ReturnType<typeof this.ports.store.save>>;
      try {
        const issued = this.ports.store.save(this.snapshot(), { writes: this.writes, writer: this.writer });
        this.unanswered = taken;
        result = await issued;
      } catch (error) {
        if (taken === this.snapshots) this.dirty = true;
        throw error;
      } finally {
        this.unanswered = null;
      }
      if (!result) return;
      if (result.status === 'saved') {
        this.writes = this.wrote = result.writes;
        return;
      }
      // Nothing was written.
      this.dirty = true;
      if (result.status === 'gone' || !(await this.mergeStored())) {
        await this.putBack();
        return;
      }
      if (round >= MAX_SAVE_ROUNDS) throw new Error(`the project kept changing in another tab during ${MAX_SAVE_ROUNDS} saves; the next change saves it again`);
    }
  }

  /** Loads the record another writer saved and merges it into this session; false when it is gone. */
  private async mergeStored(): Promise<boolean> {
    const stored = await this.ports.store.load(this.id);
    if (!stored) return false;
    this.absorb(stored);
    this.writes = stored.writes ?? 0;
    return true;
  }

  /**
   * Another writer's record merged into this session: the document (the tab then shows the other's text), the
   * blobs of both, the access list and the chat as a Drive pull merges them, and the Drive link (keptLink).
   * This device's compile choices, aux files and prefetch list stay this session's.
   */
  private absorb(stored: StoredProject): void {
    const kept = keptLink({ remote: this.remote, at: this.linkChosenAt }, choiceOf(stored));
    const moved = kept.remote?.remoteId !== this.remote?.remoteId;
    this.remote = kept.remote;
    this.linkChosenAt = kept.at;
    this.sync.absorbStored(stored, kept.remote, moved);
  }

  /**
   * The record was removed (deleted from the dashboard, in another tab) while this session has changes. It is put
   * back with them, as before the write counter existed: the only way to keep what was typed here after the delete.
   * Decided (formal review cx4): nothing typed is lost. A "Save to Google Drive" never puts it back (claimStored).
   */
  private async putBack(): Promise<void> {
    this.dirty = false;
    const taken = this.snapshots + 1;
    try {
      const result = await this.ports.store.save(this.snapshot());
      if (result?.status === 'saved') this.writes = this.wrote = result.writes;
    } catch (error) {
      if (taken === this.snapshots) this.dirty = true;
      throw error;
    }
  }

  private snapshot(linkChosenAt = this.linkChosenAt): StoredProject {
    this.snapshots++;
    return storedProject(this.ports, this.id, this.document, this.blobs, this.aux, this.prefetch, this.remote, this.sync.getAccess(), this.choices, this.chatPart.bytes(), linkChosenAt);
  }

  /** The save state for a save: only the latest one decides it. */
  private track(run: Promise<void>): Promise<void> {
    const seq = ++this.saveSeq;
    this.emitSave({ status: 'saving' });
    const done = run.then(
      () => {
        if (!this.dirty) this.refusedSave = false;
        if (seq === this.saveSeq) this.emitSave(this.dirty ? { status: 'unsaved' } : { status: 'saved' });
        this.sync.noteSaved();
      },
      (error: unknown) => {
        this.refusedSave = true;
        if (seq === this.saveSeq) this.emitSave(saveError(error));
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

/** Where a project is saved (its Drive file, or null: this device only) and when the person chose it (0: not known). */
interface LinkChoice {
  remote: RemoteLink | null;
  at: number;
}

function projectDeleted(id: string): ProjectDeletedError {
  return new ProjectDeletedError(`the project was deleted from this device: ${id}`);
}

function choiceOf(stored: StoredProject): LinkChoice {
  return { remote: stored.remote ? { ...stored.remote } : null, at: stored.linkChosenAt ?? 0 };
}

/** The time of a choice made now: after every one known, also when the clock was set back since. */
function laterChoice(now: number, ...known: readonly number[]): number {
  return Math.max(now, ...known.map((at) => at + 1));
}

/**
 * The Drive link to store after merging another writer's record: never an older one over a newer one. For the same
 * file, the one synced last. For two files, or a file and none, the one the person chose last; when neither is known
 * to be later, a link before none, and of two files this session's (it was stored before the other's).
 */
function keptLink(mine: LinkChoice, theirs: LinkChoice): LinkChoice {
  const at = Math.max(mine.at, theirs.at);
  if (mine.remote && theirs.remote?.remoteId === mine.remote.remoteId) {
    return { remote: theirs.remote.syncedAt > mine.remote.syncedAt ? theirs.remote : mine.remote, at };
  }
  if (mine.at !== theirs.at) return mine.at > theirs.at ? mine : theirs;
  return mine.remote || !theirs.remote ? mine : theirs;
}

/** A store rejection named QuotaExceededError (IndexedDB, Cache API, localStorage) means the browser's storage is full. */
function saveError(error: unknown): SaveState {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  const message = error instanceof Error ? error.message : String(error);
  return { status: 'error', reason: name === 'QuotaExceededError' ? 'storage-full' : 'other', message };
}
