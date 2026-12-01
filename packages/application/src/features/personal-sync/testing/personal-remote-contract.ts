import { describe, expect, it } from 'vitest';
import { EMPTY_ORGANIZATION, TAG_COLORS, withProjectsArchived, withProjectsTagged, withTag, type PersonalData } from '@core/domain';
import { PersonalAccessError, PersonalDataNewerError, type PersonalRemotePort } from '../personal-remote-port';
import { EMPTY_PERSONAL_SYNC_RECORD, type PersonalSyncStorePort } from '../personal-sync-store-port';
import { RemoteAuthError, RemoteNetworkError } from '../../../shared/ports/remote-store';
import { registrar, type ContractOptions } from '../../../shared/testing/contracts/helpers';

/** What personalRemoteContract needs: a port for a signed-in account with no document yet and no permission given. */
export interface PersonalRemoteHarness {
  remote: PersonalRemotePort;
  /** What the user answers to the next request(): give the permission, or decline it (close the window, untick it). */
  answerNext(answer: 'grant' | 'decline'): void;
  /** Another device of the account writes this document (the revision moves). */
  writeBehind(data: PersonalData): void | Promise<void>;
  /** Stores `json` as the document, bypassing the port (a document of an older, newer or broken version). */
  plant(json: unknown): void | Promise<void>;
  /** The next call to the remote fails as given. */
  failNext(failure: 'network' | 'auth'): void;
  /** How many requests reached the app's hidden folder so far (listing, reading or writing it). */
  folderRequests(): number;
}

const C = {
  before: 'before the permission: granted() is false, read and write reject with PersonalAccessError, and nothing is sent to the folder',
  granted: "request() answered 'granted': granted() is true, and a new account reads null",
  declined: "request() declined: 'declined', granted() stays false, and nothing is sent to the folder",
  roundTrip: 'write(data, null) creates the document; read() gives the data back with a revision; a write with that revision saves and moves it',
  moved: 'a write with an old revision, or with null while a document exists, saves nothing and says so',
  untrusted: 'the document is read without trust: parsed tolerantly, unknown fields left out',
  newer: 'a document of a newer format rejects read() with PersonalDataNewerError, and is left as it was',
  failures: 'a network failure rejects with RemoteNetworkError, a refused sign-in with RemoteAuthError',
} as const;

/** The case names of personalRemoteContract, for `expectedFailures`. */
export const PERSONAL_REMOTE_CASES: readonly string[] = Object.values(C);

const RED = TAG_COLORS[1] ?? '';

function sample(word = 'Kubernetes'): PersonalData {
  let o = withTag(EMPTY_ORGANIZATION, { name: 'Thesis', color: RED }, 't1');
  o = withProjectsTagged(o, ['remote:F1'], 't1', true);
  o = withProjectsArchived(o, ['remote:F2'], true);
  return { organization: o, words: [word] };
}

