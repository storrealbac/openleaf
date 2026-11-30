import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReferenceAuthError, ReferenceBusyError, ReferenceNetworkError, ReferenceNotFoundError, type ReferenceAccount } from '@core/application';
import { createZoteroSource } from '../src/index';
import { SIM_FIXTURE, ZoteroSimulator, seedFixture } from '../testing/simulator';
import { dumpDatabase } from './databases';
import { advance, countingFetch, createZoteroHarness } from './harness';

const ADA = SIM_FIXTURE.users.ada;

afterEach(() => {
  vi.useRealTimers();
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('connect', () => {
  it('checks the key with /keys/current, once, in the Zotero-API-Key header, and keeps the account', async () => {
    const h = createZoteroHarness();
    const seen: (ReferenceAccount | null)[] = [];
    h.source.onAccount((a) => seen.push(a));
    const account = await h.source.connect(h.keys.good, { remember: false });
    expect(account).toEqual({ userId: String(ADA.userId), name: ADA.displayName, libraryAccess: true, groupAccess: 'all' });
    expect(h.source.account()).toEqual(account);
    expect(seen).toEqual([account]);
    expect(h.requests().map((r) => [r.path, r.query, r.key])).toEqual([['/keys/current', '', h.keys.good]]);
    expect(h.source.provider).toBe('zotero');
  });

  it('reports what the key can read: some groups, no groups, no own library', async () => {
    const h = createZoteroHarness();
    expect((await h.source.connect(h.keys.someGroups, { remember: false })).groupAccess).toBe('some');
    expect(await h.source.connect(h.keys.noGroupAccess, { remember: false })).toMatchObject({ libraryAccess: true, groupAccess: 'none' });
    expect(await h.source.connect(h.keys.noLibraryAccess, { remember: false })).toMatchObject({ libraryAccess: false, groupAccess: 'all' });
  });

  it('refuses a wrong key with ReferenceAuthError and keeps nothing', async () => {
    const h = createZoteroHarness();
    await expect(h.source.connect(h.keys.wrong, { remember: true })).rejects.toBeInstanceOf(ReferenceAuthError);
    expect(h.source.account()).toBeNull();
    expect(await dumpDatabase(h.dbName)).toEqual([]);
  });

  it('refuses something that is not a Zotero key without sending it anywhere', async () => {
    const h = createZoteroHarness();
    for (const bad of ['', 'two words here 123456789', 'abc\ndef0123456789012345', 'ключ0123456789012345678', 'short']) {
      await expect(h.source.connect(bad, { remember: false })).rejects.toBeInstanceOf(ReferenceAuthError);
    }
    expect(h.requests()).toHaveLength(0);
  });

  it('takes a pasted key with spaces around it', async () => {
    const h = createZoteroHarness();
    await h.source.connect(`  ${h.keys.good}\n`, { remember: false });
    expect(h.requests()[0]?.key).toBe(h.keys.good);
  });

  it('sends nothing before connect, and refuses calls without a key with ReferenceAuthError and no request', async () => {
    const h = createZoteroHarness();
    await expect(h.source.libraries()).rejects.toBeInstanceOf(ReferenceAuthError);
    await expect(h.source.collections(h.libraries.user)).rejects.toBeInstanceOf(ReferenceAuthError);
    await expect(h.source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceAuthError);
    expect(h.requests()).toHaveLength(0);
  });

  it('maps a dropped connection to ReferenceNetworkError', async () => {
    const h = createZoteroHarness();
    h.script.drop();
    await expect(h.source.connect(h.keys.good, { remember: false })).rejects.toBeInstanceOf(ReferenceNetworkError);
    expect(h.source.account()).toBeNull();
  });

  it('a second connect replaces the first key', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: false });
    await h.source.connect(SIM_FIXTURE.keys.charles, { remember: false });
    expect(h.source.account()?.name).toBe(SIM_FIXTURE.users.charles.displayName);
    await h.source.libraries();
    expect(h.requests().at(-1)?.key).toBe(SIM_FIXTURE.keys.charles);
  });
});

