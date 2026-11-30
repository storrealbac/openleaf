import { describe, expect, it } from 'vitest';
import { FakeAuth, authContract, remoteProjectStoreContract } from '@core/application/testing';
import { createDriveStore, createGoogleAuth } from '../src/index';

describe('storage-gdrive scaffold', () => {
  it('runs in a real browser with fetch', () => {
    expect(typeof fetch).toBe('function');
  });

  it('can reach its contract suites', () => {
    expect(typeof authContract).toBe('function');
    expect(typeof remoteProjectStoreContract).toBe('function');
  });

  // M2 Task 3 replaces these with the contract suites against the simulator.
  it('has factories that are not implemented yet', () => {
    expect(() => createGoogleAuth({ clientId: 'test-client' })).toThrow(/not implemented/);
    expect(() => createDriveStore({ auth: new FakeAuth() })).toThrow(/not implemented/);
  });
});
