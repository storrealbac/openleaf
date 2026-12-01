import { afterEach, describe, expect, it } from 'vitest';
import { AuthOtherAccountError, createApp, PersonalAccessError, RemoteAuthError, type Account } from '@core/application';
import {
  FakeArchive,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  inMemoryPorts,
  MemoryPersonalSyncStore,
  MemoryPersonalWords,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  personalRemoteContract,
} from '@core/application/testing';
import { EMPTY_ORGANIZATION, type PersonalData } from '@core/domain';
import { DriveSimulator, SIM_APPDATA_SCOPE } from '../testing/simulator';
import { createDrivePersonalRemote, createDriveStore, createGoogleAuth, DRIVE_APPDATA_SCOPE, DRIVE_FILE_SCOPE, DRIVE_INSTALL_SCOPE, GOOGLE_SESSION_KEY, PERSONAL_FILE_NAME, type FetchLike } from '../src/index';
import { googleStandIn } from './google-stand-in';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const BOB: Account = { email: 'bob@example.test', name: 'Bob Babbage' };
const HOUR = 3_600_000;
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const words = (list: string[]): PersonalData => ({ organization: EMPTY_ORGANIZATION, words: list });

/** `storage`: the session is kept in the browser's localStorage, which its other tabs share. */
async function setup(account: Account = ADA, { storage = false }: { storage?: boolean } = {}) {
  const sim = new DriveSimulator();
  const google = googleStandIn(sim);
  /** What the next request of the sign-in (about.get, which names the account) waits for before it is answered. */
  let beforeAccount: (() => Promise<void>) | null = null;
  let failNetwork = 0;
  const fetch: FetchLike = (input, init) => {
    if (failNetwork > 0) {
      failNetwork--;
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    return sim.fetch(input, init);
  };
  const authFetch: FetchLike = async (input, init) => {
    const wait = beforeAccount;
    beforeAccount = null;
    const res = await sim.fetch(input, init);
    await wait?.();
    return res;
  };
  const auth = createGoogleAuth({ clientId: CLIENT_ID, loadScript: google.loadScript, baseUrl: sim.origin, fetch: authFetch, storage: storage ? localStorage : null });
  google.next({ kind: 'grant', account, lifetimeMs: HOUR });
  await auth.signIn();
  const remote = createDrivePersonalRemote({ auth, baseUrl: sim.origin, fetch, retryDelaysMs: [1, 2, 4], random: () => 0 });
  /** Requests that reached the hidden folder: a listing of it, or a call on one of its files. */
  const folderRequests = () => {
    const ids = new Set(sim.allFiles().filter((f) => f.space === 'appDataFolder').map((f) => f.id));
    return sim.requests.filter((r) => r.spaces === 'appDataFolder' || r.path.startsWith('/upload/') || [...ids].some((id) => r.path.endsWith(`/files/${id}`))).length;
  };
  const putDocument = (text: string) => {
    const existing = sim.appDataFiles(account.email)[0];
    if (existing) sim.writeBehind(existing.id, utf8(text));
    else sim.seedFile({ name: PERSONAL_FILE_NAME, bytes: utf8(text), owner: account.email, mimeType: 'application/json', space: 'appDataFolder' });
  };
  const whileNaming = (during: () => Promise<void>) => (beforeAccount = during);
  return { sim, google, auth, remote, folderRequests, putDocument, whileNaming, failNetworkNext: () => (failNetwork = 1) };
}

type Harness = Awaited<ReturnType<typeof setup>>;

/** The app on `h`'s sign-in and hidden folder; `store`: what this device keeps of the personal sync. */
function appOn(h: Harness, more: { store?: MemoryPersonalSyncStore; personalWords?: MemoryPersonalWords } = {}) {
  return createApp({
    ...inMemoryPorts(),
    compiler: new FakeCompiler(),
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: h.auth,
    remote: new MemoryRemoteStore(),
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    newId: () => 'id',
    now: () => Date.now(),
    personalWords: more.personalWords ?? new MemoryPersonalWords(),
    personalRemote: h.remote,
    ...(more.store ? { personalSyncStore: more.store } : {}),
  });
}

personalRemoteContract(async () => {
  const h = await setup();
  return {
    remote: h.remote,
    answerNext: (answer) => {
      h.sim.declineScope(ADA.email, answer === 'decline');
      h.google.next({ kind: 'grant', account: ADA, lifetimeMs: HOUR });
    },
    writeBehind: (data) => h.putDocument(JSON.stringify({ format: 1, ...data })),
    plant: (json) => h.putDocument(JSON.stringify(json)),
    failNext: (failure) => {
      if (failure === 'network') h.failNetworkNext();
      else h.sim.failNext({ status: 401, reason: 'authError', message: 'Invalid Credentials' });
    },
    folderRequests: h.folderRequests,
  };
});

describe('createDrivePersonalRemote', () => {
  it('sends no request with spaces=appDataFolder before the permission was given, then lists only that space', async () => {
    const h = await setup();
    await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalAccessError);
    await expect(h.remote.write(words(['a']), null)).rejects.toBeInstanceOf(PersonalAccessError);
    h.sim.declineScope(ADA.email);
    expect(await h.remote.request()).toBe('declined');
    await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalAccessError);
    expect(h.sim.requests.filter((r) => r.spaces === 'appDataFolder')).toEqual([]);
    expect(h.folderRequests()).toBe(0);
    h.sim.declineScope(ADA.email, false);
    expect(await h.remote.request()).toBe('granted');
    expect(h.google.requests.at(-1)).toEqual({ scope: `${DRIVE_FILE_SCOPE} ${DRIVE_APPDATA_SCOPE}`, include_granted_scopes: false, prompt: '', login_hint: ADA.email });
    expect(await h.remote.read()).toBeNull();
    expect(h.sim.requests.filter((r) => r.path === '/drive/v3/files').map((r) => r.spaces)).toEqual(['appDataFolder']);
  });

  it('request(): the window closed is declined; already granted answers at once with no window', async () => {
    const h = await setup();
    h.google.cancelNext();
    expect(await h.remote.request()).toBe('declined');
    expect(h.remote.granted()).toBe(false);
    expect(await h.remote.request()).toBe('granted');
    const windows = h.google.windowsOpened();
    expect(await h.remote.request()).toBe('granted');
    expect(h.google.windowsOpened()).toBe(windows);
  });

  it('writes one JSON file in the hidden folder: named, hidden from the project listing, holding the format, tags, keys and words only', async () => {
    const h = await setup();
    await h.remote.request();
    const saved = await h.remote.write({ organization: { ...EMPTY_ORGANIZATION, archived: ['remote:F1'] }, words: ['Kubernetes'] }, null);
    expect(saved.saved).toBe(true);
    const files = h.sim.appDataFiles(ADA.email);
    expect(files.map((f) => [f.name, f.space, f.mimeType])).toEqual([[PERSONAL_FILE_NAME, 'appDataFolder', 'application/json']]);
    const text = new TextDecoder().decode(files[0]?.bytes);
    expect(JSON.parse(text)).toEqual({ format: 1, organization: { tags: [], tagged: {}, archived: ['remote:F1'], trashed: [], left: [] }, words: ['Kubernetes'] });
    expect(text).not.toContain('@');
    const store = createDriveStore({ auth: h.auth, baseUrl: h.sim.origin, fetch: h.sim.fetch, retryDelaysMs: [1], random: () => 0 });
    expect(await store.list()).toEqual([]);
  });

  it('two files with that name (two devices created one at once): the oldest is the file, and nothing is removed', async () => {
    const h = await setup();
    await h.remote.request();
    const older = h.sim.seedFile({ name: PERSONAL_FILE_NAME, bytes: utf8(JSON.stringify({ format: 1, words: ['older'] })), owner: ADA.email, mimeType: 'application/json', space: 'appDataFolder' });
    h.sim.seedFile({ name: PERSONAL_FILE_NAME, bytes: utf8(JSON.stringify({ format: 1, words: ['newer'] })), owner: ADA.email, mimeType: 'application/json', space: 'appDataFolder' });
    const read = await h.remote.read();
    expect(read?.data.words).toEqual(['older']);
    expect(read?.revision.startsWith(`${older.id}@`)).toBe(true);
    expect((await h.remote.write(words(['merged']), read?.revision ?? null)).saved).toBe(true);
    expect(h.sim.appDataFiles(ADA.email).map((f) => JSON.parse(new TextDecoder().decode(f.bytes)).words)).toEqual([['merged'], ['newer']]);
    // A create while one exists saves nothing.
    expect((await h.remote.write(words(['x']), null)).saved).toBe(false);
    expect(h.sim.appDataFiles(ADA.email)).toHaveLength(2);
  });

  it('a document that is not JSON reads as empty, with a revision, so the next write replaces it', async () => {
    const h = await setup();
    await h.remote.request();
    h.putDocument('{ not json');
    const read = await h.remote.read();
    expect(read?.data.words).toEqual([]);
    expect((await h.remote.write(words(['fixed']), read?.revision ?? null)).saved).toBe(true);
    expect((await h.remote.read())?.data.words).toEqual(['fixed']);
  });

  it('the permission taken back in the Google account: Drive answers 403, the adapter PersonalAccessError', async () => {
    const h = await setup();
    await h.remote.request();
    const token = h.auth.token() as string;
    h.sim.setTokenScopes(token, []);
    await expect(h.remote.read()).rejects.toBeInstanceOf(PersonalAccessError);
  });

  it('askAtSignIn: the next sign-in asks for drive.appdata in the same window; an account that declines signs in without it', async () => {
    const h = await setup();
    h.remote.askAtSignIn?.(true);
    await h.auth.signOut();
    await h.auth.signIn();
    expect(h.google.requests.at(-1)?.scope).toBe(`${DRIVE_FILE_SCOPE} ${DRIVE_APPDATA_SCOPE}`);
    expect(h.remote.granted()).toBe(true);
    expect(await h.remote.read()).toBeNull();
    h.sim.declineScope(ADA.email);
    await h.auth.signOut();
    await h.auth.signIn();
    expect(h.auth.getState().status).toBe('signed-in');
    expect(h.remote.granted()).toBe(false);
    h.remote.askAtSignIn?.(false);
    await h.auth.signOut();
    await h.auth.signIn();
    expect(h.google.requests.at(-1)).not.toHaveProperty('scope');
  });

  it('grantScope keeps a kept scope: adding drive.install does not drop drive.appdata', async () => {
    const h = await setup();
    await h.remote.request();
    h.remote.askAtSignIn?.(true);
    await h.auth.grantScope(DRIVE_INSTALL_SCOPE);
    expect(h.google.requests.at(-1)?.scope).toBe(`${DRIVE_FILE_SCOPE} ${DRIVE_APPDATA_SCOPE} ${DRIVE_INSTALL_SCOPE}`);
    expect(h.auth.hasScope(DRIVE_APPDATA_SCOPE)).toBe(true);
    expect(h.auth.hasScope(DRIVE_INSTALL_SCOPE)).toBe(true);
  });
});