describe('remember, restore and forget', () => {
  it('restore makes no request when no key is remembered', async () => {
    const h = createZoteroHarness();
    expect(await h.source.restore()).toBeNull();
    expect(h.requests()).toHaveLength(0);
  });

  it('a remembered key is restored on the next page load with exactly one request', async () => {
    const h = createZoteroHarness();
    const account = await h.source.connect(h.keys.good, { remember: true });
    const later = h.make();
    h.sim.requests.length = 0;
    expect(await later.restore()).toEqual(account);
    expect(later.account()).toEqual(account);
    expect(h.requests().map((r) => r.path)).toEqual(['/keys/current']);
  });

  it('without remember, nothing is kept on the device, and an earlier remembered key is removed', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: false });
    expect(await dumpDatabase(h.dbName)).toEqual([]);
    await h.source.connect(h.keys.good, { remember: true });
    expect(await dumpDatabase(h.dbName)).toEqual([{ key: h.keys.good }]);
    await h.source.connect(h.keys.good, { remember: false });
    expect(await dumpDatabase(h.dbName)).toEqual([]);
    expect(await h.make().restore()).toBeNull();
  });

  it('a remembered key the service now refuses is forgotten, and restore resolves null', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: true });
    h.script.revokeGoodKey();
    const later = h.make();
    expect(await later.restore()).toBeNull();
    expect(await dumpDatabase(h.dbName)).toEqual([]);
    h.sim.requests.length = 0;
    expect(await h.make().restore()).toBeNull();
    expect(h.requests()).toHaveLength(0);
  });

  it('restore keeps the remembered key when the network fails, and rejects with ReferenceNetworkError', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: true });
    h.script.down(true);
    await expect(h.make().restore()).rejects.toBeInstanceOf(ReferenceNetworkError);
    h.script.down(false);
    expect(await h.make().restore()).not.toBeNull();
  });

  it('forget removes the key from memory and the device, tells listeners, and nothing more is sent', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: true });
    const seen: (ReferenceAccount | null)[] = [];
    h.source.onAccount((a) => seen.push(a));
    await h.source.forget();
    expect(h.source.account()).toBeNull();
    expect(seen).toEqual([null]);
    expect(await dumpDatabase(h.dbName)).toEqual([]);
    const before = h.requests().length;
    await expect(h.source.libraries()).rejects.toBeInstanceOf(ReferenceAuthError);
    await expect(h.source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceAuthError);
    expect(await h.make().restore()).toBeNull();
    expect(h.requests()).toHaveLength(before);
  });

  it('forget aborts requests in flight: the export rejects with ReferenceAuthError and sends nothing after', async () => {
    const h = createZoteroHarness({ userItems: 900 });
    await h.connected();
    h.script.slow(30);
    const exporting = rejection(h.source.export(h.refs.library()));
    await new Promise((r) => setTimeout(r, 45));
    await h.source.forget();
    const count = h.requests().length;
    expect(await exporting).toBeInstanceOf(ReferenceAuthError);
    await new Promise((r) => setTimeout(r, 120));
    expect(h.requests().length).toBe(count);
  });

  it('forget during connect wins: the key is neither kept nor stored', async () => {
    const h = createZoteroHarness();
    h.script.slow(20);
    const connecting = rejection(h.source.connect(h.keys.good, { remember: true }));
    await h.source.forget();
    expect(await connecting).toBeInstanceOf(ReferenceAuthError);
    expect(h.source.account()).toBeNull();
    await new Promise((r) => setTimeout(r, 40));
    expect(await dumpDatabase(h.dbName)).toEqual([]);
  });

  it('forget in one tab removes the key from another tab of the same device', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: true });
    const other = h.make();
    await other.restore();
    const seen: (ReferenceAccount | null)[] = [];
    other.onAccount((a) => seen.push(a));
    await h.source.forget();
    await vi.waitFor(() => expect(other.account()).toBeNull());
    expect(seen).toEqual([null]);
    const before = h.requests().length;
    await expect(other.libraries()).rejects.toBeInstanceOf(ReferenceAuthError);
    expect(h.requests()).toHaveLength(before);
  });

  it('onAccount returns an unsubscribe', async () => {
    const h = createZoteroHarness();
    const seen: unknown[] = [];
    const off = h.source.onAccount((a) => seen.push(a));
    off();
    await h.connected();
    expect(seen).toEqual([]);
  });
});

