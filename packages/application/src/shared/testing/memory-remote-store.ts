import type { AuthPort } from '../ports/auth';
import {
  RemoteAuthError,
  RemoteNetworkError,
  RemoteNotFoundError,
  RemoteQuotaError,
  type RemoteOwner,
  type RemoteProjectMeta,
  type RemoteProjectStorePort,
} from '../ports/remote-store';

/** The four ways a remote call fails. */
export type RemoteFailure = 'auth' | 'network' | 'not-found' | 'quota';

export type RemoteOp = 'list' | 'download' | 'create' | 'update' | 'rename' | 'trash';

/** One call as the store answered it. */
export interface RemoteCall {
  op: RemoteOp;
  /** null for list and create. */
  remoteId: string | null;
  /** create and rename. */
  name?: string;
  /** create and update: a copy of the bytes sent. */
  bytes?: Uint8Array;
  /** update. */
  expectedRevision?: string;
  /**
   * 'stale': an update refused because the revision moved. 'existed': a create whose id another file has (nothing
   * written). 'read-only': a write to a file this account may only read
   * (rejected with RemoteNotFoundError). 'not-owner': a trash of a file another account owns (rejected with RemoteAuthError).
   */
  outcome: 'ok' | 'stale' | 'existed' | 'read-only' | 'not-owner' | RemoteFailure;
}

export interface MemoryRemoteFile {
  meta: RemoteProjectMeta;
  bytes: Uint8Array;
  /** Trashed by this store's trash(), or removed by removeBehind(). Such a file answers as not found. */
  trashed: boolean;
}

export interface MemoryRemoteStoreOptions {
  /** When given, every call needs auth.token() to be non-null, else it rejects with RemoteAuthError, as the Drive adapter does. */
  auth?: AuthPort;
  /** Clock for modifiedAt. Default Date.now. */
  now?: () => number;
  /** Each call waits this long before it answers (setTimeout, so fake timers control it). Default 0. */
  delayMs?: number;
  /** This account's name, as Drive gives it for the files it owns (M4g). Default 'Me'. */
  accountName?: string;
}

/** A meta as given out: a copy, the owner too. */
function copyMeta(meta: RemoteProjectMeta): RemoteProjectMeta {
  return { ...meta, owner: meta.owner ? { ...meta.owner } : (meta.owner ?? null) };
}

const errorFor: Record<RemoteFailure, (op: RemoteOp) => Error> = {
  auth: (op) => new RemoteAuthError(`${op}: not signed in, or the token was rejected`),
  network: (op) => new RemoteNetworkError(`${op}: the network request failed`),
  'not-found': (op) => new RemoteNotFoundError(`${op}: the file does not exist or access was removed`),
  quota: (op) => new RemoteQuotaError(`${op}: the storage is full`),
};

/**
 * RemoteProjectStorePort in memory, with Drive's revision rules: every content
 * write (create, update, writeBehind) gives the file a new revision; rename and
 * trash do not; update writes only when expectedRevision is the current one.
 * Copies bytes on the way in and out.
 *
 * Scripting for tests:
 * - `newFileId` is not recorded in `calls`, not held by `pause()` and takes no `failNext`; only `failWith` and a
 *   missing token fail it.
 * - `failWith(kind)` makes every later call fail with that error until
 *   `failWith(null)`; `failNext(kind, times)` fails only the next calls. A failed
 *   call changes nothing.
 * - `writeBehind`, `renameBehind`, `removeBehind`, `seed`: another device (or the
 *   user in Drive) changes the remote behind the caller's back.
 * - `setCanEdit(id, false)` (or `seed(name, bytes, { canEdit: false })`): the
 *   file was shared with this account as a viewer. Its meta says canEdit false,
 *   and update and rename reject with RemoteNotFoundError (Drive's 403 for a
 *   write is the same as for a file whose access was removed; an update of an
 *   older revision is refused as stale first), recorded as 'read-only'. Files
 *   default to canEdit true.
 * - Owner (M4g): files this store creates, and `seed`ed ones by default, are
 *   owned by this account (`owner: { name: accountName, me: true }`).
 *   `seed(name, bytes, { owner: 'Bob' })` makes one another account owns (me
 *   false; trash then rejects with RemoteAuthError, recorded as 'not-owner');
 *   `setOwner(id, null)` makes the listing not say who owns it.
 * - `pause()` holds every call (they start, count in `inFlight`, and answer
 *   after `resume()`); `delayMs` delays each one on timers.
 * - `calls` records every call and how it ended; `uploads` counts successful
 *   content writes by callers; `file(id)` and `files()` show what is stored.
 */
export class MemoryRemoteStore implements RemoteProjectStorePort {
  readonly calls: RemoteCall[] = [];
  /** Calls started and not yet answered. */
  inFlight = 0;

