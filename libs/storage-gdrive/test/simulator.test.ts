import { beforeEach, describe, expect, it } from 'vitest';
import { DriveSimulator, type SimAccount } from '../testing/simulator';

// The simulator on its own, through raw HTTP as the adapter (or a buggy adapter) would send it.
// It must be as strict as Drive: a lenient simulator lets bugs through every other test.

const ADA: SimAccount = { email: 'ada@example.test', name: 'Ada Lovelace' };
const KIB256 = 256 * 1024;
const FIVE_MIB = 5 * 1024 * 1024;
const enc = new TextEncoder();
const utf8 = (s: string): Uint8Array<ArrayBuffer> => enc.encode(s) as Uint8Array<ArrayBuffer>;

let clock = 1_700_000_000_000;
let sim: DriveSimulator;
let token: string;

beforeEach(() => {
  clock = 1_700_000_000_000;
  sim = new DriveSimulator({ now: () => clock });
  token = sim.issueToken(ADA);
});

interface Call {
  headers?: Record<string, string>;
  body?: BodyInit;
  auth?: string | null;
}

function call(method: string, path: string, opts: Call = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  const auth = opts.auth === undefined ? `Bearer ${token}` : opts.auth;
  if (auth !== null) headers['Authorization'] = auth;
  return sim.fetch(`${sim.origin}${path}`, { method, headers, ...(opts.body !== undefined ? { body: opts.body } : {}) });
}

async function body(res: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await res.text()) as Record<string, unknown>;
}

async function reason(res: Response): Promise<string | undefined> {
  const b = await body(res);
  const error = b['error'] as { errors?: { reason?: string }[] } | undefined;
  return error?.errors?.[0]?.reason;
}

function multipart(metadata: unknown, media: Uint8Array<ArrayBuffer>, boundary = 'b0undary'): { headers: Record<string, string>; body: Blob } {
  return {
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      `--${boundary}\r\nContent-Type: application/vnd.texproj+zip\r\n\r\n`,
      media,
      `\r\n--${boundary}--`,
    ]),
  };
}

const FIELDS = 'id,name,mimeType,appProperties,trashed,modifiedTime,createdTime,size,headRevisionId,version';
const META = { name: 'P.texproj', mimeType: 'application/vnd.texproj+zip', appProperties: { kind: 'texproj', format: '1' } };

async function create(bytes = utf8('zip'), metadata: unknown = META): Promise<Record<string, unknown>> {
  const res = await call('POST', `/upload/drive/v3/files?uploadType=multipart&fields=${FIELDS}`, multipart(metadata, bytes));
  expect(res.status).toBe(200);
  return body(res);
}

