import { projectStoreChatContract, projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore, readMarksDbName } from '../src/index';
import { deleteAfterTest, freshDbName } from './databases';

projectStoreContract(() => createIndexedDbStore(freshDbName()));

projectStoreChatContract(() => {
  const name = freshDbName();
  deleteAfterTest(readMarksDbName(name));
  return createIndexedDbStore(name);
});
