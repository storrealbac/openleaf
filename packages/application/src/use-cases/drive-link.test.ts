// Linking a project to Google Drive ("Save to Google Drive": a Drive file is created, then the link is stored with
// the project). Each test forces the order of a counterexample of the formal review (drive-link-lifecycle and
// project-record-two-writers, VERDICT-cx<n>) through the fakes: a create Drive has applied but whose answer is held,
// a compile held open so that a closing session's flush comes late, a final run's update answer held.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, Ports } from '../index';
import type { Account } from '../shared/ports/auth';
import type { SaveCheck, SaveResult, StoredProject } from '../shared/ports/project-store';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, type RemoteProjectMeta } from '../shared/ports/remote-store';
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
  inMemoryPorts,
} from '../testing/index';
import { decodeProjectFile, encodeProjectFile } from '../index';
import { createApp } from './create-app';
import { AUTOSAVE_DEBOUNCE_MS } from './project-session';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };

/**
 * Drive, with answers that can be held: `holdNext(op)` makes the next call of that kind take effect in Drive at once
 * while its answer reaches the caller only on `release()` (a slow response on the wire). `loseNextCreate()` makes the
 * next create take effect in Drive while its answer never arrives (the connection drops).
 */
class HeldRemote extends MemoryRemoteStore {
  private holds: { op: 'create' | 'update'; gate: Promise<void>; release: () => void }[] = [];
  private armed: ('create' | 'update')[] = [];
  /** Settles once a held call has taken effect in Drive. */
  applied: Promise<void> = Promise.resolve();
  private onApplied: (() => void) | null = null;

  holdNext(op: 'create' | 'update'): void {
    this.armed.push(op);
    this.applied = new Promise<void>((resolve) => {
      this.onApplied = resolve;
    });
  }

  release(): void {
    for (const h of this.holds.splice(0)) h.release();
  }

  /** Lets the answer of one held call go, the n-th of those still held (in the order they were made). */
  releaseOne(n: number): void {
    this.holds.splice(n, 1)[0]?.release();
  }

  private losing = false;

  loseNextCreate(): void {
    this.losing = true;
  }

  override create(name: string, bytes: Uint8Array, id?: string): Promise<RemoteProjectMeta & { existed?: boolean }> {
    const answer = this.held('create', super.create(name, bytes, id));
    if (!this.losing) return answer;
    this.losing = false;
    return answer.then(() => {
      throw new RemoteNetworkError('create: the connection broke before the answer');
    });
  }

  override update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }> {
    return this.held('update', super.update(remoteId, bytes, expectedRevision));
  }

  private held<T>(op: 'create' | 'update', answer: Promise<T>): Promise<T> {
    const i = this.armed.indexOf(op);
    if (i < 0) return answer;
    this.armed.splice(i, 1);
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.holds.push({ op, gate, release });
    const applied = this.onApplied;
    return answer.then(
      async (value) => {
        applied?.();
        await gate;
        return value;
      },
      async (error: unknown) => {
        applied?.();
        await gate;
        throw error;
      },
    );
  }
}

/**
 * The store of one browser. `holdNextCheckedSave()` makes the next checked (not urgent) save write at once, as an
 * IndexedDB transaction created first commits first, while its answer reaches the caller only on `release()`.
 * `failNextCheckedSave(how)` makes the next checked save fail instead, its answer held the same way: 'error' writes
 * nothing and rejects (the browser's database failed that one transaction); 'gone' finds the record removed (deleted
 * from the dashboard in another tab just before it).
 * `holdNextUrgentSave()` makes the next urgent save write at once and answer only on `releaseUrgent()`: the IndexedDB
 * store answers an urgent save after a second transaction (its blobs), so a read created in between answers first.
 */
class HeldStore extends MemoryProjectStore {
  private urgentArmed = false;
  private urgentGate: Promise<void> = Promise.resolve();
  private openUrgent: () => void = () => {};

  holdNextUrgentSave(): void {
    this.urgentArmed = true;
    this.urgentGate = new Promise<void>((resolve) => {
      this.openUrgent = resolve;
    });
  }

  releaseUrgent(): void {
    this.openUrgent();
  }

  private armed = false;
  private failing: 'error' | 'gone' | null = null;
  private gate: Promise<void> = Promise.resolve();
  private open: () => void = () => {};
  /** Settles once the held save has written. */
  held: Promise<void> = Promise.resolve();
  private onHeld: () => void = () => {};

  holdNextCheckedSave(): void {
    this.armed = true;
    this.gate = new Promise<void>((resolve) => {
      this.open = resolve;
    });
    this.held = new Promise<void>((resolve) => {
      this.onHeld = resolve;
    });
  }

  private loadArmed = false;
  private loadGate: Promise<void> = Promise.resolve();
  private openLoad: () => void = () => {};
  /** Settles once the held load has read the record. */
  loading: Promise<void> = Promise.resolve();
  private onLoading: () => void = () => {};

  /**
   * The next load reads the record when it is called, as a created IndexedDB transaction does, and answers only on
   * `releaseLoad()`: writes issued meanwhile land after its read.
   */
  holdNextLoad(): void {
    this.loadArmed = true;
    this.loadGate = new Promise<void>((resolve) => {
      this.openLoad = resolve;
    });
    this.loading = new Promise<void>((resolve) => {
      this.onLoading = resolve;
    });
  }

  releaseLoad(): void {
    this.openLoad();
  }

  override load(id: string): Promise<StoredProject | null> {
    const answer = super.load(id);
    if (!this.loadArmed) return answer;
    this.loadArmed = false;
    this.onLoading();
    const gate = this.loadGate;
    return answer.then(async (record) => {
      await gate;
      return record;
    });
  }

  failNextCheckedSave(how: 'error' | 'gone'): void {
    this.holdNextCheckedSave();
    this.failing = how;
  }

  release(): void {
    this.open();
  }

  override save(project: StoredProject, check?: SaveCheck): Promise<SaveResult> {
    if (check?.urgent && this.urgentArmed) {
      this.urgentArmed = false;
      const gate = this.urgentGate;
      return super.save(project, check).then(async (result) => {
        await gate;
        return result;
      });
    }
    if (!this.armed || !check || check.urgent) return super.save(project, check);
    const failing = this.failing;
    this.failing = null;
    if (failing === 'gone') void this.remove(project.meta.id);
    const answer = failing === 'error' ? Promise.reject(new Error('storage failed')) : super.save(project, check);
    this.armed = false;
    this.onHeld();
    const gate = this.gate;
    return answer.then(
      async (result) => {
        await gate;
        return result;
      },
      async (error: unknown) => {
        await gate;
        throw error;
      },
    );
  }
}

interface Browser {
  ports: Ports;
  store: HeldStore;
  remote: HeldRemote;
  compiler: FakeCompiler;
  /** Every tab of this browser runs its own app on the one store (one IndexedDB database) and the one Drive. */
  tab: () => App;
}

