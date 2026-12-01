// The M3b scripting knobs of FakeCrypto, FakeSharing, MemoryRemoteStore,
// MemoryProjectStore, the memory document's presence and FakeAuth, beyond
// their contracts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoUnavailableError } from '../shared/ports/crypto';
import { RemoteAuthError } from '../shared/ports/remote-store';
import { FakeAuth } from '../shared/testing/fake-auth';
import { FakeCrypto } from '../shared/testing/fake-crypto';
import { FakeSharing } from './fake-sharing';
import { MemoryProjectDocumentPort } from '../shared/testing/memory-project-document';
import { MemoryProjectStore } from '../shared/testing/memory-project-store';
import { MemoryRemoteStore } from '../shared/testing/memory-remote-store';

const utf8 = (s: string) => new TextEncoder().encode(s);

describe('FakeCrypto knobs', () => {
  it('gives each instance its own device key unless two name the same device', async () => {
    const a = await new FakeCrypto().deviceKey();
    const b = await new FakeCrypto().deviceKey();
    expect(a).not.toEqual(b);
    const tab1 = new FakeCrypto({ device: 'laptop' });
    const tab2 = new FakeCrypto({ device: 'laptop' });
    expect(await tab1.deviceKey()).toEqual(await tab2.deviceKey());
    expect(await tab2.verify(await tab1.deviceKey(), await tab1.sign(utf8('x')), utf8('x'))).toBe(true);
  });

  it('draws the same random bytes for the same seed, different ones by default', () => {
    expect(new FakeCrypto({ seed: 7 }).randomBytes(16)).toEqual(new FakeCrypto({ seed: 7 }).randomBytes(16));
    expect(new FakeCrypto().randomBytes(16)).not.toEqual(new FakeCrypto().randomBytes(16));
  });

  it('counts calls and nonce reuse', async () => {
    const c = new FakeCrypto();
    const key = new Uint8Array(32);
    const nonce = new Uint8Array(12);
    const sealed = await c.encrypt(key, nonce, utf8('a'), new Uint8Array(0));
    await c.encrypt(key, nonce, utf8('b'), new Uint8Array(0));
    await c.decrypt(key, nonce, sealed, utf8('other')).catch(() => undefined);
    expect([c.encryptions, c.nonceReuses, c.decryptions, c.decryptFailures]).toEqual([2, 1, 1, 1]);
  });

  it('stands in for a browser without the algorithms', async () => {
    const c = new FakeCrypto({ unavailable: true });
    await expect(c.deviceKey()).rejects.toBeInstanceOf(CryptoUnavailableError);
    await expect(c.encrypt(new Uint8Array(32), new Uint8Array(12), utf8('x'), utf8(''))).rejects.toBeInstanceOf(CryptoUnavailableError);
    await expect(c.sign(utf8('x'))).rejects.toBeInstanceOf(CryptoUnavailableError);
    expect(await c.verify(new Uint8Array(32), new Uint8Array(64), utf8('x'))).toBe(false);
    expect(await c.sha256Hex(utf8('abc'))).toMatch(/^ba7816bf/);
  });

  it('settles on microtasks only, so fake timers never hold it', async () => {
    vi.useFakeTimers();
    try {
      const c = new FakeCrypto();
      const key = await c.deviceKey();
      expect(await c.verify(key, await c.sign(utf8('t')), utf8('t'))).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('FakeSharing knobs', () => {
  it('owns an unknown file by default, records calls, and tells onGrant', async () => {
    const granted: string[] = [];
    const s = new FakeSharing({ onGrant: (id) => granted.push(id) });
    expect((await s.people('remote-1')).map((p) => p.role)).toEqual(['owner']);
    await s.invite('remote-1', 'bob@example.test', 'viewer');
    s.nextChooser('cancel');
    expect(await s.requestAccess('remote-9')).toBe('cancelled');
    expect(await s.requestAccess('remote-9')).toBe('granted');
    expect(granted).toEqual(['remote-9']);
    expect(s.choosersOpened).toBe(2);
    expect(s.calls.map((c) => [c.op, c.outcome])).toEqual([
      ['people', 'ok'],
      ['invite', 'ok'],
      ['requestAccess', 'cancelled'],
      ['requestAccess', 'ok'],
    ]);
  });

  it('fails the next calls, and denies changes when told to', async () => {
    const s = new FakeSharing();
    s.failNext('network');
    await expect(s.people('f')).rejects.toThrow();
    s.failWith('denied');
    expect(await s.people('f')).toHaveLength(1);
    await expect(s.invite('f', 'x@example.test', 'editor')).rejects.toThrow();
    s.failWith(null);
    s.setCanShare('f', false);
    await expect(s.invite('f', 'x@example.test', 'editor')).rejects.toThrow();
    expect(s.peopleOf('f')).toHaveLength(1);
  });
});

describe('MemoryRemoteStore canEdit', () => {
  it('defaults to editable; a read-only file says so and refuses writes, recorded as read-only', async () => {
    const remote = new MemoryRemoteStore();
    const meta = await remote.create('P.texproj', utf8('p'));
    expect(meta.canEdit).toBe(true);
    remote.setCanEdit(meta.remoteId, false);
    expect((await remote.download(meta.remoteId)).meta.canEdit).toBe(false);
    await expect(remote.update(meta.remoteId, utf8('q'), meta.revision)).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(remote.rename(meta.remoteId, 'Q')).rejects.toBeInstanceOf(RemoteAuthError);
    expect(remote.calls.map((c) => c.outcome)).toEqual(['ok', 'ok', 'read-only', 'read-only']);
    expect(remote.uploads).toBe(1);
    const shared = remote.seed('S.texproj', utf8('s'), { canEdit: false });
    expect(shared.canEdit).toBe(false);
  });
});

describe('MemoryProjectStore link and access', () => {
  it('derives meta.remoteId from remote on save', async () => {
    const store = new MemoryProjectStore();
    const remote = { remoteId: 'drive-1', revision: 'r', syncedAt: 1, syncedFingerprint: 'f', canEdit: true };
    await store.save({ meta: { id: 'p', name: 'P', updatedAt: 1, sizeBytes: 1, remoteId: null }, state: utf8('s'), blobs: new Map(), aux: new Map(), prefetch: [], remote, access: null, compile: { stopOnFirstError: false, draft: false } });
    expect((await store.list())[0]?.remoteId).toBe('drive-1');
  });
});

describe('MemoryProjectDocumentPort presence', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 5_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('setPath publishes the cursor file; renewals keep a forwarded peer alive', async () => {
    const port = new MemoryProjectDocumentPort();
    const a = port.create({ name: 'P', mainFile: 'main.tex', engine: 'pdflatex' });
    const b = port.decode(a.encode());
    a.presence.onLocalUpdate((u) => b.presence.applyRemote(u));
    a.presence.setPath('main.tex');
    expect(b.presence.peers()).toEqual([]);
    a.presence.setUser({ name: 'Ada', color: '#d9480f' });
    a.presence.setPath('chapters/one.tex');
    expect(b.presence.peers()).toEqual([{ id: a.presence.id, user: { name: 'Ada', color: '#d9480f' }, path: 'chapters/one.tex' }]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(b.presence.peers()).toHaveLength(1);
    a.destroy();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(b.presence.peers()).toEqual([]);
    b.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('takes its clock from the now option', () => {
    let now = 0;
    const port = new MemoryProjectDocumentPort({ now: () => now });
    const a = port.create({ name: 'P', mainFile: 'main.tex', engine: 'pdflatex' });
    const b = port.decode(a.encode());
    a.presence.onLocalUpdate((u) => b.presence.applyRemote(u));
    a.presence.setUser({ name: 'Ada', color: '#d9480f' });
    now = 31_000;
    vi.advanceTimersByTime(3_000);
    // At the check with now 31,000, b drops a (31 s of silence by that clock),
    // then a's renewal, due by the same clock, brings it back.
    expect(b.presence.peers()).toHaveLength(1);
    a.destroy();
    now = 70_000;
    vi.advanceTimersByTime(3_000);
    expect(b.presence.peers()).toEqual([]);
    b.destroy();
  });
});

describe('FakeAuth prepare', () => {
  it('counts the calls and changes nothing else', () => {
    const auth = new FakeAuth();
    auth.prepare();
    auth.prepare();
    expect(auth.prepared).toBe(2);
    expect(auth.windowsOpened).toBe(0);
    expect(auth.getState()).toEqual({ status: 'signed-out' });
  });
});
