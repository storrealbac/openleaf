// An urgent save (page hide) issued while another transaction of the same store waits for a read. IndexedDB runs them in
// creation order: when the page goes, a transaction that waits for a callback never ends, and whatever is behind it is
// lost with it (measured in Chromium, formal review 2026-12-01). So nothing may be in front of an urgent save that still
// waits for this page; what gave way runs again behind it, and answers as having come after it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectStorePort, SaveResult, StoredProject } from '@core/application';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

const encoder = new TextEncoder();
const HASH_A = 'a'.repeat(64);
const LINK = { remoteId: 'drive-file-1', revision: 'rev-3', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64), canEdit: true, owner: null };
const EDITOR = Symbol('editor');
const DASHBOARD = Symbol('dashboard');

function project(id: string, text: string, overrides: Partial<StoredProject> = {}): StoredProject {
  return {
    meta: { id, name: `Project ${id}`, updatedAt: 1, sizeBytes: 10, remoteId: null, owner: null, canEdit: true },
    state: encoder.encode(text),
    blobs: new Map(),
    aux: new Map(),
    prefetch: [],
    remote: null,
    access: null,
    compile: { stopOnFirstError: false, draft: false },
    ...overrides,
  };
}

const text = async (store: ProjectStorePort, id = 'p') => new TextDecoder().decode((await store.load(id))?.state);
const writesOf = async (store: ProjectStorePort, id = 'p') => (await store.load(id))?.writes ?? 0;

/** Bytes whose buffer has been transferred away: IndexedDB refuses to store them. */
function detachedBytes(): Uint8Array {
  const bytes = new Uint8Array(16);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  return bytes;
}

/** Every transaction created since the test began, and what has been asked of it. */
interface Seen {
  stores: string[];
  mode: IDBTransactionMode;
  /** 'open': it can end only after the page ran some callback of it. */
  state: 'open' | 'committed' | 'aborted' | 'ended';
  puts: string[];
}

let seen: Map<IDBTransaction, Seen>;
let waits: { matches: (s: Seen) => boolean; resolve: () => void }[];
const originals = {
  transaction: IDBDatabase.prototype.transaction,
  commit: IDBTransaction.prototype.commit,
  abort: IDBTransaction.prototype.abort,
  put: IDBObjectStore.prototype.put,
};

beforeEach(() => {
  seen = new Map();
  waits = [];
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof originals.transaction>) {
    const tx = originals.transaction.apply(this, args);
    const s: Seen = { stores: [...tx.objectStoreNames].sort(), mode: tx.mode, state: 'open', puts: [] };
    seen.set(tx, s);
    const ended = () => {
      s.state = 'ended';
    };
    tx.addEventListener('complete', ended);
    tx.addEventListener('abort', ended);
    for (const w of waits.filter((x) => x.matches(s))) w.resolve();
    return tx;
  };
  IDBTransaction.prototype.commit = function (this: IDBTransaction) {
    const s = seen.get(this);
    if (s) s.state = 'committed';
    originals.commit.call(this);
  };
  IDBTransaction.prototype.abort = function (this: IDBTransaction) {
    originals.abort.call(this);
    const s = seen.get(this);
    if (s) s.state = 'aborted';
  };
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof originals.put>) {
    seen.get(this.transaction)?.puts.push(this.name);
    return originals.put.apply(this, args);
  };
});

afterEach(() => {
  IDBDatabase.prototype.transaction = originals.transaction;
  IDBTransaction.prototype.commit = originals.commit;
  IDBTransaction.prototype.abort = originals.abort;
  IDBObjectStore.prototype.put = originals.put;
});

/** Settles in the task that creates a transaction like this one, before any of its requests can be answered. */
const created = (mode: IDBTransactionMode, ...stores: string[]) =>
  new Promise<void>((resolve) => {
    waits.push({ matches: (s) => s.mode === mode && s.stores.join() === stores.sort().join(), resolve });
  });

