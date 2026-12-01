// The route leaves `/p/<id>` and comes back while the old session's close() still waits for its compile: two sessions
// of one project in one tab. Each test forces the order of a counterexample of the formal review
// (session-reopen-overlap, VERDICT-cx<n>) through the fakes: the old session's engine run is held open until the new
// session has opened (and, for cx3, saved).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, ProjectSession } from '../index';
import type { Account } from '../shared/ports/auth';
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
} from '../testing/index';
import { createApp } from './create-app';
import { AUTOSAVE_DEBOUNCE_MS } from './project-session';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const MAIN = '\\documentclass{article}\n\\begin{document}\n\\section{One}\n\\end{document}\n';

interface Tab {
  app: App;
  store: MemoryProjectStore;
  remote: MemoryRemoteStore;
  compiler: FakeCompiler;
  documents: MemoryProjectDocumentPort;
  /** Holds every engine run from now on until release(). */
  hold: () => void;
  /** The runs held so far, oldest first; each answers when released. */
  held: (() => void)[];
  /** Answers every held run and lets later runs through. */
  releaseAll: () => void;
}

/** One tab: one app, one compiler, one store. `linked`: signed in, the project gets a Drive file, then Drive is unreachable. */
function tab(linked: boolean): Tab {
  const store = new MemoryProjectStore();
  const compiler = new FakeCompiler();
  const documents = new MemoryProjectDocumentPort();
  const remote = new MemoryRemoteStore({ accountName: 'Ada Lovelace' });
  let n = 0;
  const app = createApp({
    ...inMemoryPorts(),
    compiler,
    store,
    documents,
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: linked ? new FakeAuth({ signedIn: true, account: ADA }) : new FakeAuth(),
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    newId: () => `p${++n}`,
    now: () => Date.now(),
  });
  const held: (() => void)[] = [];
  return {
    app,
    store,
    remote,
    compiler,
    documents,
    held,
    hold: () => {
      compiler.setHandler(async (req) => {
        await new Promise<void>((resolve) => held.push(resolve));
        return compiler.simulate(req);
      });
    },
    releaseAll: () => {
      compiler.setHandler(null);
      for (const release of held.splice(0)) release();
    },
  };
}

/** A project with a main file; linked to Drive (which then goes offline, so no Drive copy repairs the device's). */
async function project(t: Tab, linked: boolean): Promise<string> {
  const id = await t.app.createProject('X');
  const s = await t.app.openProject(id);
  s.setAutoCompile(false);
  s.document.createText('main.tex', MAIN);
  if (linked) await s.linkToRemote();
  await s.close();
  if (linked) t.remote.failWith('network');
  return id;
}

/** What the device holds for the project: its extra text files and the number of versions. */
async function onDevice(t: Tab, id: string): Promise<{ files: string[]; versions: number }> {
  const stored = await t.store.load(id);
  if (!stored) throw new Error('project gone');
  const doc = t.documents.decode(stored.state);
  try {
    const files = [...doc.listFiles()].filter(([path, e]) => e.kind === 'text' && path !== 'main.tex').map(([path]) => path).sort();
    return { files, versions: doc.listVersions().length };
  } finally {
    doc.destroy();
  }
}

/** Session 1 is open with a compile held in the engine. */
async function openCompiling(t: Tab, id: string): Promise<ProjectSession> {
  const s1 = await t.app.openProject(id);
  t.hold();
  s1.compileNow();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.held).toHaveLength(1);
  return s1;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each([
  ['device-only', false],
  ['linked, Drive unreachable', true],
] as const)('a project reopened in the same tab while its close() waits (%s)', (_name, linked) => {
  it(`FlushKept and CloseVersionKept (${linked ? 'cx11, cx12' : 'cx1, cx2'}): the last text typed before leaving and the close version stay on the device after the reopened session saves`, async () => {
    const t = tab(linked);
    const id = await project(t, linked);
    const s1 = await openCompiling(t, id);
    const versionsBefore = s1.document.listVersions().length;
    // Typed just before leaving: the autosave timer is still armed.
    s1.document.createText('e1.tex', 'E1');
    const closing = s1.close();
    const s2 = await t.app.openProject(id);
    // The route compiles once on open; that run waits behind the held one.
    s2.compileNow();
    // Session 1's run ends; close() flushes.
    t.held[0]?.();
    await closing;
    s2.document.createText('e2.tex', 'E2');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    await s2.flush();
    expect(await onDevice(t, id)).toEqual({ files: ['e1.tex', 'e2.tex'], versions: versionsBefore + 1 });
    t.releaseAll();
    await s2.close();
  });

  it(`ReopenSaveKept (${linked ? 'cx13' : 'cx3'}): what the reopened session saved stays on the device after the closing session flushes`, async () => {
    const t = tab(linked);
    const id = await project(t, linked);
    const s1 = await openCompiling(t, id);
    const versionsBefore = s1.document.listVersions().length;
    s1.document.createText('e1.tex', 'E1');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex']);
    const closing = s1.close();
    const s2 = await t.app.openProject(id);
    // The route compiles once on open; that run waits behind the held one, so it saves nothing.
    s2.compileNow();
    s2.document.createText('e2.tex', 'E2');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex', 'e2.tex']);
    expect(s2.getSaveState()).toEqual({ status: 'saved' });
    // Session 1's run ends; close() flushes.
    t.held[0]?.();
    await closing;
    // Session 2 is clean: nothing it does later would bring E2 back before a reload.
    expect(await onDevice(t, id)).toEqual({ files: ['e1.tex', 'e2.tex'], versions: versionsBefore + 1 });
    t.releaseAll();
    await s2.close();
  });
});
