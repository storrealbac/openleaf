import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthCancelledError, type Account, type AuthPort, type AuthState } from '../../ports/auth';

/**
 * What the auth suite needs beyond the port: a way to script what the
 * provider's sign-in window does, and to count the windows opened. For the
 * Google adapter, a stand-in for Google's script does both.
 */
export interface AuthHarness {
  auth: AuthPort;
  /** The next sign-in window grants a token for `account`, valid `lifetimeMs` from now. */
  grantNext(account: Account, lifetimeMs: number): void;
  /** The user closes the next sign-in window. */
  cancelNext(): void;
  /** Sign-in windows opened so far. */
  windowsOpened(): number;
}

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const GRACE: Account = { email: 'grace@example.test', name: null };
const HOUR = 3_600_000;
const MARGIN = 60_000;

function record(auth: AuthPort): AuthState[] {
  const states: AuthState[] = [];
  auth.onState((s) => states.push(s));
  return states;
}

function signedIn(auth: AuthPort): Extract<AuthState, { status: 'signed-in' }> {
  const s = auth.getState();
  if (s.status !== 'signed-in') throw new Error(`expected signed-in, got ${s.status}`);
  return s;
}

/**
 * Registers the AuthPort contract. Every AuthPort adapter must pass it.
 *
 * The suite installs Vitest fake timers (Date included) before calling
 * `factory`, so the adapter must take time from Date.now and its timers from
 * setTimeout/setInterval. `factory` is called once per test and must return a
 * signed-out adapter.
 */
