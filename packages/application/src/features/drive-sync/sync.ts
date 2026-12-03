import { fingerprint, mergeAccess, type ProjectAccess } from '@core/domain';
import type { DriveSyncPorts as Ports, FinalSync, RemoteLink, RemoteListing, SyncedChat, SyncState } from './api';
import type { AuthState } from '../../shared/ports/auth';
import type { ProjectDocument } from '../../shared/ports/project-document';
import type { StoredProject } from '../../shared/ports/project-store';
import { holdAccount, type AccountHold } from '../../shared/account-hold';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, ownerOf, type RemoteOwner, type RemoteProjectMeta } from '../../shared/ports/remote-store';
import { MAX_SAVE_ROUNDS, referencedBlobs, storedProject } from '../../shared/project-storage/import-export';
import { settledWithin } from '../../shared/settled-within';
import { decodeProjectFile, encodeProjectFile, projectFileName } from '../../shared/project-storage/project-file';
import { ChatPart, chatFingerprint, mergeChatBytes } from '../chat/api';

export const UPLOAD_DEBOUNCE_MS = 5_000;
export const REMOTE_CHECK_MS = 60_000;
export const MAX_MERGE_ROUNDS = 3;
export const NETWORK_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000];
export const TAKEOVER_MS = 30_000;
export const LAST_RUN_WAIT_MS = 60_000;
export const ACCESS_REREAD_MS = 10_000;

type Timer = ReturnType<typeof setTimeout>;

const encoder = new TextEncoder();

export function contentFingerprint(doc: ProjectDocument): string {
  const { name, mainFile, engine } = doc.getSettings();
  const files = [...doc.listFiles()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, e]) => (e.kind === 'text' ? [path, 'text', e.encoding, doc.readText(path)] : [path, 'binary', e.hash, e.size]));
  const versions = doc.listVersions().map((v) => [v.id, v.at, v.label]);
  const threads = doc.review.threads();
  const changes = doc.review.changes();
  const tracking = doc.review.isTracking();
  const content: unknown[] = [[name, mainFile, engine], files, versions];
  if (threads.length > 0 || changes.length > 0 || tracking) content.push([tracking, threads, changes]);
  const links = [...doc.fileLinks()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  if (links.length > 0) {
    if (content.length === 3) content.push(null);
    content.push(links);
  }
  return fingerprint(encoder.encode(JSON.stringify(content)));
}

export function syncFingerprint(doc: ProjectDocument, access: ProjectAccess | null, chat: string | null = null): string {
  const content = contentFingerprint(doc);
  if (chat !== null) {
    return fingerprint(encoder.encode(JSON.stringify([content, access ? mergeAccess(access, access) : null, chat])));
  }
  if (!access) return content;
  return fingerprint(encoder.encode(JSON.stringify([content, mergeAccess(access, access)])));
}

export function sameAccess(a: ProjectAccess | null, b: ProjectAccess | null): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(mergeAccess(a, a)) === JSON.stringify(mergeAccess(b, b));
}

export interface SyncHost {
  readonly document: ProjectDocument;
  readonly blobs: ReadonlyMap<string, Uint8Array>;
  addBlobs(blobs: ReadonlyMap<string, Uint8Array>): void;
  storeLink(link: RemoteLink | null): Promise<void>;
  storedLink?(): Promise<RemoteLink | null>;
  claimLink?(link: RemoteLink, known: string | null): Promise<RemoteLink | null>;
  accessChanged?(access: ProjectAccess | null, ownRoom?: boolean): void;
  inDrive?(access: ProjectAccess): void;
  roleKnown?(canEdit: boolean): void;
  uploaded?(revision: string, fingerprint: string, access: ProjectAccess | null): void;
  merged?(): void;
  readonly chat?: SyncedChat;
}

export interface RemoteSyncOptions {
  access?: ProjectAccess | null;
  canEdit?: boolean | null;
  timers?: boolean;
}

const STALE = Symbol('stale sync run');

function addressOf(s: AuthState): string | null {
  return 'account' in s ? s.account.email.toLowerCase() : null;
}

function isPassing(error: unknown): boolean {
  return error instanceof RemoteAuthError || error instanceof RemoteNetworkError || error instanceof RemoteQuotaError;
}

