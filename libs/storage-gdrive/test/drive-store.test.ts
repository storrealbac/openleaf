import { describe, expect, it } from 'vitest';
import {
  RemoteAuthError,
  RemoteNetworkError,
  RemoteNotFoundError,
  RemoteQuotaError,
  MAX_OWNER_NAME_LENGTH,
  ownerOf,
  type Account,
} from '@core/application';
import { FakeAuth, remoteProjectStoreContract } from '@core/application/testing';
import { DriveSimulator } from '../testing/simulator';
import { createDriveStore, createGoogleAuth, DRIVE_FILE_SCOPE, DRIVE_INSTALL_SCOPE, PROJECT_MIME_TYPE, SIMPLE_UPLOAD_MAX_BYTES, type DriveStoreOptions, type FetchLike } from '../src/index';
import { googleStandIn } from './google-stand-in';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const PROJECT_PROPS = { kind: 'texproj', format: '1' };

/** Deterministic bytes (xorshift32). */
function bytesOf(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Index of the first differing byte, or -1. Faster than toEqual on megabytes. */
function firstDifference(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return Math.min(a.length, b.length);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return -1;
}

function setup(opts: Partial<DriveStoreOptions> & { wrap?: (inner: FetchLike) => FetchLike } = {}) {
  const sim = new DriveSimulator();
  const auth = new FakeAuth({ signedIn: true, account: ADA });
  sim.addToken(auth.token() as string, ADA);
  const inner: FetchLike = (input, init) => sim.fetch(input, init);
  const { wrap, ...rest } = opts;
  const store = createDriveStore({ auth, baseUrl: sim.origin, fetch: wrap ? wrap(inner) : inner, retryDelaysMs: [1, 2, 4], random: () => 0, ...rest });
  return { sim, auth, store, token: auth.token() as string };
}

const contentWrites = (sim: DriveSimulator) => sim.requests.filter((r) => r.path.startsWith('/upload/'));

remoteProjectStoreContract(() => {
  const { sim, store } = setup();
  return {
    store,
    failWith(failure) {
      sim.rejectTokens(failure === 'auth');
      sim.setDown(failure === 'network');
      sim.setStorageFull(failure === 'quota');
    },
    writeBehind(remoteId, bytes) {
      sim.writeBehind(remoteId, bytes);
    },
    removeBehind(remoteId) {
      sim.deleteBehind(remoteId);
    },
    makeReadOnly(remoteId) {
      // Ownership moves to Grace, who makes Ada a reader. Ada's grant for the file stays.
      sim.setOwner(remoteId, 'grace@example.test');
      sim.setRole(remoteId, ADA.email, 'reader');
    },
    async shareFromOther(name, bytes, ownerName) {
      // Another account creates the file through the app, shares it with Ada as a writer, and Ada picks it.
      const other = { email: 'other-owner@example.test', name: ownerName };
      sim.addAccount(other);
      const { id } = sim.seedFile({ name, bytes, owner: other.email, mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS });
      sim.setRole(id, ADA.email, 'writer');
      sim.approve(id, ADA.email);
      return (await store.download(id)).meta;
    },
  };
});

describe('createDriveStore on the Drive simulator', () => {
  it('stores the project file as <name>.texproj, application/vnd.texproj+zip, appProperties kind and format', async () => {
    const { sim, store } = setup();
    const small = await store.create('Thesis.texproj', utf8('zip'));
    const large = await store.create('Atlas', bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 3));
    expect(large.name).toBe('Atlas.texproj');
    for (const id of [small.remoteId, large.remoteId]) {
      const f = sim.file(id);
      expect(f?.mimeType).toBe(PROJECT_MIME_TYPE);
      expect(f?.appProperties).toEqual(PROJECT_PROPS);
    }
    expect(sim.file(small.remoteId)?.name).toBe('Thesis.texproj');
    expect(sim.file(large.remoteId)?.name).toBe('Atlas.texproj');
    const renamed = await store.rename(small.remoteId, 'Dissertation');
    expect(renamed.name).toBe('Dissertation.texproj');
  });

  it('creates and updates a file of 5 MiB or less by multipart and media upload, a larger one resumable', async () => {
    const { sim, store } = setup();
    const atLimit = await store.create('A.texproj', bytesOf(SIMPLE_UPLOAD_MAX_BYTES, 1));
    expect(contentWrites(sim).map((r) => [r.method, r.uploadType])).toEqual([['POST', 'multipart']]);

    sim.requests.length = 0;
    const over = await store.create('B.texproj', bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 2));
    expect(contentWrites(sim).map((r) => [r.method, r.uploadType, r.session])).toEqual([
      ['POST', 'resumable', false],
      ['PUT', 'resumable', true],
    ]);
    expect(over.sizeBytes).toBe(SIMPLE_UPLOAD_MAX_BYTES + 1);

    sim.requests.length = 0;
    const small = await store.update(atLimit.remoteId, bytesOf(SIMPLE_UPLOAD_MAX_BYTES, 4), atLimit.revision);
    expect(small.saved).toBe(true);
    expect(contentWrites(sim).map((r) => [r.method, r.uploadType])).toEqual([['PATCH', 'media']]);

    sim.requests.length = 0;
    const big = await store.update(over.remoteId, bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 10, 5), over.revision);
    expect(big.saved).toBe(true);
    expect(contentWrites(sim).map((r) => [r.method, r.uploadType, r.session])).toEqual([
      ['PATCH', 'resumable', false],
      ['PUT', 'resumable', true],
    ]);
    expect(sim.allFiles()).toHaveLength(2);
  }, 30_000);

  it('round-trips a 12 MB file byte for byte, through create and update', async () => {
    const { store } = setup();
    const first = bytesOf(12_000_000, 12);
    const meta = await store.create('Big.texproj', first);
    expect(meta.sizeBytes).toBe(12_000_000);
    const got = await store.download(meta.remoteId);
    expect(firstDifference(got.bytes, first)).toBe(-1);
    expect(got.meta).toEqual(meta);

    const second = bytesOf(12_000_000, 13);
    const updated = await store.update(meta.remoteId, second, meta.revision);
    expect(updated.saved).toBe(true);
    expect(updated.meta.revision).not.toBe(meta.revision);
    expect(firstDifference((await store.download(meta.remoteId)).bytes, second)).toBe(-1);
  }, 30_000);

  it('an update with a stale revision sends no content, small or large', async () => {
    const { sim, store } = setup();
    const small = await store.create('S.texproj', utf8('s'));
    const large = await store.create('L.texproj', bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 6));
    sim.writeBehind(small.remoteId, utf8('theirs'));
    sim.writeBehind(large.remoteId, utf8('theirs too'));
    const versions = [sim.file(small.remoteId)?.version, sim.file(large.remoteId)?.version];
    sim.requests.length = 0;

    const a = await store.update(small.remoteId, utf8('mine'), small.revision);
    const b = await store.update(large.remoteId, bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 7), large.revision);
    expect(a.saved).toBe(false);
    expect(b.saved).toBe(false);
    expect(a.meta.revision).toBe(sim.file(small.remoteId)?.headRevisionId);
    // No media PATCH, and no PUT of bytes to a session (the large one may have opened a session).
    expect(sim.requests.filter((r) => r.uploadType === 'media' || r.session)).toEqual([]);
    expect([sim.file(small.remoteId)?.version, sim.file(large.remoteId)?.version]).toEqual(versions);
    expect(sim.file(small.remoteId)?.bytes).toEqual(utf8('theirs'));
  }, 30_000);

  it('lists only project files, newest first, not trashed, nor files of other apps', async () => {
    const { sim, store } = setup();
    const mine = await store.create('Mine.texproj', utf8('m'));
    sim.seedFile({ name: 'Plain.zip', bytes: utf8('z'), mimeType: 'application/zip' });
    sim.seedFile({ name: 'Fake.texproj', bytes: utf8('f'), mimeType: PROJECT_MIME_TYPE });
    sim.seedFile({ name: 'Wrong kind.texproj', bytes: utf8('w'), mimeType: PROJECT_MIME_TYPE, appProperties: { kind: 'other', format: '1' } });
    sim.seedFile({ name: 'Other app.texproj', bytes: utf8('o'), mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS, appGranted: false });
    const trashed = sim.seedFile({ name: 'Trashed.texproj', bytes: utf8('t'), mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS });
    sim.trashBehind(trashed.id);
    const newer = sim.seedFile({ name: 'Newer format.texproj', bytes: utf8('n'), mimeType: PROJECT_MIME_TYPE, appProperties: { kind: 'texproj', format: '2' } });
    const list = await store.list();
    // A newer format is still listed: opening it is refused later with a specific error.
    expect(list.map((m) => m.name).sort()).toEqual(['Mine.texproj', 'Newer format.texproj']);
    expect(list.map((m) => m.remoteId)).toEqual(newer.modifiedTime > mine.modifiedAt ? [newer.id, mine.remoteId] : [mine.remoteId, newer.id]);
  });

  it('follows nextPageToken past 1,000 files', async () => {
    const { sim, store } = setup();
    for (let i = 0; i < 1001; i++) sim.seedFile({ name: `P${i}.texproj`, bytes: utf8(String(i)), mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS });
    const list = await store.list();
    expect(list).toHaveLength(1001);
    expect(new Set(list.map((m) => m.remoteId)).size).toBe(1001);
    expect(sim.requests.filter((r) => r.path === '/drive/v3/files')).toHaveLength(2);
  }, 30_000);

  it('sends nothing at all while auth has no token, and rejects with RemoteAuthError', async () => {
    const { sim, auth, store } = setup();
    const meta = await store.create('P.texproj', utf8('p'));
    auth.expire();
    sim.requests.length = 0;
    await expect(store.list()).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(store.download(meta.remoteId)).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(store.create('Q.texproj', utf8('q'))).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(store.update(meta.remoteId, utf8('x'), meta.revision)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(sim.requests).toEqual([]);
  });

  it('retries a rate-limit answer with growing waits, then succeeds', async () => {
    const { sim, store } = setup({ retryDelaysMs: [30, 60, 120] });
    sim.rateLimitNext(1, '429');
    sim.rateLimitNext(1, '403-user');
    expect(await store.list()).toEqual([]);
    const lists = sim.requests.filter((r) => r.path === '/drive/v3/files');
    expect(lists.map((r) => r.status)).toEqual([429, 403, 200]);
    const [a, b, c] = lists.map((r) => r.at) as [number, number, number];
    // Timers never fire early; allow 2 ms for clock rounding.
    expect(b - a).toBeGreaterThanOrEqual(28);
    expect(c - b).toBeGreaterThanOrEqual(58);
  });

  it('turns a rate limit that outlasts the retries into RemoteQuotaError', async () => {
    const { sim, store } = setup();
    sim.rateLimitNext(10, '403-project');
    await expect(store.list()).rejects.toBeInstanceOf(RemoteQuotaError);
    // The first try and three retries.
    expect(sim.requests.filter((r) => r.path === '/drive/v3/files')).toHaveLength(4);
  });

  it('re-checks the revision before retrying a rate-limited content write', async () => {
    let sim: DriveSimulator | null = null;
    let target = '';
    let interfered = false;
    const s = setup({
      wrap: (inner) => async (input, init) => {
        const res = await inner(input, init);
        // Another device writes while this store waits to retry.
        if (res.status === 429 && !interfered && sim) {
          interfered = true;
          sim.writeBehind(target, utf8('theirs'));
        }
        return res;
      },
    });
    sim = s.sim;
    const meta = await s.store.create('P.texproj', utf8('one'));
    target = meta.remoteId;
    s.sim.requests.length = 0;
    s.sim.failNext({ status: 429, reason: 'rateLimitExceeded', domain: 'usageLimits', on: 'write' });
    const result = await s.store.update(meta.remoteId, utf8('mine'), meta.revision);
    expect(result.saved).toBe(false);
    expect(s.sim.file(meta.remoteId)?.bytes).toEqual(utf8('theirs'));
    expect(s.sim.requests.map((r) => [r.method, r.status])).toEqual([
      ['GET', 200],
      ['PATCH', 429],
      ['GET', 200],
    ]);
  });

  it('answers RemoteQuotaError at once when the storage is full, with no retry', async () => {
    const { sim, store } = setup();
    const meta = await store.create('P.texproj', utf8('p'));
    sim.setStorageFull(true);
    sim.requests.length = 0;
    await expect(store.create('Q.texproj', utf8('q'))).rejects.toBeInstanceOf(RemoteQuotaError);
    await expect(store.update(meta.remoteId, utf8('x'), meta.revision)).rejects.toBeInstanceOf(RemoteQuotaError);
    await expect(store.create('R.texproj', bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 9))).rejects.toBeInstanceOf(RemoteQuotaError);
    expect(contentWrites(sim).map((r) => [r.method, r.uploadType])).toEqual([
      ['POST', 'multipart'],
      ['PATCH', 'media'],
      ['POST', 'resumable'],
    ]);
  });

  it('retries server errors on reads, but never repeats a create', async () => {
    const { sim, store } = setup();
    sim.failNext({ status: 503, reason: 'backendError', on: 'read' }, 2);
    expect(await store.list()).toEqual([]);
    sim.failNext({ status: 500, reason: 'backendError', on: 'write' });
    await expect(store.create('P.texproj', utf8('p'))).rejects.toBeInstanceOf(RemoteNetworkError);
    expect(contentWrites(sim)).toHaveLength(1);
    expect(sim.allFiles()).toEqual([]);
  });

  describe('a create with an id taken before it (files.generateIds)', () => {
    /** The answer of the next matching request is lost on the wire: Drive has done the work. */
    function losing(matches: (method: string, url: string) => boolean) {
      let armed = true;
      const wrap = (inner: FetchLike): FetchLike => async (input, init) => {
        const answer = await inner(input, init);
        if (!armed || !matches(init?.method ?? 'GET', input)) return answer;
        armed = false;
        throw new TypeError('Failed to fetch');
      };
      return wrap;
    }

    it('asks Drive for one id of a file in the Drive space', async () => {
      const urls: string[] = [];
      const { store } = setup({
        wrap: (inner) => (input, init) => {
          urls.push(`${init?.method} ${new URL(input).pathname}${new URL(input).search}`);
          return inner(input, init);
        },
      });
      expect(await store.newFileId?.()).toMatch(/./);
      expect(urls).toEqual(['GET /drive/v3/files/generateIds?count=1&space=drive&type=files&fields=ids']);
    });

    for (const [how, size, lost] of [
      ['multipart', 100, (method: string) => method === 'POST'],
      ['resumable, the last answer', SIMPLE_UPLOAD_MAX_BYTES + 1, (method: string) => method === 'PUT'],
    ] as const) {
      it(`whose answer is lost (${how}) is tried again with the same id: one file, the first content`, async () => {
        const { sim, store } = setup({ wrap: losing((method) => lost(method)) });
        const id = await store.newFileId?.();
        const first = bytesOf(size, 1);
        await expect(store.create('P.texproj', first, id)).rejects.toBeInstanceOf(RemoteNetworkError);
        const again = await store.create('P.texproj', bytesOf(size, 2), id);
        expect(again).toMatchObject({ remoteId: id, existed: true });
        expect(sim.allFiles()).toHaveLength(1);
        expect(firstDifference((await store.download(again.remoteId)).bytes, first)).toBe(-1);
        expect(again.revision).toBe(sim.file(again.remoteId)?.headRevisionId);
      });
    }

    it('is tried again by itself after a server error; without an id it still is not', async () => {
      const { sim, store } = setup();
      const id = await store.newFileId?.();
      sim.failNext({ status: 503, reason: 'backendError', on: 'write' });
      const meta = await store.create('P.texproj', utf8('p'), id);
      expect(meta.remoteId).toBe(id);
      expect(sim.allFiles()).toHaveLength(1);
      sim.failNext({ status: 503, reason: 'backendError', on: 'write' });
      await expect(store.create('Q.texproj', utf8('q'))).rejects.toBeInstanceOf(RemoteNetworkError);
    });

    for (const [how, size] of [
      ['multipart', 100],
      ['resumable', SIMPLE_UPLOAD_MAX_BYTES + 1],
    ] as const) {
      it(`with an id that Drive refuses as a bad request (${how}) is made without it: nothing was made before, and the save works`, async () => {
        const { sim, store } = setup();
        const bytes = bytesOf(size, 3);
        // The simulator, as Drive, refuses an id it did not give to this account.
        const meta = await store.create('P.texproj', bytes, 'not-a-usable-id');
        expect(meta.remoteId).not.toBe('not-a-usable-id');
        expect(meta.existed ?? false).toBe(false);
        expect(sim.requests.map((r) => r.status)).toContain(400);
        expect(sim.allFiles().map((f) => f.id)).toEqual([meta.remoteId]);
        expect(firstDifference((await store.download(meta.remoteId)).bytes, bytes)).toBe(-1);
      });
    }

    it('an answer without an id is an error, and no file is made', async () => {
      const { sim, store } = setup({
        wrap: (inner) => (input, init) => (input.includes('generateIds') ? Promise.resolve(new Response('{"kind":"drive#generatedIds"}', { status: 200 })) : inner(input, init)),
      });
      await expect(store.newFileId?.()).rejects.toThrow(/file id/);
      expect(sim.allFiles()).toEqual([]);
    });
  });

  it('resumes an upload that Drive stored only in part (308), from the byte after Range', async () => {
    const { sim, store } = setup();
    const bytes = bytesOf(6_000_000, 21);
    sim.interruptNextUpload(1_000_000);
    const meta = await store.create('P.texproj', bytes);
    const puts = sim.requests.filter((r) => r.session);
    expect(puts.map((r) => [r.status, r.contentRange])).toEqual([
      [308, null],
      [200, 'bytes 1000000-5999999/6000000'],
    ]);
    expect(firstDifference((await store.download(meta.remoteId)).bytes, bytes)).toBe(-1);
  });

  it('after a server error during the upload, asks the session where it got to and goes on', async () => {
    const { sim, store } = setup();
    const bytes = bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 100, 22);
    sim.failNext({ status: 503, reason: 'backendError', on: 'upload-session' });
    const meta = await store.create('P.texproj', bytes);
    const puts = sim.requests.filter((r) => r.session);
    expect(puts.map((r) => [r.status, r.contentRange, r.bodyBytes])).toEqual([
      [503, null, bytes.length],
      [308, `bytes */${bytes.length}`, 0],
      [200, null, bytes.length],
    ]);
    expect(firstDifference((await store.download(meta.remoteId)).bytes, bytes)).toBe(-1);
  });

  it('downloads again when the file changes between its metadata and its content', async () => {
    let sim: DriveSimulator | null = null;
    let target = '';
    let changed = false;
    const s = setup({
      wrap: (inner) => async (input, init) => {
        const res = await inner(input, init);
        if (!changed && sim && input.includes('alt=media')) {
          changed = true;
          sim.writeBehind(target, utf8('newer'));
        }
        return res;
      },
    });
    sim = s.sim;
    const meta = await s.store.create('P.texproj', utf8('older'));
    target = meta.remoteId;
    const got = await s.store.download(meta.remoteId);
    expect(got.bytes).toEqual(utf8('newer'));
    expect(got.meta.revision).toBe(s.sim.file(meta.remoteId)?.headRevisionId);
  });

  it('reads canEdit from capabilities.canEdit: a writer\'s file is editable, a commenter\'s is not', async () => {
    const { sim, store } = setup();
    const meta = { mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS };
    const asWriter = sim.seedFile({ name: 'W.texproj', bytes: utf8('w'), owner: 'bob@example.test', ...meta });
    const asCommenter = sim.seedFile({ name: 'C.texproj', bytes: utf8('c'), owner: 'bob@example.test', ...meta });
    sim.setRole(asWriter.id, ADA.email, 'writer');
    sim.setRole(asCommenter.id, ADA.email, 'commenter');
    sim.approve(asWriter.id, ADA.email);
    sim.approve(asCommenter.id, ADA.email);
    expect((await store.download(asWriter.id)).meta.canEdit).toBe(true);
    expect((await store.download(asCommenter.id)).meta.canEdit).toBe(false);
    const byId = new Map((await store.list()).map((m) => [m.remoteId, m.canEdit]));
    expect(byId).toEqual(new Map([[asWriter.id, true], [asCommenter.id, false]]));
  });

  it('treats an answer without capabilities as unreadable rather than guessing editable', async () => {
    const { store } = setup({
      wrap: (inner) => async (input, init) => {
        const res = await inner(input, init);
        if (!input.includes('/drive/v3/files/') || input.includes('alt=media') || res.status !== 200) return res;
        const body = JSON.parse(await res.text()) as Record<string, unknown>;
        delete body['capabilities'];
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const meta = await store.create('P.texproj', utf8('p'));
    await expect(store.download(meta.remoteId)).rejects.toThrow(/capabilities/);
  });

  it('answers RemoteNotFoundError for a file the app has no grant for, and for a reader writing', async () => {
    const { sim, store } = setup();
    const foreign = sim.seedFile({ name: 'X.texproj', bytes: utf8('x'), mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS, appGranted: false });
    await expect(store.download(foreign.id)).rejects.toBeInstanceOf(RemoteNotFoundError);
    const shared = sim.seedFile({ name: 'Shared.texproj', bytes: utf8('s'), mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS, owner: 'bob@example.test' });
    sim.setRole(shared.id, ADA.email, 'reader');
    // Under drive.file the shared file stays 404 to Ada's app until she approves it (Picker).
    await expect(store.download(shared.id)).rejects.toBeInstanceOf(RemoteNotFoundError);
    sim.approve(shared.id, ADA.email);
    const got = await store.download(shared.id);
    expect(got.bytes).toEqual(utf8('s'));
    await expect(store.update(shared.id, utf8('mine'), got.meta.revision)).rejects.toBeInstanceOf(RemoteNotFoundError);
    expect(sim.requests.at(-1)).toMatchObject({ method: 'PATCH', status: 403 });
    expect(sim.file(shared.id)?.bytes).toEqual(utf8('s'));
  });

  it('refuses an upload session on another origin and sends the token nowhere else', async () => {
    const elsewhere: string[] = [];
    const { store } = setup({
      wrap: (inner) => async (input, init) => {
        if (!input.startsWith('https://drive.simulator.test')) {
          elsewhere.push(input);
          return new Response(null, { status: 200 });
        }
        const res = await inner(input, init);
        if (!res.headers.has('Location')) return res;
        const headers = new Headers(res.headers);
        headers.set('Location', 'https://elsewhere.example/upload?upload_id=1');
        return new Response(null, { status: res.status, headers });
      },
    });
    await expect(store.create('P.texproj', bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 30))).rejects.toThrow(/another origin/);
    expect(elsewhere).toEqual([]);
  });

  it('never puts the token in a thrown error', async () => {
    const { sim, auth, store, token } = setup();
    const meta = await store.create('P.texproj', utf8('p'));
    const errors: unknown[] = [];
    const catchIt = (p: Promise<unknown>) => p.then(() => expect.fail('expected a rejection'), (e: unknown) => errors.push(e));

    sim.rejectTokens(true);
    await catchIt(store.list());
    sim.rejectTokens(false);
    sim.setDown(true);
    await catchIt(store.download(meta.remoteId));
    sim.setDown(false);
    sim.setStorageFull(true);
    await catchIt(store.update(meta.remoteId, utf8('x'), meta.revision));
    sim.setStorageFull(false);
    await catchIt(store.download('no-such-file'));
    // The first try and three retries, all rate-limited.
    sim.rateLimitNext(4);
    await catchIt(store.list());
    // A server that echoes the Authorization header back in its error message (again on every try).
    sim.failNext({ status: 500, reason: 'backendError', message: `upstream said: Authorization: Bearer ${token}` }, 4);
    await catchIt(store.list());
    sim.failNext({ status: 400, reason: 'badRequest', message: `bad token ${token}` });
    await catchIt(store.create('Q.texproj', utf8('q')));

    expect(errors).toHaveLength(7);
    const expected = [RemoteAuthError, RemoteNetworkError, RemoteQuotaError, RemoteNotFoundError, RemoteQuotaError, RemoteNetworkError, Error];
    expected.forEach((errorClass, i) => expect(errors[i]).toBeInstanceOf(errorClass));
    for (const e of errors) {
      const err = e as Error;
      for (const text of [String(err), err.message, err.stack ?? '', JSON.stringify(err), String(err.cause ?? '')]) {
        expect(text).not.toContain(token);
      }
    }
    expect(auth.token()).toBe(token);
  });
});

