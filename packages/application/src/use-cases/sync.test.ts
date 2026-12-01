import { toBase64url, type ProjectAccess } from '@core/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, CompileState, Ports, ProjectSession, SyncState } from '../index';
import type { ProjectDocument } from '../shared/ports/project-document';
import { RemoteNetworkError, RemoteNotFoundError } from '../shared/ports/remote-store';
import {
  FakeArchive,
  FakeAuth,
  FakeSharing,
  MemoryRelayHub,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRemoteStore,
  type MemoryProjectDocument,
  type RemoteFailure,
  FakeReferenceSource,
} from '../testing/index';
import { createApp } from './create-app';
import { decodeProjectFile, encodeProjectFile } from '../shared/project-storage/project-file';
import { AUTOSAVE_DEBOUNCE_MS } from './project-session';
import { LAST_RUN_WAIT_MS, MAX_MERGE_ROUNDS, NETWORK_RETRY_MS, REMOTE_CHECK_MS, RemoteSync, UPLOAD_DEBOUNCE_MS, contentFingerprint, syncFingerprint } from '../features/drive-sync/sync';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const doc = (title: string) => `\\documentclass{article}\n\\begin{document}\n\\section{${title}}\n\\end{document}\n`;
/** From an edit to its upload: the autosave debounce, then the upload debounce. */
const EDIT_TO_UPLOAD = AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS;

/** A remote store where another device writes the file just before each of the next `races` updates. */
class RacingRemote extends MemoryRemoteStore {
  races = 0;
  behind: Uint8Array | null = null;

  override update(remoteId: string, bytes: Uint8Array, expectedRevision: string) {
    if (this.races > 0 && this.behind) {
      this.races--;
      this.writeBehind(remoteId, this.behind);
    }
    return super.update(remoteId, bytes, expectedRevision);
  }
}

/** A remote store whose updates wait from `hold()` until `release()`. */
class HeldUpdates extends MemoryRemoteStore {
  held = 0;
  private gate: Promise<void> | null = null;
  release: () => void = () => {};

  hold(): void {
    this.gate = new Promise<void>((resolve) => {
      this.release = () => {
        this.gate = null;
        resolve();
      };
    });
  }

  override async update(remoteId: string, bytes: Uint8Array, expectedRevision: string): ReturnType<MemoryRemoteStore['update']> {
    if (this.gate) {
      this.held++;
      await this.gate;
    }
    return super.update(remoteId, bytes, expectedRevision);
  }
}

interface Harness {
  ports: Ports;
  store: MemoryProjectStore;
  remote: MemoryRemoteStore;
  auth: FakeAuth;
  compiler: FakeCompiler;
  app: App;
  session: ProjectSession;
  editor: MemoryProjectDocument;
  states: SyncState[];
  remoteId: string;
}

function makePorts(remote: MemoryRemoteStore, auth: FakeAuth): { ports: Ports; store: MemoryProjectStore; compiler: FakeCompiler } {
  const store = new MemoryProjectStore();
  const compiler = new FakeCompiler({ delayMs: 100 });
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth,
    remote,
    newId: () => `p${++n}`,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    now: () => Date.now(),
  };
  return { ports, store, compiler };
}

/** A project "Test", open with auto-compile off, linked to the remote store. */
async function linked(options: { remote?: MemoryRemoteStore; auth?: FakeAuth } = {}): Promise<Harness> {
  const auth = options.auth ?? new FakeAuth();
  const remote = options.remote ?? new MemoryRemoteStore();
  const { ports, store, compiler } = makePorts(remote, auth);
  const app = createApp(ports);
  const session = await app.openProject(await app.createProject('Test'));
  session.setAutoCompile(false);
  const states: SyncState[] = [];
  session.onSyncState((s) => states.push(s));
  await session.linkToRemote();
  const remoteId = remote.files()[0]?.meta.remoteId ?? '';
  return { ports, store, remote, auth, compiler, app, session, editor: session.document as MemoryProjectDocument, states, remoteId };
}

const ops = (remote: MemoryRemoteStore) => remote.calls.map((c) => c.op);
const updates = (remote: MemoryRemoteStore) => remote.calls.filter((c) => c.op === 'update');
const savedUpdates = (remote: MemoryRemoteStore) => updates(remote).filter((c) => c.outcome === 'ok');

/** The document held by a project file's bytes. */
async function docOf(ports: Ports, bytes: Uint8Array): Promise<ProjectDocument> {
  return ports.documents.decode((await decodeProjectFile(ports, bytes)).state);
}

async function remoteDoc(h: Harness): Promise<ProjectDocument> {
  const f = h.remote.file(h.remoteId);
  if (!f) throw new Error('no remote file');
  return docOf(h.ports, f.bytes);
}

async function storedDoc(h: Harness): Promise<ProjectDocument> {
  const stored = await h.store.load(h.session.id);
  if (!stored) throw new Error('not stored');
  return h.ports.documents.decode(stored.state);
}

/** Another device: takes the remote file as it is now, changes it, and returns the new file's bytes. */
async function otherDeviceFile(h: Harness, change: (d: ProjectDocument) => void): Promise<Uint8Array> {
  const f = h.remote.file(h.remoteId);
  if (!f) throw new Error('no remote file');
  const content = await decodeProjectFile(h.ports, f.bytes);
  const theirs = h.ports.documents.decode(content.state);
  change(theirs);
  const bytes = await encodeProjectFile(h.ports, { state: theirs.encode(), blobs: content.blobs, access: null, chat: null }, Date.now());
  theirs.destroy();
  return bytes;
}

async function otherDeviceWrites(h: Harness, change: (d: ProjectDocument) => void): Promise<void> {
  h.remote.writeBehind(h.remoteId, await otherDeviceFile(h, change));
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('linking and uploading', () => {
  it('linkToRemote creates one remote file named after the project and stores the link locally', async () => {
    const h = await linked();
    expect(ops(h.remote)).toEqual(['create']);
    const files = h.remote.files();
    expect(files).toHaveLength(1);
    expect(files[0]?.meta.name).toBe('Test.texproj');
    const stored = await h.store.load(h.session.id);
    expect(stored?.remote).toMatchObject({ remoteId: h.remoteId, revision: files[0]?.meta.revision });
    expect(stored?.remote?.syncedFingerprint).toBe(contentFingerprint(h.session.document));
    expect(h.session.getSyncState().status).toBe('synced');
    expect((await remoteDoc(h)).readText('main.tex')).toBe(h.session.document.readText('main.tex'));
    // Linking again does nothing.
    await h.session.linkToRemote();
    expect(h.remote.files()).toHaveLength(1);
    expect(ops(h.remote)).toEqual(['create']);
  });

  it('starts local-only, and goes syncing then synced while linking', async () => {
    const { ports } = makePorts(new MemoryRemoteStore(), new FakeAuth());
    const app = createApp(ports);
    const session = await app.openProject(await app.createProject('Fresh'));
    expect(session.getSyncState()).toEqual({ status: 'local-only' });
    const seen: string[] = [];
    session.onSyncState((s) => seen.push(s.status));
    await session.linkToRemote();
    expect(seen).toEqual(['syncing', 'synced']);
    await session.close();
  });

  it('a later edit uploads once, 5,000 ms after the local save', async () => {
    const h = await linked();
    const saves = h.store.saves;
    h.editor.setText('main.tex', doc('Later'));
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect(h.store.saves).toBe(saves + 1);
    await tick(UPLOAD_DEBOUNCE_MS - 1);
    expect(updates(h.remote)).toHaveLength(0);
    await tick(1);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    await tick(30_000);
    expect(updates(h.remote)).toHaveLength(1);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Later'));
  });

  it('restarts the upload debounce on every local save', async () => {
    const h = await linked();
    for (let i = 0; i < 4; i++) {
      h.editor.setText('main.tex', doc(`V${i}`));
      await tick(3_000);
    }
    expect(updates(h.remote)).toHaveLength(0);
    await tick(EDIT_TO_UPLOAD);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('V3'));
  });

  it('edits during an upload cause exactly one more upload, and the link names what was uploaded', async () => {
    const h = await linked();
    h.editor.setText('main.tex', doc('One'));
    await tick(AUTOSAVE_DEBOUNCE_MS);
    h.remote.pause();
    await tick(UPLOAD_DEBOUNCE_MS);
    expect(h.remote.inFlight).toBe(1);
    h.editor.setText('main.tex', doc('Two'));
    await tick(1_500);
    h.editor.setText('main.tex', doc('Three'));
    await tick(1_500);
    // Still the one upload; nothing overlaps it.
    expect(h.remote.inFlight).toBe(1);
    h.remote.resume();
    await tick(0);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    const first = savedUpdates(h.remote)[0]?.bytes ?? new Uint8Array();
    expect((await docOf(h.ports, first)).readText('main.tex')).toBe(doc('One'));

    // "Synced" means the uploaded state: the stored link holds its revision and fingerprint.
    const stored = await h.store.load(h.session.id);
    expect(stored?.remote?.revision).toBe(h.remote.file(h.remoteId)?.meta.revision);
    expect(stored?.remote?.syncedFingerprint).toBe(contentFingerprint(await docOf(h.ports, first)));
    expect(stored?.remote?.syncedFingerprint).not.toBe(contentFingerprint(h.session.document));
    expect(h.session.getSyncState().status).toBe('pending');

    await tick(UPLOAD_DEBOUNCE_MS);
    expect(savedUpdates(h.remote)).toHaveLength(2);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Three'));
    await tick(UPLOAD_DEBOUNCE_MS * 4);
    expect(updates(h.remote)).toHaveLength(2);
    expect(h.session.getSyncState().status).toBe('synced');
  });

  it('the state goes pending, syncing, synced', async () => {
    const h = await linked();
    h.states.length = 0;
    h.editor.setText('main.tex', doc('States'));
    expect(h.states.map((s) => s.status)).toEqual(['pending']);
    await tick(EDIT_TO_UPLOAD);
    expect(h.states.map((s) => s.status)).toEqual(['pending', 'syncing', 'synced']);
    const last = h.states.at(-1);
    expect(last?.status === 'synced' ? last.at : null).toBe(Date.now());
  });

  it('renaming the project renames the remote file, never while an upload runs', async () => {
    const h = await linked();
    h.editor.setText('main.tex', doc('Edit'));
    await tick(AUTOSAVE_DEBOUNCE_MS);
    h.remote.pause();
    await tick(UPLOAD_DEBOUNCE_MS);
    expect(h.remote.inFlight).toBe(1);
    h.session.document.setSettings({ name: 'Renamed' });
    await tick(AUTOSAVE_DEBOUNCE_MS + 1_000);
    expect(h.remote.inFlight).toBe(1);
    h.remote.resume();
    await tick(0);
    expect(ops(h.remote)).toEqual(['create', 'update', 'rename']);
    expect(h.remote.file(h.remoteId)?.meta.name).toBe('Renamed.texproj');
    // The new name is in the next upload's manifest too.
    await tick(UPLOAD_DEBOUNCE_MS);
    expect(ops(h.remote)).toEqual(['create', 'update', 'rename', 'update']);
    expect((await remoteDoc(h)).getSettings().name).toBe('Renamed');
    expect(h.remote.files()).toHaveLength(1);
  });

  it('a rename alone renames the remote file', async () => {
    const h = await linked();
    h.session.document.setSettings({ name: 'Thesis' });
    await tick(EDIT_TO_UPLOAD);
    expect(h.remote.file(h.remoteId)?.meta.name).toBe('Thesis.texproj');
    expect(h.session.getSyncState().status).toBe('synced');
  });

  it('unlinkFromRemote keeps the local project and forgets the remote file', async () => {
    const h = await linked();
    await h.session.unlinkFromRemote();
    expect(h.session.getSyncState()).toEqual({ status: 'local-only' });
    expect((await h.store.load(h.session.id))?.remote).toBeNull();
    h.editor.setText('main.tex', doc('Local only'));
    await tick(REMOTE_CHECK_MS * 2);
    expect(ops(h.remote)).toEqual(['create']);
    expect(h.remote.file(h.remoteId)?.trashed).toBe(false);
    expect((await storedDoc(h)).readText('main.tex')).toBe(doc('Local only'));
    expect(h.auth.listenerCount).toBe(0);
  });
});

