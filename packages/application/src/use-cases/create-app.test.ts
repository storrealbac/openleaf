import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingPortError, type Ports } from '../index';
import {
  FakePersonalRemote,
  FakeSpellCheck,
  MemoryChatDocumentFactory,
  MemoryOrganization,
  MemoryPersonalSyncStore,
  MemoryPersonalWords,
  FakeArchive,
  FakeAuth,
  FakeSharing,
  MemoryRelayHub,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRemoteStore,
  FakeReferenceSource,
} from '../testing/index';
import { blankMainTex, createApp } from './create-app';
import { encodeProjectFile } from '../shared/project-storage/project-file';
import { contentFingerprint } from '../features/drive-sync/sync';
import { RemoteAuthError, RemoteNotFoundError } from '../shared/ports/remote-store';
import { inMemoryPorts } from '../testing/in-memory-ports';

function setup() {
  let n = 0;
  let clock = 100;
  const compiler = new FakeCompiler();
  const remote = new MemoryRemoteStore();
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth(),
    remote,
    newId: () => `id${++n}`,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    now: () => (clock += 10),
  };
  return { ports, compiler, remote, app: createApp(ports) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createApp', () => {
  it('creates a blank project with a main.tex that compiles', async () => {
    const { app } = setup();
    const id = await app.createProject('My paper');
    expect(id).toBe('id1');
    const session = await app.openProject(id);
    expect(session.id).toBe(id);
    expect(session.document.getSettings()).toEqual({ name: 'My paper', mainFile: 'main.tex', engine: 'pdflatex' });
    expect([...session.document.listFiles().keys()]).toEqual(['main.tex']);
    expect(session.document.readText('main.tex')).toContain('\\title{My paper}');
    const outcomes: string[] = [];
    session.onCompileState((s) => {
      if (s.status === 'done') outcomes.push(s.outcome);
    });
    session.compileNow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(outcomes).toEqual(['ok']);
    await session.close();
  });

  it('escapes LaTeX special characters in the title', () => {
    expect(blankMainTex('50% of $5 & #1_x {a} ~ ^ \\')).toContain(
      '\\title{50\\% of \\$5 \\& \\#1\\_x \\{a\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}}',
    );
  });

  it('lists projects newest first and removes them', async () => {
    const { app } = setup();
    const a = await app.createProject('A');
    const b = await app.createProject('B');
    expect((await app.listProjects()).map((p) => p.name)).toEqual(['B', 'A']);
    await app.removeProject(a);
    expect((await app.listProjects()).map((p) => p.id)).toEqual([b]);
  });

  it('rejects opening a project that does not exist', async () => {
    const { app } = setup();
    await expect(app.openProject('missing')).rejects.toThrow('missing');
  });

  it('updates the stored name and time when the session saves', async () => {
    const { app } = setup();
    const id = await app.createProject('Old');
    const before = (await app.listProjects())[0]?.updatedAt ?? 0;
    const session = await app.openProject(id);
    session.document.setSettings({ name: 'New' });
    await session.flush();
    const meta = (await app.listProjects())[0];
    expect(meta?.name).toBe('New');
    expect(meta?.updatedAt).toBeGreaterThan(before);
    await session.close();
  });

  it('shares one compiler between sessions and warms it once per session', async () => {
    const { app, compiler } = setup();
    const s1 = await app.openProject(await app.createProject('One'));
    const s2 = await app.openProject(await app.createProject('Two'));
    s1.compileNow();
    s2.compileNow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(compiler.warmUpCalls).toBe(2);
    expect(compiler.disposed).toBe(false);
    await s1.close();
    await s2.close();
    expect(compiler.disposed).toBe(false);
  });
});

