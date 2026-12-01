import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthCancelledError, RemoteAuthError, type Account } from '@core/application';
import { authContract } from '@core/application/testing';
import { DriveSimulator } from '../testing/simulator';
import { createGoogleAuth, DRIVE_FILE_SCOPE, DRIVE_INSTALL_SCOPE, GOOGLE_SESSION_KEY, type FetchLike, type GoogleIdentity } from '../src/index';
import { googleStandIn } from './google-stand-in';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const GRACE: Account = { email: 'grace@example.test', name: 'Grace Hopper' };
const HOUR = 3_600_000;

function setup() {
  const sim = new DriveSimulator();
  const google = googleStandIn(sim);
  const auth = createGoogleAuth({ clientId: CLIENT_ID, loadScript: google.loadScript, baseUrl: sim.origin, fetch: sim.fetch });
  return { sim, google, auth };
}

authContract(() => {
  const { auth, google } = setup();
  return {
    auth,
    grantNext: (account, lifetimeMs) => google.grantNext(account, lifetimeMs),
    cancelNext: () => google.cancelNext(),
    windowsOpened: () => google.windowsOpened(),
  };
});

describe('createGoogleAuth', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for exactly the drive.file scope, nothing else, and not the scopes granted before', async () => {
    const { auth, google } = setup();
    await auth.signIn();
    expect(google.configs).toHaveLength(1);
    const config = google.configs[0];
    expect(config?.client_id).toBe(CLIENT_ID);
    expect(config?.scope).toBe(DRIVE_FILE_SCOPE);
    expect(DRIVE_FILE_SCOPE).toBe('https://www.googleapis.com/auth/drive.file');
    expect(config?.include_granted_scopes).toBe(false);
    for (const overrides of google.requests) expect(overrides).not.toHaveProperty('scope');
  });

  it('does not load Google\'s script, or send any request, until signIn is first called', async () => {
    const { auth, google, sim } = setup();
    auth.onState(() => {});
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
    await auth.signOut();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(google.scriptLoads()).toBe(0);
    expect(google.configs).toHaveLength(0);
    expect(sim.requests).toHaveLength(0);
    await auth.signIn();
    expect(google.scriptLoads()).toBe(1);
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    await auth.signIn();
    expect(google.scriptLoads()).toBe(1);
    expect(google.configs).toHaveLength(1);
  });

  it('tries the script again on the next signIn when it failed to load, back to signed out meanwhile', async () => {
    const sim = new DriveSimulator();
    const stand = googleStandIn(sim);
    let calls = 0;
    const loadScript = async (): Promise<GoogleIdentity> => {
      calls++;
      if (calls === 1) throw new Error('signIn: could not load Google\'s sign-in script');
      return stand.google;
    };
    const auth = createGoogleAuth({ clientId: CLIENT_ID, loadScript, baseUrl: sim.origin, fetch: sim.fetch });
    await expect(auth.signIn()).rejects.toThrow(/could not load/);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    await auth.signIn();
    expect(auth.getState().status).toBe('signed-in');
    expect(calls).toBe(2);
  });

  it('prepare loads Google\'s script once, opens nothing, sends nothing, and the next signIn reuses it', async () => {
    const { auth, google, sim } = setup();
    auth.prepare();
    auth.prepare();
    await vi.advanceTimersByTimeAsync(0);
    auth.prepare();
    expect(google.scriptLoads()).toBe(1);
    expect(google.windowsOpened()).toBe(0);
    expect(google.configs).toHaveLength(0);
    expect(sim.requests).toHaveLength(0);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    await auth.signIn();
    expect(google.scriptLoads()).toBe(1);
    expect(google.windowsOpened()).toBe(1);
  });

  it('prepare swallows a script that fails to load, and signIn tries again', async () => {
    const sim = new DriveSimulator();
    const stand = googleStandIn(sim);
    let calls = 0;
    const loadScript = async (): Promise<GoogleIdentity> => {
      calls++;
      if (calls === 1) throw new Error('signIn: could not load Google\'s sign-in script');
      return stand.google;
    };
    const auth = createGoogleAuth({ clientId: CLIENT_ID, loadScript, baseUrl: sim.origin, fetch: sim.fetch });
    const unhandled: unknown[] = [];
    const onUnhandled = (e: PromiseRejectionEvent) => unhandled.push(e.reason);
    window.addEventListener('unhandledrejection', onUnhandled);
    expect(() => auth.prepare()).not.toThrow();
    await vi.advanceTimersByTimeAsync(10);
    window.removeEventListener('unhandledrejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    await auth.signIn();
    expect(calls).toBe(2);
    expect(auth.getState().status).toBe('signed-in');
  });

  it('prepare never throws even when loadScript itself throws synchronously', () => {
    const sim = new DriveSimulator();
    const auth = createGoogleAuth({
      clientId: CLIENT_ID,
      loadScript: () => {
        throw new Error('no document here');
      },
      baseUrl: sim.origin,
      fetch: sim.fetch,
    });
    expect(() => auth.prepare()).not.toThrow();
  });

  it('grantScope asks once more for drive.file plus the extra scope, for the known account, and keeps the session', async () => {
    const { auth, google } = setup();
    await auth.signIn();
    const before = auth.token();
    google.next({ kind: 'grant', account: ADA, lifetimeMs: HOUR, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    await auth.grantScope(DRIVE_INSTALL_SCOPE);
    expect(google.requests[1]).toEqual({ scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}`, include_granted_scopes: false, prompt: '', login_hint: ADA.email });
    expect(auth.getState()).toMatchObject({ status: 'signed-in', account: ADA });
    expect(auth.token()).toBe(google.issuedTokens[1]);
    expect(auth.token()).not.toBe(before);
  });

  it('grantScope rejects as cancelled when the extra scope is not granted, and the session stays as it was', async () => {
    const { auth, google } = setup();
    await auth.signIn();
    const before = auth.token();
    google.next({ kind: 'grant', account: ADA, lifetimeMs: HOUR, scope: DRIVE_FILE_SCOPE });
    await expect(auth.grantScope(DRIVE_INSTALL_SCOPE)).rejects.toBeInstanceOf(AuthCancelledError);
    google.cancelNext();
    await expect(auth.grantScope(DRIVE_INSTALL_SCOPE)).rejects.toBeInstanceOf(AuthCancelledError);
    expect(auth.token()).toBe(before);
    expect(auth.getState().status).toBe('signed-in');
  });

  it('grantScope whose window answers for another account rejects with AuthOtherAccountError, and the signed-in account keeps its session', async () => {
    const { auth, google } = setup();
    await auth.signIn();
    const state = auth.getState();
    const token = auth.token();
    const seen: string[] = [];
    auth.onState((s) => seen.push(s.status));
    google.next({ kind: 'grant', account: GRACE, lifetimeMs: HOUR, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    const error: unknown = await auth.grantScope(DRIVE_INSTALL_SCOPE).then(
      () => null,
      (e: unknown) => e,
    );
    expect(auth.getState()).toEqual(state);
    expect(auth.token()).toBe(token);
    expect(auth.hasScope(DRIVE_INSTALL_SCOPE)).toBe(false);
    expect(seen).toEqual([]);
    expect(error).toMatchObject({ name: 'AuthOtherAccountError' });
    expect(error).not.toBeInstanceOf(AuthCancelledError);
  });

  it('grantScope takes the same address written in another case as the same account', async () => {
    const { auth, google } = setup();
    await auth.signIn();
    google.next({ kind: 'grant', account: { email: 'Ada@Example.test', name: ADA.name }, lifetimeMs: HOUR, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    await auth.grantScope(DRIVE_INSTALL_SCOPE);
    expect(auth.token()).toBe(google.issuedTokens[1]);
    expect(auth.hasScope(DRIVE_INSTALL_SCOPE)).toBe(true);
  });

  it('grantScope needs a signed-in account and opens no window without one', async () => {
    const { auth, google } = setup();
    await expect(auth.grantScope(DRIVE_INSTALL_SCOPE)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(google.windowsOpened()).toBe(0);
  });

  it('rejects with AuthCancelledError when the window is closed or access is denied', async () => {
    const { auth, google } = setup();
    google.cancelNext();
    await expect(auth.signIn()).rejects.toBeInstanceOf(AuthCancelledError);
    google.next({ kind: 'deny' });
    await expect(auth.signIn()).rejects.toBeInstanceOf(AuthCancelledError);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
  });

  it('rejects with a plain error, not a cancel, when the window cannot open', async () => {
    const { auth, google } = setup();
    google.next({ kind: 'fail-to-open' });
    const error: unknown = await auth.signIn().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AuthCancelledError);
    expect((error as Error).message).toMatch(/could not open/);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
  });

  it('refuses a token that does not carry drive.file (the user unticked it)', async () => {
    const { auth, google } = setup();
    google.next({ kind: 'grant', account: ADA, lifetimeMs: HOUR, scope: 'openid' });
    await expect(auth.signIn()).rejects.toBeInstanceOf(AuthCancelledError);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
  });

  it('reads the account from about.get with the new token', async () => {
    const { auth, google, sim } = setup();
    google.grantNext({ email: 'grace@example.test', name: null }, HOUR);
    await auth.signIn();
    expect(auth.getState()).toMatchObject({ status: 'signed-in', account: { email: 'grace@example.test', name: null } });
    const about = sim.requests.filter((r) => r.path === '/drive/v3/about');
    expect(about).toHaveLength(1);
    expect(about[0]).toMatchObject({ method: 'GET', authorized: true, status: 200 });
    expect(auth.token()).toBe(google.issuedTokens[0]);
  });

  it('with Google\'s real lifetime (3599 s): token null and expired from 60 s before the end, in the same moment, no window opened', async () => {
    const { auth, google } = setup();
    google.grantNext(ADA, 3_599_000);
    const started = Date.now();
    await auth.signIn();
    const state = auth.getState();
    expect(state).toEqual({ status: 'signed-in', account: ADA, expiresAt: started + 3_599_000 });
    await vi.advanceTimersByTimeAsync(3_599_000 - 60_000 - 1);
    expect(auth.token()).not.toBeNull();
    expect(auth.getState()).toEqual(state);
    await vi.advanceTimersByTimeAsync(1);
    expect(auth.token()).toBeNull();
    expect(auth.getState()).toEqual({ status: 'expired', account: ADA });
    expect(google.windowsOpened()).toBe(1);
  });

  it('signing in again after expiry names the known account and skips the account chooser', async () => {
    const { auth, google } = setup();
    await auth.signIn();
    expect(google.requests[0]).toEqual({ prompt: 'select_account' });
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    await auth.signIn();
    expect(google.requests[1]).toEqual({ prompt: '', login_hint: ADA.email });
  });

  it('drops a grant that arrives after signOut', async () => {
    const { auth, google } = setup();
    google.next({ kind: 'hold' });
    const p = auth.signIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(auth.getState()).toEqual({ status: 'signing-in' });
    await auth.signOut();
    await expect(p).rejects.toBeInstanceOf(AuthCancelledError);
    google.release({ access_token: 'late-token', expires_in: 3600, scope: DRIVE_FILE_SCOPE });
    await vi.advanceTimersByTimeAsync(0);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
  });

  it('a second signIn while a window is open replaces it: the first rejects as cancelled, the second signs in', async () => {
    const { auth, google } = setup();
    google.next({ kind: 'hold' });
    const first = auth.signIn();
    const firstResult = first.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    const second = auth.signIn();
    expect(await firstResult).toBeInstanceOf(AuthCancelledError);
    await second;
    expect(auth.getState().status).toBe('signed-in');
    expect(google.windowsOpened()).toBe(2);
  });

  it('without a storage, keeps the token in memory only: not in storage, cookies, or the message of a failed sign-in', async () => {
    const { auth, google, sim } = setup();
    await auth.signIn();
    const token = auth.token();
    expect(token).not.toBeNull();
    const stored = [
      ...Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k) ?? ''}`),
      ...Object.keys(sessionStorage).map((k) => `${k}=${sessionStorage.getItem(k) ?? ''}`),
      document.cookie,
    ].join('\n');
    expect(stored).not.toContain(token as string);

    // about.get refuses the next token: signIn fails, and the error does not carry it.
    sim.rejectTokens(true);
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    const error: unknown = await auth.signIn().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const next = google.issuedTokens[1] as string;
    for (const text of [String(error), (error as Error).message, (error as Error).stack ?? '', JSON.stringify(error)]) {
      expect(text).not.toContain(next);
      expect(text).not.toContain(token as string);
    }
    expect(auth.getState()).toEqual({ status: 'expired', account: ADA });
  });
});