describe('libraries and collections', () => {
  it('lists the user library first, then groups by name, with opaque ids', async () => {
    const h = createZoteroHarness();
    await h.connected();
    expect(await h.source.libraries()).toEqual([
      { id: h.libraries.user, kind: 'user', name: ADA.displayName },
      { id: h.libraries.engine, kind: 'group', name: SIM_FIXTURE.groups.engine.name },
      { id: h.libraries.babbage, kind: 'group', name: SIM_FIXTURE.groups.babbage.name },
    ]);
  });

  it('leaves out the user library when the key cannot read it, and groups the key cannot read', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.noLibraryAccess, { remember: false });
    expect((await h.source.libraries()).map((l) => l.kind)).toEqual(['group', 'group']);
    await h.source.connect(h.keys.someGroups, { remember: false });
    expect((await h.source.libraries()).map((l) => l.id)).toEqual([h.libraries.user, h.libraries.engine]);
  });

  it('follows the Link header through more than 100 groups and sorts them by name', async () => {
    const h = createZoteroHarness();
    for (let i = 0; i < 130; i++) h.sim.addGroup(5000 + i, { name: `Group ${String(129 - i).padStart(3, '0')}`, owner: ADA.userId });
    await h.connected();
    const libs = await h.source.libraries();
    expect(libs).toHaveLength(133);
    const names = libs.slice(1).map((l) => l.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(h.requests().filter((r) => r.path.endsWith('/groups')).map((r) => r.query)).toEqual(['limit=100', 'limit=100&start=100']);
  });

  it('passes names on as text, cut to 200 characters', async () => {
    const h = createZoteroHarness();
    h.sim.addGroup(7000, { name: `<img src=x onerror=alert(1)>${'x'.repeat(500)}`, owner: ADA.userId });
    await h.connected();
    const named = (await h.source.libraries()).find((l) => l.id === 'group:7000');
    expect(named?.name.startsWith('<img src=x onerror=alert(1)>')).toBe(true);
    expect(named?.name).toHaveLength(200);
  });

  it('lists nested collections with their parent', async () => {
    const h = createZoteroHarness();
    await h.connected();
    const list = await h.source.collections(h.libraries.user);
    expect(list).toEqual([
      { id: SIM_FIXTURE.collections.chapter2, name: 'Chapter 2', parentId: SIM_FIXTURE.collections.thesis },
      { id: SIM_FIXTURE.collections.reading, name: 'Reading list', parentId: null },
      { id: SIM_FIXTURE.collections.thesis, name: 'Thesis', parentId: null },
    ]);
    expect(await h.source.collections(h.libraries.engine)).toEqual([{ id: SIM_FIXTURE.collections.plans, name: 'Plans', parentId: null }]);
  });

  it('pages through more than 100 collections', async () => {
    const h = createZoteroHarness();
    for (let i = 0; i < 120; i++) h.sim.addCollection(`users/${ADA.userId}`, { name: `C${String(i).padStart(3, '0')}` });
    await h.connected();
    expect(await h.source.collections(h.libraries.user)).toHaveLength(123);
  });

  it('maps a group the key cannot read to ReferenceAuthError and one that does not exist to ReferenceNotFoundError', async () => {
    const h = createZoteroHarness();
    await h.connected();
    await expect(h.source.collections(h.libraries.forbidden)).rejects.toBeInstanceOf(ReferenceAuthError);
    await expect(h.source.collections(h.libraries.missing)).rejects.toBeInstanceOf(ReferenceNotFoundError);
  });

  it('refuses a library id it did not make with ReferenceNotFoundError and no request', async () => {
    const h = createZoteroHarness();
    await h.connected();
    const before = h.requests().length;
    for (const id of ['users/1001', 'group:12/../../keys', 'user:', 'group:-1', 'library:5', `user:${ADA.userId}?x=1`]) {
      await expect(h.source.collections(id)).rejects.toBeInstanceOf(ReferenceNotFoundError);
    }
    await expect(h.source.export({ libraryId: h.libraries.user, collectionId: '../items', format: 'bibtex' })).rejects.toBeInstanceOf(ReferenceNotFoundError);
    expect(h.requests()).toHaveLength(before);
  });
});

