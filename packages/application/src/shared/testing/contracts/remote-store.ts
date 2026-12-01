import { describe, expect, it } from 'vitest';
import {
  RemoteAuthError,
  RemoteNetworkError,
  RemoteNotFoundError,
  RemoteQuotaError,
  type RemoteProjectMeta,
  type RemoteProjectStorePort,
} from '../../ports/remote-store';
import { pause, pseudoRandomBytes, registrar, utf8, type ContractOptions } from './helpers';

const READ_ONLY = 'canEdit: a file shared with this account as a viewer says canEdit false in list and download';

/** The names of the M3b cases, for `expectedFailures`. */
export const REMOTE_STORE_CAN_EDIT_CASES: readonly string[] = [READ_ONLY];

const OWNER_MINE = 'owner: a file this account created says owner me, with a name, in create, list and download';
const OWNER_OTHER = "owner: a file another account owns says me false with its owner's name; trash rejects with RemoteAuthError and the file stays";

/** The names of the M4g cases, for `expectedFailures`. */
export const REMOTE_STORE_OWNER_CASES: readonly string[] = [OWNER_MINE, OWNER_OTHER];

/** The meta without owner: the cases before M4g do not look at it. */
const plainMeta = (m: RemoteProjectMeta): Omit<RemoteProjectMeta, 'owner'> => {
  const { owner: _owner, ...rest } = m;
  return rest;
};

/**
 * What the remote store suite needs beyond the port: making the remote fail,
 * and changing it the way another device or the user in Drive would.
 */
export interface RemoteStoreHarness {
  store: RemoteProjectStorePort;
  /**
   * Every later call fails until `failWith(null)`:
   * 'auth' — no valid token, or the provider rejects it;
   * 'network' — the request does not get through;
   * 'quota' — the user's storage is full (no retry is expected to help).
   */
  failWith(failure: 'auth' | 'network' | 'quota' | null): void | Promise<void>;
  /** Another device writes new content to the file: its revision moves. */
  writeBehind(remoteId: string, bytes: Uint8Array): void | Promise<void>;
  /** The file is deleted, or access to it removed, outside this store. */
  removeBehind(remoteId: string): void | Promise<void>;
  /** The file's owner makes this account a viewer of the file, outside this store. */
  makeReadOnly(remoteId: string): void | Promise<void>;
  /**
   * M4g. Another account (named `ownerName`) creates a file and shares it with this account as an editor; returns its
   * meta as this account sees it. Optional so that a harness written before M4g still type-checks; without it the
   * owner case fails (mark it in `expectedFailures`).
   */
  shareFromOther?(name: string, bytes: Uint8Array, ownerName: string): RemoteProjectMeta | Promise<RemoteProjectMeta>;
}

const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, i) => i);
/** Long enough for a clock with millisecond resolution to move on. */
const TICK_MS = 5;

async function expectNotFound(store: RemoteProjectStorePort, remoteId: string, revision: string): Promise<void> {
  await expect(store.download(remoteId)).rejects.toBeInstanceOf(RemoteNotFoundError);
  await expect(store.update(remoteId, utf8('x'), revision)).rejects.toBeInstanceOf(RemoteNotFoundError);
  await expect(store.rename(remoteId, 'x')).rejects.toBeInstanceOf(RemoteNotFoundError);
  expect((await store.list()).map((m) => m.remoteId)).not.toContain(remoteId);
}

/**
 * Registers the RemoteProjectStorePort contract. Every RemoteProjectStorePort
 * adapter must pass it. `factory` is called once per test and must return a
 * harness over an empty remote, already authorised. The M3b cases are named
 * in REMOTE_STORE_CAN_EDIT_CASES; `options.expectedFailures` marks those an
 * adapter cannot pass yet.
 */
