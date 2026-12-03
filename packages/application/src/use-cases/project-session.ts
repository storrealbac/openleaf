import { countWords, normalizePath, type WordCount } from '@core/domain';
import type { CollabState, CompileChoices, CompileState, Ports, ProjectRole, ProjectSession, SaveState, SyncState } from '../index';
import type { SharePerson, ShareRole } from '../features/collab/sharing-port';
import type { ProjectDocument, VersionInfo } from '../shared/ports/project-document';
import type { StoredProject } from '../shared/ports/project-store';
import { exportEntries, referencedBlobs, storedProject } from '../shared/project-storage/import-export';
import { CLOSE_ANSWER_MS, SessionSharing } from '../features/collab/api';
import { AutoVersions, SessionHistory } from '../features/history/api';
import { SessionReview } from '../features/review/api';
import { SessionReferences } from '../features/references/api';
import { SessionLocate } from '../features/locate/api';
import { SessionIndex } from '../features/project-index/api';
import { SessionSpelling, spellingPorts } from '../features/spelling/api';
import { ChatPart, SessionChat } from '../features/chat/api';
import { SessionCompile, mainFileOf } from '../features/compile/api';
import { SessionSave } from '../features/project-save/api';
import { RemoteSync, type FinalSync, type RemoteLink } from '../features/drive-sync/api';
import { copyProjectKey, moveProjectKey } from '../features/project-list/api';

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
  private readonly sync: RemoteSync;
  private readonly saves: SessionSave;
  private readonly compiles: SessionCompile;
  private readonly versions: AutoVersions;
  private readonly sharing: SessionSharing;
  private closed = false;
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

  constructor(
    private readonly ports: Ports,
    readonly id: string,
    readonly document: ProjectDocument,
    stored: StoredProject,
    private readonly app: SessionApp,
  ) {
    this.blobs = new Map(stored.blobs);
    this.compiles = new SessionCompile(
      {
        document,
        compiler: ports.compiler,
        blob: (hash) => this.blobs.get(hash),
        shown: (pdf, synctex, mainFile) => this.locate.shown(pdf, synctex, mainFile),
        outputsChanged: () => this.saves.markDirty(),
        choicesChanged: () => {
          this.saves.saveChanged().catch(() => {});
        },
        closed: () => this.closed,
        assertOpen: () => this.assertOpen(),
      },
      stored,
    );
    this.saves = new SessionSave(
      {
        id,
        store: ports.store,
        now: () => ports.now(),
        stored: (remote, linkChosenAt) => {
          const { aux, prefetch, choices } = this.compiles.stored();
          return storedProject(ports, id, document, this.blobs, aux, prefetch, remote, this.sync.getAccess(), choices, this.chatPart.bytes(), linkChosenAt);
        },
        access: () => this.sync.getAccess(),
        link: () => this.sync.getLink(),
        absorbed: (project, kept, moved) => this.sync.absorbStored(project, kept, moved),
        saved: () => this.sync.noteSaved(),
        keyMoved: (from, to) => this.keyFollows(from, to),
        closed: () => this.closed,
      },
      stored,
    );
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
        storeLink: (link) => this.saves.storeLink(link),
        storedLink: () => this.saves.storedLink(),
        claimLink: async (link, known) => {
          const kept = await this.saves.claimLink(link, known);
          try {
            this.app.linkStored();
          } catch {}
          return kept;
        },
        merged: () => this.history.check(),
        accessChanged: (access, ownRoom) => this.sharing.accessChanged(access, ownRoom),
        inDrive: (access) => void this.sharing.moveIfRotated(access)?.catch(() => {}),
        roleKnown: () => {
          this.references.roleChanged();
          this.sharing.changed();
        },
        uploaded: (revision, fp, access) => this.sharing.uploaded(revision, fp, access),
      },
      this.saves.storedRemote(),
      { access: stored.access },
    );
    this.sync.onState((s) => this.sharing.syncChanged(s));
    this.sharing = new SessionSharing({
      document,
      chat: this.chatPart.doc,
      crypto: ports.crypto,
      transport: ports.transport,
      sharing: ports.sharing,
      auth: ports.auth,
      sync: this.sync,
      now: () => ports.now(),
      role: () => this.getRole(),
      hasBlob: (hash) => this.blobs.has(hash),
      blob: (hash) => this.blobs.get(hash),
      blobArrived: (hash, bytes) => this.blobArrived(hash, bytes),
      remoteApplied: () => this.remoteApplied(),
      roleChanged: () => this.references.roleChanged(),
      markDirty: () => this.saves.markDirty(),
      saveDirty: () => this.saves.isDirty(),
      save: () => this.saves.save(),
      storeAccess: () => this.saves.storeAccess(),
      closed: () => this.closed,
      assertOpen: () => this.assertOpen(),
    });
    this.versions = new AutoVersions({
      document,
      now: () => ports.now(),
      author: () => this.author(),
      changed: () => {
        this.saves.markDirty();
        this.sync.noteChange();
      },
      check: () => {
        this.history.check();
      },
      makesVersions: () => this.sharing.makesVersions(),
      closed: () => this.closed,
    });
    this.history = new SessionHistory({
      document,
      role: () => this.getRole(),
      hasBlob: (hash) => this.blobs.has(hash),
      recordVersion: (label) => this.versions.record(label),
      labelled: () => {
        this.saves.markDirty();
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
      shared: () => this.sharing.isShared(),
      listedEmail: () => this.sharing.listedEmail(),
      now: () => ports.now(),
      newId: () => ports.newId(),
      readMark: () => ports.store.readMark(id),
      setReadMark: (mark) => ports.store.setReadMark(id, mark),
      assertOpen: () => this.assertOpen(),
    });
    this.unsubscribeChat = this.chatPart.doc.onChange(() => {
      if (this.closed) return;
      this.saves.markDirty();
      this.sync.noteChange();
    });
    this.unsubscribe = document.onChange((e) => {
      if (e.paths.size === 0 && !e.settings) return;
      this.saves.markDirty();
      this.sync.noteChange();
      this.versions.noteChange();
      this.compiles.documentChanged(e.paths.size);
    });
    this.unsubscribeReview = document.review.onChange(() => {
      if (this.closed) return;
      this.saves.markDirty();
      this.sync.noteChange();
    });
  }

  startSync(): void {
    this.sync.start();
    this.sharing.start();
  }

  getCompileState(): CompileState {
    return this.compiles.getState();
  }

  onCompileState(listener: (s: CompileState) => void): () => void {
    return this.compiles.onState(listener);
  }

  getSaveState(): SaveState {
    return this.saves.getState();
  }

  hasRefusedSave(): boolean {
    return this.saves.hasRefused();
  }

  onSaveState(listener: (s: SaveState) => void): () => void {
    return this.saves.onState(listener);
  }

  getSyncState(): SyncState {
    return this.sync.getState();
  }

  onSyncState(listener: (s: SyncState) => void): () => void {
    return this.sync.onState(listener);
  }

  hasUnsynced(): boolean {
    return this.sharing.isTakingRights() || this.sync.hasUnsynced();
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
    return this.versions.record(label);
  }

  getRole(): ProjectRole {
    return this.sync.getCanEdit() === false ? 'viewer' : 'editor';
  }

  getCollabState(): CollabState {
    return this.sharing.getState();
  }

  onCollabState(listener: (s: CollabState) => void): () => void {
    return this.sharing.onState(listener);
  }

  isShared(): boolean {
    return this.sharing.isShared();
  }

  enableSharing(): Promise<void> {
    return this.sharing.enableSharing();
  }

  isLinked(): boolean {
    return this.sync.getLink() !== null;
  }

  people(): Promise<SharePerson[]> {
    return this.sharing.people();
  }

  invite(email: string, role: ShareRole): Promise<SharePerson> {
    return this.sharing.invite(email, role);
  }

  setPersonRole(personId: string, role: ShareRole): Promise<SharePerson> {
    return this.sharing.setPersonRole(personId, role);
  }

  removePerson(personId: string): Promise<void> {
    return this.sharing.removePerson(personId);
  }

  private blobArrived(hash: string, bytes: Uint8Array): void {
    if (this.closed || this.blobs.has(hash)) return;
    this.blobs.set(hash, bytes.slice());
    this.saves.markDirty();
    this.compiles.blobArrived();
  }

  async addBinary(path: string, bytes: Uint8Array): Promise<void> {
    this.assertOpen();
    const normalized = normalizePath(path);
    const copy = bytes.slice();
    const hash = await this.ports.crypto.sha256Hex(copy);
    this.assertOpen();
    this.blobs.set(hash, copy);
    this.document.setBinary(normalized, hash, copy.length);
    this.sharing.offerBlob(hash);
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
    return this.compiles.getChoices();
  }

  setCompileChoices(patch: Partial<CompileChoices>): void {
    this.compiles.setChoices(patch);
  }

  setAutoCompile(on: boolean): void {
    this.compiles.setAutoCompile(on);
  }

  compileNow(): void {
    this.compiles.compileNow();
  }

  stopCompile(): void {
    this.compiles.stop();
  }

  flush(): Promise<void> {
    return this.saves.flush();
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
    this.sharing.applyHeld();
    const versions = this.sharing.makesVersions();
    this.closed = true;
    const answers = this.sharing.rightsAnswered(CLOSE_ANSWER_MS);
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
    this.sharing.detach();
    this.compiles.clearListeners();
    this.saves.clearListeners();
    this.unsubscribe();
    this.compiles.close();
    this.versions.close(versions);
    const stored = this.flush().catch(() => {});
    try {
      await this.sharing.leaveRoom();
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
    const link = this.saves.storedRemote();
    const access = this.sync.getAccess();
    if (!link || this.getRole() === 'viewer' || this.ports.auth.token() === null) return null;
    if (this.sync.getLink()?.remoteId !== link.remoteId) return null;
    const state = this.sync.getState();
    if (state.status === 'error' && state.reason === 'remote-gone') return null;
    if (this.sync.fingerprint() === link.syncedFingerprint) return null;
    return { id: this.id, state: this.document.encode(), blobs: referencedBlobs(this.document, this.blobs), link, access, canEdit: this.sync.getCanEdit(), chat: this.chatPart.bytes(), after: this.sync.ended() };
  }

  private remoteApplied(): void {
    if (this.closed || !this.history.check()) return;
    this.saves.markDirty();
    this.sync.noteChange();
  }

  private author(): string | undefined {
    const s = this.ports.auth.getState();
    if (!('account' in s)) return undefined;
    return s.account.name !== null && s.account.name !== '' ? s.account.name : s.account.email;
  }

  private keyFollows(from: RemoteLink | null, to: RemoteLink | null): Promise<void> {
    if (from?.remoteId === to?.remoteId) return Promise.resolve();
    if (from) return copyProjectKey(this.ports, `remote:${from.remoteId}`, to ? `remote:${to.remoteId}` : `local:${this.id}`);
    return to ? moveProjectKey(this.ports, this.id, to.remoteId) : Promise.resolve();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('project session is closed');
  }
}