describe('when the remote fails', () => {
  it('the remote moved: downloads, merges, saves locally, uploads again, and both sides\' files are present', async () => {
    const h = await linked();
    await otherDeviceWrites(h, (d) => d.createText('b.tex', 'from B\n'));
    h.editor.setText('main.tex', doc('From A'));
    await tick(EDIT_TO_UPLOAD);
    expect(remoteOps(h)).toEqual(['update:stale', 'download:ok', 'update:ok']);
    for (const d of [h.session.document, await storedDoc(h), await remoteDoc(h)]) {
      expect(d.readText('main.tex')).toBe(doc('From A'));
      expect(d.readText('b.tex')).toBe('from B\n');
    }
    expect(h.session.getSyncState().status).toBe('synced');
    const stored = await h.store.load(h.session.id);
    expect(stored?.remote?.revision).toBe(h.remote.file(h.remoteId)?.meta.revision);
  });

  it(`${MAX_MERGE_ROUNDS} merge rounds in a row end in error, keep both sides' work locally, and a later sync recovers`, async () => {
    const racing = new RacingRemote();
    const h = await linked({ remote: racing });
    racing.behind = await otherDeviceFile(h, (d) => d.createText('b.tex', 'from B\n'));
    racing.races = 100;
    h.editor.setText('main.tex', doc('From A'));
    await tick(EDIT_TO_UPLOAD);
    const state = h.session.getSyncState();
    expect(state).toMatchObject({ status: 'error', reason: 'other' });
    expect(updates(racing).map((c) => c.outcome)).toEqual(['stale', 'stale', 'stale']);
    expect(racing.calls.filter((c) => c.op === 'download')).toHaveLength(MAX_MERGE_ROUNDS);
    // The loop ended: nothing more happens without a reason.
    await tick(UPLOAD_DEBOUNCE_MS * 2);
    expect(updates(racing)).toHaveLength(3);
    // Local work is whole: A's edit and B's file, saved.
    await tick(AUTOSAVE_DEBOUNCE_MS);
    const local = await storedDoc(h);
    expect(local.readText('main.tex')).toBe(doc('From A'));
    expect(local.readText('b.tex')).toBe('from B\n');

    racing.races = 0;
    await h.session.syncNow();
    expect(h.session.getSyncState().status).toBe('synced');
    const remote = await remoteDoc(h);
    expect(remote.readText('main.tex')).toBe(doc('From A'));
    expect(remote.readText('b.tex')).toBe('from B\n');
  });

  it(`${MAX_MERGE_ROUNDS - 1} races still end synced`, async () => {
    const racing = new RacingRemote();
    const h = await linked({ remote: racing });
    racing.behind = await otherDeviceFile(h, (d) => d.createText('b.tex', 'from B\n'));
    racing.races = MAX_MERGE_ROUNDS - 1;
    h.editor.setText('main.tex', doc('From A'));
    await tick(EDIT_TO_UPLOAD);
    expect(updates(racing).map((c) => c.outcome)).toEqual(['stale', 'stale', 'ok']);
    expect(h.session.getSyncState().status).toBe('synced');
  });

  it('RemoteAuthError gives needs-sign-in, keeps the changes pending, and the upload resumes when the user signs in', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const remote = new MemoryRemoteStore({ auth });
    const h = await linked({ auth, remote });
    auth.expire();
    h.editor.setText('main.tex', doc('While signed out'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toEqual({ status: 'needs-sign-in' });
    expect(updates(remote).map((c) => c.outcome)).toEqual(['auth']);
    // The work waits: no retries while signed out, and the core opens no window.
    h.editor.setText('main.tex', doc('Still signed out'));
    await tick(REMOTE_CHECK_MS * 3);
    expect(updates(remote)).toHaveLength(1);
    expect(h.session.getSyncState()).toEqual({ status: 'needs-sign-in' });
    expect(auth.windowsOpened).toBe(0);
    // Local saving went on.
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
    expect((await storedDoc(h)).readText('main.tex')).toBe(doc('Still signed out'));

    auth.grant();
    await tick(0);
    expect(savedUpdates(remote)).toHaveLength(1);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Still signed out'));
    expect(h.session.getSyncState().status).toBe('synced');
    expect(auth.windowsOpened).toBe(0);
  });

  it('a save refused because its account signed out goes on with the sign-in that came while it ran, instead of asking for one', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const remote = new MemoryRemoteStore({ auth });
    const h = await linked({ auth, remote });
    h.editor.setText('main.tex', doc('Saved by the next sign-in'));
    remote.pause();
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toEqual({ status: 'syncing' });
    // Signed out and in again while the save waits for Drive: the adapter refuses the rest of the save (RemoteAuthError).
    await auth.signOut();
    auth.grant();
    remote.failNext('auth');
    remote.resume();
    await tick(0);
    expect(updates(remote).map((c) => c.outcome)).toEqual(['auth', 'ok']);
    expect(h.session.getSyncState().status).toBe('synced');
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Saved by the next sign-in'));
  });

  it('RemoteNetworkError gives offline and retries at 5 s, 15 s, then every 60 s', async () => {
    const h = await linked();
    h.remote.failWith('network');
    h.editor.setText('main.tex', doc('Offline'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toEqual({ status: 'offline' });
    expect(updates(h.remote)).toHaveLength(1);
    const delays = [...NETWORK_RETRY_MS, 60_000, 60_000];
    expect(delays.slice(0, 3)).toEqual([5_000, 15_000, 60_000]);
    for (const [i, delay] of delays.entries()) {
      await tick(delay - 1);
      expect(updates(h.remote)).toHaveLength(i + 1);
      await tick(1);
      expect(updates(h.remote)).toHaveLength(i + 2);
      expect(h.session.getSyncState()).toEqual({ status: 'offline' });
    }
    h.remote.failWith(null);
    await tick(60_000);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect(h.session.getSyncState().status).toBe('synced');
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Offline'));
    // After a success the next failure starts again at 5 s.
    h.remote.failWith('network');
    h.editor.setText('main.tex', doc('Offline again'));
    await tick(EDIT_TO_UPLOAD);
    const attempts = updates(h.remote).length;
    await tick(5_000);
    expect(updates(h.remote)).toHaveLength(attempts + 1);
  });

  it('local saves while offline do not add attempts beside the retry timer', async () => {
    const h = await linked();
    h.remote.failWith('network');
    h.editor.setText('main.tex', doc('A'));
    await tick(EDIT_TO_UPLOAD);
    expect(updates(h.remote)).toHaveLength(1);
    h.editor.setText('main.tex', doc('B'));
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS - 1_001);
    // 5 s after the failure: the retry, and only it.
    await tick(1_000);
    expect(updates(h.remote)).toHaveLength(2);
  });

  it('RemoteNotFoundError gives remote-gone and stops syncing; linkToRemote then creates a new file', async () => {
    const h = await linked();
    h.remote.removeBehind(h.remoteId);
    h.editor.setText('main.tex', doc('Gone'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    const calls = h.remote.calls.length;
    h.editor.setText('main.tex', doc('Still here'));
    await tick(REMOTE_CHECK_MS * 5);
    expect(h.remote.calls).toHaveLength(calls);
    expect((await storedDoc(h)).readText('main.tex')).toBe(doc('Still here'));

    await h.session.linkToRemote();
    const live = h.remote.files().filter((f) => !f.trashed);
    expect(live).toHaveLength(1);
    expect(live[0]?.meta.remoteId).not.toBe(h.remoteId);
    expect(live[0]?.meta.name).toBe('Test.texproj');
    expect((await docOf(h.ports, live[0]?.bytes ?? new Uint8Array())).readText('main.tex')).toBe(doc('Still here'));
    expect((await h.store.load(h.session.id))?.remote?.remoteId).toBe(live[0]?.meta.remoteId);
    expect(h.session.getSyncState().status).toBe('synced');
    // Syncing works again on the new file.
    h.editor.setText('main.tex', doc('New file'));
    await tick(EDIT_TO_UPLOAD);
    expect(savedUpdates(h.remote)).toHaveLength(1);
  });

  it('the periodic check finds a remote file that is gone', async () => {
    const h = await linked();
    h.remote.removeBehind(h.remoteId);
    await tick(REMOTE_CHECK_MS);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
  });

  it('RemoteQuotaError gives remote-full, and the next save tries again', async () => {
    const h = await linked();
    h.remote.failWith('quota');
    h.editor.setText('main.tex', doc('Full'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-full' });
    h.remote.failWith(null);
    h.editor.setText('main.tex', doc('Room again'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState().status).toBe('synced');
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Room again'));
  });

  const failures: RemoteFailure[] = ['auth', 'network', 'not-found', 'quota'];
  for (const failure of failures) {
    it(`local saving and compiling carry on through a ${failure} failure`, async () => {
      const h = await linked();
      h.remote.failWith(failure);
      h.session.setAutoCompile(true);
      const compiles: CompileState[] = [];
      h.session.onCompileState((s) => compiles.push(s));
      h.editor.setText('main.tex', doc('Carry on'));
      // The compile changes aux files, which moves the autosave and so the upload a little later.
      await tick(EDIT_TO_UPLOAD + 3_000);
      expect(h.remote.calls.slice(1).length).toBeGreaterThan(0);
      expect(h.session.getSyncState().status).not.toBe('synced');
      expect(h.session.getSaveState()).toEqual({ status: 'saved' });
      expect((await storedDoc(h)).readText('main.tex')).toBe(doc('Carry on'));
      expect(compiles.filter((s) => s.status === 'done').map((s) => (s.status === 'done' ? s.outcome : null))).toEqual(['ok']);
      // A compile asked for now still runs.
      h.session.compileNow();
      await tick(2_000);
      expect(compiles.filter((s) => s.status === 'done')).toHaveLength(2);
      await h.session.close();
      expect(vi.getTimerCount()).toBe(0);
    });
  }
});

describe('close', () => {
  async function closesClean(h: Harness): Promise<void> {
    let closed = false;
    const closing = h.session.close().then(() => {
      closed = true;
    });
    await tick(0);
    expect(closed).toBe(true);
    await closing;
    const authTimers = h.auth.getState().status === 'signed-in' ? 1 : 0;
    expect(vi.getTimerCount()).toBe(authTimers);
    expect(h.auth.listenerCount).toBe(0);
  }

  it('leaves no timer and no auth listener while an upload is pending', async () => {
    const h = await linked();
    h.editor.setText('main.tex', doc('Pending'));
    await tick(AUTOSAVE_DEBOUNCE_MS);
    await closesClean(h);
    await tick(REMOTE_CHECK_MS * 2);
    expect(ops(h.remote)).toEqual(['create']);
  });

  it('leaves no timer while synced (the periodic check)', async () => {
    const h = await linked();
    await closesClean(h);
  });

  it('leaves no timer while offline (the retry)', async () => {
    const h = await linked();
    h.remote.failWith('network');
    h.editor.setText('main.tex', doc('Offline'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toEqual({ status: 'offline' });
    await closesClean(h);
  });

  it('leaves no auth listener while waiting for sign-in', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const h = await linked({ auth, remote: new MemoryRemoteStore({ auth }) });
    auth.expire();
    h.editor.setText('main.tex', doc('Signed out'));
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState()).toEqual({ status: 'needs-sign-in' });
    await closesClean(h);
    auth.grant();
    await tick(0);
    expect(savedUpdates(h.remote)).toHaveLength(0);
  });

  it('does not wait for an upload in flight, saves locally, and the late answer changes nothing', async () => {
    const h = await linked();
    h.editor.setText('main.tex', doc('In flight'));
    await tick(AUTOSAVE_DEBOUNCE_MS);
    h.remote.pause();
    await tick(UPLOAD_DEBOUNCE_MS);
    expect(h.remote.inFlight).toBe(1);
    h.editor.setText('main.tex', doc('After the snapshot'));
    await closesClean(h);
    expect((await storedDoc(h)).readText('main.tex')).toBe(doc('After the snapshot'));
    const saves = h.store.saves;
    const stored = await h.store.load(h.session.id);
    h.remote.resume();
    await tick(REMOTE_CHECK_MS * 2);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect(h.store.saves).toBe(saves);
    expect((await h.store.load(h.session.id))?.remote).toEqual(stored?.remote);
    expect(h.remote.inFlight).toBe(0);
  });
});

describe('hasUnsynced: an upload on its way counts', () => {
  it('also one of a change this session did not make: what an earlier session left to upload', async () => {
    const h = await linked({ remote: new HeldUpdates() });
    const remote = h.remote as HeldUpdates;
    remote.failWith('network');
    h.editor.setText('main.tex', doc('Left to upload'));
    await h.session.close();
    await tick(0);
    remote.failWith(null);
    remote.hold();
    const again = await h.app.openProject(h.session.id);
    again.setAutoCompile(false);
    expect(again.hasUnsynced()).toBe(true);
    await tick(0);
    expect(remote.held).toBe(1);
    expect(again.hasUnsynced()).toBe(true);
    remote.release();
    await tick(0);
    expect(again.getSyncState().status).toBe('synced');
    expect(again.hasUnsynced()).toBe(false);
    await again.close();
  });

  it('not one of a file the project was let go of meanwhile', async () => {
    const h = await linked({ remote: new HeldUpdates() });
    const remote = h.remote as HeldUpdates;
    remote.hold();
    h.editor.setText('main.tex', doc('Being uploaded'));
    void h.session.syncNow();
    await tick(0);
    expect(remote.held).toBe(1);
    expect(h.session.hasUnsynced()).toBe(true);
    await h.session.unlinkFromRemote();
    expect(h.session.hasUnsynced()).toBe(false);
    remote.release();
    await h.session.close();
  });
});

describe('other devices', () => {
  it('while a project is open, a remote change is picked up within 60,000 ms and merged', async () => {
    const h = await linked();
    await otherDeviceWrites(h, (d) => d.createText('b.tex', 'from B\n'));
    await tick(REMOTE_CHECK_MS - 1);
    expect(h.session.document.listFiles().has('b.tex')).toBe(false);
    await tick(1);
    expect(h.session.document.readText('b.tex')).toBe('from B\n');
    expect(remoteOps(h)).toEqual(['list:ok', 'download:ok']);
    // Nothing to send back: the remote already holds everything.
    expect(updates(h.remote)).toHaveLength(0);
    expect(h.session.getSyncState().status).toBe('synced');
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect((await storedDoc(h)).readText('b.tex')).toBe('from B\n');
    expect((await h.store.load(h.session.id))?.remote?.revision).toBe(h.remote.file(h.remoteId)?.meta.revision);
    // Checks go on every 60 s, and an unchanged remote downloads nothing.
    await tick(REMOTE_CHECK_MS);
    expect(remoteOps(h)).toEqual(['list:ok', 'download:ok', 'list:ok']);
  });

  it('syncNow picks up a remote change at once', async () => {
    const h = await linked();
    await otherDeviceWrites(h, (d) => d.createText('b.tex', 'from B\n'));
    await h.session.syncNow();
    expect(h.session.document.readText('b.tex')).toBe('from B\n');
    expect(h.session.getSyncState().status).toBe('synced');
  });

  it('syncNow during a run waits for it and runs once more', async () => {
    const h = await linked();
    h.remote.pause();
    const first = h.session.syncNow();
    const second = h.session.syncNow();
    const third = h.session.syncNow();
    await tick(0);
    expect(h.remote.inFlight).toBe(1);
    h.remote.resume();
    await Promise.all([first, second, third]);
    expect(remoteOps(h)).toEqual(['list:ok', 'list:ok']);
  });

  it('a linked project opened again checks the remote at once and merges what changed', async () => {
    const h = await linked();
    await h.session.close();
    await otherDeviceWrites(h, (d) => d.createText('b.tex', 'from B\n'));
    const again = await h.app.openProject(h.session.id);
    await tick(0);
    expect(again.document.readText('b.tex')).toBe('from B\n');
    expect(again.getSyncState().status).toBe('synced');
    await again.close();
  });

  it('changes saved locally but not uploaded before close are uploaded when the project is opened again', async () => {
    const h = await linked();
    h.editor.setText('main.tex', doc('Before close'));
    await h.session.close();
    expect(updates(h.remote)).toHaveLength(0);
    const again = await h.app.openProject(h.session.id);
    // It starts uploading at once: pending, already syncing.
    expect(['pending', 'syncing']).toContain(again.getSyncState().status);
    await tick(0);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Before close'));
    expect(again.getSyncState().status).toBe('synced');
    await again.close();
  });
});

/** The remote calls after the first create, as "op:outcome". */
function remoteOps(h: Harness): string[] {
  return h.remote.calls.slice(1).map((c) => `${c.op}:${c.outcome}`);
}

// --- M3b: the access list, the role, and the fixes to M2 ---

const KEY = (c: string) => `${c.repeat(42)}A`;
const ACCESS: ProjectAccess = {
  roomId: 'r'.repeat(32),
  roomKey: KEY('k'),
  epoch: 1,
  editors: [{ publicKey: KEY('a'), email: 'ada@example.test', addedAt: 10 }],
  removed: [],
};

async function remoteAccess(h: Harness): Promise<ProjectAccess | null> {
  const f = h.remote.file(h.remoteId);
  if (!f) throw new Error('no remote file');
  return (await decodeProjectFile(h.ports, f.bytes)).access;
}

/** Another device writes the file with this access list (and the content as it is). */
async function otherDeviceWritesAccess(h: Harness, access: ProjectAccess): Promise<void> {
  const f = h.remote.file(h.remoteId);
  if (!f) throw new Error('no remote file');
  const content = await decodeProjectFile(h.ports, f.bytes);
  h.remote.writeBehind(h.remoteId, await encodeProjectFile(h.ports, { ...content, access }, Date.now()));
}

describe('the access list', () => {
  it('syncFingerprint counts the access list, and equals contentFingerprint without one', () => {
    const d = new MemoryProjectDocumentPort().create({ name: 'P', mainFile: 'main.tex', engine: 'pdflatex' });
    expect(syncFingerprint(d, null)).toBe(contentFingerprint(d));
    expect(syncFingerprint(d, ACCESS)).not.toBe(contentFingerprint(d));
    expect(syncFingerprint(d, { ...ACCESS, epoch: 2 })).not.toBe(syncFingerprint(d, ACCESS));
    // The order of the lists does not matter.
    const two = { ...ACCESS, editors: [...ACCESS.editors, { publicKey: KEY('b'), email: 'b@example.test', addedAt: 3 }] };
    expect(syncFingerprint(d, { ...two, editors: [...two.editors].reverse() })).toBe(syncFingerprint(d, two));
  });

  it('enableSharing uploads .project/access.json at once, with this device key listed, and stores it locally', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const h = await linked({ auth });
    expect(h.session.isShared()).toBe(false);
    await h.session.enableSharing();
    expect(h.session.isShared()).toBe(true);
    const access = await remoteAccess(h);
    expect(access?.epoch).toBe(1);
    expect(access?.editors.map((e) => e.email)).toEqual(['ada@example.test']);
    expect(access?.editors[0]?.publicKey).toBe(toBase64url(await h.ports.crypto.deviceKey()));
    expect((await h.store.load(h.session.id))?.access).toEqual(access);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    // No relay configured: collaboration stays off.
    expect(h.session.getCollabState()).toEqual({ status: 'off' });
    await h.session.close();
  });

  it('a remote access list is merged with mergeAccess, stored locally, and written back with the next upload', async () => {
    const h = await linked();
    await otherDeviceWritesAccess(h, ACCESS);
    await h.session.syncNow();
    expect(h.session.isShared()).toBe(true);
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect((await h.store.load(h.session.id))?.access).toEqual(ACCESS);
    // Another device adds a key; this one has an edit of its own: both end in the file.
    const bob = { publicKey: KEY('b'), email: 'bob@example.test', addedAt: 20 };
    await otherDeviceWritesAccess(h, { ...ACCESS, editors: [...ACCESS.editors, bob] });
    h.editor.setText('main.tex', doc('Mine'));
    await tick(EDIT_TO_UPLOAD);
    const access = await remoteAccess(h);
    expect(access?.editors.map((e) => e.email).sort()).toEqual(['ada@example.test', 'bob@example.test']);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Mine'));
    expect(h.session.getSyncState().status).toBe('synced');
    // A rotation elsewhere removed bob; a stale copy that still lists him cannot bring him back.
    const rotated = { ...ACCESS, epoch: 2, roomId: 's'.repeat(32), removed: [{ publicKey: bob.publicKey, at: 30 }] };
    await otherDeviceWritesAccess(h, rotated);
    h.editor.setText('main.tex', doc('Mine again'));
    await tick(EDIT_TO_UPLOAD);
    expect((await remoteAccess(h))?.editors.map((e) => e.email)).toEqual(['ada@example.test']);
    expect((await remoteAccess(h))?.roomId).toBe('s'.repeat(32));
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect((await h.store.load(h.session.id))?.access?.roomId).toBe('s'.repeat(32));
  });

  it('a project opened from the remote store keeps its access list, and has nothing to upload', async () => {
    const h = await linked();
    await otherDeviceWritesAccess(h, ACCESS);
    const { ports: other } = makePorts(h.remote, new FakeAuth());
    const app = createApp(other);
    const id = await app.openRemoteProject(h.remoteId);
    const session = await app.openProject(id);
    expect(session.isShared()).toBe(true);
    await tick(0);
    expect(savedUpdates(h.remote)).toHaveLength(0);
    expect(session.getSyncState().status).toBe('synced');
    await session.close();
  });
});

describe('a viewer', () => {
  it('never uploads: a remote file with canEdit false makes the session a viewer whose changes stay local', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const remote = new MemoryRemoteStore();
    const h = await linked({ auth, remote });
    await h.session.close();
    remote.setCanEdit(h.remoteId, false);
    const again = await h.app.openProject(h.session.id);
    again.setAutoCompile(false);
    await tick(0);
    expect(again.getRole()).toBe('viewer');
    (again.document as MemoryProjectDocument).setText('main.tex', doc('Viewer edit'));
    await tick(EDIT_TO_UPLOAD + REMOTE_CHECK_MS);
    await again.syncNow();
    await expect(again.enableSharing()).rejects.toThrow();
    await again.close();
    await tick(REMOTE_CHECK_MS);
    expect(updates(remote)).toHaveLength(0);
    expect(remote.calls.filter((c) => c.op === 'rename')).toHaveLength(0);
  });

  it('a session with local changes lists the remote before it would upload, and as a viewer does not upload', async () => {
    const remote = new MemoryRemoteStore();
    const h = await linked({ remote });
    h.editor.setText('main.tex', doc('Before'));
    await h.session.close();
    remote.setCanEdit(h.remoteId, false);
    const again = await h.app.openProject(h.session.id);
    await tick(0);
    expect(again.getRole()).toBe('viewer');
    expect(remoteOps(h)).toEqual(['list:ok']);
    expect(again.getSyncState().status).toBe('synced');
    await again.close();
  });

  it('enableSharing refuses a project that is not in Drive', async () => {
    const { ports } = makePorts(new MemoryRemoteStore(), new FakeAuth({ signedIn: true }));
    const app = createApp(ports);
    const session = await app.openProject(await app.createProject('Local'));
    await expect(session.enableSharing()).rejects.toThrow(/Google Drive/);
    expect(session.isShared()).toBe(false);
    await session.close();
  });
});

describe('the role, stored with the link', () => {
  it('a project linked from this device stores canEdit true', async () => {
    const h = await linked();
    expect((await h.store.load(h.session.id))?.remote?.canEdit).toBe(true);
    expect(h.session.getRole()).toBe('editor');
  });

  it('openRemoteProject stores what the remote said, so a viewer is a viewer from the first moment, offline too', async () => {
    const remote = new MemoryRemoteStore();
    const h = await linked({ remote });
    await h.session.close();
    remote.setCanEdit(h.remoteId, false);
    const { ports: other } = makePorts(remote, new FakeAuth());
    const app = createApp(other);
    const id = await app.openRemoteProject(h.remoteId);
    expect((await other.store.load(id))?.remote?.canEdit).toBe(false);
    remote.failWith('network');
    const session = await app.openProject(id);
    // Before any remote answer: no tick has run.
    expect(session.getRole()).toBe('viewer');
    await tick(0);
    expect(session.getRole()).toBe('viewer');
    await session.close();
  });

  it('an editor opening offline is an editor', async () => {
    const h = await linked();
    await h.session.close();
    h.remote.failWith('network');
    const again = await h.app.openProject(h.session.id);
    expect(again.getRole()).toBe('editor');
    await tick(0);
    expect(again.getSyncState()).toEqual({ status: 'offline' });
    expect(again.getRole()).toBe('editor');
    await again.close();
  });

  it('a role changed in Drive is stored when a remote answer says so, and the next open starts with it', async () => {
    const remote = new MemoryRemoteStore();
    const h = await linked({ remote });
    remote.setCanEdit(h.remoteId, false);
    await h.session.syncNow();
    expect(h.session.getRole()).toBe('viewer');
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect((await h.store.load(h.session.id))?.remote?.canEdit).toBe(false);
    await h.session.close();
    remote.failWith('network');
    const again = await h.app.openProject(h.session.id);
    expect(again.getRole()).toBe('viewer');
    await again.close();
    // An editor again: the next answer says so and it is stored.
    remote.failWith(null);
    remote.setCanEdit(h.remoteId, true);
    const third = await h.app.openProject(h.session.id);
    expect(third.getRole()).toBe('viewer');
    await tick(0);
    expect(third.getRole()).toBe('editor');
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect((await h.store.load(h.session.id))?.remote?.canEdit).toBe(true);
    await third.close();
  });

  it('a stored editor role is checked once per session before the first upload, so a demoted account never writes', async () => {
    const remote = new MemoryRemoteStore();
    const h = await linked({ remote });
    h.editor.setText('main.tex', doc('Local edit'));
    await h.session.close();
    remote.setCanEdit(h.remoteId, false);
    const again = await h.app.openProject(h.session.id);
    expect(again.getRole()).toBe('editor');
    await tick(0);
    expect(again.getRole()).toBe('viewer');
    expect(updates(remote)).toHaveLength(0);
    await again.close();
  });
});

describe('close with content not yet in Drive (fix to M2)', () => {
  it('with a token, an edit made just before close reaches Drive in one last run, stored locally, with no timer or listener left', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const h = await linked({ auth });
    h.editor.setText('main.tex', doc('Last words'));
    let closed = false;
    const closing = h.session.close().then(() => {
      closed = true;
    });
    await tick(0);
    expect(closed).toBe(true);
    await closing;
    await tick(0);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Last words'));
    const stored = await h.store.load(h.session.id);
    expect(stored?.remote?.revision).toBe(h.remote.file(h.remoteId)?.meta.revision);
    // FakeAuth's own token-expiry timer is the only one.
    expect(vi.getTimerCount()).toBe(1);
    expect(auth.listenerCount).toBe(0);
    const again = await h.app.openProject(h.session.id);
    await tick(0);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect(again.getSyncState().status).toBe('synced');
    await again.close();
  });

  it('the last run merges a remote change and never undoes the local save', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const h = await linked({ auth });
    await otherDeviceWrites(h, (d) => d.createText('b.tex', 'from B\n'));
    h.editor.setText('main.tex', doc('Mine'));
    await h.session.close();
    await tick(0);
    const remote = await remoteDoc(h);
    expect(remote.readText('b.tex')).toBe('from B\n');
    expect(remote.readText('main.tex')).toBe(doc('Mine'));
    const stored = await storedDoc(h);
    expect(stored.readText('b.tex')).toBe('from B\n');
    expect(stored.readText('main.tex')).toBe(doc('Mine'));
    expect(vi.getTimerCount()).toBe(1);
  });

  it('a failure of the last run is swallowed, and the next open repairs it', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const h = await linked({ auth });
    h.remote.failWith('network');
    h.editor.setText('main.tex', doc('Offline at close'));
    await h.session.close();
    await tick(0);
    expect(vi.getTimerCount()).toBe(1);
    h.remote.failWith(null);
    const again = await h.app.openProject(h.session.id);
    await tick(0);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Offline at close'));
    await again.close();
  });

  it('with no token, nothing runs after close (the next open uploads, as before)', async () => {
    const h = await linked();
    h.editor.setText('main.tex', doc('No token'));
    await h.session.close();
    await tick(REMOTE_CHECK_MS);
    expect(updates(h.remote)).toHaveLength(0);
  });
});

describe('lastRunsInFlight: the uploads of projects that were left (unsaved-guard cx10)', () => {
  it('counts the last run of a closed project until Drive answers, and no run that has nothing to do', async () => {
    const h = await linked({ auth: new FakeAuth({ signedIn: true }) });
    await h.session.syncNow();
    const other = await h.app.openProject(await h.app.createProject('Other'));
    other.setAutoCompile(false);
    other.document.createText('a.tex', 'A');
    await other.close();
    expect(h.app.lastRunsInFlight()).toBe(0);
    h.editor.setText('main.tex', doc('Typed just before leaving'));
    h.remote.pause();
    await h.session.close();
    expect(h.app.lastRunsInFlight()).toBe(1);
    await tick(0);
    expect(h.remote.inFlight).toBe(1);
    expect(h.app.lastRunsInFlight()).toBe(1);
    h.remote.resume();
    await tick(0);
    expect((await remoteDoc(h)).readText('main.tex')).toBe(doc('Typed just before leaving'));
    expect(h.app.lastRunsInFlight()).toBe(0);
  });

  it('a last run that fails is not counted any more: the next open uploads', async () => {
    const h = await linked({ auth: new FakeAuth({ signedIn: true }) });
    await h.session.syncNow();
    h.editor.setText('main.tex', doc('Typed just before leaving'));
    h.remote.failWith('network');
    h.remote.calls.length = 0;
    await h.session.close();
    await tick(0);
    expect(h.remote.calls.map((c) => c.outcome)).toEqual(['network']);
    expect(h.app.lastRunsInFlight()).toBe(0);
  });

  it('counts the upload of a rename made in the list', async () => {
    const h = await linked({ auth: new FakeAuth({ signedIn: true }) });
    await h.session.close();
    h.remote.pause();
    const [meta] = await h.app.listProjects();
    await h.app.projects.rename(`remote:${meta?.remoteId ?? ''}`, 'New name');
    expect(h.app.lastRunsInFlight()).toBe(1);
    h.remote.resume();
    await tick(0);
    expect(h.app.lastRunsInFlight()).toBe(0);
  });
});

describe('the project list (fixes to M2)', () => {
  it('renaming a linked project from the list reaches Drive with a token, without opening it again', async () => {
    const auth = new FakeAuth({ signedIn: true });
    const h = await linked({ auth });
    await h.session.close();
    await tick(0);
    // What the project list does: open, rename, flush, close.
    const s = await h.app.openProject(h.session.id);
    s.document.setSettings({ name: 'Renamed in the list' });
    await s.flush();
    await s.close();
    await tick(0);
    expect(h.remote.file(h.remoteId)?.meta.name).toBe('Renamed in the list.texproj');
    expect((await remoteDoc(h)).getSettings().name).toBe('Renamed in the list');
    expect(vi.getTimerCount()).toBe(1);
  });

  it('listRemoteProjects and openRemoteProject find linked projects from the listing, loading none', async () => {
    const h = await linked();
    await h.session.close();
    let loads = 0;
    const load = h.store.load.bind(h.store);
    h.store.load = (id: string) => {
      loads++;
      return load(id);
    };
    const listing = await h.app.listRemoteProjects();
    expect(listing.map((l) => l.localId)).toEqual([h.session.id]);
    expect(await h.app.openRemoteProject(h.remoteId)).toBe(h.session.id);
    expect(loads).toBe(0);
  });
});

describe('an editor who stands by, after its changed access list reached Drive by another way', () => {
  const key = (c: string): string => `${c.repeat(42)}A`;
  const ACCESS: ProjectAccess = { roomId: 'r'.repeat(32), roomKey: key('k'), epoch: 1, editors: [{ publicKey: key('a'), email: 'a@example.test', addedAt: 1 }], removed: [] };
  const ROTATED: ProjectAccess = { roomId: 's'.repeat(32), roomKey: key('m'), epoch: 2, editors: ACCESS.editors, removed: [{ publicKey: key('b'), at: 2 }] };

  /** A service whose rotation could not be written, while the saver wrote the same list into the file. */
  async function rotationWrittenByPeer() {
    const remote = new MemoryRemoteStore();
    const { ports } = makePorts(remote, new FakeAuth({ signedIn: true }));
    const document = ports.documents.create({ name: 'Test', mainFile: 'main.tex', engine: 'pdflatex' });
    document.createText('main.tex', doc('A'));
    const file = (access: ProjectAccess) => encodeProjectFile(ports, { state: document.encode(), blobs: new Map(), access, chat: null }, 1);
    const meta = await remote.create('Test.texproj', await file(ACCESS));
    const link = { remoteId: meta.remoteId, revision: meta.revision, syncedAt: 1, syncedFingerprint: syncFingerprint(document, ACCESS), canEdit: true, owner: null };
    const service = new RemoteSync(ports, { document, blobs: new Map(), addBlobs: () => {}, storeLink: async () => {} }, link, { access: ACCESS });
    service.start();
    await tick(0);
    expect(service.getState().status).toBe('synced');
    service.setStandby(true);
    remote.failWith('network');
    await service.setAccess(ROTATED);
    expect(service.accessPending()).toBe(true);
    remote.failWith(null);
    const written = remote.writeBehind(meta.remoteId, await file(ROTATED));
    return { remote, service, document, written };
  }

  /** Typed then: the saver's turn, at the next check of this service too. */
  async function typedWaitsForTheSaver(x: Awaited<ReturnType<typeof rotationWrittenByPeer>>): Promise<void> {
    expect(x.service.accessPending()).toBe(false);
    const before = updates(x.remote).length;
    x.document.createText('b.tex', 'B');
    x.service.noteChange();
    await x.service.syncNow();
    expect(updates(x.remote)).toHaveLength(before);
    expect(x.service.getState().status).toBe('pending');
    x.service.close();
    x.document.destroy();
  }

  it("the saver's `saved` says so: what it types then waits for the saver", async () => {
    const x = await rotationWrittenByPeer();
    expect(x.service.recordSaved(x.written.revision, x.service.fingerprint())).toBe(true);
    await typedWaitsForTheSaver(x);
  });

  it('its own read of the file says so: what it types then waits for the saver', async () => {
    const x = await rotationWrittenByPeer();
    await x.service.syncNow();
    expect(x.service.getState().status).toBe('synced');
    await typedWaitsForTheSaver(x);
  });
});

describe('a binary file the project names whose bytes are not here (drive-sync-runs cx1)', () => {
  const image = new TextEncoder().encode('image bytes');

  /** A peer's update names an image whose bytes never came here; `file` is what the peer's own upload writes, with the bytes or without. */
  async function imageMissing() {
    const h = await linked();
    const hash = await h.ports.crypto.sha256Hex(image);
    const peer = h.ports.documents.decode(h.session.document.encode()) as MemoryProjectDocument;
    peer.setBinary('fig.png', hash, image.length);
    h.editor.applyUpdate(peer.updateSince(h.session.document.stateVector()));
    expect(h.session.document.listFiles().get('fig.png')).toMatchObject({ kind: 'binary' });
    const file = (blobs: ReadonlyMap<string, Uint8Array>) => encodeProjectFile(h.ports, { state: peer.encode(), blobs, access: null, chat: null }, Date.now());
    return { h, hash, peer, whole: () => file(new Map([[hash, image]])) };
  }

  const downloads = (remote: MemoryRemoteStore) => remote.calls.filter((c) => c.op === 'download').length;

  for (const recorded of [false, true]) {
    it(`GetsImage: the bytes that Drive holds are read${recorded ? ', also after the saver said `saved`' : ''}, and the own edit reaches Drive`, async () => {
      const { h, peer, whole } = await imageMissing();
      const meta = h.remote.writeBehind(h.remoteId, await whole());
      if (recorded) {
        const sync = (h.session as unknown as { sync: RemoteSync }).sync;
        expect(sync.recordSaved(meta.revision, contentFingerprint(peer))).toBe(true);
      }
      h.editor.createText('mine.tex', 'mine\n');
      await tick(EDIT_TO_UPLOAD + 100);
      expect(h.session.readBinary('fig.png')).toEqual(image);
      expect((await remoteDoc(h)).readText('mine.tex')).toBe('mine\n');
      expect(h.session.getSyncState().status).toBe('synced');
      expect(h.session.hasUnsynced()).toBe(false);
      await h.session.close();
    });
  }

  it('GetsImage: also when the project is opened again without the bytes', async () => {
    const { h, whole } = await imageMissing();
    h.editor.createText('mine.tex', 'mine\n');
    h.remote.failWith('network');
    await h.session.close();
    await tick(100);
    h.remote.writeBehind(h.remoteId, await whole());
    h.remote.failWith(null);
    h.session = await h.app.openProject(h.session.id);
    h.session.setAutoCompile(false);
    await tick(1_000);
    expect(h.session.readBinary('fig.png')).toEqual(image);
    expect((await remoteDoc(h)).readText('mine.tex')).toBe('mine\n');
    await h.session.close();
  });

  it('while Drive has them no more than here: the state says so, one download for each revision of Drive, and the edit goes once they arrive', async () => {
    const { h, whole } = await imageMissing();
    h.editor.createText('mine.tex', 'mine\n');
    await tick(EDIT_TO_UPLOAD + 100);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'other' });
    expect(h.session.hasUnsynced()).toBe(true);
    expect(updates(h.remote)).toEqual([]);
    expect(downloads(h.remote)).toBe(1);
    await tick(5 * REMOTE_CHECK_MS);
    expect(downloads(h.remote)).toBe(1);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'other' });
    // Drive moves, still without the bytes: read once more.
    await otherDeviceWrites(h, (d) => d.createText('other.tex', 'other\n'));
    await tick(3 * REMOTE_CHECK_MS);
    expect(downloads(h.remote)).toBe(2);
    expect(h.session.document.readText('other.tex')).toBe('other\n');
    // The peer's upload brings them.
    const content = await decodeProjectFile(h.ports, await whole());
    h.remote.writeBehind(h.remoteId, await encodeProjectFile(h.ports, { state: h.session.document.encode(), blobs: content.blobs, access: null, chat: null }, Date.now()));
    await tick(REMOTE_CHECK_MS + 1_000);
    expect(h.session.readBinary('fig.png')).toEqual(image);
    expect((await remoteDoc(h)).readText('mine.tex')).toBe('mine\n');
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });
});

