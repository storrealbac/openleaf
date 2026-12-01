import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_PERSONAL_DATA, TAG_COLORS, visibleProjects, withProjectsArchived, withProjectsTagged, withProjectsTrashed, withTag, withTagChanged, withoutTag, type ListFilter, type PersonalData } from '@core/domain';
import type { App, Ports } from '../index';
import { AuthOtherAccountError, type Account } from '../shared/ports/auth';
import { RemoteNetworkError } from '../shared/ports/remote-store';
import { PersonalAccessError } from '../features/personal-sync/personal-remote-port';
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
import { PERSONAL_SYNC_DEBOUNCE_MS, PERSONAL_SYNC_PULL_MS, PERSONAL_SYNC_RETRY_MS } from '../features/personal-sync/personal-sync';
import { inMemoryPorts } from '../testing/in-memory-ports';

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

/** One browser of one account on a shared cloud. `store` and the device stores may be shared to stand for a reload; `drive` holds the project files. */
function device(cloud: FakePersonalCloud, opts: { signedIn?: boolean; account?: Account; granted?: boolean; store?: MemoryPersonalSyncStore; organization?: MemoryOrganizationDevice; words?: MemoryPersonalWordsDevice; drive?: MemoryRemoteStore } = {}): Device {
  const auth = new FakeAuth({ signedIn: opts.signedIn ?? true, account: opts.account ?? ADA, tokenPrefix: `t${++tokenPrefix}-` });
  const remote = new FakePersonalRemote({ cloud, auth, granted: opts.granted ?? false });
  const store = opts.store ?? new MemoryPersonalSyncStore();
  const organization = opts.organization ?? new MemoryOrganizationDevice();
  const words = opts.words ?? new MemoryPersonalWordsDevice();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler(),
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth,
    remote: opts.drive ?? new MemoryRemoteStore(),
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

  it("turnOn while Google's window is open: the state says so until the answer, whatever it is", async () => {
    const d = device(new FakePersonalCloud());
    await run();
    const request = d.remote.request.bind(d.remote);
    let answer: (from: () => ReturnType<typeof request>) => void = () => undefined;
    d.remote.request = () =>
      new Promise((resolve) => {
        answer = (from) => resolve(from());
      });
    const heard: boolean[] = [];
    d.app.personalSync.onChange(() => heard.push(d.app.personalSync.state().asking === true));
    const otherAccount = () => Promise.reject(new AuthOtherAccountError('another account answered'));
    // The window that could not open, the one another account answered, the one closed with a "no", the one that a
    // sign-out or a later window ended, the one that gave the permission.
    const outcomes: [() => ReturnType<typeof request>, string][] = [
      [() => Promise.reject(new Error('the window could not open')), 'error'],
      [otherAccount, 'error'],
      [() => Promise.resolve('declined'), 'declined'],
      [otherAccount, 'error'],
      [() => Promise.resolve('ended'), 'declined'],
      [request, 'synced'],
    ];
    for (const [from, status] of outcomes) {
      const done = d.app.personalSync.turnOn();
      // Straight from the click, with nothing awaited.
      expect(d.app.personalSync.state().asking, status).toBe(true);
      await run(60_000);
      expect(d.app.personalSync.state().asking, status).toBe(true);
      answer(from);
      await done;
      await run();
      expect(d.app.personalSync.state().status).toBe(status);
      expect(d.app.personalSync.state().reason === 'other-account').toBe(from === otherAccount);
      expect(d.app.personalSync.state().asking, status).toBeFalsy();
      // What the screen was told last.
      expect(heard.at(-1), status).toBe(false);
    }
    expect(heard.filter(Boolean)).toHaveLength(outcomes.length);
    // With the permission there is no window to wait for.
    d.app.personalSync.turnOff();
    const done = d.app.personalSync.turnOn();
    expect(d.app.personalSync.state().asking).toBeFalsy();
    await done;
  });

  // The adapter's 'ended': the request ended with nobody answering in Google's window.
  for (const choice of ['off', 'declined', 'on'] as const) {
    const endings: [string, (d: Device) => Promise<void> | void, string][] = [
      ['a sign-out', (d) => d.auth.signOut(), choice === 'on' ? 'offline' : choice],
      ["another account's sign-in", (d) => d.auth.grant(BOB), choice === 'on' ? 'synced' : choice],
      ['a later window', () => undefined, choice === 'on' ? 'synced' : choice],
    ];
    for (const [ending, end, status] of endings) {
      it(`turnOn whose request ${ending} ended, the choice ${choice}: stays ${choice}, stored and shown`, async () => {
        const store = new MemoryPersonalSyncStore();
        await store.save({ choice, base: null, account: null, syncedAt: null });
        const d = device(new FakePersonalCloud(), { store, granted: choice === 'on' });
        await run();
        d.remote.revoke();
        const asking = d.remote.asking;
        let answer: (a: 'ended') => void = () => undefined;
        d.remote.request = () =>
          new Promise((resolve) => {
            answer = resolve;
          });
        const done = d.app.personalSync.turnOn();
        expect(d.app.personalSync.state().asking).toBe(true);
        await end(d);
        answer('ended');
        await done;
        await run();
        expect((await store.load()).choice).toBe(choice);
        expect(d.app.personalSync.state()).toMatchObject({ status });
        expect(d.app.personalSync.state().asking).toBeFalsy();
        expect(d.remote.asking).toBe(asking);
      });
    }
  }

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

describe('PersonalSync: a project deleted on one computer', () => {
  /** The keys of one list of the dashboard, as `d` shows it now. */
  async function listed(d: Device, filter: ListFilter): Promise<string[]> {
    const { projects, organization } = await d.app.projects.load();
    return visibleProjects(projects, organization, { filter, sort: { by: 'name', descending: false }, query: '' }).map((p) => p.key);
  }

  it('from the trash, while another computer has a copy in its trash: it stays in the trash there, with its tags, and nothing there is deleted', async () => {
    const cloud = new FakePersonalCloud();
    const drive = new MemoryRemoteStore();
    const c1 = device(cloud, { drive });
    const c2 = device(cloud, { drive });
    for (const c of [c1, c2]) {
      await c.app.personalSync.turnOn();
      await run();
    }
    // One project of this person, saved to Drive on the first computer and opened on the second: a copy on each.
    const session = await c1.app.openProject(await c1.app.createProject('Thesis'));
    session.setAutoCompile(false);
    await session.linkToRemote();
    const closing = session.close();
    await run();
    await closing;
    const remoteId = drive.files()[0]?.meta.remoteId ?? '';
    const key = `remote:${remoteId}`;
    const copy = await c2.app.openRemoteProject(remoteId);
    // Tagged and trashed on the first; the second learns both.
    await c1.app.projects.organize((o) => withProjectsTrashed(withProjectsTagged(withTag(o, { name: 'Draft', color: RED }, 't'), [key], 't', true), [key], true));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await listed(c2, { list: 'trashed' })).toEqual([key]);

    await c1.app.projects.load();
    expect(await c1.app.projects.deleteOrLeave(key)).toBe('deleted');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(drive.file(remoteId)?.trashed).toBe(true);
    // Gone from every list of the computer it was deleted on.
    for (const list of ['all', 'trashed'] as const) expect(await listed(c1, { list })).toEqual([]);
    // Still in the trash of the other, not active, with its copy and its tag.
    expect(await listed(c2, { list: 'trashed' })).toEqual([key]);
    expect(await listed(c2, { list: 'all' })).toEqual([]);
    expect((await c2.ports.store.list()).map((m) => m.id)).toEqual([copy]);
    expect((await data(c2)).organization.tagged).toEqual({ [key]: ['t'] });
    // Its own person brings it back there, and only there it is listed.
    await c2.app.projects.organize((o) => withProjectsTrashed(o, [key], false));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await listed(c2, { list: 'all' })).toEqual([key]);
    expect(await listed(c1, { list: 'all' })).toEqual([]);
  });
});

