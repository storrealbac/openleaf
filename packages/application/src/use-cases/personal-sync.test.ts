import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_PERSONAL_DATA, TAG_COLORS, withProjectsArchived, withProjectsTagged, withTag, withTagChanged, withoutTag, type PersonalData } from '@core/domain';
import type { App, Ports } from '../index';
import type { Account } from '../shared/ports/auth';
import { RemoteNetworkError } from '../shared/ports/remote-store';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakePersonalCloud,
  FakePersonalRemote,
  FakeReferenceSource,
  FakeSharing,
  MemoryOrganizationDevice,
  MemoryPersonalSyncStore,
  MemoryPersonalWordsDevice,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
} from '../testing/index';
import { createApp } from './create-app';
import { PERSONAL_SYNC_DEBOUNCE_MS, PERSONAL_SYNC_PULL_MS, PERSONAL_SYNC_RETRY_MS } from './personal-sync';

const RED = TAG_COLORS[1] ?? '';
const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const BOB: Account = { email: 'bob@example.test', name: 'Bob Babbage' };

interface Device {
  app: App;
  ports: Ports;
  auth: FakeAuth;
  remote: FakePersonalRemote;
  store: MemoryPersonalSyncStore;
  organization: MemoryOrganizationDevice;
  words: MemoryPersonalWordsDevice;
}

let tokenPrefix = 0;

/** One browser of one account on a shared cloud. `store` and the device stores may be shared to stand for a reload. */
function device(cloud: FakePersonalCloud, opts: { signedIn?: boolean; account?: Account; granted?: boolean; store?: MemoryPersonalSyncStore; organization?: MemoryOrganizationDevice; words?: MemoryPersonalWordsDevice } = {}): Device {
  const auth = new FakeAuth({ signedIn: opts.signedIn ?? true, account: opts.account ?? ADA, tokenPrefix: `t${++tokenPrefix}-` });
  const remote = new FakePersonalRemote({ cloud, auth, granted: opts.granted ?? false });
  const store = opts.store ?? new MemoryPersonalSyncStore();
  const organization = opts.organization ?? new MemoryOrganizationDevice();
  const words = opts.words ?? new MemoryPersonalWordsDevice();
  let n = 0;
  const ports: Ports = {
    compiler: new FakeCompiler(),
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth,
    remote: new MemoryRemoteStore(),
    newId: () => `id${++n}`,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    now: () => Date.now(),
    organization: organization.tab(),
    personalWords: words.tab(),
    personalRemote: remote,
    personalSyncStore: store,
  };
  return { app: createApp(ports), ports, auth, remote, store, organization, words };
}

/** Lets timers (fake) and microtasks run for `ms`. */
async function run(ms = 50): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

async function data(d: Device): Promise<PersonalData> {
  return { organization: await d.ports.organization!.load(), words: await d.ports.personalWords!.words() };
}

