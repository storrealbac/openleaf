import { projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

projectStoreContract(() => createIndexedDbStore(freshDbName()));