/** Registers the PersonalRemotePort contract. `factory` gives a fresh account for each test. */
export function personalRemoteContract(factory: () => PersonalRemoteHarness | Promise<PersonalRemoteHarness>, options?: ContractOptions): void {
  describe('PersonalRemotePort contract', () => {
    const test = registrar(it, options, PERSONAL_REMOTE_CASES);

    async function ready(): Promise<PersonalRemoteHarness> {
      const h = await factory();
      h.answerNext('grant');
      expect(await h.remote.request()).toBe('granted');
      return h;
    }

    test(C.before, async () => {
      const h = await factory();
      expect(h.remote.granted()).toBe(false);
      await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalAccessError);
      await expect(h.remote.write(sample(), null)).rejects.toBeInstanceOf(PersonalAccessError);
      expect(h.folderRequests()).toBe(0);
    });

    test(C.granted, async () => {
      const h = await ready();
      expect(h.remote.granted()).toBe(true);
      expect(await h.remote.read()).toBeNull();
    });

    test(C.declined, async () => {
      const h = await factory();
      h.answerNext('decline');
      expect(await h.remote.request()).toBe('declined');
      expect(h.remote.granted()).toBe(false);
      await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalAccessError);
      expect(h.folderRequests()).toBe(0);
    });

    test(C.roundTrip, async () => {
      const h = await ready();
      const first = await h.remote.write(sample(), null);
      expect(first.saved).toBe(true);
      const read = await h.remote.read();
      expect(read?.data).toEqual(sample());
      expect(read?.revision).toBe(first.revision);
      const second = await h.remote.write(sample('Yjs'), first.revision);
      expect(second.saved).toBe(true);
      expect(second.revision).not.toBe(first.revision);
      expect((await h.remote.read())?.data.words).toEqual(['Yjs']);
    });

    test(C.moved, async () => {
      const h = await ready();
      const first = await h.remote.write(sample(), null);
      await h.writeBehind(sample('Behind'));
      const stale = await h.remote.write(sample('Mine'), first.revision);
      expect(stale.saved).toBe(false);
      expect((await h.remote.read())?.data.words).toEqual(['Behind']);
      const again = await h.remote.write(sample('Mine'), null);
      expect(again.saved).toBe(false);
      expect((await h.remote.read())?.data.words).toEqual(['Behind']);
    });

    test(C.untrusted, async () => {
      const h = await ready();
      await h.plant({ format: 1, email: 'someone@example.test', organization: { tags: [{ id: 't1', name: 'Kept', color: RED }, { id: 't1', name: 'Twice', color: RED }], tagged: 'no' }, words: ['ok', 'two words', 7, 'ok'] });
      const read = await h.remote.read();
      expect(read?.data).toEqual({ organization: { tags: [{ id: 't1', name: 'Kept', color: RED }], tagged: {}, archived: [], trashed: [], left: [] }, words: ['ok'] });
      expect(Object.keys(read?.data ?? {}).sort()).toEqual(['organization', 'words']);
    });

    test(C.newer, async () => {
      const h = await ready();
      await h.plant({ format: 99, organization: {}, words: ['future'] });
      await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalDataNewerError);
      await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalDataNewerError);
    });

    test(C.failures, async () => {
      const h = await ready();
      h.failNext('network');
      await expect(h.remote.read()).rejects.toBeInstanceOf(RemoteNetworkError);
      h.failNext('auth');
      await expect(h.remote.read()).rejects.toBeInstanceOf(RemoteAuthError);
      expect(await h.remote.read()).toBeNull();
    });
  });
}

/** What personalSyncStoreContract needs: a store on a device that holds nothing, the same store after a reload, a way to plant a record. */
export interface PersonalSyncStoreHarness {
  store: PersonalSyncStorePort;
  /** The same device, another tab or a reload. */
  make(): PersonalSyncStorePort;
  plant(value: unknown): void | Promise<void>;
}

const S = {
  empty: 'a new device loads EMPTY_PERSONAL_SYNC_RECORD',
  roundTrip: 'save then load (here and after a reload) gives the record back, the base as data',
  replace: 'a save replaces the whole record',
  unreadable: 'a record it cannot read loads as empty; a record partly wrong keeps what is right',
  pending: 'the device write a sync has not finished is kept with the record until it is left out; one it cannot read is none, and the rest of the record stays',
  update: 'update changes the record as stored now (another tab\'s save included) in one step; a change that throws writes nothing',
} as const;

/** The case names of personalSyncStoreContract. */
export const PERSONAL_SYNC_STORE_CASES: readonly string[] = Object.values(S);