function browser(): Browser {
  const store = new HeldStore();
  const remote = new HeldRemote({ accountName: 'Ada Lovelace' });
  const compiler = new FakeCompiler();
  const organization = new MemoryOrganizationDevice();
  let n = 0;
  const ports = (): Ports => ({
    ...inMemoryPorts(),
    compiler,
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
  return { ports: first, store, remote, compiler, tab: () => createApp(ports()) };
}

/** The Drive files of this account that are not in Drive's trash. */
const liveFiles = (b: Browser) => b.remote.files().filter((f) => !f.trashed).map((f) => f.meta.remoteId);

/** The Drive file the device's record of the project is linked to. */
async function storedLink(b: Browser, id: string): Promise<string | null> {
  return (await b.store.load(id))?.remote?.remoteId ?? null;
}

/** Live Drive files that nothing on the device names: the project's record links to none of them. */
async function unknownFiles(b: Browser, id: string): Promise<string[]> {
  const linked = await storedLink(b, id);
  return liveFiles(b).filter((remoteId) => remoteId !== linked);
}

/** How a promise settled, without letting a rejection escape. */
function outcome(p: Promise<unknown>): Promise<'resolved' | 'rejected'> {
  return p.then(
    () => 'resolved' as const,
    () => 'rejected' as const,
  );
}

/** Runs fake time past the autosave delay and the compile an edit starts. */
const autosave = () => vi.advanceTimersByTimeAsync(5 * AUTOSAVE_DEBOUNCE_MS);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a session closed while its first link is in flight', () => {
  it('drive-link cx9: a close right after the click does not end in a success with nothing linked', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    const linking = outcome(session.linkToRemote());
    const closing = session.close();
    const result = await linking;
    await closing;
    await autosave();
    if (result === 'resolved') expect(await storedLink(b, id)).not.toBeNull();
    expect(await unknownFiles(b, id)).toEqual([]);
  });

  it('drive-link cx1: a close while Drive creates the file still stores the link, and linkToRemote resolves only with it stored', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    expect(liveFiles(b)).toHaveLength(1);
    const closing = session.close();
    b.remote.release();
    const result = await linking;
    await closing;
    await autosave();
    if (result === 'resolved') expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
    expect(await unknownFiles(b, id)).toEqual([]);
  });

  it('final review, item 3: a close while Drive creates the file, then a link the device cannot store, ends in an error and leaves no file in Drive', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    const closing = session.close();
    await closing;
    // The claim's read of the record fails (the browser's storage, for one).
    vi.spyOn(b.store, 'load').mockRejectedValueOnce(new Error('storage failed'));
    b.remote.release();
    expect(await linking).toBe('rejected');
    await autosave();
    expect(await storedLink(b, id)).toBeNull();
    expect(liveFiles(b)).toEqual([]);
  });

  it('drive-link cx6: coming back and saving to Drive again while the first answer is still on the wire leaves one live file, the linked one', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking1 = outcome(first.linkToRemote());
    await b.remote.applied;
    const closing = first.close();
    const second = await b.tab().openProject(id);
    const linking2 = outcome(second.linkToRemote());
    expect(await linking2).toBe('resolved');
    b.remote.release();
    await linking1;
    await closing;
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await unknownFiles(b, id)).toEqual([]);
    expect(second.isLinked()).toBe(true);
    await second.close();
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
  });

  it('NoDuplicateFile (drive-link VERDICT-after2-N1): a leave while the second claim reads the record does not erase the link stored first and orphan its file', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking1 = outcome(first.linkToRemote());
    await b.remote.applied;
    await first.close();
    // Opened again, typed in, and saved to Drive again while the first file's answer is still on the wire.
    const second = await b.tab().openProject(id);
    second.document.createText('a.tex', 'A');
    b.remote.holdNext('create');
    const linking2 = outcome(second.linkToRemote());
    await b.remote.applied;
    expect(liveFiles(b)).toHaveLength(2);
    // The second answer comes first: its claim reads the record (no link yet), and that read's answer is held.
    b.store.holdNextLoad();
    b.remote.releaseOne(1);
    await b.store.loading;
    // The first answer: its closed session stores its link.
    b.remote.release();
    expect(await linking1).toBe('resolved');
    const file1 = await storedLink(b, id);
    expect(file1).not.toBeNull();
    // The user leaves the second session before its read is answered: its urgent save carries no link.
    const closing = second.close();
    await vi.advanceTimersByTimeAsync(0);
    b.store.releaseLoad();
    await linking2;
    await closing;
    await autosave();
    expect(await unknownFiles(b, id)).toEqual([]);
    expect(liveFiles(b)).toHaveLength(1);
  });

  for (const order of ['memory', 'IndexedDB', 'memory, page hidden first'] as const) {
    it(`NoDuplicateFile (drive-link VERDICT-after3-N1b, order: ${order}): a leave while the second claim's write is refused does not orphan the file stored first`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const first = await b.tab().openProject(id);
      b.remote.holdNext('create');
      const linking1 = outcome(first.linkToRemote());
      await b.remote.applied;
      await first.close();
      const second = await b.tab().openProject(id);
      second.document.createText('a.tex', 'A');
      b.remote.holdNext('create');
      const linking2 = outcome(second.linkToRemote());
      await b.remote.applied;
      expect(liveFiles(b)).toHaveLength(2);
      // Both claims read the record without a link: the second's read first, its answer held.
      b.store.holdNextLoad();
      b.remote.releaseOne(1);
      await b.store.loading;
      b.remote.release();
      expect(await linking1).toBe('resolved');
      const file1 = await storedLink(b, id);
      expect(file1).not.toBeNull();
      // The second claim takes its link and writes: refused (the first one's is stored), the refusal held.
      b.store.holdNextCheckedSave();
      b.store.releaseLoad();
      await b.store.held;
      // The user leaves meanwhile: the urgent save carries the second link, over the first one.
      second.document.createText('b.tex', 'B');
      if (order === 'IndexedDB') b.store.holdNextUrgentSave();
      if (order === 'memory, page hidden first') {
        void second.flush();
        second.document.createText('c.tex', 'C');
      }
      const closing = second.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(await storedLink(b, id)).not.toBe(file1);
      b.store.release();
      // IndexedDB: the claim's second read answers before the urgent save does.
      await vi.advanceTimersByTimeAsync(0);
      b.store.releaseUrgent();
      await linking2;
      await closing;
      await autosave();
      expect(await unknownFiles(b, id)).toEqual([]);
      expect(liveFiles(b)).toHaveLength(1);
      expect(await storedLink(b, id)).toBe(file1);
    });
  }

  for (const window of ['load', 'refused write'] as const) {
    it(`NoDuplicateFile (drive-link VERDICT-after3-N1c, ${window}): two "Save as a new file", with a leave in the second claim, leave one live file, the one stored first`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const start = await b.tab().openProject(id);
      await start.linkToRemote();
      await start.close();
      await autosave();
      const file0 = liveFiles(b)[0] ?? '';
      b.remote.removeBehind(file0);
      /** A session of the project that found its Drive file gone. */
      const open = async () => {
        const session = await b.tab().openProject(id);
        await session.syncNow();
        await vi.waitFor(() => {
          expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
        });
        return session;
      };
      const first = await open();
      b.remote.holdNext('create');
      const linking1 = outcome(first.linkToRemote());
      await b.remote.applied;
      await first.close();
      const second = await open();
      second.document.createText('a.tex', 'A');
      b.remote.holdNext('create');
      const linking2 = outcome(second.linkToRemote());
      await b.remote.applied;
      expect(liveFiles(b)).toHaveLength(2);
      b.store.holdNextLoad();
      b.remote.releaseOne(1);
      await b.store.loading;
      b.remote.release();
      expect(await linking1).toBe('resolved');
      const file1 = await storedLink(b, id);
      expect(file1).not.toBe(file0);
      let closing: Promise<void>;
      if (window === 'load') {
        // Left while the claim's read is open: the urgent save carries the gone file.
        closing = second.close();
        await vi.advanceTimersByTimeAsync(0);
        expect(await storedLink(b, id)).toBe(file0);
        b.store.releaseLoad();
      } else {
        b.store.holdNextCheckedSave();
        b.store.releaseLoad();
        await b.store.held;
        second.document.createText('b.tex', 'B');
        closing = second.close();
        await vi.advanceTimersByTimeAsync(0);
        expect(await storedLink(b, id)).not.toBe(file1);
        b.store.release();
      }
      await linking2;
      await closing;
      await autosave();
      expect(await unknownFiles(b, id)).toEqual([]);
      expect(liveFiles(b)).toHaveLength(1);
      expect(await storedLink(b, id)).toBe(file1);
    });
  }

  it('drive-link cx6, then again: a third "Save to Google Drive" after both settled creates no file', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking = outcome(first.linkToRemote());
    await b.remote.applied;
    const closing = first.close();
    b.remote.release();
    await linking;
    await closing;
    const again = await b.tab().openProject(id);
    await again.linkToRemote();
    await again.close();
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
  });
});