describe('createDrivePersonalRemote: one operation, one account', () => {
  it('a write whose account signs out after its first answer reads and writes nothing as the next account', async () => {
    const h = await setup();
    await h.remote.request();
    const sent: string[] = [];
    let armed = false;
    const remote = createDrivePersonalRemote({
      auth: h.auth,
      baseUrl: h.sim.origin,
      fetch: async (input, init) => {
        sent.push((new Headers(init?.headers).get('Authorization') ?? '').replace('Bearer ', ''));
        const res = await h.sim.fetch(input, init);
        if (armed) {
          armed = false;
          await h.auth.signOut();
          h.remote.askAtSignIn?.(true);
          h.google.next({ kind: 'grant', account: BOB, lifetimeMs: HOUR });
          await h.auth.signIn();
        }
        return res;
      },
      retryDelaysMs: [1, 2, 4],
      random: () => 0,
    });
    const ada = h.auth.token() as string;
    armed = true;
    await expect(remote.write(words(['Ada\'s']), null)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.auth.getState()).toMatchObject({ status: 'signed-in', account: BOB });
    expect(sent).toEqual([ada]);
    expect([ADA, BOB].flatMap((a) => h.sim.appDataFiles(a.email))).toEqual([]);
  });
});

describe('a request for the permission that nobody answered in Google\'s window', () => {
  afterEach(() => {
    localStorage.removeItem(GOOGLE_SESSION_KEY);
  });

  /** Another tab of this browser signs out: it empties the storage, and (`told`) the news of it reaches this tab. */
  function signOutInAnotherTab(told = true): void {
    localStorage.removeItem(GOOGLE_SESSION_KEY);
    if (told) window.dispatchEvent(new StorageEvent('storage', { key: GOOGLE_SESSION_KEY, newValue: null, storageArea: localStorage }));
  }

  /** The window of `ask` is open; `during` happens; what `ask` gave. */
  async function windowOpen<T>(h: Harness, ask: () => Promise<T>, during: () => Promise<void> | void): Promise<T> {
    h.google.next({ kind: 'hold' });
    const asked = ask();
    const windows = h.google.windowsOpened();
    while (h.google.windowsOpened() === windows) await Promise.resolve();
    await during();
    return asked;
  }

  /** The window of `ask` was answered with the permission, and Drive is asked which account it is for; `during` happens meanwhile. */
  async function accountBeingNamed<T>(h: Harness, ask: () => Promise<T>, during: () => Promise<void> | void): Promise<T> {
    h.whileNaming(async () => during());
    return ask();
  }

  const signInAsBob = async (h: Harness): Promise<void> => {
    h.google.next({ kind: 'grant', account: BOB, lifetimeMs: HOUR });
    await h.auth.signIn();
  };

  type During = <T>(h: Harness, ask: () => Promise<T>, during: () => Promise<void> | void) => Promise<T>;
  const endings: [string, During, (h: Harness) => Promise<void> | void, string][] = [
    ['a sign-out here, the window open', windowOpen, (h) => h.auth.signOut(), 'signed-out'],
    ['a sign-out here, the account being named', accountBeingNamed, (h) => h.auth.signOut(), 'signed-out'],
    ['a sign-out here, and then no answer about the account', accountBeingNamed, async (h) => {
      await h.auth.signOut();
      throw new TypeError('Failed to fetch');
    }, 'signed-out'],
    ['a sign-out in another tab, the window open', windowOpen, () => signOutInAnotherTab(), 'signed-out'],
    ['a sign-out in another tab, the account being named', accountBeingNamed, () => signOutInAnotherTab(), 'signed-out'],
    ['a sign-out in another tab of which this one has not heard', accountBeingNamed, () => signOutInAnotherTab(false), 'signed-out'],
    ['a sign-in as another account, the window open', windowOpen, signInAsBob, 'signed-in'],
    ['a sign-in as another account, the account being named', accountBeingNamed, signInAsBob, 'signed-in'],
    ['a later window for another permission', windowOpen, async (h) => {
      await h.auth.grantScope(DRIVE_INSTALL_SCOPE);
    }, 'signed-in'],
  ];

  for (const [ending, when, during, session] of endings) {
    it(`${ending}: request() says it ended, not that it was declined`, async () => {
      const h = await setup(ADA, { storage: true });
      expect(await when(h, () => h.remote.request(), () => during(h))).toBe('ended');
      expect(h.auth.getState().status).toBe(session);
      expect(h.remote.granted()).toBe(false);
    });

    it(`${ending}: the personal sync stays off, as stored and as shown`, async () => {
      const h = await setup(ADA, { storage: true });
      const store = new MemoryPersonalSyncStore();
      const app = appOn(h, { store });
      await when(h, () => app.personalSync.turnOn(), () => during(h));
      expect((await store.load()).choice).toBe('off');
      expect(app.personalSync.state()).toEqual({ status: 'off', syncedAt: null });
    });
  }

  it('only an answer in the window is one: closed, refused and unticked are declined, another account\'s is said', async () => {
    const h = await setup();
    h.google.next({ kind: 'cancel' });
    expect(await h.remote.request()).toBe('declined');
    h.google.next({ kind: 'deny' });
    expect(await h.remote.request()).toBe('declined');
    h.google.next({ kind: 'grant', account: ADA, lifetimeMs: HOUR, scope: DRIVE_FILE_SCOPE });
    expect(await h.remote.request()).toBe('declined');
    h.google.next({ kind: 'grant', account: BOB, lifetimeMs: HOUR });
    await expect(h.remote.request()).rejects.toBeInstanceOf(AuthOtherAccountError);
  });
});

