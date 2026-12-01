export const KEY_DB = { name: 'zotero-key', version: 1, store: 'keys', record: 'current' } as const;

export interface KeyStore {
  load(): Promise<string | null>;
  save(key: string): Promise<string>;
  clear(): Promise<void>;
  clearIf(key: string): Promise<void>;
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
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('could not open the key database'));
    req.onblocked = () => undefined;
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
