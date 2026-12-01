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

export const COMPILE_DEBOUNCE_MS = 500;
export const AUTOSAVE_DEBOUNCE_MS = 1000;
export const AUTO_VERSION_MS = 600_000;
export const CLOSE_ANSWER_MS = 5_000;

type Timer = ReturnType<typeof setTimeout>;

const COLLAB_OFF: CollabState = { status: 'off' };

function mainFileOf(configured: string, texts: ReadonlyMap<string, string>): string | null {
  const text = texts.get(configured);
  return text !== undefined && detectMainFile(new Map([[configured, text]])) !== null ? configured : detectMainFile(texts);
}

const sameEmail = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

function newRoom(ports: Pick<Ports, 'crypto'>): { roomId: string; roomKey: string } {
  return { roomId: toBase64url(ports.crypto.randomBytes(24)), roomKey: toBase64url(ports.crypto.randomBytes(32)) };
}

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

export function unencodableMessage(count: number, encoding: TextEncoding): string {
  return `${count} character${count === 1 ? '' : 's'} cannot be written in ${encoding}, the encoding of this file, and ${count === 1 ? 'was' : 'were'} replaced with "?"`;
}

const UNENCODABLE = /^(\d+) characters? cannot be written in (utf-8|windows-1252), the encoding of this file, and (?:was|were) replaced with "\?"$/;

export function readUnencodable(message: string): { count: number; encoding: TextEncoding } | null {
  const m = UNENCODABLE.exec(message);
  return m ? { count: Number(m[1]), encoding: m[2] as TextEncoding } : null;
}

function unencodableWarning(path: string, text: string, encoding: TextEncoding, count: number): Diagnostic {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => encodeText(line, encoding).unencodable > 0);
  return { severity: 'warning', file: path, line: index >= 0 ? index + 1 : null, message: unencodableMessage(count, encoding) };
}

function compileSettingsKey(document: ProjectDocument): string {
  const { name, mainFile, engine } = document.getSettings();
  return JSON.stringify([name, mainFile, engine]);
}

export interface SessionApp {
  linkStored(): void;
  finalSync(last: FinalSync): Promise<void>;
  waits(run: Promise<unknown>): void;
}

export async function openSession(ports: Ports, id: string, app: SessionApp): Promise<ProjectSession> {
  const stored = await ports.store.load(id);
  if (!stored) throw new Error(`project not found: ${id}`);
  const session = new Session(ports, id, ports.documents.decode(stored.state), stored, app);
  session.startSync();
  return session;
}

class Session implements ProjectSession {
  private readonly blobs: Map<string, Uint8Array>;
  private aux: ReadonlyMap<string, Uint8Array>;
  private prefetch: readonly string[];
  private remote: StoredProject['remote'];
  private linkChosenAt: number;
  private linkBeganAt = 0;
  private readonly sync: RemoteSync;
  private readonly collab: CollabSession | null = null;
  private deviceKey: Uint8Array | null = null;
  private readSeen = false;
  private registering = false;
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
  private choices: CompileChoices;

  private state: CompileState = { status: 'idle' };
  private readonly listeners = new Set<(s: CompileState) => void>();
  private autoCompile = true;
  private compileTimer: Timer | null = null;
  private running: Promise<void> | null = null;
  private cancel: AbortController | null = null;
  private rerun = false;
  private engineReady = false;

  private saveTimer: Timer | null = null;
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();
  private saveSeq = 0;
  private writes: number;
  private wrote: number | null = null;
  private writing: Promise<void> = Promise.resolve();
  private erased: LinkChoice | null = null;
  private urgentAnswers: Promise<void> = Promise.resolve();
  private nextSave: Promise<void> | null = null;
  private snapshots = 0;
  private unanswered: number | null = null;
  private readonly writer = Symbol('project session');
  private saveState: SaveState = { status: 'saved' };
  private refusedSave = false;
  private readonly saveListeners = new Set<(s: SaveState) => void>();

