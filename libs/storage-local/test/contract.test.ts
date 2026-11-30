import { PROJECT_STORE_ACCESS_CASES, PROJECT_STORE_LINK_CASES, projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

// M3b Task 4 stores the access list and the listed remoteId, and removes these
// marks. The two cases about records from before M3b already pass: the stub
// loads every record with access null and lists every remoteId as null.
projectStoreContract(() => createIndexedDbStore(freshDbName()), {
  expectedFailures: [
    ...PROJECT_STORE_ACCESS_CASES.filter((name) => !name.includes('no access field')),
    ...PROJECT_STORE_LINK_CASES.filter((name) => !name.includes('before remoteId existed')),
  ],
});