export function linkOwner(meta: RemoteProjectMeta, previous: RemoteLink | null): RemoteOwner | null {
  return ownerOf(meta) ?? ownerOf(previous);
}

function selfOwner(ports: Pick<Ports, 'auth'>): RemoteOwner {
  const s = ports.auth.getState();
  const name = 'account' in s ? (s.account.name !== null && s.account.name !== '' ? s.account.name : s.account.email) : '';
  return { name, me: true };
}

function stateFor(error: unknown): SyncState {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof RemoteAuthError) return { status: 'needs-sign-in' };
  if (error instanceof RemoteNetworkError) return { status: 'offline' };
  if (error instanceof RemoteNotFoundError) return { status: 'error', reason: 'remote-gone', message };
  if (error instanceof RemoteQuotaError) return { status: 'error', reason: 'remote-full', message };
  return { status: 'error', reason: 'other', message };
}

export class RemoteSync {
  private link: RemoteLink | null;
  private gone = false;
  private state: SyncState;
  private readonly listeners = new Set<(s: SyncState) => void>();

  private changeSeq = 0;
  private uploadedSeq = 0;
  private mustUpload: boolean;
  private uploading: number | null = null;
  private merging = false;
  private remoteName: string | null = null;
  private access: ProjectAccess | null;
  private inDrive: ProjectAccess | null = null;
  private accessDue = false;
  private canEdit: boolean | null;
  private standby = false;
  private forceNext = false;
  private takeoverTimer: Timer | null = null;
  private lastAccessRead = -Infinity;
  private roleChecked = false;
  private read = false;
  private pulled: string | null = null;
  private readonly timers: boolean;

  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private linking: Promise<void> | null = null;
  private gen = 0;
  private uploadTimer: Timer | null = null;
  private checkTimer: Timer | null = null;
  private retryTimer: Timer | null = null;
  private retries = 0;
  private authOff: (() => void) | null = null;
  private account: string | null = null;
  private fileId: { id: string; account: string | null } | null = null;
  private ending: Promise<void> | null = null;
  private closed = false;
  private closedGen = -1;

  constructor(
    private readonly ports: Ports,
    private readonly host: SyncHost,
    link: RemoteLink | null,
    options: RemoteSyncOptions = {},
  ) {
    this.link = link ? { ...link } : null;
    this.access = options.access ?? null;
    this.canEdit = options.canEdit ?? this.link?.canEdit ?? null;
    this.timers = options.timers ?? true;
    this.mustUpload = this.link !== null && this.fingerprint() !== this.link.syncedFingerprint;
    this.state = !this.link ? { status: 'local-only' } : this.mustUpload ? { status: 'pending' } : { status: 'synced', at: this.link.syncedAt };
  }

  start(): void {
    if (!this.link) return;
    this.subscribeAuth();
    void this.request();
  }

  getState(): SyncState {
    return this.state;
  }

