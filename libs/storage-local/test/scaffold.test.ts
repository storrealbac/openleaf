import { describe, expect, it } from 'vitest';
import { projectStoreContract } from '@core/application/testing';
import { createIndexedDbStore, DEFAULT_DB_NAME } from '../src/index';

describe('storage-local scaffold', () => {
  it('runs in a real browser with IndexedDB', () => {
    expect(typeof indexedDB.open).toBe('function');
  });

  it('can reach its contract suite and its factory', () => {
    expect(typeof projectStoreContract).toBe('function');
    expect(typeof createIndexedDbStore).toBe('function');
  });

  it('uses a neutral default database name, free of any product name', () => {
    expect(DEFAULT_DB_NAME).toBe('latex-projects');
  });
});