describe("a closing session's flush around the moment the link is stored", () => {
  it('drive-link cx3, cx10, cx14: the flush of a session closed before the link was made does not erase it, and linkToRemote resolves with it stored', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    // A compile held open: the first session's close waits for it before its flush.
    let finishCompile = (): void => {};
    b.compiler.enqueue(
      (req) =>
        new Promise((resolve) => {
          finishCompile = () => resolve(b.compiler.simulate(req));
        }),
    );
    first.compileNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.compiler.inFlight).toBe(1);
    first.document.createText('a.tex', 'A');
    const closing = first.close();
    // "Save to Google Drive" on the dashboard (or the project opened again): a session of its own.
    const second = await b.tab().openProject(id);
    await second.linkToRemote();
    const remoteId = liveFiles(b)[0];
    expect(await storedLink(b, id)).toBe(remoteId);
    await second.close();
    finishCompile();
    await closing;
    await autosave();
    expect(await storedLink(b, id)).toBe(remoteId);
    expect(await unknownFiles(b, id)).toEqual([]);
    const stored = await b.store.load(id);
    const doc = b.ports.documents.decode(stored?.state ?? new Uint8Array());
    expect(doc.readText('a.tex')).toBe('A');
    doc.destroy();
  });
});

describe('a session that leaves while the link of its new Drive file is being stored (drive-link VERDICT-after-B1)', () => {
  /** Makes the session dirty and gets the link's claim to the point where its write is in the store, answer held. */
  async function claimWriting(b: Browser, session: Awaited<ReturnType<App['openProject']>>): Promise<{ linking: Promise<'resolved' | 'rejected'> }> {
    session.document.createText('a.tex', 'A');
    await autosave();
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    b.store.holdNextCheckedSave();
    b.remote.release();
    await b.store.held;
    // Typed after the claim took its snapshot: the leave below has something to save.
    session.document.createText('b.tex', 'B');
    // In an object: an async function would otherwise wait for the link it returns.
    return { linking };
  }

  it('NoOrphanFileAtRest (after-B1): a close while the claim writes still leaves the new file linked on the device', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    const { linking } = await claimWriting(b, session);
    const closing = session.close();
    await vi.advanceTimersByTimeAsync(0);
    b.store.release();
    expect(await linking).toBe('resolved');
    await closing;
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
    expect(await unknownFiles(b, id)).toEqual([]);
  });

  it('LinkStoredWhenResolved (after-B1): a flush (hidden page) while the claim writes leaves the new file linked on the device', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    const { linking } = await claimWriting(b, session);
    const flushing = session.flush();
    b.store.release();
    expect(await linking).toBe('resolved');
    await flushing;
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
    await session.close();
  });
});

describe('a session that leaves while the write of its link waits for its read', () => {
  type Session = Awaited<ReturnType<App['openProject']>>;

  /** The link's claim is at the store, its write waiting for its read; something was typed since. */
  async function claimWaiting(b: Browser, session: Session): Promise<{ linking: Promise<'resolved' | 'rejected'> }> {
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    b.store.holdNextRead();
    b.remote.release();
    await b.store.reading;
    session.document.createText('b.tex', 'B');
    return { linking };
  }

  for (const how of ['hidden', 'left'] as const) {
    it(`NoOrphanFileAtRest, LinkStoredWhenResolved: ${how}, the page going on: one file, linked, and kept when an older tab saves later`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const start = await b.tab().openProject(id);
      await start.linkToRemote();
      await start.close();
      await autosave();
      const file0 = liveFiles(b)[0] ?? '';
      const older = await b.tab().openProject(id);
      const session = await b.tab().openProject(id);
      b.remote.removeBehind(file0);
      await session.syncNow();
      await vi.waitFor(() => {
        expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
      });
      const { linking } = await claimWaiting(b, session);
      const leaving = how === 'hidden' ? session.flush() : session.close();
      await vi.advanceTimersByTimeAsync(0);
      b.store.releaseRead();
      expect(await linking).toBe('resolved');
      await leaving;
      const file1 = await storedLink(b, id);
      expect(liveFiles(b)).toEqual([file1]);
      older.document.createText('o.tex', 'O');
      await autosave();
      expect(await storedLink(b, id)).toBe(file1);
      await older.close();
      await session.close();
      await autosave();
      expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
      const doc = b.ports.documents.decode((await b.store.load(id))?.state ?? new Uint8Array());
      expect([doc.readText('b.tex'), doc.readText('o.tex')]).toEqual(['B', 'O']);
      doc.destroy();
    });

    it(`${how}, and the page goes: what was typed is on the device, with the link of the file that was made`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const session = await b.tab().openProject(id);
      await claimWaiting(b, session);
      if (how === 'hidden') void session.flush();
      else void session.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(await unknownFiles(b, id)).toEqual([]);
      const doc = b.ports.documents.decode((await b.store.load(id))?.state ?? new Uint8Array());
      expect(doc.readText('b.tex')).toBe('B');
      doc.destroy();
    });
  }

  it('NoDuplicateFile: a link another session stored before that write stays, and the file just made goes to the trash', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    const second = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking1 = outcome(first.linkToRemote());
    await b.remote.applied;
    b.remote.holdNext('create');
    const linking = outcome(second.linkToRemote());
    await b.remote.applied;
    b.store.holdNextRead();
    b.remote.releaseOne(1);
    await b.store.reading;
    second.document.createText('b.tex', 'B');
    // The second claim read the record before the first one's link, and its write waits behind that link's.
    b.remote.release();
    expect(await linking1).toBe('resolved');
    const file1 = await storedLink(b, id);
    expect(file1).not.toBeNull();
    const closing = second.close();
    await vi.advanceTimersByTimeAsync(0);
    b.store.releaseRead();
    expect(await linking).toBe('resolved');
    await closing;
    await first.close();
    await autosave();
    expect(await storedLink(b, id)).toBe(file1);
    expect(liveFiles(b)).toEqual([file1]);
  });

  it('NoStoredTrashedLink: the project deleted before that write, with something typed since: the record names no file in the trash', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    const { linking } = await claimWaiting(b, session);
    await b.store.remove(id);
    const closing = session.close();
    await vi.advanceTimersByTimeAsync(0);
    b.store.releaseRead();
    await linking;
    await closing;
    await autosave();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)].filter((file) => file !== null));
  });
});

