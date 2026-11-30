import { afterEach } from 'vitest';

const opened: string[] = [];

/** A device key database name no other test or run uses; deleted after the current test. */
export function freshDbName(): string {
  const name = `crypto-web-test-${crypto.randomUUID()}`;
  opened.push(name);
  return name;
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`could not delete ${name}`));
    // The adapter closes every connection after use, so this only fires if it does not.
    request.onblocked = () => reject(new Error(`deleting ${name} was blocked by an open connection`));
  });
}

afterEach(async () => {
  const names = opened.splice(0);
  await Promise.all(names.map(deleteDatabase));
});

/** Reads one record of the adapter's database directly, as an attacker script on the page could. */
export function readRecord(dbName: string, store: string, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName);
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction(store, 'readonly').objectStore(store).get(key);
      request.onsuccess = () => {
        db.close();
        resolve(request.result);
      };
      request.onerror = () => {
        db.close();
        reject(request.error ?? new Error('get failed'));
      };
    };
  });
}
