// Two writers of one stored project record: two tabs on one project, or a tab and the dashboard. Each test forces the
// order of a counterexample of the formal review (project-record-two-writers, VERDICT-cx<n>) through the fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withProjectsTrashed } from '@core/domain';
import type { App, Ports } from '../index';
import { UnknownProjectError } from '../index';
import type { Account } from '../shared/ports/auth';
import type { StoredProject } from '../shared/ports/project-store';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  MemoryOrganizationDevice,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
} from '../testing/index';
import { createApp } from './create-app';
import { AUTOSAVE_DEBOUNCE_MS } from './project-session';
import { inMemoryPorts } from '../testing/in-memory-ports';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };

/**
 * The store of one browser. `holdLoads()` makes the next loads (`times` of them, default all until `release()`) take
 * their snapshot when called but answer only on `release()`: a readonly IndexedDB transaction still running while
 * another tab's write is created.
 */
class GatedStore extends MemoryProjectStore {
  private gate: { promise: Promise<void>; release: () => void } | null = null;
  private called: (() => void) | null = null;
  private holds = Infinity;

  /** Settles once a held load has taken its snapshot. */
  held: Promise<void> = Promise.resolve();

  holdLoads(times = Infinity): void {
    this.holds = times;
    this.held = new Promise<void>((resolve) => {
      this.called = resolve;
    });
    let release = (): void => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gate = { promise, release };
  }

  release(): void {
    const gate = this.gate;
    this.gate = null;
    gate?.release();
  }

  override load(id: string): Promise<StoredProject | null> {
    const snapshot = super.load(id);
    const gate = this.gate;
    if (!gate || this.holds <= 0) return snapshot;
    this.holds--;
    this.called?.();
    return gate.promise.then(() => snapshot);
  }
}

interface Browser {
  ports: Ports;
  store: GatedStore;
  remote: MemoryRemoteStore;
  /** Every tab of this browser runs its own app on the one store (one IndexedDB database). */
  tab: () => App;
}

function browser(): Browser {
  const store = new GatedStore();
  const remote = new MemoryRemoteStore({ accountName: 'Ada Lovelace' });
  const organization = new MemoryOrganizationDevice();
  let n = 0;
  const ports = (): Ports => ({
    ...inMemoryPorts(),
    compiler: new FakeCompiler(),
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth({ signedIn: true, account: ADA }),
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    organization: organization.tab(),
    newId: () => `p${++n}`,
    now: () => Date.now(),
  });
  const first = ports();
  return { ports: first, store, remote, tab: () => createApp(ports()) };
}

/** What the device holds for the project: its files with their texts, its name and its link. */
async function onDevice(b: Browser, id: string): Promise<{ files: Record<string, string>; name: string; remoteId: string | null } | null> {
  const stored = await b.store.load(id);
  if (!stored) return null;
  const doc = b.ports.documents.decode(stored.state);
  try {
    const files: Record<string, string> = {};
    for (const [path, entry] of doc.listFiles()) if (entry.kind === 'text' && path !== 'main.tex') files[path] = doc.readText(path);
    return { files, name: doc.getSettings().name, remoteId: stored.remote?.remoteId ?? null };
  } finally {
    doc.destroy();
  }
}