describe('createApp with the remote store', () => {
  /** A project file made on another device. */
  async function projectFile(ports: Ports, name: string, body: string): Promise<Uint8Array> {
    const doc = ports.documents.create({ name, mainFile: 'main.tex', engine: 'pdflatex' });
    doc.createText('main.tex', body);
    try {
      return await encodeProjectFile(ports, { state: doc.encode(), blobs: new Map(), access: null, chat: null }, 0);
    } finally {
      doc.destroy();
    }
  }

  it('listRemoteProjects marks the projects already on this device', async () => {
    const { app, remote } = setup();
    const session = await app.openProject(await app.createProject('Here'));
    await session.linkToRemote();
    await session.close();
    const { ports } = setup();
    const other = remote.seed('Elsewhere.texproj', await projectFile(ports, 'Elsewhere', 'other'));
    const listing = await app.listRemoteProjects();
    expect(listing).toHaveLength(2);
    const here = listing.find((l) => l.remote.name === 'Here.texproj');
    expect(here?.localId).toBe(session.id);
    expect(listing.find((l) => l.remote.remoteId === other.remoteId)?.localId).toBeNull();
  });

  it('openRemoteProject downloads the file and stores the project linked to it', async () => {
    const { app, remote, ports } = setup();
    const meta = remote.seed('Elsewhere.texproj', await projectFile(ports, 'Elsewhere', 'from the other device'));
    const id = await app.openRemoteProject(meta.remoteId);
    const stored = await ports.store.load(id);
    expect(stored?.remote).toMatchObject({ remoteId: meta.remoteId, revision: meta.revision });
    const doc = ports.documents.decode(stored?.state ?? new Uint8Array());
    expect(doc.readText('main.tex')).toBe('from the other device');
    expect(stored?.remote?.syncedFingerprint).toBe(contentFingerprint(doc));
    expect((await app.listProjects()).map((p) => p.name)).toEqual(['Elsewhere']);
    expect((await app.listRemoteProjects())[0]?.localId).toBe(id);

    const session = await app.openProject(id);
    expect(session.getSyncState().status).not.toBe('local-only');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSyncState().status).toBe('synced');
    await session.close();
  });

  it('opening the same remote project again does not download it twice', async () => {
    const { app, remote, ports } = setup();
    const meta = remote.seed('Once.texproj', await projectFile(ports, 'Once', 'once'));
    const id = await app.openRemoteProject(meta.remoteId);
    expect(await app.openRemoteProject(meta.remoteId)).toBe(id);
    const twice = remote.seed('Twice.texproj', await projectFile(ports, 'Twice', 'twice'));
    const [a, b] = await Promise.all([app.openRemoteProject(twice.remoteId), app.openRemoteProject(twice.remoteId)]);
    expect(a).toBe(b);
    const downloads = remote.calls.filter((c) => c.op === 'download');
    expect(downloads.map((c) => c.remoteId)).toEqual([meta.remoteId, twice.remoteId]);
    expect(await app.listProjects()).toHaveLength(2);
  });

  it('openRemoteProject rejects with the store\'s error and stores nothing when the download fails', async () => {
    const { app, remote, ports } = setup();
    const meta = remote.seed('Away.texproj', await projectFile(ports, 'Away', 'x'));
    remote.failNext('network');
    await expect(app.openRemoteProject(meta.remoteId)).rejects.toThrow();
    expect(await app.listProjects()).toEqual([]);
  });
});

/** A remote whose downloads wait until the test answers them: with the file, or with an error. */
class HeldDownloads extends MemoryRemoteStore {
  readonly waiting: ((answer: 'file' | Error) => void)[] = [];
  override download(remoteId: string): ReturnType<MemoryRemoteStore['download']> {
    return new Promise((resolve, reject) => {
      this.waiting.push((answer) => (answer === 'file' ? resolve(super.download(remoteId)) : reject(answer)));
    });
  }
}

