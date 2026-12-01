// A compile that never ends (a TeX run that loops: `\def\a{\a}\a`) must not keep a project from
// closing: the last edits are saved, the close version recorded and the last Drive run made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, Ports, ProjectSession } from '../index';
import type { CompilerPort, ToolResult } from '../features/compile/compiler-port';
import type { ProjectDocument } from '../shared/ports/project-document';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  inMemoryPorts,
  type MemoryProjectDocument,
} from '../testing/index';
import { createApp } from './create-app';
import { decodeProjectFile } from '../shared/project-storage/project-file';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const doc = (title: string) => `\\documentclass{article}\n\\begin{document}\n\\section{${title}}\n\\end{document}\n`;
const LOOP = '\\documentclass{article}\n\\begin{document}\n\\def\\a{\\a}\\a\n\\end{document}\n';

/**
 * One engine for the page, as the browser adapter has it (libs/compiler-busytex/src/index.ts, run()):
 * runs are chained, so a run waits until every run before it has settled (an aborted one settles at once).
 */
class OneEngine implements CompilerPort {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(readonly inner: FakeCompiler) {}
  warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void> {
    return this.inner.warmUp(onProgress);
  }
  run(...args: Parameters<CompilerPort['run']>): Promise<ToolResult> {
    const result = this.chain.then(() => this.inner.run(...args));
    this.chain = result.catch(() => {});
    return result;
  }
  dispose(): void {
    this.inner.dispose();
  }
}

interface Device {
  ports: Ports;
  app: App;
  store: MemoryProjectStore;
  remote: MemoryRemoteStore;
  compiler: FakeCompiler;
}

function device(): Device {
  const compiler = new FakeCompiler({ delayMs: 100 });
  const store = new MemoryProjectStore();
  const remote = new MemoryRemoteStore();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new OneEngine(compiler),
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth({ signedIn: true }),
    remote,
    newId: () => `p${++n}`,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    now: () => Date.now(),
  };
  return { ports, app: createApp(ports), store, remote, compiler };
}

/** A project linked to Drive, open, with auto-compile off (each test compiles when it says). */
async function openLinked(d: Device, name: string): Promise<{ session: ProjectSession; editor: MemoryProjectDocument; remoteId: string }> {
  const before = new Set(d.remote.files().map((f) => f.meta.remoteId));
  const session = await d.app.openProject(await d.app.createProject(name));
  session.setAutoCompile(false);
  await session.linkToRemote();
  const remoteId = d.remote.files().find((f) => !before.has(f.meta.remoteId))?.meta.remoteId ?? '';
  return { session, editor: session.document as MemoryProjectDocument, remoteId };
}

async function storedDoc(d: Device, id: string): Promise<ProjectDocument> {
  const stored = await d.store.load(id);
  if (!stored) throw new Error('not stored');
  return d.ports.documents.decode(stored.state);
}

async function remoteDoc(d: Device, remoteId: string): Promise<ProjectDocument> {
  const f = d.remote.file(remoteId);
  if (!f) throw new Error('no remote file');
  return d.ports.documents.decode((await decodeProjectFile(d.ports, f.bytes)).state);
}