describe("a claim whose write fails while the session closes (drive-link VERDICT-after2-N2)", () => {
  /**
   * The record names no file this device sent to Drive's trash, and the link's outcome agrees with it: resolved, the
   * record names the one live file; rejected, no file is left in Drive.
   */
  async function noTrashedLinkStored(b: Browser, id: string, result: 'resolved' | 'rejected'): Promise<void> {
    const trashed = b.remote.files().filter((f) => f.trashed).map((f) => f.meta.remoteId);
    const linked = await storedLink(b, id);
    expect(trashed).not.toContain(linked);
    expect(await unknownFiles(b, id)).toEqual([]);
    if (result === 'resolved') expect(liveFiles(b)).toEqual([linked]);
    else expect(liveFiles(b)).toEqual([]);
  }

  for (const how of ['error', 'gone'] as const) {
    it(`NoStoredTrashedLink (${how}): a leave while the claim's write fails leaves no link to a file in Drive's trash`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const session = await b.tab().openProject(id);
      b.remote.holdNext('create');
      const linking = outcome(session.linkToRemote());
      await b.remote.applied;
      // The claim's write (the session still open) fails, its answer held: the session holds the new link meanwhile.
      b.store.failNextCheckedSave(how);
      b.remote.release();
      await b.store.held;
      // The user types and leaves before the failure is handled: the close's urgent save is issued with the link.
      session.document.createText('a.tex', 'A');
      const closing = session.close();
      await vi.advanceTimersByTimeAsync(0);
      b.store.release();
      const result = await linking;
      await closing;
      await autosave();
      await noTrashedLinkStored(b, id, result);
    });
  }
});

describe('the question before closing the tab, for a project that was left (App.lastRunsInFlight)', () => {
  it('a first upload on its way counts until its link is stored', async () => {
    const b = browser();
    const app = b.tab();
    const id = await app.createProject('X');
    const session = await app.openProject(id);
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    expect(session.hasUnsynced()).toBe(true);
    await session.close();
    expect(app.lastRunsInFlight()).toBe(1);
    b.remote.release();
    expect(await linking).toBe('resolved');
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.lastRunsInFlight()).toBe(0);
  });

  it('a first upload that fails after the project was left counts no more', async () => {
    const b = browser();
    const app = b.tab();
    const id = await app.createProject('X');
    const session = await app.openProject(id);
    b.remote.pause();
    b.remote.failNext('network');
    const linking = outcome(session.linkToRemote());
    await vi.waitFor(() => {
      expect(b.remote.inFlight).toBe(1);
    });
    await session.close();
    expect(app.lastRunsInFlight()).toBe(1);
    b.remote.resume();
    expect(await linking).toBe('rejected');
    await vi.advanceTimersByTimeAsync(0);
    expect(app.lastRunsInFlight()).toBe(0);
  });

  it('what is not in Drive yet counts from the leave on, also while the last save is still being stored', async () => {
    const b = browser();
    const app = b.tab();
    const id = await app.createProject('X');
    const session = await app.openProject(id);
    session.setAutoCompile(false);
    await session.linkToRemote();
    session.document.createText('a.tex', 'A');
    b.store.holdNextUrgentSave();
    const closing = session.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.lastRunsInFlight()).toBe(1);
    b.remote.pause();
    b.store.releaseUrgent();
    await closing;
    await vi.advanceTimersByTimeAsync(0);
    expect(app.lastRunsInFlight()).toBe(1);
    b.remote.resume();
    await autosave();
    expect(app.lastRunsInFlight()).toBe(0);
  });

  it('a project with everything in Drive, or only on this device, never counts', async () => {
    const b = browser();
    const app = b.tab();
    const id = await app.createProject('X');
    const local = await app.openProject(id);
    local.document.createText('a.tex', 'A');
    const closing = local.close();
    expect(app.lastRunsInFlight()).toBe(0);
    await closing;
    const session = await app.openProject(id);
    await session.linkToRemote();
    const again = session.close();
    expect(app.lastRunsInFlight()).toBe(0);
    await again;
  });
});

it('a listener of the project list that throws as the link is stored takes nothing back: the file stays, linked', async () => {
  const b = browser();
  const app = b.tab();
  const id = await app.createProject('X');
  app.projects.onChange(() => {
    throw new Error('a broken listener');
  });
  const session = await app.openProject(id);
  expect(await outcome(session.linkToRemote())).toBe('resolved');
  expect(session.isLinked()).toBe(true);
  expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
  await session.close();
});

describe('a "Save to Google Drive" that fails after another tab saved the project there', () => {
  for (const merged of [true, false]) {
    it(`the tab takes that file${merged ? ', met already by its autosave' : ''}: its edits are uploaded, and closing asks until they are`, async () => {
      const b = browser();
      const id = await b.tab().createProject('X');
      const tab1 = await b.tab().openProject(id);
      tab1.setAutoCompile(false);
      const tab2 = await b.tab().openProject(id);
      tab2.setAutoCompile(false);
      // Tab 1's create is on its way; tab 2's goes through meanwhile.
      const create = vi.spyOn(b.remote, 'create');
      let fail = (): void => {};
      create.mockImplementationOnce(() => new Promise((_, reject) => {
        fail = () => reject(new RemoteNetworkError('no network'));
      }));
      const linking = outcome(tab1.linkToRemote());
      await vi.waitFor(() => {
        expect(create).toHaveBeenCalledTimes(1);
      });
      await tab2.linkToRemote();
      const file = await storedLink(b, id);
      expect(file).not.toBeNull();
      tab1.document.createText('a.tex', 'A');
      if (merged) await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
      fail();
      expect(await linking).toBe('resolved');
      expect(tab1.isLinked()).toBe(true);
      expect(tab1.hasUnsynced()).toBe(true);
      await autosave();
      await tab1.syncNow();
      expect(tab1.getSyncState().status).toBe('synced');
      expect(tab1.hasUnsynced()).toBe(false);
      const content = await decodeProjectFile(b.ports, b.remote.file(file ?? '')?.bytes ?? new Uint8Array());
      const doc = b.ports.documents.decode(content.state);
      expect(doc.readText('a.tex')).toBe('A');
      doc.destroy();
      await tab1.close();
      await tab2.close();
      await autosave();
      expect(liveFiles(b)).toEqual([file]);
      expect(await storedLink(b, id)).toBe(file);
    });
  }

  it('with no link stored, it ends in the error and the project stays on this device, as before', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    b.remote.failNext('network');
    await expect(tab.linkToRemote()).rejects.toBeInstanceOf(RemoteNetworkError);
    expect(tab.getSyncState()).toEqual({ status: 'local-only' });
    expect(tab.hasUnsynced()).toBe(false);
    await tab.close();
  });
});