  onState(listener: (s: SyncState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getAccess(): ProjectAccess | null {
    return this.access;
  }

  fingerprint(): string {
    return syncFingerprint(this.host.document, this.access, this.host.chat?.fingerprint() ?? null);
  }

  getCanEdit(): boolean | null {
    return this.canEdit;
  }

  getLink(): RemoteLink | null {
    return this.link ? { ...this.link } : null;
  }

  hasRead(): boolean {
    return this.read;
  }

  hasUnsynced(): boolean {
    if (this.linking) return true;
    return this.link !== null && !this.gone && (this.unsynced() || this.uploading === this.gen);
  }

  setAccess(access: ProjectAccess): Promise<void> {
    this.access = access;
    this.accessDue = true;
    this.mustUpload = true;
    if (this.state.status === 'synced') this.emit({ status: 'pending' });
    return this.syncNow(true);
  }

  refreshAccess(urgent = false): Promise<void> {
    if (!this.canSync()) return Promise.resolve();
    const now = this.ports.now();
    if (!urgent && now - this.lastAccessRead < ACCESS_REREAD_MS) return Promise.resolve();
    this.lastAccessRead = now;
    return this.syncNow();
  }

  accessPending(): boolean {
    return this.accessDue;
  }

  setStandby(on: boolean): void {
    if (this.standby === on || this.closed) return;
    this.standby = on;
    if (on) {
      this.clearTimer('upload');
      if (this.canSync() && this.unsynced()) this.armTakeover();
      return;
    }
    this.clearTakeover();
    if (this.canSync() && this.unsynced() && !this.running && this.state.status !== 'needs-sign-in' && this.state.status !== 'offline') this.armUpload();
  }

  isStandby(): boolean {
    return this.standby;
  }

  recordSaved(revision: string, fp: string): boolean {
    if (!this.canSync() || this.linking || !this.link) return false;
    if (fp !== this.fingerprint()) return false;
    const link = this.link;
    this.uploadedSeq = this.changeSeq;
    this.mustUpload = false;
    this.accessDue = false;
    this.clearTakeover();
    this.clearTimer('upload');
    if (link.revision !== revision) {
      this.link = { remoteId: link.remoteId, revision, syncedAt: this.ports.now(), syncedFingerprint: fp, canEdit: link.canEdit, owner: ownerOf(link) };
      void this.host.storeLink({ ...this.link });
    }
    if (!this.running) this.emit({ status: 'synced', at: this.ports.now() });
    return true;
  }

  noteChange(): void {
    if (this.closed || this.merging) return;
    this.changeSeq++;
    if (this.state.status === 'synced' && this.canEdit !== false) this.emit({ status: 'pending' });
  }

  noteSaved(): void {
    if (!this.canSync() || this.running || this.linking || !this.unsynced()) return;
    if (this.state.status === 'needs-sign-in' || this.state.status === 'offline') return;
    if (this.standby) {
      this.armTakeover();
      return;
    }
    this.armUpload();
  }

  syncNow(force = false): Promise<void> {
    if (!this.canSync()) return Promise.resolve();
    if (force) this.forceNext = true;
    this.clearTimer('upload');
    this.clearTimer('retry');
    return this.request();
  }

  linkToRemote(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('project session is closed'));
    if (this.link && !this.gone) return Promise.resolve();
    if (!this.linking) {
      this.linking = this.doLink().finally(() => {
        this.linking = null;
      });
    }
    return this.linking;
  }

  linkInFlight(): Promise<void> | null {
    return this.linking;
  }

  async unlinkFromRemote(): Promise<void> {
    if (this.closed) throw new Error('project session is closed');
    this.leaveFile();
    this.replaceAccess(null);
    this.emit({ status: 'local-only' });
    await this.host.storeLink(null);
  }

  private leaveFile(): void {
    this.bump();
    this.unsubscribeAuth();
    this.link = null;
    this.gone = false;
    this.mustUpload = false;
    this.retries = 0;
    this.remoteName = null;
    this.roleChecked = false;
    this.read = false;
    this.pulled = null;
    this.canEdit = null;
  }

  private replaceAccess(access: ProjectAccess | null): void {
    if (sameAccess(this.access, access)) return;
    this.access = access;
    this.host.accessChanged?.(access);
  }

  close(): void {
    if (this.closed) return;
    this.closedGen = this.gen;
    this.ending = this.running;
    this.closed = true;
    this.bump();
    this.unsubscribeAuth();
    this.listeners.clear();
  }

  ended(): Promise<void> {
    return this.ending ?? Promise.resolve();
  }

  private canSync(): boolean {
    return !this.closed && this.link !== null && !this.gone;
  }

  private unsynced(): boolean {
    return this.canEdit !== false && (this.changeSeq !== this.uploadedSeq || this.mustUpload);
  }

  private uploads(force: boolean): boolean {
    return this.unsynced() && (!this.standby || force);
  }

  private lacks(): string | null {
    for (const [path, entry] of this.host.document.listFiles()) {
      if (entry.kind === 'binary' && !this.host.blobs.has(entry.hash)) return `missing content for ${path} (${entry.hash})`;
    }
    return null;
  }

  private request(): Promise<void> {
    if (!this.canSync()) return Promise.resolve();
    const running = this.running;
    if (!running) return this.startRun();
    if (this.queued) return this.queued;
    const gen = this.gen;
    const queued: Promise<void> = running.then(() => {
      if (this.queued === queued) this.queued = null;
      if (gen !== this.gen || !this.canSync()) return undefined;
      return this.running ?? this.startRun();
    });
    this.queued = queued;
    return queued;
  }

  private startRun(): Promise<void> {
    const gen = this.gen;
    const run: Promise<void> = this.run(gen).finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  private async run(gen: number): Promise<void> {
    this.clearTimers();
    const force = this.forceNext || this.accessDue;
    this.forceNext = false;
    this.emit({ status: 'syncing' });
    try {
      let checked: RemoteProjectMeta | null | undefined;
      if (!this.roleChecked && this.uploads(force)) checked = await this.remoteMeta(gen);
      if (checked && checked.revision === this.current().revision) this.read = true;
      let merges = 0;
      for (;;) {
        const lacks = this.uploads(force) ? this.lacks() : null;
        if (this.uploads(force) && lacks === null) {
          checked = undefined;
          if (await this.upload(gen)) break;
        } else {
          const meta = checked !== undefined ? checked : await this.remoteMeta(gen);
          checked = undefined;
          if (meta && meta.revision === this.current().revision && (lacks === null || meta.revision === this.pulled)) {
            this.remoteName = meta.name;
            this.read = true;
            if (lacks !== null) throw new Error(lacks);
            break;
          }
        }
        merges++;
        await this.pull(gen);
        if (!this.uploads(force)) break;
        const still = this.lacks();
        if (still !== null) throw new Error(still);
        if (merges >= MAX_MERGE_ROUNDS) {
          this.finish({
            status: 'error',
            reason: 'other',
            message: `the remote file kept changing during ${MAX_MERGE_ROUNDS} merge rounds; the next sync tries again`,
          });
          return;
        }
      }
      if (this.canEdit !== false && (!this.standby || force)) await this.renameIfNeeded(gen);
      this.retries = 0;
      this.finish(this.unsynced() ? { status: 'pending' } : { status: 'synced', at: this.ports.now() });
    } catch (error) {
      if (error === STALE || gen !== this.gen || this.closed) return;
      if (error instanceof RemoteNotFoundError && this.canEdit !== false) {
        let failure: unknown = error;
        try {
          await this.remoteMeta(gen);
        } catch (failed) {
          failure = failed;
        }
        if (gen !== this.gen || this.closed) return;
        if (this.getCanEdit() === false) return this.run(gen);
        this.finish(stateFor(failure));
        return;
      }
      if (error instanceof RemoteQuotaError && !this.read) await this.pull(gen).catch(() => {});
      if (gen !== this.gen || this.closed) return;
      this.finish(stateFor(error));
    }
  }

  private async upload(gen: number): Promise<boolean> {
    const doc = this.host.document;
    const seq = this.changeSeq;
    const had = this.mustUpload;
    const state = doc.encode();
    const blobs = referencedBlobs(doc, this.host.blobs);
    const access = this.access;
    const chat = this.host.chat?.bytes() ?? null;
    const fp = this.fingerprint();
    const link = this.current();
    this.mustUpload = false;
    this.uploading = gen;
    try {
      const bytes = await encodeProjectFile(this.ports, { state, blobs, access, chat }, this.ports.now());
      this.live(gen);
      const result = await this.ports.remote.update(link.remoteId, bytes, link.revision);
      this.live(gen);
      this.uploading = null;
      this.remoteName = result.meta.name;
      this.learnRole(result.meta.canEdit);
      if (!result.saved) {
        this.mustUpload ||= had;
        return false;
      }
      this.uploadedSeq = seq;
      this.read = true;
      this.inDrive = access;
      if (this.access === access) this.accessDue = false;
      if (this.access !== access) this.mustUpload = true;
      this.clearTakeover();
      await this.setLink(gen, { remoteId: link.remoteId, revision: result.meta.revision, syncedAt: this.ports.now(), syncedFingerprint: fp, canEdit: result.meta.canEdit, owner: linkOwner(result.meta, link) });
      this.host.uploaded?.(result.meta.revision, fp, access);
      return true;
    } catch (error) {
      if (this.uploading === gen) this.uploading = null;
      if (had && this.link && this.fingerprint() !== this.link.syncedFingerprint) this.mustUpload = true;
      throw error;
    }
  }

  private async pull(gen: number): Promise<void> {
    const link = this.current();
    const { meta, bytes } = await this.ports.remote.download(link.remoteId);
    this.live(gen);
    const content = await decodeProjectFile(this.ports, bytes);
    this.live(gen);
    const theirs = this.ports.documents.decode(content.state);
    let remoteFp: string;
    try {
      remoteFp = syncFingerprint(theirs, content.access, chatFingerprint(this.ports.chats, content.chat));
    } finally {
      theirs.destroy();
    }
    this.learnRole(meta.canEdit);
    this.read = true;
    this.pulled = meta.revision;
    this.mergeIn(content);
    this.inDrive = content.access;
    if (sameAccess(this.access, content.access)) this.accessDue = false;
    this.remoteName = meta.name;
    if (this.fingerprint() === remoteFp) {
      this.uploadedSeq = this.changeSeq;
      this.mustUpload = false;
    } else {
      this.mustUpload = true;
    }
    await this.setLink(gen, { remoteId: link.remoteId, revision: meta.revision, syncedAt: this.ports.now(), syncedFingerprint: remoteFp, canEdit: meta.canEdit, owner: linkOwner(meta, link) });
  }

  private mergeIn(content: { state: Uint8Array; blobs: ReadonlyMap<string, Uint8Array>; access: ProjectAccess | null; chat?: Uint8Array | null }): void {
    this.host.addBlobs(content.blobs);
    this.merging = true;
    try {
      this.host.document.merge(content.state);
      this.host.chat?.mergeSaved(content.chat ?? null);
    } finally {
      this.merging = false;
    }
    this.host.merged?.();
    const before = this.access;
    const merged = before && content.access ? mergeAccess(before, content.access) : (before ?? content.access);
    if (!sameAccess(before, merged)) {
      this.access = merged;
      this.host.accessChanged?.(merged, merged !== null && before?.roomId === merged.roomId);
    }
  }

  absorbStored(stored: StoredProject, kept: RemoteLink | null, moved: boolean): void {
    const follows = !this.closed && !this.linking && kept?.remoteId !== this.link?.remoteId;
    if (follows) this.leaveFile();
    if (moved) this.replaceAccess(stored.access);
    const before = this.fingerprint();
    const same = stored.remote?.remoteId === kept?.remoteId;
    this.mergeIn(same ? stored : { ...stored, access: null });
    if (!follows) {
      const now = this.fingerprint();
      if (this.link && now !== before && !(same && now === stored.remote?.syncedFingerprint)) this.noteChange();
      return;
    }
    if (kept) this.takeLink(kept);
    else this.emit({ status: 'local-only' });
  }

  private takeLink(link: RemoteLink): void {
    this.link = { ...link, owner: ownerOf(link) };
    this.gone = false;
    this.retries = 0;
    this.remoteName = null;
    this.roleChecked = false;
    this.read = false;
    this.pulled = null;
    this.canEdit = link.canEdit;
    this.uploadedSeq = this.changeSeq;
    this.mustUpload = this.fingerprint() !== link.syncedFingerprint;
    this.emit(this.mustUpload ? { status: 'pending' } : { status: 'synced', at: link.syncedAt });
    this.subscribeAuth();
    if (this.timers) void this.request();
  }

  private async remoteMeta(gen: number): Promise<RemoteProjectMeta | null> {
    const link = this.current();
    const metas = await this.ports.remote.list();
    this.live(gen);
    const meta = metas.find((m) => m.remoteId === link.remoteId) ?? null;
    if (meta) {
      this.learnRole(meta.canEdit);
      this.learnOwner(meta);
    }
    return meta;
  }

  private learnOwner(meta: RemoteProjectMeta): void {
    const owner = ownerOf(meta);
    const known = ownerOf(this.link);
    if (!this.link || owner === null || (known !== null && known.name === owner.name && known.me === owner.me)) return;
    this.link = { ...this.link, owner };
    void this.host.storeLink({ ...this.link });
  }

  private learnRole(canEdit: boolean): void {
    this.roleChecked = true;
    if (this.canEdit === canEdit) return;
    this.canEdit = canEdit;
    if (this.link && this.link.canEdit !== canEdit) {
      this.link = { ...this.link, canEdit };
      void this.host.storeLink({ ...this.link });
    }
    if (!canEdit) {
      this.clearTimer('upload');
      this.clearTakeover();
    }
    this.host.roleKnown?.(canEdit);
  }

  private async renameIfNeeded(gen: number): Promise<void> {
    const wanted = projectFileName(this.host.document.getSettings().name);
    if (this.remoteName === null || this.remoteName === wanted) return;
    const meta = await this.ports.remote.rename(this.current().remoteId, wanted);
    this.live(gen);
    this.remoteName = meta.name;
  }

  private async doLink(): Promise<void> {
    this.bump();
    const gen = this.gen;
    const before = this.state;
    this.emit({ status: 'syncing' });
    const doc = this.host.document;
    const seq = this.changeSeq;
    const state = doc.encode();
    const blobs = referencedBlobs(doc, this.host.blobs);
    const chat = this.host.chat?.bytes() ?? null;
    const fp = syncFingerprint(doc, null, this.host.chat?.fingerprint() ?? null);
    const name = doc.getSettings().name;
    const known = this.link?.remoteId ?? null;
    let dropped: ProjectAccess | null = null;
    try {
      const stored = (await this.host.storedLink?.()) ?? null;
      this.live(gen);
      if (stored && stored.remoteId !== known) {
        this.takeStored(stored);
        return;
      }
      const bytes = await encodeProjectFile(this.ports, { state, blobs, access: null, chat }, this.ports.now());
      this.live(gen);
      const meta = await this.createFile(gen, projectFileName(name), bytes);
      this.linkLive(gen);
      dropped = this.access;
      this.replaceAccess(null);
      const existed = meta.existed === true;
      const link: RemoteLink = { remoteId: meta.remoteId, revision: existed ? '' : meta.revision, syncedAt: this.ports.now(), syncedFingerprint: existed ? '' : fp, canEdit: meta.canEdit, owner: ownerOf(meta) ?? selfOwner(this.ports) };
      const kept = this.host.claimLink
        ? await this.host.claimLink({ ...link }, known).catch(async (error: unknown) => {
            await this.ports.remote.trash(link.remoteId).catch(() => {});
            throw error;
          })
        : await this.host.storeLink({ ...link }).then(() => link);
      this.linkLive(gen);
      if (kept?.remoteId !== link.remoteId) {
        await this.ports.remote.trash(link.remoteId).catch(() => {});
        if (!kept) {
          if (!this.closed && gen === this.gen) {
            this.leaveFile();
            this.emit({ status: 'local-only' });
          }
          throw new Error('the project was kept on this device only, in another tab, while its Google Drive file was made');
        }
        if (this.closed) return;
        this.live(gen);
        this.takeLink(kept);
        return;
      }
      if (this.closed) return;
      this.link = link;
      this.gone = false;
      this.read = !existed;
      this.pulled = null;
      this.uploadedSeq = seq;
      this.mustUpload = existed;
      this.retries = 0;
      this.remoteName = meta.name;
      this.learnRole(meta.canEdit);
      this.subscribeAuth();
      this.finish(this.unsynced() ? { status: 'pending' } : { status: 'synced', at: this.ports.now() });
    } catch (error) {
      if (error === STALE && this.closed) throw new Error('project session is closed', { cause: error });
      if (error === STALE) return;
      if (gen === this.gen && !this.closed) {
        if (dropped && !this.access) this.replaceAccess(dropped);
        const stored = (await this.host.storedLink?.().catch(() => null)) ?? null;
        if (gen === this.gen && !this.closed) {
          if (stored && stored.remoteId !== known) {
            this.takeStored(stored);
            return;
          }
          this.emit(before);
        }
      }
      throw error;
    }
  }

  private takeStored(stored: RemoteLink): void {
    this.replaceAccess(null);
    if (this.fileId) void this.ports.remote.trash(this.fileId.id).catch(() => {});
    this.fileId = null;
    this.takeLink(stored);
  }

  private async createFile(gen: number, name: string, bytes: Uint8Array, again = false): Promise<RemoteProjectMeta & { existed?: boolean }> {
    const state = this.ports.auth.getState();
    const account = 'account' in state ? state.account.email : null;
    if (this.fileId?.account !== account) this.fileId = null;
    if (!this.fileId && this.ports.remote.newFileId) {
      try {
        this.fileId = { id: await this.ports.remote.newFileId(), account };
      } catch (error) {
        if (isPassing(error)) throw error;
      }
      this.live(gen);
    }
    const fileId = this.fileId;
    try {
      const meta = await (fileId ? this.ports.remote.create(name, bytes, fileId.id) : this.ports.remote.create(name, bytes));
      this.fileId = null;
      return meta;
    } catch (error) {
      if (isPassing(error)) throw error;
      this.fileId = null;
      if (fileId && !again && error instanceof RemoteNotFoundError) return this.createFile(gen, name, bytes, true);
      throw error;
    }
  }

  private linkLive(gen: number): void {
    if (this.closed ? gen === this.closedGen : gen === this.gen) return;
    throw STALE;
  }

  private async setLink(gen: number, link: RemoteLink): Promise<void> {
    this.link = link;
    await this.host.storeLink({ ...link });
    this.live(gen);
  }

  private finish(state: SyncState): void {
    if (this.inDrive) this.host.inDrive?.(this.inDrive);
    this.clearTimers();
    this.emit(state);
    if (state.status === 'error' && state.reason === 'remote-gone') this.gone = true;
    if (!this.timers) return;
    switch (state.status) {
      case 'synced':
      case 'pending':
        this.armCheck();
        if (this.unsynced() && !this.queued) {
          if (this.standby) this.armTakeover();
          else this.armUpload();
        }
        return;
      case 'offline': {
        this.retries++;
        const delay = NETWORK_RETRY_MS[Math.min(this.retries, NETWORK_RETRY_MS.length) - 1] ?? 60_000;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.request();
        }, delay);
        return;
      }
      case 'needs-sign-in':
        return;
      case 'error':
        if (state.reason !== 'remote-gone') this.armCheck();
        return;
      default:
        return;
    }
  }

