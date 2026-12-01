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

export type RemoteFailure = 'auth' | 'network' | 'not-found' | 'quota';

export type RemoteOp = 'list' | 'download' | 'create' | 'update' | 'rename' | 'trash';

export interface RemoteCall {
  op: RemoteOp;
  remoteId: string | null;
  name?: string;
  bytes?: Uint8Array;
  expectedRevision?: string;
  outcome: 'ok' | 'stale' | 'existed' | 'read-only' | 'not-owner' | RemoteFailure;
}

export interface MemoryRemoteFile {
  meta: RemoteProjectMeta;
  bytes: Uint8Array;
  trashed: boolean;
}

export interface MemoryRemoteStoreOptions {
  auth?: AuthPort;
  now?: () => number;
  delayMs?: number;
  accountName?: string;
}

function copyMeta(meta: RemoteProjectMeta): RemoteProjectMeta {
  return { ...meta, owner: meta.owner ? { ...meta.owner } : (meta.owner ?? null) };
}

const errorFor: Record<RemoteFailure, (op: RemoteOp) => Error> = {
  auth: (op) => new RemoteAuthError(`${op}: not signed in, or the token was rejected`),
  network: (op) => new RemoteNetworkError(`${op}: the network request failed`),
  'not-found': (op) => new RemoteNotFoundError(`${op}: the file does not exist or access was removed`),
  quota: (op) => new RemoteQuotaError(`${op}: the storage is full`),
};

export class MemoryRemoteStore implements RemoteProjectStorePort {
  readonly calls: RemoteCall[] = [];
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
      if (f.meta.owner && !f.meta.owner.me) {
        record.outcome = 'not-owner';
        throw new RemoteAuthError('trash: only the owner may trash the file');
      }
      f.trashed = true;
    });
  }

  failWith(failure: RemoteFailure | null): this {
    this.failure = failure;
    return this;
  }

  failNext(failure: RemoteFailure, times = 1): this {
    for (let i = 0; i < times; i++) this.oneShot.push(failure);
    return this;
  }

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

  seed(name: string, bytes: Uint8Array, options: { canEdit?: boolean; owner?: string } = {}): RemoteProjectMeta {
    const f = this.put(name, bytes.slice());
    f.meta = { ...f.meta, canEdit: options.canEdit ?? true, owner: options.owner === undefined ? f.meta.owner ?? null : { name: options.owner, me: false } };
    return copyMeta(f.meta);
  }

  setOwner(remoteId: string, owner: RemoteOwner | null): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f) throw new Error(`setOwner: no file ${remoteId}`);
    f.meta = { ...f.meta, owner: owner ? { ...owner } : null };
    return copyMeta(f.meta);
  }

  setCanEdit(remoteId: string, canEdit: boolean): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f) throw new Error(`setCanEdit: no file ${remoteId}`);
    f.meta = { ...f.meta, canEdit };
    return copyMeta(f.meta);
  }

  writeBehind(remoteId: string, bytes: Uint8Array): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f || f.trashed) throw new Error(`writeBehind: no live file ${remoteId}`);
    this.write(f, bytes.slice());
    return copyMeta(f.meta);
  }

  renameBehind(remoteId: string, name: string): RemoteProjectMeta {
    const f = this.stored.get(remoteId);
    if (!f || f.trashed) throw new Error(`renameBehind: no live file ${remoteId}`);
    f.meta = { ...f.meta, name, modifiedAt: this.tick(f) };
    return copyMeta(f.meta);
  }

  removeBehind(remoteId: string): void {
    const f = this.stored.get(remoteId);
    if (!f) throw new Error(`removeBehind: no file ${remoteId}`);
    f.trashed = true;
  }

  file(remoteId: string): MemoryRemoteFile | null {
    const f = this.stored.get(remoteId);
    return f ? { meta: copyMeta(f.meta), bytes: f.bytes.slice(), trashed: f.trashed } : null;
  }

  files(): MemoryRemoteFile[] {
    return [...this.stored.keys()].map((id) => this.file(id)).filter((f): f is MemoryRemoteFile => f !== null);
  }

  get uploads(): number {
    return this.calls.filter((c) => (c.op === 'create' || c.op === 'update') && c.outcome === 'ok').length;
  }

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

  private tick(f: { seq: number }): number {
    f.seq = ++this.counter;
    return this.now();
  }
}
