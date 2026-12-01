import { describe, expect, it } from 'vitest';
import { parseBibEntries } from '@core/domain';
import {
  ReferenceAuthError,
  ReferenceBusyError,
  ReferenceNetworkError,
  ReferenceNotFoundError,
  type BibFormat,
  type ReferenceAccount,
  type ReferenceSourcePort,
  type ReferenceSourceRef,
} from '../reference-source-port';
import { registrar, type ContractOptions } from '../../../shared/testing/contracts/helpers';

/**
 * What referenceSourceContract needs to drive one adapter and the service
 * behind it (a simulator, or the in-memory fake's service). Where adapters
 * cannot be driven the same way, the harness hides the difference.
 *
 * The service holds: a user whose own library has items in a collection
 * (`refs.collection()`) that has a sub-collection (`refs.nested()`); two
 * groups the user reads (`libraries.engine`, `libraries.babbage`); a group
 * the user cannot read (`libraries.forbidden`); a group id that does not
 * exist (`libraries.missing`).
 */
export interface ReferenceSourceHarness {
  /** A source not yet connected, on a device that remembers nothing. */
  source: ReferenceSourcePort;
  /** Another source on the same service and device: a page reload, or another tab. */
  make(): ReferenceSourcePort;
  keys: {
    /** Reads the user's library and every group the user is in. */
    good: string;
    /** Not a key the service knows. */
    wrong: string;
    /** Reads the user's library, no group. */
    noGroupAccess: string;
    /** Reads the user's library and one of the two groups (`libraries.engine`). */
    someGroups: string;
    /** Reads every group but not the user's own library. */
    noLibraryAccess: string;
  };
  libraries: { user: string; engine: string; babbage: string; forbidden: string; missing: string };
  refs: {
    library(format?: BibFormat): ReferenceSourceRef;
    collection(format?: BibFormat): ReferenceSourceRef;
    nested(): ReferenceSourceRef;
    forbidden(): ReferenceSourceRef;
    missingGroup(): ReferenceSourceRef;
  };
  script: {
    /** Gives the user's library exactly `n` items (none in collections). */
    libraryWithItems(n: number): void;
    /** Adds an item to the user's library; its version goes up. */
    changeLibrary(): void;
    /** Deletes the collection of `refs.collection()`. */
    deleteCollection(): void;
    /** The service stops accepting `keys.good`. */
    revokeGoodKey(): void;
    /** The next request is answered "wait" for longer than the source will sit out. */
    busy(): void;
    /** The service cannot be reached while on. */
    down(on: boolean): void;
    /** Every request takes this long (real time). */
    slow(ms: number): void;
  };
  /** How many requests the service has received so far. */
  requests(): number;
}

const C = {
  connect: 'connect checks a good key with the service and keeps the account; onAccount hears it, and its unsubscribe works',
  wrongKey: 'connect refuses a wrong key with ReferenceAuthError and keeps nothing',
  access: 'connect reports what the key can read: no group, some groups, not the own library',
  noKey: 'nothing is requested before connect, and every call without a key rejects with ReferenceAuthError and sends nothing',
  restoreNone: 'restore with no remembered key resolves null and sends nothing',
  restore: 'restore brings a remembered key back on the same device with exactly one request',
  noRemember: 'connect without remember keeps nothing on the device, and removes a key remembered before',
  restoreRevoked: 'restore of a remembered key the service now refuses resolves null and forgets it',
  forget: 'forget removes the key from memory and from the device, tells listeners, and nothing is sent after',
  remembered: 'remembered says whether the device holds a key, also one a restore could not check, and sends nothing',
  forgetUnchecked: 'forget without an account removes a remembered key that a restore could not check',
  libraries: "libraries lists the user's own library first, then the readable groups by name",
  librariesAccess: 'libraries leaves out what the key cannot read',
  collections: 'collections lists every collection of a library, with its parent',
  exportLibrary: 'export of a whole library in BibTeX and in BibLaTeX: one text, entries counted, a version',
  exportCollection: 'export of one collection and of a sub-collection, in both formats',
  unchanged: 'export with ifNewerThan resolves null after one request when nothing changed, and the whole source at a new version when it did',
  auth: 'ReferenceAuthError for a library the key cannot read and for a key the service stopped accepting',
  notFound: 'ReferenceNotFoundError for a group that does not exist and a collection that was deleted',
  network: 'ReferenceNetworkError when the service cannot be reached, for connect, libraries, collections and export',
  busy: 'ReferenceBusyError, with the wait asked for, when the service asks for a longer wait than the source will sit out',
  cancel: 'a cancelled export rejects with the signal reason, and nothing more is sent; an aborted signal sends nothing',
  progress: 'export reports progress in entries: never going back, ending at the number exported',
} as const;

