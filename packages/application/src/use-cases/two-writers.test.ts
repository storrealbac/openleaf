// Two writers of one stored project record: two tabs on one project, or a tab and the dashboard. Each test forces the
// order of a counterexample of the formal review (project-record-two-writers, VERDICT-cx<n>) through the fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withProjectsTrashed } from '@core/domain';
import type { App, Ports } from '../index';
import { ProjectDeletedError, UnknownProjectError } from '../index';
import type { Account } from '../shared/ports/auth';
import type { ProjectMeta, StoredProject } from '../shared/ports/project-store';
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
 * another tab's write is created. `holdNextList()` does the same with the next listing, until `releaseList()`.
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

  private listGate: Promise<void> | null = null;
  releaseList: () => void = () => {};
  /** Settles once the held listing has taken its snapshot. */
  listed: Promise<void> = Promise.resolve();
  private onListed: () => void = () => {};

  holdNextList(): void {
    this.listGate = new Promise<void>((resolve) => {
      this.releaseList = resolve;
    });
    this.listed = new Promise<void>((resolve) => {
      this.onListed = resolve;
    });
  }

  override list(): Promise<ProjectMeta[]> {
    const snapshot = super.list();
    const gate = this.listGate;
    if (!gate) return snapshot;
    this.listGate = null;
    this.onListed();
    return gate.then(() => snapshot);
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

  describe('a project deleted forever while the dashboard saves it to Google Drive (VERDICT-after-b2)', () => {
    /** The dashboard's other tab puts the project in the trash and deletes it forever. */
    async function deleteForever(b: Browser, id: string): Promise<void> {
      const deleter = b.tab();
      await deleter.projects.organize((o) => withProjectsTrashed(o, [`local:${id}`], true));
      await deleter.projects.deleteOrLeave(`local:${id}`);
    }

    /** How the dashboard's "Save to Google Drive" ends: its own session, closed whatever happens. */
    async function saveToDrive(session: Awaited<ReturnType<App['openProject']>>): Promise<unknown> {
      try {
        await session.linkToRemote();
        return null;
      } catch (error) {
        return error;
      } finally {
        await session.close();
      }
    }

    const liveFiles = (b: Browser) => b.remote.files().filter((f) => !f.trashed);

    async function stayedDeleted(b: Browser, id: string): Promise<void> {
      await autosave();
      expect(await b.store.load(id)).toBeNull();
      expect(await b.tab().listProjects()).toEqual([]);
      expect(liveFiles(b)).toEqual([]);
    }

    it('DeletedStaysDeleted: deleted while Drive creates the file, it stays deleted, the file goes to the trash and the save says why', async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const dashboard = await b.tab().openProject(id);
      b.remote.pause();
      const saving = saveToDrive(dashboard);
      await vi.waitFor(() => {
        expect(b.remote.inFlight).toBe(1);
      });
      await deleteForever(b, id);
      b.remote.resume();
      const failure = await saving;
      await stayedDeleted(b, id);
      expect(failure).toBeInstanceOf(ProjectDeletedError);
      expect(b.remote.files()).toHaveLength(1);
    });

    for (const otherSaved of [false, true]) {
      it(`DeletedStaysDeleted: deleted between the link's read of the record and its write${otherSaved ? ", after another tab's save" : ''}, it stays deleted`, async () => {
        const b = browser();
        const id = await b.tab().createProject('X');
        const dashboard = await b.tab().openProject(id);
        if (otherSaved) {
          const tab = await b.tab().openProject(id);
          tab.document.createText('a.tex', 'A');
          await tab.close();
        }
        b.remote.pause();
        const saving = saveToDrive(dashboard);
        await vi.waitFor(() => {
          expect(b.remote.inFlight).toBe(1);
        });
        b.store.holdLoads(1);
        b.remote.resume();
        await b.store.held;
        await deleteForever(b, id);
        b.store.release();
        const failure = await saving;
        await stayedDeleted(b, id);
        expect(failure).toBeInstanceOf(ProjectDeletedError);
      });
    }

    it('DeletedStaysDeleted: deleted before the save began, no file is made', async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const dashboard = await b.tab().openProject(id);
      await deleteForever(b, id);
      const failure = await saveToDrive(dashboard);
      await stayedDeleted(b, id);
      expect(b.remote.files()).toEqual([]);
      expect(failure).toBeInstanceOf(ProjectDeletedError);
    });

    it('DeletedStaysDeleted: a delete that listed the project before its link was stored takes the new file to the trash too', async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const dashboard = await b.tab().openProject(id);
      const deleter = b.tab();
      await deleter.projects.organize((o) => withProjectsTrashed(o, [`local:${id}`], true));
      b.store.holdNextList();
      const deleting = deleter.projects.deleteOrLeave(`local:${id}`);
      await b.store.listed;
      expect(await saveToDrive(dashboard)).toBeNull();
      expect(liveFiles(b)).toHaveLength(1);
      b.store.releaseList();
      await deleting;
      await stayedDeleted(b, id);
    });

    for (const when of ['before it was asked for', 'while Drive creates the file'] as const) {
      it(`an editor with nothing typed, the project deleted ${when}: its "Save to Google Drive" fails, and no local save is shown as failed`, async () => {
        const b = browser();
        const id = await b.tab().createProject('X');
        const editor = await b.tab().openProject(id);
        const shown: string[] = [];
        editor.onSaveState((s) => shown.push(s.status));
        if (when === 'before it was asked for') await deleteForever(b, id);
        else b.remote.pause();
        const linking = editor.linkToRemote().then(
          () => null,
          (error: unknown) => error,
        );
        if (when !== 'before it was asked for') {
          await vi.waitFor(() => {
            expect(b.remote.inFlight).toBe(1);
          });
          await deleteForever(b, id);
          b.remote.resume();
        }
        expect(await linking).toBeInstanceOf(ProjectDeletedError);
        expect(shown).not.toContain('error');
        expect(editor.getSaveState()).toEqual({ status: 'saved' });
        await editor.close();
        await stayedDeleted(b, id);
      });
    }

    it('an editor that was typing keeps what it typed (cx4), on this device only: its own "Save to Google Drive" fails too', async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const editor = await b.tab().openProject(id);
      b.remote.pause();
      const linking = editor.linkToRemote().then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => {
        expect(b.remote.inFlight).toBe(1);
      });
      await deleteForever(b, id);
      editor.document.createText('a.tex', 'A');
      b.remote.resume();
      const failure = await linking;
      expect(liveFiles(b)).toEqual([]);
      expect(failure).toBeInstanceOf(ProjectDeletedError);
      await autosave();
      expect(await onDevice(b, id)).toMatchObject({ files: { 'a.tex': 'A' }, remoteId: null });
      await editor.close();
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