const writes = (d: Device) => d.remote.calls.filter((c) => c.op === 'write').length;
const reads = (d: Device) => d.remote.calls.filter((c) => c.op === 'read').length;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('PersonalSync: the switch', () => {
  it('is off on a new device, and sends nothing', async () => {
    const d = device(new FakePersonalCloud());
    await run();
    expect(d.app.personalSync.state().status).toBe('off');
    await d.app.projects.organize((o) => withTag(o, { name: 'T', color: RED }, 't'));
    await run(PERSONAL_SYNC_DEBOUNCE_MS * 2);
    expect(d.remote.calls).toEqual([]);
  });

  it('turnOn, signed in: asks once, then merges and writes; the device\'s data reaches Drive; synced', async () => {
    const cloud = new FakePersonalCloud();
    const d = device(cloud);
    await d.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't1'), ['remote:F1'], 't1', true));
    await d.ports.personalWords!.add('Kubernetes');
    await run();
    await d.app.personalSync.turnOn();
    await run();
    expect(d.remote.calls.filter((c) => c.op === 'request')).toEqual([{ op: 'request', outcome: 'granted' }]);
    expect(cloud.read(ADA.email)?.organization.tagged).toEqual({ 'remote:F1': ['t1'] });
    expect(cloud.read(ADA.email)?.words).toEqual(['Kubernetes']);
    expect(d.app.personalSync.state().status).toBe('synced');
    expect(typeof d.app.personalSync.state().syncedAt).toBe('number');
    expect(d.remote.asking).toBe(true);
    // The choice is remembered on the device.
    expect((await d.store.load()).choice).toBe('on');
  });

  it('declined: state says so, nothing is sent to the folder, the device keeps working, and nothing asks again until turnOn', async () => {
    const cloud = new FakePersonalCloud();
    cloud.declines.add(ADA.email);
    const d = device(cloud);
    await d.app.personalSync.turnOn();
    await run();
    expect(d.app.personalSync.state().status).toBe('declined');
    expect(d.remote.calls).toEqual([{ op: 'request', outcome: 'declined' }]);
    expect(d.remote.asking).toBe(false);
    await d.app.projects.organize((o) => withTag(o, { name: 'Still works', color: RED }, 't'));
    await d.auth.signOut();
    d.auth.grant();
    await run(PERSONAL_SYNC_PULL_MS * 2);
    expect(d.remote.calls).toHaveLength(1);
    expect((await d.app.projects.load()).organization.tags.map((t) => t.name)).toEqual(['Still works']);
    // Turned on again: asked again.
    cloud.declines.delete(ADA.email);
    await d.app.personalSync.turnOn();
    await run();
    expect(d.remote.calls.filter((c) => c.op === 'request')).toHaveLength(2);
    expect(d.app.personalSync.state().status).toBe('synced');
  });

  it('turnOn whose window cannot open: error, the choice stays off', async () => {
    const d = device(new FakePersonalCloud());
    d.remote.failNextRequest();
    await d.app.personalSync.turnOn();
    expect(d.app.personalSync.state().status).toBe('error');
    expect((await d.store.load()).choice).toBe('off');
    d.app.personalSync.turnOff();
    expect(d.app.personalSync.state().status).toBe('off');
  });

  it('turnOn signed out: on, offline; the next sign-in asks with it and syncs', async () => {
    const cloud = new FakePersonalCloud();
    const d = device(cloud, { signedIn: false });
    await d.app.projects.organize((o) => withTag(o, { name: 'Later', color: RED }, 't'));
    await d.app.personalSync.turnOn();
    expect(d.app.personalSync.state().status).toBe('offline');
    expect(d.remote.calls).toEqual([]);
    expect(d.remote.asking).toBe(true);
    d.auth.grant();
    await run();
    expect(d.app.personalSync.state().status).toBe('synced');
    expect(cloud.read(ADA.email)?.organization.tags.map((t) => t.name)).toEqual(['Later']);
  });

  it('turnOff: stops, deletes nothing anywhere, and a change sends nothing', async () => {
    const cloud = new FakePersonalCloud();
    const d = device(cloud);
    await d.ports.personalWords!.add('kept');
    await d.app.personalSync.turnOn();
    await run();
    d.app.personalSync.turnOff();
    await run();
    const before = d.remote.calls.length;
    await d.ports.personalWords!.add('more');
    await run(PERSONAL_SYNC_PULL_MS * 2);
    expect(d.remote.calls.length).toBe(before);
    expect(d.app.personalSync.state().status).toBe('off');
    expect(d.remote.asking).toBe(false);
    expect(cloud.read(ADA.email)?.words).toEqual(['kept']);
    expect(await d.ports.personalWords!.words()).toEqual(['kept', 'more']);
  });

  it('remembered: a reload on the same device starts on and syncs once signed in', async () => {
    const cloud = new FakePersonalCloud();
    const first = device(cloud);
    await first.app.personalSync.turnOn();
    await run();
    const reload = device(cloud, { signedIn: false, granted: false, store: first.store, organization: first.organization, words: first.words });
    await run();
    expect(reload.remote.asking).toBe(true);
    expect(reload.app.personalSync.state().status).toBe('offline');
    reload.auth.grant();
    await run();
    expect(reload.app.personalSync.state().status).toBe('synced');
    expect(reload.remote.calls.some((c) => c.op === 'request')).toBe(false);
  });

  it('state() is the same object while nothing changed', async () => {
    const d = device(new FakePersonalCloud());
    await run();
    const a = d.app.personalSync.state();
    await run();
    expect(d.app.personalSync.state()).toBe(a);
  });
});

