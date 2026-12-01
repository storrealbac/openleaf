// The remembered Zotero key, in this package's own IndexedDB database, on this device only.
//
// One object store, one record at a fixed key: `{ key, id }`, nothing else (no account name, no
// library, nothing that would tie the key to a person). `id` is random, new at every save; a record
// of an older release has none. Written only when the user ticks "remember on this device", deleted
// by forget().
//   https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB
//
// Two tabs that start at the same moment: each opens the database; the first to open creates the
// store in `upgradeneeded` (an open that waits for it is held as "blocked" until then, and every
// connection closes itself on `versionchange`, so neither tab blocks the other for good). Each
// operation opens, runs one transaction and closes. Readwrite transactions on one store never
// overlap, across tabs too, and run in the order they are created, so a save and a forget from two
// tabs end in the state of whichever committed last. `clearIf` reads and deletes in one readwrite
// transaction, so a tab dropping a key Zotero refused cannot delete a new key another tab just saved.
// `clearSaved` does the same by `id`: a save taken back spares the same key saved again since.
//   https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction (transaction lifetime and scope)
//   https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/versionchange_event

export const KEY_DB = { name: 'zotero-key', version: 1, store: 'keys', record: 'current' } as const;

export interface KeyStore {
  /** The remembered key, or null (none, unreadable, or no IndexedDB in this browser). */
  load(): Promise<string | null>;
  /** Resolves to the id of the record it wrote. */
  save(key: string): Promise<string>;
  clear(): Promise<void>;
  /** Deletes the record only if it still holds `key`. */
  clearIf(key: string): Promise<void>;
  /** Deletes the record only if it is still the one that save wrote. */
  clearSaved(id: string): Promise<void>;
}

function open(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('this browser has no IndexedDB to remember the key in'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, KEY_DB.version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEY_DB.store)) req.result.createObjectStore(KEY_DB.store);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Let a deletion or a later version proceed instead of blocking it.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('could not open the key database'));
    req.onblocked = () => undefined; // waits for the other tab's connection to close
  });
}

function keyOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const key = (value as Record<string, unknown>)['key'];
  return typeof key === 'string' && key !== '' ? key : null;
}

function idOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const id = (value as Record<string, unknown>)['id'];
  return typeof id === 'string' ? id : null;
}

/** Runs `body` in one transaction and resolves with its result once committed; always closes. */
async function run<T>(name: string, mode: IDBTransactionMode, body: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await open(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(KEY_DB.store, mode);
      let result: T | undefined;
      let set = false;
      body(tx.objectStore(KEY_DB.store), (value) => {
        result = value;
        set = true;
      });
      tx.oncomplete = () => (set ? resolve(result as T) : reject(new Error('the key database transaction gave no result')));
      tx.onerror = () => reject(tx.error ?? new Error('the key database transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('the key database transaction was aborted'));
    });
  } finally {
    db.close();
  }
}

export function createKeyStore(name: string = KEY_DB.name): KeyStore {
  async function clearWhen(theOne: (record: unknown) => boolean): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await run<void>(name, 'readwrite', (store, done) => {
      const get = store.get(KEY_DB.record);
      get.onsuccess = () => {
        if (theOne(get.result)) store.delete(KEY_DB.record).onsuccess = () => done(undefined);
        else done(undefined);
      };
    });
  }
  return {
    async load() {
      if (typeof indexedDB === 'undefined') return null;
      return run<string | null>(name, 'readonly', (store, done) => {
        const get = store.get(KEY_DB.record);
        get.onsuccess = () => done(keyOf(get.result));
      });
    },
    save(key) {
      const id = crypto.randomUUID();
      return run<string>(name, 'readwrite', (store, done) => {
        store.put({ key, id }, KEY_DB.record).onsuccess = () => done(id);
      });
    },
    async clear() {
      if (typeof indexedDB === 'undefined') return;
      await run<void>(name, 'readwrite', (store, done) => {
        store.delete(KEY_DB.record).onsuccess = () => done(undefined);
      });
    },
    clearIf: (key) => clearWhen((record) => keyOf(record) === key),
    clearSaved: (id) => clearWhen((record) => idOf(record) === id),
  };
}