describe('an editor made a viewer in Drive, at any time (drive-sync-runs cx5)', () => {
  it("GoneOnlyIfGone: its next upload is refused, and it becomes a viewer: not told that the file is gone", async () => {
    const h = await linked();
    h.editor.createText('one.tex', '1\n');
    await tick(EDIT_TO_UPLOAD + 100);
    expect(h.session.getSyncState().status).toBe('synced');
    h.remote.setCanEdit(h.remoteId, false);
    h.editor.createText('two.tex', '2\n');
    await tick(EDIT_TO_UPLOAD + 100);
    expect(h.states).not.toContainEqual(expect.objectContaining({ reason: 'remote-gone' }));
    expect(h.session.getRole()).toBe('viewer');
    expect(h.session.getSyncState().status).toBe('synced');
    // What the others write is still read.
    await otherDeviceWrites(h, (d) => d.createText('three.tex', '3\n'));
    await tick(REMOTE_CHECK_MS + 100);
    expect(h.session.document.readText('three.tex')).toBe('3\n');
    // An editor again: what was typed goes.
    h.remote.setCanEdit(h.remoteId, true);
    await tick(REMOTE_CHECK_MS + UPLOAD_DEBOUNCE_MS + 100);
    expect((await remoteDoc(h)).readText('two.tex')).toBe('2\n');
    await h.session.close();
  });

  it('a file that is gone, or an access that was removed, is told as that', async () => {
    const h = await linked();
    h.remote.removeBehind(h.remoteId);
    h.editor.createText('two.tex', '2\n');
    await tick(EDIT_TO_UPLOAD + 100);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    expect(h.session.getRole()).toBe('editor');
    await h.session.close();
  });

  it('when Drive does not say (the list fails), nothing is decided, and the next try asks', async () => {
    const h = await linked();
    h.editor.createText('one.tex', '1\n');
    await tick(EDIT_TO_UPLOAD + 100);
    h.remote.setCanEdit(h.remoteId, false);
    const list = h.remote.list.bind(h.remote);
    h.remote.list = () => Promise.reject(new RemoteNetworkError('no network'));
    h.editor.createText('two.tex', '2\n');
    await tick(EDIT_TO_UPLOAD + 100);
    expect(h.session.getSyncState().status).toBe('offline');
    h.remote.list = list;
    await tick((NETWORK_RETRY_MS[0] ?? 0) + 100);
    expect(h.session.getRole()).toBe('viewer');
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });
});