describe('openRemoteProject when the account changes while the file downloads', () => {
  const BOB = { email: 'bob@example.test', name: 'Bob Babbage' };

  /** The app signed in as FakeAuth's account, with the file "Shared" in a remote whose downloads the test answers. */
  async function heldSetup() {
    const { ports } = setup();
    const auth = new FakeAuth({ signedIn: true });
    const remote = new HeldDownloads();
    const app = createApp({ ...ports, auth, remote });
    const doc = ports.documents.create({ name: 'Shared', mainFile: 'main.tex', engine: 'pdflatex' });
    const bytes = await encodeProjectFile(ports, { state: doc.encode(), blobs: new Map(), access: null, chat: null }, 0);
    doc.destroy();
    const { remoteId } = remote.seed('Shared.texproj', bytes);
    /** Starts an open and lets it reach the remote; `settled` is what it settles with. */
    const open = async (): Promise<{ settled: Promise<unknown> }> => {
      const settled = app.openRemoteProject(remoteId).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(0);
      return { settled };
    };
    return { auth, remote, app, open };
  }

  it('the next account starts its own download, and the first account\'s answer is not its answer', async () => {
    const h = await heldSetup();
    const asAda = await h.open();
    await h.auth.signOut();
    h.auth.grant(BOB);
    const asBob = await h.open();
    expect(h.remote.waiting).toHaveLength(2);
    h.remote.waiting[0]?.(new RemoteNotFoundError('not shared with Ada'));
    h.remote.waiting[1]?.('file');
    expect(await asAda.settled).toBeInstanceOf(RemoteNotFoundError);
    expect(typeof (await asBob.settled)).toBe('string');
    expect((await h.app.listProjects()).map((p) => p.name)).toEqual(['Shared']);
  });

  it('a file that arrives after another account signed in is not stored, and the open rejects', async () => {
    const h = await heldSetup();
    const asAda = await h.open();
    await h.auth.signOut();
    h.auth.grant(BOB);
    h.remote.waiting[0]?.('file');
    const answer = await asAda.settled;
    expect(await h.app.listProjects()).toEqual([]);
    expect(answer).toBeInstanceOf(RemoteAuthError);
  });

  it('after a sign-out the same account starts its own download too', async () => {
    const h = await heldSetup();
    const first = await h.open();
    await h.auth.signOut();
    h.auth.grant();
    const again = await h.open();
    expect(h.remote.waiting).toHaveLength(2);
    h.remote.waiting[0]?.('file');
    h.remote.waiting[1]?.('file');
    expect(await first.settled).toBeInstanceOf(RemoteAuthError);
    expect(typeof (await again.settled)).toBe('string');
    expect(await h.app.listProjects()).toHaveLength(1);
  });

  it('a new token of the same account goes on, and shares the download with the open that follows', async () => {
    const h = await heldSetup();
    const first = await h.open();
    h.auth.expire();
    h.auth.grant();
    const again = await h.open();
    expect(h.remote.waiting).toHaveLength(1);
    h.remote.waiting[0]?.('file');
    expect(typeof (await first.settled)).toBe('string');
    expect(await again.settled).toBe(await first.settled);
    expect(h.auth.listenerCount).toBe(0);
  });
});

