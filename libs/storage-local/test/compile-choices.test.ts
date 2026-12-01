import { describe, expect, it } from 'vitest';
import type { StoredProject } from '@core/application';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

const encoder = new TextEncoder();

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

function put(db: IDBDatabase, store: string, value: unknown, key?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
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

describe('createIndexedDbStore: the compile choices (M4d)', () => {
  it('keeps the choices across store instances (a page reload), with no database version step', async () => {
    const dbName = freshDbName();
    await createIndexedDbStore(dbName).save(project('p', 1, { compile: { stopOnFirstError: true, draft: true } }));
    expect((await createIndexedDbStore(dbName).load('p'))?.compile).toEqual({ stopOnFirstError: true, draft: true });
    const db = await rawOpen(dbName, 2);
    try {
      expect(db.version).toBe(2);
      expect((await read<Record<string, unknown>>(db, 'contents', 'p'))['compile']).toEqual({ stopOnFirstError: true, draft: true });
    } finally {
      db.close();
    }
  });

  it('loads a record written by the code before M4d (no compile key) with both false, and its other fields whole', async () => {
    const dbName = freshDbName();
    const db = await rawOpen(dbName, 2);
    try {
      await put(db, 'projects', { id: 'old', name: 'Old', updatedAt: 1, sizeBytes: 7, remoteId: null });
      await put(db, 'contents', { state: encoder.encode('m3 state'), aux: [['main.aux', encoder.encode('\\relax')]], prefetch: ['a.sty'], remote: null, access: null }, 'old');
    } finally {
      db.close();
    }
    const loaded = await createIndexedDbStore(dbName).load('old');
    expect(loaded?.compile).toEqual({ stopOnFirstError: false, draft: false });
    expect(loaded?.state).toEqual(encoder.encode('m3 state'));
    expect(loaded?.prefetch).toEqual(['a.sty']);
  });

  it('loads stored choices that are not well formed as false, each on its own', async () => {
    const dbName = freshDbName();
    await createIndexedDbStore(dbName).save(project('p', 1));
    const cases: [unknown, StoredProject['compile']][] = [
      [null, { stopOnFirstError: false, draft: false }],
      ['draft', { stopOnFirstError: false, draft: false }],
      [{ stopOnFirstError: 'yes', draft: true }, { stopOnFirstError: false, draft: true }],
      [{ stopOnFirstError: true, draft: 1 }, { stopOnFirstError: true, draft: false }],
      [[true, true], { stopOnFirstError: false, draft: false }],
    ];
    for (const [stored, expected] of cases) {
      const db = await rawOpen(dbName, 2);
      try {
        const contents = await read<Record<string, unknown>>(db, 'contents', 'p');
        await put(db, 'contents', { ...contents, compile: stored }, 'p');
      } finally {
        db.close();
      }
      expect((await createIndexedDbStore(dbName).load('p'))?.compile, JSON.stringify(stored)).toEqual(expected);
    }
  });

  it('stores only the two booleans, not whatever else the caller object carries', async () => {
    const dbName = freshDbName();
    const compile = { stopOnFirstError: true, draft: false, extra: 'not stored' } as StoredProject['compile'];
    await createIndexedDbStore(dbName).save(project('p', 1, { compile }));
    const db = await rawOpen(dbName, 2);
    try {
      expect((await read<Record<string, unknown>>(db, 'contents', 'p'))['compile']).toEqual({ stopOnFirstError: true, draft: false });
    } finally {
      db.close();
    }
  });

  it('still issues the whole write in the calling task, with no read first, when the choices change', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 1));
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
    let saved: ReturnType<typeof store.save>;
    try {
      saved = store.save(project('p', 2, { compile: { stopOnFirstError: true, draft: true } }));
      expect(reads).toEqual([]);
      expect(commits).toHaveLength(1);
    } finally {
      Object.assign(proto, { getAllKeys, getAll, get, openCursor });
      IDBTransaction.prototype.commit = commit;
    }
    await saved;
    expect((await store.load('p'))?.compile).toEqual({ stopOnFirstError: true, draft: true });
  });
});
