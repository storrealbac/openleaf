import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectAccess } from '@core/domain';
import type { StoredProject } from '@core/application';
import { createIndexedDbStore, StorageQuotaError } from '../src/index';
import { freshDbName } from './databases';

const encoder = new TextEncoder();

/** Deterministic bytes (xorshift32). */
function pseudoRandomBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

function project(id: string, updatedAt: number, overrides: Partial<StoredProject> = {}): StoredProject {
  return {
    meta: { id, name: `Project ${id}`, updatedAt, sizeBytes: 10, remoteId: null, owner: null, canEdit: true },
    state: encoder.encode(`state of ${id}`),
    blobs: new Map(),
    aux: new Map([['main.aux', encoder.encode('\\relax\n')]]),
    prefetch: ['tex/latex/base/article.cls'],
    remote: null,
    access: null,
    compile: { stopOnFirstError: false, draft: false },
    ...overrides,
  };
}

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);

const LINK = { remoteId: 'drive-file-1', revision: 'rev-3', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64), canEdit: true, owner: null };
const key = (c: string): string => `${c.repeat(42)}A`;
const ACCESS: ProjectAccess = {
  roomId: 'r'.repeat(32),
  roomKey: key('k'),
  epoch: 3,
  editors: [{ publicKey: key('a'), email: 'ada@example.test', addedAt: 1_700_000_000_000 }],
  removed: [{ publicKey: key('b'), at: 1_700_000_100_000 }],
};

/** Bytes equality without a per-byte diff, which is unusable at 20 MB. */
function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Takes the write counter out of a listing record, as code from before the counter saved it. */
function withoutWrites(dbName: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName);
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      const get = store.get(id);
      get.onsuccess = () => {
        const { writes: _writes, ...rest } = get.result as Record<string, unknown>;
        store.put(rest);
      };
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

function countRecords(dbName: string, storeName: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName);
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction(storeName, 'readonly').objectStore(storeName).count();
      request.onsuccess = () => {
        db.close();
        resolve(request.result);
      };
      request.onerror = () => {
        db.close();
        reject(request.error ?? new Error('count failed'));
      };
    };
  });
}

/** A Uint8Array whose buffer has been transferred away: IndexedDB refuses to store it. */
function detachedBytes(): Uint8Array {
  const bytes = new Uint8Array(16);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  return bytes;
}