describe('the personal sync switched on, and another account chosen in Google\'s window', () => {
  it('says so, sends nothing to either account\'s folder, and the signed-in account stays signed in', async () => {
    const h = await setup();
    const personalWords = new MemoryPersonalWords();
    await personalWords.add('Kubernetes');
    const app = appOn(h, { personalWords });
    h.google.next({ kind: 'grant', account: BOB, lifetimeMs: HOUR });
    await app.personalSync.turnOn();
    expect(app.personalSync.state()).toEqual({ status: 'error', syncedAt: null, reason: 'other-account' });
    expect(h.auth.getState()).toMatchObject({ status: 'signed-in', account: ADA });
    expect(h.folderRequests()).toBe(0);
    expect([ADA, BOB].flatMap((a) => h.sim.appDataFiles(a.email))).toEqual([]);

    // Declined before: the message still names the other account, and the right account turns it on.
    h.google.cancelNext();
    await app.personalSync.turnOn();
    expect(app.personalSync.state().status).toBe('declined');
    h.google.next({ kind: 'grant', account: BOB, lifetimeMs: HOUR });
    await app.personalSync.turnOn();
    expect(app.personalSync.state()).toMatchObject({ status: 'error', reason: 'other-account' });
    await app.personalSync.turnOn();
    expect(app.personalSync.state().status).toBe('synced');
    expect(h.sim.appDataFiles(ADA.email)).toHaveLength(1);
    app.personalSync.turnOff();
  });
});

