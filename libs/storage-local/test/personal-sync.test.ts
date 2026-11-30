import { describe, expect, it } from 'vitest';
import { EMPTY_PERSONAL_SYNC_RECORD } from '@core/application';
import { personalSyncStoreContract } from '@core/application/testing';
import { EMPTY_ORGANIZATION } from '@core/domain';
import { PERSONAL_SYNC_DB, createIndexedDbPersonalSyncStore } from '../src/personal-sync';
import { freshDbName } from './databases';

/** Puts `value` as the record, bypassing the port (creating the store if new). */
function plant(dbName: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, PERSONAL_SYNC_DB.version);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(PERSONAL_SYNC_DB.store)) open.result.createObjectStore(PERSONAL_SYNC_DB.store);
    };
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(PERSONAL_SYNC_DB.store, 'readwrite');
      tx.objectStore(PERSONAL_SYNC_DB.store).put(value, PERSONAL_SYNC_DB.record);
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

// Two stores on one database stand for two tabs, or a reload.
personalSyncStoreContract(() => {
  const dbName = freshDbName();
  return {
    store: createIndexedDbPersonalSyncStore(dbName),
    make: () => createIndexedDbPersonalSyncStore(dbName),
    plant: (value) => plant(dbName, value),
  };
});

describe('createIndexedDbPersonalSyncStore', () => {
  it('uses a database of its own, and keeps the base as plain data with no local: key added', async () => {
    expect(PERSONAL_SYNC_DB.name).toBe('personal-sync');
    const dbName = freshDbName();
    const store = createIndexedDbPersonalSyncStore(dbName);
    expect(await store.load()).toEqual(EMPTY_PERSONAL_SYNC_RECORD);
    await store.save({ choice: 'on', base: { organization: EMPTY_ORGANIZATION, words: ['a'] }, account: 'ada@example.test', syncedAt: 7 });
    const other = createIndexedDbPersonalSyncStore(dbName);
    expect(await other.load()).toEqual({ choice: 'on', base: { organization: EMPTY_ORGANIZATION, words: ['a'] }, account: 'ada@example.test', syncedAt: 7 });
  });

  it('two tabs saving at once: the record is one of the two whole', async () => {
    const dbName = freshDbName();
    const a = createIndexedDbPersonalSyncStore(dbName);
    const b = createIndexedDbPersonalSyncStore(dbName);
    await Promise.all([
      a.save({ choice: 'on', base: null, account: 'a@example.test', syncedAt: 1 }),
      b.save({ choice: 'off', base: null, account: 'b@example.test', syncedAt: 2 }),
    ]);
    const loaded = await a.load();
    const whole = [
      { choice: 'on', base: null, account: 'a@example.test', syncedAt: 1 },
      { choice: 'off', base: null, account: 'b@example.test', syncedAt: 2 },
    ];
    expect(whole).toContainEqual(loaded);
  });
});