describe('DriveSimulator: tokens', () => {
  it('answers 401 authError for a missing, malformed, unknown, expired or revoked token', async () => {
    const expiring = sim.issueToken(ADA, 1000);
    const revoked = sim.issueToken(ADA);
    sim.revokeToken(revoked);
    clock += 1000;
    for (const auth of [null, 'Basic abc', `Bearer`, 'Bearer nope', `Bearer ${expiring}`, `Bearer ${revoked}`]) {
      const res = await call('GET', '/drive/v3/files', { auth });
      expect(res.status, String(auth)).toBe(401);
      const b = await body(res);
      expect(b).toMatchObject({ error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError', domain: 'global', location: 'Authorization' }] } });
    }
    expect((await call('GET', '/drive/v3/files')).status).toBe(200);
  });

  it('accepts tokens matching acceptTokenPattern as the default account, and no others', async () => {
    const s = new DriveSimulator({ acceptTokenPattern: /^fake-token-\d+$/ });
    const get = (t: string) => s.fetch(`${s.origin}/drive/v3/about?fields=user(emailAddress)`, { headers: { Authorization: `Bearer ${t}` } });
    const ok = await get('fake-token-7');
    expect(ok.status).toBe(200);
    expect(await body(ok)).toEqual({ user: { emailAddress: 'ada@example.test' } });
    expect((await get('fake-token-x')).status).toBe(401);
    expect((await get('other')).status).toBe(401);
  });

  it('answers 401 to every token while rejectTokens is on', async () => {
    sim.rejectTokens(true);
    expect((await call('GET', '/drive/v3/files')).status).toBe(401);
    sim.rejectTokens(false);
    expect((await call('GET', '/drive/v3/files')).status).toBe(200);
  });
});

describe('DriveSimulator: about.get', () => {
  it('requires fields and answers the token\'s account', async () => {
    expect((await call('GET', '/drive/v3/about')).status).toBe(400);
    const res = await call('GET', '/drive/v3/about?fields=user(emailAddress,displayName)');
    expect(await body(res)).toEqual({ user: { emailAddress: ADA.email, displayName: ADA.name } });
    const grace = sim.issueToken({ email: 'grace@example.test', name: null });
    const g = await call('GET', '/drive/v3/about?fields=user(emailAddress,displayName)', { auth: `Bearer ${grace}` });
    expect(await body(g)).toEqual({ user: { emailAddress: 'grace@example.test' } });
  });
});

describe('DriveSimulator: multipart and media uploads', () => {
  it('creates a file; without fields the answer holds only kind, id, name and mimeType', async () => {
    const res = await call('POST', '/upload/drive/v3/files?uploadType=multipart', multipart(META, utf8('abc')));
    expect(res.status).toBe(200);
    const b = await body(res);
    expect(Object.keys(b).sort()).toEqual(['id', 'kind', 'mimeType', 'name']);
    expect(b).toMatchObject({ kind: 'drive#file', name: 'P.texproj', mimeType: 'application/vnd.texproj+zip' });
    const f = sim.file(b['id'] as string);
    expect(f?.bytes).toEqual(utf8('abc'));
    expect(f?.appProperties).toEqual({ kind: 'texproj', format: '1' });
  });

  it('answers the fields asked for, sizes and versions as strings, times in RFC 3339', async () => {
    const b = await create(utf8('abc'));
    expect(b).toEqual({
      id: expect.any(String),
      name: 'P.texproj',
      mimeType: 'application/vnd.texproj+zip',
      appProperties: { kind: 'texproj', format: '1' },
      trashed: false,
      modifiedTime: new Date(clock).toISOString(),
      createdTime: new Date(clock).toISOString(),
      size: '3',
      headRevisionId: expect.any(String),
      version: '1',
    });
  });

  it('refuses a malformed multipart body with 400 and creates nothing', async () => {
    const meta = JSON.stringify(META);
    const cases: [string, Record<string, string>, BodyInit][] = [
      ['not multipart', { 'Content-Type': 'application/octet-stream' }, 'x'],
      ['no boundary', { 'Content-Type': 'multipart/related' }, `--b\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--b\r\nContent-Type: x/y\r\n\r\nz\r\n--b--`],
      ['no closing boundary', { 'Content-Type': 'multipart/related; boundary=b' }, `--b\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--b\r\nContent-Type: x/y\r\n\r\nz`],
      ['metadata not JSON typed', { 'Content-Type': 'multipart/related; boundary=b' }, `--b\r\nContent-Type: text/plain\r\n\r\n${meta}\r\n--b\r\nContent-Type: x/y\r\n\r\nz\r\n--b--`],
      ['metadata not JSON', { 'Content-Type': 'multipart/related; boundary=b' }, `--b\r\nContent-Type: application/json\r\n\r\n{nope\r\n--b\r\nContent-Type: x/y\r\n\r\nz\r\n--b--`],
      ['one part', { 'Content-Type': 'multipart/related; boundary=b' }, `--b\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--b--`],
      ['three parts', { 'Content-Type': 'multipart/related; boundary=b' }, `--b\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--b\r\nContent-Type: x/y\r\n\r\nz\r\n--b\r\nContent-Type: x/y\r\n\r\nz\r\n--b--`],
      ['media part without Content-Type', { 'Content-Type': 'multipart/related; boundary=b' }, `--b\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--b\r\n\r\nz\r\n--b--`],
      ['does not start with the boundary', { 'Content-Type': 'multipart/related; boundary=b' }, `junk--b\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--b\r\nContent-Type: x/y\r\n\r\nz\r\n--b--`],
    ];
    for (const [what, headers, b] of cases) {
      const res = await call('POST', '/upload/drive/v3/files?uploadType=multipart', { headers, body: b });
      expect(res.status, what).toBe(400);
    }
    expect(sim.allFiles()).toEqual([]);
  });

  it('takes up to 5 MiB by multipart or media upload, and refuses more', async () => {
    expect((await call('POST', '/upload/drive/v3/files?uploadType=multipart', multipart(META, new Uint8Array(FIVE_MIB)))).status).toBe(200);
    expect((await call('POST', '/upload/drive/v3/files?uploadType=multipart', multipart(META, new Uint8Array(FIVE_MIB + 1)))).status).toBe(400);
    const id = sim.allFiles()[0]?.id as string;
    const media = (n: number) => call('PATCH', `/upload/drive/v3/files/${id}?uploadType=media`, { headers: { 'Content-Type': 'application/vnd.texproj+zip' }, body: new Uint8Array(n) });
    expect((await media(FIVE_MIB + 1)).status).toBe(400);
    expect((await media(FIVE_MIB)).status).toBe(200);
    expect(sim.allFiles()).toHaveLength(1);
  });

  it('requires a known uploadType on upload requests', async () => {
    const m = multipart(META, utf8('x'));
    expect((await call('POST', '/upload/drive/v3/files', m)).status).toBe(400);
    expect((await call('POST', '/upload/drive/v3/files?uploadType=chunky', m)).status).toBe(400);
    const id = (await create())['id'] as string;
    expect((await call('PATCH', `/upload/drive/v3/files/${id}`, { body: 'x' })).status).toBe(400);
  });
});

describe('DriveSimulator: content and metadata writes', () => {
  it('changes headRevisionId and raises version on every content write; the content is replaced exactly', async () => {
    const first = await create(utf8('one'));
    const id = first['id'] as string;
    const seen = new Set([first['headRevisionId']]);
    let version = Number(first['version']);
    for (const text of ['two', 'two', 'three']) {
      clock += 7;
      const res = await call('PATCH', `/upload/drive/v3/files/${id}?uploadType=media&fields=${FIELDS}`, { headers: { 'Content-Type': 'application/vnd.texproj+zip' }, body: utf8(text) });
      const b = await body(res);
      expect(seen.has(b['headRevisionId'])).toBe(false);
      seen.add(b['headRevisionId']);
      expect(Number(b['version'])).toBe(version + 1);
      version++;
      expect(b['modifiedTime']).toBe(new Date(clock).toISOString());
      expect(b['size']).toBe(String(text.length));
    }
    const media = await call('GET', `/drive/v3/files/${id}?alt=media`);
    expect(media.status).toBe(200);
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(utf8('three'));
  });

  it('renames through a metadata PATCH: same headRevisionId, version up, a JSON body required', async () => {
    const first = await create();
    const id = first['id'] as string;
    clock += 5;
    const res = await call('PATCH', `/drive/v3/files/${id}?fields=${FIELDS}`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Q.texproj' }) });
    const b = await body(res);
    expect(b['name']).toBe('Q.texproj');
    expect(b['headRevisionId']).toBe(first['headRevisionId']);
    expect(Number(b['version'])).toBe(Number(first['version']) + 1);
    expect(b['modifiedTime']).toBe(new Date(clock).toISOString());
    expect((await call('PATCH', `/drive/v3/files/${id}`, { body: JSON.stringify({ name: 'R' }) })).status).toBe(400);
  });

  it('refuses read-only fields with 403 fieldNotWritable and unknown ones with 400', async () => {
    const id = (await create())['id'] as string;
    const patch = (b: unknown) => call('PATCH', `/drive/v3/files/${id}`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const ro = await patch({ headRevisionId: 'mine' });
    expect(ro.status).toBe(403);
    expect(await reason(ro)).toBe('fieldNotWritable');
    expect((await patch({ colour: 'red' })).status).toBe(400);
    expect((await patch({ appProperties: { kind: 3 } })).status).toBe(400);
    expect((await patch({ appProperties: { k: 'v'.repeat(124) } })).status).toBe(400);
  });

  it('lets a reader read but answers 403 insufficientFilePermissions to its writes', async () => {
    const f = sim.seedFile({ name: 'S.texproj', bytes: utf8('s'), owner: 'bob@example.test' });
    sim.setRole(f.id, ADA.email, 'reader');
    sim.approve(f.id, ADA.email);
    expect((await call('GET', `/drive/v3/files/${f.id}?alt=media`)).status).toBe(200);
    const write = await call('PATCH', `/upload/drive/v3/files/${f.id}?uploadType=media`, { body: 'x' });
    expect(write.status).toBe(403);
    expect(await reason(write)).toBe('insufficientFilePermissions');
    const rename = await call('PATCH', `/drive/v3/files/${f.id}`, { headers: { 'Content-Type': 'application/json' }, body: '{"name":"T"}' });
    expect(rename.status).toBe(403);
    sim.setRole(f.id, ADA.email, 'writer');
    const trash = await call('PATCH', `/drive/v3/files/${f.id}`, { headers: { 'Content-Type': 'application/json' }, body: '{"trashed":true}' });
    expect(trash.status).toBe(403);
    expect(sim.file(f.id)?.bytes).toEqual(utf8('s'));
  });
});

describe('DriveSimulator: get, 404 and trash', () => {
  it('answers 404 notFound for an unknown, deleted or ungranted id, or one not shared with the account', async () => {
    const res = await call('GET', '/drive/v3/files/nope');
    expect(res.status).toBe(404);
    expect(await body(res)).toMatchObject({ error: { code: 404, message: 'File not found: nope.', errors: [{ reason: 'notFound', domain: 'global' }] } });
    const deleted = (await create())['id'] as string;
    sim.deleteBehind(deleted);
    const ungranted = sim.seedFile({ name: 'X', bytes: utf8('x'), appGranted: false }).id;
    const revoked = (await create())['id'] as string;
    sim.revokeAppGrant(revoked);
    const others = sim.seedFile({ name: 'B', bytes: utf8('b'), owner: 'bob@example.test' }).id;
    for (const id of [deleted, ungranted, revoked, others]) {
      expect((await call('GET', `/drive/v3/files/${id}`)).status).toBe(404);
      expect((await call('GET', `/drive/v3/files/${id}?alt=media`)).status).toBe(404);
      expect((await call('PATCH', `/upload/drive/v3/files/${id}?uploadType=media`, { body: 'x' })).status).toBe(404);
    }
  });

  it('keeps a trashed file readable by id with trashed: true, as Drive does, and lists it only without trashed = false', async () => {
    const id = (await create())['id'] as string;
    const t = await call('PATCH', `/drive/v3/files/${id}?fields=id,trashed`, { headers: { 'Content-Type': 'application/json' }, body: '{"trashed":true}' });
    expect(await body(t)).toEqual({ id, trashed: true });
    const got = await call('GET', `/drive/v3/files/${id}?fields=id,trashed`);
    expect(got.status).toBe(200);
    expect(await body(got)).toEqual({ id, trashed: true });
    const all = await body(await call('GET', '/drive/v3/files?fields=files(id)'));
    expect(all['files']).toEqual([{ id }]);
    const live = await body(await call('GET', `/drive/v3/files?fields=files(id)&q=${encodeURIComponent('trashed = false')}`));
    expect(live['files']).toEqual([]);
  });
});

describe('DriveSimulator: files.list', () => {
  async function seedProjects(): Promise<string[]> {
    const ids: string[] = [];
    for (const name of ['A.texproj', 'B.texproj', 'C.texproj']) {
      clock += 10;
      ids.push((await create(utf8(name), { ...META, name }))['id'] as string);
    }
    clock += 10;
    await create(utf8('o'), { name: 'Other.zip', mimeType: 'application/zip' });
    return ids;
  }

  it('filters by appProperties, mimeType, name and trashed, joined by and; orders by modifiedTime desc', async () => {
    const [a, b, c] = await seedProjects();
    const q = "appProperties has { key='kind' and value='texproj' } and mimeType = 'application/vnd.texproj+zip' and trashed = false";
    const res = await call('GET', `/drive/v3/files?${new URLSearchParams({ q, orderBy: 'modifiedTime desc', fields: 'files(id,name)' })}`);
    expect(res.status).toBe(200);
    const files = (await body(res))['files'] as { id: string }[];
    expect(files.map((f) => f.id)).toEqual([c, b, a]);
    const byName = await body(await call('GET', `/drive/v3/files?${new URLSearchParams({ q: "name = 'B.texproj'", fields: 'files(id)' })}`));
    expect(byName['files']).toEqual([{ id: b }]);
    const contains = await body(await call('GET', `/drive/v3/files?${new URLSearchParams({ q: "name contains 'texproj' and name != 'A.texproj'", orderBy: 'name', fields: 'files(id)' })}`));
    expect(contains['files']).toEqual([{ id: b }, { id: c }]);
  });

  it('answers the default list fields when none are asked for', async () => {
    await seedProjects();
    const b = await body(await call('GET', '/drive/v3/files'));
    expect(Object.keys(b).sort()).toEqual(['files', 'incompleteSearch', 'kind']);
    for (const f of b['files'] as Record<string, unknown>[]) expect(Object.keys(f).sort()).toEqual(['id', 'kind', 'mimeType', 'name']);
  });

  it('reads backslash escapes in query strings', async () => {
    const id = (await create(utf8('x'), { ...META, name: "Ada's \\ notes" }))['id'] as string;
    const b = await body(await call('GET', `/drive/v3/files?${new URLSearchParams({ q: "name = 'Ada\\'s \\\\ notes'", fields: 'files(id)' })}`));
    expect(b['files']).toEqual([{ id }]);
  });

  it('pages with pageSize and nextPageToken', async () => {
    const ids = await seedProjects();
    const seen: string[] = [];
    let pageToken: string | null = null;
    let pages = 0;
    do {
      const params = new URLSearchParams({ q: "appProperties has { key='kind' and value='texproj' }", orderBy: 'modifiedTime', pageSize: '2', fields: 'nextPageToken,files(id)' });
      if (pageToken) params.set('pageToken', pageToken);
      const b = await body(await call('GET', `/drive/v3/files?${params}`));
      seen.push(...(b['files'] as { id: string }[]).map((f) => f.id));
      pageToken = (b['nextPageToken'] as string | undefined) ?? null;
      pages++;
    } while (pageToken);
    expect(seen).toEqual(ids);
    expect(pages).toBe(2);
  });

  it('answers 400 to a query, fields, orderBy, pageSize or pageToken it does not understand, even on an empty Drive', async () => {
    const bad: Record<string, string>[] = [
      { q: "name = 'a' or name = 'b'" },
      { q: "(name = 'a')" },
      { q: "owner = 'a'" },
      { q: "name = 'unterminated" },
      { q: "appProperties has { key='kind' }" },
      { q: 'trashed = maybe' },
      { fields: 'files(id,bogus)' },
      { fields: 'files(id' },
      { fields: 'name(first)' },
      { orderBy: 'size desc' },
      { pageSize: '0' },
      { pageSize: '1001' },
      { pageToken: 'garbage' },
      { spaces: 'photos' },
    ];
    for (const params of bad) {
      const res = await call('GET', `/drive/v3/files?${new URLSearchParams(params)}`);
      expect(res.status, JSON.stringify(params)).toBe(400);
    }
    expect((await call('GET', '/drive/v3/files/x?fields=md5Checksum')).status).toBe(404);
    const id = (await create())['id'] as string;
    expect((await call('GET', `/drive/v3/files/${id}?fields=bogus`)).status).toBe(400);
  });
});

describe('DriveSimulator: resumable uploads', () => {
  async function start(path = '/upload/drive/v3/files', method = 'POST', headers: Record<string, string> = {}, metadata: unknown = META): Promise<string> {
    const res = await call(method, `${path}${path.includes('?') ? '&' : '?'}uploadType=resumable&fields=${FIELDS}`, {
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/vnd.texproj+zip', ...headers },
      body: metadata === null ? '' : JSON.stringify(metadata),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
    const location = res.headers.get('Location');
    expect(location).not.toBeNull();
    return location as string;
  }

  const put = (location: string, b: BodyInit | undefined, headers: Record<string, string> = {}) =>
    sim.fetch(location, { method: 'PUT', headers, ...(b !== undefined ? { body: b } : {}) });

  it('starts a session with an empty 200 and a Location on the same origin; the PUT creates the file', async () => {
    const location = await start();
    expect(new URL(location).origin).toBe(sim.origin);
    expect(new URL(location).searchParams.get('upload_id')).not.toBeNull();
    expect(sim.allFiles()).toEqual([]);
    const bytes = new Uint8Array(FIVE_MIB + 3).fill(7);
    const res = await put(location, bytes);
    expect(res.status).toBe(200);
    const b = await body(res);
    expect(b).toMatchObject({ name: 'P.texproj', size: String(bytes.length), appProperties: { kind: 'texproj', format: '1' }, version: '1' });
    expect(sim.file(b['id'] as string)?.bytes).toEqual(bytes);
  });

  it('takes chunks of 256 KiB multiples, answering 308 with Range until the last', async () => {
    const location = await start();
    const total = KIB256 * 2 + 10;
    const bytes = Uint8Array.from({ length: total }, (_, i) => i % 251);
    const first = await put(location, bytes.subarray(0, KIB256), { 'Content-Range': `bytes 0-${KIB256 - 1}/${total}` });
    expect(first.status).toBe(308);
    expect(first.headers.get('Range')).toBe(`bytes=0-${KIB256 - 1}`);
    expect(first.headers.get('Location')).toBeNull();
    // Not a multiple of 256 KiB and not the last chunk.
    expect((await put(location, bytes.subarray(KIB256, KIB256 + 100), { 'Content-Range': `bytes ${KIB256}-${KIB256 + 99}/${total}` })).status).toBe(400);
    // Starting anywhere but the next byte.
    expect((await put(location, bytes.subarray(0, KIB256), { 'Content-Range': `bytes 0-${KIB256 - 1}/${total}` })).status).toBe(400);
    // A body that does not match its Content-Range.
    expect((await put(location, bytes.subarray(KIB256, KIB256 + 5), { 'Content-Range': `bytes ${KIB256}-${total - 1}/${total}` })).status).toBe(400);
    const last = await put(location, bytes.subarray(KIB256), { 'Content-Range': `bytes ${KIB256}-${total - 1}/${total}` });
    expect(last.status).toBe(200);
    expect(sim.file((await body(last))['id'] as string)?.bytes).toEqual(bytes);
  });

  it('answers a status query (empty PUT, bytes */total): 308 before and during, 200 with the file after', async () => {
    const location = await start();
    const total = KIB256 + 1;
    const query = () => put(location, undefined, { 'Content-Range': `bytes */${total}` });
    const before = await query();
    expect(before.status).toBe(308);
    expect(before.headers.get('Range')).toBeNull();
    await put(location, new Uint8Array(KIB256), { 'Content-Range': `bytes 0-${KIB256 - 1}/${total}` });
    const during = await query();
    expect(during.status).toBe(308);
    expect(during.headers.get('Range')).toBe(`bytes=0-${KIB256 - 1}`);
    const done = await put(location, new Uint8Array(1), { 'Content-Range': `bytes ${KIB256}-${KIB256}/${total}` });
    expect(done.status).toBe(200);
    const after = await query();
    expect(after.status).toBe(200);
    expect((await body(after))['id']).toBe((await body(done))['id']);
    expect(sim.allFiles()).toHaveLength(1);
  });

  it('answers 404 for an unknown session, and for one older than a week', async () => {
    expect((await put(`${sim.origin}/upload/drive/v3/files?uploadType=resumable&upload_id=nope`, utf8('x'))).status).toBe(404);
    const location = await start();
    clock += 7 * 24 * 3_600_000 + 1;
    expect((await put(location, utf8('x'))).status).toBe(404);
  });

  it('refuses bytes that disagree with X-Upload-Content-Length, and a session PUT without Content-Range after a chunk', async () => {
    const location = await start('/upload/drive/v3/files', 'POST', { 'X-Upload-Content-Length': '10' });
    expect((await put(location, new Uint8Array(9))).status).toBe(400);
    const other = await start();
    await put(other, new Uint8Array(KIB256), { 'Content-Range': `bytes 0-${KIB256 - 1}/*` });
    expect((await put(other, new Uint8Array(3))).status).toBe(400);
    expect(sim.allFiles()).toEqual([]);
  });

  it('updates an existing file through a PATCH session: new headRevisionId, version up', async () => {
    const first = await create(utf8('one'));
    const id = first['id'] as string;
    expect((await call('PATCH', '/upload/drive/v3/files/nope?uploadType=resumable', { body: '' })).status).toBe(404);
    const location = await start(`/upload/drive/v3/files/${id}`, 'PATCH', {}, null);
    expect(sim.file(id)?.bytes).toEqual(utf8('one'));
    const res = await put(location, utf8('two'));
    const b = await body(res);
    expect(b['id']).toBe(id);
    expect(b['headRevisionId']).not.toBe(first['headRevisionId']);
    expect(b['version']).toBe('2');
    expect(sim.file(id)?.bytes).toEqual(utf8('two'));
  });

  it('interruptNextUpload stores only part of a PUT and answers 308 with how much it has', async () => {
    const location = await start();
    sim.interruptNextUpload(100);
    const res = await put(location, new Uint8Array(1000));
    expect(res.status).toBe(308);
    expect(res.headers.get('Range')).toBe('bytes=0-99');
    const rest = await put(location, new Uint8Array(900), { 'Content-Range': 'bytes 100-999/1000' });
    expect(rest.status).toBe(200);
  });
});

describe('DriveSimulator: quota, rate limits, failures', () => {
  it('answers 403 storageQuotaExceeded to content writes while the storage is full; reads still work', async () => {
    const id = (await create())['id'] as string;
    sim.setStorageFull(true);
    const multi = await call('POST', '/upload/drive/v3/files?uploadType=multipart', multipart(META, utf8('x')));
    expect(multi.status).toBe(403);
    expect(await body(multi)).toMatchObject({ error: { code: 403, message: "The user's Drive storage quota has been exceeded.", errors: [{ reason: 'storageQuotaExceeded' }] } });
    expect((await call('PATCH', `/upload/drive/v3/files/${id}?uploadType=media`, { body: 'x' })).status).toBe(403);
    const session = await call('POST', '/upload/drive/v3/files?uploadType=resumable', { headers: { 'X-Upload-Content-Length': '5' } });
    expect(session.status).toBe(403);
    expect((await call('GET', `/drive/v3/files/${id}?alt=media`)).status).toBe(200);
    expect(sim.allFiles()).toHaveLength(1);
  });

  it('counts storage against storageLimitBytes', async () => {
    const s = new DriveSimulator({ storageLimitBytes: 10 });
    const t = s.issueToken(ADA);
    const send = (n: number) =>
      s.fetch(`${s.origin}/upload/drive/v3/files?uploadType=multipart`, { method: 'POST', ...multipart(META, new Uint8Array(n)), headers: { ...multipart(META, new Uint8Array(0)).headers, Authorization: `Bearer ${t}` } });
    expect((await send(6)).status).toBe(200);
    expect((await send(5)).status).toBe(403);
    expect((await send(4)).status).toBe(200);
  });

  it('answers rate limits with Drive\'s bodies: 429 rateLimitExceeded and 403 userRateLimitExceeded, domain usageLimits', async () => {
    sim.rateLimitNext(1, '429');
    sim.rateLimitNext(1, '403-user');
    const a = await call('GET', '/drive/v3/files');
    expect(a.status).toBe(429);
    expect(await body(a)).toMatchObject({ error: { code: 429, errors: [{ reason: 'rateLimitExceeded', domain: 'usageLimits' }] } });
    const b = await call('GET', '/drive/v3/files');
    expect(b.status).toBe(403);
    expect(await reason(b)).toBe('userRateLimitExceeded');
    expect((await call('GET', '/drive/v3/files')).status).toBe(200);
  });

  it('applies failNext only to the kind of request it names', async () => {
    sim.failNext({ status: 503, reason: 'backendError', on: 'write' }, 1);
    expect((await call('GET', '/drive/v3/files')).status).toBe(200);
    expect((await call('POST', '/upload/drive/v3/files?uploadType=multipart', multipart(META, utf8('x')))).status).toBe(503);
    expect((await call('POST', '/upload/drive/v3/files?uploadType=multipart', multipart(META, utf8('x')))).status).toBe(200);
  });

  it('while down, fetch rejects as a network failure and nothing is recorded', async () => {
    sim.setDown(true);
    await expect(call('GET', '/drive/v3/files')).rejects.toBeInstanceOf(TypeError);
    expect(sim.requests).toEqual([]);
    sim.setDown(false);
    expect((await call('GET', '/drive/v3/files')).status).toBe(200);
  });

  it('records each request: method, path, uploadType, session, Content-Range, size, status', async () => {
    await create(utf8('abc'));
    expect(sim.requests).toEqual([
      expect.objectContaining({ method: 'POST', path: '/upload/drive/v3/files', uploadType: 'multipart', session: false, contentRange: null, authorized: true, status: 200 }),
    ]);
    expect(sim.requests[0]?.bodyBytes).toBeGreaterThan(3);
  });

  it('answers through handle() without fetch, as the HTTP server uses it, with Location on the request\'s origin', () => {
    const res = sim.handle({
      method: 'POST',
      url: 'http://localhost:5206/upload/drive/v3/files?uploadType=resumable',
      headers: { authorization: `Bearer ${token}` },
      body: new Uint8Array(0),
    });
    expect(res.status).toBe(200);
    expect(res.headers['location']).toMatch(/^http:\/\/localhost:5206\/upload\/drive\/v3\/files\?uploadType=resumable&upload_id=/);
  });

  it('files.generateIds gives unused ids of the Drive space; a create uses one once, then answers 409', async () => {
    const make = (id: string) => call('POST', '/upload/drive/v3/files?uploadType=multipart&fields=id', multipart({ ...META, id }, utf8('zip')));
    const answer = await body(await call('GET', '/drive/v3/files/generateIds?count=2'));
    expect(answer).toMatchObject({ kind: 'drive#generatedIds', space: 'drive' });
    const ids = answer['ids'] as string[];
    expect(new Set(ids).size).toBe(2);
    const id = ids[0] ?? '';
    const made = await make(id);
    expect(made.status).toBe(200);
    expect(await body(made)).toEqual({ id });
    expect((await make(id)).status).toBe(409);
    // In a resumable upload too, when the session starts.
    const session = await call('POST', '/upload/drive/v3/files?uploadType=resumable', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...META, id }) });
    expect(session.status).toBe(409);
    // An id Drive did not give, or gave to another account, is refused.
    expect((await make('my-own-id')).status).toBe(400);
    const other = sim.issueToken({ email: 'bob@example.test', name: 'Bob' });
    const theirs = (await body(await call('GET', '/drive/v3/files/generateIds?count=1', { auth: `Bearer ${other}` })))['ids'] as string[];
    expect((await make(theirs[0] ?? '')).status).toBe(400);
    expect(sim.allFiles()).toHaveLength(1);
    expect((await call('GET', '/drive/v3/files/generateIds?count=1001')).status).toBe(400);
    expect((await call('GET', '/drive/v3/files/generateIds?space=photos')).status).toBe(400);
  });

  it('reset() forgets files, tokens and failures', async () => {
    await create();
    sim.setStorageFull(true);
    sim.reset();
    expect(sim.allFiles()).toEqual([]);
    expect((await call('GET', '/drive/v3/files')).status).toBe(401);
  });
});
