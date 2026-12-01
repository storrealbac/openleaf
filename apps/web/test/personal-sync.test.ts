// The switch "Keep my tags and my words in my Google Drive" (M4g, Task 6): what it says in each
// state (app/features/personal-sync/model.ts), and the end-to-end stand-in for Google's consent
// to drive.appdata (app/composition/personal-remote.ts). The sync itself is @core/application's
// and tested there; the screens are tested end to end (tests/e2e/129a to 129c).
import { AuthCancelledError, RemoteAuthError, type PersonalSyncState } from '@core/application';
import { FakeAuth } from '@core/application/fakes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { simulatorScopes } from '../app/composition/personal-remote';
import { formatSyncedAt, offersRetry, shownOf, statusKey, switchEnabled, switchOn, type PersonalSyncShown } from '../app/features/personal-sync/model';

const state = (status: PersonalSyncState['status'], extra: Partial<PersonalSyncState> = {}): PersonalSyncState => ({ status, syncedAt: null, ...extra });
const base = { signedIn: true, asking: false, turnedOff: false };

describe('what the switch shows', () => {
  it('off: asks to sign in first when signed out, says nothing was deleted right after turning it off', () => {
    expect(shownOf({ ...base, state: state('off') })).toEqual({ kind: 'off' });
    expect(shownOf({ ...base, state: state('off'), signedIn: false })).toEqual({ kind: 'needs-sign-in' });
    expect(shownOf({ ...base, state: state('off'), turnedOff: true })).toEqual({ kind: 'turned-off' });
    // Signed out wins over "just turned off": the switch cannot be turned on again without a sign-in.
    expect(shownOf({ ...base, state: state('off'), signedIn: false, turnedOff: true })).toEqual({ kind: 'needs-sign-in' });
  });

  it('asking while turnOn runs and the core has not moved; the core’s own state once it has', () => {
    for (const s of ['off', 'declined', 'error'] as const) expect(shownOf({ ...base, state: state(s), asking: true })).toEqual({ kind: 'asking' });
    expect(shownOf({ ...base, state: state('syncing'), asking: true })).toEqual({ kind: 'syncing' });
    expect(shownOf({ ...base, state: state('synced', { syncedAt: 5 }), asking: true })).toEqual({ kind: 'synced', at: 5 });
  });

  it('the switch cannot be pressed while Google’s window opened from it is open, in whichever place and state it is shown, and says what it waits for', () => {
    // The place that opened the window may be gone (the settings dialog closed, the editor left for the dashboard): the one shown now did not ask.
    for (const s of ['off', 'declined', 'error', 'offline', 'syncing', 'synced'] as const) {
      const shown = shownOf({ ...base, state: state(s, { asking: true }) });
      expect(shown, s).toEqual({ kind: 'asking' });
      expect(switchEnabled(shown), s).toBe(false);
      expect(offersRetry(shown, true), s).toBe(false);
      // The text the switch is described by.
      expect(statusKey(shown), s).toBe('asking');
    }
  });

  it('a declined switch cannot be turned on while the sign-in window is open: signing in comes first', () => {
    const shown = shownOf({ ...base, state: state('declined'), signedIn: false, signingIn: true });
    expect(shown).toEqual({ kind: 'needs-sign-in' });
    expect(switchEnabled(shown)).toBe(false);
    // On, it can still be turned off meanwhile.
    expect(switchEnabled(shownOf({ ...base, state: state('offline'), signedIn: false, signingIn: true }))).toBe(true);
    // Signed out, with no window open, as before.
    expect(shownOf({ ...base, state: state('declined'), signedIn: false })).toEqual({ kind: 'declined' });
  });

  it('passes the core’s states on, with when and why', () => {
    expect(shownOf({ ...base, state: state('synced', { syncedAt: 1_000 }) })).toEqual({ kind: 'synced', at: 1_000 });
    expect(shownOf({ ...base, state: state('offline'), signedIn: false })).toEqual({ kind: 'offline' });
    expect(shownOf({ ...base, state: state('declined') })).toEqual({ kind: 'declined' });
    expect(shownOf({ ...base, state: state('error', { reason: 'newer-app' }) })).toEqual({ kind: 'error', reason: 'newer-app' });
    expect(shownOf({ ...base, state: state('error', { reason: 'remote-full' }) })).toEqual({ kind: 'error', reason: 'remote-full' });
    expect(shownOf({ ...base, state: state('error', { reason: 'other-account' }) })).toEqual({ kind: 'error', reason: 'other-account' });
    expect(shownOf({ ...base, state: state('error') })).toEqual({ kind: 'error', reason: 'other' });
  });

  it('the switch is on while this device syncs, and cannot be pressed while asking or signed out', () => {
    const cases: [PersonalSyncShown, boolean, boolean][] = [
      [{ kind: 'needs-sign-in' }, false, false],
      [{ kind: 'off' }, false, true],
      [{ kind: 'turned-off' }, false, true],
      [{ kind: 'asking' }, true, false],
      [{ kind: 'syncing' }, true, true],
      [{ kind: 'synced', at: 1 }, true, true],
      [{ kind: 'offline' }, true, true],
      [{ kind: 'declined' }, false, true],
      [{ kind: 'error', reason: 'other' }, true, true],
      // Nothing was turned on: another account answered in Google's window.
      [{ kind: 'error', reason: 'other-account' }, false, true],
    ];
    for (const [shown, on, enabled] of cases) {
      expect(switchOn(shown), shown.kind).toBe(on);
      expect(switchEnabled(shown), shown.kind).toBe(enabled);
    }
  });

  it('offers "Try again" after a declined permission or an error, only when signed in', () => {
    expect(offersRetry({ kind: 'declined' }, true)).toBe(true);
    expect(offersRetry({ kind: 'declined' }, false)).toBe(false);
    expect(offersRetry({ kind: 'error', reason: 'remote-full' }, true)).toBe(true);
    expect(offersRetry({ kind: 'synced', at: 1 }, true)).toBe(false);
    expect(offersRetry({ kind: 'off' }, true)).toBe(false);
  });

  it('names one translation key per state', () => {
    expect(statusKey({ kind: 'needs-sign-in' })).toBe('needsSignIn');
    expect(statusKey({ kind: 'turned-off' })).toBe('turnedOff');
    expect(statusKey({ kind: 'synced', at: 1 })).toBe('synced');
    expect(statusKey({ kind: 'synced', at: null })).toBe('syncedNoTime');
    expect(statusKey({ kind: 'error', reason: 'newer-app' })).toBe('newerApp');
    expect(statusKey({ kind: 'error', reason: 'remote-full' })).toBe('remoteFull');
    expect(statusKey({ kind: 'error', reason: 'other-account' })).toBe('otherAccount');
    expect(statusKey({ kind: 'error', reason: 'other' })).toBe('other');
    expect(statusKey({ kind: 'offline' })).toBe('offline');
  });

  it('says when in the reader’s language', () => {
    const at = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(formatSyncedAt(at, 'en', 'UTC')).toContain('2026');
    expect(formatSyncedAt(at, 'de', 'UTC')).toContain('12:00');
  });
});

