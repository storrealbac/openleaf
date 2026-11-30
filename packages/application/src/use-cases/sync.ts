import { fingerprint } from '@core/domain';
import type { Ports, RemoteListing, SyncState } from '../index';
import type { ProjectDocument } from '../ports/project-document';
import type { StoredProject } from '../ports/project-store';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError } from '../ports/remote-store';
import { referencedBlobs, storedProject } from './import-export';
import { decodeProjectFile, encodeProjectFile, projectFileName } from './project-file';

/** The plan's timing constants. */
export const UPLOAD_DEBOUNCE_MS = 5_000;
export const REMOTE_CHECK_MS = 60_000;
export const MAX_MERGE_ROUNDS = 3;
/** Delays before each retry after a network failure: 5 s, then 15 s, then 60 s for every later one. */
export const NETWORK_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000];

export type RemoteLink = NonNullable<StoredProject['remote']>;
type Timer = ReturnType<typeof setTimeout>;

const encoder = new TextEncoder();

/**
 * A fingerprint of what a project file carries: settings, every file with its
 * text or hash, and the versions with their labels. Equal fingerprints mean
 * equal content, whatever the encoded states look like.
 */
export function contentFingerprint(doc: ProjectDocument): string {
  const { name, mainFile, engine } = doc.getSettings();
  const files = [...doc.listFiles()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, e]) => (e.kind === 'text' ? [path, 'text', e.encoding, doc.readText(path)] : [path, 'binary', e.hash, e.size]));
  const versions = doc.listVersions().map((v) => [v.id, v.at, v.label]);
  return fingerprint(encoder.encode(JSON.stringify([[name, mainFile, engine], files, versions])));
}

/** What the sync service needs from the session that owns it. */
export interface SyncHost {
  readonly document: ProjectDocument;
  /** The session's blobs by hash (live, not a copy). */
  readonly blobs: ReadonlyMap<string, Uint8Array>;
  /** Adds blobs that arrived with a remote state. */
  addBlobs(blobs: ReadonlyMap<string, Uint8Array>): void;
  /** Stores the project locally with this link. Resolves when stored; never rejects. */
  storeLink(link: RemoteLink | null): Promise<void>;
}

/** Thrown inside a run that a close, link or unlink made obsolete; the run then ends quietly. */
const STALE = Symbol('stale sync run');

function stateFor(error: unknown): SyncState {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof RemoteAuthError) return { status: 'needs-sign-in' };
  if (error instanceof RemoteNetworkError) return { status: 'offline' };
  if (error instanceof RemoteNotFoundError) return { status: 'error', reason: 'remote-gone', message };
  if (error instanceof RemoteQuotaError) return { status: 'error', reason: 'remote-full', message };
  return { status: 'error', reason: 'other', message };
}

/**
 * Keeps one project in step with its remote file. Local first: nothing here
 * is awaited by a local save, a compile or close().
 *
 * One run at a time (`running`), and at most one queued after it. A run
 * uploads when there are local changes the remote lacks, and otherwise checks
 * whether the remote moved; when it moved, it downloads, merges and, if the
 * local side still has something the remote lacks, uploads again, for at most
 * MAX_MERGE_ROUNDS merges. Timers: an upload UPLOAD_DEBOUNCE_MS after the last
 * local save, a check REMOTE_CHECK_MS after the last run, a retry after a
 * network failure. At most one of each exists, and every run start clears them.
 */
export class RemoteSync {
  private link: RemoteLink | null;
  /** The remote file is gone (deleted, or access removed): nothing runs until linkToRemote(). */
  private gone = false;
  private state: SyncState;
  private readonly listeners = new Set<(s: SyncState) => void>();

  /** Counts the user's changes; `uploadedSeq` is the count the remote holds. */
  private changeSeq = 0;
  private uploadedSeq = 0;
  /** The local side holds something the remote lacks that no user change counts (a merge result, an edit from before this session). */
  private mustUpload: boolean;
  /** True while this service merges a remote state, so the document changes it fires are not the user's. */
  private merging = false;
  /** The remote file's name as last seen. */
  private remoteName: string | null = null;

  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private linking: Promise<void> | null = null;
  /** Bumped by link, unlink and close; a run of an older generation drops its results. */
  private gen = 0;
  private uploadTimer: Timer | null = null;
  private checkTimer: Timer | null = null;
  private retryTimer: Timer | null = null;
  private retries = 0;
  private authOff: (() => void) | null = null;
  private closed = false;

  constructor(
    private readonly ports: Ports,
    private readonly host: SyncHost,
    link: RemoteLink | null,
  ) {
    this.link = link ? { ...link } : null;
    // Changes made after the last sync on this device (for example closed before the upload ran).
    this.mustUpload = this.link !== null && contentFingerprint(host.document) !== this.link.syncedFingerprint;
    this.state = !this.link ? { status: 'local-only' } : this.mustUpload ? { status: 'pending' } : { status: 'synced', at: this.link.syncedAt };
  }