describe('the simulator: the application data folder', () => {
  async function call(sim: DriveSimulator, token: string, method: string, path: string, body?: string, contentType?: string) {
    const res = await sim.fetch(`${sim.origin}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(contentType ? { 'Content-Type': contentType } : {}) }, ...(body !== undefined ? { body } : {}) });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }
  const reason = (json: Record<string, unknown>) => ((json['error'] as { errors: { reason: string }[] }).errors[0] as { reason: string }).reason;

  it('is per account, hidden from ordinary listings, and refused with Drive\'s own 403 without the scope', async () => {
    const sim = new DriveSimulator();
    const withScope = sim.issueToken(ADA, HOUR, [SIM_APPDATA_SCOPE]);
    const without = sim.issueToken(ADA, HOUR);
    const bob = sim.issueToken(BOB, HOUR, [SIM_APPDATA_SCOPE]);
    const f = sim.seedFile({ name: PERSONAL_FILE_NAME, bytes: utf8('{}'), owner: ADA.email, space: 'appDataFolder' });
    expect(((await call(sim, withScope, 'GET', '/drive/v3/files?spaces=appDataFolder')).json['files'] as unknown[]).length).toBe(1);
    expect(((await call(sim, withScope, 'GET', '/drive/v3/files')).json['files'] as unknown[]).length).toBe(0);
    expect(((await call(sim, bob, 'GET', '/drive/v3/files?spaces=appDataFolder')).json['files'] as unknown[]).length).toBe(0);
    const refused = await call(sim, without, 'GET', '/drive/v3/files?spaces=appDataFolder');
    expect([refused.status, reason(refused.json)]).toEqual([403, 'insufficientPermissions']);
    const get = await call(sim, without, 'GET', `/drive/v3/files/${f.id}?alt=media`);
    expect(get.status).toBe(403);
    expect((await call(sim, bob, 'GET', `/drive/v3/files/${f.id}`)).status).toBe(404);
  });

  it('cannot be trashed, moved or shared (notSupportedForAppDataFolderFiles)', async () => {
    const sim = new DriveSimulator();
    const token = sim.issueToken(ADA, HOUR, [SIM_APPDATA_SCOPE]);
    const f = sim.seedFile({ name: PERSONAL_FILE_NAME, bytes: utf8('{}'), owner: ADA.email, space: 'appDataFolder' });
    const trash = await call(sim, token, 'PATCH', `/drive/v3/files/${f.id}`, JSON.stringify({ trashed: true }), 'application/json');
    expect([trash.status, reason(trash.json)]).toEqual([403, 'notSupportedForAppDataFolderFiles']);
    const share = await call(sim, token, 'POST', `/drive/v3/files/${f.id}/permissions`, JSON.stringify({ type: 'user', role: 'reader', emailAddress: BOB.email }), 'application/json');
    expect([share.status, reason(share.json)]).toEqual([403, 'notSupportedForAppDataFolderFiles']);
    expect(sim.file(f.id)?.trashed).toBe(false);
  });

  it('consent: grants the scope to the token unless the account declines it', () => {
    const sim = new DriveSimulator({ decliningAccounts: [BOB.email] });
    const ada = sim.issueToken(ADA, HOUR);
    const bob = sim.issueToken(BOB, HOUR);
    expect(sim.tokenHasScope(ada, SIM_APPDATA_SCOPE)).toBe(false);
    expect(sim.consent(ada)).toBe('granted');
    expect(sim.tokenHasScope(ada, SIM_APPDATA_SCOPE)).toBe(true);
    expect(sim.consent(bob)).toBe('declined');
    expect(sim.consent('unknown-token')).toBe('bad-token');
    sim.reset();
    expect(sim.declinesScope(BOB.email)).toBe(true);
  });
});
