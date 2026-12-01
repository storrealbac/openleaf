import { MAX_CHAT_ID_LENGTH, chatOrder } from '@core/domain';

export type ReadMark = { id: string; at: number };

const STORE = 'marks';
const VERSION = 1;

export function readMarksDbName(projectsDbName: string): string {
  return `${projectsDbName}-read-marks`;
}

function readMark(value: unknown): ReadMark | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, at } = value as Record<string, unknown>;
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_CHAT_ID_LENGTH) return null;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null;
  return { id, at };
}

function open(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('this browser has no IndexedDB to keep read marks in'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('could not open the read marks database'));
    req.onblocked = () => undefined;
  });
}

async function run<T>(name: string, mode: IDBTransactionMode, body: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await open(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let result: { value: T } | null = null;
      body(tx.objectStore(STORE), (value) => {
        result = { value };
      });
      tx.oncomplete = () => {
        if (result) resolve(result.value);
        else reject(new Error('the read marks transaction gave no result'));
      };
      tx.onerror = () => reject(tx.error ?? new Error('the read marks transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('the read marks transaction was aborted'));
    });
  } finally {
    db.close();
  }
}

export interface ReadMarksStore {
  read(projectId: string): Promise<ReadMark | null>;
  set(projectId: string, mark: ReadMark): Promise<void>;
}

export function readMarksStore(name: string): ReadMarksStore {
  return {
    async read(projectId) {
      return run<ReadMark | null>(name, 'readonly', (store, done) => {
        const req = store.get(projectId);
        req.onsuccess = () => done(readMark(req.result));
      });
    },

    async set(projectId, mark) {
      const next = readMark(mark);
      if (!next) throw new Error('a read mark is a message id and a time');
      await run<boolean>(name, 'readwrite', (store, done) => {
        const req = store.get(projectId);
        req.onsuccess = () => {
          const stored = readMark(req.result);
          if (stored && chatOrder(next, stored) <= 0) {
            done(false);
            return;
          }
          store.put(next, projectId).onsuccess = () => done(true);
        };
      });
    },
  };
}