describe('a link the device cannot store, with the session open (drive-link cx8, cx11)', () => {
  /** Every save fails from now on, as in a browser whose storage is full; mockRestore() ends it. */
  const storageFull = (b: Browser) => vi.spyOn(b.store, 'save').mockRejectedValue(Object.assign(new Error('no space left'), { name: 'QuotaExceededError' }));

  it('LinkStoredWhenResolved (cx11): "Save to Google Drive" ends in an error, its file goes to the trash and the session does not keep the link', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    session.document.createText('a.tex', 'A');
    const full = storageFull(b);
    expect(await outcome(session.linkToRemote())).toBe('rejected');
    expect(session.isLinked()).toBe(false);
    expect(session.getSyncState()).toEqual({ status: 'local-only' });
    expect(session.getSaveState()).toMatchObject({ status: 'error', reason: 'storage-full' });
    expect(liveFiles(b)).toEqual([]);
    full.mockRestore();
    // The next save stores what was typed, and no link.
    session.document.createText('b.tex', 'B');
    await autosave();
    const stored = await b.store.load(id);
    expect(stored?.remote).toBeNull();
    const doc = b.ports.documents.decode(stored?.state ?? new Uint8Array());
    expect([doc.readText('a.tex'), doc.readText('b.tex')]).toEqual(['A', 'B']);
    doc.destroy();
    // With space again, the same button works.
    await session.linkToRemote();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
    await session.close();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
  });

  it('NoDuplicateFile (cx8): saving again after coming back leaves one live file, the linked one', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    const full = storageFull(b);
    expect(await outcome(first.linkToRemote())).toBe('rejected');
    await first.close().catch(() => {});
    full.mockRestore();
    const second = await b.tab().openProject(id);
    expect(second.isLinked()).toBe(false);
    await second.linkToRemote();
    await second.close();
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await unknownFiles(b, id)).toEqual([]);
  });

  it('"Save as a new file" that cannot be stored leaves the project linked to its gone file, as before, with its access list', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    await session.linkToRemote();
    const file0 = liveFiles(b)[0] ?? '';
    await session.enableSharing();
    await autosave();
    b.remote.removeBehind(file0);
    await session.syncNow();
    await vi.waitFor(() => {
      expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    const full = storageFull(b);
    expect(await outcome(session.linkToRemote())).toBe('rejected');
    full.mockRestore();
    expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    expect(session.isShared()).toBe(true);
    expect(liveFiles(b)).toEqual([]);
    session.document.createText('a.tex', 'A');
    await autosave();
    expect(await storedLink(b, id)).toBe(file0);
    expect((await b.store.load(id))?.access).not.toBeNull();
    await session.linkToRemote();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
    await session.close();
  });

  it('a link that a hidden page stored while the claim failed is kept: the file it names stays in Drive', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    b.store.failNextCheckedSave('error');
    b.remote.release();
    await b.store.held;
    session.document.createText('a.tex', 'A');
    const flushing = session.flush();
    b.store.release();
    expect(await linking).toBe('resolved');
    await flushing;
    expect(session.isLinked()).toBe(true);
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
    await session.close();
    await autosave();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
  });
});

describe('a create whose answer is lost (drive-link cx2, cx5)', () => {
  /** The text files of the project in this Drive file. */
  async function inDrive(b: Browser, remoteId: string): Promise<Record<string, string>> {
    const bytes = b.remote.file(remoteId)?.bytes ?? new Uint8Array();
    const content = await decodeProjectFile(b.ports, bytes);
    const doc = b.ports.documents.decode(content.state);
    try {
      const files: Record<string, string> = {};
      for (const [path, entry] of doc.listFiles()) if (entry.kind === 'text' && path !== 'main.tex') files[path] = doc.readText(path);
      return files;
    } finally {
      doc.destroy();
    }
  }

  /** A session whose first "Save to Google Drive" made a file and lost the answer. */
  async function lostOnce(b: Browser) {
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    session.document.createText('a.tex', 'A');
    b.remote.loseNextCreate();
    expect(await outcome(session.linkToRemote())).toBe('rejected');
    expect(session.isLinked()).toBe(false);
    const lost = liveFiles(b)[0] ?? '';
    return { id, session, lost };
  }

  it('NoDuplicateFile (cx5): the next "Save to Google Drive" takes the file that exists, and what was typed since reaches it', async () => {
    const b = browser();
    const { id, session, lost } = await lostOnce(b);
    session.document.createText('b.tex', 'B');
    expect(await outcome(session.linkToRemote())).toBe('resolved');
    expect(liveFiles(b)).toEqual([lost]);
    expect(await storedLink(b, id)).toBe(lost);
    await session.syncNow();
    expect(session.getSyncState().status).toBe('synced');
    expect(await inDrive(b, lost)).toEqual({ 'a.tex': 'A', 'b.tex': 'B' });
    await session.close();
    await autosave();
    expect(await unknownFiles(b, id)).toEqual([]);
  });

  it('what another device saved into that file meanwhile is merged, not overwritten', async () => {
    const b = browser();
    const { session, lost } = await lostOnce(b);
    const content = await decodeProjectFile(b.ports, b.remote.file(lost)?.bytes ?? new Uint8Array());
    const theirs = b.ports.documents.decode(content.state);
    theirs.createText('theirs.tex', 'T');
    b.remote.writeBehind(lost, await encodeProjectFile(b.ports, { state: theirs.encode(), blobs: new Map(), access: null, chat: null }, 1));
    theirs.destroy();
    await session.linkToRemote();
    await session.syncNow();
    expect(session.getSyncState().status).toBe('synced');
    expect(session.document.readText('theirs.tex')).toBe('T');
    expect(await inDrive(b, lost)).toEqual({ 'a.tex': 'A', 'theirs.tex': 'T' });
    await session.close();
  });

  it('a project shared before, whose new file another tab made, is taken unshared: the old room does not go into that file', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    await tab1.linkToRemote();
    const file1 = liveFiles(b)[0] ?? '';
    await tab1.enableSharing();
    await autosave();
    const tab2 = await b.tab().openProject(id);
    b.remote.removeBehind(file1);
    for (const tab of [tab1, tab2]) {
      await tab.syncNow();
      await vi.waitFor(() => {
        expect(tab.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
      });
    }
    await tab2.linkToRemote();
    const file2 = (await storedLink(b, id)) ?? '';
    // Tab 1 still shows the gone file: "Save as a new file" takes tab 2's.
    expect(tab1.isShared()).toBe(true);
    await tab1.linkToRemote();
    expect(tab1.isShared()).toBe(false);
    tab1.document.createText('a.tex', 'A');
    await autosave();
    await tab1.syncNow();
    expect(tab1.getSyncState().status).toBe('synced');
    expect((await decodeProjectFile(b.ports, b.remote.file(file2)?.bytes ?? new Uint8Array())).access).toBeNull();
    expect((await b.store.load(id))?.access ?? null).toBeNull();
    await tab1.close();
    await tab2.close();
  });

  it("an older tab's record of the gone file gives neither its link nor its access list to the new file", async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    await tab1.linkToRemote();
    const file1 = liveFiles(b)[0] ?? '';
    await tab1.enableSharing();
    await autosave();
    const old = await b.store.load(id);
    expect(old?.access).not.toBeNull();
    b.remote.removeBehind(file1);
    await tab1.syncNow();
    await vi.waitFor(() => {
      expect(tab1.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    await tab1.linkToRemote();
    const file2 = (await storedLink(b, id)) ?? '';
    // A tab that went before it could merge, or one of an older version, stored its record: the gone file, its list.
    if (old) await b.store.save(old);
    tab1.document.createText('a.tex', 'A');
    await autosave();
    await tab1.syncNow();
    expect(tab1.isShared()).toBe(false);
    expect(await storedLink(b, id)).toBe(file2);
    expect((await b.store.load(id))?.access ?? null).toBeNull();
    expect((await decodeProjectFile(b.ports, b.remote.file(file2)?.bytes ?? new Uint8Array())).access).toBeNull();
    await tab1.close();
  });

  it('a file the person trashed meanwhile is not taken: the next save makes another', async () => {
    const b = browser();
    const { id, session, lost } = await lostOnce(b);
    b.remote.removeBehind(lost);
    expect(await outcome(session.linkToRemote())).toBe('resolved');
    expect(liveFiles(b)).toHaveLength(1);
    expect(liveFiles(b)).not.toContain(lost);
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
    await session.close();
  });

  it('a project linked meanwhile by another tab takes that link, and the file of the lost answer goes to the trash', async () => {
    const b = browser();
    const { id, session, lost } = await lostOnce(b);
    const other = await b.tab().openProject(id);
    await other.linkToRemote();
    const file = await storedLink(b, id);
    expect(file).not.toBe(lost);
    expect(await outcome(session.linkToRemote())).toBe('resolved');
    expect(session.isLinked()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(liveFiles(b)).toEqual([file]);
    await session.close();
    await other.close();
  });

  it.each([
    ['sign-in', new RemoteAuthError('not signed in')],
    ['network', new RemoteNetworkError('no network')],
    ['quota', new RemoteQuotaError('rate limited')],
  ] as const)('a %s error as the id is asked for ends the save, as it would end the create: no file is made, and the next one has an id', async (_, error) => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    vi.spyOn(b.remote, 'newFileId').mockRejectedValueOnce(error);
    const create = vi.spyOn(b.remote, 'create');
    await expect(session.linkToRemote()).rejects.toBe(error);
    expect(create).not.toHaveBeenCalled();
    expect(session.getSyncState()).toEqual({ status: 'local-only' });
    await session.linkToRemote();
    expect(create.mock.calls[0]?.[2]).toEqual(expect.any(String));
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
    await session.close();
  });

  it.each([
    ['an answer without ids', new Error('create: Google Drive gave no file id')],
    ['a refusal of the call itself', new Error('create: Google Drive answered 400 badRequest')],
    ['a not found', new RemoteNotFoundError('create: Google Drive answered 404')],
  ] as const)('with %s, the file is made without an id, as before ids were asked for', async (_, error) => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    vi.spyOn(b.remote, 'newFileId').mockRejectedValue(error);
    const create = vi.spyOn(b.remote, 'create');
    await session.linkToRemote();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[2]).toBeUndefined();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
    await session.close();
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
  });

  it('the id of a file that was made and then trashed (its link could not be stored) is not used again', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    const full = vi.spyOn(b.store, 'save').mockRejectedValue(new Error('storage failed'));
    expect(await outcome(session.linkToRemote())).toBe('rejected');
    full.mockRestore();
    expect(await outcome(session.linkToRemote())).toBe('resolved');
    expect(b.remote.files()).toHaveLength(2);
    expect(liveFiles(b)).toEqual([await storedLink(b, id)]);
    await session.close();
  });
});