  private current(): RemoteLink {
    if (!this.link) throw STALE;
    return this.link;
  }

  private live(gen: number): void {
    if (this.closed || gen !== this.gen) throw STALE;
  }

  private bump(): void {
    this.gen++;
    this.inDrive = null;
    this.accessDue = false;
    this.running = null;
    this.queued = null;
    this.clearTimers();
    this.clearTakeover();
  }

  private armUpload(): void {
    this.clearTimer('upload');
    if (!this.timers) return;
    this.uploadTimer = setTimeout(() => {
      this.uploadTimer = null;
      void this.request();
    }, UPLOAD_DEBOUNCE_MS);
  }

  private armCheck(): void {
    this.clearTimer('check');
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null;
      void this.request();
    }, REMOTE_CHECK_MS);
  }

  private armTakeover(): void {
    if (this.takeoverTimer !== null || !this.timers || this.closed) return;
    this.takeoverTimer = setTimeout(() => {
      this.takeoverTimer = null;
      if (this.standby && this.canSync() && this.unsynced()) void this.syncNow(true);
    }, TAKEOVER_MS);
  }

  private clearTakeover(): void {
    if (this.takeoverTimer !== null) clearTimeout(this.takeoverTimer);
    this.takeoverTimer = null;
  }

  private clearTimer(which: 'upload' | 'check' | 'retry'): void {
    const timer = which === 'upload' ? this.uploadTimer : which === 'check' ? this.checkTimer : this.retryTimer;
    if (timer !== null) clearTimeout(timer);
    if (which === 'upload') this.uploadTimer = null;
    else if (which === 'check') this.checkTimer = null;
    else this.retryTimer = null;
  }

  private clearTimers(): void {
    this.clearTimer('upload');
    this.clearTimer('check');
    this.clearTimer('retry');
  }

  private subscribeAuth(): void {
    if (this.authOff || this.closed) return;
    this.account = addressOf(this.ports.auth.getState());
    this.authOff = this.ports.auth.onState((s) => {
      const account = addressOf(s);
      if (s.status === 'signed-in' && account !== this.account) {
        this.account = account;
        this.roleChecked = false;
        this.gone = false;
        void this.request();
        return;
      }
      if (s.status === 'signed-in' && (this.state.status === 'needs-sign-in' || this.running)) void this.request();
    });
  }

  private unsubscribeAuth(): void {
    this.authOff?.();
    this.authOff = null;
  }

  private emit(state: SyncState): void {
    this.state = state;
    if (this.closed) return;
    for (const listener of [...this.listeners]) listener(state);
  }
}

