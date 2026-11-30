import { PROJECT_STORE_REMOTE_CASES, projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

// The `remote` link is read and written as null until M2 Task 4, which removes this mark.
projectStoreContract(() => createIndexedDbStore(freshDbName()), { expectedFailures: PROJECT_STORE_REMOTE_CASES });
