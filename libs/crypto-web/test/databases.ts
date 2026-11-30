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
    // "blocked" is not final: it fires when a connection is still closing (the adapter closes
    // each one after use, but a close completes only when its transactions have), and the
    // delete goes on once it has closed. Only a connection left open for good is a failure,
    // and that shows as a delete that never succeeds.
    const stuck = setTimeout(() => reject(new Error(`deleting ${name} is still blocked after 5 s: a connection was left open`)), 5000);
    request.onsuccess = () => {
      clearTimeout(stuck);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(stuck);
      reject(request.error ?? new Error(`could not delete ${name}`));
    };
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