/** The case names of referenceSourceContract, for `expectedFailures`. */
export const REFERENCE_SOURCE_CASES: readonly string[] = Object.values(C);

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Registers the ReferenceSourcePort contract. `factory` gives a fresh harness
 * (a fresh service and device) for each test. Real timers throughout.
 */
export function referenceSourceContract(factory: () => ReferenceSourceHarness | Promise<ReferenceSourceHarness>, options?: ContractOptions): void {
  describe('ReferenceSourcePort contract', () => {
    const test = registrar(it, options, REFERENCE_SOURCE_CASES);

    test(C.connect, async () => {
      const h = await factory();
      expect(h.source.provider).toBe('zotero');
      expect(h.source.account()).toBeNull();
      const seen: (ReferenceAccount | null)[] = [];
      const off = h.source.onAccount((a) => seen.push(a));
      const account = await h.source.connect(h.keys.good, { remember: false });
      expect(account).toEqual({ userId: expect.any(String), name: expect.any(String), libraryAccess: true, groupAccess: 'all' });
      expect(account.name).not.toBe('');
      expect(h.source.account()).toEqual(account);
      expect(seen).toEqual([account]);
      expect(h.requests()).toBe(1);
      // A copy: changing it changes nothing.
      (h.source.account() as ReferenceAccount).name = 'changed';
      expect(h.source.account()).toEqual(account);
      off();
      await h.source.forget();
      expect(seen).toEqual([account]);
    });

    test(C.wrongKey, async () => {
      const h = await factory();
      const seen: unknown[] = [];
      h.source.onAccount((a) => seen.push(a));
      expect(await rejection(h.source.connect(h.keys.wrong, { remember: true }))).toBeInstanceOf(ReferenceAuthError);
      expect(h.source.account()).toBeNull();
      expect(seen).toEqual([]);
      const before = h.requests();
      expect(await h.make().restore()).toBeNull();
      expect(h.requests()).toBe(before);
    });

    test(C.access, async () => {
      const h = await factory();
      expect(await h.source.connect(h.keys.noGroupAccess, { remember: false })).toMatchObject({ libraryAccess: true, groupAccess: 'none' });
      expect(await h.source.connect(h.keys.someGroups, { remember: false })).toMatchObject({ libraryAccess: true, groupAccess: 'some' });
      expect(await h.source.connect(h.keys.noLibraryAccess, { remember: false })).toMatchObject({ libraryAccess: false, groupAccess: 'all' });
    });

    test(C.noKey, async () => {
      const h = await factory();
      expect(await rejection(h.source.libraries())).toBeInstanceOf(ReferenceAuthError);
      expect(await rejection(h.source.collections(h.libraries.user))).toBeInstanceOf(ReferenceAuthError);
      expect(await rejection(h.source.export(h.refs.library()))).toBeInstanceOf(ReferenceAuthError);
      expect(h.requests()).toBe(0);
    });

    test(C.restoreNone, async () => {
      const h = await factory();
      expect(await h.source.restore()).toBeNull();
      expect(h.source.account()).toBeNull();
      expect(h.requests()).toBe(0);
    });

    test(C.restore, async () => {
      const h = await factory();
      const account = await h.source.connect(h.keys.good, { remember: true });
      const later = h.make();
      const seen: unknown[] = [];
      later.onAccount((a) => seen.push(a));
      const before = h.requests();
      expect(await later.restore()).toEqual(account);
      expect(later.account()).toEqual(account);
      expect(seen).toEqual([account]);
      expect(h.requests()).toBe(before + 1);
      // The restored key works.
      expect((await later.libraries())[0]?.id).toBe(h.libraries.user);
    });

    test(C.noRemember, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      expect(await h.make().restore()).toBeNull();
      await h.source.connect(h.keys.good, { remember: true });
      await h.source.connect(h.keys.good, { remember: false });
      const before = h.requests();
      expect(await h.make().restore()).toBeNull();
      expect(h.requests()).toBe(before);
    });

    test(C.restoreRevoked, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: true });
      h.script.revokeGoodKey();
      expect(await h.make().restore()).toBeNull();
      const before = h.requests();
      expect(await h.make().restore()).toBeNull();
      expect(h.requests()).toBe(before);
    });

    test(C.forget, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: true });
      const seen: unknown[] = [];
      h.source.onAccount((a) => seen.push(a));
      await h.source.forget();
      expect(h.source.account()).toBeNull();
      expect(seen).toEqual([null]);
      const before = h.requests();
      expect(await rejection(h.source.libraries())).toBeInstanceOf(ReferenceAuthError);
      expect(await rejection(h.source.export(h.refs.library()))).toBeInstanceOf(ReferenceAuthError);
      expect(await h.make().restore()).toBeNull();
      expect(h.requests()).toBe(before);
    });

    test(C.remembered, async () => {
      const h = await factory();
      expect(await h.source.remembered()).toBe(false);
      await h.source.connect(h.keys.good, { remember: false });
      expect(await h.source.remembered()).toBe(false);
      await h.source.connect(h.keys.good, { remember: true });
      expect(await h.source.remembered()).toBe(true);
      const later = h.make();
      h.script.down(true);
      expect(await rejection(later.restore())).toBeInstanceOf(ReferenceNetworkError);
      const before = h.requests();
      expect(await later.remembered()).toBe(true);
      await h.source.forget();
      expect(await later.remembered()).toBe(false);
      expect(h.requests()).toBe(before);
    });

    test(C.forgetUnchecked, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: true });
      h.script.down(true);
      const later = h.make();
      expect(await rejection(later.restore())).toBeInstanceOf(ReferenceNetworkError);
      expect(later.account()).toBeNull();
      await later.forget();
      h.script.down(false);
      const before = h.requests();
      expect(await h.make().restore()).toBeNull();
      expect(h.requests()).toBe(before);
    });

    test(C.libraries, async () => {
      const h = await factory();
      const account = await h.source.connect(h.keys.good, { remember: false });
      const libs = await h.source.libraries();
      expect(libs[0]).toEqual({ id: h.libraries.user, kind: 'user', name: account.name });
      const groups = libs.slice(1);
      expect(groups.every((l) => l.kind === 'group')).toBe(true);
      expect(groups.map((l) => l.id).sort()).toEqual([h.libraries.engine, h.libraries.babbage].sort());
      const names = groups.map((l) => l.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
      expect(names.every((n) => n !== '')).toBe(true);
    });

    test(C.librariesAccess, async () => {
      const h = await factory();
      await h.source.connect(h.keys.noGroupAccess, { remember: false });
      expect((await h.source.libraries()).map((l) => l.id)).toEqual([h.libraries.user]);
      await h.source.connect(h.keys.someGroups, { remember: false });
      expect((await h.source.libraries()).map((l) => l.id)).toEqual([h.libraries.user, h.libraries.engine]);
      await h.source.connect(h.keys.noLibraryAccess, { remember: false });
      expect((await h.source.libraries()).map((l) => l.kind)).toEqual(['group', 'group']);
    });

    test(C.collections, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      const list = await h.source.collections(h.libraries.user);
      const top = list.find((c) => c.id === h.refs.collection().collectionId);
      const nested = list.find((c) => c.id === h.refs.nested().collectionId);
      expect(top).toMatchObject({ parentId: null });
      expect(top?.name).not.toBe('');
      expect(nested).toMatchObject({ parentId: top?.id });
      expect(list.every((c) => c.parentId === null || list.some((p) => p.id === c.parentId))).toBe(true);
      expect(Array.isArray(await h.source.collections(h.libraries.engine))).toBe(true);
    });

    test(C.exportLibrary, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      const bib = await h.source.export(h.refs.library('bibtex'));
      if (!bib) throw new Error('expected an export');
      expect(bib.entries).toBeGreaterThan(0);
      expect(parseBibEntries(bib.text)).toHaveLength(bib.entries);
      expect(bib.text).toMatch(/\byear = /);
      expect(bib.version).toMatch(/\S/);
      const blx = await h.source.export(h.refs.library('biblatex'));
      if (!blx) throw new Error('expected an export');
      expect(blx.entries).toBe(bib.entries);
      expect(parseBibEntries(blx.text)).toHaveLength(blx.entries);
      expect(blx.text).toMatch(/\bdate = /);
      expect(blx.version).toBe(bib.version);
      // The same keys in both.
      expect(parseBibEntries(blx.text).map((e) => e.key).sort()).toEqual(parseBibEntries(bib.text).map((e) => e.key).sort());
    });

    test(C.exportCollection, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      const all = await h.source.export(h.refs.library());
      const one = await h.source.export(h.refs.collection());
      const blx = await h.source.export(h.refs.collection('biblatex'));
      const nested = await h.source.export(h.refs.nested());
      if (!all || !one || !blx || !nested) throw new Error('expected exports');
      expect(one.entries).toBeGreaterThan(0);
      expect(one.entries).toBeLessThan(all.entries);
      expect(parseBibEntries(one.text)).toHaveLength(one.entries);
      expect(blx.entries).toBe(one.entries);
      expect(blx.text).toMatch(/\bdate = /);
      expect(nested.entries).toBeGreaterThan(0);
      const keys = new Set(parseBibEntries(all.text).map((e) => e.key));
      for (const e of parseBibEntries(one.text)) expect(keys.has(e.key)).toBe(true);
    });

    test(C.unchanged, async () => {
      const h = await factory();
      h.script.libraryWithItems(250);
      await h.source.connect(h.keys.good, { remember: false });
      const first = await h.source.export(h.refs.library());
      if (!first) throw new Error('expected an export');
      expect(first.entries).toBe(250);
      const before = h.requests();
      expect(await h.source.export(h.refs.library(), { ifNewerThan: first.version })).toBeNull();
      expect(h.requests()).toBe(before + 1);
      h.script.changeLibrary();
      const second = await h.source.export(h.refs.library(), { ifNewerThan: first.version });
      if (!second) throw new Error('expected an export');
      expect(second.entries).toBe(251);
      expect(parseBibEntries(second.text)).toHaveLength(251);
      expect(second.version).not.toBe(first.version);
      expect(await h.source.export(h.refs.library(), { ifNewerThan: second.version })).toBeNull();
    });

    test(C.auth, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      expect(await rejection(h.source.export(h.refs.forbidden()))).toBeInstanceOf(ReferenceAuthError);
      expect(await rejection(h.source.collections(h.libraries.forbidden))).toBeInstanceOf(ReferenceAuthError);
      await h.source.connect(h.keys.noLibraryAccess, { remember: false });
      expect(await rejection(h.source.export(h.refs.library()))).toBeInstanceOf(ReferenceAuthError);
      await h.source.connect(h.keys.good, { remember: false });
      h.script.revokeGoodKey();
      expect(await rejection(h.source.export(h.refs.library()))).toBeInstanceOf(ReferenceAuthError);
    });

    test(C.notFound, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      expect(await rejection(h.source.export(h.refs.missingGroup()))).toBeInstanceOf(ReferenceNotFoundError);
      expect(await rejection(h.source.collections(h.libraries.missing))).toBeInstanceOf(ReferenceNotFoundError);
      h.script.deleteCollection();
      expect(await rejection(h.source.export(h.refs.collection()))).toBeInstanceOf(ReferenceNotFoundError);
      // The rest of the library is still there.
      expect(await h.source.export(h.refs.library())).not.toBeNull();
    });

    test(C.network, async () => {
      const h = await factory();
      h.script.down(true);
      expect(await rejection(h.source.connect(h.keys.good, { remember: false }))).toBeInstanceOf(ReferenceNetworkError);
      expect(h.source.account()).toBeNull();
      h.script.down(false);
      await h.source.connect(h.keys.good, { remember: false });
      h.script.down(true);
      expect(await rejection(h.source.libraries())).toBeInstanceOf(ReferenceNetworkError);
      expect(await rejection(h.source.collections(h.libraries.user))).toBeInstanceOf(ReferenceNetworkError);
      expect(await rejection(h.source.export(h.refs.library()))).toBeInstanceOf(ReferenceNetworkError);
      // The key is kept: back up, it works.
      h.script.down(false);
      expect(h.source.account()).not.toBeNull();
      expect(await h.source.export(h.refs.library())).not.toBeNull();
    });

    test(C.busy, async () => {
      const h = await factory();
      await h.source.connect(h.keys.good, { remember: false });
      h.script.busy();
      const error = await rejection(h.source.export(h.refs.library()));
      expect(error).toBeInstanceOf(ReferenceBusyError);
      expect((error as ReferenceBusyError).retryAfterMs).toBeGreaterThan(0);
    });

    test(C.cancel, async () => {
      const h = await factory();
      h.script.libraryWithItems(900);
      await h.source.connect(h.keys.good, { remember: false });
      const already = new AbortController();
      already.abort(new Error('already'));
      const before = h.requests();
      expect(await rejection(h.source.export(h.refs.library(), { signal: already.signal }))).toMatchObject({ message: 'already' });
      expect(h.requests()).toBe(before);
      h.script.slow(30);
      const ac = new AbortController();
      const reason = new Error('user cancelled');
      const p = rejection(h.source.export(h.refs.library(), { signal: ac.signal }));
      await wait(45);
      ac.abort(reason);
      expect(await p).toBe(reason);
      const count = h.requests();
      await wait(150);
      expect(h.requests()).toBe(count);
      expect(count).toBeLessThan(before + 9);
    });

    test(C.progress, async () => {
      const h = await factory();
      h.script.libraryWithItems(450);
      await h.source.connect(h.keys.good, { remember: false });
      const progress: [number, number | null][] = [];
      const result = await h.source.export(h.refs.library(), { onProgress: (done, total) => progress.push([done, total]) });
      expect(result?.entries).toBe(450);
      expect(progress.length).toBeGreaterThan(2);
      const dones = progress.map(([d]) => d);
      expect(dones).toEqual([...dones].sort((a, b) => a - b));
      expect(progress.at(-1)?.[0]).toBe(450);
      expect(progress.every(([d, t]) => t === null || (t === 450 && d <= t))).toBe(true);
    });
  });
}
