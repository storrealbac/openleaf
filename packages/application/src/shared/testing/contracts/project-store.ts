import { describe, expect, it } from 'vitest';
import type { ProjectAccess } from '@core/domain';
import type { ProjectMeta, ProjectStorePort, StoredProject } from '../../ports/project-store';
import { pseudoRandomBytes, registrar, utf8, type ContractOptions } from './helpers';

const REMOTE_KEEPS = 'remote: the Drive link is saved and loaded back';
const REMOTE_CHANGES = 'remote: a later save replaces the link, and null clears it';

export const PROJECT_STORE_REMOTE_CASES: readonly string[] = [REMOTE_KEEPS, REMOTE_CHANGES];

const ACCESS_KEEPS = 'access: the access list is saved and loaded back, and left out of the listing';
const ACCESS_CHANGES = 'access: a later save replaces the access list, and null clears it';
const ACCESS_ABSENT = 'access: a project saved with no access field loads with access null';

export const PROJECT_STORE_ACCESS_CASES: readonly string[] = [ACCESS_KEEPS, ACCESS_CHANGES, ACCESS_ABSENT];

const LINK_SHOWN = 'link: list and load show the remoteId of a linked project, taken from remote, not from the caller';
const LINK_CLEARED = 'link: after a save that unlinks the project, list shows remoteId null';
const LINK_OLD = 'link: a record saved before remoteId existed lists remoteId null';

export const PROJECT_STORE_LINK_CASES: readonly string[] = [LINK_SHOWN, LINK_CLEARED, LINK_OLD];

const ROLE_KEEPS = 'role: the remote link keeps canEdit, false as well as true';
const ROLE_OLD = 'role: a link saved before canEdit existed loads with canEdit true';

export const PROJECT_STORE_ROLE_CASES: readonly string[] = [ROLE_KEEPS, ROLE_OLD];

const COMPILE_KEEPS = 'compile: the compile choices are saved and loaded back, and a later save replaces them';
const COMPILE_OLD = 'compile: a project saved with no compile field loads with both choices false';

export const PROJECT_STORE_COMPILE_CASES: readonly string[] = [COMPILE_KEEPS, COMPILE_OLD];

const OWNER_KEEPS = "owner: the link keeps the Drive file's owner (mine, someone else's, unknown) and a later save replaces it";
const OWNER_OLD = 'owner: a link saved before owner existed loads with owner null';
const OWNER_LISTED = 'owner: list and load show owner and canEdit taken from the link (null and true when not linked), not from the caller';

export const PROJECT_STORE_OWNER_CASES: readonly string[] = [OWNER_KEEPS, OWNER_OLD, OWNER_LISTED];

function linkOf(remote: StoredProject['remote'] | undefined): unknown {
  if (!remote) return remote;
  const { owner: _owner, ...rest } = remote;
  return rest;
}

const plain = (m: ProjectMeta) => ({ id: m.id, name: m.name, updatedAt: m.updatedAt, sizeBytes: m.sizeBytes });
const listed = async (store: ProjectStorePort) => (await store.list()).map(plain);

const key = (c: string): string => `${c.repeat(42)}A`;
const ACCESS: ProjectAccess = {
  roomId: 'r'.repeat(32),
  roomKey: key('k'),
  epoch: 1,
  editors: [{ publicKey: key('a'), email: 'ada@example.test', addedAt: 1_700_000_000_000 }],
  removed: [],
};
const ROTATED: ProjectAccess = {
  roomId: 's'.repeat(32),
  roomKey: key('m'),
  epoch: 2,
  editors: [{ publicKey: key('a'), email: 'ada@example.test', addedAt: 1_700_000_000_000 }],
  removed: [{ publicKey: key('b'), at: 1_700_000_200_000 }],
};

type Remote = StoredProject['remote'];
const LINK: Remote = { remoteId: 'drive-file-1', revision: 'rev-7', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64), canEdit: true };

