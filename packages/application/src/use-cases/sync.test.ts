import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, CompileState, Ports, ProjectSession, SyncState } from '../index';
import type { ProjectDocument } from '../ports/project-document';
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
} from '../testing/index';
import { createApp } from './create-app';
import { decodeProjectFile, encodeProjectFile } from './project-file';
import { AUTOSAVE_DEBOUNCE_MS } from './project-session';
import { MAX_MERGE_ROUNDS, NETWORK_RETRY_MS, REMOTE_CHECK_MS, UPLOAD_DEBOUNCE_MS, contentFingerprint } from './sync';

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
  const bytes = await encodeProjectFile(h.ports, { state: theirs.encode(), blobs: content.blobs, access: null }, Date.now());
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