/**
 * Issues an urgent save in this task and says what it left in front of it, and whether it is issued whole: both puts
 * made and the commit asked for, before any later task or microtask runs.
 */
function urgent(store: ProjectStorePort, writes: number, saved = project('p', 'at page hide'), writer: symbol = EDITOR): { answer: Promise<SaveResult | void>; inFront: string[]; whole: boolean } {
  const before = [...seen.values()];
  const answer = store.save(saved, { writes, urgent: true, writer });
  const own = [...seen.values()].filter((s) => !before.includes(s))[0];
  return {
    answer,
    inFront: before.filter((s) => s.state === 'open').map((s) => `${s.mode} ${s.stores.join()}`),
    whole: own?.state === 'committed' && own.puts.join() === 'projects,contents',
  };
}

describe('an urgent save behind a transaction that waits for its read', () => {
  /** Each starts, in the test's task, work of the store that holds a transaction open; `check` says that work was done all the same. */
  const cases: { what: string; start: (store: ProjectStorePort, dbName: string) => Promise<{ after: () => Promise<void> }> }[] = [
    {
      what: 'a checked save of the same project and writer',
      start: async (store) => {
        const answer = store.save(project('p', 'checked'), { writes: await writesOf(store), writer: EDITOR });
        return { after: async () => expect(await answer).toMatchObject({ status: 'saved' }) };
      },
    },
    {
      what: 'a checked save of the same project by another writer',
      start: async (store) => {
        const answer = store.save(project('p', 'theirs'), { writes: await writesOf(store), writer: DASHBOARD });
        return { after: async () => expect(await answer).toMatchObject({ status: 'changed' }) };
      },
    },
    {
      what: 'a checked save of another project',
      start: async (store) => {
        const answer = store.save(project('q', 'checked'), { writes: await writesOf(store, 'q'), writer: DASHBOARD });
        return {
          after: async () => {
            expect(await answer).toMatchObject({ status: 'saved' });
            expect(await text(store, 'q')).toBe('checked');
          },
        };
      },
    },
    {
      what: 'the repair step of an earlier save',
      start: async (store) => {
        const step = created('readwrite', 'projects', 'blobs');
        const answer = store.save(project('q', 'unchecked', { blobs: new Map([[HASH_A, encoder.encode('image')]]) }));
        await step;
        return {
          after: async () => {
            expect(await answer).toMatchObject({ status: 'saved' });
            expect((await store.load('q'))?.blobs.get(HASH_A)).toEqual(encoder.encode('image'));
          },
        };
      },
    },
    {
      what: 'a Drive file being added',
      start: async (store) => {
        const step = created('readwrite', 'projects', 'contents', 'blobs');
        const answer = store.addLinked?.(project('r', 'added', { remote: LINK }));
        await step;
        return {
          after: async () => {
            expect(await answer).toBe('r');
            expect(await text(store, 'r')).toBe('added');
          },
        };
      },
    },
    {
      what: 'the repair of an old listing record',
      start: async (store, dbName) => {
        await store.save(project('o', 'old', { remote: { ...LINK, canEdit: false } }));
        await withoutCanEdit(dbName, 'o');
        const step = created('readwrite', 'projects', 'contents');
        const answer = store.list();
        await step;
        return { after: async () => expect((await answer).find((m) => m.id === 'o')?.canEdit).toBe(false) };
      },
    },
    {
      what: 'a load',
      start: async (store) => {
        const step = created('readonly', 'projects', 'contents', 'blobs');
        const answer = store.load('q');
        await step;
        return { after: async () => expect((await answer)?.state).toEqual(encoder.encode('first q')) };
      },
    },
    {
      what: 'a listing',
      start: async (store) => {
        const step = created('readonly', 'projects');
        const answer = store.list();
        await step;
        return { after: async () => expect((await answer).map((m) => m.id).sort()).toEqual(['p', 'q']) };
      },
    },
    {
      what: 'a delete',
      start: async (store) => {
        const step = created('readwrite', 'projects', 'contents', 'blobs');
        const answer = store.remove('q');
        await step;
        return {
          after: async () => {
            await answer;
            expect(await store.load('q')).toBeNull();
          },
        };
      },
    },
  ];

  for (const { what, start } of cases) {
    it(`${what}: nothing that waits for this page is in front of it, it is issued whole, and both take effect`, async () => {
      const dbName = freshDbName();
      const store = createIndexedDbStore(dbName);
      await store.save(project('p', 'first'));
      await store.save(project('q', 'first q'));
      const writes = await writesOf(store);
      const work = await start(store, dbName);
      const save = urgent(store, writes);
      expect(save.inFront).toEqual([]);
      expect(save.whole).toBe(true);
      expect(await save.answer).toMatchObject({ status: 'saved' });
      await work.after();
      expect(await text(store)).toBe('at page hide');
    });
  }

  it('a second urgent save before the first is answered: nothing is in front of it either', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    const checked = store.save(project('p', 'theirs'), { writes, writer: DASHBOARD });
    const first = urgent(store, writes);
    const second = urgent(store, writes, project('p', 'left'));
    expect([first.inFront, second.inFront]).toEqual([[], []]);
    expect(second.whole).toBe(true);
    await Promise.all([first.answer, second.answer]);
    expect(await checked).toMatchObject({ status: 'changed' });
    expect(await text(store)).toBe('left');
  });
});