function project(id: string, updatedAt: number, overrides: Partial<StoredProject> = {}): StoredProject {
  return {
    meta: { id, name: `Project ${id}`, updatedAt, sizeBytes: 1234, remoteId: null },
    state: utf8(`state of ${id}`),
    blobs: new Map([['ab'.repeat(32), pseudoRandomBytes(300, 3)]]),
    aux: new Map([['main.aux', utf8('\\relax\n')]]),
    prefetch: ['tex/latex/base/article.cls', 'fonts/tfm/public/cm/cmr10.tfm'],
    remote: null,
    access: null,
    compile: { stopOnFirstError: false, draft: false },
    ...overrides,
  };
}

function expectSameProject(actual: StoredProject | null, expected: StoredProject): void {
  expect(actual).not.toBeNull();
  if (!actual) return;
  expect(plain(actual.meta)).toEqual(plain(expected.meta));
  expect(actual.state).toEqual(expected.state);
  expect(new Map(actual.blobs)).toEqual(new Map(expected.blobs));
  expect(new Map(actual.aux)).toEqual(new Map(expected.aux));
  expect([...actual.prefetch]).toEqual([...expected.prefetch]);
  expect(linkOf(actual.remote)).toEqual(linkOf(expected.remote));
  if (expected.access !== null) expect(actual.access).toEqual(expected.access);
}