  /** For a linked project: listens for sign-in and runs once now, to pick up what other devices did. */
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

  /** The document changed by the user (not by a merge). */
  noteChange(): void {
    if (this.closed || this.merging) return;
    this.changeSeq++;
    if (this.state.status === 'synced') this.emit({ status: 'pending' });
  }

  /** A local save settled: the upload follows UPLOAD_DEBOUNCE_MS after the last one. */
  noteSaved(): void {
    if (!this.canSync() || this.running || this.linking || !this.unsynced()) return;
    // Signed out: the sign-in resumes the work. Offline: the retry timer owns the next attempt.
    if (this.state.status === 'needs-sign-in' || this.state.status === 'offline') return;
    this.armUpload();
  }

  /** Runs now (after the run in progress, if any). Never rejects; the state tells how it went. */
  syncNow(): Promise<void> {
    if (!this.canSync()) return Promise.resolve();
    this.clearTimer('upload');
    this.clearTimer('retry');
    return this.request();
  }

  /** Creates the remote file from the current state. Does nothing when already linked to a live file. */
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

  /** Forgets the remote file; the project stays on this device. */
  async unlinkFromRemote(): Promise<void> {
    if (this.closed) throw new Error('project session is closed');
    this.bump();
    this.unsubscribeAuth();
    this.link = null;
    this.gone = false;
    this.mustUpload = false;
    this.retries = 0;
    this.remoteName = null;
    this.emit({ status: 'local-only' });
    await this.host.storeLink(null);
  }

  /** Stops every timer and listener at once; a run in flight drops its results. Never waits for the remote. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.bump();
    this.unsubscribeAuth();
    this.listeners.clear();
  }

  // --- runs ---

  private canSync(): boolean {
    return !this.closed && this.link !== null && !this.gone;
  }

  private unsynced(): boolean {
    return this.changeSeq !== this.uploadedSeq || this.mustUpload;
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

  /** One run. Never rejects. */
  private async run(gen: number): Promise<void> {
    this.clearTimers();
    this.emit({ status: 'syncing' });
    try {
      let merges = 0;
      for (;;) {
        if (this.unsynced()) {
          if (await this.upload(gen)) break;
        } else {
          const meta = await this.remoteMeta(gen);
          if (meta && meta.revision === this.current().revision) {
            this.remoteName = meta.name;
            break;
          }
          // Moved, or not listed: the download tells which (a gone file rejects with RemoteNotFoundError).
        }
        merges++;
        await this.pull(gen);
        if (!this.unsynced()) break;
        if (merges >= MAX_MERGE_ROUNDS) {
          this.finish({
            status: 'error',
            reason: 'other',
            message: `the remote file kept changing during ${MAX_MERGE_ROUNDS} merge rounds; the next sync tries again`,
          });
          return;
        }
      }
      await this.renameIfNeeded(gen);
      this.retries = 0;
      this.finish(this.unsynced() ? { status: 'pending' } : { status: 'synced', at: this.ports.now() });
    } catch (error) {
      if (error === STALE || gen !== this.gen || this.closed) return;
      this.finish(stateFor(error));
    }
  }

  /** Uploads a snapshot taken now. True when it was saved; false when the remote moved (nothing written). */
  private async upload(gen: number): Promise<boolean> {
    const doc = this.host.document;
    const seq = this.changeSeq;
    const had = this.mustUpload;
    const state = doc.encode();
    const blobs = referencedBlobs(doc, this.host.blobs);
    const fp = contentFingerprint(doc);
    this.mustUpload = false;
    try {
      const bytes = await encodeProjectFile(this.ports, { state, blobs, access: null }, this.ports.now());
      this.live(gen);
      const link = this.current();
      const result = await this.ports.remote.update(link.remoteId, bytes, link.revision);
      this.live(gen);
      this.remoteName = result.meta.name;
      if (!result.saved) {
        this.mustUpload ||= had;
        return false;
      }
      this.uploadedSeq = seq;
      await this.setLink(gen, { remoteId: link.remoteId, revision: result.meta.revision, syncedAt: this.ports.now(), syncedFingerprint: fp });
      return true;
    } catch (error) {
      this.mustUpload ||= had;
      throw error;
    }
  }

  /** Downloads the remote file and merges it into the document; the link then names the downloaded revision. */
  private async pull(gen: number): Promise<void> {
    const link = this.current();
    const { meta, bytes } = await this.ports.remote.download(link.remoteId);
    this.live(gen);
    const content = await decodeProjectFile(this.ports, bytes);
    this.live(gen);
    const theirs = this.ports.documents.decode(content.state);
    let remoteFp: string;
    try {
      remoteFp = contentFingerprint(theirs);
    } finally {
      theirs.destroy();
    }
    // Blobs first, so a compile started by the merge finds the new binaries.
    this.host.addBlobs(content.blobs);
    this.merging = true;
    try {
      this.host.document.merge(content.state);
    } finally {
      this.merging = false;
    }
    this.remoteName = meta.name;
    if (contentFingerprint(this.host.document) === remoteFp) {
      // The remote now holds everything this side has.
      this.uploadedSeq = this.changeSeq;
      this.mustUpload = false;
    } else {
      this.mustUpload = true;
    }
    // The fingerprint is always that of the content at `revision`.
    await this.setLink(gen, { remoteId: link.remoteId, revision: meta.revision, syncedAt: this.ports.now(), syncedFingerprint: remoteFp });
  }

