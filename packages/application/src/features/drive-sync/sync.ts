import { fingerprint, mergeAccess, type ProjectAccess } from '@core/domain';
import type { DriveSyncPorts as Ports, FinalSync, RemoteLink, RemoteListing, SyncState } from './api';
import type { AuthState } from '../../shared/ports/auth';
import type { ProjectDocument } from '../../shared/ports/project-document';
import type { StoredProject } from '../../shared/ports/project-store';
import { holdAccount, type AccountHold } from '../../shared/account-hold';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, ownerOf, type RemoteOwner, type RemoteProjectMeta } from '../../shared/ports/remote-store';
import { MAX_SAVE_ROUNDS, referencedBlobs, storedProject } from '../../shared/project-storage/import-export';
import { settledWithin } from '../../shared/settled-within';
import { decodeProjectFile, encodeProjectFile, projectFileName } from '../../shared/project-storage/project-file';
import { ChatPart, chatFingerprint, mergeChatBytes } from '../chat/api';

/** The plan's timing constants. */
export const UPLOAD_DEBOUNCE_MS = 5_000;
export const REMOTE_CHECK_MS = 60_000;
export const MAX_MERGE_ROUNDS = 3;
/** Delays before each retry after a network failure: 5 s, then 15 s, then 60 s for every later one. */
export const NETWORK_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000];
/** A standby editor takes over saving after this long with content still unsaved (M3b). */
export const TAKEOVER_MS = 30_000;
/** How long the last run after close waits for the run that was on its way then: a request that never ends must not keep it. */
export const LAST_RUN_WAIT_MS = 60_000;
/** The access list is re-read from Drive at most this often (M3b). */
export const ACCESS_REREAD_MS = 10_000;

type Timer = ReturnType<typeof setTimeout>;

const encoder = new TextEncoder();

/**
 * A fingerprint of what a project file carries: settings, every file with its
 * text or hash, the versions with their labels, and (M4b) the review data when
 * there is any, and (M4c) the file links when there are any. Equal
 * fingerprints mean equal content, whatever the encoded states look like. A
 * project with no thread, no suggestion, tracking off and no file link has the
 * fingerprint it had before M4b, so links stored before stay valid.
 */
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
    // Kept apart from the review part, so a link alone never collides with review data.
    if (content.length === 3) content.push(null);
    content.push(links);
  }
  return fingerprint(encoder.encode(JSON.stringify(content)));
}

/**
 * The fingerprint of what a sync writes: the content and, when there is one,
 * the access list (so a change to the list alone counts as unsynced). With no
 * access list it equals contentFingerprint, so links stored before M3b stay valid.
 */
export function syncFingerprint(doc: ProjectDocument, access: ProjectAccess | null, chat: string | null = null): string {
  const content = contentFingerprint(doc);
  if (chat !== null) {
    // M4i: the chat's own fingerprint (ChatPart.fingerprint, chatFingerprint), only when it shows something, so
    // links stored before M4i stay valid. A chat-only change is a change to save; the content fingerprint does not move.
    return fingerprint(encoder.encode(JSON.stringify([content, access ? mergeAccess(access, access) : null, chat])));
  }
  if (!access) return content;
  // mergeAccess of a list with itself gives its canonical form (sorted lists).
  return fingerprint(encoder.encode(JSON.stringify([content, mergeAccess(access, access)])));
}