export function remoteProjectStoreContract(
  factory: () => RemoteStoreHarness | Promise<RemoteStoreHarness>,
  options?: ContractOptions,
): void {
  describe('RemoteProjectStorePort contract', () => {
    const test = registrar(it, options, [...REMOTE_STORE_CAN_EDIT_CASES, ...REMOTE_STORE_OWNER_CASES]);

    test(OWNER_MINE, async () => {
      const { store } = await factory();
      const meta = await store.create('Mine.texproj', utf8('mine'));
      expect(meta.owner).toEqual({ name: expect.any(String), me: true });
      expect(meta.owner?.name).not.toBe('');
      expect((await store.list())[0]?.owner).toEqual(meta.owner);
      expect((await store.download(meta.remoteId)).meta.owner).toEqual(meta.owner);
    });

    test(OWNER_OTHER, async () => {
      const h = await factory();
      if (!h.shareFromOther) throw new Error('this harness cannot make a file another account owns');
      const mine = await h.store.create('Mine.texproj', utf8('mine'));
      const theirs = await h.shareFromOther('Theirs.texproj', utf8('theirs'), 'Bob Example');
      expect(theirs.owner).toEqual({ name: 'Bob Example', me: false });
      const listed = new Map((await h.store.list()).map((m) => [m.remoteId, m.owner]));
      expect(listed.get(theirs.remoteId)).toEqual({ name: 'Bob Example', me: false });
      expect(listed.get(mine.remoteId)?.me).toBe(true);
      expect((await h.store.download(theirs.remoteId)).meta.owner).toEqual({ name: 'Bob Example', me: false });
      await expect(h.store.trash(theirs.remoteId)).rejects.toBeInstanceOf(RemoteAuthError);
      expect((await h.store.list()).map((m) => m.remoteId)).toContain(theirs.remoteId);
      expect((await h.store.download(theirs.remoteId)).bytes).toEqual(utf8('theirs'));
    });

    test(READ_ONLY, async () => {
      const h = await factory();
      const mine = await h.store.create('Mine.texproj', utf8('mine'));
      const shared = await h.store.create('Shared.texproj', utf8('shared'));
      expect(mine.canEdit).toBe(true);
      await h.makeReadOnly(shared.remoteId);
      const got = await h.store.download(shared.remoteId);
      expect(got.meta.canEdit).toBe(false);
      expect(got.bytes).toEqual(utf8('shared'));
      const listed = new Map((await h.store.list()).map((m) => [m.remoteId, m.canEdit]));
      expect(listed).toEqual(new Map([[mine.remoteId, true], [shared.remoteId, false]]));
      expect((await h.store.download(mine.remoteId)).meta.canEdit).toBe(true);
    });

    // An id taken before a create, so that one whose answer is lost is tried again with the same id.
    it('id: a create with an id from newFileId makes the file with that id; every id is a new one', async () => {
      const { store } = await factory();
      const ids = [await store.newFileId?.(), await store.newFileId?.()];
      expect(new Set(ids).size).toBe(2);
      const meta = await store.create('P.texproj', utf8('p'), ids[0]);
      expect(meta.remoteId).toBe(ids[0]);
      expect(meta.existed ?? false).toBe(false);
      expect((await store.download(meta.remoteId)).bytes).toEqual(utf8('p'));
      expect((await store.list()).map((m) => m.remoteId)).toEqual([ids[0]]);
    });

    it('id: a create with the id of a file that exists writes nothing and gives that file', async () => {
      const { store } = await factory();
      const id = await store.newFileId?.();
      const first = await store.create('P.texproj', utf8('first'), id);
      const again = await store.create('Q.texproj', utf8('second'), id);
      expect(again).toEqual({ ...first, existed: true });
      expect((await store.download(first.remoteId)).bytes).toEqual(utf8('first'));
      expect(await store.list()).toHaveLength(1);
    });

    it('id: a create with the id of a file in the trash rejects with RemoteNotFoundError and makes none', async () => {
      const { store } = await factory();
      const id = await store.newFileId?.();
      await store.create('P.texproj', utf8('first'), id);
      await store.trash(id ?? '');
      await expect(store.create('P.texproj', utf8('second'), id)).rejects.toBeInstanceOf(RemoteNotFoundError);
      expect(await store.list()).toEqual([]);
    });

    it('canEdit: a write to a file shared as a viewer rejects with RemoteNotFoundError, a stale one is refused as stale, nothing changes, and the file is read as before', async () => {
      const h = await factory();
      const first = await h.store.create('Shared.texproj', utf8('one'));
      const meta = (await h.store.update(first.remoteId, utf8('two'), first.revision)).meta;
      await h.makeReadOnly(meta.remoteId);
      await expect(h.store.update(meta.remoteId, utf8('mine'), meta.revision)).rejects.toBeInstanceOf(RemoteNotFoundError);
      await expect(h.store.rename(meta.remoteId, 'Mine.texproj')).rejects.toBeInstanceOf(RemoteNotFoundError);
      expect(await h.store.update(meta.remoteId, utf8('mine'), first.revision)).toMatchObject({ saved: false, meta: { revision: meta.revision, canEdit: false } });
      const got = await h.store.download(meta.remoteId);
      expect(got.bytes).toEqual(utf8('two'));
      expect((await h.store.list()).map((m) => [m.remoteId, m.name, m.canEdit])).toEqual([[meta.remoteId, 'Shared.texproj', false]]);
    });

    it('starts empty', async () => {
      const { store } = await factory();
      expect(await store.list()).toEqual([]);
    });

    it('creates a file and downloads exactly its bytes and meta', async () => {
      const { store } = await factory();
      const meta = await store.create('Thesis.texproj', ALL_BYTES);
      expect(plainMeta(meta)).toEqual({
        remoteId: expect.any(String),
        name: 'Thesis.texproj',
        modifiedAt: expect.any(Number),
        revision: expect.any(String),
        sizeBytes: 256,
        canEdit: true,
      });
      expect(meta.remoteId).not.toBe('');
      expect(meta.revision).not.toBe('');
      const got = await store.download(meta.remoteId);
      expect(got.meta).toEqual(meta);
      expect(got.bytes).toEqual(ALL_BYTES);
      expect(await store.list()).toEqual([meta]);
    });

    it('round-trips a 1 MB file byte for byte', async () => {
      const { store } = await factory();
      const bytes = pseudoRandomBytes(1_000_000, 11);
      const meta = await store.create('Big.texproj', bytes);
      expect(meta.sizeBytes).toBe(bytes.length);
      expect((await store.download(meta.remoteId)).bytes).toEqual(bytes);
    });

    it('keeps files of the same name apart', async () => {
      const { store } = await factory();
      const a = await store.create('Same.texproj', utf8('A'));
      const b = await store.create('Same.texproj', utf8('B'));
      expect(a.remoteId).not.toBe(b.remoteId);
      expect((await store.download(a.remoteId)).bytes).toEqual(utf8('A'));
      expect((await store.download(b.remoteId)).bytes).toEqual(utf8('B'));
      expect(await store.list()).toHaveLength(2);
    });

    it('lists newest first, by the last change', async () => {
      const { store } = await factory();
      const a = await store.create('A.texproj', utf8('a'));
      await pause(TICK_MS);
      const b = await store.create('B.texproj', utf8('b'));
      await pause(TICK_MS);
      const c = await store.create('C.texproj', utf8('c'));
      expect((await store.list()).map((m) => m.remoteId)).toEqual([c.remoteId, b.remoteId, a.remoteId]);
      await pause(TICK_MS);
      const updated = await store.update(a.remoteId, utf8('a2'), a.revision);
      expect(updated.saved).toBe(true);
      const list = await store.list();
      expect(list.map((m) => m.remoteId)).toEqual([a.remoteId, c.remoteId, b.remoteId]);
      expect(list[0]).toEqual(updated.meta);
      expect(updated.meta.modifiedAt).toBeGreaterThan(a.modifiedAt);
    });

    it('updates when the revision is current: new revision, new bytes, new size', async () => {
      const { store } = await factory();
      const first = await store.create('P.texproj', utf8('one'));
      const second = await store.update(first.remoteId, utf8('two, longer'), first.revision);
      expect(second.saved).toBe(true);
      expect(second.meta.remoteId).toBe(first.remoteId);
      expect(second.meta.name).toBe('P.texproj');
      expect(second.meta.revision).not.toBe(first.revision);
      expect(second.meta.sizeBytes).toBe(11);
      const third = await store.update(first.remoteId, utf8('three'), second.meta.revision);
      expect(third.saved).toBe(true);
      expect(third.meta.revision).not.toBe(second.meta.revision);
      const got = await store.download(first.remoteId);
      expect(got.bytes).toEqual(utf8('three'));
      expect(got.meta).toEqual(third.meta);
    });

    it('refuses a stale revision: writes nothing and returns the current meta', async () => {
      const { store } = await factory();
      const first = await store.create('P.texproj', utf8('one'));
      const second = await store.update(first.remoteId, utf8('two'), first.revision);
      const stale = await store.update(first.remoteId, utf8('lost'), first.revision);
      expect(stale).toEqual({ saved: false, meta: second.meta });
      const got = await store.download(first.remoteId);
      expect(got.bytes).toEqual(utf8('two'));
      expect(got.meta).toEqual(second.meta);
    });

    it('sees a write from another device: the old revision is refused, the returned one works', async () => {
      const h = await factory();
      const mine = await h.store.create('P.texproj', utf8('mine'));
      await h.writeBehind(mine.remoteId, utf8('theirs'));
      const refused = await h.store.update(mine.remoteId, utf8('mine, edited'), mine.revision);
      expect(refused.saved).toBe(false);
      expect(refused.meta.revision).not.toBe(mine.revision);
      expect(refused.meta.sizeBytes).toBe(6);
      const remote = await h.store.download(mine.remoteId);
      expect(remote.bytes).toEqual(utf8('theirs'));
      expect(remote.meta.revision).toBe(refused.meta.revision);
      const merged = await h.store.update(mine.remoteId, utf8('merged'), refused.meta.revision);
      expect(merged.saved).toBe(true);
      expect((await h.store.download(mine.remoteId)).bytes).toEqual(utf8('merged'));
    });

    it('renames without touching the content; the returned revision is good for the next update', async () => {
      const { store } = await factory();
      const meta = await store.create('Old.texproj', utf8('content'));
      const renamed = await store.rename(meta.remoteId, 'New.texproj');
      expect(renamed.name).toBe('New.texproj');
      expect(renamed.remoteId).toBe(meta.remoteId);
      expect(renamed.sizeBytes).toBe(meta.sizeBytes);
      const got = await store.download(meta.remoteId);
      expect(got.bytes).toEqual(utf8('content'));
      expect(got.meta.name).toBe('New.texproj');
      expect((await store.list()).map((m) => m.name)).toEqual(['New.texproj']);
      expect((await store.update(meta.remoteId, utf8('after rename'), renamed.revision)).saved).toBe(true);
    });

    it('trashes a file: gone from the list, and not found from then on', async () => {
      const { store } = await factory();
      const keep = await store.create('Keep.texproj', utf8('k'));
      const gone = await store.create('Gone.texproj', utf8('g'));
      await store.trash(gone.remoteId);
      await expectNotFound(store, gone.remoteId, gone.revision);
      expect((await store.list()).map((m) => m.remoteId)).toEqual([keep.remoteId]);
    });

    it('answers not found for a file deleted or unshared elsewhere', async () => {
      const h = await factory();
      const meta = await h.store.create('P.texproj', utf8('p'));
      await h.removeBehind(meta.remoteId);
      await expectNotFound(h.store, meta.remoteId, meta.revision);
    });

    it('answers not found for an id it never had', async () => {
      const { store } = await factory();
      await store.create('P.texproj', utf8('p'));
      await expectNotFound(store, 'no-such-file', 'no-such-revision');
      await expect(store.trash('no-such-file')).rejects.toBeInstanceOf(RemoteNotFoundError);
    });

    for (const [failure, errorClass] of [
      ['auth', RemoteAuthError],
      ['network', RemoteNetworkError],
    ] as const) {
      it(`rejects every call with ${errorClass.name} on a ${failure} failure, changing nothing`, async () => {
        const h = await factory();
        const meta = await h.store.create('P.texproj', utf8('before'));
        await h.failWith(failure);
        await expect(h.store.list()).rejects.toBeInstanceOf(errorClass);
        await expect(h.store.download(meta.remoteId)).rejects.toBeInstanceOf(errorClass);
        await expect(h.store.create('Q.texproj', utf8('q'))).rejects.toBeInstanceOf(errorClass);
        if (h.store.newFileId) await expect(h.store.newFileId()).rejects.toBeInstanceOf(errorClass);
        await expect(h.store.update(meta.remoteId, utf8('after'), meta.revision)).rejects.toBeInstanceOf(errorClass);
        await expect(h.store.rename(meta.remoteId, 'R.texproj')).rejects.toBeInstanceOf(errorClass);
        await expect(h.store.trash(meta.remoteId)).rejects.toBeInstanceOf(errorClass);
        await h.failWith(null);
        expect(await h.store.list()).toEqual([meta]);
        const got = await h.store.download(meta.remoteId);
        expect(got.bytes).toEqual(utf8('before'));
        expect(got.meta).toEqual(meta);
      });
    }

    it('rejects writes with RemoteQuotaError when the storage is full, changing nothing', async () => {
      const h = await factory();
      const meta = await h.store.create('P.texproj', utf8('before'));
      await h.failWith('quota');
      await expect(h.store.create('Q.texproj', utf8('q'))).rejects.toBeInstanceOf(RemoteQuotaError);
      await expect(h.store.update(meta.remoteId, utf8('after'), meta.revision)).rejects.toBeInstanceOf(RemoteQuotaError);
      await h.failWith(null);
      expect(await h.store.list()).toEqual([meta]);
      expect((await h.store.download(meta.remoteId)).bytes).toEqual(utf8('before'));
      expect((await h.store.update(meta.remoteId, utf8('after'), meta.revision)).saved).toBe(true);
    });

    it('is not affected by later changes to the bytes it was given or gave out', async () => {
      const { store } = await factory();
      const sent = utf8('original');
      const meta = await store.create('P.texproj', sent);
      sent[0] = 0;
      const got = await store.download(meta.remoteId);
      expect(got.bytes).toEqual(utf8('original'));
      got.bytes[0] = 0;
      expect((await store.download(meta.remoteId)).bytes).toEqual(utf8('original'));
      const next = utf8('updated');
      await store.update(meta.remoteId, next, meta.revision);
      next[0] = 0;
      expect((await store.download(meta.remoteId)).bytes).toEqual(utf8('updated'));
    });

    it('sends only the bytes of a view, not its whole buffer', async () => {
      const { store } = await factory();
      const backing = utf8('..FILE..');
      const meta: RemoteProjectMeta = await store.create('P.texproj', backing.subarray(2, 6));
      expect(meta.sizeBytes).toBe(4);
      expect((await store.download(meta.remoteId)).bytes).toEqual(utf8('FILE'));
    });
  });
}
