import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuthCancelledError,
  RemoteAuthError,
  RemoteNetworkError,
  RemoteNotFoundError,
  RemoteQuotaError,
  SharingDeniedError,
  SharingUnavailableError,
  type Account,
} from '@core/application';
import { FakeAuth, sharingContract } from '@core/application/testing';
import { DriveSimulator } from '../testing/simulator';
import { pickerStandIn } from '../testing/picker-stand-in';
import { createDriveSharing, createDriveStore, createGoogleAuth, DRIVE_FILE_SCOPE, DRIVE_INSTALL_SCOPE, PICKER_TIMEOUT_MS, type DriveSharingOptions } from '../src/index';
import { googleStandIn } from './google-stand-in';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const BOB: Account = { email: 'bob@example.test', name: 'Bob Babbage' };
const API_KEY = 'AIzaTestKey-0123456789abcdefghijklmno';
const APP_ID = '123456789012';
const PROJECT = { mimeType: 'application/vnd.texproj+zip', appProperties: { kind: 'texproj', format: '1' } };
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

function setup(opts: Partial<DriveSharingOptions> = {}) {
  const sim = new DriveSimulator();
  const auth = new FakeAuth({ signedIn: true, account: ADA });
  const token = auth.token() as string;
  sim.addToken(token, ADA);
  sim.addAccount(BOB);
  const picker = pickerStandIn((t, id) => sim.approveWithToken(t, id));
  const sharing = createDriveSharing({
    auth,
    apiKey: API_KEY,
    appId: APP_ID,
    baseUrl: sim.origin,
    fetch: (input, init) => sim.fetch(input, init),
    loadPicker: picker.load,
    retryDelaysMs: [1, 2, 4],
    random: () => 0,
    ...opts,
  });
  const store = createDriveStore({ auth, baseUrl: sim.origin, fetch: (input, init) => sim.fetch(input, init), retryDelaysMs: [1, 2, 4], random: () => 0 });
  /** A file Ada created with the app. */
  const owned = () => sim.seedFile({ name: 'Mine.texproj', bytes: utf8('mine'), owner: ADA.email, ...PROJECT }).id;
  /** A file Bob owns and shared with Ada as `role`; approved by Ada unless `approved` is false. */
  const shared = (role: 'writer' | 'commenter' | 'reader', approved = true) => {
    const id = sim.seedFile({ name: 'Theirs.texproj', bytes: utf8('theirs'), owner: BOB.email, ...PROJECT }).id;
    sim.setRole(id, ADA.email, role);
    if (approved) sim.approve(id, ADA.email);
    return id;
  };
  return { sim, auth, token, picker, sharing, store, owned, shared };
}

sharingContract(() => {
  const { sim, picker, sharing, owned, shared } = setup();
  return {
    sharing,
    email: ADA.email,
    ownedFile: owned,
    sharedWithMe: (role) => shared(role === 'editor' ? 'writer' : 'reader'),
    missingFile: () => 'no-such-file',
    nextChooser: (outcome) => picker.next(outcome === 'hold' ? 'silent' : outcome),
    failWith(failure) {
      sim.rejectTokens(failure === 'auth');
      sim.setDown(failure === 'network');
    },
  };
});

const permissionCalls = (sim: DriveSimulator) => sim.requests.filter((r) => r.path.includes('/permissions'));