describe('export', () => {
  it('fetches a whole library as one BibTeX text, counted by Total-Results, at the library version', async () => {
    const h = createZoteroHarness({ userItems: 12 });
    await h.connected();
    const parent = h.sim.itemKeys(`users/${ADA.userId}`)[0] ?? '';
    h.sim.addItem(`users/${ADA.userId}`, { itemType: 'note', parentItem: parent });
    const result = await h.source.export(h.refs.library());
    expect(result?.entries).toBe(12);
    expect(result?.version).toBe(h.version());
    expect(result?.text.match(/^@/gm)).toHaveLength(12);
    const req = h.requests().at(-1);
    expect(req?.path).toBe(`/users/${ADA.userId}/items`);
    expect(new URLSearchParams(req?.query)).toEqual(new URLSearchParams({ format: 'bibtex', limit: '100', sort: 'dateAdded', direction: 'asc', itemType: '-attachment || note' }));
  });

  it('exports BibLaTeX when asked', async () => {
    const h = createZoteroHarness();
    await h.connected();
    const result = await h.source.export(h.refs.library('biblatex'));
    expect(result?.text).toContain('\tdate = {');
    expect(new URLSearchParams(h.requests().at(-1)?.query).get('format')).toBe('biblatex');
  });

  it('exports one collection', async () => {
    const h = createZoteroHarness();
    await h.connected();
    const result = await h.source.export(h.refs.collection());
    expect(result?.entries).toBe(h.sim.itemCount(`users/${ADA.userId}`, { collection: SIM_FIXTURE.collections.thesis }));
    expect(h.requests().at(-1)?.path).toBe(`/users/${ADA.userId}/collections/${SIM_FIXTURE.collections.thesis}/items`);
  });

  it('a deleted collection is ReferenceNotFoundError; a group without access ReferenceAuthError; a missing group ReferenceNotFoundError', async () => {
    const h = createZoteroHarness();
    await h.connected();
    h.script.deleteCollection();
    await expect(h.source.export(h.refs.collection())).rejects.toBeInstanceOf(ReferenceNotFoundError);
    await expect(h.source.export(h.refs.forbidden())).rejects.toBeInstanceOf(ReferenceAuthError);
    await expect(h.source.export(h.refs.missingGroup())).rejects.toBeInstanceOf(ReferenceNotFoundError);
    await h.source.connect(h.keys.noLibraryAccess, { remember: false });
    await expect(h.source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceAuthError);
  });

  it('a library of 2,500: pages of 100, at most 4 at once, joined in page order whatever order they arrive in', async () => {
    const h = createZoteroHarness({ userItems: 2500 });
    // Later pages answer sooner, so they arrive out of order.
    const shuffled: typeof fetch = async (input, init) => {
      const start = Number(new URL(String(input)).searchParams.get('start') ?? '0');
      await new Promise((r) => setTimeout(r, Math.max(0, 40 - start / 100)));
      return h.sim.fetch(input, init);
    };
    const counter = countingFetch(shuffled);
    const source = h.make({ fetch: counter.fetch });
    await source.connect(h.keys.good, { remember: false });
    const progress: [number, number | null][] = [];
    const result = await source.export(h.refs.library(), { onProgress: (d, t) => progress.push([d, t]) });
    expect(result?.entries).toBe(2500);
    const exportUrls = counter.urls.filter((u) => u.includes('/items'));
    expect(exportUrls).toHaveLength(25);
    expect(counter.max()).toBeLessThanOrEqual(4);
    expect(counter.max()).toBe(4);
    // The joined text is the pages in order: the same as fetching each page one by one.
    let expected = '';
    for (let start = 0; start < 2500; start += 100) {
      const q = new URLSearchParams({ format: 'bibtex', limit: '100', sort: 'dateAdded', direction: 'asc', itemType: '-attachment || note' });
      if (start > 0) q.set('start', String(start));
      const res = await h.sim.fetch(`${h.sim.origin}/users/${ADA.userId}/items?${q.toString()}`, { headers: { 'Zotero-API-Version': '3', 'Zotero-API-Key': h.keys.good } });
      expected += await res.text();
    }
    expect(result?.text).toBe(expected);
    expect(progress.at(-1)).toEqual([2500, 2500]);
    const dones = progress.map(([d]) => d);
    expect(dones).toEqual([...dones].sort((a, b) => a - b));
    expect(progress.every(([, t]) => t === null || t === 2500)).toBe(true);
  });

  it('with ifNewerThan and nothing changed: one request with If-Modified-Since-Version, then null', async () => {
    const h = createZoteroHarness({ userItems: 300 });
    await h.connected();
    const first = await h.source.export(h.refs.library());
    h.sim.requests.length = 0;
    expect(await h.source.export(h.refs.library(), { ifNewerThan: first?.version ?? '' })).toBeNull();
    expect(h.requests()).toHaveLength(1);
    expect(h.requests()[0]?.ifModifiedSinceVersion).toBe(first?.version);
  });

  it('with ifNewerThan and a change: the whole source again, at the new version', async () => {
    const h = createZoteroHarness({ userItems: 300 });
    await h.connected();
    const first = await h.source.export(h.refs.library());
    h.script.changeLibrary();
    const second = await h.source.export(h.refs.library(), { ifNewerThan: first?.version ?? '' });
    expect(second?.entries).toBe(301);
    expect(Number(second?.version)).toBeGreaterThan(Number(first?.version));
  });

  it('ignores an ifNewerThan that is not a version number (it comes from a shared document)', async () => {
    const h = createZoteroHarness();
    await h.connected();
    const result = await h.source.export(h.refs.library(), { ifNewerThan: '5\r\nX-Evil: 1' });
    expect(result).not.toBeNull();
    expect(h.requests().at(-1)?.ifModifiedSinceVersion).toBeNull();
  });

  it('starts again when the library changes between pages, and returns the source at one version', async () => {
    const h = createZoteroHarness({ userItems: 450 });
    await h.connected();
    h.script.changeDuringExport(1);
    const result = await h.source.export(h.refs.library());
    expect(result?.entries).toBe(451);
    expect(result?.version).toBe(h.version());
    expect(result?.text.match(/^@/gm)).toHaveLength(451);
  });

  it('if the library never settles, rejects with ReferenceBusyError after 3 attempts', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness({ userItems: 250 });
    await h.connected();
    for (let i = 0; i < 10; i++) h.script.changeDuringExport(1 + i);
    const p = rejection(h.source.export(h.refs.library()));
    await advance(10_000);
    const error = await p;
    expect(error).toBeInstanceOf(ReferenceBusyError);
    const firstPages = h.requests().filter((r) => r.path.endsWith('/items') && !r.query.includes('start='));
    expect(firstPages).toHaveLength(3);
  });

  it('obeys Backoff on a successful answer: the next request waits that long', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness({ userItems: 150 });
    await h.connected();
    h.script.backoff(5);
    let done = false;
    const p = h.source.export(h.refs.library()).then((r) => {
      done = true;
      return r;
    });
    await advance(4_900);
    expect(done).toBe(false);
    expect(h.requests().filter((r) => r.path.endsWith('/items'))).toHaveLength(1);
    h.script.backoff(null);
    await advance(200);
    expect((await p)?.entries).toBe(150);
  });

  it('obeys Retry-After on 429 and 503, and goes on', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness({ userItems: 150 });
    await h.connected();
    h.script.wait(429, 10);
    h.script.wait(503, 20);
    const p = h.source.export(h.refs.library());
    await advance(9_999);
    expect(h.requests().filter((r) => r.path.endsWith('/items'))).toHaveLength(1);
    await advance(20_001);
    expect((await p)?.entries).toBe(150);
  });

  it('waits up to maxWaitMs in total, then rejects with ReferenceBusyError carrying the time asked for', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness();
    await h.connected();
    h.script.wait(429, 61);
    const error = await rejection(h.source.export(h.refs.library()));
    expect(error).toBeInstanceOf(ReferenceBusyError);
    expect((error as ReferenceBusyError).retryAfterMs).toBe(61_000);
    // The service's wait holds for the next call too: right away, it is busy for about as long.
    const again = await rejection(h.source.export(h.refs.library()));
    expect(again).toBeInstanceOf(ReferenceBusyError);
    expect(h.requests().filter((r) => r.path.endsWith('/items'))).toHaveLength(1);
    await advance(61_000);
    // Two waits that each fit but not together.
    h.script.wait(503, 40, 2);
    const p = rejection(h.source.export(h.refs.library()));
    await advance(40_000);
    const second = await p;
    expect(second).toBeInstanceOf(ReferenceBusyError);
    expect((second as ReferenceBusyError).retryAfterMs).toBe(40_000);
  });

  it('takes maxWaitMs from the options', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness({ maxWaitMs: 5_000 });
    const source = h.make({ maxWaitMs: 5_000 });
    await source.connect(h.keys.good, { remember: false });
    h.script.wait(429, 6);
    await expect(source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceBusyError);
  });

  it('backs off exponentially on a 429 without Retry-After', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness();
    await h.connected();
    h.script.wait(429, null, 3);
    const p = h.source.export(h.refs.library());
    await advance(999);
    expect(h.requests().filter((r) => r.path.endsWith('/items'))).toHaveLength(1);
    await advance(1 + 2_000 + 4_000);
    expect((await p)?.entries).toBe(12);
    expect(h.requests().filter((r) => r.path.endsWith('/items'))).toHaveLength(4);
  });

  it('a cancelled export rejects with the signal reason and leaves nothing running', async () => {
    const h = createZoteroHarness({ userItems: 900 });
    await h.connected();
    h.script.slow(30);
    const ac = new AbortController();
    const reason = new Error('user cancelled');
    const p = h.source.export(h.refs.library(), { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 45));
    ac.abort(reason);
    expect(await rejection(p)).toBe(reason);
    const count = h.requests().length;
    await new Promise((r) => setTimeout(r, 150));
    expect(h.requests().length).toBe(count);
  });

  it('a signal aborted before the call sends nothing; an abort during a wait rejects at once', async () => {
    vi.useFakeTimers();
    const h = createZoteroHarness();
    await h.connected();
    const before = h.requests().length;
    const ac = new AbortController();
    ac.abort(new Error('already'));
    await expect(h.source.export(h.refs.library(), { signal: ac.signal })).rejects.toThrow('already');
    expect(h.requests()).toHaveLength(before);
    h.script.wait(429, 50);
    const ac2 = new AbortController();
    const p = rejection(h.source.export(h.refs.library(), { signal: ac2.signal }));
    await advance(1_000);
    ac2.abort(new Error('cancel during wait'));
    await advance(0);
    expect(await p).toMatchObject({ message: 'cancel during wait' });
  });

  it('a page that fails stops the others and rejects; no partial text', async () => {
    const h = createZoteroHarness({ userItems: 900 });
    const counting = countingFetch(async (input, init) => {
      if (String(input).includes('start=300')) throw new TypeError('Failed to fetch');
      return h.sim.fetch(input, init);
    });
    const source = h.make({ fetch: counting.fetch });
    await source.connect(h.keys.good, { remember: false });
    await expect(source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceNetworkError);
  });

  it('reports the page that failed, not the abort it caused in the pages still running', async () => {
    const h = createZoteroHarness({ userItems: 900 });
    const failing: typeof fetch = async (input, init) => {
      if (new URL(String(input)).searchParams.get('start') === '200') return new Response('Collection not found', { status: 404 });
      return h.sim.fetch(input, init);
    };
    const source = h.make({ fetch: failing });
    await source.connect(h.keys.good, { remember: false });
    h.script.slow(40);
    const error = await rejection(source.export(h.refs.library()));
    expect(error).toBeInstanceOf(ReferenceNotFoundError);
  });

  it('maps 500 to ReferenceNetworkError and an unexpected 400 to a plain Error', async () => {
    const h = createZoteroHarness();
    await h.connected();
    h.script.fail(500);
    await expect(h.source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceNetworkError);
    h.script.fail(400, 1, 'Invalid parameter');
    const e = await rejection(h.source.libraries());
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(ReferenceAuthError);
    expect((e as Error).message).toContain('400');
  });

  it('refuses a Link that leaves the base URL origin, and never sends the key there', async () => {
    const h = createZoteroHarness({ userItems: 250 });
    const sent: string[] = [];
    const evil: typeof fetch = async (input, init) => {
      sent.push(String(input));
      const res = await h.sim.fetch(input, init);
      const headers = new Headers(res.headers);
      const link = headers.get('Link');
      if (link) headers.set('Link', link.split(h.sim.origin).join('https://evil.example'));
      return new Response(res.body, { status: res.status, headers });
    };
    const source = h.make({ fetch: evil });
    await source.connect(h.keys.good, { remember: false });
    await expect(source.export(h.refs.library())).rejects.toBeInstanceOf(ReferenceNetworkError);
    await expect(source.collections(h.libraries.user)).resolves.toHaveLength(3); // one page: no next link
    expect(sent.every((u) => u.startsWith(h.sim.origin))).toBe(true);
  });

  it('without Total-Results, follows the Link header page by page', async () => {
    const h = createZoteroHarness({ userItems: 250 });
    const stripped: typeof fetch = async (input, init) => {
      const res = await h.sim.fetch(input, init);
      const headers = new Headers(res.headers);
      headers.delete('Total-Results');
      return new Response(res.status === 304 ? null : res.body, { status: res.status, headers });
    };
    const source = h.make({ fetch: stripped });
    await source.connect(h.keys.good, { remember: false });
    const progress: (number | null)[] = [];
    const result = await source.export(h.refs.library(), { onProgress: (_d, t) => progress.push(t) });
    expect(result?.entries).toBe(250);
    expect(result?.text.match(/^@/gm)).toHaveLength(250);
    expect(progress.every((t) => t === null)).toBe(true);
  });

  it('sends every request to the base URL only, with Zotero-API-Version 3 and never a key in the URL', async () => {
    const h = createZoteroHarness({ userItems: 250 });
    const seen: { url: string; headers: Headers; init: RequestInit | undefined }[] = [];
    const spy: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers), init });
      return h.sim.fetch(input, init);
    };
    const source = h.make({ fetch: spy });
    await source.connect(h.keys.good, { remember: false });
    await source.libraries();
    await source.collections(h.libraries.user);
    await source.export(h.refs.library());
    expect(seen.length).toBeGreaterThan(4);
    for (const s of seen) {
      expect(new URL(s.url).origin).toBe(h.sim.origin);
      expect(s.url).not.toContain(h.keys.good);
      expect(s.headers.get('Zotero-API-Version')).toBe('3');
      expect(s.headers.get('Zotero-API-Key')).toBe(h.keys.good);
      expect(s.init?.credentials).toBe('omit');
      expect(s.init?.redirect).toBe('error');
      expect(s.init?.cache).toBe('no-store');
    }
  });

  it('defaults to https://api.zotero.org', async () => {
    const urls: string[] = [];
    const sim = new ZoteroSimulator();
    seedFixture(sim);
    const source = createZoteroSource({
      databaseName: `refs-zotero-default-${crypto.randomUUID()}`,
      fetch: async (input, init) => {
        urls.push(String(input));
        return sim.fetch(String(input).replace('https://api.zotero.org', sim.origin), init);
      },
    });
    await source.connect(SIM_FIXTURE.keys.good, { remember: false });
    expect(urls).toEqual(['https://api.zotero.org/keys/current']);
  });
});