describe('createDriveStore: one operation, one account', () => {
  const BOB: Account = { email: 'bob@example.test', name: 'Bob Babbage' };
  const bearer = (init: RequestInit | undefined): string => (new Headers(init?.headers).get('Authorization') ?? '').replace('Bearer ', '');

  /** A store for Ada that runs `then` once, right after the answer to the first request `when` picks; with the tokens it sent. */
  function interrupted(when: (method: string, res: Response) => boolean, then: (h: { auth: FakeAuth; sim: DriveSimulator }) => void | Promise<void>) {
    const sent: string[] = [];
    let armed = false;
    const s = setup({
      wrap: (inner) => async (input, init) => {
        sent.push(bearer(init));
        const res = await inner(input, init);
        if (armed && when(init?.method ?? 'GET', res)) {
          armed = false;
          await then(s);
        }
        return res;
      },
    });
    return {
      ...s,
      sent,
      arm() {
        sent.length = 0;
        s.sim.requests.length = 0;
        armed = true;
      },
    };
  }

  /** Ada signs out and Bob signs in, in this page. */
  async function bobSignsIn({ auth, sim }: { auth: FakeAuth; sim: DriveSimulator }): Promise<void> {
    await auth.signOut();
    auth.grant(BOB);
    sim.addToken(auth.token() as string, BOB);
  }

  it('a save whose account signs out while its first answer is on the way writes nothing as the next account', async () => {
    const h = interrupted((method) => method === 'GET', bobSignsIn);
    const meta = await h.store.create('P.texproj', utf8('one'));
    // Bob may write this file too: only the account the save began with keeps his token off it.
    h.sim.setRole(meta.remoteId, BOB.email, 'writer');
    h.sim.approve(meta.remoteId, BOB.email);
    h.arm();
    await expect(h.store.update(meta.remoteId, utf8('two'), meta.revision)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.sent).toEqual([h.token]);
    expect(h.sim.file(meta.remoteId)?.bytes).toEqual(utf8('one'));
  });

  it('a rate-limited request is not tried again with the next account\'s token', async () => {
    const h = interrupted((_method, res) => res.status === 429, bobSignsIn);
    h.arm();
    h.sim.rateLimitNext(1, '429');
    await expect(h.store.list()).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.sent).toEqual([h.token]);
  });

  it('the rest of a resumable upload is not sent with the next account\'s token', async () => {
    const h = interrupted((_method, res) => res.status === 308, bobSignsIn);
    h.arm();
    h.sim.interruptNextUpload(1_000_000);
    await expect(h.store.create('P.texproj', bytesOf(6_000_000, 21))).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.sent).toEqual([h.token, h.token]);
    expect(h.sim.requests.map((r) => [r.method, r.status])).toEqual([
      ['POST', 200],
      ['PUT', 308],
    ]);
  });

  it('a download whose account signs out in the middle stops there, even when the same account signs in again', async () => {
    const h = interrupted(
      (method) => method === 'GET',
      async ({ auth, sim }) => {
        await auth.signOut();
        auth.grant(ADA);
        sim.addToken(auth.token() as string, ADA);
      },
    );
    const meta = await h.store.create('P.texproj', utf8('one'));
    h.arm();
    await expect(h.store.download(meta.remoteId)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.sent).toEqual([h.token]);
    // The operations of the new sign-in are its own.
    expect((await h.store.download(meta.remoteId)).bytes).toEqual(utf8('one'));
  });

  it('a new token of the same account, also after the sign-in expired, goes on with the operation', async () => {
    const h = interrupted(
      (method) => method === 'GET',
      ({ auth, sim }) => {
        auth.expire();
        auth.grant({ email: 'Ada@Example.test', name: ADA.name });
        sim.addToken(auth.token() as string, ADA);
      },
    );
    const meta = await h.store.create('P.texproj', utf8('one'));
    h.arm();
    expect((await h.store.update(meta.remoteId, utf8('two'), meta.revision)).saved).toBe(true);
    expect(h.sent).toEqual([h.token, h.auth.token()]);
    expect(h.auth.token()).not.toBe(h.token);
  });

  it('leaves no listener on the account once an operation has ended', async () => {
    const { auth, store } = setup();
    const meta = await store.create('P.texproj', utf8('one'));
    await store.download(meta.remoteId);
    await store.download('no-such-file').catch(() => {});
    expect(auth.listenerCount).toBe(0);
  });

  it('a save that runs while grantScope\'s window answers for another account ends with the token it began with', async () => {
    const sim = new DriveSimulator();
    const google = googleStandIn(sim);
    const auth = createGoogleAuth({ clientId: 'c.apps.googleusercontent.com', loadScript: google.loadScript, baseUrl: sim.origin, fetch: sim.fetch });
    await auth.signIn();
    const ada = auth.token() as string;
    const sent: string[] = [];
    const gate: { open: (() => void) | null } = { open: null };
    let hold = false;
    const store = createDriveStore({
      auth,
      baseUrl: sim.origin,
      fetch: async (input, init) => {
        sent.push(bearer(init));
        const res = await sim.fetch(input, init);
        // The first request of the save: its answer is held until the window has answered.
        if (hold) await new Promise<void>((resolve) => (gate.open = resolve));
        hold = false;
        return res;
      },
      retryDelaysMs: [1, 2, 4],
      random: () => 0,
    });
    const meta = await store.create('P.texproj', utf8('one'));
    sent.length = 0;
    hold = true;
    const save = store.update(meta.remoteId, utf8('two'), meta.revision).then(
      (r) => r.saved,
      (e: unknown) => e,
    );
    google.next({ kind: 'grant', account: BOB, lifetimeMs: 3_600_000, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    await auth.grantScope(DRIVE_INSTALL_SCOPE).catch(() => {});
    gate.open?.();
    expect(await save).toBe(true);
    expect(sent).toEqual([ada, ada]);
    expect(sim.file(meta.remoteId)?.bytes).toEqual(utf8('two'));
  });
});

