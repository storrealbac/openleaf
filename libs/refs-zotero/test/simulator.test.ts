import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIM_EXPOSED_HEADERS, SIM_FIXTURE, ZoteroSimulator, seedFixture } from '../testing/simulator';

// The simulator's own rules, each against what Zotero documents or its dataserver does.
// Sources are listed at the top of testing/simulator.ts.

const K = SIM_FIXTURE.keys;
const ADA = SIM_FIXTURE.users.ada.userId;
const G = SIM_FIXTURE.groups;

function seeded(): ZoteroSimulator {
  const sim = new ZoteroSimulator();
  seedFixture(sim);
  return sim;
}

function get(sim: ZoteroSimulator, path: string, headers: Record<string, string> = {}, key: string | null = K.good): Promise<Response> {
  const h: Record<string, string> = { 'Zotero-API-Version': '3', ...headers };
  if (key !== null) h['Zotero-API-Key'] = key;
  return sim.fetch(`${sim.origin}${path}`, { headers: h });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ZoteroSimulator: keys', () => {
  it('answers /keys/current with the user, the key and its access', async () => {
    const sim = seeded();
    const res = await get(sim, '/keys/current');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      key: K.good,
      userID: ADA,
      username: 'ada',
      displayName: 'Ada Lovelace',
      access: { user: { library: true, files: false, notes: false, write: false }, groups: { all: { library: true, write: false } } },
    });
  });

  it('lists per-group access by group id, and leaves out what the key does not have', async () => {
    const sim = seeded();
    const some = (await (await get(sim, '/keys/current', {}, K.someGroups)).json()) as { access: Record<string, unknown> };
    expect(some.access).toEqual({ user: { library: true, files: false, notes: false, write: false }, groups: { [String(G.engine.id)]: { library: true, write: false } } });
    const none = (await (await get(sim, '/keys/current', {}, K.noGroups)).json()) as { access: Record<string, unknown> };
    expect(none.access).toEqual({ user: { library: true, files: false, notes: false, write: false } });
    const noLib = (await (await get(sim, '/keys/current', {}, K.groupsOnly)).json()) as { access: Record<string, unknown> };
    expect(noLib.access).toEqual({ groups: { all: { library: true, write: false } } });
  });

  it('answers 403 "Invalid key" to an unknown or revoked key, and 403 to no key at all', async () => {
    const sim = seeded();
    const wrong = await get(sim, '/keys/current', {}, K.wrong);
    expect(wrong.status).toBe(403);
    expect(await wrong.text()).toBe('Invalid key');
    sim.revokeKey(K.good);
    expect((await get(sim, '/keys/current')).status).toBe(403);
    expect((await get(sim, '/keys/current', {}, null)).status).toBe(403);
  });

  it('refuses a key in the URL and a key in an Authorization header (the adapter must use Zotero-API-Key)', async () => {
    const sim = seeded();
    const inUrl = await get(sim, `/keys/current?key=${K.good}`, {}, null);
    expect(inUrl.status).toBe(400);
    const bearer = await get(sim, '/keys/current', { Authorization: `Bearer ${K.good}` }, null);
    expect(bearer.status).toBe(400);
  });

  it('requires Zotero-API-Version: 3 on every request', async () => {
    const sim = seeded();
    const res = await sim.fetch(`${sim.origin}/keys/current`, { headers: { 'Zotero-API-Key': K.good } });
    expect(res.status).toBe(400);
    const v2 = await get(sim, '/keys/current', { 'Zotero-API-Version': '2' });
    expect(v2.status).toBe(400);
  });
});

