import { projectStoreChatContract, projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore, readMarksDbName } from '../src/index';
import { deleteAfterTest, freshDbName } from './databases';

projectStoreContract(() => createIndexedDbStore(freshDbName()));

// M4i: the chat part and the read marks, which live in a database of their own (deleted after each test too).
projectStoreChatContract(() => {
  const name = freshDbName();
  deleteAfterTest(readMarksDbName(name));
  return createIndexedDbStore(name);
});
