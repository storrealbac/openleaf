// The organization fake (M4g) passes its own contract suite, as the real adapter will; and the owner knobs of MemoryRemoteStore.
import { describe, expect, it } from 'vitest';
import { RemoteAuthError } from '../shared/ports/remote-store';
import { MemoryOrganizationDevice, MemoryRemoteStore } from './fakes';
import { organizationContract } from './index';

organizationContract(() => {
  const device = new MemoryOrganizationDevice();
  return {
    organization: device.tab(),
    make: () => device.tab(),
    plant: (value) => {
      device.record = value;
    },
  };
});

describe('MemoryRemoteStore owner scripting', () => {
  const bytes = new TextEncoder().encode('p');

  it('owns what it creates, under its account name; seed can name another owner; setOwner(null) makes the listing silent', async () => {
    const store = new MemoryRemoteStore({ accountName: 'Ada' });
    const mine = await store.create('Mine.texproj', bytes);
    expect(mine.owner).toEqual({ name: 'Ada', me: true });
    expect(store.seed('Seeded.texproj', bytes).owner).toEqual({ name: 'Ada', me: true });
    const theirs = store.seed('Theirs.texproj', bytes, { owner: 'Bob' });
    expect(theirs.owner).toEqual({ name: 'Bob', me: false });
    store.setOwner(mine.remoteId, null);
    expect((await store.list()).find((m) => m.remoteId === mine.remoteId)?.owner).toBeNull();
  });

  it("refuses to trash a file another account owns, recorded as 'not-owner'", async () => {
    const store = new MemoryRemoteStore();
    const theirs = store.seed('Theirs.texproj', bytes, { owner: 'Bob' });
    await expect(store.trash(theirs.remoteId)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(store.calls.at(-1)).toMatchObject({ op: 'trash', outcome: 'not-owner' });
    expect(store.file(theirs.remoteId)?.trashed).toBe(false);
  });
});