describe('the end-to-end stand-in for Google’s consent to drive.appdata', () => {
  const SIM = 'http://localhost:5206';
  const APPDATA = 'https://www.googleapis.com/auth/drive.appdata';

  /** A fetch that answers the simulator's consent with `answer`, and every other request with 200; records what it saw. */
  function stubFetch(answer: 'granted' | 'declined' | 'bad-token') {
    const seen: string[] = [];
    const fetchStub = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === `${SIM}/__sim/consent`) {
        seen.push(`consent ${String(init?.body)}`);
        return Promise.resolve(new Response(JSON.stringify({ result: answer }), { status: 200 }));
      }
      seen.push(`drive ${url}`);
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchStub);
    return seen;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('grantScope asks the simulator for the current token, counts a window, and then the token carries the scope', async () => {
    const seen = stubFetch('granted');
    const auth = new FakeAuth({ signedIn: true });
    const scopes = simulatorScopes(auth, SIM);
    expect(scopes.auth.hasScope(APPDATA)).toBe(false);
    await scopes.auth.grantScope(APPDATA);
    expect(scopes.windowsOpened()).toBe(1);
    expect(scopes.auth.hasScope(APPDATA)).toBe(true);
    expect(seen).toEqual([`consent ${JSON.stringify({ token: auth.token(), scope: APPDATA })}`]);
    // A new token (a later sign-in) does not carry it unless the scope is kept.
    auth.grant();
    expect(scopes.auth.hasScope(APPDATA)).toBe(false);
  });

  it('a declining account: grantScope rejects as a closed window, and the scope stays missing', async () => {
    stubFetch('declined');
    const auth = new FakeAuth({ signedIn: true });
    const scopes = simulatorScopes(auth, SIM);
    await expect(scopes.auth.grantScope(APPDATA)).rejects.toBeInstanceOf(AuthCancelledError);
    expect(scopes.auth.hasScope(APPDATA)).toBe(false);
  });

  it('signed out: grantScope rejects with RemoteAuthError and opens no window', async () => {
    const seen = stubFetch('granted');
    const scopes = simulatorScopes(new FakeAuth(), SIM);
    await expect(scopes.auth.grantScope(APPDATA)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(scopes.windowsOpened()).toBe(0);
    expect(seen).toEqual([]);
    expect(scopes.auth.hasScope(APPDATA)).toBe(false);
  });

  it('kept at sign-in: a new token carries the scope, the simulator is asked once before its first request', async () => {
    const seen = stubFetch('granted');
    const auth = new FakeAuth({ signedIn: true });
    const scopes = simulatorScopes(auth, SIM);
    scopes.auth.askAtSignIn(APPDATA, true);
    auth.grant();
    expect(scopes.auth.hasScope(APPDATA)).toBe(true);
    const token = auth.token();
    const headers = { Authorization: `Bearer ${token}` };
    await scopes.fetch(`${SIM}/drive/v3/files?spaces=appDataFolder`, { headers });
    await scopes.fetch(`${SIM}/drive/v3/files?spaces=appDataFolder`, { headers });
    expect(seen).toEqual([
      `consent ${JSON.stringify({ token, scope: APPDATA })}`,
      `drive ${SIM}/drive/v3/files?spaces=appDataFolder`,
      `drive ${SIM}/drive/v3/files?spaces=appDataFolder`,
    ]);
    expect(scopes.windowsOpened()).toBe(0);
  });

  it('kept at sign-in by a declining account: Drive’s 403 for a missing scope, and nothing reaches the folder', async () => {
    const seen = stubFetch('declined');
    const auth = new FakeAuth({ signedIn: true });
    const scopes = simulatorScopes(auth, SIM);
    scopes.auth.askAtSignIn(APPDATA, true);
    const res = await scopes.fetch(`${SIM}/drive/v3/files?spaces=appDataFolder`, { headers: { Authorization: `Bearer ${auth.token()}` } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { errors: { reason: string }[] } }).error.errors[0]?.reason).toBe('insufficientPermissions');
    expect(seen.filter((s) => s.startsWith('drive '))).toEqual([]);
    expect(scopes.auth.hasScope(APPDATA)).toBe(false);
  });
});
