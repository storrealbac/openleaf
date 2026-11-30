import { afterEach } from 'vitest';
import { projectStoreChatContract, projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore, readMarksDbName } from '../src/index';
import { freshDbName } from './databases';

projectStoreContract(() => createIndexedDbStore(freshDbName()));

// M4i: the chat part and the read marks, which live in a database of their own (deleted after each test too).
const marksDbs: string[] = [];

afterEach(async () => {
  await Promise.all(
    marksDbs.splice(0).map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error ?? new Error(`could not delete ${name}`));
        }),
    ),
  );
});

projectStoreChatContract(() => {
  const name = freshDbName();
  marksDbs.push(readMarksDbName(name));
  return createIndexedDbStore(name);
});