describe('what a checked save that gave way to an urgent one answers', () => {
  it('the same writer: saved, with the counter the urgent save wrote, and writes nothing more', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    const checked = store.save(project('p', 'checked', { blobs: new Map([[HASH_A, encoder.encode('image')]]) }), { writes, writer: EDITOR });
    const save = urgent(store, writes, project('p', 'at page hide', { blobs: new Map([[HASH_A, encoder.encode('image')]]) }));
    const landed = await save.answer;
    expect(landed && landed.status === 'saved' ? landed.overwritten : null).toBeUndefined();
    expect(await checked).toEqual({ status: 'saved', writes: landed && landed.status === 'saved' ? landed.writes : null });
    expect(await text(store)).toBe('at page hide');
    expect((await store.load('p'))?.blobs.get(HASH_A)).toEqual(encoder.encode('image'));
    // No conflict on the writer's next save.
    const next = await checked;
    expect(await store.save(project('p', 'next'), { writes: next && next.status === 'saved' ? next.writes : 0, writer: EDITOR })).toMatchObject({ status: 'saved' });
  });

  it('the same writer, after another tab saved: changed, as its own check would have found, and the urgent save gives that record back', async () => {
    const dbName = freshDbName();
    const store = createIndexedDbStore(dbName);
    const otherTab = createIndexedDbStore(dbName);
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    await otherTab.save(project('p', 'other tab'), { writes });
    const checked = store.save(project('p', 'checked'), { writes, writer: EDITOR });
    const landed = await urgent(store, writes).answer;
    expect(landed && landed.status === 'saved' ? landed.overwritten?.state : null).toEqual(encoder.encode('other tab'));
    expect(await checked).toEqual({ status: 'changed', writes: landed && landed.status === 'saved' ? landed.writes : null });
    expect(await text(store)).toBe('at page hide');
  });

  it('the same writer, after another tab deleted the project: gone', async () => {
    const dbName = freshDbName();
    const store = createIndexedDbStore(dbName);
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    await createIndexedDbStore(dbName).remove('p');
    const checked = store.save(project('p', 'checked'), { writes, writer: EDITOR });
    const landed = await urgent(store, writes).answer;
    expect(landed && landed.status === 'saved' ? landed.overwritten : 'none').toBeNull();
    expect(await checked).toEqual({ status: 'gone' });
  });

  it('another writer of the project in the same tab: changed, with nothing of it written or dropped, so it merges and saves again', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    const theirs = store.save(project('p', 'theirs'), { writes, writer: DASHBOARD });
    const landed = await urgent(store, writes).answer;
    const answer = await theirs;
    expect(answer).toEqual({ status: 'changed', writes: landed && landed.status === 'saved' ? landed.writes : null });
    expect(await text(store)).toBe('at page hide');
    expect(await store.save(project('p', 'theirs, merged'), { writes: answer && answer.status === 'changed' ? answer.writes : 0, writer: DASHBOARD })).toMatchObject({ status: 'saved' });
    expect(await text(store)).toBe('theirs, merged');
  });

  it('a writer that gives no name is never taken for the urgent one', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    const rename = store.save(project('p', 'renamed'), { writes });
    const save = store.save(project('p', 'at page hide'), { writes, urgent: true });
    expect(await save).toMatchObject({ status: 'saved' });
    expect(await rename).toMatchObject({ status: 'changed' });
  });

  it('an urgent save that fails drops nothing: the checked save that gave way is written', async () => {
    const store = createIndexedDbStore(freshDbName());
    await store.save(project('p', 'first'));
    const writes = await writesOf(store);
    const checked = store.save(project('p', 'checked'), { writes, writer: EDITOR });
    const save = store.save(project('p', 'at page hide', { blobs: new Map([[HASH_A, detachedBytes()]]) }), { writes, urgent: true, writer: EDITOR });
    await expect(save).rejects.toThrow();
    expect(await checked).toMatchObject({ status: 'saved' });
    expect(await text(store)).toBe('checked');
  });
});