  private readonly stored = new Map<string, MemoryRemoteFile & { seq: number }>();
  private failure: RemoteFailure | null = null;
  private readonly oneShot: RemoteFailure[] = [];
  private paused: { promise: Promise<void>; release: () => void } | null = null;
  private counter = 0;
  private readonly auth: AuthPort | undefined;
  private readonly now: () => number;
  private readonly delayMs: number;
  private readonly accountName: string;

  constructor(options: MemoryRemoteStoreOptions = {}) {
    this.auth = options.auth;
    this.accountName = options.accountName ?? 'Me';
    this.now = options.now ?? (() => Date.now());
    this.delayMs = options.delayMs ?? 0;
  }

  // --- RemoteProjectStorePort ---

  list(): Promise<RemoteProjectMeta[]> {
    return this.call({ op: 'list', remoteId: null }, () =>
      [...this.stored.values()]
        .filter((f) => !f.trashed)
        .sort((a, b) => b.meta.modifiedAt - a.meta.modifiedAt || b.seq - a.seq)
        .map((f) => copyMeta(f.meta)),
    );
  }

  download(remoteId: string): Promise<{ meta: RemoteProjectMeta; bytes: Uint8Array }> {
    return this.call({ op: 'download', remoteId }, () => {
      const f = this.live(remoteId, 'download');
      return { meta: copyMeta(f.meta), bytes: f.bytes.slice() };
    });
  }

  async newFileId(): Promise<string> {
    const failure = this.failure ?? (this.auth && this.auth.token() === null ? 'auth' : null);
    if (failure === 'auth' || failure === 'network') throw errorFor[failure]('create');
    return `remote-${++this.counter}`;
  }

  create(name: string, bytes: Uint8Array, id?: string): Promise<RemoteProjectMeta & { existed?: boolean }> {
    const copy = bytes.slice();
    return this.call({ op: 'create', remoteId: null, name, bytes: copy }, (record) => {
      if (id === undefined || !this.stored.has(id)) return copyMeta(this.put(name, copy, id).meta);
      const f = this.live(id, 'create');
      record.outcome = 'existed';
      return { ...copyMeta(f.meta), existed: true };
    });
  }