describe('PersonalSync: other tabs, sign-outs and other accounts during a sync', () => {
  async function on(cloud: FakePersonalCloud, opts: Parameters<typeof device>[1] = {}): Promise<Device> {
    const d = device(cloud, opts);
    await d.app.personalSync.turnOn();
    await run();
    return d;
  }

  /** Another tab of the same browser: the same device stores, its own sign-in session and its own copy of the app. */
  function tab(of: Device, cloud: FakePersonalCloud): Device {
    return device(cloud, { store: of.store, organization: of.organization, words: of.words, granted: true });
  }

  /**
   * Holds `d`'s next read until the returned function is called; then `answer` gives what the read returns (by default
   * the fake's own read, made at that moment). Stands for a slow request, or a retry waiting after a 503.
   */
  function holdNextRead(d: Device, answer?: (read: FakePersonalRemote['read']) => ReturnType<FakePersonalRemote['read']>): () => void {
    const read = d.remote.read.bind(d.remote);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    d.remote.read = async () => {
      d.remote.read = read;
      await gate;
      return answer ? answer(read) : read();
    };
    return () => release();
  }

  /**
   * Lets `d`'s next write reach the cloud at once and holds its answer until the returned function is called: Drive
   * has saved, the sync has not heard it yet.
   */
  function holdNextWrite(d: Device): () => void {
    const write = d.remote.write.bind(d.remote);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    d.remote.write = async (data, revision) => {
      d.remote.write = write;
      const result = await write(data, revision);
      await gate;
      return result;
    };
    return () => release();
  }

  /**
   * Holds `d`'s next store update before it reads and changes the record, until the returned function is called: the
   * update is queued, its transaction has not run yet. The memory store changes the record at once, so the gate comes
   * first.
   */
  function holdNextUpdate(d: Device): () => void {
    const update = d.store.update.bind(d.store);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    d.store.update = async (change) => {
      d.store.update = update;
      await gate;
      return update(change);
    };
    return () => release();
  }

  it('signed out while Drive answers a sync\'s write: a word then removed on another computer does not come back after the next sign-in', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    const release = holdNextWrite(c1);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
    await c1.auth.signOut();
    release();
    await run();
    // The second computer takes w at its pull, then the person removes it there.
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await c2.ports.personalWords!.words()).toEqual(['w']);
    await c2.ports.personalWords!.remove('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
    // Signed in again on the first computer: its sync takes the removal instead of sending w back.
    c1.auth.grant();
    await run();
    await run(PERSONAL_SYNC_PULL_MS);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
    expect(await c2.ports.personalWords!.words()).toEqual([]);
    expect(await c1.ports.personalWords!.words()).toEqual([]);
  });

  it('turned off in another tab while Drive answers a sync\'s write: a word then removed on another computer does not come back after a turn-on', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    // A tab of the first computer without a session of its own: it stores the choice and never syncs itself.
    const other = device(cloud, { store: c1.store, organization: c1.organization, words: c1.words, signedIn: false });
    const c2 = await on(cloud);
    const release = holdNextWrite(c1);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
    other.app.personalSync.turnOff();
    await run();
    release();
    await run();
    // Off stays off, in the store and in the tab whose sync was running.
    expect((await c1.store.load()).choice).toBe('off');
    expect(c1.app.personalSync.state().status).toBe('off');
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await c2.ports.personalWords!.words()).toEqual(['w']);
    await c2.ports.personalWords!.remove('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
    await c1.app.personalSync.turnOn();
    await run();
    await run(PERSONAL_SYNC_PULL_MS);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
    expect(await c2.ports.personalWords!.words()).toEqual([]);
    expect(await c1.ports.personalWords!.words()).toEqual([]);
  });

  it("signed out while Drive answers a sync's write, as another tab of the browser syncs as another account: that account's stored base stays", async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const release = holdNextWrite(c1);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await c1.auth.signOut();
    // Another tab, with a session of Bob's own, syncs and stores Bob's base while the first tab waits for Drive's answer.
    device(cloud, { store: c1.store, organization: c1.organization, words: c1.words, account: BOB, granted: true });
    await run();
    expect((await c1.store.load()).account).toBe(BOB.email);
    release();
    await run();
    const stored = await c1.store.load();
    expect(stored.account).toBe(BOB.email);
    expect(stored.base?.words).toEqual(cloud.read(BOB.email)?.words);
  });

  it('turned off in one tab: another tab of the browser writes nothing more to Drive, keeps it off, and shows it off', async () => {
    const cloud = new FakePersonalCloud();
    const t1 = await on(cloud);
    const t2 = tab(t1, cloud);
    await t1.ports.personalWords!.add('before-off');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual(['before-off']);
    t1.app.personalSync.turnOff();
    await run();
    const before = writes(t2);
    await t1.ports.personalWords!.add('after-off');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(writes(t2)).toBe(before);
    expect(cloud.read(ADA.email)?.words).toEqual(['before-off']);
    expect((await t1.store.load()).choice).toBe('off');
    expect(t2.app.personalSync.state().status).toBe('off');
    expect(t2.remote.asking).toBe(false);
  });

  it('turned off in one tab while another tab syncs: that sync writes nothing to Drive, and the choice stays off', async () => {
    const cloud = new FakePersonalCloud();
    const t1 = await on(cloud);
    const t2 = tab(t1, cloud);
    await run();
    const release = holdNextRead(t1);
    await t1.ports.personalWords!.add('during');
    // t1 syncs now (a sign-in) and is held in its read of Drive.
    t1.auth.grant();
    await run();
    t2.app.personalSync.turnOff();
    await run();
    const before = writes(t1);
    release();
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect((await t1.store.load()).choice).toBe('off');
    expect(writes(t1)).toBe(before);
    expect(cloud.read(ADA.email)?.words ?? []).not.toContain('during');
    // A reload of either tab starts off.
    const reload = tab(t1, cloud);
    await run();
    expect(reload.app.personalSync.state().status).toBe('off');
  });

  it('a word removed while another tab of the browser syncs stays removed', async () => {
    const cloud = new FakePersonalCloud();
    const t1 = await on(cloud);
    const t2 = tab(t1, cloud);
    await run();
    // Another computer adds w.
    const other = await on(cloud);
    await other.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
    // Tab 1 brings w to this browser; tab 2 last synced before it.
    t1.auth.grant();
    await run();
    expect(await t1.ports.personalWords!.words()).toEqual(['w']);
    // Tab 2 syncs, held in its read of Drive; meanwhile the person removes w.
    const release = holdNextRead(t2);
    t2.auth.grant();
    await run();
    await t1.ports.personalWords!.remove('w');
    release();
    await run();
    expect(await t1.ports.personalWords!.words()).toEqual([]);
    await run(PERSONAL_SYNC_DEBOUNCE_MS * 3);
    expect(await t1.ports.personalWords!.words()).toEqual([]);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
  });

  it('signed out while a sync reads Drive: not stored as declined, still asked at sign-in, and the next sign-in syncs', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    // As the Drive adapter does: with nobody signed in it has no permission, and says PersonalAccessError.
    const release = holdNextRead(d, (read) => (d.remote.granted() ? read() : Promise.reject(new PersonalAccessError("read: the permission for the app's hidden folder was not given"))));
    await d.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.auth.signOut();
    release();
    await run();
    expect(d.app.personalSync.state().status).not.toBe('declined');
    expect((await d.store.load()).choice).toBe('on');
    expect(d.remote.asking).toBe(true);
    d.auth.grant();
    await run();
    expect(d.app.personalSync.state().status).toBe('synced');
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
  });

  it('turned off, signed out and in again as the same account while a sync reads Drive: stays off, not declined', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    // The read's request stays open (a slow request, or a retry waiting after a 429) across the whole sign-in.
    const release = holdNextRead(d);
    await d.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    d.app.personalSync.turnOff();
    await run();
    await d.auth.signOut();
    // The same account again; nothing asks for the folder's permission any more, so the new session lacks it.
    d.auth.grant();
    release();
    await run();
    expect((await d.store.load()).choice).toBe('off');
    expect(d.app.personalSync.state().status).toBe('off');
  });

  it('turned off in another tab while a sync reads Drive and Drive then says no permission: the stored choice stays off', async () => {
    const cloud = new FakePersonalCloud();
    const t1 = await on(cloud);
    const t2 = tab(t1, cloud);
    await run();
    // t1's read is held, then answers "no permission"; t1 has not read the store again by then.
    const release = holdNextRead(t1, () => Promise.reject(new PersonalAccessError("read: the permission for the app's hidden folder was not given")));
    await t1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    t2.app.personalSync.turnOff();
    await run();
    release();
    await run();
    expect((await t1.store.load()).choice).toBe('off');
    expect(t1.app.personalSync.state().status).toBe('off');
    expect(t2.app.personalSync.state().status).toBe('off');
  });

  it('turned off in this tab while the store takes the "declined" of a sync that found no permission: off in the store and in the tab', async () => {
    const cloud = new FakePersonalCloud();
    const t1 = await on(cloud);
    // The read answers "no permission" (a sign-in without it during a stalled request).
    const releaseRead = holdNextRead(t1, () => Promise.reject(new PersonalAccessError("read: the permission for the app's hidden folder was not given")));
    await t1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    // The sync's "declined if still on" is queued and its store update has not run yet when the person clicks off.
    const releaseUpdate = holdNextUpdate(t1);
    releaseRead();
    await run();
    expect(t1.app.personalSync.state().status).toBe('syncing');
    t1.app.personalSync.turnOff();
    releaseUpdate();
    await run();
    expect((await t1.store.load()).choice).toBe('off');
    expect(t1.app.personalSync.state().status).toBe('off');
  });

  it('turned off and on again in this tab while the store takes the "declined" of a sync that found no permission: on in the store and in the tab', async () => {
    const cloud = new FakePersonalCloud();
    const t1 = await on(cloud);
    // The read answers "no permission": a request sent before the person signed in again with the permission.
    const releaseRead = holdNextRead(t1, () => Promise.reject(new PersonalAccessError("read: the permission for the app's hidden folder was not given")));
    await t1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    // The sync's "declined if still on" is queued and its store update has not run yet when the person clicks off, then on.
    const releaseUpdate = holdNextUpdate(t1);
    releaseRead();
    await run();
    expect(t1.app.personalSync.state().status).toBe('syncing');
    t1.app.personalSync.turnOff();
    // The account has the permission now, so turning on opens no window and decides 'on' at once.
    void t1.app.personalSync.turnOn();
    releaseUpdate();
    await run();
    expect((await t1.store.load()).choice).toBe('on');
    expect(t1.app.personalSync.state().status).toBe('synced');
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
  });

  it('signed out and in again with the permission while a request of a sync waits for Drive: its late "no permission" is not stored, and the sync runs again with the new sign-in', async () => {
    const noPermission = () => Promise.reject(new PersonalAccessError("the permission for the app's hidden folder was not given"));
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    // The read's answer: to a request sent before the sign-in the person made meanwhile.
    const releaseRead = holdNextRead(d, noPermission);
    await d.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.auth.signOut();
    d.auth.grant();
    releaseRead();
    await run();
    expect((await d.store.load()).choice).toBe('on');
    expect(d.app.personalSync.state().status).toBe('synced');
    expect(d.remote.asking).toBe(true);
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
    // The same for the write's answer.
    let releaseWrite: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const write = d.remote.write.bind(d.remote);
    d.remote.write = async () => {
      d.remote.write = write;
      await gate;
      return noPermission();
    };
    await d.ports.personalWords!.add('x');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.auth.signOut();
    d.auth.grant();
    releaseWrite();
    await run();
    expect((await d.store.load()).choice).toBe('on');
    expect(d.app.personalSync.state().status).toBe('synced');
    expect(cloud.read(ADA.email)?.words).toEqual(['w', 'x']);
  });

  it('the permission taken back in the Google account: "no permission" to a request of the present sign-in is declined', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    // The session still says the permission was given; Drive says otherwise.
    const release = holdNextRead(d, () => Promise.reject(new PersonalAccessError('Google Drive refused (403 insufficientPermissions)')));
    await d.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    release();
    await run();
    expect(d.remote.granted()).toBe(true);
    expect((await d.store.load()).choice).toBe('declined');
    expect(d.app.personalSync.state().status).toBe('declined');
  });

  it('signed in again without the permission while a request of a sync waits for Drive: its "no permission" is declined', async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    const release = holdNextRead(d, () => Promise.reject(new PersonalAccessError('Google Drive refused (403 insufficientPermissions)')));
    await d.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.auth.signOut();
    cloud.declines.add(ADA.email);
    d.auth.grant();
    release();
    await run();
    expect((await d.store.load()).choice).toBe('declined');
    expect(d.app.personalSync.state().status).toBe('declined');
  });

  it("signed out and in as another account during a sync: the first account's base touches neither the second's document nor the stored base", async () => {
    const cloud = new FakePersonalCloud();
    const d = await on(cloud);
    await d.ports.personalWords!.add('ada-word');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    cloud.writeBehind(BOB.email, { ...EMPTY_PERSONAL_DATA, words: ['ada-word', 'bob-word'] });
    // Ada removes her word; the sync for Ada is held in its read (a retry after a 503) while Bob signs in.
    const release = holdNextRead(d);
    await d.ports.personalWords!.remove('ada-word');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    await d.auth.signOut();
    d.auth.grant(BOB);
    release();
    await run();
    expect(cloud.read(BOB.email)?.words).toEqual(['ada-word', 'bob-word']);
    const stored = await d.store.load();
    expect(stored.account).toBe(BOB.email);
    expect(stored.base?.words).toEqual(cloud.read(BOB.email)?.words);
  });
});