/** Takes `owner` and `canEdit` out of a listing record, as code from before M4g saved it. */
function withoutCanEdit(dbName: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName);
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      const get = store.get(id);
      get.onsuccess = () => {
        const { owner: _owner, canEdit: _canEdit, ...rest } = get.result as Record<string, unknown>;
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

describe.skipIf(typeof document === 'undefined')('in a document that goes (an iframe that is removed), in a real browser', () => {
  /**
   * The store of a page of its own: its database connection belongs to the iframe, and goes with it. Only the opening
   * needs the iframe's indexedDB.
   */
  async function storeOfFrame(dbName: string): Promise<{ store: ProjectStorePort; frame: HTMLIFrameElement }> {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const theirs = (frame.contentWindow as (Window & typeof globalThis) | null)?.indexedDB;
    if (!theirs) throw new Error('the iframe has no indexedDB');
    const own = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const store = createIndexedDbStore(dbName);
    Object.defineProperty(globalThis, 'indexedDB', { value: theirs, configurable: true, writable: true });
    try {
      await store.list();
    } finally {
      if (own) Object.defineProperty(globalThis, 'indexedDB', own);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    }
    return { store, frame };
  }

  // Proves that the urgent write reaches the database although the document that issued it is gone before any callback
  // of the transaction in front could run. It is not a page close: the process lives on (the measurement of closes,
  // navigations and crashes was made outside the repository).
  for (let round = 0; round < 5; round++) {
    it(`an urgent save issued in the task of a checked save, the document removed at once, is stored (${round + 1} of 5)`, async () => {
      const dbName = freshDbName();
      const big = new Uint8Array(1_000_000).fill(7);
      const here = createIndexedDbStore(dbName);
      await here.save(project('p', 'first', { aux: new Map([['main.aux', big]]) }));
      const { store, frame } = await storeOfFrame(dbName);
      const writes = (await store.load('p'))?.writes ?? 0;
      store.save(project('p', 'checked', { aux: new Map([['main.aux', big]]) }), { writes, writer: EDITOR }).catch(() => {});
      store.save(project('p', 'at page hide', { aux: new Map([['main.aux', big]]) }), { writes, urgent: true, writer: EDITOR }).catch(() => {});
      frame.remove();
      await expect.poll(() => text(here), { timeout: 3000 }).toBe('at page hide');
    });
  }
});
