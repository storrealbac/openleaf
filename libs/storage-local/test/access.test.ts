import { describe, expect, it } from 'vitest';
import type { ProjectAccess } from '@core/domain';
import type { StoredProject } from '@core/application';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

const encoder = new TextEncoder();
const LINK = { remoteId: 'drive-file-1', revision: 'rev-3', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64), canEdit: true, owner: null };
/** The link as M2 stored it: no canEdit. */
const M2_LINK = { remoteId: LINK.remoteId, revision: LINK.revision, syncedAt: LINK.syncedAt, syncedFingerprint: LINK.syncedFingerprint };
const key = (c: string): string => `${c.repeat(42)}A`;
const ACCESS: ProjectAccess = {
  roomId: 'r'.repeat(32),
  roomKey: key('k'),
  epoch: 3,
  editors: [{ publicKey: key('a'), email: 'ada@example.test', addedAt: 1_700_000_000_000 }],
  removed: [{ publicKey: key('b'), at: 1_700_000_100_000 }],
};

function project(id: string, updatedAt: number, overrides: Partial<StoredProject> = {}): StoredProject {
  return {
    meta: { id, name: `Project ${id}`, updatedAt, sizeBytes: 10, remoteId: null },
    state: encoder.encode(`state of ${id}`),
    blobs: new Map(),
    aux: new Map(),
    prefetch: [],
    remote: null,
    access: null,
    compile: { stopOnFirstError: false, draft: false },
    ...overrides,
  };
}

/** Opens `dbName` at `version` without the store, creating M1's three stores if the database is new. */
function rawOpen(dbName: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, version);
    open.onupgradeneeded = () => {
      const db = open.result;
      for (const name of ['projects', 'contents', 'blobs']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, name === 'projects' ? { keyPath: 'id' } : undefined);
      }
    };
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => resolve(open.result);
  });
}

function run(db: IDBDatabase, fn: (tx: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['projects', 'contents', 'blobs'], 'readwrite');
    fn(tx);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('aborted'));
  });
}

function read<T>(db: IDBDatabase, store: string, id: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('read failed'));
  });
}

/** Records exactly as M2 wrote them: version 1, `remote` in contents, no `remoteId`, no `access`. */
async function m2Database(): Promise<string> {
  const dbName = freshDbName();
  const db = await rawOpen(dbName, 1);
  await run(db, (tx) => {
    tx.objectStore('projects').put({ id: 'linked', name: 'Linked', updatedAt: 2, sizeBytes: 7 });
    tx.objectStore('contents').put({ state: encoder.encode('m2 state'), aux: [], prefetch: [], remote: M2_LINK }, 'linked');
    tx.objectStore('projects').put({ id: 'local', name: 'Local', updatedAt: 1, sizeBytes: 7 });
    tx.objectStore('contents').put({ state: encoder.encode('m1 state'), aux: [], prefetch: [] }, 'local');
  });
  db.close();
  return dbName;
}

describe('createIndexedDbStore: the access list and the listed remoteId (M3b)', () => {
  it('lists a project linked before M3b with the remoteId of its stored link, and loads it with access null', async () => {
    const store = createIndexedDbStore(await m2Database());
    expect(await store.list()).toEqual([
      { id: 'linked', name: 'Linked', updatedAt: 2, sizeBytes: 7, remoteId: 'drive-file-1', owner: null, canEdit: true },
      { id: 'local', name: 'Local', updatedAt: 1, sizeBytes: 7, remoteId: null, owner: null, canEdit: true },
    ]);
    const linked = await store.load('linked');
    expect(linked?.meta.remoteId).toBe('drive-file-1');
    // A link saved before canEdit existed loads with canEdit true.
    expect(linked?.remote).toEqual(LINK);
    expect(linked?.access).toBeNull();
    expect(linked?.state).toEqual(encoder.encode('m2 state'));
    expect((await store.load('local'))?.access).toBeNull();
  });

  it('migrates once, on opening: the listing record itself holds remoteId afterwards (and, after the first list, the owner and canEdit of M4g)', async () => {
    const dbName = await m2Database();
    await createIndexedDbStore(dbName).list();
    const db = await rawOpen(dbName, 2);
    try {
      expect(db.version).toBe(2);
      expect(await read(db, 'projects', 'linked')).toEqual({ id: 'linked', name: 'Linked', updatedAt: 2, sizeBytes: 7, remoteId: 'drive-file-1', owner: null, canEdit: true });
      expect(await read(db, 'projects', 'local')).toEqual({ id: 'local', name: 'Local', updatedAt: 1, sizeBytes: 7, remoteId: null });
    } finally {
      db.close();
    }
  });

  it('keeps the access list across store instances (a page reload)', async () => {
    const dbName = freshDbName();
    await createIndexedDbStore(dbName).save(project('p', 1, { remote: LINK, access: ACCESS }));
    const loaded = await createIndexedDbStore(dbName).load('p');
    expect(loaded?.access).toEqual(ACCESS);
    expect(loaded?.meta.remoteId).toBe('drive-file-1');
  });

  it('loads a stored access list that is not well formed as null', async () => {
    const dbName = freshDbName();
    const store = createIndexedDbStore(dbName);
    await store.save(project('p', 1, { access: ACCESS }));
    const db = await rawOpen(dbName, 2);
    try {
      const contents = await read<Record<string, unknown>>(db, 'contents', 'p');
      await run(db, (tx) => tx.objectStore('contents').put({ ...contents, access: { ...ACCESS, epoch: 'three' } }, 'p'));
    } finally {
      db.close();
    }
    const again = await createIndexedDbStore(dbName).load('p');
    expect(again?.access).toBeNull();
    expect(again?.state).toEqual(encoder.encode('state of p'));
  });

  it('still issues the whole write of a shared project in the calling task, with no read first', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 1, { remote: LINK, access: ACCESS }));
    const reads: string[] = [];
    const commits: IDBTransaction[] = [];
    const proto = IDBObjectStore.prototype;
    const { getAllKeys, getAll, get, openCursor } = proto;
    const commit = IDBTransaction.prototype.commit;
    proto.getAllKeys = function (this: IDBObjectStore, ...args: Parameters<typeof getAllKeys>) {
      reads.push('getAllKeys');
      return getAllKeys.apply(this, args);
    };
    proto.getAll = function (this: IDBObjectStore, ...args: Parameters<typeof getAll>) {
      reads.push('getAll');
      return getAll.apply(this, args);
    };
    proto.get = function (this: IDBObjectStore, ...args: Parameters<typeof get>) {
      reads.push('get');
      return get.apply(this, args);
    };
    proto.openCursor = function (this: IDBObjectStore, ...args: Parameters<typeof openCursor>) {
      reads.push('openCursor');
      return openCursor.apply(this, args);
    };
    IDBTransaction.prototype.commit = function (this: IDBTransaction) {
      commits.push(this);
      commit.call(this);
    };
    const rotated: ProjectAccess = { ...ACCESS, epoch: 4, roomId: 's'.repeat(32) };
    let saved: ReturnType<typeof store.save>;
    try {
      saved = store.save(project('p', 2, { remote: LINK, access: rotated }));
      // Synchronously, before any task or microtask runs.
      expect(reads).toEqual([]);
      expect(commits).toHaveLength(1);
    } finally {
      Object.assign(proto, { getAllKeys, getAll, get, openCursor });
      IDBTransaction.prototype.commit = commit;
    }
    await saved;
    expect((await store.load('p'))?.access).toEqual(rotated);
  });
});