describe('PersonalSync: a page that goes in the middle of a sync', () => {
  async function on(cloud: FakePersonalCloud, opts: Parameters<typeof device>[1] = {}): Promise<Device> {
    const d = device(cloud, opts);
    await d.app.personalSync.turnOn();
    await run();
    return d;
  }

  const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

  /**
   * The page of `d` goes (closed, reloaded, the browser crashed) during its next sync: before anything is written to
   * this device, after the organization only, or after the organization and the words (so before the base is saved).
   * What the page would do after that never happens: those calls never settle, so its sync never ends and the page
   * does nothing more. `gone()`, once it is: the browser's store answers its other pages again. `reopen()` opens the
   * app again on what this browser then keeps.
   */
  function goesDuringSync(d: Device, when: 'before the device write' | 'after the organization' | 'after the device write', cloud: FakePersonalCloud): { gone(): void; reopen(opts?: Parameters<typeof device>[1]): Device } {
    const organization = d.ports.organization!;
    const words = d.ports.personalWords!;
    const update = organization.update.bind(organization);
    const storeUpdate = d.store.update.bind(d.store);
    organization.update = async (change) => {
      if (when === 'before the device write') return never();
      const written = await update(change);
      d.store.update = () => never();
      if (when === 'after the organization') {
        words.add = () => never();
        words.remove = () => never();
      }
      return written;
    };
    const gone = (): void => {
      d.store.update = storeUpdate;
    };
    return {
      gone,
      reopen: (opts = {}) => {
        gone();
        return device(cloud, { store: d.store, organization: d.organization, words: d.words, granted: true, ...opts });
      },
    };
  }

  it('after it wrote this device, before its record is saved: a tag and a word then removed on another computer do not come back', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    await c1.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't'), ['remote:F1'], 't', true));
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'after the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    expect((await data(c2)).words).toEqual(['w']);
    expect((await data(c2)).organization.tagged).toEqual({ 'remote:F1': ['t'] });
    await c1.ports.personalWords!.remove('w');
    await c1.app.projects.organize((o) => withoutTag(o, 't'));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)).toEqual(EMPTY_PERSONAL_DATA);
    const again = page.reopen();
    await run();
    await run(PERSONAL_SYNC_PULL_MS);
    expect(cloud.read(ADA.email)).toEqual(EMPTY_PERSONAL_DATA);
    expect(await data(c1)).toEqual(EMPTY_PERSONAL_DATA);
    expect(await data(again)).toEqual(EMPTY_PERSONAL_DATA);
  });

  it('after it wrote this device: a word the person removes here before signing in again stays removed', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'after the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    const again = page.reopen({ signedIn: false, granted: false });
    await run();
    expect(await again.ports.personalWords!.words()).toEqual(['w']);
    await again.ports.personalWords!.remove('w');
    again.auth.grant();
    await run();
    expect(await again.ports.personalWords!.words()).toEqual([]);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await c1.ports.personalWords!.words()).toEqual([]);
  });

  it('after it wrote this device, as another tab turns the sync off: a word the person removes here before turning it on again stays removed', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'after the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    page.gone();
    await c2.store.update((r) => ({ ...r, choice: 'off' }));
    const again = page.reopen();
    await run();
    expect(again.app.personalSync.state().status).toBe('off');
    await again.ports.personalWords!.remove('w');
    await again.app.personalSync.turnOn();
    await run();
    expect(await again.ports.personalWords!.words()).toEqual([]);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
  });

  it('after it wrote this device, with another tab open: a word then removed on another computer does not come back when that tab syncs', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    const other = device(cloud, { store: c2.store, organization: c2.organization, words: c2.words, signedIn: false });
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'after the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    page.gone();
    expect(await other.ports.personalWords!.words()).toEqual(['w']);
    await c1.ports.personalWords!.remove('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    other.auth.grant();
    await run();
    expect(await other.ports.personalWords!.words()).toEqual([]);
    expect(cloud.read(ADA.email)?.words).toEqual([]);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await c1.ports.personalWords!.words()).toEqual([]);
  });

  it('after it took a word off this device: the word put back on another computer is not removed again', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const c2 = await on(cloud);
    await c1.ports.personalWords!.remove('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'after the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await c2.ports.personalWords!.words()).toEqual([]);
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
    const again = page.reopen();
    await run();
    expect(cloud.read(ADA.email)?.words).toEqual(['w']);
    expect(await again.ports.personalWords!.words()).toEqual(['w']);
  });

  it('between the organization and the words: the tag then deleted on another computer stays deleted, the word still arrives', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    await c1.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't'), ['remote:F1'], 't', true));
    await c1.ports.personalWords!.add('w');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'after the organization', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    expect((await data(c2)).organization.tags.map((t) => t.id)).toEqual(['t']);
    expect((await data(c2)).words).toEqual([]);
    await c1.app.projects.organize((o) => withoutTag(o, 't'));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const again = page.reopen();
    await run();
    await run(PERSONAL_SYNC_PULL_MS);
    for (const d of [c1, again]) {
      expect((await data(d)).organization.tags).toEqual([]);
      expect((await data(d)).words).toEqual(['w']);
    }
    expect(cloud.read(ADA.email)).toEqual({ ...EMPTY_PERSONAL_DATA, words: ['w'] });
  });

  // The other window: the sync knows what it is about to write, and this device has none of it yet.
  it('before it wrote this device: what it was bringing is not taken for removed here, and what the person adds meanwhile is kept', async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    await c1.ports.personalWords!.add('old');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const c2 = await on(cloud);
    await c1.ports.personalWords!.remove('old');
    await c1.ports.personalWords!.add('new');
    await c1.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't'), ['remote:F1'], 't', true));
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'before the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    expect(await data(c2)).toEqual({ ...EMPTY_PERSONAL_DATA, words: ['old'] });
    // Another page of this browser, without a session, adds a word and archives a project.
    await c2.words.tab().add('mine');
    await c2.organization.tab().update((o) => withProjectsArchived(o, ['remote:F2'], true));
    const again = page.reopen();
    await run();
    await run(PERSONAL_SYNC_PULL_MS);
    for (const d of [c1, again]) {
      expect((await data(d)).words).toEqual(['mine', 'new']);
      expect((await data(d)).organization.tagged).toEqual({ 'remote:F1': ['t'] });
      expect((await data(d)).organization.archived).toEqual(['remote:F2']);
    }
    expect(cloud.read(ADA.email)?.words).toEqual(['mine', 'new']);
  });

  it("before it wrote this device, opened again as another account: nothing of the first account's sync reaches this device or the other document", async () => {
    const cloud = new FakePersonalCloud();
    const c1 = await on(cloud);
    const c2 = await on(cloud);
    await c1.ports.personalWords!.add('ada-word');
    await run(PERSONAL_SYNC_DEBOUNCE_MS + 100);
    const page = goesDuringSync(c2, 'before the device write', cloud);
    await run(PERSONAL_SYNC_PULL_MS);
    const bob = page.reopen({ account: BOB });
    await run();
    expect(await bob.ports.personalWords!.words()).toEqual([]);
    expect(cloud.read(BOB.email)?.words ?? []).toEqual([]);
    expect((await bob.store.load()).account).toBe(BOB.email);
    // Ada again: her word is in her document and comes to this device.
    await bob.auth.signOut();
    bob.auth.grant(ADA);
    await run();
    expect(cloud.read(ADA.email)?.words).toEqual(['ada-word']);
    expect(await bob.ports.personalWords!.words()).toEqual(['ada-word']);
  });
});