describe('createDriveSharing: the permission calls', () => {
  it('invites with permissions.create: type user, the role, sendNotificationEmail=true, so Google sends its own email', async () => {
    const { sim, sharing, owned } = setup();
    const id = owned();
    const bob = await sharing.invite(id, BOB.email, 'editor');
    expect(bob).toEqual({ id: sim.permissionIdFor(BOB.email), email: BOB.email, name: BOB.name, role: 'editor' });
    expect(sim.notifications).toEqual([{ fileId: id, from: ADA.email, to: BOB.email, role: 'writer' }]);
    const viewer = await sharing.invite(id, 'cy@example.test', 'viewer');
    expect(viewer).toEqual({ id: sim.permissionIdFor('cy@example.test'), email: 'cy@example.test', name: null, role: 'viewer' });
    expect(sim.permissionsOf(id).map((p) => [p.email, p.role])).toEqual([[ADA.email, 'owner'], [BOB.email, 'writer'], ['cy@example.test', 'reader']]);
  });

  it('sends exactly the documented request shapes', async () => {
    const sim = new DriveSimulator();
    const auth = new FakeAuth({ signedIn: true, account: ADA });
    sim.addToken(auth.token() as string, ADA);
    const seen: { method: string; url: URL; body: unknown }[] = [];
    const sharing = createDriveSharing({
      auth,
      apiKey: API_KEY,
      appId: APP_ID,
      baseUrl: sim.origin,
      fetch: async (input, init) => {
        seen.push({ method: init?.method ?? 'GET', url: new URL(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body ?? null });
        return sim.fetch(input, init);
      },
    });
    const id = sim.seedFile({ name: 'P.texproj', bytes: utf8('p'), owner: ADA.email }).id;
    const bob = await sharing.invite(id, BOB.email, 'viewer');
    await sharing.setRole(id, bob.id, 'editor');
    await sharing.people(id);
    await sharing.remove(id, bob.id);
    expect(seen.map((s) => [s.method, s.url.pathname])).toEqual([
      ['POST', `/drive/v3/files/${id}/permissions`],
      ['PATCH', `/drive/v3/files/${id}/permissions/${bob.id}`],
      ['GET', `/drive/v3/files/${id}/permissions`],
      ['DELETE', `/drive/v3/files/${id}/permissions/${bob.id}`],
    ]);
    const [create, update, list, del] = seen as [(typeof seen)[0], (typeof seen)[0], (typeof seen)[0], (typeof seen)[0]];
    expect(create.url.searchParams.get('sendNotificationEmail')).toBe('true');
    expect(create.body).toEqual({ type: 'user', role: 'reader', emailAddress: BOB.email });
    expect(update.body).toEqual({ role: 'writer' });
    expect(list.url.searchParams.get('pageSize')).toBe('100');
    expect(list.url.searchParams.get('fields')).toMatch(/^nextPageToken,permissions\(/);
    expect(del.body).toBeNull();
    // The API key is for the Picker only: never sent to the REST API, never in a URL.
    for (const s of seen) expect(s.url.toString()).not.toContain(API_KEY);
  });

  it('shows Drive\'s writer as editor, and reader and commenter as viewer', async () => {
    const { sim, sharing, owned } = setup();
    const id = owned();
    sim.setRole(id, 'w@example.test', 'writer');
    sim.setRole(id, 'c@example.test', 'commenter');
    sim.setRole(id, 'r@example.test', 'reader');
    const people = await sharing.people(id);
    expect(people.map((p) => [p.email, p.role])).toEqual([
      [ADA.email, 'owner'],
      ['w@example.test', 'editor'],
      ['c@example.test', 'viewer'],
      ['r@example.test', 'viewer'],
    ]);
    expect(people[0]).toEqual({ id: sim.permissionIdFor(ADA.email), email: ADA.email, name: ADA.name, role: 'owner' });
  });

  it('follows nextPageToken past 100 people', async () => {
    const { sim, sharing, owned } = setup();
    const id = owned();
    for (let i = 0; i < 230; i++) sim.setRole(id, `p${i}@example.test`, 'reader');
    expect(await sharing.people(id)).toHaveLength(231);
    expect(permissionCalls(sim)).toHaveLength(3);
  });

  it('caches nothing: every people() asks Drive, and sees changes made in Drive', async () => {
    const { sim, sharing, owned } = setup();
    const id = owned();
    expect(await sharing.people(id)).toHaveLength(1);
    sim.setRole(id, BOB.email, 'writer');
    expect((await sharing.people(id)).map((p) => p.email)).toEqual([ADA.email, BOB.email]);
    expect(permissionCalls(sim)).toHaveLength(2);
  });

  it('a viewer, who may not read the permission list, sees the owner and itself, from files.get and about.get', async () => {
    const { sim, sharing, shared } = setup();
    for (const role of ['reader', 'commenter'] as const) {
      const id = shared(role);
      sim.requests.length = 0;
      const people = await sharing.people(id);
      expect(people).toEqual([
        { id: sim.permissionIdFor(BOB.email), email: BOB.email, name: BOB.name, role: 'owner' },
        { id: sim.permissionIdFor(ADA.email), email: ADA.email, name: ADA.name, role: 'viewer' },
      ]);
      expect(sim.requests.map((r) => [r.path.replace(id, 'ID'), r.status])).toEqual([
        ['/drive/v3/files/ID/permissions', 403],
        ['/drive/v3/files/ID', 200],
        ['/drive/v3/about', 200],
      ]);
    }
  });

  it('an editor of a file shared with it sees every permission', async () => {
    const { sim, sharing, shared } = setup();
    const id = shared('writer');
    sim.setRole(id, 'cy@example.test', 'reader');
    expect((await sharing.people(id)).map((p) => [p.email, p.role])).toEqual([[BOB.email, 'owner'], [ADA.email, 'editor'], ['cy@example.test', 'viewer']]);
  });

  it('maps 403 on a permission change to SharingDeniedError: a viewer, a writer when writersCanShare is off, the owner\'s permission', async () => {
    const { sim, sharing, shared, owned } = setup();
    const asReader = shared('reader');
    await expect(sharing.invite(asReader, 'cy@example.test', 'viewer')).rejects.toBeInstanceOf(SharingDeniedError);
    const asWriter = shared('writer');
    await expect(sharing.invite(asWriter, 'cy@example.test', 'viewer')).resolves.toMatchObject({ role: 'viewer' });
    sim.setWritersCanShare(asWriter, false);
    await expect(sharing.invite(asWriter, 'dee@example.test', 'viewer')).rejects.toBeInstanceOf(SharingDeniedError);
    await expect(sharing.setRole(asWriter, sim.permissionIdFor('cy@example.test'), 'editor')).rejects.toBeInstanceOf(SharingDeniedError);
    await expect(sharing.remove(asWriter, sim.permissionIdFor('cy@example.test'))).rejects.toBeInstanceOf(SharingDeniedError);
    const mine = owned();
    const me = sim.permissionIdFor(ADA.email);
    await expect(sharing.setRole(mine, me, 'editor')).rejects.toBeInstanceOf(SharingDeniedError);
    await expect(sharing.remove(mine, me)).rejects.toBeInstanceOf(SharingDeniedError);
  });

  it('maps 401, a lost connection, 404 and a sharing rate limit on every call', async () => {
    const { sim, sharing, owned } = setup();
    const id = owned();
    const bob = await sharing.invite(id, BOB.email, 'viewer');
    const calls = [() => sharing.people(id), () => sharing.invite(id, 'cy@example.test', 'viewer'), () => sharing.setRole(id, bob.id, 'editor'), () => sharing.remove(id, bob.id)];
    sim.rejectTokens(true);
    for (const c of calls) await expect(c()).rejects.toBeInstanceOf(RemoteAuthError);
    sim.rejectTokens(false);
    sim.setDown(true);
    for (const c of calls) await expect(c()).rejects.toBeInstanceOf(RemoteNetworkError);
    sim.setDown(false);
    sim.failNext({ status: 403, reason: 'sharingRateLimitExceeded', message: 'Rate limit exceeded. User message: "Sorry, you have exceeded your sharing quota."' });
    await expect(sharing.invite(id, 'cy@example.test', 'viewer')).rejects.toBeInstanceOf(RemoteQuotaError);
    sim.deleteBehind(id);
    for (const c of calls) await expect(c()).rejects.toBeInstanceOf(RemoteNotFoundError);
  });

  it('retries a rate-limited permission call, but never repeats an invite after a server error (it could send two emails)', async () => {
    const { sim, sharing, owned } = setup();
    const id = owned();
    sim.rateLimitNext(1, '403-user');
    await sharing.invite(id, BOB.email, 'viewer');
    expect(permissionCalls(sim).map((r) => r.status)).toEqual([403, 200]);
    sim.requests.length = 0;
    sim.failNext({ status: 500, reason: 'backendError' });
    await expect(sharing.invite(id, 'cy@example.test', 'viewer')).rejects.toBeInstanceOf(RemoteNetworkError);
    expect(permissionCalls(sim)).toHaveLength(1);
    sim.failNext({ status: 503, reason: 'backendError' });
    expect(await sharing.people(id)).toHaveLength(2);
  });

  it('sends nothing at all while auth has no token', async () => {
    const { sim, auth, sharing, owned, picker } = setup();
    const id = owned();
    auth.expire();
    sim.requests.length = 0;
    await expect(sharing.people(id)).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(sharing.invite(id, BOB.email, 'editor')).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(sharing.setRole(id, 'x', 'editor')).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(sharing.remove(id, 'x')).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(sharing.requestAccess(id)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(sim.requests).toEqual([]);
    expect(picker.loads()).toBe(0);
  });
});

describe('createDriveSharing: one operation, one account', () => {
  /** Ada's sharing, with Ada signed out and Bob signed in right after the first answer `when` picks; and the tokens it sent. */
  function interrupted(when: (res: Response) => boolean) {
    const sent: string[] = [];
    const armed = { on: false };
    const s = setup({
      fetch: async (input, init) => {
        sent.push((new Headers(init?.headers).get('Authorization') ?? '').replace('Bearer ', ''));
        const res = await s.sim.fetch(input, init);
        if (armed.on && when(res)) {
          armed.on = false;
          await s.auth.signOut();
          s.auth.grant(BOB);
          s.sim.addToken(s.auth.token() as string, BOB);
        }
        return res;
      },
    });
    return { ...s, sent, armed };
  }

  it('the second page of the people is not read with the next account\'s token', async () => {
    const h = interrupted(() => true);
    const id = h.owned();
    for (let i = 0; i < 130; i++) h.sim.setRole(id, `p${i}@example.test`, 'reader');
    h.sim.setRole(id, BOB.email, 'writer');
    h.sim.approve(id, BOB.email);
    h.armed.on = true;
    await expect(h.sharing.people(id)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.sent).toEqual([h.token]);
  });

  it('a rate-limited invitation is not sent again as the next account', async () => {
    const h = interrupted((res) => res.status === 403);
    const id = h.owned();
    h.sim.setRole(id, BOB.email, 'writer');
    h.sim.approve(id, BOB.email);
    h.sim.rateLimitNext(1, '403-user');
    h.armed.on = true;
    await expect(h.sharing.invite(id, 'cy@example.test', 'viewer')).rejects.toBeInstanceOf(RemoteAuthError);
    expect(h.sent).toEqual([h.token]);
    expect(h.sim.notifications).toEqual([]);
  });
});

describe('createDriveSharing: requestAccess through Google Picker', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not load the Picker before requestAccess, then builds it with the app id, the key, the token and the one file id', async () => {
    const { sharing, picker, shared, token } = setup();
    const id = shared('writer', false);
    await sharing.people(shared('writer'));
    expect(picker.loads()).toBe(0);
    await expect(sharing.requestAccess(id)).resolves.toBe('granted');
    expect(picker.loads()).toBe(1);
    expect(picker.pickers).toEqual([{ appId: APP_ID, developerKey: API_KEY, token, fileIds: id, viewId: 'all', visible: false, disposed: true }]);
  });

  it('a shared file answers 404 before approval and 200 after it, as measured in real Drive', async () => {
    const { sharing, store, shared } = setup();
    const id = shared('writer', false);
    await expect(store.download(id)).rejects.toBeInstanceOf(RemoteNotFoundError);
    await expect(sharing.requestAccess(id)).resolves.toBe('granted');
    const got = await store.download(id);
    expect(got.bytes).toEqual(utf8('theirs'));
    expect(got.meta.canEdit).toBe(true);
  });

  it('answers cancelled when the user closes it, or when the file is not shared with the account (an empty view)', async () => {
    const { sim, sharing, store, picker, owned } = setup();
    const notShared = sim.seedFile({ name: 'X.texproj', bytes: utf8('x'), owner: BOB.email, ...PROJECT }).id;
    await expect(sharing.requestAccess(notShared)).resolves.toBe('cancelled');
    picker.next('cancel');
    await expect(sharing.requestAccess(owned())).resolves.toBe('cancelled');
    await expect(store.download(notShared)).rejects.toBeInstanceOf(RemoteNotFoundError);
    expect(picker.pickers.every((p) => p.disposed)).toBe(true);
  });

  it('rejects with SharingUnavailableError when the script does not load, the builder throws, or Picker reports an error', async () => {
    const { sharing, picker, shared } = setup();
    const id = shared('writer', false);
    for (const outcome of ['unavailable', 'throw', 'error'] as const) {
      picker.next(outcome);
      await expect(sharing.requestAccess(id), outcome).rejects.toBeInstanceOf(SharingUnavailableError);
    }
    await expect(sharing.requestAccess(id)).resolves.toBe('granted');
  });

  it('leaves a Picker that said it loaded open for as long as the person takes, and takes their answer then', async () => {
    vi.useFakeTimers();
    const { sharing, picker, shared } = setup();
    const id = shared('writer', false);
    picker.next('silent');
    let result: unknown = 'pending';
    sharing.requestAccess(id).then(
      (outcome) => (result = outcome),
      (e: unknown) => (result = e),
    );
    await vi.advanceTimersByTimeAsync(10 * PICKER_TIMEOUT_MS);
    expect(result).toBe('pending');
    expect(picker.pickers[0]).toMatchObject({ visible: true, disposed: false });
    picker.cancelOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe('cancelled');
    expect(picker.pickers[0]).toMatchObject({ visible: false, disposed: true });
  });

  it('counts a Picker that answers something, but never that it loaded, as unavailable after the time limit, and closes it', async () => {
    vi.useFakeTimers();
    const { sharing, picker, shared } = setup();
    const id = shared('writer', false);
    // It reaches the page, so it is not blocked, but it never says it loaded.
    picker.next('never-loaded');
    const result = sharing.requestAccess(id).then(
      () => 'resolved',
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(PICKER_TIMEOUT_MS - 1);
    expect(picker.pickers[0]?.visible).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeInstanceOf(SharingUnavailableError);
    expect(picker.pickers[0]).toMatchObject({ visible: false, disposed: true });
    expect(PICKER_TIMEOUT_MS).toBe(60_000);
  });

  it('counts a Picker that never says it loaded as unavailable after 8 s, without waiting for the answer limit, and closes it', async () => {
    vi.useFakeTimers();
    const { sharing, picker, shared } = setup();
    const id = shared('writer', false);
    picker.next('blocked');
    const result = sharing.requestAccess(id).then(
      () => 'resolved',
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(7_999);
    expect(picker.pickers[0]?.visible).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeInstanceOf(SharingUnavailableError);
    expect(picker.pickers[0]).toMatchObject({ visible: false, disposed: true });
  });

  it('counts a Picker script that hangs as unavailable after the load limit', async () => {
    vi.useFakeTimers();
    const { sharing, shared } = setup({ loadPicker: () => new Promise(() => {}), pickerLoadTimeoutMs: 5_000 });
    const id = shared('writer', false);
    const result = sharing.requestAccess(id).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toBeInstanceOf(SharingUnavailableError);
  });

  it('builds no Picker for the account that asked when another account signed in while the script loaded', async () => {
    const { sim, auth, picker, store } = setup();
    const release: { load: (() => void) | null } = { load: null };
    const held = createDriveSharing({
      auth,
      apiKey: API_KEY,
      appId: APP_ID,
      baseUrl: sim.origin,
      fetch: (input, init) => sim.fetch(input, init),
      // The script's first load of the page: held open until the test lets it finish.
      loadPicker: () => new Promise((resolve) => (release.load = () => resolve(picker.load()))),
      retryDelaysMs: [1, 2, 4],
      random: () => 0,
    });
    // A third person's file, shared with Ada and Bob, approved for neither.
    const CY: Account = { email: 'cy@example.test', name: 'Cy Owner' };
    sim.addAccount(CY);
    const id = sim.seedFile({ name: 'Theirs.texproj', bytes: utf8('theirs'), owner: CY.email, ...PROJECT }).id;
    sim.setRole(id, ADA.email, 'writer');
    sim.setRole(id, BOB.email, 'writer');
    const asked = held.requestAccess(id).then(
      (outcome) => outcome,
      (e: unknown) => e,
    );
    // Ada signs out from the header and Bob signs in, while the script is still loading.
    await auth.signOut();
    auth.grant(BOB);
    sim.addToken(auth.token() as string, BOB);
    release.load?.();
    expect(await asked).toBeInstanceOf(RemoteAuthError);
    expect(picker.pickers).toEqual([]);
    // Nothing was granted to Ada, and Bob still has his own approval step.
    const ada = new FakeAuth({ signedIn: true, account: ADA, tokenPrefix: 'ada-again-' });
    sim.addToken(ada.token() as string, ADA);
    const adaStore = createDriveStore({ auth: ada, baseUrl: sim.origin, fetch: (input, init) => sim.fetch(input, init), retryDelaysMs: [1, 2, 4], random: () => 0 });
    await expect(adaStore.download(id)).rejects.toBeInstanceOf(RemoteNotFoundError);
    await expect(store.download(id)).rejects.toBeInstanceOf(RemoteNotFoundError);
  });

  /** A request whose outcome can be read without waiting for it: 'pending' until it settles. */
  function watched(p: Promise<unknown>): { outcome: unknown } {
    const w: { outcome: unknown } = { outcome: 'pending' };
    p.then(
      (v) => (w.outcome = v),
      (e: unknown) => (w.outcome = e),
    );
    return w;
  }

  /** What ends the account's sign-in while its chooser is loading or open. */
  const endings: [string, (auth: FakeAuth) => void | Promise<void>][] = [
    ['signs out', (auth) => auth.signOut()],
    ['is signed out by another tab', (auth) => auth.revoke()],
    ['gives way to another account', (auth) => auth.grant(BOB)],
    ['has an expired sign-in', (auth) => auth.expire()],
  ];

  it.each(endings)('a request whose account %s while the script loads ends at once, without waiting for the script, and builds no Picker', async (_name, end) => {
    vi.useFakeTimers();
    const release: { load: (() => void) | null } = { load: null };
    const h = setup({ loadPicker: () => new Promise((resolve) => (release.load = () => resolve(h.picker.load()))) });
    const id = h.shared('writer', false);
    const asked = watched(h.sharing.requestAccess(id));
    await vi.advanceTimersByTimeAsync(0);
    await end(h.auth);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.outcome).toBeInstanceOf(RemoteAuthError);
    release.load?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.picker.pickers).toEqual([]);
    expect(h.auth.listenerCount).toBe(0);
  });

  it.each(endings)('the open Picker of an account that %s is closed, and the request ends', async (_name, end) => {
    vi.useFakeTimers();
    const { auth, sharing, picker, shared } = setup();
    const id = shared('writer', false);
    picker.next('silent');
    const asked = watched(sharing.requestAccess(id));
    await vi.advanceTimersByTimeAsync(0);
    expect(picker.pickers[0]?.visible).toBe(true);
    await end(auth);
    await vi.advanceTimersByTimeAsync(0);
    expect(picker.pickers[0]).toMatchObject({ visible: false, disposed: true });
    expect(asked.outcome).toBeInstanceOf(RemoteAuthError);
    expect(auth.listenerCount).toBe(0);
  });

  it('a file picked as one account after another signed in grants the other nothing: the request has ended', async () => {
    vi.useFakeTimers();
    type Answer = (d: { action: string; docs?: { id: string }[] }) => void;
    const hold: { cb: Answer | null } = { cb: null };
    const api = {
      PickerBuilder: class {
        setAppId() { return this; }
        setOAuthToken() { return this; }
        setDeveloperKey() { return this; }
        setMaxItems() { return this; }
        addView() { return this; }
        setCallback(c: Answer) { hold.cb = c; return this; }
        // A Picker that cannot be closed, and still answers.
        build() { return { setVisible() {}, dispose() {} }; }
      },
      DocsView: class { setFileIds() { return this; } },
      ViewId: { DOCS: 'all' },
      Action: { PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error' },
    };
    const { auth, sharing, shared } = setup({ loadPicker: async () => api });
    const id = shared('writer', false);
    const asked = watched(sharing.requestAccess(id));
    await vi.advanceTimersByTimeAsync(0);
    hold.cb?.({ action: 'loaded' });
    await auth.signOut();
    auth.grant(BOB);
    hold.cb?.({ action: 'picked', docs: [{ id }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.outcome).toBeInstanceOf(RemoteAuthError);
  });

  it('a request the person gives up while the script loads ends at once as cancelled, and builds no Picker', async () => {
    vi.useFakeTimers();
    const release: { load: (() => void) | null } = { load: null };
    const h = setup({ loadPicker: () => new Promise((resolve) => (release.load = () => resolve(h.picker.load()))) });
    const id = h.shared('writer', false);
    const giveUp = new AbortController();
    const asked = watched(h.sharing.requestAccess(id, giveUp.signal));
    await vi.advanceTimersByTimeAsync(0);
    giveUp.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.outcome).toBe('cancelled');
    release.load?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.picker.pickers).toEqual([]);
    expect(h.auth.listenerCount).toBe(0);
  });

  it('a request already given up loads nothing and answers cancelled', async () => {
    const { sharing, picker, shared } = setup();
    await expect(sharing.requestAccess(shared('writer', false), AbortSignal.abort())).resolves.toBe('cancelled');
    expect(picker.loads()).toBe(0);
  });

  // 'silent': Google said 'loaded' and then shows a page of its own, for good. The other two never say it.
  it.each(['silent', 'blocked', 'never-loaded'] as const)('a Picker that answers nothing (%s) is closed when the person gives up, as cancelled, with no word about the browser', async (outcome) => {
    vi.useFakeTimers();
    const { auth, sharing, picker, shared } = setup();
    const id = shared('writer', false);
    picker.next(outcome);
    const giveUp = new AbortController();
    const asked = watched(sharing.requestAccess(id, giveUp.signal));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked.outcome).toBe('pending');
    expect(picker.pickers[0]).toMatchObject({ visible: true, disposed: false });
    giveUp.abort();
    // At once, before any microtask: nothing more can be picked in it.
    expect(picker.pickers[0]).toMatchObject({ visible: false, disposed: true });
    await vi.advanceTimersByTimeAsync(PICKER_TIMEOUT_MS);
    expect(asked.outcome).toBe('cancelled');
    expect(auth.listenerCount).toBe(0);
    // The next one is not touched by what ended the first.
    await expect(sharing.requestAccess(id)).resolves.toBe('granted');
  });

  it('a new token of the same account leaves its open Picker open', async () => {
    vi.useFakeTimers();
    const { auth, sharing, picker, shared } = setup();
    const id = shared('writer', false);
    picker.next('silent');
    const asked = watched(sharing.requestAccess(id));
    await vi.advanceTimersByTimeAsync(0);
    auth.grant({ email: 'Ada@Example.test', name: ADA.name });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.outcome).toBe('pending');
    expect(picker.pickers[0]).toMatchObject({ visible: true, disposed: false });
    picker.cancelOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.outcome).toBe('cancelled');
    expect(auth.listenerCount).toBe(0);
  });

  it('ignores a late answer after the time limit, and a second answer after the first', async () => {
    vi.useFakeTimers();
    type Answer = (d: { action: string; docs?: { id: string }[] }) => void;
    const hold: { cb: Answer | null } = { cb: null };
    const api = {
      PickerBuilder: class {
        setAppId() { return this; }
        setOAuthToken() { return this; }
        setDeveloperKey() { return this; }
        setMaxItems() { return this; }
        addView() { return this; }
        setCallback(c: Answer) { hold.cb = c; return this; }
        build() { return { setVisible() {}, dispose() {} }; }
      },
      DocsView: class { setFileIds() { return this; } },
      ViewId: { DOCS: 'all' },
      Action: { PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error' },
    };
    const { sharing, shared } = setup({ loadPicker: async () => api, pickerTimeoutMs: 1_000 });
    const id = shared('writer');
    const first = sharing.requestAccess(id).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await first).toBeInstanceOf(SharingUnavailableError);
    expect(() => hold.cb?.({ action: 'picked', docs: [{ id }] })).not.toThrow();
    const second = sharing.requestAccess(id);
    await vi.advanceTimersByTimeAsync(0);
    hold.cb?.({ action: 'cancel' });
    hold.cb?.({ action: 'picked', docs: [{ id }] });
    await expect(second).resolves.toBe('cancelled');
  });
});

