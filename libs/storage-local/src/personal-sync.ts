import { EMPTY_PERSONAL_SYNC_RECORD, parsePersonalSyncRecord, type PersonalSyncRecord, type PersonalSyncStorePort } from '@core/application';
import { personalDataDocument } from '@core/domain';

export const PERSONAL_SYNC_DB = { name: 'personal-sync', version: 1, store: 'sync', record: 'current' } as const;

function openDb(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('this browser has no IndexedDB to keep the sync of the personal data in'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, PERSONAL_SYNC_DB.version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(PERSONAL_SYNC_DB.store)) req.result.createObjectStore(PERSONAL_SYNC_DB.store);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error(`could not open the ${name} database`));
    req.onblocked = () => undefined;
  });
}

async function run<T>(name: string, mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest | null, read: (req: IDBRequest | null) => T): Promise<T> {
  const db = await openDb(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(PERSONAL_SYNC_DB.store, mode);
      let req: IDBRequest | null = null;
      try {
        req = body(tx.objectStore(PERSONAL_SYNC_DB.store));
      } catch (error) {
        try {
          tx.abort();
        } catch {}
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      tx.oncomplete = () => resolve(read(req));
      tx.onabort = () => reject(tx.error ?? new Error('the personal sync transaction was aborted'));
    });
  } finally {
    db.close();
  }
}

function plain(record: PersonalSyncRecord): unknown {
  const pending = record.pending;
  return {
    choice: record.choice,
    base: record.base ? personalDataDocument(record.base) : null,
    account: record.account,
    syncedAt: record.syncedAt,
    ...(pending ? { pending: { device: personalDataDocument(pending.device), merged: personalDataDocument(pending.merged), account: pending.account } } : {}),
  };
}

export function createIndexedDbPersonalSyncStore(dbName: string = PERSONAL_SYNC_DB.name): PersonalSyncStorePort {
  return {
    load: () =>
      run(
        dbName,
        'readonly',
        (store) => store.get(PERSONAL_SYNC_DB.record),
        (req) => {
          const value: unknown = req?.result;
          return value === undefined ? EMPTY_PERSONAL_SYNC_RECORD : parsePersonalSyncRecord(value);
        },
      ),
    save: (record) =>
      run(
        dbName,
        'readwrite',
        (store) => store.put(plain(record), PERSONAL_SYNC_DB.record),
        () => undefined,
      ),
    update: (change) => update(dbName, change),
  };
}

async function update(dbName: string, change: (current: PersonalSyncRecord) => PersonalSyncRecord): Promise<PersonalSyncRecord> {
  const db = await openDb(dbName);
  try {
    return await new Promise<PersonalSyncRecord>((resolve, reject) => {
      const tx = db.transaction(PERSONAL_SYNC_DB.store, 'readwrite');
      const store = tx.objectStore(PERSONAL_SYNC_DB.store);
      let written: PersonalSyncRecord = EMPTY_PERSONAL_SYNC_RECORD;
      let failure: Error | null = null;
      const get = store.get(PERSONAL_SYNC_DB.record);
      get.onsuccess = () => {
        try {
          const value: unknown = get.result;
          const stored = plain(change(value === undefined ? EMPTY_PERSONAL_SYNC_RECORD : parsePersonalSyncRecord(value)));
          written = parsePersonalSyncRecord(stored);
          store.put(stored, PERSONAL_SYNC_DB.record);
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(written);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('the personal sync transaction was aborted'));
    });
  } finally {
    db.close();
  }
}
