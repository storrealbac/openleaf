import { EMPTY_PERSONAL_SYNC_RECORD, parsePersonalSyncRecord, type PersonalSyncRecord, type PersonalSyncStorePort } from '@core/application';
import { personalDataDocument } from '@core/domain';

/*
 * PersonalSyncStorePort (M4g, Task 6) in IndexedDB: whether this device keeps one person's own data in their Google
 * Drive, the base of the last sync (what it wrote to Drive) with the account it belongs to, and the device write a sync
 * has not finished. A database of its own (never the projects database or the organization's), as organization.ts and
 * personal-words.ts do it.
 *
 * One object store, one record at a fixed key, stored as plain data (the base as the document Drive holds). What is
 * read always goes through parsePersonalSyncRecord, so a record written by hand or by another version loads with what
 * is right in it, or as EMPTY_PERSONAL_SYNC_RECORD; reading never rewrites it.
 *
 * Two tabs: each operation opens the database, runs one transaction and closes, so no tab holds it open; every
 * connection closes itself on `versionchange`. A save replaces the whole record in one readwrite transaction, so a
 * load sees one save or the other, never half of each. An update reads and writes in one readwrite transaction, so a
 * save of another tab is either before it (and seen) or after it, never in between.
 *   https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction
 *   https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/versionchange_event
 */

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
    req.onblocked = () => undefined; // waits for the other tab's connection to close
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
        } catch {
          // Already finishing.
        }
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

/** The record as plain data for the store. */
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

/**
 * The get and the put in one readwrite transaction: IndexedDB runs readwrite transactions on one store one after the
 * other, so no other tab's save lands between them.
 */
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
