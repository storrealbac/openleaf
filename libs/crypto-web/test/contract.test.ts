import { expect } from 'vitest';
import { cryptoContract } from '@core/application/testing';
import { createWebCrypto } from '../src/index';
import { freshDbName } from './databases';

// Every instance made inside one test shares that test's database: two tabs of one device.
let current: { test: string; db: string } | null = null;

cryptoContract(() => {
  const test = expect.getState().currentTestName ?? '';
  if (current?.test !== test) current = { test, db: freshDbName() };
  return createWebCrypto({ databaseName: current.db });
});
