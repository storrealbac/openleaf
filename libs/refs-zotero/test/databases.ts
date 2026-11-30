import { afterEach } from 'vitest';

const opened: string[] = [];

/** A key database name no other test or run uses; deleted after the current test. */
export function freshDbName(): string {
  const name = `refs-zotero-test-${crypto.randomUUID()}`;
  opened.push(name);
  return name;
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    // "blocked" is not final: a connection still closing lets the delete go on once it has. Only a
    // connection left open for good is a failure, and that shows as a delete that never succeeds.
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

/** Every record of every store of the database, read directly, as another script on the page could. */
export function dumpDatabase(dbName: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName);
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const stores = [...db.objectStoreNames];
      if (stores.length === 0) {
        db.close();
        resolve([]);
        return;
      }
      const tx = db.transaction(stores, 'readonly');
      const out: unknown[] = [];
      for (const s of stores) {
        const req = tx.objectStore(s).getAll();
        req.onsuccess = () => out.push(...(req.result as unknown[]));
      }
      tx.oncomplete = () => {
        db.close();
        resolve(out);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('read failed'));
      };
    };
  });
}

/** Every database name on this origin. */
export async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? '');
}
