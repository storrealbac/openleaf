import { afterEach } from 'vitest';

const opened: string[] = [];

/** A database name no other test or run uses; deleted after the current test. */
export function freshDbName(): string {
  const name = `storage-local-test-${crypto.randomUUID()}`;
  opened.push(name);
  return name;
}

/** A database the store derives from a fresh name (its read marks): deleted after the current test as well. */
export function deleteAfterTest(name: string): void {
  opened.push(name);
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    // "blocked" is not final: it fires while a connection is still closing (the store closes
    // on versionchange, but a close completes only when its transactions have), and the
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