/** Starts close() without awaiting it, as the route's cleanup does; tells whether it ended. */
function closeLater(session: ProjectSession): () => boolean {
  let closed = false;
  void session.close().then(() => {
    closed = true;
  });
  return () => closed;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a compile that never ends', () => {
  it('does not keep its own project from closing: the last edit is saved, with its version, and reaches Drive', async () => {
    const d = device();
    const a = await openLinked(d, 'Loops');
    a.editor.setText('main.tex', LOOP);
    a.session.compileNow();
    await tick(10);
    expect(d.compiler.inFlight).toBe(1);
    const versions = a.session.document.listVersions().length;

    a.editor.setText('main.tex', `${LOOP}% last words\n`);
    const closed = closeLater(a.session);
    await tick(60_000);

    expect(closed()).toBe(true);
    const stored = await storedDoc(d, a.session.id);
    expect(stored.readText('main.tex')).toContain('% last words');
    expect(stored.listVersions().length).toBeGreaterThan(versions);
    expect((await remoteDoc(d, a.remoteId)).readText('main.tex')).toContain('% last words');
  });

  it("does not keep the next project from closing while that project's compile waits behind it on the engine", async () => {
    const d = device();
    const a = await openLinked(d, 'Loops');
    a.editor.setText('main.tex', LOOP);
    a.session.compileNow();
    await tick(10);

    // A stays open here (closing it would end its run and free the engine).
    const b = await openLinked(d, 'Fine');
    b.session.compileNow();
    await tick(10);
    // B's first run waits behind A's, which never ends.
    expect(d.compiler.runs).toHaveLength(1);
    b.editor.setText('main.tex', doc('Edited in B'));
    const closed = closeLater(b.session);
    await tick(60_000);

    expect(closed()).toBe(true);
    expect((await storedDoc(d, b.session.id)).readText('main.tex')).toBe(doc('Edited in B'));
    expect((await remoteDoc(d, b.remoteId)).readText('main.tex')).toBe(doc('Edited in B'));
  });

  it('ends when its project is left, so the next project compiles, its last edit too', async () => {
    const d = device();
    const a = await openLinked(d, 'Loops');
    a.editor.setText('main.tex', LOOP);
    a.session.compileNow();
    // Long enough for the run to be inside its loop.
    await tick(1_000);
    expect(d.compiler.inFlight).toBe(1);
    closeLater(a.session);

    const b = await openLinked(d, 'Fine');
    b.editor.setText('main.tex', doc('First'));
    b.session.setAutoCompile(true);
    b.session.compileNow();
    await tick(10);
    b.editor.setText('main.tex', doc('Last edit'));
    await tick(60_000);

    const state = b.session.getCompileState();
    expect(state).toMatchObject({ status: 'done', outcome: 'ok' });
    expect(new TextDecoder().decode(state.status === 'done' ? (state.pdf ?? undefined) : undefined)).toContain('(Last edit) Tj');
    expect(d.compiler.inFlight).toBe(0);
  });
});

describe('the engine and the project left (EngineOneCompile, cx1)', () => {
  it("is free for the next project's compile at once, also from a run that would still end", async () => {
    const d = device();
    const a = await openLinked(d, 'Left');
    a.editor.setText('main.tex', doc('Left'));
    a.session.compileNow();
    // Inside A's first pass (each run takes 100 ms); a second one was to follow.
    await tick(50);
    expect(d.compiler.inFlight).toBe(1);
    closeLater(a.session);

    const b = await openLinked(d, 'Next');
    b.editor.setText('main.tex', doc('Next'));
    b.session.compileNow();
    await tick(10);
    // A's run is off the engine and B's is on it: two runs, one in flight, long before A's would have ended.
    expect(d.compiler.runs).toHaveLength(2);
    expect(d.compiler.inFlight).toBe(1);
    expect(new TextDecoder().decode(d.compiler.runs[1]?.files.get('main.tex'))).toBe(doc('Next'));
    await tick(60_000);
    // Nothing of A's compile came back: every later run is B's.
    expect(d.compiler.runs.slice(1).every((r) => new TextDecoder().decode(r.files.get('main.tex')) === doc('Next'))).toBe(true);
    expect(b.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
  });

  it('a project left while the engine loads runs nothing on it; the load serves the next project', async () => {
    const d = device();
    let loaded: () => void = () => {};
    const loading = new Promise<void>((resolve) => (loaded = resolve));
    vi.spyOn(d.compiler, 'warmUp').mockImplementation(() => loading);
    const a = await openLinked(d, 'Left');
    a.editor.setText('main.tex', doc('Left'));
    a.session.compileNow();
    await tick(10);
    closeLater(a.session);
    const b = await openLinked(d, 'Next');
    b.editor.setText('main.tex', doc('Next'));
    b.session.compileNow();
    await tick(10);
    expect(d.compiler.runs).toHaveLength(0);
    loaded();
    await tick(60_000);
    expect(d.compiler.runs.every((r) => new TextDecoder().decode(r.files.get('main.tex')) === doc('Next'))).toBe(true);
    expect(b.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
  });
});