/** True when two access lists say the same thing. */
export function sameAccess(a: ProjectAccess | null, b: ProjectAccess | null): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(mergeAccess(a, a)) === JSON.stringify(mergeAccess(b, b));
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
  /**
   * The Drive link stored for this project now: another writer (the dashboard, another tab) may have stored one since
   * this service started. Read before a link creates a file; rejects when the project was removed from the device
   * (no file is made then). Absent: none is read.
   */
  storedLink?(): Promise<RemoteLink | null>;
  /**
   * Stores the link of a file this service just created, unless the stored record already holds a link to another
   * file than `known` (the one this link replaces, or null): that one stays. Returns the link the record keeps; works
   * after close too. Null: the person chose "Keep on this device" in another session since the link began, and the
   * record keeps none. Rejects when the device cannot store it (ProjectDeletedError: the project was removed from the
   * device). Absent: storeLink.
   */
  claimLink?(link: RemoteLink, known: string | null): Promise<RemoteLink | null>;
  /**
   * The access list changed through a merge with the remote file, or an unlink. Called before the merged state is
   * stored. `ownRoom`: the merged list names the room this device's list named already; a session that is in another
   * room made that one by a rotation, and inDrive() says when the remote file holds it.
   */
  accessChanged?(access: ProjectAccess | null, ownRoom?: boolean): void;
  /** A run ended, and this is the access list the remote file holds as far as this service's answers tell. */
  inDrive?(access: ProjectAccess): void;
  /** A remote answer said whether this account may change the file. */
  roleKnown?(canEdit: boolean): void;
  /** This service uploaded content with this fingerprint, and this access list, as this revision (both may have changed here since). */
  uploaded?(revision: string, fingerprint: string, access: ProjectAccess | null): void;
  /** The remote file was merged into the document (versions and labels may have come with it). */
  merged?(): void;
  /** M4i: the project's chat, written with every upload as `.project/chat.bin` and merged at every download. */
  readonly chat?: ChatPart;
}

export interface RemoteSyncOptions {
  /** The access list as stored locally. */
  access?: ProjectAccess | null;
  /** Whether this account may change the remote file, when already known. */
  canEdit?: boolean | null;
  /** false: arms no timer at all (the one last run after a session closed). Default true. */
  timers?: boolean;
}

/** Thrown inside a run that a close, link or unlink made obsolete; the run then ends quietly. */
const STALE = Symbol('stale sync run');

/** The account's address, whatever its case; null when there is none. */
function addressOf(s: AuthState): string | null {
  return 'account' in s ? s.account.email.toLowerCase() : null;
}

/** The sign-in, the connection or the quota: the same request may pass later, and a create may have been done. */
function isPassing(error: unknown): boolean {
  return error instanceof RemoteAuthError || error instanceof RemoteNetworkError || error instanceof RemoteQuotaError;
}

/**
 * The owner a link keeps (M4g): what the remote's answer says, else what the
 * link knew before (an answer that does not say never forgets it), else null.
 */
export function linkOwner(meta: RemoteProjectMeta, previous: RemoteLink | null): RemoteOwner | null {
  return ownerOf(meta) ?? ownerOf(previous);
}