describe('createDriveStore: the owner and the trash (M4g)', () => {
  const BOB = { email: 'bob@example.test', name: 'Bob Babbage' };

  /** A file `owner` created through the app and shared with Ada as `role`, picked by Ada. */
  function sharedWithAda(sim: DriveSimulator, role: 'writer' | 'reader', name = 'Bob.texproj', owner: { email: string; name: string | null } = BOB): string {
    sim.addAccount(owner);
    const { id } = sim.seedFile({ name, bytes: utf8('bob'), owner: owner.email, mimeType: PROJECT_MIME_TYPE, appProperties: PROJECT_PROPS });
    sim.setRole(id, ADA.email, role);
    sim.approve(id, ADA.email);
    return id;
  }

  it('asks every file call for owners(displayName,me) and ownedByMe, and never for an email address', async () => {
    const urls: string[] = [];
    const { sim, store } = setup({
      wrap: (inner) => (input, init) => {
        urls.push(input);
        return inner(input, init);
      },
    });
    const meta = await store.create('P.texproj', utf8('p'));
    await store.create('Big.texproj', bytesOf(SIMPLE_UPLOAD_MAX_BYTES + 1, 40));
    await store.list();
    await store.download(meta.remoteId);
    const next = await store.update(meta.remoteId, utf8('q'), meta.revision);
    expect(next.saved).toBe(true);
    await store.rename(meta.remoteId, 'R.texproj');
    await store.trash(meta.remoteId);
    const fields = urls.map((u) => new URL(u).searchParams.get('fields')).filter((f): f is string => f !== null);
    // Every call that reads a File (list, get, both kinds of create, update, rename); the trash's PATCH asks for id only.
    const fileReads = fields.filter((f) => f !== 'id');
    expect(fileReads.length).toBeGreaterThanOrEqual(7);
    for (const f of fileReads) {
      expect(f).toContain('owners(displayName,me)');
      expect(f).toContain('ownedByMe');
    }
    for (const f of fields) expect(f).not.toMatch(/email/i);
    expect(sim.requests.every((r) => r.status < 400)).toBe(true);
  });

  it("maps the owner: mine, someone else's with their name, and null when Drive does not say", async () => {
    const { sim, store } = setup();
    const mine = await store.create('Mine.texproj', utf8('m'));
    expect(mine.owner).toEqual({ name: ADA.name, me: true });
    const theirs = sharedWithAda(sim, 'reader');
    const got = await store.download(theirs);
    expect(got.meta.owner).toEqual({ name: BOB.name, me: false });
    expect(got.meta.canEdit).toBe(false);
    // An owner whose account has no display name: Drive leaves displayName out, and the owner is unknown.
    const nameless = sharedWithAda(sim, 'writer', 'N.texproj', { email: 'nameless@example.test', name: null });
    expect((await store.download(nameless)).meta.owner).toBeNull();
    const listed = new Map((await store.list()).map((m) => [m.remoteId, m.owner]));
    expect(listed).toEqual(new Map([[mine.remoteId, { name: ADA.name, me: true }], [theirs, { name: BOB.name, me: false }], [nameless, null]]));
  });

  it('cuts a long owner name the way ownerOf does, and keeps it as plain text', async () => {
    const { sim, store } = setup();
    const long = `<b>${'x'.repeat(500)}</b>`;
    const id = sharedWithAda(sim, 'writer', 'L.texproj', { email: 'long@example.test', name: long });
    const owner = (await store.download(id)).meta.owner;
    expect(owner?.me).toBe(false);
    expect(owner?.name).toBe(ownerOf({ owner: { name: long, me: false } })?.name);
    expect(owner?.name.length).toBeLessThanOrEqual(MAX_OWNER_NAME_LENGTH);
    expect(owner?.name.startsWith('<b>xxx')).toBe(true);
  });

  it('trashes with one files.update { trashed: true } and never sends a DELETE', async () => {
    const { sim, store } = setup();
    const meta = await store.create('P.texproj', utf8('p'));
    sim.requests.length = 0;
    await store.trash(meta.remoteId);
    expect(sim.requests.map((r) => [r.method, r.path])).toEqual([
      ['GET', `/drive/v3/files/${meta.remoteId}`],
      ['PATCH', `/drive/v3/files/${meta.remoteId}`],
    ]);
    // Trashed, not deleted: Drive keeps it, restorable for 30 days.
    expect(sim.file(meta.remoteId)?.trashed).toBe(true);
  });

  it("a collaborator's trash is refused by Drive (403 insufficientFilePermissions) as RemoteAuthError; the file is unchanged", async () => {
    const { sim, store } = setup();
    const id = sharedWithAda(sim, 'writer');
    sim.requests.length = 0;
    await expect(store.trash(id)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(sim.requests.at(-1)).toMatchObject({ method: 'PATCH', status: 403 });
    expect(sim.file(id)?.trashed).toBe(false);
    // A reader too.
    const read = sharedWithAda(sim, 'reader', 'Read.texproj');
    await expect(store.trash(read)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(sim.file(read)?.trashed).toBe(false);
  });

  it('a file already trashed, or deleted for good, is RemoteNotFoundError, with no write sent', async () => {
    const { sim, store } = setup();
    const a = await store.create('A.texproj', utf8('a'));
    const b = await store.create('B.texproj', utf8('b'));
    await store.trash(a.remoteId);
    sim.deleteBehind(b.remoteId);
    sim.requests.length = 0;
    await expect(store.trash(a.remoteId)).rejects.toBeInstanceOf(RemoteNotFoundError);
    await expect(store.trash(b.remoteId)).rejects.toBeInstanceOf(RemoteNotFoundError);
    expect(sim.requests.map((r) => [r.method, r.status])).toEqual([['GET', 200], ['GET', 404]]);
  });

  it('when the owner trashes a shared file, the collaborator no longer lists it and gets RemoteNotFoundError, though Drive still serves it', async () => {
    const { sim, store } = setup();
    const id = sharedWithAda(sim, 'writer');
    sim.trashBehind(id);
    expect((await store.list()).map((m) => m.remoteId)).not.toContain(id);
    await expect(store.download(id)).rejects.toBeInstanceOf(RemoteNotFoundError);
    // The simulator, as Drive, still answers files.get to the collaborator, with trashed: true.
    expect(sim.requests.find((r) => r.method === 'GET' && r.path === `/drive/v3/files/${id}`)?.status).toBe(200);
  });

  it('no call of the adapter ever sends a DELETE', async () => {
    const { sim, store } = setup();
    const mine = await store.create('P.texproj', utf8('p'));
    const theirs = sharedWithAda(sim, 'writer');
    await store.rename(mine.remoteId, 'Q.texproj');
    await store.trash(mine.remoteId);
    await expect(store.trash(theirs)).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(store.trash(mine.remoteId)).rejects.toBeInstanceOf(RemoteNotFoundError);
    await expect(store.trash('no-such-file')).rejects.toBeInstanceOf(RemoteNotFoundError);
    expect(sim.requests.length).toBeGreaterThan(0);
    expect(sim.requests.filter((r) => r.method === 'DELETE')).toEqual([]);
  });
});
