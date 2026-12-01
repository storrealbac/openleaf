import { describe, expect, it } from 'vitest';
import type { StoredProject } from '@core/application';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

const encoder = new TextEncoder();
const LINK = { remoteId: 'drive-file-1', revision: 'rev-3', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64), canEdit: true, owner: null };
const HASH_A = 'a'.repeat(64);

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

/** Runs one transaction on a raw connection to `dbName`, creating M1's three stores if the database is new. */
function withRawDb(dbName: string, fn: (db: IDBDatabase) => IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('contents');
      db.createObjectStore('blobs');
    };
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = fn(db);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('aborted'));
      };
    };
  });
}

describe('createIndexedDbStore: the remote link (M2)', () => {
  it('loads a project saved before M2, whose record has no remote key, with remote null', async () => {
    const dbName = freshDbName();
    // Exactly the records M1 wrote: no `remote` anywhere, database version 1.
    await withRawDb(dbName, (db) => {
      const tx = db.transaction(['projects', 'contents', 'blobs'], 'readwrite');
      tx.objectStore('projects').put({ id: 'old', name: 'Old project', updatedAt: 5, sizeBytes: 7 });
      tx.objectStore('contents').put({ state: encoder.encode('m1 state'), aux: [], prefetch: ['tex/latex/base/article.cls'] }, 'old');
      tx.objectStore('blobs').put(encoder.encode('image'), ['old', HASH_A]);
      return tx;
    });
    const store = createIndexedDbStore(dbName);
    const loaded = await store.load('old');
    expect(loaded?.remote).toBeNull();
    expect(loaded?.state).toEqual(encoder.encode('m1 state'));
    expect(loaded?.blobs.get(HASH_A)).toEqual(encoder.encode('image'));
    expect(await store.list()).toEqual([{ id: 'old', name: 'Old project', updatedAt: 5, sizeBytes: 7, remoteId: null, owner: null, canEdit: true }]);

    // Linking it later is an ordinary save.
    expect(loaded).not.toBeNull();
    if (!loaded) return;
    await store.save({ ...loaded, remote: LINK });
    expect((await createIndexedDbStore(dbName).load('old'))?.remote).toEqual(LINK);
  });

  it('keeps canEdit false (a viewer) across a reload, and true again after a later save', async () => {
    const dbName = freshDbName();
    const viewer = { ...LINK, canEdit: false };
    await createIndexedDbStore(dbName).save(project('p', 1, { remote: viewer }));
    expect((await createIndexedDbStore(dbName).load('p'))?.remote).toEqual(viewer);
    await createIndexedDbStore(dbName).save(project('p', 2, { remote: LINK }));
    expect((await createIndexedDbStore(dbName).load('p'))?.remote?.canEdit).toBe(true);
  });

  it('keeps the link across store instances (a page reload)', async () => {
    const dbName = freshDbName();
    await createIndexedDbStore(dbName).save(project('p', 1, { remote: LINK }));
    expect((await createIndexedDbStore(dbName).load('p'))?.remote).toEqual(LINK);
  });

  it('stores a copy of the link: changing the saved or loaded object later changes nothing', async () => {
    const store = createIndexedDbStore(freshDbName());
    const link = { ...LINK };
    await store.save(project('p', 1, { remote: link }));
    link.revision = 'changed';
    const loaded = await store.load('p');
    expect(loaded?.remote).toEqual(LINK);
    if (loaded?.remote) loaded.remote.revision = 'changed again';
    expect((await store.load('p'))?.remote).toEqual(LINK);
  });

  it('still issues the whole write of a linked project in the calling task, with no read first', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 1, { remote: LINK }));
    const reads: string[] = [];
    const commits: IDBTransaction[] = [];
    const proto = IDBObjectStore.prototype;
    const { getAllKeys, getAll, get } = proto;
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
    IDBTransaction.prototype.commit = function (this: IDBTransaction) {
      commits.push(this);
      commit.call(this);
    };
    const { put } = proto;
    const puts: [string, unknown][] = [];
    proto.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      puts.push([this.name, args[0]]);
      return put.apply(this, args);
    };
    // M4g: the owner travels with the link, and the caller's stale meta is ignored.
    const moved = { ...LINK, revision: 'rev-4', syncedAt: LINK.syncedAt + 1, canEdit: false, owner: { name: 'Bob', me: false } };
    const stale = project('p', 2, { remote: moved });
    let saved: ReturnType<typeof store.save>;
    try {
      saved = store.save({ ...stale, meta: { ...stale.meta, remoteId: 'stale', owner: { name: 'Stale', me: true }, canEdit: true } });
      // Synchronously, before any task or microtask runs.
      expect(reads).toEqual([]);
      expect(commits).toHaveLength(1);
      // The listing record already carries what the link says, written in that same synchronous step.
      expect(puts.find(([name]) => name === 'projects')?.[1]).toEqual({ id: 'p', name: 'Project p', updatedAt: 2, sizeBytes: 10, remoteId: 'drive-file-1', owner: { name: 'Bob', me: false }, canEdit: false, writes: expect.any(Number) as number });
      expect((puts.find(([name]) => name === 'contents')?.[1] as { remote: unknown }).remote).toEqual(moved);
    } finally {
      Object.assign(proto, { getAllKeys, getAll, get, put });
      IDBTransaction.prototype.commit = commit;
    }
    await saved;
    expect((await store.load('p'))?.remote).toEqual(moved);
    expect((await store.list())[0]).toMatchObject({ remoteId: 'drive-file-1', owner: { name: 'Bob', me: false }, canEdit: false });
  });
});