describe('a page that goes while a checked save waits for its read', () => {
  /** A tab whose autosave of a.tex is at the store, waiting for its read. */
  async function autosaving(b: Browser) {
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    tab.setAutoCompile(false);
    tab.document.createText('a.tex', 'A');
    b.store.holdNextRead();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    await b.store.reading;
    return { id, tab };
  }

  for (const how of ['hidden', 'left'] as const) {
    it(`EditKept: what an autosave was storing is on the device when the page is ${how} and goes, with nothing typed since`, async () => {
      const b = browser();
      const { id, tab } = await autosaving(b);
      // The page goes: the autosave's read is never answered.
      if (how === 'hidden') void tab.flush();
      else void tab.close();
      await vi.advanceTimersByTimeAsync(0);
      expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A' });
    });
  }

  it('a tab switched away and back: saved, hidden again writes nothing, and the next save meets no conflict', async () => {
    const b = browser();
    const { id, tab } = await autosaving(b);
    const flushing = tab.flush();
    b.store.releaseRead();
    await flushing;
    expect(tab.getSaveState()).toEqual({ status: 'saved' });
    const saves = b.store.saves;
    await tab.flush();
    expect(b.store.saves).toBe(saves);
    tab.document.createText('b.tex', 'B');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(b.store.saves).toBe(saves + 1);
    expect(tab.getSaveState()).toEqual({ status: 'saved' });
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'b.tex': 'B' });
    await tab.close();
  });

  it('typed since too: both are stored, and the next save meets no conflict', async () => {
    const b = browser();
    const { id, tab } = await autosaving(b);
    tab.document.createText('b.tex', 'B');
    const flushing = tab.flush();
    b.store.releaseRead();
    await flushing;
    const saves = b.store.saves;
    tab.document.createText('c.tex', 'C');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(b.store.saves).toBe(saves + 1);
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'b.tex': 'B', 'c.tex': 'C' });
    await tab.close();
  });

  it("EditKept: another tab's save that came first is merged, not overwritten", async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const other = await b.tab().openProject(id);
    const tab = await b.tab().openProject(id);
    tab.setAutoCompile(false);
    other.document.createText('o.tex', 'O');
    await other.close();
    tab.document.createText('a.tex', 'A');
    b.store.holdNextRead();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    await b.store.reading;
    const closing = tab.close();
    await vi.advanceTimersByTimeAsync(0);
    b.store.releaseRead();
    await closing;
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'o.tex': 'O' });
  });

  it('RenameKept, EditKept: a rename from the dashboard of the same tab, waiting for its read as the editor leaves, is merged', async () => {
    const b = browser();
    const id = await b.tab().createProject('Old');
    const tab = await b.tab().openProject(id);
    b.store.holdNextRead();
    const renaming = b.tab().projects.rename(`local:${id}`, 'New');
    await b.store.reading;
    tab.document.createText('a.tex', 'A');
    const closing = tab.close();
    await vi.advanceTimersByTimeAsync(0);
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A' });
    b.store.releaseRead();
    await renaming;
    await closing;
    expect(await onDevice(b, id)).toMatchObject({ files: { 'a.tex': 'A' }, name: 'New' });
  });

  it('LinkKept, EditKept: a "Save to Google Drive" from the dashboard of the same tab, waiting for its read as the editor is hidden, is stored with the text', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    const dashboard = await b.tab().openProject(id);
    b.store.holdNextRead();
    const linking = dashboard.linkToRemote();
    await b.store.reading;
    tab.document.createText('a.tex', 'A');
    const flushing = tab.flush();
    await vi.advanceTimersByTimeAsync(0);
    b.store.releaseRead();
    await linking;
    await flushing;
    await dashboard.close();
    await autosave();
    expect(b.remote.files().map((f) => f.trashed)).toEqual([false]);
    expect(await onDevice(b, id)).toMatchObject({ files: { 'a.tex': 'A' }, remoteId: b.remote.files()[0]?.meta.remoteId });
    await tab.close();
  });
});