/** Runs fake time past the compile an edit starts (a compile that changes the aux files saves again) and the autosave delay. */
const autosave = () => vi.advanceTimersByTimeAsync(5 * AUTOSAVE_DEBOUNCE_MS);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('two writers of one project record', () => {
  it('EditKept (cx1): what one tab saved stays on the device after the other tab saves, and that tab shows it', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    tab1.document.createText('a.tex', 'A');
    const tab2 = await b.tab().openProject(id);
    await autosave();
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A' });
    tab2.document.createText('b.tex', 'B');
    await autosave();
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'b.tex': 'B' });
    expect(tab2.document.readText('a.tex')).toBe('A');
    await tab1.close();
    await tab2.close();
  });

  it('EditKeptAtRest (cx2): two tabs that each type and close leave both texts on the device', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    const tab2 = await b.tab().openProject(id);
    tab1.document.createText('a.tex', 'A');
    await tab1.close();
    tab2.document.createText('b.tex', 'B');
    await tab2.close();
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'b.tex': 'B' });
  });

  it("EditKept (cx3): a dashboard rename that loaded the project before a tab's autosave keeps that tab's text", async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    tab.document.createText('a.tex', 'A');
    b.store.holdLoads();
    const renaming = b.tab().projects.rename(`local:${id}`, 'New');
    await b.store.held;
    await autosave();
    b.store.release();
    await renaming;
    expect(await onDevice(b, id)).toMatchObject({ files: { 'a.tex': 'A' }, name: 'New' });
    await tab.close();
  });

  it('EditKeptAtRest (cx12): a tab that closes between a rename\'s load and its save keeps its text', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    tab.document.createText('a.tex', 'A');
    b.store.holdLoads();
    const renaming = b.tab().projects.rename(`local:${id}`, 'New');
    await b.store.held;
    await tab.close();
    b.store.release();
    await renaming;
    expect(await onDevice(b, id)).toMatchObject({ files: { 'a.tex': 'A' }, name: 'New' });
  });

  it("RenameKept (cx6): a dashboard rename is not undone by the next autosave of a tab open on the project, and the tab shows it", async () => {
    const b = browser();
    const id = await b.tab().createProject('Old');
    const tab = await b.tab().openProject(id);
    await b.tab().projects.rename(`local:${id}`, 'New');
    tab.document.createText('a.tex', 'A');
    await autosave();
    expect(await onDevice(b, id)).toMatchObject({ files: { 'a.tex': 'A' }, name: 'New' });
    expect(tab.document.getSettings().name).toBe('New');
    await tab.close();
  });

  it('LinkKept (cx7): a Drive link stored from the dashboard stays after the autosave of a tab that opened before it, and that tab is linked', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    // The dashboard's "Save to Google Drive": a session of its own, linked and closed.
    const dashboard = await b.tab().openProject(id);
    await dashboard.linkToRemote();
    await dashboard.close();
    const remoteId = (await onDevice(b, id))?.remoteId;
    expect(remoteId).not.toBeNull();
    tab.document.createText('a.tex', 'A');
    await autosave();
    expect((await onDevice(b, id))?.remoteId).toBe(remoteId);
    expect(tab.isLinked()).toBe(true);
    await tab.close();
    expect(b.remote.files()).toHaveLength(1);
  });

  it("LinkKept (cx8): a rename that loaded the project before a tab stored its Drive link keeps the link", async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    b.remote.pause();
    const linking = tab.linkToRemote();
    // Only the rename's load: the link's own reads of the record answer (a readonly transaction blocks no other).
    b.store.holdLoads(1);
    const renaming = b.tab().projects.rename(`local:${id}`, 'New');
    await b.store.held;
    b.remote.resume();
    await linking;
    b.store.release();
    await renaming;
    expect(await onDevice(b, id)).toMatchObject({ name: 'New', remoteId: b.remote.files()[0]?.meta.remoteId });
    await tab.close();
  });

  it('DeletedStaysDeleted (cx5): a rename that loaded the project before another tab deleted it fails and does not bring it back', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const key = `local:${id}`;
    const deleter = b.tab();
    await deleter.projects.organize((o) => withProjectsTrashed(o, [key], true));
    b.store.holdLoads();
    const renaming = b.tab().projects.rename(key, 'New');
    const failed = renaming.then(
      () => null,
      (error: unknown) => error,
    );
    await b.store.held;
    // The delete's transaction runs while the rename's load is still answering.
    await deleter.projects.deleteOrLeave(key);
    b.store.release();
    expect(await failed).toBeInstanceOf(UnknownProjectError);
    expect(await b.store.load(id)).toBeNull();
  });

  describe("a tab that leaves while its refused save loads another writer's record (VERDICT-after-b1)", () => {
    /**
     * Tab 2 types B; its autosave is refused ("changed") and its merge's load is held. Until `release()`, the caller
     * leaves (close or flush), which writes tab 2's snapshot urgently over the other writer's record.
     */
    async function refusedSaveMerging(b: Browser, tab: Awaited<ReturnType<App['openProject']>>): Promise<void> {
      tab.document.createText('b.tex', 'B');
      // Hold exactly the merge's load: the autosave's checked write is refused, then the session loads the record.
      b.store.holdLoads(1);
      await vi.advanceTimersByTimeAsync(2 * AUTOSAVE_DEBOUNCE_MS);
      await b.store.held;
    }

    it('EditKeptAtRest (after-b1): a tab closed while its save merges the other tab\'s text keeps that text on the device', async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const tab1 = await b.tab().openProject(id);
      const tab2 = await b.tab().openProject(id);
      tab1.document.createText('a.tex', 'A');
      await tab1.close();
      await refusedSaveMerging(b, tab2);
      const closing = tab2.close();
      await vi.advanceTimersByTimeAsync(0);
      b.store.release();
      await closing;
      expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'b.tex': 'B' });
    });

    it('RenameKeptAtRest (after-b1): a tab closed while its save merges a dashboard rename keeps the new name on the device', async () => {
      const b = browser();
      const id = await b.tab().createProject('Old');
      const tab = await b.tab().openProject(id);
      await b.tab().projects.rename(`local:${id}`, 'New');
      await refusedSaveMerging(b, tab);
      const closing = tab.close();
      await vi.advanceTimersByTimeAsync(0);
      b.store.release();
      await closing;
      expect(await onDevice(b, id)).toMatchObject({ files: { 'b.tex': 'B' }, name: 'New' });
    });

    it('LinkKeptAtRest (after-b1): a hidden tab whose save was merging a Drive link stored by another writer keeps the link on the device', async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const tab = await b.tab().openProject(id);
      // The dashboard's "Save to Google Drive": a session of its own, linked and closed.
      const dashboard = await b.tab().openProject(id);
      await dashboard.linkToRemote();
      await dashboard.close();
      const remoteId = (await onDevice(b, id))?.remoteId;
      expect(remoteId).not.toBeNull();
      await refusedSaveMerging(b, tab);
      // Drive does not answer for now (offline, or slow): no Drive run of the tab stores the link it learnt.
      b.remote.pause();
      // The tab is hidden: flush() saves urgently, the tab stays open.
      const flushing = tab.flush();
      b.store.release();
      await flushing;
      expect((await onDevice(b, id))?.remoteId).toBe(remoteId);
      expect(tab.isLinked()).toBe(true);
      b.remote.resume();
      await tab.close();
    });
  });

  it('cx4, kept on purpose: an open tab that types after the project was deleted elsewhere puts it back with what was typed', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const key = `local:${id}`;
    const tab = await b.tab().openProject(id);
    const deleter = b.tab();
    await deleter.projects.organize((o) => withProjectsTrashed(o, [key], true));
    await deleter.projects.deleteOrLeave(key);
    tab.document.createText('a.tex', 'A');
    await autosave();
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A' });
    await tab.close();
  });
});

describe('two writers of one project record: binary files', () => {
  it('BlobKept: a binary file another tab saved keeps its bytes after a tab with the older counter flushes urgently and merges', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    const tab2 = await b.tab().openProject(id);
    const figure = Uint8Array.from({ length: 64 }, (_, i) => (i * 7) & 0xff);
    await tab2.addBinary('figure.png', figure);
    await autosave();
    // Tab 1 has not seen that save: its typing is flushed urgently (page hide, close) with the older counter.
    tab1.document.createText('a.tex', 'A');
    await tab1.flush();
    const stored = await b.store.load(id);
    const doc = stored ? b.ports.documents.decode(stored.state) : null;
    const entry = doc?.listFiles().get('figure.png');
    doc?.destroy();
    expect(entry?.kind).toBe('binary');
    expect(stored?.blobs.get(entry?.kind === 'binary' ? entry.hash : '')).toEqual(figure);
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A' });
    await tab1.close();
    await tab2.close();
  });
});