/** This account as the owner of a file it just created, when the remote's answer does not say: its name, else its email. */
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
 *
 * M3b adds:
 * - the access list, written with every upload as `.project/access.json`,
 *   merged with mergeAccess at every download, and counted in the fingerprint;
 * - the role: a remote answer with canEdit false makes this a viewer's
 *   service, which never uploads (a run that would upload with the role still
 *   unknown lists the remote first);
 * - standby: in a room where another editor saves, no document upload; the
 *   saver's `saved` is recorded without a download when the content matches
 *   (recordSaved), and content unsaved for TAKEOVER_MS runs one forced sync.
 *   A change to the access list is uploaded at once, standby or not, and so
 *   is its retry when that write fails.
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
  /** The generation of the upload on its way, until the remote answers it (it clears mustUpload as it starts); null: none. */
  private uploading: number | null = null;
  /** True while this service merges a remote state, so the document changes it fires are not the user's. */
  private merging = false;
  /** The remote file's name as last seen. */
  private remoteName: string | null = null;
  /** The project's access list as last merged or changed here; written with every upload. */
  private access: ProjectAccess | null;
  /** The access list the remote file holds, as the last upload of this service or download told; null: not known. */
  private inDrive: ProjectAccess | null = null;
  /** An access list changed here is not in the remote file yet: every run is forced until it is (M3b rule 8). */
  private accessDue = false;
  /** Whether this account may change the remote file; null until a remote answer tells. */
  private canEdit: boolean | null;
  /** Another editor in the room saves (M3b rule 7). */
  private standby = false;
  /** The next run may upload while standing by (an access change, a takeover). */
  private forceNext = false;
  private takeoverTimer: Timer | null = null;
  private lastAccessRead = -Infinity;
  /** A remote answer in this session said what the role is. */
  private roleChecked = false;
  /** A remote answer in this session told what the file holds: it is what the link names, or it was merged, or written. */
  private read = false;
  /** The revision downloaded last: the bytes of a binary it does not hold are not in the file. */
  private pulled: string | null = null;
  private readonly timers: boolean;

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
  /** The account this service last ran for: what it was told of its role, or that the file is gone for it, is no other's. */
  private account: string | null = null;
  /**
   * The id of the file a link of this session is creating, and the account it is for, until its create is answered:
   * the next try uses it again, and takes the file an earlier one made when its answer was lost.
   */
  private fileId: { id: string; account: string | null } | null = null;
  /** The run close() dropped: its request may still be on its way. Never rejects. */
  private ending: Promise<void> | null = null;
  private closed = false;
  /** The generation close() ended: a link of that generation whose file Drive already made is still stored. */
  private closedGen = -1;

  constructor(
    private readonly ports: Ports,
    private readonly host: SyncHost,
    link: RemoteLink | null,
    options: RemoteSyncOptions = {},
  ) {
    this.link = link ? { ...link } : null;
    this.access = options.access ?? null;
    // The role as the remote last said it, stored with the link: known from the first moment, offline too.
    this.canEdit = options.canEdit ?? this.link?.canEdit ?? null;
    this.timers = options.timers ?? true;
    // Changes made after the last sync on this device (for example closed before the upload ran).
    this.mustUpload = this.link !== null && this.fingerprint() !== this.link.syncedFingerprint;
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

  getAccess(): ProjectAccess | null {
    return this.access;
  }

  /** What this side holds, as syncFingerprint counts it: content, access list and chat. */
  fingerprint(): string {
    return syncFingerprint(this.host.document, this.access, this.host.chat?.fingerprint() ?? null);
  }

  /** Whether this account may change the remote file: null while no remote answer told. */
  getCanEdit(): boolean | null {
    return this.canEdit;
  }

  getLink(): RemoteLink | null {
    return this.link ? { ...this.link } : null;
  }

  /**
   * This service read the remote file in this session, whatever became of its runs since (decision 5: a session joins
   * its room from then on). False again when it goes on with another file.
   */
  hasRead(): boolean {
    return this.read;
  }

  /** The remote file does not hold everything here yet: linked with something to upload, or an upload (the first one too) on its way. */
  hasUnsynced(): boolean {
    if (this.linking) return true;
    return this.link !== null && !this.gone && (this.unsynced() || this.uploading === this.gen);
  }

  /**
   * An access list changed on this device (sharing turned on, a key added, the
   * room rotated). It is uploaded at once, standby or not (M3b rule 8).
   * Resolves when that run ended; the state tells how.
   */
  setAccess(access: ProjectAccess): Promise<void> {
    this.access = access;
    this.accessDue = true;
    this.mustUpload = true;
    if (this.state.status === 'synced') this.emit({ status: 'pending' });
    return this.syncNow(true);
  }

  /**
   * Re-reads the remote file for its access list (an unknown signer, a moved room): at most once every ACCESS_REREAD_MS
   * unless urgent. Resolves once that read ended, whatever its result; never rejects.
   */
  refreshAccess(urgent = false): Promise<void> {
    if (!this.canSync()) return Promise.resolve();
    const now = this.ports.now();
    if (!urgent && now - this.lastAccessRead < ACCESS_REREAD_MS) return Promise.resolve();
    this.lastAccessRead = now;
    return this.syncNow();
  }

  /** An access list changed here is not in the remote file yet. */
  accessPending(): boolean {
    return this.accessDue;
  }

  /** Standing by (another editor saves) or not. */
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

  /**
   * Another editor saved `revision`, holding content with fingerprint `fp`.
   * When that equals this side's content now, the revision is recorded as
   * synced, with no download. True when recorded.
   */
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

  /** The document changed by the user (not by a merge). */
  noteChange(): void {
    if (this.closed || this.merging) return;
    this.changeSeq++;
    if (this.state.status === 'synced' && this.canEdit !== false) this.emit({ status: 'pending' });
  }

  /** A local save settled: the upload follows UPLOAD_DEBOUNCE_MS after the last one. */
  noteSaved(): void {
    if (!this.canSync() || this.running || this.linking || !this.unsynced()) return;
    // Signed out: the sign-in resumes the work. Offline: the retry timer owns the next attempt.
    if (this.state.status === 'needs-sign-in' || this.state.status === 'offline') return;
    if (this.standby) {
      this.armTakeover();
      return;
    }
    this.armUpload();
  }

  /** Runs now (after the run in progress, if any). Never rejects; the state tells how it went. `force`: may upload while standing by. */
  syncNow(force = false): Promise<void> {
    if (!this.canSync()) return Promise.resolve();
    if (force) this.forceNext = true;
    this.clearTimer('upload');
    this.clearTimer('retry');
    return this.request();
  }

  /**
   * Creates the remote file from the current state, and resolves once its link is stored. Does nothing when already
   * linked to a live file; takes the link another writer stored instead of creating a second file, also when it fails
   * to create one. Rejects when the file cannot be created, when the device cannot store the link (the file then goes
   * to Drive's trash; ProjectDeletedError when the project was deleted meanwhile), and when the session closes before
   * the file is created; a close after that waits for nothing, and the link is still stored.
   */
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

  /** The "Save to Google Drive" on its way (after close() too), or null. */
  linkInFlight(): Promise<void> | null {
    return this.linking;
  }

  /** Forgets the remote file; the project stays on this device. */
  async unlinkFromRemote(): Promise<void> {
    if (this.closed) throw new Error('project session is closed');
    this.leaveFile();
    this.replaceAccess(null);
    this.emit({ status: 'local-only' });
    await this.host.storeLink(null);
  }

  /** Lets go of the remote file and of what is known of it; a run in flight on it drops its results. */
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

  /** Another file's access list (or none) in place of this one's: a list belongs to the file it was made for. */
  private replaceAccess(access: ProjectAccess | null): void {
    if (sameAccess(this.access, access)) return;
    this.access = access;
    this.host.accessChanged?.(access);
  }

  /**
   * Stops every timer and listener at once; a run in flight drops its results. Never waits for the remote. A link
   * whose file Drive is creating is the exception: its answer still stores the link (doLink, linkLive).
   */
  close(): void {
    if (this.closed) return;
    this.closedGen = this.gen;
    this.ending = this.running;
    this.closed = true;
    this.bump();
    this.unsubscribeAuth();
    this.listeners.clear();
  }

  /** Settles once the run that close() dropped has its answer from the remote; at once when there was none. */
  ended(): Promise<void> {
    return this.ending ?? Promise.resolve();
  }

  // --- runs ---

  private canSync(): boolean {
    return !this.closed && this.link !== null && !this.gone;
  }

  /** Something here is not in the remote file. A viewer has nothing to upload, ever. */
  private unsynced(): boolean {
    return this.canEdit !== false && (this.changeSeq !== this.uploadedSeq || this.mustUpload);
  }

  /** This run uploads what is unsynced: not while standing by, unless forced. */
  private uploads(force: boolean): boolean {
    return this.unsynced() && (!this.standby || force);
  }

  /** A current binary file whose bytes are not here (they are on their way in the room, or only in the remote file): it cannot be written. */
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

  /** One run. Never rejects. */
  private async run(gen: number): Promise<void> {
    this.clearTimers();
    const force = this.forceNext || this.accessDue;
    this.forceNext = false;
    this.emit({ status: 'syncing' });
    try {
      // Before a first upload, a remote answer must tell whether this account may write: a viewer must not try.
      let checked: RemoteProjectMeta | null | undefined;
      // The stored role may be stale (the owner changed it while this device was away): checked once per session first.
      if (!this.roleChecked && this.uploads(force)) checked = await this.remoteMeta(gen);
      if (checked && checked.revision === this.current().revision) this.read = true;
      let merges = 0;
      for (;;) {
        // Bytes that are not here may be in the remote file: it is read before it is written, once for each revision.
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
          // Moved, or not listed: the download tells which (a gone file rejects with RemoteNotFoundError).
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
      // The saver (or a lone editor) keeps the file's name; a viewer cannot rename.
      if (this.canEdit !== false && (!this.standby || force)) await this.renameIfNeeded(gen);
      this.retries = 0;
      this.finish(this.unsynced() ? { status: 'pending' } : { status: 'synced', at: this.ports.now() });
    } catch (error) {
      if (error === STALE || gen !== this.gen || this.closed) return;
      if (error instanceof RemoteNotFoundError && this.canEdit !== false) {
        // A write refused to an account that may only read the file now looks like a file that is gone: the list tells.
        let failure: unknown = error;
        try {
          await this.remoteMeta(gen);
        } catch (failed) {
          failure = failed;
        }
        if (gen !== this.gen || this.closed) return;
        // Learnt from the list (learnRole): what is left of this run is a viewer's.
        if (this.getCanEdit() === false) return this.run(gen);
        this.finish(stateFor(failure));
        return;
      }
      // A full remote refuses the write before it says whether the file moved: it is read all the same, once.
      if (error instanceof RemoteQuotaError && !this.read) await this.pull(gen).catch(() => {});
      if (gen !== this.gen || this.closed) return;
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
    const access = this.access;
    const chat = this.host.chat?.bytes() ?? null;
    const fp = this.fingerprint();
    // The revision the snapshot was made on: one recorded while it is encoded (recordSaved) is not in it.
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
      // The access list changed while uploading: still to be written.
      if (this.access !== access) this.mustUpload = true;
      this.clearTakeover();
      await this.setLink(gen, { remoteId: link.remoteId, revision: result.meta.revision, syncedAt: this.ports.now(), syncedFingerprint: fp, canEdit: result.meta.canEdit, owner: linkOwner(result.meta, link) });
      this.host.uploaded?.(result.meta.revision, fp, access);
      return true;
    } catch (error) {
      if (this.uploading === gen) this.uploading = null;
      // Not when the file has it by now: another file is followed, or `saved` was recorded on top of a lost answer.
      if (had && this.link && this.fingerprint() !== this.link.syncedFingerprint) this.mustUpload = true;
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
      // The remote now holds everything this side has.
      this.uploadedSeq = this.changeSeq;
      this.mustUpload = false;
    } else {
      this.mustUpload = true;
    }
    // The fingerprint is always that of the content at `revision`.
    await this.setLink(gen, { remoteId: link.remoteId, revision: meta.revision, syncedAt: this.ports.now(), syncedFingerprint: remoteFp, canEdit: meta.canEdit, owner: linkOwner(meta, link) });
  }

  /**
   * Merges another copy of the project into the session: a downloaded Drive file, or the record another writer
   * stored on this device. Blobs, document, chat and access list; none of it counts as the user's change.
   */
  private mergeIn(content: { state: Uint8Array; blobs: ReadonlyMap<string, Uint8Array>; access: ProjectAccess | null; chat?: Uint8Array | null }): void {
    // Blobs first, so a compile started by the merge finds the new binaries.
    this.host.addBlobs(content.blobs);
    this.merging = true;
    try {
      this.host.document.merge(content.state);
      // M4i: the two chats merged (a part this version cannot read is kept as it is).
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

  /**
   * Another writer of this device's record (another tab, the dashboard) saved it since this session last did: its
   * record is merged in as a pulled Drive file is. Used by the session before it saves again, so neither writer drops
   * what the other saved. `kept` is the link the session goes on with, `moved` whether it names another file than
   * before (or none): the access list is then the stored one, and this service leaves its file for that one, unless
   * it is closed or is making a file itself (its claim decides then). For the same file it keeps its own link: the
   * remote file says which revision is newer at the next run; and what the record brought counts as not in the remote
   * file, unless its link says that just this content is.
   */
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

  /** Runs as linked to a file another writer linked the project to, from now on. */
  private takeLink(link: RemoteLink): void {
    this.link = { ...link, owner: ownerOf(link) };
    this.gone = false;
    this.retries = 0;
    this.remoteName = null;
    this.roleChecked = false;
    this.read = false;
    this.pulled = null;
    this.canEdit = link.canEdit;
    // What was typed before is in that file or not, as its fingerprint says.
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

  /** The listing named an owner the link does not hold yet (a link stored before M4g, or a transfer of ownership): stored at once, like the role. */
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
    // Stored at once, so the next open (offline too) starts with the role the remote last said.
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
    // The chat goes with it: a project used alone keeps its chat in its file too.
    const chat = this.host.chat?.bytes() ?? null;
    const fp = syncFingerprint(doc, null, this.host.chat?.fingerprint() ?? null);
    const name = doc.getSettings().name;
    // The file this link replaces (a gone one), else null, and its access list once this link dropped it.
    const known = this.link?.remoteId ?? null;
    let dropped: ProjectAccess | null = null;
    try {
      // Another writer (the dashboard, another tab) may have put the project in Drive since this session opened: its
      // link is taken, and no second file is made.
      const stored = (await this.host.storedLink?.()) ?? null;
      this.live(gen);
      if (stored && stored.remoteId !== known) {
        this.takeStored(stored);
        return;
      }
      const bytes = await encodeProjectFile(this.ports, { state, blobs, access: null, chat }, this.ports.now());
      this.live(gen);
      const meta = await this.createFile(gen, projectFileName(name), bytes);
      // The file now exists in Drive: a close does not drop its link, which is stored all the same.
      this.linkLive(gen);
      // The new file starts unshared, and so does the link stored for it: the access list goes before the claim,
      // whose save writes the session's list with the link.
      dropped = this.access;
      this.replaceAccess(null);
      // This account created the file: it owns it, whatever the answer says or leaves out.
      // A file an earlier try made (its answer was lost) holds what was there then, or what another device saved since:
      // linked at no revision, so the next run reads it and merges before it writes.
      const existed = meta.existed === true;
      const link: RemoteLink = { remoteId: meta.remoteId, revision: existed ? '' : meta.revision, syncedAt: this.ports.now(), syncedFingerprint: existed ? '' : fp, canEdit: meta.canEdit, owner: ownerOf(meta) ?? selfOwner(this.ports) };
      const kept = this.host.claimLink
        ? await this.host.claimLink({ ...link }, known).catch(async (error: unknown) => {
            // A link the device could not store: the file goes to Drive's trash, the link ends in an error, and the
            // session is as before it.
            await this.ports.remote.trash(link.remoteId).catch(() => {});
            throw error;
          })
        : await this.host.storeLink({ ...link }).then(() => link);
      this.linkLive(gen);
      if (kept?.remoteId !== link.remoteId) {
        // Another writer stored its link, or let the file go, while this file was made: that stays, this file goes to
        // Drive's trash. A trash that fails leaves the file in Drive, unlinked, as a lost create answer does.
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
      // Closed before the file was created: nothing was made, and the caller is told so instead of a success.
      if (error === STALE && this.closed) throw new Error('project session is closed', { cause: error });
      if (error === STALE) return;
      if (gen === this.gen && !this.closed) {
        if (dropped && !this.access) this.replaceAccess(dropped);
        // Another writer may have put the project in Drive while this was tried (a merge meanwhile did not follow it, see
        // absorbStored): the project is there, so that link is taken, as above.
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

  /** The record names another file than the one this service replaces, or was making: it goes on with that one. */
  private takeStored(stored: RemoteLink): void {
    this.replaceAccess(null);
    // The file of an earlier try whose answer was lost, if it was made, is not the project's: to the trash.
    if (this.fileId) void this.ports.remote.trash(this.fileId.id).catch(() => {});
    this.fileId = null;
    this.takeLink(stored);
  }

  /**
   * Creates the remote file, with an id taken before it and kept while no answer says whether the file was made. An
   * error that the create would meet too (sign-in, network, quota) ends it as the id is asked for; with any other, as
   * with an adapter without ids, the file is made without one. An id whose file is in the trash makes no other file: a
   * new one is taken, once.
   */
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
      // Refused for good, or the id's file is gone: the id is of no more use.
      this.fileId = null;
      if (fileId && !again && error instanceof RemoteNotFoundError) return this.createFile(gen, name, bytes, true);
      throw error;
    }
  }

  /** As live(), except that a close alone does not drop a link of the generation close() ended. */
  private linkLive(gen: number): void {
    if (this.closed ? gen === this.closedGen : gen === this.gen) return;
    throw STALE;
  }

  private async setLink(gen: number, link: RemoteLink): Promise<void> {
    this.link = link;
    await this.host.storeLink({ ...link });
    this.live(gen);
  }

  /** Emits the state a run ended in and arms the timers that state calls for. */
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
        // Waits for the auth port to report signed-in; the core never opens a sign-in window.
        return;
      case 'error':
        // Gone: nothing runs until linkToRemote(). Full storage or another failure: the next check, local save or syncNow tries again.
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

  /** Makes every run in flight obsolete and stops all timers. */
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

  /** Standing by with content unsaved: one forced sync after TAKEOVER_MS. Later saves do not restart it. */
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
      // During a run too: the sign-out before this sign-in may be what ends that run with needs-sign-in, and no other sign-in follows.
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

// --- the one last run after close ---

/**
 * One last sync run for a session that closed with content not yet in the
 * remote file (an edit made just before leaving). It runs on its own copy of
 * the document, arms no timer, keeps no listener, and stores what it ends with
 * by merging into the stored project (so a later local save is never undone).
 * It starts after the run that was on its way as the session closed, whose
 * write may still land: Drive orders no two requests. Never rejects: a failure
 * leaves the work for the next open, as before.
 */
export async function runFinalSync(ports: Ports, last: FinalSync): Promise<void> {
  if (last.after) await settledWithin(last.after, LAST_RUN_WAIT_MS);
  const doc = ports.documents.decode(last.state);
  const blobs = new Map(last.blobs);
  let access = last.access;
  const chat = new ChatPart(ports.chats, last.chat);
  /** The link as this run last stored it, or as the session left it: what the record holds unless another session moved it. */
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
  } catch {
    // Swallowed: the next open repairs it.
  } finally {
    sync.close();
    doc.destroy();
    chat.destroy();
  }
}

/**
 * Merges a document into the stored project and stores it with this link, when the stored record still has `from`:
 * the same file at the same revision. A record unlinked or linked to another file since (the user chose "Keep on this
 * device" or "Save as a new file" in a session opened meanwhile) keeps its own link and access list; one whose session
 * synced another revision keeps that one, which may be newer (if it is older, the next sync pulls). True when it
 * stored this link. Never rejects.
 */
async function storeMerged(
  ports: Ports,
  id: string,
  doc: ProjectDocument,
  blobs: ReadonlyMap<string, Uint8Array>,
  link: RemoteLink,
  access: ProjectAccess | null,
  chat: ChatPart,
  from: RemoteLink,
): Promise<boolean> {
  try {
    // Saved against the write counter it loaded: when a tab saved in between, merged again into what is stored now.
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
        // The compile choices are this device's: kept as stored.
        // The chat as stored, with what this run holds merged in.
        const storedChat = mergeChatBytes(ports.chats, stored.chat, chat.bytes());
        const kept = unmoved ? link : stored.remote;
        const result = await ports.store.save(storedProject(ports, id, merged, allBlobs, stored.aux, stored.prefetch, kept, storedAccess, stored.compile, storedChat, stored.linkChosenAt), { writes: stored.writes ?? 0 });
        if (result?.status !== 'changed') return unmoved && result?.status !== 'gone';
      } finally {
        merged.destroy();
      }
    }
  } catch {
    // A failed local store: the link stays as it was, and the next sync repairs it.
  }
  return false;
}

// --- projects in the remote store, seen from the app ---

/** Local project ids by the remote file they are linked to; of several (made before addLinked), the newest copy wins. */
async function localLinks(ports: Pick<Ports, 'store'>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  // The listing says which projects are linked: no project is loaded to find out.
  for (const meta of await ports.store.list()) {
    if (meta.remoteId !== null && !out.has(meta.remoteId)) out.set(meta.remoteId, meta.id);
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
 * when there is one, else downloads it and stores it linked, unless another tab
 * has stored one meanwhile (then that one is returned). Two calls for the
 * same file at once share one download while the account that started it stays
 * signed in; after that a call downloads for itself, and the earlier one stores
 * nothing (RemoteAuthError).
 */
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
  // Refuses a file that is not a project file, or one of a newer format, before anything is stored.
  const content = await decodeProjectFile(ports, bytes);
  const doc = ports.documents.decode(content.state);
  try {
    const id = ports.newId();
    const link: RemoteLink = {
      remoteId: meta.remoteId,
      revision: meta.revision,
      syncedAt: ports.now(),
      syncedFingerprint: syncFingerprint(doc, content.access, chatFingerprint(ports.chats, content.chat)),
      // Known before any session exists: a viewer's session is a viewer's from its first moment.
      canEdit: meta.canEdit,
      owner: ownerOf(meta),
    };
    // Downloaded for an account that is no longer the page's: no copy of it is made here.
    if (account.ended) throw new RemoteAuthError('openRemoteProject: the account that asked is no longer signed in');
    const project = storedProject(ports, id, doc, content.blobs, new Map(), [], link, content.access, undefined, content.chat);
    // Another tab may have opened the same file meanwhile: its copy is the project's, and this download is dropped.
    if (ports.store.addLinked) return await ports.store.addLinked(project);
    await ports.store.save(project);
    return id;
  } finally {
    doc.destroy();
  }
}
