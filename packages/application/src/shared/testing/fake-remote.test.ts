// The scripting knobs of FakeAuth and MemoryRemoteStore that the core's tests
// rely on, beyond the contracts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthCancelledError } from '../ports/auth';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError } from '../ports/remote-store';
import { DEFAULT_ACCOUNT, FakeAuth } from './fake-auth';
import { MemoryRemoteStore } from './memory-remote-store';

const utf8 = (s: string) => new TextEncoder().encode(s);
const HOUR = 3_600_000;

describe('FakeAuth scripting', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('grants by default, with the default account and a one-hour token', async () => {
    const auth = new FakeAuth();
    await auth.signIn();
    expect(auth.getState()).toEqual({ status: 'signed-in', account: DEFAULT_ACCOUNT, expiresAt: 1_000_000 + HOUR });
    expect(auth.token()).toBe('fake-token-1');
    expect(auth.windowsOpened).toBe(1);
  });

  it('numbers its tokens after the given prefix, so two accounts never share a token', () => {
    const ada = new FakeAuth({ signedIn: true });
    const bob = new FakeAuth({ signedIn: true, tokenPrefix: 'bob-token-' });
    expect(ada.token()).toBe('fake-token-1');
    expect(bob.token()).toBe('bob-token-1');
    bob.grant();
    expect(bob.token()).toBe('bob-token-2');
  });

  it('starts signed in when asked, without counting a window', () => {
    const auth = new FakeAuth({ signedIn: true, lifetimeMs: 120_000 });
    expect(auth.getState().status).toBe('signed-in');
    expect(auth.windowsOpened).toBe(0);
  });

  it('answers sign-ins from the queue in order, then grants', async () => {
    const other = { email: 'b@example.test', name: null };
    const auth = new FakeAuth().cancelNextSignIn().failNextSignIn(new Error('popup blocked')).nextSignIn({ kind: 'grant', account: other, lifetimeMs: 120_000 });
    await expect(auth.signIn()).rejects.toBeInstanceOf(AuthCancelledError);
    await expect(auth.signIn()).rejects.toThrow('popup blocked');
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    await auth.signIn();
    expect(auth.getState()).toEqual({ status: 'signed-in', account: other, expiresAt: 1_120_000 });
    expect(auth.windowsOpened).toBe(3);
  });

  it('holds a window open until the test grants or cancels it; a second signIn joins it', async () => {
    const auth = new FakeAuth().holdNextSignIn();
    const first = auth.signIn();
    const second = auth.signIn();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(auth.getState()).toEqual({ status: 'signing-in' });
    expect(auth.windowsOpened).toBe(1);
    auth.pendingSignIn?.grant();
    await Promise.all([first, second]);
    expect(auth.getState().status).toBe('signed-in');
    expect(auth.pendingSignIn).toBeNull();
  });

  it('grant() signs in with no window; expire() ends the token now; revoke() signs out', () => {
    const auth = new FakeAuth();
    const states: string[] = [];
    auth.onState((s) => states.push(s.status));
    auth.grant();
    expect(auth.token()).not.toBeNull();
    auth.expire();
    expect(auth.getState()).toEqual({ status: 'expired', account: DEFAULT_ACCOUNT });
    expect(auth.token()).toBeNull();
    auth.grant();
    expect(auth.token()).toBe('fake-token-2');
    auth.revoke();
    expect(auth.getState()).toEqual({ status: 'signed-out' });
    expect(states).toEqual(['signed-in', 'expired', 'signed-in', 'signed-out']);
    expect(auth.windowsOpened).toBe(0);
  });

  it('counts listeners, so a test can check none is left behind', () => {
    const auth = new FakeAuth();
    const off = auth.onState(() => {});
    expect(auth.listenerCount).toBe(1);
    off();
    expect(auth.listenerCount).toBe(0);
  });
});