describe('a tab of an older version of the app, which saves no write counter (kept open across an update)', () => {
  /** The older version's tab saves the project with one more file: the whole record, unchecked, without what it does not know. */
  async function olderTabSaves(b: Browser, id: string, path: string, text: string): Promise<void> {
    const stored = await b.store.load(id);
    if (!stored) throw new Error('project gone');
    const doc = b.ports.documents.decode(stored.state);
    doc.createText(path, text);
    b.store.saveBeforeCounters({ ...stored, meta: { ...stored.meta, updatedAt: Date.now() }, state: doc.encode() });
    doc.destroy();
  }

  for (const how of ['autosave', 'close'] as const) {
    it(`EditKept: what the older tab saved twice stays on the device after the ${how} of a tab that read the first of its saves`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      await olderTabSaves(b, id, 'old1.tex', '1');
      const tab = await b.tab().openProject(id);
      await vi.advanceTimersByTimeAsync(10);
      await olderTabSaves(b, id, 'old2.tex', '2');
      tab.document.createText('a.tex', 'A');
      if (how === 'autosave') await autosave();
      else await tab.close();
      expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'old1.tex': '1', 'old2.tex': '2' });
      await tab.close();
    });
  }

  it('RenameKept: a dashboard rename that read the older tab\'s first save keeps what its second one added', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    await olderTabSaves(b, id, 'old1.tex', '1');
    b.store.holdLoads(1);
    const renaming = b.tab().projects.rename(`local:${id}`, 'New');
    await b.store.held;
    await vi.advanceTimersByTimeAsync(10);
    await olderTabSaves(b, id, 'old2.tex', '2');
    b.store.release();
    await renaming;
    expect(await onDevice(b, id)).toMatchObject({ files: { 'old1.tex': '1', 'old2.tex': '2' }, name: 'New' });
  });

  it('a project saved before the counter existed opens and saves at once, with no conflict on the first save', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    await olderTabSaves(b, id, 'old1.tex', '1');
    const tab = await b.tab().openProject(id);
    tab.setAutoCompile(false);
    const saves = b.store.saves;
    tab.document.createText('a.tex', 'A');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(b.store.saves).toBe(saves + 1);
    expect(tab.getSaveState()).toEqual({ status: 'saved' });
    expect((await onDevice(b, id))?.files).toEqual({ 'a.tex': 'A', 'old1.tex': '1' });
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