/*
 * The session kept past a page reload. A "reload" here is a second createGoogleAuth on the same
 * storage, with its own copy of Google's script, as a new page has. The storage is the browser's
 * real localStorage, because only a real Storage can be named by a `storage` event.
 */
describe('createGoogleAuth with a storage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    localStorage.removeItem(GOOGLE_SESSION_KEY);
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.removeItem(GOOGLE_SESSION_KEY);
  });

  /** One page of the app: its own Google script, the shared simulator, the shared storage. */
  function page(sim: DriveSimulator, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = localStorage, fetch: FetchLike = sim.fetch) {
    const google = googleStandIn(sim);
    const auth = createGoogleAuth({ clientId: CLIENT_ID, loadScript: google.loadScript, baseUrl: sim.origin, fetch, storage });
    return { google, auth };
  }

  /** A fetch whose next answer waits for `release()` once `hold()` was called; hold() resolves when that answer is there. */
  function gate(sim: DriveSimulator) {
    let held: (() => void) | null = null;
    let arrived: (() => void) | null = null;
    const fetch: FetchLike = async (input, init) => {
      const res = await sim.fetch(input, init);
      const tell = arrived;
      arrived = null;
      if (tell) {
        await new Promise<void>((resolve) => {
          held = resolve;
          tell();
        });
      }
      return res;
    };
    return { fetch, hold: () => new Promise<void>((resolve) => (arrived = resolve)), release: () => held?.() };
  }

  /** What a promise settles with: 'resolved', or its error. */
  const outcome = (p: Promise<void>): Promise<unknown> =>
    p.then(
      () => 'resolved',
      (e: unknown) => e,
    );

  /** Another page of this browser changed the stored session: the event that page's write gives this one. */
  function otherPageChangedIt(): void {
    window.dispatchEvent(new StorageEvent('storage', { key: GOOGLE_SESSION_KEY, newValue: localStorage.getItem(GOOGLE_SESSION_KEY), storageArea: localStorage }));
  }

  it('a reload starts signed in with the same token, opening no window and sending no request', async () => {
    const sim = new DriveSimulator();
    const first = page(sim);
    await first.auth.signIn();
    const state = first.auth.getState();
    const token = first.auth.token();
    expect(state.status).toBe('signed-in');
    const requests = sim.requests.length;

    const second = page(sim);
    expect(second.auth.getState()).toEqual(state);
    expect(second.auth.token()).toBe(token);
    expect(second.google.windowsOpened()).toBe(0);
    expect(second.google.scriptLoads()).toBe(0);
    expect(sim.requests).toHaveLength(requests);
  });

  it('a session brought back by a reload ends when its token does, and tells its listeners', async () => {
    const sim = new DriveSimulator();
    await page(sim).auth.signIn();
    await vi.advanceTimersByTimeAsync(HOUR / 2);

    const { auth } = page(sim);
    const seen: string[] = [];
    auth.onState((s) => seen.push(s.status));
    await vi.advanceTimersByTimeAsync(HOUR / 2 - 60_000 - 1);
    expect(auth.token()).not.toBeNull();
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(['expired']);
    expect(auth.token()).toBeNull();
    expect(auth.getState()).toEqual({ status: 'expired', account: ADA });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual(['expired']);
  });

  it('a reload in the token\'s last 60 s starts as expired for that account, and takes the token out of the storage', async () => {
    const sim = new DriveSimulator();
    const first = page(sim);
    await first.auth.signIn();
    const token = first.auth.token() as string;
    const left = localStorage.getItem(GOOGLE_SESSION_KEY) as string;
    await vi.advanceTimersByTimeAsync(HOUR - 30_000);
    // The first page was closed before that minute began: the storage still holds what it left.
    localStorage.setItem(GOOGLE_SESSION_KEY, left);

    const second = page(sim);
    expect(second.auth.getState()).toEqual({ status: 'expired', account: ADA });
    expect(second.auth.token()).toBeNull();
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).not.toContain(token);
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toContain(ADA.email);
  });

  it('a reload after the token ran out starts as expired for that account, and the next sign-in skips the chooser', async () => {
    const sim = new DriveSimulator();
    const first = page(sim);
    await first.auth.signIn();
    const token = first.auth.token() as string;
    await vi.advanceTimersByTimeAsync(HOUR + 1);

    const second = page(sim);
    expect(second.auth.getState()).toEqual({ status: 'expired', account: ADA });
    expect(second.auth.token()).toBeNull();
    await second.auth.signIn();
    expect(second.google.requests[0]).toEqual({ prompt: '', login_hint: ADA.email });
    expect(second.auth.getState().status).toBe('signed-in');
    expect(second.auth.token()).not.toBe(token);
  });

  it('a token that ran out is taken out of the storage, and the account stays', async () => {
    const sim = new DriveSimulator();
    const { auth } = page(sim);
    await auth.signIn();
    const token = auth.token() as string;
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toContain(token);
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    const stored = localStorage.getItem(GOOGLE_SESSION_KEY) ?? '';
    expect(stored).not.toContain(token);
    expect(stored).toContain(ADA.email);
  });

  it('a token found run out at page start is taken out of the storage', async () => {
    const sim = new DriveSimulator();
    const first = page(sim);
    await first.auth.signIn();
    const token = first.auth.token() as string;
    const left = localStorage.getItem(GOOGLE_SESSION_KEY) as string;
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    // The first page was closed before its token ran out: the storage still holds what it left.
    localStorage.setItem(GOOGLE_SESSION_KEY, left);

    expect(page(sim).auth.getState()).toEqual({ status: 'expired', account: ADA });
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).not.toContain(token);
  });

  it('signOut empties the storage, so a reload starts signed out', async () => {
    const sim = new DriveSimulator();
    const { auth } = page(sim);
    await auth.signIn();
    await auth.signOut();
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBeNull();
    expect(page(sim).auth.getState()).toEqual({ status: 'signed-out' });
  });

  it('signOut after the token ran out forgets the account too', async () => {
    const sim = new DriveSimulator();
    const { auth } = page(sim);
    await auth.signIn();
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    await auth.signOut();
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBeNull();
    expect(page(sim).auth.getState()).toEqual({ status: 'signed-out' });
  });

  it('the wider token of grantScope is the one a reload brings back, with its scopes', async () => {
    const sim = new DriveSimulator();
    const first = page(sim);
    await first.auth.signIn();
    first.google.next({ kind: 'grant', account: ADA, lifetimeMs: HOUR, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    await first.auth.grantScope(DRIVE_INSTALL_SCOPE);

    const second = page(sim);
    expect(second.auth.token()).toBe(first.auth.token());
    expect(second.auth.hasScope(DRIVE_INSTALL_SCOPE)).toBe(true);
    expect(second.auth.hasScope(DRIVE_FILE_SCOPE)).toBe(true);
  });

  it('a grantScope answered by another account leaves the stored session as it was', async () => {
    const sim = new DriveSimulator();
    const { auth, google } = page(sim);
    await auth.signIn();
    const stored = localStorage.getItem(GOOGLE_SESSION_KEY);
    google.next({ kind: 'grant', account: GRACE, lifetimeMs: HOUR, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    await auth.grantScope(DRIVE_INSTALL_SCOPE).catch(() => {});
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBe(stored);
    expect(page(sim).auth.getState()).toMatchObject({ status: 'signed-in', account: ADA });
  });

  it('a sign-out on another page of this browser signs this one out', async () => {
    const sim = new DriveSimulator();
    const { auth } = page(sim);
    await auth.signIn();
    const seen: string[] = [];
    auth.onState((s) => seen.push(s.status));

    localStorage.removeItem(GOOGLE_SESSION_KEY);
    otherPageChangedIt();
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
    expect(seen).toEqual(['signed-out']);
    // Its timer went with the session: nothing more is told when the old token's time comes.
    await vi.advanceTimersByTimeAsync(HOUR + 1);
    expect(seen).toEqual(['signed-out']);
  });

  it('a sign-out on another page wins over the window of a grantScope open here: cancelled, nothing stored, still signed out when it is answered', async () => {
    const sim = new DriveSimulator();
    const { auth, google } = page(sim);
    await auth.signIn();
    google.next({ kind: 'hold' });
    const grant = outcome(auth.grantScope(DRIVE_INSTALL_SCOPE));
    await vi.advanceTimersByTimeAsync(0);

    localStorage.removeItem(GOOGLE_SESSION_KEY);
    otherPageChangedIt();
    await vi.advanceTimersByTimeAsync(0);
    // The person still presses "Allow" in Google's window.
    google.release({ access_token: sim.issueToken(ADA, HOUR), expires_in: 3600, scope: `${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}` });
    const ended = await grant;
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBeNull();
    expect(ended).toBeInstanceOf(AuthCancelledError);
  });

  it('a sign-out on another page wins over a grantScope whose window was answered and that waits for Drive to name the account', async () => {
    const sim = new DriveSimulator();
    const net = gate(sim);
    const { auth } = page(sim, localStorage, net.fetch);
    await auth.signIn();
    const asked = net.hold();
    const grant = outcome(auth.grantScope(DRIVE_INSTALL_SCOPE));
    await asked;

    localStorage.removeItem(GOOGLE_SESSION_KEY);
    otherPageChangedIt();
    net.release();
    const ended = await grant;
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBeNull();
    expect(ended).toBeInstanceOf(AuthCancelledError);
  });

  it('a grantScope that ends before the news of another page\'s sign-out is cancelled too, and a reload starts signed out', async () => {
    const sim = new DriveSimulator();
    const net = gate(sim);
    const { auth } = page(sim, localStorage, net.fetch);
    await auth.signIn();
    const asked = net.hold();
    const grant = outcome(auth.grantScope(DRIVE_INSTALL_SCOPE));
    await asked;

    // The other page has emptied the storage; the event of it has not been delivered here yet.
    localStorage.removeItem(GOOGLE_SESSION_KEY);
    net.release();
    const ended = await grant;
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBeNull();
    expect(page(sim).auth.getState()).toEqual({ status: 'signed-out' });
    expect(ended).toBeInstanceOf(AuthCancelledError);
    otherPageChangedIt();
    expect(auth.getState()).toEqual({ status: 'signed-out' });
  });

  it('a grantScope stored between another page\'s sign-out and the news of it does not survive the news', async () => {
    const sim = new DriveSimulator();
    const { auth } = page(sim);
    await auth.signIn();
    await auth.grantScope(DRIVE_INSTALL_SCOPE);
    // Two pages are two processes: this one wrote before it could see that the other had emptied the storage.
    window.dispatchEvent(new StorageEvent('storage', { key: GOOGLE_SESSION_KEY, newValue: null, storageArea: localStorage }));
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBeNull();
  });

  it('a sign-in window open here is left to finish when another page signs out', async () => {
    const sim = new DriveSimulator();
    const { auth, google } = page(sim);
    await auth.signIn();
    google.next({ kind: 'hold' });
    const signIn = outcome(auth.signIn());
    await vi.advanceTimersByTimeAsync(0);
    localStorage.removeItem(GOOGLE_SESSION_KEY);
    otherPageChangedIt();
    google.release({ access_token: sim.issueToken(ADA, HOUR), expires_in: 3600, scope: DRIVE_FILE_SCOPE });
    expect(await signIn).toBe('resolved');
    expect(auth.getState()).toMatchObject({ status: 'signed-in', account: ADA });
    expect(page(sim).auth.token()).toBe(auth.token());
  });

  it('a grantScope in a browser whose storage refuses every call still succeeds, in memory', async () => {
    const refuse = (): never => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    const { auth } = page(new DriveSimulator(), { getItem: refuse, setItem: refuse, removeItem: refuse });
    await auth.signIn();
    await auth.grantScope(DRIVE_INSTALL_SCOPE);
    expect(auth.hasScope(DRIVE_INSTALL_SCOPE)).toBe(true);
  });

  it('a sign-in on another page leaves this page\'s own session alone', async () => {
    const sim = new DriveSimulator();
    const here = page(sim);
    await here.auth.signIn();
    const token = here.auth.token();
    const other = page(sim);
    other.google.grantNext({ email: 'grace@example.test', name: 'Grace Hopper' }, HOUR);
    await other.auth.signOut();
    await other.auth.signIn();
    otherPageChangedIt();
    expect(here.auth.getState()).toMatchObject({ status: 'signed-in', account: ADA });
    expect(here.auth.token()).toBe(token);
  });

  it('a token that runs out here does not take out the newer one another page stored', async () => {
    const sim = new DriveSimulator();
    const here = page(sim);
    here.google.grantNext(ADA, 600_000);
    await here.auth.signIn();
    const other = page(sim);
    await other.auth.signIn();
    const newer = other.auth.token() as string;

    await vi.advanceTimersByTimeAsync(600_001);
    expect(here.auth.getState()).toEqual({ status: 'expired', account: ADA });
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toContain(newer);
    expect(page(sim).auth.token()).toBe(newer);
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a value of another kind', '[1,2,3]'],
    ['another version', JSON.stringify({ v: 2, account: ADA })],
    ['no account', JSON.stringify({ v: 1, token: 't', expiresAt: 1_700_000_900_000, scopes: [] })],
    ['an account without an address', JSON.stringify({ v: 1, account: { email: '', name: null } })],
    ['a token without its end', JSON.stringify({ v: 1, account: ADA, token: 't', scopes: [] })],
    ['a token without its scopes', JSON.stringify({ v: 1, account: ADA, token: 't', expiresAt: 1_700_000_900_000 })],
  ])('starts signed out on a stored value it cannot read (%s), and leaves it for the version that wrote it', (_what, value) => {
    localStorage.setItem(GOOGLE_SESSION_KEY, value);
    const { auth } = page(new DriveSimulator());
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(auth.token()).toBeNull();
    expect(localStorage.getItem(GOOGLE_SESSION_KEY)).toBe(value);
  });

  it('a sign-in replaces a stored value it could not read', async () => {
    localStorage.setItem(GOOGLE_SESSION_KEY, 'not json');
    const sim = new DriveSimulator();
    const { auth } = page(sim);
    await auth.signIn();
    expect(page(sim).auth.token()).toBe(auth.token());
  });

  it('this page is signed out when the whole storage is cleared from another page', async () => {
    const { auth } = page(new DriveSimulator());
    await auth.signIn();
    localStorage.removeItem(GOOGLE_SESSION_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
    expect(auth.getState()).toEqual({ status: 'signed-out' });
  });

  it('a change to another key of the storage, or to another storage, changes nothing here', async () => {
    const { auth } = page(new DriveSimulator());
    await auth.signIn();
    window.dispatchEvent(new StorageEvent('storage', { key: 'ui-theme', newValue: null, storageArea: localStorage }));
    window.dispatchEvent(new StorageEvent('storage', { key: GOOGLE_SESSION_KEY, newValue: null, storageArea: sessionStorage }));
    expect(auth.getState().status).toBe('signed-in');
    expect(auth.token()).not.toBeNull();
  });

  it('a storage that refuses every call leaves sign-in working, in memory', async () => {
    const refuse = (): never => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    const { auth } = page(new DriveSimulator(), { getItem: refuse, setItem: refuse, removeItem: refuse });
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    await auth.signIn();
    expect(auth.getState()).toMatchObject({ status: 'signed-in', account: ADA });
    expect(auth.token()).not.toBeNull();
    await auth.signOut();
    expect(auth.getState()).toEqual({ status: 'signed-out' });
  });
});