/** Registers the PersonalSyncStorePort contract. */
export function personalSyncStoreContract(factory: () => PersonalSyncStoreHarness | Promise<PersonalSyncStoreHarness>, options?: ContractOptions): void {
  describe('PersonalSyncStorePort contract', () => {
    const test = registrar(it, options, PERSONAL_SYNC_STORE_CASES);

    test(S.empty, async () => {
      const h = await factory();
      expect(await h.store.load()).toEqual(EMPTY_PERSONAL_SYNC_RECORD);
    });

    test(S.roundTrip, async () => {
      const h = await factory();
      const record = { choice: 'on' as const, base: sample(), account: 'ada@example.test', syncedAt: 1234 };
      await h.store.save(record);
      expect(await h.store.load()).toEqual(record);
      expect(await h.make().load()).toEqual(record);
    });

    test(S.replace, async () => {
      const h = await factory();
      await h.store.save({ choice: 'on', base: sample(), account: 'ada@example.test', syncedAt: 1 });
      await h.store.save({ choice: 'declined', base: null, account: null, syncedAt: null });
      expect(await h.make().load()).toEqual({ choice: 'declined', base: null, account: null, syncedAt: null });
    });

    test(S.unreadable, async () => {
      for (const junk of ['text', 42, [1], { choice: 'maybe', base: 'no', account: 5, syncedAt: 'x' }]) {
        const h = await factory();
        await h.plant(junk);
        expect(await h.store.load(), JSON.stringify(junk)).toEqual(EMPTY_PERSONAL_SYNC_RECORD);
      }
      const h = await factory();
      await h.plant({ choice: 'on', base: { organization: { tags: 'bad' }, words: ['ok', 'not ok'] }, account: 'ada@example.test', syncedAt: 5 });
      const loaded = await h.store.load();
      expect(loaded.choice).toBe('on');
      expect(loaded.base?.words).toEqual(['ok']);
      expect(loaded.base?.organization).toEqual(EMPTY_ORGANIZATION);
      expect(loaded.syncedAt).toBe(5);
    });

    // What a page that goes during a sync leaves for the next one (personal-sync.ts). Without it the record is, to the
    // byte, the one a release that does not know it wrote.
    test(S.pending, async () => {
      const h = await factory();
      const record = { choice: 'on' as const, base: sample(), account: 'ada@example.test', syncedAt: 1 };
      const pending = { device: sample('here'), merged: sample('there'), account: 'ada@example.test' };
      await h.store.save(record);
      expect(Object.keys(await h.store.load())).not.toContain('pending');
      expect(await h.store.update((r) => ({ ...r, pending }))).toEqual({ ...record, pending });
      expect(await h.make().load()).toEqual({ ...record, pending });
      await h.make().update((r) => ({ ...r, choice: 'off' }));
      expect(await h.store.load()).toEqual({ ...record, choice: 'off', pending });
      await h.store.update(({ pending: _done, ...r }) => r);
      expect(Object.keys(await h.make().load())).not.toContain('pending');
      for (const junk of ['text', { device: sample(), merged: 'no', account: 'ada@example.test' }, { device: sample(), merged: sample(), account: '' }]) {
        await h.plant({ ...record, pending: junk });
        expect(await h.store.load(), JSON.stringify(junk)).toEqual(record);
      }
    });

    // The rule the sync relies on with several tabs: a choice another tab stored is never overwritten by a change made
    // from an older read.
    test(S.update, async () => {
      const h = await factory();
      const other = h.make();
      await other.save({ choice: 'off', base: sample(), account: 'ada@example.test', syncedAt: 1 });
      expect(await h.store.update((r) => ({ ...r, syncedAt: 2 }))).toEqual({ choice: 'off', base: sample(), account: 'ada@example.test', syncedAt: 2 });
      await Promise.all([h.store.update((r) => ({ ...r, choice: 'on' })), other.update((r) => ({ ...r, account: 'bob@example.test' }))]);
      expect(await h.make().load()).toEqual({ choice: 'on', base: sample(), account: 'bob@example.test', syncedAt: 2 });
      await expect(
        h.store.update(() => {
          throw new Error('no change');
        }),
      ).rejects.toThrow('no change');
      expect(await h.make().load()).toEqual({ choice: 'on', base: sample(), account: 'bob@example.test', syncedAt: 2 });
    });
  });
}
