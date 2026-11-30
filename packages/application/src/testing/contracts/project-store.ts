import { describe, expect, it } from 'vitest';
import type { ProjectStorePort, StoredProject } from '../../ports/project-store';
import { pseudoRandomBytes, registrar, utf8, type ContractOptions } from './helpers';

const REMOTE_KEEPS = 'remote: the Drive link is saved and loaded back';
const REMOTE_CHANGES = 'remote: a later save replaces the link, and null clears it';

/** The names of the M2 cases, for `expectedFailures`. */
export const PROJECT_STORE_REMOTE_CASES: readonly string[] = [REMOTE_KEEPS, REMOTE_CHANGES];

type Remote = StoredProject['remote'];
const LINK: Remote = { remoteId: 'drive-file-1', revision: 'rev-7', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64) };

function project(id: string, updatedAt: number, overrides: Partial<StoredProject> = {}): StoredProject {
  return {
    meta: { id, name: `Project ${id}`, updatedAt, sizeBytes: 1234 },
    state: utf8(`state of ${id}`),
    blobs: new Map([['ab'.repeat(32), pseudoRandomBytes(300, 3)]]),
    aux: new Map([['main.aux', utf8('\\relax\n')]]),
    prefetch: ['tex/latex/base/article.cls', 'fonts/tfm/public/cm/cmr10.tfm'],
    remote: null,
    ...overrides,
  };
}

function expectSameProject(actual: StoredProject | null, expected: StoredProject): void {
  expect(actual).not.toBeNull();
  if (!actual) return;
  expect(actual.meta).toEqual(expected.meta);
  expect(actual.state).toEqual(expected.state);
  expect(new Map(actual.blobs)).toEqual(new Map(expected.blobs));
  expect(new Map(actual.aux)).toEqual(new Map(expected.aux));
  expect([...actual.prefetch]).toEqual([...expected.prefetch]);
  expect(actual.remote).toEqual(expected.remote);
}

/**
 * Registers the ProjectStorePort contract. Every ProjectStorePort adapter must
 * pass it. `factory` is called once per test and must return an empty store
 * (for a persistent store, use a fresh database name per call). The M2 cases
 * (the `remote` link) are named in PROJECT_STORE_REMOTE_CASES;
 * `options.expectedFailures` marks those an adapter cannot pass yet.
 */
export function projectStoreContract(
  factory: () => ProjectStorePort | Promise<ProjectStorePort>,
  options?: ContractOptions,
): void {
  describe('ProjectStorePort contract', () => {
    const test = registrar(it, options, PROJECT_STORE_REMOTE_CASES);

    test(REMOTE_KEEPS, async () => {
      const store = await factory();
      const linked = project('p1', 1000, { remote: LINK });
      await store.save(linked);
      await store.save(project('p2', 2000));
      expectSameProject(await store.load('p1'), linked);
      expect((await store.load('p2'))?.remote).toBeNull();
      // The link is not part of the listing.
      expect(await store.list()).toEqual([project('p2', 2000).meta, linked.meta]);
    });

    test(REMOTE_CHANGES, async () => {
      const store = await factory();
      await store.save(project('p1', 1, { remote: LINK }));
      const moved: Remote = { remoteId: 'drive-file-1', revision: 'rev-9', syncedAt: 1_700_000_100_000, syncedFingerprint: 'e'.repeat(64) };
      await store.save(project('p1', 2, { remote: moved }));
      expect((await store.load('p1'))?.remote).toEqual(moved);
      await store.save(project('p1', 3, { remote: null }));
      expect((await store.load('p1'))?.remote).toBeNull();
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
      expect(await store.list()).toEqual([p.meta]);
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
        meta: { id: 'p1', name: 'Renamed', updatedAt: 2000, sizeBytes: 99 },
        state: utf8('new state'),
        blobs: new Map([['cd'.repeat(32), utf8('other blob')]]),
        aux: new Map(),
        prefetch: ['tex/latex/tools/array.sty'],
      });
      await store.save(updated);
      expect(await store.list()).toEqual([updated.meta]);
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