describe('MemoryRemoteStore scripting', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('needs a token when given an auth, and works again once signed in', async () => {
    const auth = new FakeAuth();
    const store = new MemoryRemoteStore({ auth });
    await expect(store.list()).rejects.toBeInstanceOf(RemoteAuthError);
    auth.grant();
    expect(await store.list()).toEqual([]);
    auth.expire();
    await expect(store.create('P.texproj', utf8('p'))).rejects.toBeInstanceOf(RemoteAuthError);
    expect(store.files()).toEqual([]);
  });

  it('fails the next calls only with failNext, every call with failWith', async () => {
    const store = new MemoryRemoteStore().failNext('network', 2).failNext('quota');
    await expect(store.list()).rejects.toBeInstanceOf(RemoteNetworkError);
    await expect(store.list()).rejects.toBeInstanceOf(RemoteNetworkError);
    await expect(store.create('P.texproj', utf8('p'))).rejects.toBeInstanceOf(RemoteQuotaError);
    const meta = await store.create('P.texproj', utf8('p'));
    store.failWith('not-found');
    await expect(store.download(meta.remoteId)).rejects.toBeInstanceOf(RemoteNotFoundError);
    await expect(store.list()).rejects.toBeInstanceOf(RemoteNotFoundError);
    store.failWith(null);
    expect((await store.download(meta.remoteId)).bytes).toEqual(utf8('p'));
  });

  it('records every call with its outcome, and counts uploads', async () => {
    const store = new MemoryRemoteStore();
    const meta = await store.create('P.texproj', utf8('one'));
    await store.update(meta.remoteId, utf8('two'), meta.revision);
    await store.update(meta.remoteId, utf8('stale'), meta.revision);
    store.failNext('network');
    await store.list().catch(() => {});
    await store.rename(meta.remoteId, 'Q.texproj');
    await store.download('missing').catch(() => {});
    expect(store.calls.map((c) => [c.op, c.outcome])).toEqual([
      ['create', 'ok'],
      ['update', 'ok'],
      ['update', 'stale'],
      ['list', 'network'],
      ['rename', 'ok'],
      ['download', 'not-found'],
    ]);
    expect(store.calls[1]?.bytes).toEqual(utf8('two'));
    expect(store.calls[2]?.expectedRevision).toBe(meta.revision);
    expect(store.uploads).toBe(2);
  });

  it('changes the remote behind the caller: seed, writeBehind, renameBehind, removeBehind', async () => {
    const store = new MemoryRemoteStore();
    const seeded = store.seed('Other device.texproj', utf8('theirs'));
    expect(await store.list()).toEqual([seeded]);
    const moved = store.writeBehind(seeded.remoteId, utf8('theirs, again'));
    expect(moved.revision).not.toBe(seeded.revision);
    expect(store.renameBehind(seeded.remoteId, 'Renamed.texproj').name).toBe('Renamed.texproj');
    store.removeBehind(seeded.remoteId);
    await expect(store.download(seeded.remoteId)).rejects.toBeInstanceOf(RemoteNotFoundError);
    expect(store.file(seeded.remoteId)).toMatchObject({ trashed: true, bytes: utf8('theirs, again') });
    expect(store.calls.map((c) => c.op)).toEqual(['list', 'download']);
    expect(store.uploads).toBe(0);
  });

  it('holds calls while paused', async () => {
    const store = new MemoryRemoteStore();
    store.pause();
    let done = false;
    const p = store.create('P.texproj', utf8('p')).then(() => {
      done = true;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false);
    expect(store.inFlight).toBe(1);
    expect(store.files()).toEqual([]);
    store.resume();
    await p;
    expect(store.inFlight).toBe(0);
    expect(store.files()).toHaveLength(1);
  });

  it('waits delayMs on fake timers, and stamps modifiedAt from its clock', async () => {
    vi.useFakeTimers({ now: 50_000 });
    const store = new MemoryRemoteStore({ delayMs: 300 });
    let meta: { modifiedAt: number } | null = null;
    const p = store.create('P.texproj', utf8('p')).then((m) => {
      meta = m;
    });
    await vi.advanceTimersByTimeAsync(299);
    expect(meta).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(meta).toMatchObject({ modifiedAt: 50_300 });
  });
});