export function projectStoreContract(
  factory: () => ProjectStorePort | Promise<ProjectStorePort>,
  options?: ContractOptions,
): void {
  describe('ProjectStorePort contract', () => {
    const test = registrar(it, options, [
      ...PROJECT_STORE_REMOTE_CASES,
      ...PROJECT_STORE_ACCESS_CASES,
      ...PROJECT_STORE_LINK_CASES,
      ...PROJECT_STORE_ROLE_CASES,
      ...PROJECT_STORE_COMPILE_CASES,
      ...PROJECT_STORE_OWNER_CASES,
    ]);

    test(OWNER_KEEPS, async () => {
      const store = await factory();
      const mine: Remote = { ...(LINK as NonNullable<Remote>), owner: { name: 'Ada Lovelace', me: true } };
      const theirs: Remote = { ...(LINK as NonNullable<Remote>), remoteId: 'drive-file-2', canEdit: false, owner: { name: 'Bob', me: false } };
      const unknown: Remote = { ...(LINK as NonNullable<Remote>), remoteId: 'drive-file-3', owner: null };
      await store.save(project('p1', 1, { remote: mine }));
      await store.save(project('p2', 2, { remote: theirs }));
      await store.save(project('p3', 3, { remote: unknown }));
      expect((await store.load('p1'))?.remote).toEqual(mine);
      expect((await store.load('p2'))?.remote).toEqual(theirs);
      expect((await store.load('p3'))?.remote).toEqual(unknown);
      await store.save(project('p2', 4, { remote: { ...(theirs as NonNullable<Remote>), owner: { name: 'Bob B.', me: false } } }));
      expect((await store.load('p2'))?.remote?.owner).toEqual({ name: 'Bob B.', me: false });
      const loaded = await store.load('p1');
      if (loaded?.remote?.owner) loaded.remote.owner.name = 'changed';
      expect((await store.load('p1'))?.remote?.owner).toEqual({ name: 'Ada Lovelace', me: true });
    });

    test(OWNER_OLD, async () => {
      const store = await factory();
      await store.save(project('p1', 1, { remote: LINK }));
      expect((await store.load('p1'))?.remote).toEqual({ ...(LINK as NonNullable<Remote>), owner: null });
      expect((await store.list())[0]?.owner).toBeNull();
    });

    test(OWNER_LISTED, async () => {
      const store = await factory();
      const theirs: Remote = { ...(LINK as NonNullable<Remote>), canEdit: false, owner: { name: 'Bob', me: false } };
      const linked = project('p1', 1000, { remote: theirs });
      await store.save({ ...linked, meta: { ...linked.meta, owner: { name: 'Stale', me: true }, canEdit: true } });
      await store.save(project('p2', 2000, { meta: { id: 'p2', name: 'Project p2', updatedAt: 2000, sizeBytes: 1234, remoteId: null, owner: { name: 'Stale', me: false }, canEdit: false } }));
      const metas = new Map((await store.list()).map((m) => [m.id, [m.owner, m.canEdit]]));
      expect(metas).toEqual(new Map([['p1', [{ name: 'Bob', me: false }, false]], ['p2', [null, true]]]));
      expect((await store.load('p1'))?.meta.owner).toEqual({ name: 'Bob', me: false });
      expect((await store.load('p1'))?.meta.canEdit).toBe(false);
    });

    test(COMPILE_KEEPS, async () => {
      const store = await factory();
      await store.save(project('p1', 1, { compile: { stopOnFirstError: true, draft: false } }));
      await store.save(project('p2', 2, { compile: { stopOnFirstError: false, draft: true } }));
      expect((await store.load('p1'))?.compile).toEqual({ stopOnFirstError: true, draft: false });
      expect((await store.load('p2'))?.compile).toEqual({ stopOnFirstError: false, draft: true });
      await store.save(project('p1', 3, { compile: { stopOnFirstError: false, draft: true } }));
      expect((await store.load('p1'))?.compile).toEqual({ stopOnFirstError: false, draft: true });
      const loaded = await store.load('p1');
      if (loaded) loaded.compile.draft = false;
      expect((await store.load('p1'))?.compile.draft).toBe(true);
    });

    test(COMPILE_OLD, async () => {
      const store = await factory();
      const old: Partial<StoredProject> = project('p1', 1);
      delete old.compile;
      await store.save(old as StoredProject);
      expect((await store.load('p1'))?.compile).toEqual({ stopOnFirstError: false, draft: false });
    });

    test(ROLE_KEEPS, async () => {
      const store = await factory();
      const viewer: Remote = { remoteId: 'drive-file-2', revision: 'rev-3', syncedAt: 1_700_000_000_000, syncedFingerprint: 'd'.repeat(64), canEdit: false };
      await store.save(project('p1', 1, { remote: viewer }));
      await store.save(project('p2', 2, { remote: LINK }));
      expect(linkOf((await store.load('p1'))?.remote)).toEqual(viewer);
      expect((await store.load('p2'))?.remote?.canEdit).toBe(true);
      await store.save(project('p1', 3, { remote: { ...viewer, canEdit: true } }));
      expect((await store.load('p1'))?.remote?.canEdit).toBe(true);
    });

    test(ROLE_OLD, async () => {
      const store = await factory();
      const { remoteId, revision, syncedAt, syncedFingerprint } = LINK as NonNullable<Remote>;
      await store.save(project('p1', 1, { remote: { remoteId, revision, syncedAt, syncedFingerprint } as NonNullable<Remote> }));
      expect(linkOf((await store.load('p1'))?.remote)).toEqual(LINK);
    });

    test(LINK_SHOWN, async () => {
      const store = await factory();
      const linked = project('p1', 1000, { remote: LINK });
      await store.save({ ...linked, meta: { ...linked.meta, remoteId: 'stale-id' } });
      await store.save(project('p2', 2000));
      const ids = new Map((await store.list()).map((m) => [m.id, m.remoteId]));
      expect(ids).toEqual(new Map([['p1', 'drive-file-1'], ['p2', null]]));
      expect((await store.load('p1'))?.meta.remoteId).toBe('drive-file-1');
      expect((await store.load('p2'))?.meta.remoteId).toBeNull();
    });

    test(LINK_CLEARED, async () => {
      const store = await factory();
      await store.save(project('p1', 1, { remote: LINK }));
      expect((await store.list())[0]?.remoteId).toBe('drive-file-1');
      await store.save(project('p1', 2, { remote: null, meta: { id: 'p1', name: 'Project p1', updatedAt: 2, sizeBytes: 1234, remoteId: 'drive-file-1' } }));
      expect((await store.list())[0]?.remoteId).toBeNull();
      expect((await store.load('p1'))?.meta.remoteId).toBeNull();
    });

    test(LINK_OLD, async () => {
      const store = await factory();
      const old = project('p1', 1);
      const meta: Partial<ProjectMeta> = { ...old.meta };
      delete meta.remoteId;
      await store.save({ ...old, meta: meta as ProjectMeta });
      expect((await store.list())[0]?.remoteId).toBeNull();
      expect((await store.load('p1'))?.meta.remoteId).toBeNull();
    });

    test(ACCESS_KEEPS, async () => {
      const store = await factory();
      const shared = project('p1', 1000, { access: ROTATED, remote: LINK });
      await store.save(shared);
      await store.save(project('p2', 2000));
      const loaded = await store.load('p1');
      expectSameProject(loaded, shared);
      expect(loaded?.access).toEqual(ROTATED);
      expect((await store.load('p2'))?.access).toBeNull();
      expect(await listed(store)).toEqual([project('p2', 2000).meta, shared.meta].map(plain));
      const first = loaded?.access?.editors[0];
      if (first) first.email = 'changed@example.test';
      expect((await store.load('p1'))?.access).toEqual(ROTATED);
    });

    test(ACCESS_CHANGES, async () => {
      const store = await factory();
      await store.save(project('p1', 1, { access: ACCESS }));
      expect((await store.load('p1'))?.access).toEqual(ACCESS);
      await store.save(project('p1', 2, { access: ROTATED }));
      expect((await store.load('p1'))?.access).toEqual(ROTATED);
      await store.save(project('p1', 3, { access: null }));
      expect((await store.load('p1'))?.access).toBeNull();
    });

    test(ACCESS_ABSENT, async () => {
      const store = await factory();
      const old: Partial<StoredProject> = project('p1', 1);
      delete old.access;
      await store.save(old as StoredProject);
      const loaded = await store.load('p1');
      expect(loaded).not.toBeNull();
      expect(loaded?.access).toBeNull();
      expect(loaded?.state).toEqual(old.state);
    });

    test(REMOTE_KEEPS, async () => {
      const store = await factory();
      const linked = project('p1', 1000, { remote: LINK });
      await store.save(linked);
      await store.save(project('p2', 2000));
      expectSameProject(await store.load('p1'), linked);
      expect((await store.load('p2'))?.remote).toBeNull();
      expect(await listed(store)).toEqual([project('p2', 2000).meta, linked.meta].map(plain));
    });

    test(REMOTE_CHANGES, async () => {
      const store = await factory();
      await store.save(project('p1', 1, { remote: LINK }));
      const moved: Remote = { remoteId: 'drive-file-1', revision: 'rev-9', syncedAt: 1_700_000_100_000, syncedFingerprint: 'e'.repeat(64), canEdit: true };
      await store.save(project('p1', 2, { remote: moved }));
      expect(linkOf((await store.load('p1'))?.remote)).toEqual(moved);
      await store.save(project('p1', 3, { remote: null }));
      expect((await store.load('p1'))?.remote).toBeNull();
    });

    it('writes: a load gives the write counter, and a save with the current one writes and gives the next', async () => {
      const store = await factory();
      await store.save(project('p1', 1));
      const loaded = await store.load('p1');
      const writes = loaded?.writes ?? 0;
      const result = await store.save(project('p1', 2, { state: utf8('second') }), { writes });
      expect(result).toMatchObject({ status: 'saved' });
      const next = result && result.status === 'saved' ? result.writes : null;
      expect(next).not.toBe(writes);
      expect((await store.load('p1'))?.state).toEqual(utf8('second'));
      expect((await store.load('p1'))?.writes).toBe(next);
      expect(await store.save(project('p1', 3, { state: utf8('third') }), { writes: next ?? 0 })).toMatchObject({ status: 'saved' });
      expect((await store.load('p1'))?.state).toEqual(utf8('third'));
    });

    it('writes: a save with a stale write counter writes nothing and says the record changed', async () => {
      const store = await factory();
      await store.save(project('p1', 1, { state: utf8('first') }));
      const writes = (await store.load('p1'))?.writes ?? 0;
      await store.save(project('p1', 2, { state: utf8('theirs'), remote: LINK }), { writes });
      const result = await store.save(project('p1', 3, { state: utf8('mine') }), { writes });
      const now = await store.load('p1');
      expect(result).toEqual({ status: 'changed', writes: now?.writes });
      expect(now?.state).toEqual(utf8('theirs'));
      expect(linkOf(now?.remote)).toEqual(LINK);
      await store.save(project('p1', 4, { state: utf8('unchecked') }));
      expect(await store.save(project('p1', 5, { state: utf8('mine') }), { writes: now?.writes ?? 0 })).toMatchObject({ status: 'changed' });
      expect((await store.load('p1'))?.state).toEqual(utf8('unchecked'));
    });

    it('writes: a checked save for a removed record writes nothing and says it is gone', async () => {
      const store = await factory();
      await store.save(project('p1', 1));
      const writes = (await store.load('p1'))?.writes ?? 0;
      await store.remove('p1');
      expect(await store.save(project('p1', 2), { writes })).toEqual({ status: 'gone' });
      expect(await store.load('p1')).toBeNull();
      expect(await store.list()).toEqual([]);
    });

    it('writes: an urgent save writes at once, with a stale counter too, and gives back the record it replaced', async () => {
      const store = await factory();
      await store.save(project('p1', 1, { state: utf8('first') }));
      const writes = (await store.load('p1'))?.writes ?? 0;
      const current = await store.save(project('p1', 2, { state: utf8('mine') }), { writes, urgent: true });
      expect(current).toMatchObject({ status: 'saved' });
      expect(current && current.status === 'saved' ? current.overwritten : null).toBeUndefined();
      const mine = current && current.status === 'saved' ? current.writes : 0;
      await store.save(project('p1', 3, { state: utf8('theirs'), remote: LINK, chat: utf8('their chat') }), { writes: mine });
      const stale = await store.save(project('p1', 4, { state: utf8('mine again') }), { writes: mine, urgent: true });
      expect((await store.load('p1'))?.state).toEqual(utf8('mine again'));
      const overwritten = stale && stale.status === 'saved' ? stale.overwritten : undefined;
      expect(overwritten?.state).toEqual(utf8('theirs'));
      expect(linkOf(overwritten?.remote)).toEqual(LINK);
      expect(overwritten?.chat).toEqual(utf8('their chat'));
      expect(stale && stale.status === 'saved' ? stale.writes : null).toBe((await store.load('p1'))?.writes);
      const after = await store.load('p1');
      expect(await store.save(project('p1', 5), { writes: (after?.writes ?? 0) + 1 })).toMatchObject({ status: 'changed' });
      await store.remove('p1');
      const back = await store.save(project('p1', 6, { state: utf8('back') }), { writes: after?.writes ?? 0, urgent: true });
      expect(back && back.status === 'saved' ? back.overwritten : 'none').toBeNull();
      expect((await store.load('p1'))?.state).toEqual(utf8('back'));
    });

    it('writes: an urgent save issued beside a checked one of the same writer stands, and the checked one counts as saved', async () => {
      const store = await factory();
      const writer = Symbol('session');
      await store.save(project('p1', 1, { state: utf8('first') }));
      const writes = (await store.load('p1'))?.writes ?? 0;
      const checked = store.save(project('p1', 2, { state: utf8('checked') }), { writes, writer });
      const urgent = await store.save(project('p1', 3, { state: utf8('urgent') }), { writes, urgent: true, writer });
      const answer = await checked;
      expect(answer).toMatchObject({ status: 'saved' });
      const now = await store.load('p1');
      expect(now?.state).toEqual(utf8('urgent'));
      expect(now?.writes).toBe(urgent && urgent.status === 'saved' ? urgent.writes : null);
      const replaced = urgent && urgent.status === 'saved' ? urgent.overwritten : null;
      if (replaced) expect(replaced.writes).toBe(answer && answer.status === 'saved' ? answer.writes : null);
      expect(await store.save(project('p1', 4, { state: utf8('next') }), { writes: now?.writes ?? 0, writer })).toMatchObject({ status: 'saved' });
    });

    it('writes: an urgent save issued beside a checked one of another writer drops nothing of it: given back, or told that the record changed', async () => {
      const store = await factory();
      await store.save(project('p1', 1, { state: utf8('first') }));
      const writes = (await store.load('p1'))?.writes ?? 0;
      const theirs = store.save(project('p1', 2, { state: utf8('theirs') }), { writes, writer: Symbol('other') });
      const urgent = await store.save(project('p1', 3, { state: utf8('urgent') }), { writes, urgent: true, writer: Symbol('session') });
      const answer = await theirs;
      expect((await store.load('p1'))?.state).toEqual(utf8('urgent'));
      const replaced = urgent && urgent.status === 'saved' ? urgent.overwritten : null;
      if (answer && answer.status === 'saved') expect(replaced?.state).toEqual(utf8('theirs'));
      else expect(answer).toEqual({ status: 'changed', writes: urgent && urgent.status === 'saved' ? urgent.writes : null });
    });

    it("writes: the blobs of the record an urgent save replaced still load after it, until a later checked save drops them", async () => {
      const store = await factory();
      const shared = 'ab'.repeat(32);
      const theirs = 'cd'.repeat(32);
      const figure = pseudoRandomBytes(500, 11);
      await store.save(project('p1', 1));
      const writes = (await store.load('p1'))?.writes ?? 0;
      const added = await store.save(project('p1', 2, { blobs: new Map([[shared, pseudoRandomBytes(300, 3)], [theirs, figure]]) }), { writes });
      expect(added).toMatchObject({ status: 'saved' });
      const urgent = await store.save(project('p1', 3, { state: utf8('mine') }), { writes, urgent: true });
      expect(urgent && urgent.status === 'saved' ? urgent.overwritten : null).toBeTruthy();
      const after = await store.load('p1');
      expect(after?.state).toEqual(utf8('mine'));
      expect(after?.blobs.get(theirs)).toEqual(figure);
      expect(after?.blobs.get(shared)).toEqual(pseudoRandomBytes(300, 3));
      expect(await store.save(project('p1', 4, { state: utf8('merged') }), { writes: after?.writes ?? 0 })).toMatchObject({ status: 'saved' });
      expect([...((await store.load('p1'))?.blobs.keys() ?? [])]).toEqual([shared]);
    });

    it('link: when the person last chose where the project is saved is kept with the record, linked or not, and 0 when never', async () => {
      const store = await factory();
      await store.save(project('p1', 1, { remote: LINK, linkChosenAt: 1_700_000_000_500 }));
      expect((await store.load('p1'))?.linkChosenAt).toBe(1_700_000_000_500);
      await store.save(project('p1', 2, { remote: null, linkChosenAt: 1_700_000_000_900 }));
      const kept = await store.load('p1');
      expect(kept?.remote).toBeNull();
      expect(kept?.linkChosenAt).toBe(1_700_000_000_900);
      const urgent = await store.save(project('p1', 3, { remote: LINK }), { writes: (kept?.writes ?? 0) + 1, urgent: true });
      expect(urgent && urgent.status === 'saved' ? urgent.overwritten?.linkChosenAt : null).toBe(1_700_000_000_900);
      expect((await store.load('p1'))?.linkChosenAt ?? 0).toBe(0);
    });

    it('link: addLinked saves a project linked to a remote file only when no other record is linked to it, and says which holds it', async () => {
      const store = await factory();
      expect(await store.addLinked?.(project('p1', 1, { remote: LINK }))).toBe('p1');
      expectSameProject(await store.load('p1'), project('p1', 1, { remote: LINK }));
      expect(await store.addLinked?.(project('p2', 2, { remote: LINK, blobs: new Map([['cd'.repeat(32), utf8('theirs')]]) }))).toBe('p1');
      expect(await store.load('p2')).toBeNull();
      expect(await store.addLinked?.(project('p3', 3, { remote: { ...LINK, remoteId: 'drive-file-9' } as Remote }))).toBe('p3');
      await store.save(project('p1', 4, { remote: null }));
      expect(await store.addLinked?.(project('p4', 5, { remote: LINK }))).toBe('p4');
      expect((await store.list()).map((m) => m.id)).toEqual(['p4', 'p1', 'p3']);
      const added = await store.load('p4');
      expect(await store.save(project('p4', 6, { remote: LINK }), { writes: added?.writes ?? 0 })).toMatchObject({ status: 'saved' });
    });

    it('starts empty', async () => {
      const store = await factory();
      expect(await store.list()).toEqual([]);
      expect(await store.load('missing')).toBeNull();
    });

    it('loads back exactly what was saved', async () => {
      const store = await factory();
      const p = project('p1', 1000);
      await store.save(p);
      expectSameProject(await store.load('p1'), p);
      expect(await listed(store)).toEqual([p.meta].map(plain));
    });

    it('keeps every byte value and empty collections', async () => {
      const store = await factory();
      const p = project('p1', 1, {
        state: Uint8Array.from({ length: 256 }, (_, i) => i),
        blobs: new Map(),
        aux: new Map(),
        prefetch: [],
      });
      await store.save(p);
      expectSameProject(await store.load('p1'), p);
    });

    it('upserts by meta.id', async () => {
      const store = await factory();
      await store.save(project('p1', 1000));
      const updated = project('p1', 2000, {
        meta: { id: 'p1', name: 'Renamed', updatedAt: 2000, sizeBytes: 99, remoteId: null },
        state: utf8('new state'),
        blobs: new Map([['cd'.repeat(32), utf8('other blob')]]),
        aux: new Map(),
        prefetch: ['tex/latex/tools/array.sty'],
      });
      await store.save(updated);
      expect(await listed(store)).toEqual([updated.meta].map(plain));
      expectSameProject(await store.load('p1'), updated);
    });

    it('applies saves of one project in call order when they overlap: the last call wins', async () => {
      const store = await factory();
      const first = project('p1', 1, { state: utf8('first') });
      const second = project('p1', 2, { state: utf8('second'), blobs: new Map([['cd'.repeat(32), utf8('new')]]) });
      const third = project('p1', 3, { state: utf8('third'), blobs: new Map([['cd'.repeat(32), utf8('new')]]) });
      await Promise.all([store.save(first), store.save(second), store.save(third)]);
      expectSameProject(await store.load('p1'), third);
    });

    it('lists newest first', async () => {
      const store = await factory();
      await store.save(project('old', 1000));
      await store.save(project('newest', 3000));
      await store.save(project('middle', 2000));
      expect((await store.list()).map((m) => m.id)).toEqual(['newest', 'middle', 'old']);
    });

    it('removes a project, and removing a missing one is not an error', async () => {
      const store = await factory();
      await store.save(project('a', 1));
      await store.save(project('b', 2));
      await store.remove('a');
      expect(await store.load('a')).toBeNull();
      expect((await store.list()).map((m) => m.id)).toEqual(['b']);
      await expect(store.remove('never-existed')).resolves.toBeUndefined();
    });

    it('remove: tells the record it removed as the listing shows it, with the link the latest save stored, and nothing when there was none', async () => {
      const store = await factory();
      const owner = { name: 'Ada Lovelace', me: true };
      await store.save(project('a', 1));
      await store.save(project('b', 2, { remote: { ...(LINK as NonNullable<Remote>), owner } }));
      expect(await store.remove('a')).toMatchObject({ id: 'a', name: 'Project a', remoteId: null });
      const writes = (await store.load('b'))?.writes ?? 0;
      const saving = store.save(project('b', 3, { remote: { ...(LINK as NonNullable<Remote>), remoteId: 'drive-file-9', canEdit: false, owner: { name: 'Bob', me: false } } }), { writes });
      const removed = await store.remove('b');
      expect(await saving).toMatchObject({ status: 'saved' });
      expect(removed).toMatchObject({ id: 'b', remoteId: 'drive-file-9', owner: { name: 'Bob', me: false }, canEdit: false });
      expect(await store.load('b')).toBeNull();
      expect(await store.remove('b')).toBeUndefined();
    });

    it('is not affected by later changes to the saved or loaded objects', async () => {
      const store = await factory();
      const state = utf8('original');
      const blob = utf8('blob bytes');
      await store.save(project('p1', 1, { state, blobs: new Map([['h', blob]]) }));
      state[0] = 0;
      blob[0] = 0;
      const loaded = await store.load('p1');
      expect(loaded?.state).toEqual(utf8('original'));
      expect(loaded?.blobs.get('h')).toEqual(utf8('blob bytes'));
      if (loaded) loaded.state[0] = 0;
      expect((await store.load('p1'))?.state).toEqual(utf8('original'));
    });

    it('stores only the bytes of a view, not its whole buffer', async () => {
      const store = await factory();
      const backing = utf8('..STATE..');
      await store.save(project('p1', 1, { state: backing.subarray(2, 7), blobs: new Map([['h', backing.subarray(0, 2)]]) }));
      const loaded = await store.load('p1');
      expect(loaded?.state).toEqual(utf8('STATE'));
      expect(loaded?.blobs.get('h')).toEqual(utf8('..'));
    });

    it('keeps projects separate', async () => {
      const store = await factory();
      const a = project('a', 1, { state: utf8('A') });
      const b = project('b', 2, { state: utf8('B'), blobs: new Map() });
      await store.save(a);
      await store.save(b);
      expectSameProject(await store.load('a'), a);
      expectSameProject(await store.load('b'), b);
    });
  });
}