  update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }> {
    const copy = bytes.slice();
    return this.call({ op: 'update', remoteId, bytes: copy, expectedRevision }, (record) => {
      // As Drive: the revision is read and compared before anything is written, so before the write is refused.
      if (this.live(remoteId, 'update').meta.revision !== expectedRevision) {
        record.outcome = 'stale';
        return { saved: false, meta: copyMeta(this.live(remoteId, 'update').meta) };
      }
      const f = this.writable(remoteId, 'update', record);
      this.write(f, copy);
      return { saved: true, meta: copyMeta(f.meta) };
    });
  }

  rename(remoteId: string, name: string): Promise<RemoteProjectMeta> {
    return this.call({ op: 'rename', remoteId, name }, (record) => {
      const f = this.writable(remoteId, 'rename', record);
      f.meta = { ...f.meta, name, modifiedAt: this.tick(f) };
      return copyMeta(f.meta);
    });
  }

  trash(remoteId: string): Promise<void> {
    return this.call({ op: 'trash', remoteId }, (record) => {
      const f = this.live(remoteId, 'trash');
      // Only the owner may trash; an unknown owner is left to Drive, which this store plays: it allows it.
      if (f.meta.owner && !f.meta.owner.me) {
        record.outcome = 'not-owner';
        throw new RemoteAuthError('trash: only the owner may trash the file');
      }
      f.trashed = true;
    });
  }

  // --- scripting ---

  /** Every later call fails with this error until failWith(null). */
  failWith(failure: RemoteFailure | null): this {
    this.failure = failure;
    return this;
  }

  /** The next `times` calls fail with this error (before any failWith takes effect). */
  failNext(failure: RemoteFailure, times = 1): this {
    for (let i = 0; i < times; i++) this.oneShot.push(failure);
    return this;
  }

  /** Holds every call until resume(). */
  pause(): void {
    if (this.paused) return;
    let release = (): void => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.paused = { promise, release };
  }

  resume(): void {
    const p = this.paused;
    this.paused = null;
    p?.release();
  }

  /**
   * A file another device created. Not counted in `calls` or `uploads`. `canEdit: false`: shared with this account as a
   * viewer. `owner`: the name of another account that owns it (shared with this one); default this account.
   */
  seed(name: string, bytes: Uint8Array, options: { canEdit?: boolean; owner?: string } = {}): RemoteProjectMeta {
    const f = this.put(name, bytes.slice());
    f.meta = { ...f.meta, canEdit: options.canEdit ?? true, owner: options.owner === undefined ? f.meta.owner ?? null : { name: options.owner, me: false } };
    return copyMeta(f.meta);
  }

  /** Who owns the file, as the listing says it; null: the listing does not say. */
  setOwner(remoteId: string, owner: RemoteOwner | null): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f) throw new Error(`setOwner: no file ${remoteId}`);
    f.meta = { ...f.meta, owner: owner ? { ...owner } : null };
    return copyMeta(f.meta);
  }

  /** The owner changes this account's role on the file: false makes it a viewer, true an editor again. The revision does not move. */
  setCanEdit(remoteId: string, canEdit: boolean): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f) throw new Error(`setCanEdit: no file ${remoteId}`);
    f.meta = { ...f.meta, canEdit };
    return copyMeta(f.meta);
  }

  /** Another device saves new content: the revision moves. */
  writeBehind(remoteId: string, bytes: Uint8Array): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f || f.trashed) throw new Error(`writeBehind: no live file ${remoteId}`);
    this.write(f, bytes.slice());
    return copyMeta(f.meta);
  }

  /** The user renames the file in Drive. */
  renameBehind(remoteId: string, name: string): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f || f.trashed) throw new Error(`renameBehind: no live file ${remoteId}`);
    f.meta = { ...f.meta, name, modifiedAt: this.tick(f) };
    return copyMeta(f.meta);
  }

  /** The file is deleted in Drive, or access to it was removed: it answers as not found from now on. */
  removeBehind(remoteId: string): void {
    const f = this.stored.get(remoteId);
    if (!f) throw new Error(`removeBehind: no file ${remoteId}`);
    f.trashed = true;
  }

  /** What is stored for this id (trashed files included), as a copy; null when it never existed. */
  file(remoteId: string): MemoryRemoteFile | null {
    const f = this.stored.get(remoteId);
    return f ? { meta: copyMeta(f.meta), bytes: f.bytes.slice(), trashed: f.trashed } : null;
  }

  /** Every file ever stored, trashed ones included, in creation order. */
  files(): MemoryRemoteFile[] {
    return [...this.stored.keys()].map((id) => this.file(id)).filter((f): f is MemoryRemoteFile => f !== null);
  }

  /** Successful content writes by callers (create, and update with saved: true). */
  get uploads(): number {
    return this.calls.filter((c) => (c.op === 'create' || c.op === 'update') && c.outcome === 'ok').length;
  }

  // --- internals ---

  private async call<T>(record: Omit<RemoteCall, 'outcome'>, op: (record: RemoteCall) => T): Promise<T> {
    this.inFlight++;
    try {
      if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      while (this.paused) await this.paused.promise;
      await Promise.resolve();
      const failure = this.oneShot.shift() ?? this.failure ?? (this.auth && this.auth.token() === null ? 'auth' : null);
      if (failure) {
        this.calls.push({ ...record, outcome: failure });
        throw errorFor[failure](record.op);
      }
      const answered: RemoteCall = { ...record, outcome: 'ok' };
      try {
        const result = op(answered);
        this.calls.push(answered);
        return result;
      } catch (error) {
        if (answered.outcome === 'read-only' || answered.outcome === 'not-owner') this.calls.push(answered);
        else if (error instanceof RemoteNotFoundError) this.calls.push({ ...record, outcome: 'not-found' });
        throw error;
      }
    } finally {
      this.inFlight--;
    }
  }

  private live(remoteId: string, op: RemoteOp): MemoryRemoteFile & { seq: number } {
    const f = this.stored.get(remoteId);
    if (!f || f.trashed) throw errorFor['not-found'](op);
    return f;
  }

  /** A live file this account may change; else RemoteNotFoundError, recorded as 'read-only' when it may read it. */
  private writable(remoteId: string, op: RemoteOp, record: RemoteCall): MemoryRemoteFile & { seq: number } {
    const f = this.live(remoteId, op);
    if (!f.meta.canEdit) {
      record.outcome = 'read-only';
      throw errorFor['not-found'](op);
    }
    return f;
  }

  private put(name: string, bytes: Uint8Array, id?: string): MemoryRemoteFile & { seq: number } {
    const remoteId = id ?? `remote-${++this.counter}`;
    const file = {
      meta: { remoteId, name, modifiedAt: this.now(), revision: `rev-${++this.counter}`, sizeBytes: bytes.length, canEdit: true, owner: { name: this.accountName, me: true } } as RemoteProjectMeta,
      bytes,
      trashed: false,
      seq: this.counter,
    };
    this.stored.set(remoteId, file);
    return file;
  }

  private write(f: MemoryRemoteFile & { seq: number }, bytes: Uint8Array): void {
    f.bytes = bytes;
    f.meta = { ...f.meta, modifiedAt: this.tick(f), revision: `rev-${++this.counter}`, sizeBytes: bytes.length };
  }

  /** The new modifiedAt; also moves the file to the front among equal timestamps. */
  private tick(f: { seq: number }): number {
    f.seq = ++this.counter;
    return this.now();
  }
}