describe('another account signs in while a project is open (drive-sync-runs cx3, cx4)', () => {
  const ADA = { email: 'ada@example.test', name: 'Ada Lovelace' };
  const BOB = { email: 'b@example.test', name: 'B' };

  /** One Drive as two accounts see it: each may edit the file, view it, or not reach it. */
  class TwoAccounts extends MemoryRemoteStore {
    readonly may: Record<string, 'edit' | 'view' | 'none'> = {};

    constructor(private readonly who: FakeAuth) {
      super({ auth: who });
    }

    private mine(): 'edit' | 'view' | 'none' {
      const s = this.who.getState();
      return 'account' in s && this.who.token() !== null ? (this.may[s.account.email] ?? 'none') : 'edit';
    }

    override async list() {
      const metas = await super.list();
      return this.mine() === 'none' ? [] : metas.map((m) => ({ ...m, canEdit: this.mine() === 'edit' }));
    }

    override async download(remoteId: string) {
      const r = await super.download(remoteId);
      if (this.mine() === 'none') throw new RemoteNotFoundError('download: 404');
      return { ...r, meta: { ...r.meta, canEdit: this.mine() === 'edit' } };
    }

    override async update(remoteId: string, bytes: Uint8Array, expectedRevision: string) {
      if (this.mine() === 'none') throw new RemoteNotFoundError('update: 404');
      const now = this.file(remoteId)?.meta;
      if (this.mine() === 'view' && now?.revision === expectedRevision) {
        this.calls.push({ op: 'update', remoteId, outcome: 'read-only' });
        throw new RemoteNotFoundError('update: 403 insufficientFilePermissions');
      }
      return super.update(remoteId, bytes, expectedRevision);
    }
  }

  /** Ada typed, signed out, and B signed in on this page. */
  async function adaThenBob(bob: 'view' | 'none') {
    const auth = new FakeAuth({ signedIn: true, account: ADA });
    const remote = new TwoAccounts(auth);
    remote.may[ADA.email] = 'edit';
    remote.may[BOB.email] = bob;
    const h = await linked({ remote, auth });
    await tick(1_000);
    h.editor.createText('mine.tex', 'mine\n');
    await auth.signOut();
    await tick(EDIT_TO_UPLOAD + 100);
    expect(h.session.getSyncState().status).toBe('needs-sign-in');
    remote.calls.length = 0;
    auth.grant(BOB);
    await tick(100);
    return { h, auth, remote };
  }

  for (const during of [false, true]) {
    it(`RoleToldFirst (cx4): one who may only view is asked for first, and is a viewer here${during ? ', also after a sign-out during a run' : ''}`, async () => {
      const auth = new FakeAuth({ signedIn: true, account: ADA });
      const remote = new TwoAccounts(auth);
      remote.may[ADA.email] = 'edit';
      remote.may[BOB.email] = 'view';
      const h = await linked({ remote, auth });
      await tick(1_000);
      h.editor.createText('mine.tex', 'mine\n');
      if (during) {
        await tick(AUTOSAVE_DEBOUNCE_MS);
        remote.pause();
        void h.session.syncNow();
        await tick(10);
      }
      await auth.signOut();
      if (!during) await tick(EDIT_TO_UPLOAD + 100);
      remote.calls.length = 0;
      auth.grant(BOB);
      if (during) remote.resume();
      await tick(1_000);
      expect(h.session.getRole()).toBe('viewer');
      expect(h.states).not.toContainEqual(expect.objectContaining({ reason: 'remote-gone' }));
      if (!during) expect(remote.calls.map((c) => c.op)).not.toContain('update');
      await h.session.close();
    });
  }

  for (const bob of ['view', 'none'] as const) {
    it(`ResumesAsA (${bob === 'view' ? 'cx4' : 'cx3'}): the first account goes on when it comes back, after one that ${bob === 'view' ? 'may only view' : 'cannot reach the file'}`, async () => {
      const { h, auth } = await adaThenBob(bob);
      if (bob === 'none') expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
      await auth.signOut();
      auth.grant(ADA);
      await tick(UPLOAD_DEBOUNCE_MS + 1_000);
      expect(h.session.getRole()).toBe('editor');
      expect((await remoteDoc(h)).readText('mine.tex')).toBe('mine\n');
      expect(h.session.getSyncState().status).toBe('synced');
      await h.session.close();
    });
  }

  it('the same account signing in again asks nothing anew, and a file that is gone stays told as gone', async () => {
    const auth = new FakeAuth({ signedIn: true, account: ADA });
    const remote = new TwoAccounts(auth);
    remote.may[ADA.email] = 'edit';
    const h = await linked({ remote, auth });
    await tick(1_000);
    remote.removeBehind(h.remoteId);
    await h.session.syncNow();
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    remote.calls.length = 0;
    await auth.signOut();
    auth.grant({ email: ADA.email.toUpperCase(), name: ADA.name });
    await tick(REMOTE_CHECK_MS);
    expect(remote.calls).toEqual([]);
    expect(h.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    await h.session.close();
  });
});

describe('what another tab stored and did not upload (drive-sync-runs cx2)', () => {
  /** A second tab of the project: the person types there, it is stored, and the tab goes before its upload. */
  async function typedInAnotherTab() {
    const h = await linked({ auth: new FakeAuth({ signedIn: true }) });
    await tick(1_000);
    const tab = await h.app.openProject(h.session.id);
    tab.setAutoCompile(false);
    await tick(10);
    (tab.document as MemoryProjectDocument).createText('tab2.tex', 'typed in tab 2\n');
    await tick(AUTOSAVE_DEBOUNCE_MS + 10);
    return { h, tab };
  }

  /** The tab goes without closing its session: no last run. */
  const gone = (tab: ProjectSession) => (tab as unknown as { sync: RemoteSync }).sync.close();

  it('SyncedIsInDrive, AsksBeforeClosing: merged as a pulled link is stored, it counts as not in Drive, and is uploaded', async () => {
    const { h, tab } = await typedInAnotherTab();
    gone(tab);
    await otherDeviceWrites(h, (d) => d.createText('other.tex', 'o\n'));
    let wrong = false;
    h.session.onSyncState((s) => {
      wrong ||= s.status === 'synced' && h.session.document.listFiles().has('tab2.tex') && !savedUpdates(h.remote).length;
    });
    await h.session.syncNow();
    expect(h.session.document.readText('tab2.tex')).toBe('typed in tab 2\n');
    expect(wrong).toBe(false);
    expect(h.session.hasUnsynced() || (await remoteDoc(h)).listFiles().has('tab2.tex')).toBe(true);
    await tick(UPLOAD_DEBOUNCE_MS + 100);
    expect((await remoteDoc(h)).readText('tab2.tex')).toBe('typed in tab 2\n');
    expect(h.session.getSyncState().status).toBe('synced');
    expect(h.session.hasUnsynced()).toBe(false);
    await h.session.close();
  });

  it('SyncedIsInDrive: merged by a save that has no change of this tab behind it', async () => {
    const { h, tab } = await typedInAnotherTab();
    gone(tab);
    expect(h.session.getSyncState().status).toBe('synced');
    h.session.setCompileChoices({ draft: true });
    await tick(10);
    expect(h.session.document.readText('tab2.tex')).toBe('typed in tab 2\n');
    expect(h.session.hasUnsynced()).toBe(true);
    expect(h.session.getSyncState().status).toBe('pending');
    // After the save of the compile that the choice starts.
    await tick(EDIT_TO_UPLOAD + 500);
    expect((await remoteDoc(h)).readText('tab2.tex')).toBe('typed in tab 2\n');
    expect(h.session.hasUnsynced()).toBe(false);
    await h.session.close();
  });

  it('what the other tab had uploaded is not uploaded again', async () => {
    const { h, tab } = await typedInAnotherTab();
    await tick(UPLOAD_DEBOUNCE_MS + 100);
    expect((await remoteDoc(h)).readText('tab2.tex')).toBe('typed in tab 2\n');
    // Its last run writes the version it made as it closed.
    await tab.close();
    await tick(1_000);
    const uploads = savedUpdates(h.remote).length;
    h.session.setCompileChoices({ draft: true });
    await tick(10);
    expect(h.session.document.readText('tab2.tex')).toBe('typed in tab 2\n');
    expect(h.session.hasUnsynced()).toBe(false);
    await tick(REMOTE_CHECK_MS + UPLOAD_DEBOUNCE_MS);
    expect(savedUpdates(h.remote)).toHaveLength(uploads);
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });
});

describe('an upload still on its way when the project is left (drive-sync-runs cx7)', () => {
  /** As Drive: the check and the write are two requests. The first update's write lands when the test says so, whatever was written meanwhile. */
  class SplitUpdates extends MemoryRemoteStore {
    armed = false;
    land: () => void = () => {};

    override async update(remoteId: string, bytes: Uint8Array, expectedRevision: string) {
      if (!this.armed) return super.update(remoteId, bytes, expectedRevision);
      this.armed = false;
      const now = this.file(remoteId)?.meta;
      if (!now || now.revision !== expectedRevision) return super.update(remoteId, bytes, expectedRevision);
      await new Promise<void>((resolve) => {
        this.land = resolve;
      });
      return { saved: true, meta: this.writeBehind(remoteId, bytes) };
    }
  }

  async function leftWhileUploading() {
    const remote = new SplitUpdates();
    const h = await linked({ remote, auth: new FakeAuth({ signedIn: true }) });
    await tick(1_000);
    h.editor.createText('one.tex', '1\n');
    remote.armed = true;
    await tick(EDIT_TO_UPLOAD + 10);
    expect(h.session.getSyncState().status).toBe('syncing');
    h.editor.createText('two.tex', '2\n');
    await h.session.close();
    await tick(1_000);
    return { h, remote };
  }

  it('LastEditReaches: the last run waits for it, so what was typed last is what Drive ends with', async () => {
    const { h, remote } = await leftWhileUploading();
    expect(h.app.lastRunsInFlight()).toBe(1);
    remote.land();
    await tick(1_000);
    expect((await remoteDoc(h)).readText('two.tex')).toBe('2\n');
    expect((await remoteDoc(h)).readText('one.tex')).toBe('1\n');
    expect(h.app.lastRunsInFlight()).toBe(0);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('one that never ends does not keep the last run from going: it waits a minute', async () => {
    const { h } = await leftWhileUploading();
    await tick(LAST_RUN_WAIT_MS - 2_000);
    expect((await remoteDoc(h)).listFiles().has('two.tex')).toBe(false);
    await tick(2_000);
    expect((await remoteDoc(h)).readText('two.tex')).toBe('2\n');
    expect(h.app.lastRunsInFlight()).toBe(0);
  });
});

describe('the saver of another session saves while this one encodes its upload (drive-sync-runs cx6)', () => {
  it('WritesOnMerged: an older snapshot is never written over the newer file', async () => {
    const h = await linked();
    await tick(1_000);
    h.editor.createText('mine.tex', 'mine\n');
    const zip = h.ports.archive.zip.bind(h.ports.archive);
    let release = (): void => {};
    let held = false;
    h.ports.archive.zip = async (...args: Parameters<typeof zip>) => {
      if (!held) {
        held = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return zip(...args);
    };
    await tick(EDIT_TO_UPLOAD + 10);
    expect(held).toBe(true);
    // The peer's edit arrives, the peer writes both, and says `saved`.
    const peer = h.ports.documents.decode(h.session.document.encode()) as MemoryProjectDocument;
    peer.createText('peer.tex', 'peer\n');
    h.editor.applyUpdate(peer.updateSince(h.session.document.stateVector()));
    const meta = h.remote.writeBehind(h.remoteId, await encodeProjectFile(h.ports, { state: peer.encode(), blobs: new Map(), access: null, chat: null }, Date.now()));
    expect((h.session as unknown as { sync: RemoteSync }).sync.recordSaved(meta.revision, contentFingerprint(peer))).toBe(true);
    release();
    await tick(10);
    const d = await remoteDoc(h);
    expect([d.readText('mine.tex'), d.readText('peer.tex')]).toEqual(['mine\n', 'peer\n']);
    expect(savedUpdates(h.remote).length).toBeLessThanOrEqual(1);
    await tick(EDIT_TO_UPLOAD);
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });
});

describe('nothing is written again, and nobody is asked, for what Drive has (drive-sync-runs cx9, cx10, cx11)', () => {
  const syncOf = (h: Harness) => (h.session as unknown as { sync: RemoteSync }).sync;

  /** The record names another file, chosen later by another tab, that holds just this content; the session meets it at its next save. */
  async function otherTabSavedAsNew(h: Harness, document: ProjectDocument): Promise<string> {
    const meta = h.remote.seed('Other.texproj', await encodeProjectFile(h.ports, { state: document.encode(), blobs: new Map(), access: null, chat: null }, Date.now()));
    const stored = await h.store.load(h.session.id);
    if (!stored) throw new Error('not stored');
    const link = { remoteId: meta.remoteId, revision: meta.revision, syncedAt: Date.now(), syncedFingerprint: contentFingerprint(document), canEdit: true, owner: null };
    await h.store.save({ ...stored, state: document.encode(), remote: link, linkChosenAt: Date.now() + 1_000 });
    return meta.remoteId;
  }

  it('cx9: a run left behind for another file marks nothing of that file as not written', async () => {
    const h = await linked();
    await tick(1_000);
    h.editor.createText('x.tex', 'x\n');
    h.remote.failWith('network');
    await h.session.close();
    h.remote.failWith(null);
    // Opened with something left to upload, whose encode takes a while.
    const zip = h.ports.archive.zip.bind(h.ports.archive);
    let release = (): void => {};
    let held = false;
    h.ports.archive.zip = async (...args: Parameters<typeof zip>) => {
      if (!held) {
        held = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return zip(...args);
    };
    h.session = await h.app.openProject(h.session.id);
    h.session.setAutoCompile(false);
    await tick(10);
    expect(held).toBe(true);
    const other = await otherTabSavedAsNew(h, h.session.document);
    h.session.setCompileChoices({ draft: true });
    await tick(10);
    expect(syncOf(h).getLink()?.remoteId).toBe(other);
    release();
    await tick(10);
    expect(h.session.hasUnsynced()).toBe(false);
    await tick(REMOTE_CHECK_MS + UPLOAD_DEBOUNCE_MS);
    expect(updates(h.remote).filter((c) => c.remoteId === other)).toEqual([]);
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });

  it('cx10: a followed file that holds just this content is not written', async () => {
    const h = await linked();
    await tick(1_000);
    h.editor.createText('x.tex', 'x\n');
    await tick(10);
    const states: SyncState[] = [];
    h.session.onSyncState((s) => states.push(s));
    const other = await otherTabSavedAsNew(h, h.session.document);
    await tick(AUTOSAVE_DEBOUNCE_MS + 10);
    expect(syncOf(h).getLink()?.remoteId).toBe(other);
    expect(h.session.hasUnsynced()).toBe(false);
    await tick(REMOTE_CHECK_MS + UPLOAD_DEBOUNCE_MS);
    expect(updates(h.remote)).toEqual([]);
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });

  it("cx11: a write whose answer was lost, with the saver's `saved` on top, leaves nothing to write and nothing to ask", async () => {
    const h = await linked();
    await tick(1_000);
    h.editor.createText('x.tex', 'x\n');
    h.remote.failWith('network');
    await h.session.close();
    h.remote.failWith(null);
    // Opened with something left to upload: its write lands, its answer never comes.
    const update = h.remote.update.bind(h.remote);
    let lose = (): void => {};
    let first = true;
    h.remote.update = async (...args: Parameters<typeof update>) => {
      const answer = await update(...args);
      if (!first) return answer;
      first = false;
      await new Promise<void>((_, reject) => {
        lose = () => reject(new RemoteNetworkError('the answer was lost'));
      });
      return answer;
    };
    h.session = await h.app.openProject(h.session.id);
    h.session.setAutoCompile(false);
    await tick(10);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    const meta = h.remote.writeBehind(h.remoteId, await encodeProjectFile(h.ports, { state: h.session.document.encode(), blobs: new Map(), access: null, chat: null }, Date.now()));
    expect(syncOf(h).recordSaved(meta.revision, contentFingerprint(h.session.document))).toBe(true);
    lose();
    await tick(10);
    expect(h.session.hasUnsynced()).toBe(false);
    await tick(2 * REMOTE_CHECK_MS);
    expect(savedUpdates(h.remote)).toHaveLength(1);
    expect(h.session.getSyncState().status).toBe('synced');
    await h.session.close();
  });

  it('a write that failed with something left to write is tried again, as before', async () => {
    const h = await linked();
    await tick(1_000);
    h.editor.createText('x.tex', 'x\n');
    h.remote.failWith('network');
    await h.session.close();
    h.remote.failWith(null);
    h.session = await h.app.openProject(h.session.id);
    h.session.setAutoCompile(false);
    h.remote.update = ((update) => {
      let first = true;
      return (...args: Parameters<typeof update>) => {
        if (!first) return update(...args);
        first = false;
        return Promise.reject(new RemoteNetworkError('no network'));
      };
    })(h.remote.update.bind(h.remote));
    await tick(10);
    expect(h.session.getSyncState().status).toBe('offline');
    expect(h.session.hasUnsynced()).toBe(true);
    await tick((NETWORK_RETRY_MS[0] ?? 0) + 100);
    expect((await remoteDoc(h)).readText('x.tex')).toBe('x\n');
    await h.session.close();
  });
});
