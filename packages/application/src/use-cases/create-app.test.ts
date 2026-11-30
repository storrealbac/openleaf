import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ports } from '../index';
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
  FakeReferenceSource,
} from '../testing/index';
import { blankMainTex, createApp } from './create-app';
import { encodeProjectFile } from './project-file';
import { contentFingerprint } from './sync';

function setup() {
  let n = 0;
  let clock = 100;
  const compiler = new FakeCompiler();
  const remote = new MemoryRemoteStore();
  const ports: Ports = {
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