describe('two writers that link one project', () => {
  it('two-writers cx9: after the dashboard linked the project and an open tab autosaved, the next "Save to Google Drive" creates no file', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab = await b.tab().openProject(id);
    const dashboard = await b.tab().openProject(id);
    await dashboard.linkToRemote();
    await dashboard.close();
    tab.document.createText('a.tex', 'A');
    await autosave();
    const again = await b.tab().openProject(id);
    await again.linkToRemote();
    await again.close();
    await tab.close();
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await unknownFiles(b, id)).toEqual([]);
  });

  it('two-writers cx10: a tab that opened before another tab stored the link takes that link instead of creating a second file', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    const tab2 = await b.tab().openProject(id);
    await tab1.linkToRemote();
    await tab2.linkToRemote();
    expect(liveFiles(b)).toHaveLength(1);
    expect(tab2.isLinked()).toBe(true);
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
    await tab1.close();
    await tab2.close();
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
  });

  it('two-writers cx11: two tabs that both created a file keep the link stored first, and the other file goes to the trash', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    const tab2 = await b.tab().openProject(id);
    b.remote.pause();
    const linking1 = outcome(tab1.linkToRemote());
    const linking2 = outcome(tab2.linkToRemote());
    await vi.waitFor(() => {
      expect(b.remote.inFlight).toBe(2);
    });
    b.remote.resume();
    expect(await linking1).toBe('resolved');
    expect(await linking2).toBe('resolved');
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await unknownFiles(b, id)).toEqual([]);
    expect(tab1.isLinked()).toBe(true);
    expect(tab2.isLinked()).toBe(true);
    tab1.document.createText('a.tex', 'A');
    tab2.document.createText('b.tex', 'B');
    await tab1.close();
    await tab2.close();
    await autosave();
    expect(liveFiles(b)).toHaveLength(1);
    expect(await storedLink(b, id)).toBe(liveFiles(b)[0]);
  });
});