describe('ZoteroSimulator: groups and collections', () => {
  it('lists the groups the key can read, as Zotero JSON, with Total-Results and no version header', async () => {
    const sim = seeded();
    const res = await get(sim, `/users/${ADA}/groups?limit=100`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Total-Results')).toBe('2');
    expect(res.headers.get('Last-Modified-Version')).toBeNull();
    const body = (await res.json()) as { id: number; data: { name: string; id: number } }[];
    expect(body.map((g) => g.data.name).sort()).toEqual([G.babbage.name, G.engine.name].sort());
    expect(body[0]).toHaveProperty('id');
    const some = (await (await get(sim, `/users/${ADA}/groups?limit=100`, {}, K.someGroups)).json()) as unknown[];
    expect(some).toHaveLength(1);
    const none = (await (await get(sim, `/users/${ADA}/groups?limit=100`, {}, K.noGroups)).json()) as unknown[];
    expect(none).toHaveLength(0);
  });

  it('lists collections with their parent, nested, and the library version', async () => {
    const sim = seeded();
    const res = await get(sim, `/users/${ADA}/collections?limit=100`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Last-Modified-Version')).toBe(String(sim.version(`users/${ADA}`)));
    const body = (await res.json()) as { key: string; data: { key: string; name: string; parentCollection: string | false } }[];
    const byName = new Map(body.map((c) => [c.data.name, c.data]));
    const chapter = byName.get('Chapter 2');
    expect(chapter?.parentCollection).toBe(byName.get('Thesis')?.key);
    expect(byName.get('Thesis')?.parentCollection).toBe(false);
  });

  it('answers 403 for a group the key cannot read, and 404 for a group that does not exist', async () => {
    const sim = seeded();
    const forbidden = await get(sim, `/groups/${G.lab.id}/items?format=bibtex&limit=100`);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.text()).toBe('Forbidden');
    expect((await get(sim, `/groups/${G.babbage.id}/items?format=bibtex&limit=100`, {}, K.someGroups)).status).toBe(403);
    expect((await get(sim, `/groups/999999/items?format=bibtex&limit=100`)).status).toBe(404);
    sim.removeGroup(G.engine.id);
    expect((await get(sim, `/groups/${G.engine.id}/collections?limit=100`)).status).toBe(404);
  });

  it('answers 403 for the user library when the key has no library access, and for another user', async () => {
    const sim = seeded();
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`, {}, K.groupsOnly)).status).toBe(403);
    expect((await get(sim, `/users/${SIM_FIXTURE.users.charles.userId}/items?format=bibtex&limit=100`)).status).toBe(403);
    expect((await get(sim, `/users/424242/items?format=bibtex&limit=100`)).status).toBe(404);
  });

  it('answers 404 "Collection not found" for a deleted collection and for a malformed key', async () => {
    const sim = seeded();
    const thesis = SIM_FIXTURE.collections.thesis;
    expect((await get(sim, `/users/${ADA}/collections/${thesis}/items?format=bibtex&limit=100`)).status).toBe(200);
    sim.deleteCollection(`users/${ADA}`, thesis);
    const gone = await get(sim, `/users/${ADA}/collections/${thesis}/items?format=bibtex&limit=100`);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toBe('Collection not found');
    expect((await get(sim, `/users/${ADA}/collections/bad!key/items?format=bibtex&limit=100`)).status).toBe(404);
  });
});

describe('ZoteroSimulator: export', () => {
  it('requires limit for an export format and refuses more than 100', async () => {
    const sim = seeded();
    expect((await get(sim, `/users/${ADA}/items?format=bibtex`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=101`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=0`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`)).status).toBe(200);
  });

  it('refuses unknown parameters, unknown formats and bad values', async () => {
    const sim = seeded();
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&foo=1`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=endnote&limit=100`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&sort=nonsense`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&direction=up`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&start=-1`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&itemType=spaceship`)).status).toBe(400);
    expect((await get(sim, `/users/${ADA}/collections?format=bibtex&limit=100`)).status).toBe(400);
    expect((await sim.fetch(`${sim.origin}/users/${ADA}/items?format=bibtex&limit=100`, { method: 'DELETE', headers: { 'Zotero-API-Version': '3', 'Zotero-API-Key': K.good } })).status).toBe(405);
  });

  it('pages with Total-Results, an absolute Link header and the library version on every page', async () => {
    const sim = new ZoteroSimulator();
    seedFixture(sim, { userItems: 250 });
    const lib = `users/${ADA}` as const;
    const first = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`);
    expect(first.headers.get('Content-Type')).toBe('application/x-bibtex');
    expect(first.headers.get('Total-Results')).toBe(String(sim.itemCount(lib)));
    expect(first.headers.get('Last-Modified-Version')).toBe(String(sim.version(lib)));
    const link = first.headers.get('Link') ?? '';
    expect(link).toContain(`<${sim.origin}/users/${ADA}/items?format=bibtex&limit=100&start=100>; rel="next"`);
    expect(link).toContain('rel="last"');
    expect(link).toContain('rel="alternate"');
    expect(link).not.toContain('rel="prev"');
    const last = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&start=200`);
    expect(last.headers.get('Link')).not.toContain('rel="next"');
    expect(last.headers.get('Link')).toContain('rel="prev"');
  });

  it('counts notes and attachments in Total-Results but exports only regular items; itemType=-attachment || note leaves them out', async () => {
    const sim = seeded();
    const lib = `users/${ADA}` as const;
    const parent = sim.addItem(lib, { title: 'Parent paper', creators: [{ lastName: 'Hopper' }], date: '1952' });
    sim.addItem(lib, { itemType: 'note', parentItem: parent });
    sim.addItem(lib, { itemType: 'attachment', parentItem: parent });
    const all = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`);
    const regular = sim.itemCount(lib, { regularOnly: true });
    expect(Number(all.headers.get('Total-Results'))).toBe(regular + 2);
    const text = await all.text();
    expect(text.match(/^@/gm)).toHaveLength(regular);
    const filtered = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&itemType=${encodeURIComponent('-attachment || note')}`);
    expect(Number(filtered.headers.get('Total-Results'))).toBe(regular);
  });

  it('exports BibTeX and BibLaTeX with a stored citation key, an Extra one, or a generated one with suffixes on collision', async () => {
    const sim = new ZoteroSimulator();
    seedFixture(sim, { userItems: 0 });
    const lib = `users/${ADA}` as const;
    sim.addItem(lib, { itemType: 'journalArticle', title: 'The climate of Mars', creators: [{ firstName: 'Jane', lastName: 'Smith' }], date: '2019-03-01', publicationTitle: 'Icarus' });
    sim.addItem(lib, { itemType: 'journalArticle', title: 'Climate models', creators: [{ firstName: 'Jane', lastName: 'Smith' }], date: '2019' });
    sim.addItem(lib, { itemType: 'book', title: 'Notes', creators: [{ lastName: 'Lovelace' }], date: '1843', citationKey: 'lovelace1843' });
    sim.addItem(lib, { itemType: 'book', title: 'Sketch', creators: [{ lastName: 'Menabrea' }], date: '1842', extra: 'Citation Key: menabrea-sketch\nother line' });
    const bib = await (await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&sort=dateAdded&direction=asc`)).text();
    expect(bib).toContain('@article{smith_climate_2019,');
    expect(bib).toContain('@article{smith_climate_2019-1,');
    expect(bib).toContain('@book{lovelace1843,');
    expect(bib).toContain('@book{menabrea-sketch,');
    expect(bib).toContain('\tjournal = {Icarus},');
    expect(bib).toContain('\tauthor = {Smith, Jane},');
    expect(bib).toContain('\tyear = {2019},');
    const biblatex = await (await get(sim, `/users/${ADA}/items?format=biblatex&limit=100&sort=dateAdded&direction=asc`)).text();
    expect(biblatex).toContain('\tjournaltitle = {Icarus},');
    expect(biblatex).toContain('\tdate = {2019-03-01},');
    // Deterministic: the same library gives the same text.
    expect(await (await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&sort=dateAdded&direction=asc`)).text()).toBe(bib);
  });

  it('escapes TeX specials in field values and passes untrusted text through as text', async () => {
    const sim = new ZoteroSimulator();
    seedFixture(sim, { userItems: 0 });
    sim.addItem(`users/${ADA}`, { title: '100% {of} $5 & #1_x\\y', creators: [{ lastName: 'Ünal' }], date: '2020', citationKey: 'k1' });
    const bib = await (await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`)).text();
    expect(bib).toContain('title = {100\\% \\{of\\} \\$5 \\& \\#1\\_x\\textbackslash{}y}');
    expect(bib).toContain('author = {Ünal}');
  });

  it('exports one collection: only its direct items, with Total-Results for that collection', async () => {
    const sim = seeded();
    const lib = `users/${ADA}` as const;
    const res = await get(sim, `/users/${ADA}/collections/${SIM_FIXTURE.collections.thesis}/items?format=bibtex&limit=100`);
    expect(Number(res.headers.get('Total-Results'))).toBe(sim.itemCount(lib, { collection: SIM_FIXTURE.collections.thesis }));
    expect(res.headers.get('Last-Modified-Version')).toBe(String(sim.version(lib)));
  });

  it('answers 304 to If-Modified-Since-Version when the library has not changed, 200 once it has', async () => {
    const sim = seeded();
    const lib = `users/${ADA}` as const;
    const v = String(sim.version(lib));
    const same = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`, { 'If-Modified-Since-Version': v });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe('');
    sim.addItem(lib, { title: 'New', creators: [{ lastName: 'New' }], date: '2026' });
    const changed = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`, { 'If-Modified-Since-Version': v });
    expect(changed.status).toBe(200);
    expect(Number(changed.headers.get('Last-Modified-Version'))).toBeGreaterThan(Number(v));
  });

  it('changing, deleting and adding items and collections raises the library version', () => {
    const sim = seeded();
    const lib = `users/${ADA}` as const;
    const v0 = sim.version(lib);
    const key = sim.addItem(lib, { title: 'A' });
    const v1 = sim.version(lib);
    sim.updateItem(lib, key, { title: 'B' });
    const v2 = sim.version(lib);
    sim.deleteItem(lib, key);
    const v3 = sim.version(lib);
    sim.renameCollection(lib, SIM_FIXTURE.collections.thesis, 'Dissertation');
    const v4 = sim.version(lib);
    expect([v1 > v0, v2 > v1, v3 > v2, v4 > v3]).toEqual([true, true, true, true]);
  });

  it('changeAfterPages changes the library after that many export pages, for tests of a change mid-fetch', async () => {
    const sim = new ZoteroSimulator();
    seedFixture(sim, { userItems: 250 });
    const lib = `users/${ADA}` as const;
    sim.changeAfterPages(lib, 1);
    const a = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`);
    const b = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100&start=100`);
    expect(a.headers.get('Last-Modified-Version')).not.toBe(b.headers.get('Last-Modified-Version'));
  });
});

describe('ZoteroSimulator: waits, failures and transport', () => {
  it('sends Backoff on successful answers while set', async () => {
    const sim = seeded();
    sim.setBackoff(5);
    expect((await get(sim, '/keys/current')).headers.get('Backoff')).toBe('5');
    sim.setBackoff(null);
    expect((await get(sim, '/keys/current')).headers.get('Backoff')).toBeNull();
  });

  it('answers 429 or 503 with Retry-After the next n times, then normally', async () => {
    const sim = seeded();
    sim.waitNext({ status: 429, retryAfterSeconds: 3, times: 2 });
    const a = await get(sim, '/keys/current');
    expect(a.status).toBe(429);
    expect(a.headers.get('Retry-After')).toBe('3');
    expect(await a.text()).toBe('Too many requests');
    expect((await get(sim, '/keys/current')).status).toBe(429);
    expect((await get(sim, '/keys/current')).status).toBe(200);
    sim.waitNext({ status: 503, retryAfterSeconds: null });
    const b = await get(sim, '/keys/current');
    expect(b.status).toBe(503);
    expect(b.headers.get('Retry-After')).toBeNull();
  });

  it('fails the next n requests with a given status, and drops connections', async () => {
    const sim = seeded();
    sim.failNext({ status: 500, times: 1 });
    expect((await get(sim, '/keys/current')).status).toBe(500);
    sim.dropNext(1);
    await expect(get(sim, '/keys/current')).rejects.toBeInstanceOf(TypeError);
    expect((await get(sim, '/keys/current')).status).toBe(200);
    sim.setDown(true);
    await expect(get(sim, '/keys/current')).rejects.toBeInstanceOf(TypeError);
    sim.setDown(false);
  });

  it('answers slowly when asked, on timers a test can fake, and honours an abort signal', async () => {
    vi.useFakeTimers();
    const sim = seeded();
    sim.setDelay(1000);
    let done = false;
    const p = get(sim, '/keys/current').then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await p).status).toBe(200);
    const ac = new AbortController();
    const q = sim.fetch(`${sim.origin}/keys/current`, { headers: { 'Zotero-API-Version': '3', 'Zotero-API-Key': K.good }, signal: ac.signal });
    ac.abort(new Error('stop'));
    await expect(q).rejects.toThrow('stop');
  });

  it('shows a page only the headers Zotero exposes to cross-origin scripts, and sends its CORS headers', async () => {
    const sim = seeded();
    const res = await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`);
    const names: string[] = [];
    res.headers.forEach((_v, k) => names.push(k));
    const safelisted = ['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma'];
    for (const n of names) expect([...safelisted, ...SIM_EXPOSED_HEADERS.map((h) => h.toLowerCase())]).toContain(n);
    const raw = sim.handle({ method: 'OPTIONS', url: `${sim.origin}/users/${ADA}/items`, headers: { origin: 'http://localhost:5200' }, body: new Uint8Array() });
    expect(raw.status).toBe(200);
    expect(raw.headers['Access-Control-Allow-Origin']).toBe('*');
    expect(raw.headers['Access-Control-Allow-Headers']).toContain('Zotero-API-Key');
    expect(raw.headers['Access-Control-Allow-Headers']).toContain('If-Modified-Since-Version');
    expect(raw.headers['Access-Control-Expose-Headers']).toContain('Total-Results');
    expect(raw.headers['Access-Control-Max-Age']).toBe('86400');
  });

  it('records each request: path, query, which key header was sent, status', async () => {
    const sim = seeded();
    await get(sim, `/users/${ADA}/items?format=bibtex&limit=100`);
    await get(sim, '/keys/current', {}, null);
    expect(sim.requests.map((r) => [r.path, r.query, r.key, r.status])).toEqual([
      [`/users/${ADA}/items`, 'format=bibtex&limit=100', K.good, 200],
      ['/keys/current', '', null, 403],
    ]);
  });

  it('generates n items deterministically, with stored and generated keys mixed', async () => {
    const a = new ZoteroSimulator();
    seedFixture(a, { userItems: 30 });
    const b = new ZoteroSimulator();
    seedFixture(b, { userItems: 30 });
    const ta = await (await get(a, `/users/${ADA}/items?format=bibtex&limit=100&sort=dateAdded&direction=asc`)).text();
    const tb = await (await get(b, `/users/${ADA}/items?format=bibtex&limit=100&sort=dateAdded&direction=asc`)).text();
    expect(ta).toBe(tb);
    expect(ta).toMatch(/@\w+\{gen\d+,/);
    expect(ta).toMatch(/@\w+\{[a-z]+_[a-z0-9]+_\d{4},/);
  });
});
