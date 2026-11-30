import { PROJECT_STORE_COMPILE_CASES, projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

projectStoreContract(() => createIndexedDbStore(freshDbName()), { expectedFailures: PROJECT_STORE_COMPILE_CASES.filter((c) => c.includes('saved and loaded back')) }); // M4d Task 2 stores the choices
