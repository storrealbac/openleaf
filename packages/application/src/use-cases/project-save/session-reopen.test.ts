import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, ProjectSession } from '../../index';
import type { Account } from '../../shared/ports/auth';
import type { StoredProject } from '../../shared/ports/project-store';
import type { RemoteProjectMeta } from '../../shared/ports/remote-store';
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
} from '../../testing/index';
import { createApp } from '../create-app';
import { AUTOSAVE_DEBOUNCE_MS } from '../../features/project-save/api';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const MAIN = '\\documentclass{article}\n\\begin{document}\n\\section{One}\n\\end{document}\n';

class HeldRemote extends MemoryRemoteStore {
  private armed = false;
  private gate: Promise<void> = Promise.resolve();
  release: () => void = () => {};
  applied: Promise<void> = Promise.resolve();
  private onApplied: () => void = () => {};

  holdNextUpdate(): void {
    this.armed = true;
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
    this.applied = new Promise<void>((resolve) => {
      this.onApplied = resolve;
    });
  }

  override async update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }> {
    const held = this.armed;
    this.armed = false;
    const answer = await super.update(remoteId, bytes, expectedRevision);
    if (!held) return answer;
    this.onApplied();
    await this.gate;
    return answer;
  }
}

class HeldStore extends MemoryProjectStore {
  private armed = false;
  private gate: Promise<void> = Promise.resolve();
  release: () => void = () => {};
  loading: Promise<void> = Promise.resolve();
  private onLoading: () => void = () => {};

  holdNextLoad(): void {
    this.armed = true;
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
    this.loading = new Promise<void>((resolve) => {
      this.onLoading = resolve;
    });
  }

  override async load(id: string): Promise<StoredProject | null> {
    const held = this.armed;
    this.armed = false;
    const record = super.load(id);
    if (held) {
      this.onLoading();
      await this.gate;
    }
    return record;
  }
}

interface Tab {
  app: App;
  store: HeldStore;
  remote: HeldRemote;
  compiler: FakeCompiler;
  documents: MemoryProjectDocumentPort;
  hold: () => void;
  held: (() => void)[];
  releaseAll: () => void;
}

function tab(linked: boolean): Tab {
  const store = new HeldStore();
  const compiler = new FakeCompiler();
  const documents = new MemoryProjectDocumentPort();
  const remote = new HeldRemote({ accountName: 'Ada Lovelace' });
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
    s1.document.createText('e1.tex', 'E1');
    const closing = s1.close();
    const s2 = await t.app.openProject(id);
    s2.compileNow();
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
    s2.compileNow();
    s2.document.createText('e2.tex', 'E2');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex', 'e2.tex']);
    expect(s2.getSaveState()).toEqual({ status: 'saved' });
    t.held[0]?.();
    await closing;
    expect(await onDevice(t, id)).toEqual({ files: ['e1.tex', 'e2.tex'], versions: versionsBefore + 1 });
    t.releaseAll();
    await s2.close();
  });
});

describe('the last run of a closed session beside the session that reopened the project (cx8, cx10)', () => {
  async function leftWithEdit(t: Tab): Promise<{ id: string; remoteId: string }> {
    const id = await project(t, true);
    t.remote.failWith(null);
    const remoteId = (await t.store.load(id))?.remote?.remoteId ?? '';
    const s1 = await t.app.openProject(id);
    s1.setAutoCompile(false);
    await s1.syncNow();
    s1.document.createText('e1.tex', 'E1');
    t.remote.holdNextUpdate();
    await s1.close();
    await t.remote.applied;
    return { id, remoteId };
  }

  async function reopenedUploads(t: Tab, id: string, remoteId: string): Promise<ProjectSession> {
    const s2 = await t.app.openProject(id);
    s2.setAutoCompile(false);
    s2.document.createText('e2.tex', 'E2');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    await s2.syncNow();
    expect(s2.getSyncState().status).toBe('synced');
    expect((await t.store.load(id))?.remote?.revision).toBe(t.remote.file(remoteId)?.meta.revision);
    return s2;
  }

  it("NoOlderLinkByFinalRun: the last run's answer, after the reopened session uploaded, does not store the older revision", async () => {
    const t = tab(true);
    const { id, remoteId } = await leftWithEdit(t);
    const s2 = await reopenedUploads(t, id, remoteId);
    t.remote.release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await t.store.load(id))?.remote?.revision).toBe(t.remote.file(remoteId)?.meta.revision);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex', 'e2.tex']);
    await s2.close();
  });

  it("NoOlderLinkByFinalRun: the last run's read of the record, answered after the reopened session uploaded, does not store the older revision", async () => {
    const t = tab(true);
    const { id, remoteId } = await leftWithEdit(t);
    t.store.holdNextLoad();
    t.remote.release();
    await t.store.loading;
    const s2 = await reopenedUploads(t, id, remoteId);
    t.store.release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await t.store.load(id))?.remote?.revision).toBe(t.remote.file(remoteId)?.meta.revision);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex', 'e2.tex']);
    await s2.close();
  });

  it("EditKept: the last run's write, waiting for its read as the reopened session leaves, is merged into what that one stored", async () => {
    const t = tab(true);
    const { id, remoteId } = await leftWithEdit(t);
    t.store.holdNextRead();
    t.remote.release();
    await t.store.reading;
    t.remote.failWith('network');
    const s2 = await t.app.openProject(id);
    s2.setAutoCompile(false);
    s2.document.createText('e2.tex', 'E2');
    const closing = s2.close();
    await vi.advanceTimersByTimeAsync(0);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex', 'e2.tex']);
    t.store.releaseRead();
    await closing;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await onDevice(t, id)).files).toEqual(['e1.tex', 'e2.tex']);
    expect((await t.store.load(id))?.remote?.revision).toBe(t.remote.file(remoteId)?.meta.revision);
  });

  it('the last run alone stores the revision it uploaded', async () => {
    const t = tab(true);
    const { id, remoteId } = await leftWithEdit(t);
    t.remote.release();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect((await t.store.load(id))?.remote?.revision).toBe(t.remote.file(remoteId)?.meta.revision);
  });
});
