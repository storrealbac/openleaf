import { afterEach } from 'vitest';

const opened: string[] = [];

/** A database name no other test or run uses; deleted after the current test. */
export function freshDbName(): string {
  const name = `storage-local-test-${crypto.randomUUID()}`;
  opened.push(name);
  return name;
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`could not delete ${name}`));
    // The store closes its connection on versionchange, so this only fires if it does not.
    request.onblocked = () => reject(new Error(`deleting ${name} was blocked by an open connection`));
  });
}

afterEach(async () => {
  const names = opened.splice(0);
  await Promise.all(names.map(deleteDatabase));
});