const CHAT_KEEPS = 'chat: the chat part is saved and loaded back byte for byte, a later save replaces it, and null clears it';
const CHAT_ABSENT = 'chat: a project saved with no chat field loads with chat null, and the rest of it unchanged';
const MARK_KEEPS = 'read mark: a mark is kept per project and given back; none gives null; a later mark replaces it';
const MARK_APART = 'read mark: a mark is not part of the project: a save neither needs nor changes it';

export const PROJECT_STORE_CHAT_CASES: readonly string[] = [CHAT_KEEPS, CHAT_ABSENT, MARK_KEEPS, MARK_APART];

export function projectStoreChatContract(factory: () => ProjectStorePort | Promise<ProjectStorePort>, options?: ContractOptions): void {
  describe('ProjectStorePort contract: chat (M4i)', () => {
    const test = registrar(it, options, PROJECT_STORE_CHAT_CASES);
    const marks = (store: ProjectStorePort) => ({ read: store.readMark.bind(store), set: store.setReadMark.bind(store) });

    test(CHAT_KEEPS, async () => {
      const store = await factory();
      const chat = pseudoRandomBytes(2_000, 9);
      await store.save(project('p1', 1, { chat }));
      await store.save(project('p2', 2));
      expect((await store.load('p1'))?.chat).toEqual(chat);
      expect((await store.load('p2'))?.chat ?? null).toBeNull();
      const next = utf8('a newer chat');
      await store.save(project('p1', 3, { chat: next }));
      expect((await store.load('p1'))?.chat).toEqual(next);
      await store.save(project('p1', 4, { chat: null }));
      expect((await store.load('p1'))?.chat).toBeNull();
    });

    test(CHAT_ABSENT, async () => {
      const store = await factory();
      const old: Partial<StoredProject> = project('p1', 1);
      delete old.chat;
      await store.save(old as StoredProject);
      const loaded = await store.load('p1');
      expect(loaded?.chat).toBeNull();
      expectSameProject(loaded, old as StoredProject);
    });

    test(MARK_KEEPS, async () => {
      const store = await factory();
      const { read, set } = marks(store);
      expect(await read('p1')).toBeNull();
      await set('p1', { id: 'm-7', at: 1_700_000_000_123 });
      await set('p2', { id: 'm-1', at: 5 });
      expect(await read('p1')).toEqual({ id: 'm-7', at: 1_700_000_000_123 });
      await set('p1', { id: 'm-9', at: 1_700_000_000_999 });
      expect(await read('p1')).toEqual({ id: 'm-9', at: 1_700_000_000_999 });
      expect(await read('p2')).toEqual({ id: 'm-1', at: 5 });
    });

    test(MARK_APART, async () => {
      const store = await factory();
      const { read, set } = marks(store);
      await set('p1', { id: 'm-3', at: 3 });
      await store.save(project('p1', 1, { chat: utf8('chat') }));
      expect(await read('p1')).toEqual({ id: 'm-3', at: 3 });
      expect(await listed(store)).toEqual([plain(project('p1', 1).meta)]);
      expectSameProject(await store.load('p1'), project('p1', 1));
    });
  });
}