describe('createApp checks the composition before it builds anything', () => {
  /** Every port a composition must pass, each one wrapped so that any call on it is written to `calls`. */
  function everyPort() {
    const calls: string[] = [];
    const watch = <T extends object>(name: string, port: T): T =>
      new Proxy(port, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            calls.push(`${name}.${String(key)}`);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    let n = 0;
    const ports: Ports = {
      compiler: watch('compiler', new FakeCompiler()),
      store: watch('store', new MemoryProjectStore()),
      documents: watch('documents', new MemoryProjectDocumentPort()),
      archive: watch('archive', new FakeArchive()),
      crypto: watch('crypto', new FakeCrypto()),
      auth: watch('auth', new FakeAuth()),
      remote: watch('remote', new MemoryRemoteStore()),
      transport: watch('transport', new MemoryRelayHub({ relays: 0 }).transport()),
      sharing: watch('sharing', new FakeSharing()),
      references: watch('references', new FakeReferenceSource()),
      newId: () => (calls.push('newId'), `id${++n}`),
      now: () => (calls.push('now'), 100),
      spellCheck: watch('spellCheck', new FakeSpellCheck()),
      personalWords: watch('personalWords', new MemoryPersonalWords()),
      spellLanguage: 'en-US',
      organization: watch('organization', new MemoryOrganization()),
      chats: watch('chats', new MemoryChatDocumentFactory()),
      personalRemote: watch('personalRemote', new FakePersonalRemote()),
      personalSyncStore: watch('personalSyncStore', new MemoryPersonalSyncStore()),
    };
    return { ports, calls };
  }

  function thrownBy(run: () => unknown): (Error & { missing?: readonly string[] }) | null {
    try {
      run();
      return null;
    } catch (error) {
      return error as Error & { missing?: readonly string[] };
    }
  }

  const REQUIRED = [
    'compiler', 'store', 'documents', 'archive', 'crypto', 'auth', 'remote', 'transport', 'sharing', 'references', 'newId', 'now',
    'spellCheck', 'personalWords', 'spellLanguage', 'organization', 'chats', 'personalRemote', 'personalSyncStore',
  ] as const;

  it.each(REQUIRED)('a composition without %s gets a MissingPortError naming it, and no port is called', (name) => {
    const { ports, calls } = everyPort();
    const rest: Partial<Ports> = { ...ports };
    delete rest[name];
    const error = thrownBy(() => createApp(rest as Ports));
    expect(error?.name).toBe('MissingPortError');
    expect(error).toBeInstanceOf(MissingPortError);
    expect(error?.missing).toEqual([name]);
    expect(error?.message).toContain(name);
    expect(calls).toEqual([]);
  });

  it('names every missing port at once, and a store without read marks', () => {
    const { ports, calls } = everyPort();
    const store = new MemoryProjectStore();
    const withoutMarks = {
      list: () => store.list(),
      load: (id: string) => store.load(id),
      save: (p: Parameters<MemoryProjectStore['save']>[0]) => store.save(p),
      remove: (id: string) => store.remove(id),
    };
    const rest: Partial<Ports> = { ...ports, store: withoutMarks as unknown as Ports['store'] };
    delete rest.organization;
    delete rest.chats;
    const error = thrownBy(() => createApp(rest as Ports));
    expect(error?.name).toBe('MissingPortError');
    expect(error?.missing).toEqual(['store.readMark', 'store.setReadMark', 'organization', 'chats']);
    expect(calls).toEqual([]);
  });

  it('a personal sync store without update is refused the same way, before the sync saves a choice it cannot store', () => {
    const { ports, calls } = everyPort();
    const store = new MemoryPersonalSyncStore();
    const withoutUpdate = {
      load: () => store.load(),
      save: (record: Parameters<MemoryPersonalSyncStore['save']>[0]) => store.save(record),
    };
    const error = thrownBy(() => createApp({ ...ports, personalSyncStore: withoutUpdate as unknown as Ports['personalSyncStore'] }));
    expect(error?.name).toBe('MissingPortError');
    expect(error?.missing).toEqual(['personalSyncStore.update']);
    expect(error?.message).toContain('personalSyncStore.update');
    expect(calls).toEqual([]);
  });

  it('a spell language that is no SpellLanguage is refused the same way', () => {
    const { ports, calls } = everyPort();
    const error = thrownBy(() => createApp({ ...ports, spellLanguage: 'klingon' } as unknown as Ports));
    expect(error?.name).toBe('MissingPortError');
    expect(error?.missing).toEqual(['spellLanguage']);
    expect(error?.message).toContain('spellLanguage');
    expect(calls).toEqual([]);
  });

  it('a port set to undefined counts as missing', () => {
    const { ports } = everyPort();
    const error = thrownBy(() => createApp({ ...ports, personalRemote: undefined } as unknown as Ports));
    expect(error?.name).toBe('MissingPortError');
    expect(error?.missing).toEqual(['personalRemote']);
  });

  it('with every port the app is built as before', async () => {
    const { ports } = everyPort();
    const app = createApp(ports);
    const id = await app.createProject('Paper');
    expect((await app.listProjects()).map((p) => p.id)).toEqual([id]);
    expect(app.personalSync.state().status).toBe('off');
  });

  it('personalRemote: null is a page without Google Drive: the personal sync is off and turnOn does nothing', async () => {
    const { ports, calls } = everyPort();
    const app = createApp({ ...ports, personalRemote: null });
    expect(app.personalSync.state()).toEqual({ status: 'off', syncedAt: null });
    await app.personalSync.turnOn();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.personalSync.state()).toEqual({ status: 'off', syncedAt: null });
    expect(calls.filter((c) => c.startsWith('personalSyncStore.'))).toEqual([]);
  });
});