export function authContract(factory: () => AuthHarness | Promise<AuthHarness>): void {
  describe('AuthPort contract', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: 1_700_000_000_000 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('starts signed out, with no token and no window opened, and opens none by itself', async () => {
      const h = await factory();
      expect(h.auth.getState()).toEqual({ status: 'signed-out' });
      expect(h.auth.token()).toBeNull();
      await vi.advanceTimersByTimeAsync(2 * HOUR);
      expect(h.windowsOpened()).toBe(0);
      expect(h.auth.getState()).toEqual({ status: 'signed-out' });
    });

    it('signs in: signing-in before signIn returns, then signed-in with the account, its expiry and a token', async () => {
      const h = await factory();
      const states = record(h.auth);
      h.grantNext(ADA, HOUR);
      const started = Date.now();
      const p = h.auth.signIn();
      expect(h.auth.getState()).toEqual({ status: 'signing-in' });
      expect(h.auth.token()).toBeNull();
      await p;
      const s = signedIn(h.auth);
      expect(s.account).toEqual(ADA);
      expect(s.expiresAt).toBeLessThanOrEqual(started + HOUR);
      expect(s.expiresAt).toBeGreaterThan(started + HOUR - MARGIN);
      expect(typeof h.auth.token()).toBe('string');
      expect(h.auth.token()).not.toBe('');
      expect(h.windowsOpened()).toBe(1);
      expect(states.map((x) => x.status)).toEqual(['signing-in', 'signed-in']);
    });

    it('rejects with AuthCancelledError when the user closes the window, back to signed out', async () => {
      const h = await factory();
      const states = record(h.auth);
      h.cancelNext();
      await expect(h.auth.signIn()).rejects.toBeInstanceOf(AuthCancelledError);
      expect(h.auth.getState()).toEqual({ status: 'signed-out' });
      expect(h.auth.token()).toBeNull();
      expect(states.map((x) => x.status)).toEqual(['signing-in', 'signed-out']);
      expect(h.windowsOpened()).toBe(1);
    });

    it('becomes expired at the moment it stops handing out the token, 60 seconds before its end, with no call on the port', async () => {
      const h = await factory();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      const { expiresAt } = signedIn(h.auth);
      const states = record(h.auth);
      await vi.advanceTimersByTimeAsync(expiresAt - MARGIN - Date.now() - 1);
      expect(h.auth.token()).not.toBeNull();
      expect(h.auth.getState().status).toBe('signed-in');
      expect(states).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      // Told by the port's own timer: a screen that shows the account and one that needs the token agree.
      expect(states).toEqual([{ status: 'expired', account: ADA }]);
      expect(h.auth.token()).toBeNull();
      expect(h.auth.getState()).toEqual({ status: 'expired', account: ADA });
      expect(h.windowsOpened()).toBe(1);
    });

    it('stays expired past the token\'s end, keeping the account, telling listeners once, opening no window', async () => {
      const h = await factory();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      const { expiresAt } = signedIn(h.auth);
      const states = record(h.auth);
      await vi.advanceTimersByTimeAsync(expiresAt - Date.now() + 1);
      expect(states).toEqual([{ status: 'expired', account: ADA }]);
      expect(h.auth.getState()).toEqual({ status: 'expired', account: ADA });
      expect(h.auth.token()).toBeNull();
      await vi.advanceTimersByTimeAsync(2 * HOUR);
      expect(h.windowsOpened()).toBe(1);
      expect(states).toHaveLength(1);
    });

    it('signs in again after expiry, with a new expiry and a token', async () => {
      const h = await factory();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      await vi.advanceTimersByTimeAsync(HOUR + 1);
      expect(h.auth.getState().status).toBe('expired');
      h.grantNext(ADA, HOUR);
      const again = Date.now();
      await h.auth.signIn();
      const s = signedIn(h.auth);
      expect(s.account).toEqual(ADA);
      expect(s.expiresAt).toBeGreaterThan(again + HOUR - MARGIN);
      expect(h.auth.token()).not.toBeNull();
      expect(h.windowsOpened()).toBe(2);
    });

    it('goes back to expired, account kept, when the user cancels signing in again', async () => {
      const h = await factory();
      h.grantNext(GRACE, HOUR);
      await h.auth.signIn();
      await vi.advanceTimersByTimeAsync(HOUR + 1);
      h.cancelNext();
      await expect(h.auth.signIn()).rejects.toBeInstanceOf(AuthCancelledError);
      expect(h.auth.getState()).toEqual({ status: 'expired', account: GRACE });
      expect(h.auth.token()).toBeNull();
    });

    it('signs out: no token, listeners told, and no expiry fires later', async () => {
      const h = await factory();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      const states = record(h.auth);
      await h.auth.signOut();
      expect(h.auth.getState()).toEqual({ status: 'signed-out' });
      expect(h.auth.token()).toBeNull();
      await vi.advanceTimersByTimeAsync(2 * HOUR);
      expect(states).toEqual([{ status: 'signed-out' }]);
      await expect(h.auth.signOut()).resolves.toBeUndefined();
      expect(states).toHaveLength(1);
      expect(h.windowsOpened()).toBe(1);
    });

    it('signs out from expired', async () => {
      const h = await factory();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      await vi.advanceTimersByTimeAsync(HOUR + 1);
      await h.auth.signOut();
      expect(h.auth.getState()).toEqual({ status: 'signed-out' });
    });

    it('prepare opens no window, leaves the state as it was, never throws, and may be called many times', async () => {
      const h = await factory();
      const states = record(h.auth);
      expect(() => {
        h.auth.prepare();
        h.auth.prepare();
        h.auth.prepare();
      }).not.toThrow();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(h.auth.getState()).toEqual({ status: 'signed-out' });
      expect(h.auth.token()).toBeNull();
      expect(h.windowsOpened()).toBe(0);
      expect(states).toEqual([]);
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      const before = h.auth.getState();
      h.auth.prepare();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.auth.getState()).toEqual(before);
      expect(h.windowsOpened()).toBe(1);
    });

    it('signs in with a prepare before it and without one', async () => {
      const prepared = await factory();
      prepared.auth.prepare();
      await vi.advanceTimersByTimeAsync(1_000);
      prepared.grantNext(ADA, HOUR);
      await prepared.auth.signIn();
      expect(signedIn(prepared.auth).account).toEqual(ADA);
      expect(prepared.windowsOpened()).toBe(1);

      const cold = await factory();
      cold.grantNext(GRACE, HOUR);
      await cold.auth.signIn();
      expect(signedIn(cold.auth).account).toEqual(GRACE);
      expect(cold.windowsOpened()).toBe(1);
    });

    it('stops calling a listener once it unsubscribes', async () => {
      const h = await factory();
      const states: AuthState[] = [];
      const off = h.auth.onState((s) => states.push(s));
      off();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      expect(states).toEqual([]);
    });

    it('does not let callers change the account through the returned state', async () => {
      const h = await factory();
      h.grantNext(ADA, HOUR);
      await h.auth.signIn();
      signedIn(h.auth).account.email = 'changed@example.test';
      expect(signedIn(h.auth).account).toEqual(ADA);
    });
  });
}
