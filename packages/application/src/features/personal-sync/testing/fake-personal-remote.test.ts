// The personal sync's fakes (M4g, Task 6) pass their own contract suites, as the real adapters do; and the fake's knobs.
import { describe, expect, it } from 'vitest';
import { EMPTY_PERSONAL_DATA, MAX_SYNCED_WORDS, MAX_SYNCED_WORD_LENGTH } from '@core/domain';
import { MAX_PERSONAL_WORDS, MAX_PERSONAL_WORD_LENGTH } from '../../spelling/personal-words-port';
import { RemoteAuthError, RemoteNetworkError } from '../../../shared/ports/remote-store';
import { DEFAULT_ACCOUNT, FakeAuth } from '../../../shared/testing/fake-auth';
import { FakePersonalCloud, FakePersonalRemote } from './fake-personal-remote';
import { MemoryPersonalSyncStore } from './memory-personal-sync-store';
import { personalRemoteContract, personalSyncStoreContract } from './personal-remote-contract';

personalRemoteContract(() => {
  const cloud = new FakePersonalCloud();
  const remote = new FakePersonalRemote({ cloud });
  const account = DEFAULT_ACCOUNT.email;
  return {
    remote,
    answerNext: (answer) => {
      if (answer === 'decline') cloud.declines.add(account);
      else cloud.declines.delete(account);
    },
    writeBehind: (data) => cloud.writeBehind(account, data),
    plant: (json) => cloud.writeBehind(account, json),
    failNext: (failure) => {
      remote.failNext(failure === 'network' ? new RemoteNetworkError('down') : new RemoteAuthError('refused'));
    },
    folderRequests: () => remote.calls.filter((c) => c.op !== 'request').length,
  };
});

personalSyncStoreContract(() => {
  const store = new MemoryPersonalSyncStore();
  return {
    store,
    make: () => store,
    plant: (value) => {
      store.record = value;
    },
  };
});

describe('FakePersonalRemote', () => {
  it('follows the auth: no account signed in rejects with RemoteAuthError; a sign-in while asking grants; a sign-out takes it away', async () => {
    const auth = new FakeAuth();
    const remote = new FakePersonalRemote({ auth });
    await expect(remote.request()).rejects.toBeInstanceOf(RemoteAuthError);
    remote.askAtSignIn(true);
    auth.grant();
    expect(remote.granted()).toBe(true);
    expect(await remote.read()).toBeNull();
    await auth.signOut();
    expect(remote.granted()).toBe(false);
  });

  it('an account that declines is not granted at sign-in either', () => {
    const auth = new FakeAuth();
    const cloud = new FakePersonalCloud();
    cloud.declines.add(DEFAULT_ACCOUNT.email);
    const remote = new FakePersonalRemote({ auth, cloud });
    remote.askAtSignIn(true);
    auth.grant();
    expect(remote.granted()).toBe(false);
  });

  it('writeFirstNext: another device writes right before the next write, which is then refused', async () => {
    const remote = new FakePersonalRemote({ granted: true });
    const first = await remote.write(EMPTY_PERSONAL_DATA, null);
    remote.writeFirstNext({ ...EMPTY_PERSONAL_DATA, words: ['other'] });
    expect((await remote.write({ ...EMPTY_PERSONAL_DATA, words: ['mine'] }, first.revision)).saved).toBe(false);
    expect((await remote.read())?.data.words).toEqual(['other']);
  });

  it('the domain\'s word limits are the device port\'s', () => {
    expect(MAX_SYNCED_WORDS).toBe(MAX_PERSONAL_WORDS);
    expect(MAX_SYNCED_WORD_LENGTH).toBe(MAX_PERSONAL_WORD_LENGTH);
  });
});