  private closed = false;
  private readonly takingRights = new Set<Promise<void>>();
  private closing: Promise<void> | null = null;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeReview: () => void;
  private readonly unsubscribeChat: () => void;
  private readonly chatPart: ChatPart;
  readonly chat: SessionChat;
  readonly history: SessionHistory;
  readonly review: SessionReview;
  readonly locate: SessionLocate;
  readonly references: SessionReferences;
  readonly index: SessionIndex;
  readonly spelling: SessionSpelling;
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
    this.choices = { stopOnFirstError: stored.compile?.stopOnFirstError === true, draft: stored.compile?.draft === true };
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
          } catch {}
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
    this.index = new SessionIndex({
      document,
      references: this.references,
      schedule: (task) => {
        setTimeout(task, 0);
      },
    });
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
    this.unsubscribeReview = document.review.onChange(() => {
      if (this.closed) return;
      this.markDirty();
      this.sync.noteChange();
    });
  }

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

  isLinked(): boolean {
    return this.sync.getLink() !== null;
  }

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

  private async takeRights<T>(asked: Promise<T>, email: (answer: T) => string | null): Promise<T> {
    let written: Promise<void> = Promise.resolve();
    const answered = asked.then(async (answer) => {
      written = this.rotate(email(answer));
      written.catch(() => {});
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

  private storeAccess(): Promise<void> {
    const run = this.writing.then(async () => {
      for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
        const access = this.sync.getAccess();
        const stored = await this.ports.store.load(this.id);
        if (!access || !stored || stored.remote?.remoteId !== this.sync.getLink()?.remoteId) return;
        const result = await this.ports.store.save({ ...stored, access: stored.access ? mergeAccess(stored.access, access) : access }, { writes: stored.writes ?? 0 });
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

  private async rotate(email: string | null): Promise<void> {
    const access = this.sync.getAccess();
    if (!access) return;
    const now = this.ports.now();
    const removed = access.editors.filter((e) => sameEmail(e.email, email)).map((e) => ({ publicKey: e.publicKey, at: Math.max(now, e.addedAt + 1) }));
    const next = mergeAccess(access, { ...newRoom(this.ports), epoch: access.epoch + 1, editors: [], removed });
    await this.writeAccess(next);
  }

  private changeAccess(access: ProjectAccess): Promise<void> {
    this.markDirty();
    return this.writeAccess(access);
  }

  private async writeAccess(access: ProjectAccess): Promise<void> {
    const written = this.sync.setAccess(access);
    this.notePending();
    await written;
    this.collabChanged();
    const failure = syncFailure(this.sync.getState());
    if (failure) throw failure;
    this.maybeJoin();
  }

  private canSave(): boolean {
    return this.getRole() === 'editor' && this.ports.auth.token() !== null && this.sync.getState().status !== 'needs-sign-in';
  }

  private maybeJoin(): void {
    const collab = this.collab;
    const access = this.sync.getAccess();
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

  private listedEmail(): string | null {
    const access = this.sync.getAccess();
    if (!access || !this.deviceKey) return null;
    const publicKey = toBase64url(this.deviceKey);
    return access.editors.find((e) => e.publicKey === publicKey)?.email ?? null;
  }

  private register(access: ProjectAccess, key: Uint8Array): void {
    const publicKey = toBase64url(key);
    if (this.registering || access.editors.some((e) => e.publicKey === publicKey)) return;
    const email = this.accountEmail();
    if (email === null) return;
    this.registering = true;
    const next = mergeAccess(access, { ...access, editors: [{ publicKey, email, addedAt: this.ports.now() }], removed: [] });
    this.markDirty();
    void this.sync
      .setAccess(next)
      .catch(() => {})
      .finally(() => {
        this.registering = false;
      });
  }

  private accessChanged(access: ProjectAccess | null, ownRoom = false): void {
    if (!this.collab || this.closed) return;
    if (!access || !this.sync.hasRead()) {
      void this.collab.leave();
      return;
    }
    const rotating = ownRoom && this.collab.isJoined() && this.collab.roomId() !== access.roomId;
    if (rotating) this.notePending();
    else this.collab.setAccess(access);
    if (this.deviceKey && this.getRole() === 'editor') this.register(access, this.deviceKey);
    if (!this.collab.isJoined()) this.maybeJoin();
  }

  private moveIfRotated(inDrive: ProjectAccess): Promise<void> | null {
    const collab = this.collab;
    const epoch = collab?.epoch() ?? null;
    if (!collab || this.closed || epoch === null || collab.roomId() === inDrive.roomId) return null;
    const access = this.sync.getAccess();
    const sameRoom = access !== null && access.roomId === inDrive.roomId;
    if (inDrive.epoch < epoch || (inDrive.epoch === epoch && !sameRoom)) return null;
    const move = collab.moveTo(sameRoom ? access : inDrive);
    this.notePending();
    return move;
  }

  private uploaded(revision: string, fp: string, access: ProjectAccess | null): void {
    const collab = this.collab;
    if (!collab) return;
    const move = access ? this.moveIfRotated(access) : null;
    if (!move) {
      collab.saved(revision, fp);
      return;
    }
    void move.then(
      () => collab.saved(revision, fp),
      () => {},
    );
  }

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
      this.collab.lose();
    }
    this.references.roleChanged();
    this.noteCanSave();
    this.collabChanged();
  }

  private noteCanSave(): void {
    const now = this.canSave();
    if (now === this.lastCanSave) return;
    this.lastCanSave = now;
    this.collab?.canSaveChanged();
  }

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

  private makesVersions(): boolean {
    if (this.getRole() === 'viewer') return false;
    const collab = this.collab;
    return !collab || !collab.isJoined() || !collab.knowsPeer() || collab.saver() === 'me';
  }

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
    if (this.dirty || this.unanswered === this.snapshots) await this.saveUrgent();
    await this.saving;
  }

  close(): Promise<void> {
    if (!this.closing) {
      const unsynced = this.hasUnsynced();
      const linking = this.sync.linkInFlight();
      this.closing = this.doClose();
      if (unsynced) this.app.waits(this.closing);
      if (linking) this.app.waits(linking);
    }
    return this.closing;
  }

  private async doClose(): Promise<void> {
    this.collab?.applyHeld();
    const versions = this.makesVersions();
    this.closed = true;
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
    this.cancel?.abort();
    try {
      if (this.changedSinceVersion && versions) this.recordVersion();
    } catch {}
    if (this.versionTimer !== null) clearTimeout(this.versionTimer);
    this.versionTimer = null;
    const stored = this.flush().catch(() => {});
    try {
      await this.collab?.close(this.sync.getAccess()).catch(() => {});
      await stored;
      await this.flush();
    } finally {
      const last = this.lastRun();
      const run = last ? this.app.finalSync(last) : Promise.resolve();
      let list: FinalSync | null = null;
      if (answers) {
        await answers;
        list = this.sync.accessPending() ? this.lastRun() : null;
      }
      this.document.destroy();
      this.chatPart.destroy();
      if (list) this.app.waits(this.listRun(list, run));
    }
  }

  private async listRun(list: FinalSync, before: Promise<void>): Promise<void> {
    await before;
    const stored = await this.ports.store.load(this.id).catch(() => undefined);
    if (stored === null) return;
    await this.app.finalSync(stored?.remote?.remoteId === list.link.remoteId ? { ...list, link: stored.remote } : list);
  }

  private lastRun(): FinalSync | null {
    try {
      return this.finalContent();
    } catch {
      return null;
    }
  }

  private finalContent(): FinalSync | null {
    const link = this.remote;
    const access = this.sync.getAccess();
    if (!link || this.getRole() === 'viewer' || this.ports.auth.token() === null) return null;
    if (this.sync.getLink()?.remoteId !== link.remoteId) return null;
    const state = this.sync.getState();
    if (state.status === 'error' && state.reason === 'remote-gone') return null;
    if (this.sync.fingerprint() === link.syncedFingerprint) return null;
    return { id: this.id, state: this.document.encode(), blobs: referencedBlobs(this.document, this.blobs), link, access, canEdit: this.sync.getCanEdit(), chat: this.chatPart.bytes(), after: this.sync.ended() };
  }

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
        const message = error instanceof Error ? error.message : String(error);
        this.emit(this.doneState('latex-error', message, [{ severity: 'error', file: null, line: null, message }]));
      })
      .finally(() => {
        this.running = null;
        this.cancel = null;
        const again = this.rerun;
        this.rerun = false;
        if (again && !this.closed && this.compileTimer === null) this.requestCompile();
      });
  }

  private async compileOnce(signal: AbortSignal): Promise<void> {
    const settings = this.document.getSettings();
    const files = this.document.listFiles();
    const texts = new Map<string, string>();
    const sources = new Map<string, Uint8Array>();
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
      options: { haltOnError: this.choices.stopOnFirstError, draft: this.choices.draft },
      onPass: (pass, pdf, synctex) => {
        shown = { pdf, synctex };
        this.emit({ status: 'compiling', pass, pdf });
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
    this.locate.shown(out.state.pdf, out.state.synctex, mainFile);
    if (auxChanged || prefetchChanged) this.markDirty();
  }

  private compileStopped(pdf: Uint8Array | null, synctex: Uint8Array | null, mainFile: string): void {
    if (this.closed) return;
    const pdfFresh = pdf !== this.pdf;
    this.pdf = pdf;
    this.synctex = synctex;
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

  private noteVersionChange(): void {
    this.changedSinceVersion = true;
    if (this.versionTimer !== null || this.closed) return;
    this.versionTimer = setTimeout(() => {
      this.versionTimer = null;
      if (this.changedSinceVersion && !this.closed && this.makesVersions()) this.recordVersion();
    }, AUTO_VERSION_MS);
  }

  private remoteApplied(): void {
    if (this.closed || !this.history.check()) return;
    this.markDirty();
    this.sync.noteChange();
  }

  private author(): string | undefined {
    const s = this.ports.auth.getState();
    if (!('account' in s)) return undefined;
    return s.account.name !== null && s.account.name !== '' ? s.account.name : s.account.email;
  }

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

  private storeLink(link: RemoteLink | null): Promise<void> {
    const before = this.remote;
    this.remote = link ? { ...link } : null;
    if (!link) this.linkChosenAt = laterChoice(this.ports.now(), this.linkChosenAt);
    const keyFollows = () => this.keyFollows(before, link);
    if (this.closed) return keyFollows();
    this.dirty = true;
    return this.save().catch(() => {}).then(keyFollows);
  }

  private keyFollows(from: RemoteLink | null, to: RemoteLink | null): Promise<void> {
    if (from?.remoteId === to?.remoteId) return Promise.resolve();
    if (from) return copyProjectKey(this.ports, `remote:${from.remoteId}`, to ? `remote:${to.remoteId}` : `local:${this.id}`);
    return to ? moveProjectKey(this.ports, this.id, to.remoteId) : Promise.resolve();
  }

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

  private async claimLink(link: RemoteLink, known: string | null): Promise<RemoteLink | null> {
    const start: { remote: RemoteLink | null } = { remote: this.remote };
    const run = this.writing.then(() => this.claimStored(link, known, start));
    this.writing = run.then(
      () => {},
      () => {},
    );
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
    if (this.remote?.remoteId === link.remoteId) this.remote = start.remote ? { ...start.remote } : null;
    const record = await this.ports.store.load(this.id).catch(() => null);
    if (record?.remote?.remoteId !== link.remoteId) throw failure ?? new Error('the Drive link could not be stored on this device');
    this.remote = { ...record.remote };
    if (!this.closed) {
      this.linkChosenAt = laterChoice(this.ports.now(), this.linkChosenAt, record.linkChosenAt ?? 0);
      this.dirty = true;
      this.save().catch(() => {});
    }
    await this.keyFollows(start.remote, link);
    return link;
  }

  private async claimStored(link: RemoteLink, known: string | null, start: { remote: RemoteLink | null }): Promise<{ kept: RemoteLink | null } | null> {
    start.remote = this.remote;
    for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
      const stored = await this.ports.store.load(this.id);
      await this.urgentAnswers;
      if (!stored) throw projectDeleted(this.id);
      const theirs = choiceOf(stored);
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
      this.remote = target.remote && { ...target.remote };
      if (this.closed) {
        const access = stays && target.remote ? stored.access : null;
        result = await this.ports.store.save({ ...stored, remote: target.remote && { ...target.remote }, access, linkChosenAt: target.at }, { writes: stored.writes ?? 0, writer: this.writer });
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

  private async saveWithLink(stored: StoredProject, link: LinkChoice): Promise<Awaited<ReturnType<typeof this.ports.store.save>>> {
    const wasDirty = this.dirty;
    if ((stored.writes ?? 0) !== this.writes) {
      this.absorb({ ...stored, access: null });
      this.writes = stored.writes ?? 0;
    }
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

  private markDirty(): void {
    this.dirty = true;
    if (this.closed) return;
    if (this.saveState.status === 'saved') this.emitSave({ status: 'unsaved' });
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save().catch(() => {});
    }, AUTOSAVE_DEBOUNCE_MS);
  }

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
    let erased: LinkChoice | null = null;
    const answered = issued.then(
      (result) => {
        if (result?.status !== 'saved') return;
        const replaced = result.overwritten;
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
        if (erased && this.erased === erased) this.erased = null;
        if (!result || result.status !== 'saved') return;
        const own = this.wrote;
        this.writes = this.wrote = result.writes;
        if (!result.overwritten || result.overwritten.writes === own) {
          if (this.linkChosenAt <= chosenAt) return;
          this.dirty = true;
          await this.saveChecked();
          return;
        }
        this.absorb(result.overwritten);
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
      this.dirty = true;
      if (result.status === 'gone' || !(await this.mergeStored())) {
        await this.putBack();
        return;
      }
      if (round >= MAX_SAVE_ROUNDS) throw new Error(`the project kept changing in another tab during ${MAX_SAVE_ROUNDS} saves; the next change saves it again`);
    }
  }

  private async mergeStored(): Promise<boolean> {
    const stored = await this.ports.store.load(this.id);
    if (!stored) return false;
    this.absorb(stored);
    this.writes = stored.writes ?? 0;
    return true;
  }

  private absorb(stored: StoredProject): void {
    const kept = keptLink({ remote: this.remote, at: this.linkChosenAt }, choiceOf(stored));
    const moved = kept.remote?.remoteId !== this.remote?.remoteId;
    this.remote = kept.remote;
    this.linkChosenAt = kept.at;
    this.sync.absorbStored(stored, kept.remote, moved);
  }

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

function laterChoice(now: number, ...known: readonly number[]): number {
  return Math.max(now, ...known.map((at) => at + 1));
}

function keptLink(mine: LinkChoice, theirs: LinkChoice): LinkChoice {
  const at = Math.max(mine.at, theirs.at);
  if (mine.remote && theirs.remote?.remoteId === mine.remote.remoteId) {
    return { remote: theirs.remote.syncedAt > mine.remote.syncedAt ? theirs.remote : mine.remote, at };
  }
  if (mine.at !== theirs.at) return mine.at > theirs.at ? mine : theirs;
  return mine.remote || !theirs.remote ? mine : theirs;
}

function saveError(error: unknown): SaveState {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  const message = error instanceof Error ? error.message : String(error);
  return { status: 'error', reason: name === 'QuotaExceededError' ? 'storage-full' : 'other', message };
}