describe('createIndexedDbStore', () => {
  it('saves and loads a project with a 20 MB blob byte-identical, across store instances', async () => {
    const dbName = freshDbName();
    const big = pseudoRandomBytes(20 * 1024 * 1024, 11);
    await createIndexedDbStore(dbName).save(project('p', 1, { blobs: new Map([[HASH_A, big]]) }));

    // A second store on the same database stands in for a page reload.
    const loaded = await createIndexedDbStore(dbName).load('p');
    expect(loaded?.blobs.size).toBe(1);
    expect(sameBytes(loaded?.blobs.get(HASH_A), big)).toBe(true);
  });

  it('does not rewrite a blob the project already has when saved again', async () => {
    const store = createIndexedDbStore(freshDbName());
    const big = pseudoRandomBytes(20 * 1024 * 1024, 12);
    await store.save(project('p', 1, { blobs: new Map([[HASH_A, big]]) }));

    // Blobs are content-addressed, so a known hash is never written again. Passing
    // different bytes under the same hash makes a rewrite visible.
    await store.save(
      project('p', 2, {
        state: encoder.encode('second save'),
        blobs: new Map([
          [HASH_A, encoder.encode('not the stored bytes')],
          [HASH_B, encoder.encode('new blob')],
        ]),
      }),
    );
    const loaded = await store.load('p');
    expect(loaded?.state).toEqual(encoder.encode('second save'));
    expect(sameBytes(loaded?.blobs.get(HASH_A), big)).toBe(true);
    expect(loaded?.blobs.get(HASH_B)).toEqual(encoder.encode('new blob'));
  });

  it('drops blobs the project no longer lists', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 1, { blobs: new Map([[HASH_A, encoder.encode('a')], [HASH_B, encoder.encode('b')]]) }));
    await store.save(project('p', 2, { blobs: new Map([[HASH_B, encoder.encode('b')]]) }));
    expect([...((await store.load('p'))?.blobs.keys() ?? [])]).toEqual([HASH_B]);
  });

  it('issues the whole write in the calling task, with no read first, once the database is open', async () => {
    // A save started at page hide must reach IndexedDB before the page is gone:
    // a request whose result the save waits for would never be answered.
    // A shared project, so the link, the access list and the compile choices are in the write too.
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 1, { remote: LINK, access: ACCESS, blobs: new Map([[HASH_A, encoder.encode('a')], [HASH_B, encoder.encode('b')]]) }));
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
      // M4i: the chat part goes with the same write; it needs no read either.
      saved = store.save(
        project('p', 2, {
          state: encoder.encode('at page hide'),
          blobs: new Map([[HASH_B, encoder.encode('b')], [HASH_C, encoder.encode('c')]]),
          chat: encoder.encode('chat at page hide'),
          remote: LINK,
          access: rotated,
          compile: { stopOnFirstError: true, draft: true },
        }),
      );
      // Synchronously, before any task or microtask runs.
      expect(reads).toEqual([]);
      expect(commits).toHaveLength(1);
    } finally {
      Object.assign(proto, { getAllKeys, getAll, get, openCursor });
      IDBTransaction.prototype.commit = commit;
    }
    await saved;
    const loaded = await store.load('p');
    expect(loaded?.state).toEqual(encoder.encode('at page hide'));
    expect([...(loaded?.blobs.keys() ?? [])].sort()).toEqual([HASH_B, HASH_C]);
    expect(loaded?.chat).toEqual(encoder.encode('chat at page hide'));
    expect(loaded?.remote).toEqual(LINK);
    expect(loaded?.access).toEqual(rotated);
    expect(loaded?.compile).toEqual({ stopOnFirstError: true, draft: true });
  });

  it('puts back a blob another store instance deleted, when this one still lists it', async () => {
    // Two tabs on one project: tab 2 removes an image, tab 1 still has it.
    const dbName = freshDbName();
    const tab1 = createIndexedDbStore(dbName);
    const tab2 = createIndexedDbStore(dbName);
    const withImage = project('p', 1, { blobs: new Map([[HASH_A, encoder.encode('image')]]) });
    await tab1.save(withImage);
    await tab2.load('p');
    await tab2.save(project('p', 2, { blobs: new Map() }));
    await tab1.save(project('p', 3, { blobs: new Map([[HASH_A, encoder.encode('image')]]) }));
    expect((await createIndexedDbStore(dbName).load('p'))?.blobs.get(HASH_A)).toEqual(encoder.encode('image'));
  });

  it('drops blobs no longer listed even when it never loaded the project', async () => {
    const dbName = freshDbName();
    await createIndexedDbStore(dbName).save(project('p', 1, { blobs: new Map([[HASH_A, encoder.encode('a')]]) }));
    await createIndexedDbStore(dbName).save(project('p', 2, { blobs: new Map([[HASH_B, encoder.encode('b')]]) }));
    // countRecords first: its connection closes only once its transaction ends, and a
    // connection still open when the test's cleanup deletes the database blocks it.
    expect(await countRecords(dbName, 'blobs')).toBe(1);
    expect([...((await createIndexedDbStore(dbName).load('p'))?.blobs.keys() ?? [])]).toEqual([HASH_B]);
  });

  it('two tabs: a checked save from a tab that did not see the other tab\'s save writes nothing, and the blobs stay', async () => {
    const dbName = freshDbName();
    const tab1 = createIndexedDbStore(dbName);
    const tab2 = createIndexedDbStore(dbName);
    await tab1.save(project('p', 1));
    const seen1 = (await tab1.load('p'))?.writes ?? 0;
    const seen2 = (await tab2.load('p'))?.writes ?? 0;
    expect(seen2).toBe(seen1);
    // Tab 1 adds an image; tab 2, which never saw it, saves without it.
    const saved = await tab1.save(project('p', 2, { state: encoder.encode('tab 1'), blobs: new Map([[HASH_A, encoder.encode('image')]]) }), { writes: seen1 });
    expect(saved).toMatchObject({ status: 'saved' });
    expect(await tab2.save(project('p', 3, { state: encoder.encode('tab 2') }), { writes: seen2 })).toMatchObject({ status: 'changed' });
    const stored = await createIndexedDbStore(dbName).load('p');
    expect(stored?.state).toEqual(encoder.encode('tab 1'));
    expect(stored?.blobs.get(HASH_A)).toEqual(encoder.encode('image'));
  });

  it('an urgent save issues its whole write and asks for the commit in the calling task, though it reads what it replaces', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 1));
    const writes = (await store.load('p'))?.writes ?? 0;
    const commits: IDBTransaction[] = [];
    const puts: string[] = [];
    const commit = IDBTransaction.prototype.commit;
    const put = IDBObjectStore.prototype.put;
    IDBTransaction.prototype.commit = function (this: IDBTransaction) {
      commits.push(this);
      commit.call(this);
    };
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      puts.push(this.name);
      return put.apply(this, args);
    };
    let saved: ReturnType<typeof store.save>;
    try {
      saved = store.save(project('p', 2, { state: encoder.encode('at page hide') }), { writes, urgent: true });
      // Synchronously, before any task or microtask runs.
      expect(commits).toHaveLength(1);
      expect(puts).toEqual(['projects', 'contents']);
    } finally {
      IDBTransaction.prototype.commit = commit;
      IDBObjectStore.prototype.put = put;
    }
    expect(await saved).toMatchObject({ status: 'saved' });
    expect((await store.load('p'))?.state).toEqual(encoder.encode('at page hide'));
  });

  it('after a refused checked save, an urgent save puts the blobs it uses itself, though the page goes before the repair step', async () => {
    const dbName = freshDbName();
    const tab1 = createIndexedDbStore(dbName);
    const tab2 = createIndexedDbStore(dbName);
    const image = encoder.encode('image');
    await tab1.save(project('p', 1, { blobs: new Map([[HASH_A, image]]) }));
    const seen1 = (await tab1.load('p'))?.writes ?? 0;
    const seen2 = (await tab2.load('p'))?.writes ?? 0;
    // Tab 2 removes the image and saves; tab 1, which still has it, is refused.
    expect(await tab2.save(project('p', 2, { state: encoder.encode('tab 2') }), { writes: seen2 })).toMatchObject({ status: 'saved' });
    expect(await tab1.save(project('p', 3, { blobs: new Map([[HASH_A, image]]) }), { writes: seen1 })).toMatchObject({ status: 'changed' });
    // Tab 1 saves urgently at page hide, with the image; the page is gone before any later transaction is created.
    const transaction = IDBDatabase.prototype.transaction;
    let saved: ReturnType<typeof tab1.save>;
    try {
      saved = tab1.save(project('p', 4, { state: encoder.encode('at page hide'), blobs: new Map([[HASH_A, image]]) }), { writes: seen1, urgent: true });
      IDBDatabase.prototype.transaction = () => {
        throw new Error('the page is gone');
      };
      await saved.catch(() => null);
    } finally {
      IDBDatabase.prototype.transaction = transaction;
    }
    const stored = await createIndexedDbStore(dbName).load('p');
    expect(stored?.state).toEqual(encoder.encode('at page hide'));
    expect(stored?.blobs.get(HASH_A)).toEqual(image);
  });

  describe('a record saved before the write counter, or by a tab of that version', () => {
    it('opens, and a checked save with what load gave writes it', async () => {
      const dbName = freshDbName();
      await createIndexedDbStore(dbName).save(project('p', 1));
      await withoutWrites(dbName, 'p');
      const store = createIndexedDbStore(dbName);
      const writes = (await store.load('p'))?.writes ?? 0;
      const saved = await store.save(project('p', 2, { state: encoder.encode('next') }), { writes });
      expect(saved).toMatchObject({ status: 'saved' });
      expect((await store.load('p'))?.state).toEqual(encoder.encode('next'));
      expect((await store.load('p'))?.writes).toBe(saved && saved.status === 'saved' ? saved.writes : null);
    });

    it('is not taken for the one read before it: a checked save writes nothing, an urgent one gives it back', async () => {
      const dbName = freshDbName();
      const old = createIndexedDbStore(dbName);
      await old.save(project('p', 1));
      await withoutWrites(dbName, 'p');
      const store = createIndexedDbStore(dbName);
      const writes = (await store.load('p'))?.writes ?? 0;
      // The older version's tab saves again: no counter either.
      await old.save(project('p', 2, { state: encoder.encode('theirs') }));
      await withoutWrites(dbName, 'p');
      const refused = await store.save(project('p', 3, { state: encoder.encode('mine') }), { writes });
      expect(refused).toEqual({ status: 'changed', writes: (await store.load('p'))?.writes });
      expect((await store.load('p'))?.state).toEqual(encoder.encode('theirs'));
      const urgent = await store.save(project('p', 4, { state: encoder.encode('mine') }), { writes, urgent: true });
      expect(urgent && urgent.status === 'saved' ? urgent.overwritten?.state : null).toEqual(encoder.encode('theirs'));
    });

    it('never gets a counter the record had before: a writer that read it then is refused', async () => {
      const dbName = freshDbName();
      const store = createIndexedDbStore(dbName);
      await store.save(project('p', 1));
      await withoutWrites(dbName, 'p');
      const first = await store.save(project('p', 2), { writes: (await store.load('p'))?.writes ?? 0 });
      const seen = first && first.status === 'saved' ? first.writes : 0;
      // The older version's tab saves over it, and another tab of this version after that one.
      await store.save(project('p', 3));
      await withoutWrites(dbName, 'p');
      const second = await store.save(project('p', 4, { state: encoder.encode('theirs') }), { writes: (await store.load('p'))?.writes ?? 0 });
      expect(second).toMatchObject({ status: 'saved' });
      expect(await store.save(project('p', 5), { writes: seen })).toMatchObject({ status: 'changed' });
      expect((await store.load('p'))?.state).toEqual(encoder.encode('theirs'));
    });
  });

  it('two tabs that add the same Drive file at once: one record, whose id both get, and its blobs alone', async () => {
    const dbName = freshDbName();
    const tab1 = createIndexedDbStore(dbName);
    const tab2 = createIndexedDbStore(dbName);
    const image = encoder.encode('image');
    const added = await Promise.all([
      tab1.addLinked?.(project('p1', 1, { remote: LINK, blobs: new Map([[HASH_A, image]]) })),
      tab2.addLinked?.(project('p2', 1, { remote: LINK, blobs: new Map([[HASH_A, image]]) })),
    ]);
    expect(added[0]).toBe(added[1]);
    const stored = await createIndexedDbStore(dbName).list();
    expect(stored.map((m) => m.id)).toEqual([added[0]]);
    expect(await countRecords(dbName, 'blobs')).toBe(1);
    // The tab that lost saves the winner's record whole, blobs included.
    const loaded = await (added[0] === 'p1' ? tab2 : tab1).load(added[0] ?? '');
    expect(loaded?.blobs.get(HASH_A)).toEqual(image);
  });

  it('removes a project together with its blobs, leaving other projects’ blobs alone', async () => {
    const dbName = freshDbName();
    const store = createIndexedDbStore(dbName);
    const shared = encoder.encode('same image in both');
    await store.save(project('p', 1, { blobs: new Map([[HASH_A, shared], [HASH_B, encoder.encode('b')]]) }));
    await store.save(project('q', 2, { blobs: new Map([[HASH_A, shared], [HASH_C, encoder.encode('c')]]) }));
    expect(await countRecords(dbName, 'blobs')).toBe(4);

    await store.remove('p');
    expect(await countRecords(dbName, 'blobs')).toBe(2);
    expect(await store.load('p')).toBeNull();
    const q = await store.load('q');
    expect(q?.blobs.get(HASH_A)).toEqual(shared);
    expect(q?.blobs.get(HASH_C)).toEqual(encoder.encode('c'));
  });

  it('leaves the previous version whole when a save fails partway', async () => {
    const store = createIndexedDbStore(freshDbName());
    const before = project('p', 1, { blobs: new Map([[HASH_A, encoder.encode('old blob')]]) });
    await store.save(before);

    const failing = project('p', 2, {
      meta: { id: 'p', name: 'New name', updatedAt: 2, sizeBytes: 99, remoteId: null, owner: null, canEdit: true },
      state: encoder.encode('new state'),
      aux: new Map(),
      prefetch: [],
      blobs: new Map([
        [HASH_B, encoder.encode('fine')],
        [HASH_C, detachedBytes()],
      ]),
    });
    await expect(store.save(failing)).rejects.toThrow();

    const loaded = await store.load('p');
    expect(loaded?.meta).toEqual(before.meta);
    expect(loaded?.state).toEqual(before.state);
    expect([...(loaded?.blobs ?? new Map<string, Uint8Array>()).keys()]).toEqual([HASH_A]);
    expect(loaded?.aux).toEqual(before.aux);
    expect(loaded?.prefetch).toEqual(before.prefetch);
    expect(await store.list()).toEqual([before.meta]);
  });

  it('keeps working after another tab deletes or upgrades the database', async () => {
    const dbName = freshDbName();
    const store = createIndexedDbStore(dbName);
    await store.save(project('p', 1));
    await new Promise<void>((resolve, reject) => {
      // eslint-disable-next-line no-restricted-properties -- the test itself: another tab deletes the database, and 'blocked' must fail at once
      const request = indexedDB.deleteDatabase(dbName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error('delete failed'));
      request.onblocked = () => reject(new Error('blocked: the store did not close its connection'));
    });
    expect(await store.list()).toEqual([]);
    await store.save(project('p', 2));
    expect((await store.list()).map((m) => m.updatedAt)).toEqual([2]);
  });

  describe('when the browser is out of storage space', () => {
    // A real quota cannot be lowered here: Chromium ignores CDP's
    // Storage.overrideQuotaForOrigin in the test browser's context (quota stays
    // 10 GB). Instead, `put` throws the QuotaExceededError DOMException that
    // Chromium raises, for any value over 1 MB.
    const originalPut = IDBObjectStore.prototype.put;

    afterEach(() => {
      IDBObjectStore.prototype.put = originalPut;
    });

    it('rejects the save with a StorageQuotaError and keeps the previous version', async () => {
      const store = createIndexedDbStore(freshDbName());
      const before = project('p', 1);
      await store.save(before);

      IDBObjectStore.prototype.put = function put(this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (value instanceof Uint8Array && value.byteLength > 1024 * 1024) {
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        }
        return originalPut.call(this, value, key);
      };
      const error: unknown = await store
        .save(project('p', 2, { blobs: new Map([[HASH_A, pseudoRandomBytes(8 * 1024 * 1024, 5)]]) }))
        .then(
          () => null,
          (e: unknown) => e,
        );
      IDBObjectStore.prototype.put = originalPut;

      expect(error).toBeInstanceOf(StorageQuotaError);
      expect((error as Error).name).toBe('QuotaExceededError');
      expect((error as Error).cause).toBeInstanceOf(DOMException);

      const loaded = await store.load('p');
      expect(loaded?.meta).toEqual(before.meta);
      expect(loaded?.blobs.size).toBe(0);
    });
  });
});