  private async remoteMeta(gen: number) {
    const link = this.current();
    const metas = await this.ports.remote.list();
    this.live(gen);
    return metas.find((m) => m.remoteId === link.remoteId) ?? null;
  }

  /** The project's name is the authority for the remote file's name. Runs inside a run, so never beside an upload. */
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
    const fp = contentFingerprint(doc);
    const name = doc.getSettings().name;
    try {
      const bytes = await encodeProjectFile(this.ports, { state, blobs, access: null }, this.ports.now());
      this.live(gen);
      const meta = await this.ports.remote.create(projectFileName(name), bytes);
      this.live(gen);
      this.gone = false;
      this.uploadedSeq = seq;
      this.mustUpload = false;
      this.retries = 0;
      this.remoteName = meta.name;
      await this.setLink(gen, { remoteId: meta.remoteId, revision: meta.revision, syncedAt: this.ports.now(), syncedFingerprint: fp });
      this.subscribeAuth();
      this.finish(this.unsynced() ? { status: 'pending' } : { status: 'synced', at: this.ports.now() });
    } catch (error) {
      if (error === STALE) return;
      if (gen === this.gen && !this.closed) this.emit(before);
      throw error;
    }
  }

  private async setLink(gen: number, link: RemoteLink): Promise<void> {
    this.link = link;
    await this.host.storeLink({ ...link });
    this.live(gen);
  }

  /** Emits the state a run ended in and arms the timers that state calls for. */
  private finish(state: SyncState): void {
    this.clearTimers();
    this.emit(state);
    switch (state.status) {
      case 'synced':
      case 'pending':
        this.armCheck();
        if (this.unsynced() && !this.queued) this.armUpload();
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
        // Waits for the auth port to report signed-in; the core never opens a sign-in window.
        return;
      case 'error':
        if (state.reason === 'remote-gone') {
          this.gone = true;
          return;
        }
        // Full storage or another failure: the next check, local save or syncNow tries again.
        this.armCheck();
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

  /** Makes every run in flight obsolete and stops all timers. */
  private bump(): void {
    this.gen++;
    this.running = null;
    this.queued = null;
    this.clearTimers();
  }

  private armUpload(): void {
    this.clearTimer('upload');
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
    this.authOff = this.ports.auth.onState((s) => {
      if (s.status === 'signed-in' && this.state.status === 'needs-sign-in') void this.request();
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

// --- projects in the remote store, seen from the app ---

/** Local project ids by the remote file they are linked to; the newest local copy wins. */
async function localLinks(ports: Pick<Ports, 'store'>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const meta of await ports.store.list()) {
    const stored = await ports.store.load(meta.id);
    if (stored?.remote && !out.has(stored.remote.remoteId)) out.set(stored.remote.remoteId, meta.id);
  }
  return out;
}

/** The remote store's projects, newest first, each with the local project linked to it, if any. */
export async function listRemoteProjects(ports: Ports): Promise<RemoteListing[]> {
  const [remote, local] = await Promise.all([ports.remote.list(), localLinks(ports)]);
  return remote.map((meta) => ({ remote: meta, localId: local.get(meta.remoteId) ?? null }));
}

/**
 * openRemoteProject for one app: returns the local project linked to the file
 * when there is one, else downloads it and stores it linked. Two calls for the
 * same file at once share one download.
 */
export function remoteProjectOpener(ports: Ports): (remoteId: string) => Promise<string> {
  const inFlight = new Map<string, Promise<string>>();
  return (remoteId) => {
    const existing = inFlight.get(remoteId);
    if (existing) return existing;
    const opening = openRemote(ports, remoteId).finally(() => {
      inFlight.delete(remoteId);
    });
    inFlight.set(remoteId, opening);
    return opening;
  };
}

async function openRemote(ports: Ports, remoteId: string): Promise<string> {
  const local = (await localLinks(ports)).get(remoteId);
  if (local !== undefined) return local;
  const { meta, bytes } = await ports.remote.download(remoteId);
  // Refuses a file that is not a project file, or one of a newer format, before anything is stored.
  const content = await decodeProjectFile(ports, bytes);
  const doc = ports.documents.decode(content.state);
  try {
    const id = ports.newId();
    const link: RemoteLink = { remoteId: meta.remoteId, revision: meta.revision, syncedAt: ports.now(), syncedFingerprint: contentFingerprint(doc) };
    await ports.store.save(storedProject(ports, id, doc, content.blobs, new Map(), [], link));
    return id;
  } finally {
    doc.destroy();
  }
}
