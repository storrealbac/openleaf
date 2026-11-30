// M4i: the chat part of a stored project and this device's read marks.
import { afterEach, describe, expect, it } from 'vitest';
import type { StoredProject } from '@core/application';
import { createIndexedDbStore, readMarksDbName } from '../src/index';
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

const marksDbs: string[] = [];

/** A fresh projects database whose read marks database is deleted after the test as well. */
function freshStoreName(): string {
  const name = freshDbName();
  marksDbs.push(readMarksDbName(name));
  return name;
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`could not delete ${name}`));
  });
}

afterEach(async () => {
  await Promise.all(marksDbs.splice(0).map(deleteDatabase));
});

function rawOpen(dbName: string, version: number, stores: readonly string[]): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, version);
    open.onupgradeneeded = () => {
      const db = open.result;
      for (const name of stores) {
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

const PROJECT_STORES = ['projects', 'contents', 'blobs'];

describe('createIndexedDbStore: the chat part (M4i)', () => {
  it('keeps the chat part across store instances (a page reload), in the contents record, with no database version step', async () => {
    const dbName = freshStoreName();
    const chat = Uint8Array.of(0, 99, 104, 97, 116, 1, 2, 3, 250);
    await createIndexedDbStore(dbName).save(project('p', 1, { chat }));
    expect((await createIndexedDbStore(dbName).load('p'))?.chat).toEqual(chat);
    const db = await rawOpen(dbName, 2, PROJECT_STORES);
    try {
      expect(db.version).toBe(2);
      expect((await read<Record<string, unknown>>(db, 'contents', 'p'))['chat']).toEqual(chat);
      // Not in the listing record.
      expect(await read<Record<string, unknown>>(db, 'projects', 'p')).not.toHaveProperty('chat');
    } finally {
      db.close();
    }
  });

  it('stores only the bytes a view covers', async () => {
    const dbName = freshStoreName();
    const buffer = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);
    await createIndexedDbStore(dbName).save(project('p', 1, { chat: buffer.subarray(2, 5) }));
    const loaded = await createIndexedDbStore(dbName).load('p');
    expect(loaded?.chat).toEqual(Uint8Array.of(3, 4, 5));
    expect(loaded?.chat?.buffer.byteLength).toBe(3);
  });

  it('loads a record written before M4i (no chat key) with chat null, and its other fields whole', async () => {
    const dbName = freshStoreName();
    const db = await rawOpen(dbName, 2, PROJECT_STORES);
    try {
      await put(db, 'projects', { id: 'old', name: 'Old', updatedAt: 1, sizeBytes: 7, remoteId: null, owner: null, canEdit: true });
      await put(
        db,
        'contents',
        { state: encoder.encode('m4h state'), aux: [['main.aux', encoder.encode('\\relax')]], prefetch: ['a.sty'], remote: null, access: null, compile: { stopOnFirstError: true, draft: false } },
        'old',
      );
    } finally {
      db.close();
    }
    const loaded = await createIndexedDbStore(dbName).load('old');
    expect(loaded?.chat).toBeNull();
    expect(loaded?.state).toEqual(encoder.encode('m4h state'));
    expect(loaded?.prefetch).toEqual(['a.sty']);
    expect(loaded?.compile).toEqual({ stopOnFirstError: true, draft: false });
  });

  it('loads a chat value that is not bytes as null', async () => {
    const dbName = freshStoreName();
    await createIndexedDbStore(dbName).save(project('p', 1, { chat: encoder.encode('chat') }));
    for (const bad of ['a string', 42, { bytes: [1, 2] }, [1, 2, 3], new ArrayBuffer(4)]) {
      const db = await rawOpen(dbName, 2, PROJECT_STORES);
      try {
        const record = await read<Record<string, unknown>>(db, 'contents', 'p');
        await put(db, 'contents', { ...record, chat: bad }, 'p');
      } finally {
        db.close();
      }
      expect((await createIndexedDbStore(dbName).load('p'))?.chat).toBeNull();
    }
  });
});

describe('createIndexedDbStore: the read marks (M4i)', () => {
  it('shares the marks between two tabs, in a database of their own', async () => {
    const dbName = freshStoreName();
    const tab1 = createIndexedDbStore(dbName);
    const tab2 = createIndexedDbStore(dbName);
    await tab1.setReadMark?.('p', { id: 'm-1', at: 100 });
    expect(await tab2.readMark?.('p')).toEqual({ id: 'm-1', at: 100 });
    await tab2.setReadMark?.('p', { id: 'm-2', at: 200 });
    expect(await tab1.readMark?.('p')).toEqual({ id: 'm-2', at: 200 });
    const marks = await rawOpen(readMarksDbName(dbName), 1, ['marks']);
    try {
      expect(await read(marks, 'marks', 'p')).toEqual({ id: 'm-2', at: 200 });
    } finally {
      marks.close();
    }
  });

  it('moves a mark only forward, so a tab that read less takes nothing back', async () => {
    const dbName = freshStoreName();
    const ahead = createIndexedDbStore(dbName);
    const behind = createIndexedDbStore(dbName);
    await ahead.setReadMark?.('p', { id: 'm-5', at: 500 });
    await behind.setReadMark?.('p', { id: 'm-3', at: 300 });
    expect(await ahead.readMark?.('p')).toEqual({ id: 'm-5', at: 500 });
    // Equal times: by id.
    await behind.setReadMark?.('p', { id: 'm-6', at: 500 });
    expect(await ahead.readMark?.('p')).toEqual({ id: 'm-6', at: 500 });
    await behind.setReadMark?.('p', { id: 'm-4', at: 500 });
    expect(await ahead.readMark?.('p')).toEqual({ id: 'm-6', at: 500 });
  });

  it('two tabs marking at once end with the later mark', async () => {
    const dbName = freshStoreName();
    const tab1 = createIndexedDbStore(dbName);
    const tab2 = createIndexedDbStore(dbName);
    await Promise.all([tab1.setReadMark?.('p', { id: 'b', at: 20 }), tab2.setReadMark?.('p', { id: 'a', at: 10 }), tab1.setReadMark?.('q', { id: 'c', at: 1 })]);
    expect(await tab2.readMark?.('p')).toEqual({ id: 'b', at: 20 });
    expect(await tab2.readMark?.('q')).toEqual({ id: 'c', at: 1 });
  });

  it('reads a stored mark that is not well formed as null, and refuses to write one', async () => {
    const dbName = freshStoreName();
    const store = createIndexedDbStore(dbName);
    await store.setReadMark?.('p', { id: 'm', at: 1 });
    const marks = await rawOpen(readMarksDbName(dbName), 1, ['marks']);
    try {
      await put(marks, 'marks', { id: 7, at: 'yesterday' }, 'p');
    } finally {
      marks.close();
    }
    expect(await store.readMark?.('p')).toBeNull();
    // A good mark replaces one that cannot be read.
    await store.setReadMark?.('p', { id: 'm', at: 1 });
    expect(await store.readMark?.('p')).toEqual({ id: 'm', at: 1 });
    await expect(store.setReadMark?.('p', { id: '', at: 5 })).rejects.toThrow();
    await expect(store.setReadMark?.('p', { id: 'x', at: Number.NaN })).rejects.toThrow();
    expect(await store.readMark?.('p')).toEqual({ id: 'm', at: 1 });
  });

  it('keeps marks out of the project: removing a project and saving it again leave the mark', async () => {
    const dbName = freshStoreName();
    const store = createIndexedDbStore(dbName);
    await store.save(project('p', 1, { chat: encoder.encode('chat') }));
    await store.setReadMark?.('p', { id: 'm', at: 9 });
    await store.save(project('p', 2, { chat: null }));
    expect(await store.readMark?.('p')).toEqual({ id: 'm', at: 9 });
    const db = await rawOpen(dbName, 2, PROJECT_STORES);
    try {
      const contents = await read<Record<string, unknown>>(db, 'contents', 'p');
      expect(Object.keys(contents).sort()).toEqual(['access', 'aux', 'chat', 'compile', 'prefetch', 'remote', 'state']);
    } finally {
      db.close();
    }
    await store.remove('p');
    expect(await store.readMark?.('p')).toEqual({ id: 'm', at: 9 });
  });
});