describe('createDriveSharing: secrets', () => {
  it('never puts the access token or the API key in an error, whatever fails', async () => {
    const { sim, sharing, picker, owned, shared, token } = setup();
    const id = owned();
    const errors: unknown[] = [];
    const catchIt = (p: Promise<unknown>) => p.then(() => expect.fail('expected a rejection'), (e: unknown) => errors.push(e));
    sim.rejectTokens(true);
    await catchIt(sharing.people(id));
    sim.rejectTokens(false);
    sim.setDown(true);
    await catchIt(sharing.invite(id, BOB.email, 'editor'));
    sim.setDown(false);
    await catchIt(sharing.remove(id, 'nobody'));
    await catchIt(sharing.invite(shared('reader'), BOB.email, 'editor'));
    // A server that echoes the Authorization header and the key back in its message.
    sim.failNext({ status: 400, reason: 'badRequest', message: `bad token ${token} with key ${API_KEY}` });
    await catchIt(sharing.invite(id, BOB.email, 'editor'));
    sim.failNext({ status: 500, reason: 'backendError', message: `Bearer ${token}` }, 4);
    await catchIt(sharing.people(id));
    for (const outcome of ['unavailable', 'throw', 'error'] as const) {
      picker.next(outcome);
      await catchIt(sharing.requestAccess(id));
    }
    // A Picker loader whose own error names the key and token.
    const leaky = createDriveSharing({
      auth: new FakeAuth({ signedIn: true, account: ADA }),
      apiKey: API_KEY,
      appId: APP_ID,
      baseUrl: sim.origin,
      fetch: sim.fetch,
      loadPicker: () => Promise.reject(new Error(`key=${API_KEY} token=${token}`)),
    });
    await catchIt(leaky.requestAccess(id));
    expect(errors).toHaveLength(10);
    for (const e of errors) {
      const err = e as Error;
      for (const text of [String(err), err.message, err.stack ?? '', JSON.stringify(err), String(err.cause ?? '')]) {
        expect(text).not.toContain(token);
        expect(text).not.toContain(API_KEY);
      }
    }
  });
});

describe('createDriveSharing: installOpenWith', () => {
  it('asks Google, from the button press, for drive.install with drive.file, once', async () => {
    const sim = new DriveSimulator();
    const google = googleStandIn(sim);
    const auth = createGoogleAuth({ clientId: 'c.apps.googleusercontent.com', loadScript: google.loadScript, baseUrl: sim.origin, fetch: sim.fetch });
    await auth.signIn();
    const sharing = createDriveSharing({ auth, apiKey: API_KEY, appId: APP_ID, baseUrl: sim.origin, fetch: sim.fetch });
    google.next({ kind: 'grant', account: { email: 'ada@example.test', name: 'Ada Lovelace' }, lifetimeMs: 3_600_000, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    await sharing.installOpenWith();
    expect(google.windowsOpened()).toBe(2);
    expect(google.requests[1]?.scope).toBe(`${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}`);
    google.cancelNext();
    await expect(sharing.installOpenWith()).rejects.toBeInstanceOf(AuthCancelledError);
  });

  it('rejects with SharingUnavailableError when the auth cannot ask for another scope', async () => {
    const { sharing } = setup();
    await expect(sharing.installOpenWith()).rejects.toBeInstanceOf(SharingUnavailableError);
  });
});