describe('PersonalSync: syncing', () => {
  async function on(cloud: FakePersonalCloud, opts: Parameters<typeof device>[1] = {}): Promise<Device> {
    const d = device(cloud, opts);
    await d.app.personalSync.turnOn();
    await run();
    return d;
  }

  it('two browsers of one account end with the same tags, archive and words after each changes something', async () => {
    const cloud = new FakePersonalCloud();
    const a = await on(cloud);
    const b = await on(cloud);
    await a.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 'a1'), ['remote:F1'], 'a1', true));
    await b.app.projects.organize((o) => withProjectsArchived(o, ['remote:F2'], true));
    await b.ports.personalWords!.add('Yjs');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    // a synced before b wrote; the pull brings b's changes to a.
    await run(PERSONAL_SYNC_PULL_MS);
    const da = await data(a);
    const db = await data(b);
    expect(da).toEqual(db);
    expect(da.organization.tagged).toEqual({ 'remote:F1': ['a1'] });
    expect(da.organization.archived).toEqual(['remote:F2']);
    expect(da.words).toEqual(['Yjs']);
  });

  it('two devices change the same tag offline: neither change is lost (renamed here, recoloured there)', async () => {
    const cloud = new FakePersonalCloud();
    const a = await on(cloud);
    await a.app.projects.organize((o) => withTag(o, { name: 'Draft', color: RED }, 't'));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const b = await on(cloud);
    expect((await data(b)).organization.tags).toEqual([{ id: 't', name: 'Draft', color: RED }]);
    a.remote.failNext(new RemoteNetworkError('down'), new RemoteNetworkError('down'));
    b.remote.failNext(new RemoteNetworkError('down'), new RemoteNetworkError('down'));
    await a.app.projects.organize((o) => withTagChanged(o, 't', { name: 'Final' }));
    await b.app.projects.organize((o) => withTagChanged(o, 't', { color: TAG_COLORS[6] ?? RED }));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(a.app.personalSync.state().status).toBe('offline');
    await run(PERSONAL_SYNC_RETRY_MS * 3);
    await run(PERSONAL_SYNC_PULL_MS * 2);
    for (const d of [a, b]) expect((await data(d)).organization.tags).toEqual([{ id: 't', name: 'Final', color: TAG_COLORS[6] }]);
  });

  it('a change syncs once after the debounce; the echo of writing the merge to the device starts no other sync', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    const before = { reads: reads(d), writes: writes(d) };
    await d.ports.personalWords!.add('alpha');
    await d.ports.personalWords!.add('beta');
    await run(PERSONAL_SYNC_DEBOUNCE_MS - 100);
    expect(reads(d)).toBe(before.reads);
    await run(200);
    expect(reads(d)).toBe(before.reads + 1);
    expect(writes(d)).toBe(before.writes + 1);
    // Another device's word arrives at the next pull; writing it here fires onChange, which must not sync again.
    cloud.writeBehind(ADA.email, { ...EMPTY_PERSONAL_DATA, words: ['alpha', 'beta', 'gamma'] });
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await d.ports.personalWords!.words()).toEqual(['alpha', 'beta', 'gamma']);
    const afterPull = { reads: reads(d), writes: writes(d) };
    await run(PERSONAL_SYNC_DEBOUNCE_MS * 3);
    expect({ reads: reads(d), writes: writes(d) }).toEqual(afterPull);
  });

  it('someone wrote first: the sync reads again and merges, losing neither', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    d.remote.writeFirstNext({ ...EMPTY_PERSONAL_DATA, words: ['theirs'] });
    await d.ports.personalWords!.add('mine');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(d.remote.calls.filter((c) => c.op === 'write').map((c) => c.outcome).slice(-2)).toEqual(['moved', 'saved']);
    expect(cloud.read(ADA.email)?.words).toEqual(['mine', 'theirs']);
    expect(await d.ports.personalWords!.words()).toEqual(['mine', 'theirs']);
    expect(d.app.personalSync.state().status).toBe('synced');
  });

  it('never two syncs at once', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    let inFlight = 0;
    let most = 0;
    const read = d.remote.read.bind(d.remote);
    d.remote.read = async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return await read();
      } finally {
        inFlight--;
      }
    };
    d.auth.grant();
    d.auth.grant();
    await d.ports.personalWords!.add('x');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 2_000);
    expect(most).toBe(1);
  });

  it('offline: nothing is lost, the state says offline, and the next chance syncs', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    d.remote.failNext(new RemoteNetworkError('down'));
    await d.ports.personalWords!.add('offline-word');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(d.app.personalSync.state().status).toBe('offline');
    expect(await d.ports.personalWords!.words()).toEqual(['offline-word']);
    await run(PERSONAL_SYNC_RETRY_MS + 100);
    expect(d.app.personalSync.state().status).toBe('synced');
    expect(cloud.read(ADA.email)?.words).toEqual(['offline-word']);
  });

  it('signed out: offline, no request; the sign-in syncs', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    d.auth.expire();
    const before = d.remote.calls.length;
    await d.ports.personalWords!.add('later');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(d.app.personalSync.state().status).toBe('offline');
    expect(d.remote.calls.length).toBe(before);
    d.auth.grant();
    await run();
    expect(cloud.read(ADA.email)?.words).toEqual(['later']);
  });

  it('a sync that fails half-way leaves the base as it was, and the next one merges correctly', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    await d.ports.personalWords!.add('a');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const base = JSON.stringify(d.store.record);
    // Here 'a' is removed; on another computer 'b' is added. This sync fails (Drive unreachable).
    cloud.writeBehind(ADA.email, { ...EMPTY_PERSONAL_DATA, words: ['a', 'b'] });
    d.remote.failNext(new RemoteNetworkError('down'));
    await d.ports.personalWords!.remove('a');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(JSON.stringify(d.store.record)).toBe(base);
    await run(PERSONAL_SYNC_RETRY_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual(['b']);
    expect(await d.ports.personalWords!.words()).toEqual(['b']);
  });

  it('local: keys stay on the device and never reach Drive; once the project is in Drive, its key syncs', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    await d.app.projects.organize((o) => withProjectsArchived(withProjectsTagged(withTag(o, { name: 'T', color: RED }, 't'), ['local:p1'], 't', true), ['local:p2'], true));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const json = JSON.stringify(cloud.docs.get(ADA.email)?.json);
    expect(json).not.toContain('local:');
    expect((await data(d)).organization.tagged).toEqual({ 'local:p1': ['t'] });
    expect((await data(d)).organization.archived).toEqual(['local:p2']);
    await d.ports.organization!.update((o) => ({ ...o, tagged: { 'remote:F9': ['t'] } }));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.organization.tagged).toEqual({ 'remote:F9': ['t'] });
  });

  it('a document from a newer version of the app: error, left alone, never overwritten', async () => {
    const cloud = new FakePersonalCloud();
    cloud.writeBehind(ADA.email, { format: 99, organization: {}, words: ['future'] });
    const d = await on(cloud);
    expect(d.app.personalSync.state()).toMatchObject({ status: 'error', reason: 'newer-app' });
    expect(cloud.docs.get(ADA.email)?.json).toEqual({ format: 99, organization: {}, words: ['future'] });
    expect(writes(d)).toBe(0);
  });

  it('the permission taken back: declined, and nothing asks again', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    d.remote.revoke();
    await d.ports.personalWords!.add('x');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(d.app.personalSync.state().status).toBe('declined');
    expect(d.remote.calls.filter((c) => c.op === 'request')).toHaveLength(1);
  });

  it('another account on the device: the base of the first is not used, so nothing is deleted from the second\'s document', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    await d.ports.personalWords!.add('ada-word');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    cloud.writeBehind(BOB.email, { ...EMPTY_PERSONAL_DATA, words: ['ada-word', 'bob-word'] });
    // Ada removes her word, then Bob signs in on this device.
    d.remote.failNext(new RemoteNetworkError('down'));
    await d.ports.personalWords!.remove('ada-word');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.auth.signOut();
    d.remote.askAtSignIn(true);
    d.auth.grant(BOB);
    await run();
    // With Ada's base, Bob's 'ada-word' would have looked removed here; without it the merge is a union.
    expect(cloud.read(BOB.email)?.words).toEqual(['ada-word', 'bob-word']);
  });

  it('a change made during a sync is kept on the device and goes to Drive next', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    cloud.writeBehind(ADA.email, { ...EMPTY_PERSONAL_DATA, words: ['from-drive'] });
    const write = d.remote.write.bind(d.remote);
    let once = true;
    d.remote.write = async (value, revision) => {
      if (once) {
        once = false;
        await d.ports.organization!.update((o) => withTag(o, { name: 'During', color: RED }, 'during'));
      }
      return write(value, revision);
    };
    await d.ports.personalWords!.add('mine');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect((await data(d)).organization.tags.map((t) => t.id)).toEqual(['during']);
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.organization.tags.map((t) => t.id)).toEqual(['during']);
    expect(cloud.read(ADA.email)?.words).toEqual(['from-drive', 'mine']);
  });

  it('a change whose debounce ends during a slow sync goes to Drive right after it, not at the next pull', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    const write = d.remote.write.bind(d.remote);
    d.remote.write = async (value, revision) => {
      await new Promise((resolve) => setTimeout(resolve, PERSONAL_SYNC_DEBOUNCE_MS * 3));
      return write(value, revision);
    };
    await d.ports.personalWords!.add('first');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.ports.personalWords!.add('second');
    await run(PERSONAL_SYNC_DEBOUNCE_MS * 8);
    expect(cloud.read(ADA.email)?.words).toEqual(['first', 'second']);
    expect(d.app.personalSync.state().status).toBe('synced');
  });

  it('a tag deleted on one device and renamed on the other stays, renamed, on both', async () => {
    const cloud = new FakePersonalCloud();
    const a = await on(cloud);
    await a.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Old', color: RED }, 't'), ['remote:F1'], 't', true));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const b = await on(cloud);
    await a.app.projects.organize((o) => withoutTag(o, 't'));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await b.app.projects.organize((o) => withTagChanged(o, 't', { name: 'New' }));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await run(PERSONAL_SYNC_PULL_MS);
    for (const d of [a, b]) {
      const o = (await data(d)).organization;
      expect(o.tags.map((t) => t.name)).toEqual(['New']);
      expect(o.tagged).toEqual({ 'remote:F1': ['t'] });
    }
  });
});
