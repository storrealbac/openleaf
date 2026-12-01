import { afterEach } from 'vitest';

const opened: string[] = [];

export function freshDbName(): string {
  const name = `storage-local-test-${crypto.randomUUID()}`;
  opened.push(name);
  return name;
}

export function deleteAfterTest(name: string): void {
  opened.push(name);
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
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