describe('"Save as a new file" for a shared project whose Drive file is gone (final review, item 1)', () => {
  it('the new file starts unshared: the stored access list is gone, and the project opens again unshared', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    await session.linkToRemote();
    const first = liveFiles(b)[0] ?? '';
    await session.enableSharing();
    expect(session.isShared()).toBe(true);
    expect((await b.store.load(id))?.access).not.toBeNull();
    b.remote.removeBehind(first);
    await session.syncNow();
    await vi.waitFor(() => {
      expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    await session.linkToRemote();
    expect(await storedLink(b, id)).not.toBe(first);
    expect(session.isShared()).toBe(false);
    expect((await b.store.load(id))?.access ?? null).toBeNull();
    await session.close();
    await autosave();
    expect((await b.store.load(id))?.access ?? null).toBeNull();
    const again = await b.tab().openProject(id);
    expect(again.isShared()).toBe(false);
    expect(again.getCollabState()).toEqual({ status: 'off' });
    await again.close();
  });

  it('closed while Drive creates the new file: the link is stored without the old access list', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    await session.linkToRemote();
    const first = liveFiles(b)[0] ?? '';
    await session.enableSharing();
    b.remote.removeBehind(first);
    await session.syncNow();
    await vi.waitFor(() => {
      expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    b.remote.holdNext('create');
    const linking = outcome(session.linkToRemote());
    await b.remote.applied;
    const closing = session.close();
    b.remote.release();
    expect(await linking).toBe('resolved');
    await closing;
    await autosave();
    const stored = await b.store.load(id);
    expect(stored?.remote?.remoteId).not.toBe(first);
    expect(stored?.access ?? null).toBeNull();
    const again = await b.tab().openProject(id);
    expect(again.isShared()).toBe(false);
    await again.close();
  });
});

describe('"Keep on this device" counts for every session of the project (drive-link N3, trace-after2-2)', () => {
  /** A linked project whose Drive file is gone, and a session of each tab that opened it while it was there. */
  async function goneInTwoSessions(b: Browser, sameTab: boolean) {
    const app = b.tab();
    const id = await app.createProject('X');
    const start = await app.openProject(id);
    await start.linkToRemote();
    await start.close();
    await autosave();
    const file = liveFiles(b)[0] ?? '';
    const other = await app.openProject(id);
    const keeper = await (sameTab ? app : b.tab()).openProject(id);
    await vi.waitFor(() => {
      expect(other.getSyncState()).toMatchObject({ status: 'synced' });
    });
    return { id, file, other, keeper };
  }

  /** The keeper finds the file gone and lets it go. */
  async function keepHere(b: Browser, file: string, keeper: Awaited<ReturnType<App['openProject']>>): Promise<void> {
    b.remote.removeBehind(file);
    await keeper.syncNow();
    await vi.waitFor(() => {
      expect(keeper.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    await keeper.unlinkFromRemote();
  }

  for (const sameTab of [false, true]) {
    const where = sameTab ? 'the same tab' : 'another tab';

    it(`StoredLinkIsLatest: the autosave of a session in ${where} does not store the forgotten link again, and that session is device-only too`, async () => {
      const b = browser();
      const { id, file, other, keeper } = await goneInTwoSessions(b, sameTab);
      other.document.createText('a.tex', 'A');
      await keepHere(b, file, keeper);
      expect(await storedLink(b, id)).toBeNull();
      await autosave();
      expect(await storedLink(b, id)).toBeNull();
      expect(other.isLinked()).toBe(false);
      expect(other.getSyncState()).toEqual({ status: 'local-only' });
      await other.close();
      await keeper.close();
      await autosave();
      expect(await storedLink(b, id)).toBeNull();
    });

    it(`StoredLinkIsLatest: the close of a session in ${where} does not store the forgotten link again, and its last run writes nothing to the forgotten file`, async () => {
      const b = browser();
      const { id, file, other, keeper } = await goneInTwoSessions(b, sameTab);
      other.document.createText('a.tex', 'A');
      await keepHere(b, file, keeper);
      const calls = b.remote.calls.length;
      await other.close();
      await autosave();
      expect(await storedLink(b, id)).toBeNull();
      expect(b.remote.calls.slice(calls).filter((c) => c.remoteId === file)).toEqual([]);
      await keeper.close();
      expect(await storedLink(b, id)).toBeNull();
      const doc = b.ports.documents.decode((await b.store.load(id))?.state ?? new Uint8Array());
      expect(doc.readText('a.tex')).toBe('A');
      doc.destroy();
    });
  }

  it('StoredLinkIsLatest: an upload of another tab, answered after the file was let go, does not link the project again', async () => {
    const b = browser();
    const { id, file, other, keeper } = await goneInTwoSessions(b, false);
    other.document.createText('a.tex', 'A');
    await autosave();
    b.remote.holdNext('update');
    void other.syncNow();
    await b.remote.applied;
    await keepHere(b, file, keeper);
    expect(await storedLink(b, id)).toBeNull();
    b.remote.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await storedLink(b, id)).toBeNull();
    expect(other.isLinked()).toBe(false);
    await autosave();
    expect(await storedLink(b, id)).toBeNull();
    await other.close();
    await keeper.close();
    expect(await storedLink(b, id)).toBeNull();
  });

  it('a dashboard rename after it keeps the project on this device for the tabs still open', async () => {
    const b = browser();
    const { id, file, other, keeper } = await goneInTwoSessions(b, false);
    await keepHere(b, file, keeper);
    await b.tab().projects.rename(`local:${id}`, 'New');
    other.document.createText('a.tex', 'A');
    await autosave();
    expect(await storedLink(b, id)).toBeNull();
    expect(other.isLinked()).toBe(false);
    await other.close();
    await keeper.close();
  });

  it('saving to Google Drive again after it makes a new file, which the other tabs take', async () => {
    const b = browser();
    const { id, file, other, keeper } = await goneInTwoSessions(b, false);
    await keepHere(b, file, keeper);
    other.document.createText('a.tex', 'A');
    await autosave();
    await keeper.linkToRemote();
    const again = await storedLink(b, id);
    expect(again).not.toBeNull();
    expect(again).not.toBe(file);
    other.document.createText('b.tex', 'B');
    await autosave();
    expect(await storedLink(b, id)).toBe(again);
    expect(other.isLinked()).toBe(true);
    await other.close();
    await keeper.close();
    await autosave();
    expect(await storedLink(b, id)).toBe(again);
    expect(liveFiles(b)).toEqual([again]);
  });
});

describe('a session and the stored project name two Drive files: the last one the person chose stays (drive-link VERDICT-after-B3)', () => {
  type Session = Awaited<ReturnType<App['openProject']>>;

  /** A project linked to a file that is gone from Drive, open in two tabs; the second found the file gone. */
  async function goneInTwoTabs(b: Browser) {
    const id = await b.tab().createProject('X');
    const start = await b.tab().openProject(id);
    await start.linkToRemote();
    await start.close();
    await autosave();
    const file1 = liveFiles(b)[0] ?? '';
    const tab1 = await b.tab().openProject(id);
    const tab2 = await b.tab().openProject(id);
    await vi.waitFor(() => {
      expect(tab1.getSyncState()).toMatchObject({ status: 'synced' });
    });
    b.remote.removeBehind(file1);
    await foundGone(tab2);
    return { id, file1, tab1, tab2 };
  }

  async function foundGone(session: Session): Promise<void> {
    await session.syncNow();
    await vi.waitFor(() => {
      expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
  }

  for (const knowsGone of [false, true]) {
    const which = knowsGone ? 'a tab that found the old file gone' : 'a tab that does not know the old file is gone';

    it(`NoOrphanFileAtRest: the autosave of ${which} keeps the new file another tab made, and takes it`, async () => {
      const b = browser();
      const { id, tab1, tab2 } = await goneInTwoTabs(b);
      if (knowsGone) await foundGone(tab1);
      tab1.document.createText('a.tex', 'A');
      await tab2.linkToRemote();
      const file2 = await storedLink(b, id);
      expect(liveFiles(b)).toEqual([file2]);
      await autosave();
      expect(await storedLink(b, id)).toBe(file2);
      expect(tab1.isLinked()).toBe(true);
      expect(tab1.getSyncState().status).not.toBe('error');
      await tab2.close();
      await tab1.close();
      await autosave();
      expect(await storedLink(b, id)).toBe(file2);
      expect(await unknownFiles(b, id)).toEqual([]);
    });

    it(`NoOrphanFileAtRest: the close of ${which} keeps the new file another tab made`, async () => {
      const b = browser();
      const { id, file1, tab1, tab2 } = await goneInTwoTabs(b);
      if (knowsGone) await foundGone(tab1);
      await tab2.linkToRemote();
      const file2 = await storedLink(b, id);
      tab1.document.createText('a.tex', 'A');
      const calls = b.remote.calls.length;
      await tab1.close();
      await autosave();
      expect(await storedLink(b, id)).toBe(file2);
      expect(b.remote.calls.slice(calls).filter((c) => c.remoteId === file1)).toEqual([]);
      await tab2.close();
      await autosave();
      expect(await storedLink(b, id)).toBe(file2);
      expect(await unknownFiles(b, id)).toEqual([]);
      const doc = b.ports.documents.decode((await b.store.load(id))?.state ?? new Uint8Array());
      expect(doc.readText('a.tex')).toBe('A');
      doc.destroy();
    });
  }

  it('the new file starts unshared also for the other tab: its access list of the gone file is not stored with the new link', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const tab1 = await b.tab().openProject(id);
    await tab1.linkToRemote();
    const file1 = liveFiles(b)[0] ?? '';
    await tab1.enableSharing();
    await autosave();
    const tab2 = await b.tab().openProject(id);
    expect(tab2.isShared()).toBe(true);
    b.remote.removeBehind(file1);
    await foundGone(tab2);
    await tab2.linkToRemote();
    const file2 = await storedLink(b, id);
    tab1.document.createText('a.tex', 'A');
    await autosave();
    expect(await storedLink(b, id)).toBe(file2);
    expect((await b.store.load(id))?.access ?? null).toBeNull();
    expect(tab1.isShared()).toBe(false);
    await tab1.close();
    await tab2.close();
    await autosave();
    expect((await b.store.load(id))?.access ?? null).toBeNull();
  });

  it('"Keep on this device" after another tab made a new file wins: that tab\'s saves do not link the project again', async () => {
    const b = browser();
    const { id, tab1, tab2 } = await goneInTwoTabs(b);
    await foundGone(tab1);
    await tab2.linkToRemote();
    const file2 = await storedLink(b, id);
    await vi.advanceTimersByTimeAsync(1);
    await tab1.unlinkFromRemote();
    expect(await storedLink(b, id)).toBeNull();
    tab2.document.createText('b.tex', 'B');
    await autosave();
    expect(await storedLink(b, id)).toBeNull();
    expect(tab2.isLinked()).toBe(false);
    await tab2.close();
    await tab1.close();
    await autosave();
    expect(await storedLink(b, id)).toBeNull();
    // The person's own file: let go, not trashed.
    expect(liveFiles(b)).toEqual([file2]);
  });

  it('"Keep on this device" while another tab\'s new file is being made wins: that file goes to the trash and its tab is told', async () => {
    const b = browser();
    const { id, tab1, tab2 } = await goneInTwoTabs(b);
    await foundGone(tab1);
    b.remote.holdNext('create');
    const linking = outcome(tab2.linkToRemote());
    await b.remote.applied;
    await vi.advanceTimersByTimeAsync(1);
    await tab1.unlinkFromRemote();
    b.remote.release();
    expect(await linking).toBe('rejected');
    expect(await storedLink(b, id)).toBeNull();
    expect(liveFiles(b)).toEqual([]);
    expect(tab2.isLinked()).toBe(false);
    expect(tab2.getSyncState()).toEqual({ status: 'local-only' });
    await tab2.close();
    await tab1.close();
    expect(await storedLink(b, id)).toBeNull();
  });

  it('a new file whose tab was hidden while its link was stored stays when an older tab saves later', async () => {
    const b = browser();
    const { id, tab1, tab2 } = await goneInTwoTabs(b);
    b.remote.holdNext('create');
    const linking = outcome(tab2.linkToRemote());
    await b.remote.applied;
    b.store.holdNextCheckedSave();
    b.remote.release();
    await b.store.held;
    // Typed and hidden before the store's answer: the urgent save lands after the link's write.
    tab2.document.createText('b.tex', 'B');
    const flushing = tab2.flush();
    b.store.release();
    expect(await linking).toBe('resolved');
    await flushing;
    const file2 = await storedLink(b, id);
    expect(liveFiles(b)).toEqual([file2]);
    tab1.document.createText('a.tex', 'A');
    await autosave();
    expect(await storedLink(b, id)).toBe(file2);
    await tab1.close();
    await tab2.close();
    await autosave();
    expect(await storedLink(b, id)).toBe(file2);
    expect(await unknownFiles(b, id)).toEqual([]);
  });
});

describe('two tabs that open one Drive file at once (drive-link cx12)', () => {
  it('OneLocalRecordPerRemote: both end in the one project stored first', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const session = await b.tab().openProject(id);
    await session.linkToRemote();
    const file = liveFiles(b)[0] ?? '';
    await session.close();
    await b.store.remove(id);
    b.remote.pause();
    const opening1 = b.tab().openRemoteProject(file);
    const opening2 = b.tab().openRemoteProject(file);
    await vi.waitFor(() => {
      expect(b.remote.inFlight).toBe(2);
    });
    b.remote.resume();
    const ids = [await opening1, await opening2];
    expect(ids[0]).toBe(ids[1]);
    const stored = await b.store.list();
    expect(stored.map((m) => [m.id, m.remoteId])).toEqual([[ids[0], file]]);
    // It opens, with the file's content.
    const opened = await b.tab().openProject(ids[0] ?? '');
    expect(opened.document.getSettings().name).toBe('X');
    await opened.close();
  });
});

describe('a run of an older link generation', () => {
  it("drive-link cx13: the last run after close does not link again a file the user chose to forget", async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    await first.linkToRemote();
    const remoteId = liveFiles(b)[0] ?? '';
    first.document.createText('a.tex', 'A');
    // The last run's upload reaches Drive; its answer is slow.
    b.remote.holdNext('update');
    await first.close();
    await b.remote.applied;
    // The file is trashed on another device; the project, opened again, finds it gone, and the user keeps it here only.
    b.remote.removeBehind(remoteId);
    const second = await b.tab().openProject(id);
    await vi.waitFor(() => {
      expect(second.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    await second.unlinkFromRemote();
    expect(await storedLink(b, id)).toBeNull();
    b.remote.release();
    await autosave();
    expect(await storedLink(b, id)).toBeNull();
    await second.close();
    expect(await storedLink(b, id)).toBeNull();
  });

  it('the last run after close of a shared project does not give its access list to the new file the project was saved as meanwhile', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    await first.linkToRemote();
    const file1 = liveFiles(b)[0] ?? '';
    await first.enableSharing();
    await autosave();
    first.document.createText('a.tex', 'A');
    b.remote.holdNext('update');
    await first.close();
    await b.remote.applied;
    b.remote.removeBehind(file1);
    const second = await b.tab().openProject(id);
    await vi.waitFor(() => {
      expect(second.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    await second.linkToRemote();
    const file2 = await storedLink(b, id);
    expect(file2).not.toBe(file1);
    b.remote.release();
    await autosave();
    const stored = await b.store.load(id);
    expect(stored?.remote?.remoteId).toBe(file2);
    expect(stored?.access ?? null).toBeNull();
    await second.close();
  });

  it('StoredLinkIsLatest (drive-link after-B2): "Keep on this device" after another writer saved the project does not link the gone file again', async () => {
    const b = browser();
    const id = await b.tab().createProject('X');
    const first = await b.tab().openProject(id);
    await first.linkToRemote();
    const remoteId = liveFiles(b)[0] ?? '';
    await first.close();
    await autosave();
    const second = await b.tab().openProject(id);
    // Another writer saves the record since the session opened: the dashboard's rename.
    await b.tab().projects.rename(`remote:${remoteId}`, 'New');
    b.remote.removeBehind(remoteId);
    await second.syncNow();
    await vi.waitFor(() => {
      expect(second.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    });
    await second.unlinkFromRemote();
    expect(await storedLink(b, id)).toBeNull();
    await autosave();
    expect(second.getSyncState()).toMatchObject({ status: 'local-only' });
    expect(second.isLinked()).toBe(false);
    await second.close();
    expect(await storedLink(b, id)).toBeNull();
    expect((await b.store.load(id))?.meta.name).toBe('New');
  });
});