export async function runFinalSync(ports: Ports, last: FinalSync): Promise<void> {
  if (last.after) await settledWithin(last.after, LAST_RUN_WAIT_MS);
  const doc = ports.documents.decode(last.state);
  const blobs = new Map(last.blobs);
  let access = last.access;
  const chat = new ChatPart(ports.chats, last.chat);
  let stored = last.link;
  const sync = new RemoteSync(
    ports,
    {
      document: doc,
      chat,
      blobs,
      addBlobs: (more) => {
        for (const [hash, bytes] of more) if (!blobs.has(hash)) blobs.set(hash, bytes.slice());
      },
      accessChanged: (a) => {
        access = a;
      },
      storeLink: async (link) => {
        if (link && (await storeMerged(ports, last.id, doc, blobs, link, access, chat, stored))) stored = link;
      },
    },
    last.link,
    { access: last.access, canEdit: last.canEdit, timers: false },
  );
  try {
    await sync.syncNow(true);
  } catch {} finally {
    sync.close();
    doc.destroy();
    chat.destroy();
  }
}

async function storeMerged(
  ports: Ports,
  id: string,
  doc: ProjectDocument,
  blobs: ReadonlyMap<string, Uint8Array>,
  link: RemoteLink,
  access: ProjectAccess | null,
  chat: SyncedChat,
  from: RemoteLink,
): Promise<boolean> {
  try {
    for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
      const stored = await ports.store.load(id);
      if (!stored) return false;
      const sameFile = stored.remote?.remoteId === from.remoteId;
      const unmoved = sameFile && stored.remote?.revision === from.revision;
      const merged = ports.documents.decode(stored.state);
      try {
        merged.merge(doc.encode());
        const allBlobs = new Map([...stored.blobs, ...blobs]);
        const ours = sameFile ? access : null;
        const storedAccess = stored.access && ours ? mergeAccess(stored.access, ours) : (stored.access ?? ours);
        const storedChat = mergeChatBytes(ports.chats, stored.chat, chat.bytes());
        const kept = unmoved ? link : stored.remote;
        const result = await ports.store.save(storedProject(ports, id, merged, allBlobs, stored.aux, stored.prefetch, kept, storedAccess, stored.compile, storedChat, stored.linkChosenAt), { writes: stored.writes ?? 0 });
        if (result?.status !== 'changed') return unmoved && result?.status !== 'gone';
      } finally {
        merged.destroy();
      }
    }
  } catch {}
  return false;
}

async function localLinks(ports: Pick<Ports, 'store'>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const meta of await ports.store.list()) {
    if (meta.remoteId !== null && !out.has(meta.remoteId)) out.set(meta.remoteId, meta.id);
  }
  return out;
}

export async function listRemoteProjects(ports: Ports): Promise<RemoteListing[]> {
  const [remote, local] = await Promise.all([ports.remote.list(), localLinks(ports)]);
  return remote.map((meta) => ({ remote: meta, localId: local.get(meta.remoteId) ?? null }));
}

export function remoteProjectOpener(ports: Ports): (remoteId: string) => Promise<string> {
  const inFlight = new Map<string, { account: AccountHold; opening: Promise<string> }>();
  return (remoteId) => {
    const existing = inFlight.get(remoteId);
    if (existing && !existing.account.ended) return existing.opening;
    const account = holdAccount(ports.auth);
    const opening: Promise<string> = openRemote(ports, remoteId, account).finally(() => {
      account.stop();
      if (inFlight.get(remoteId)?.opening === opening) inFlight.delete(remoteId);
    });
    inFlight.set(remoteId, { account, opening });
    return opening;
  };
}

async function openRemote(ports: Ports, remoteId: string, account: AccountHold): Promise<string> {
  const local = (await localLinks(ports)).get(remoteId);
  if (local !== undefined) return local;
  const { meta, bytes } = await ports.remote.download(remoteId);
  const content = await decodeProjectFile(ports, bytes);
  const doc = ports.documents.decode(content.state);
  try {
    const id = ports.newId();
    const link: RemoteLink = {
      remoteId: meta.remoteId,
      revision: meta.revision,
      syncedAt: ports.now(),
      syncedFingerprint: syncFingerprint(doc, content.access, chatFingerprint(ports.chats, content.chat)),
      canEdit: meta.canEdit,
      owner: ownerOf(meta),
    };
    if (account.ended) throw new RemoteAuthError('openRemoteProject: the account that asked is no longer signed in');
    const project = storedProject(ports, id, doc, content.blobs, new Map(), [], link, content.access, undefined, content.chat);
    if (ports.store.addLinked) return await ports.store.addLinked(project);
    await ports.store.save(project);
    return id;
  } finally {
    doc.destroy();
  }
}
