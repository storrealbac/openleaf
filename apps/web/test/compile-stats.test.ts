import type { Ports, ProjectSession } from '@core/application';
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
} from '@core/application/testing';
import { createApp } from '@core/application';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monitorCompiler } from '../app/composition/instrumented';
import { CompileStatsCounter, type CompileStats } from '../app/features/workspace/model';

const MAIN = '\\documentclass{article}\n\\begin{document}\n\\section{One}\n\\end{document}\n';

async function tab() {
  const inner = new FakeCompiler();
  const { compiler, monitor } = monitorCompiler(inner);
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth(),
    remote: new MemoryRemoteStore(),
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    newId: () => `p${++n}`,
    now: () => Date.now(),
  };
  const app = createApp(ports);
  const id = await app.createProject('Paper');
  const first = await app.openProject(id);
  first.setAutoCompile(false);
  first.document.createText('main.tex', MAIN);
  await first.close();
  const held: (() => void)[] = [];
  inner.setHandler(async (req) => {
    await new Promise<void>((resolve) => held.push(resolve));
    return inner.simulate(req);
  });
  return {
    app,
    id,
    monitor,
    inner,
    held,
    releaseAll: () => {
      inner.setHandler(null);
      for (const release of held.splice(0)) release();
    },
  };
}

async function leaveDuringCompile(t: Awaited<ReturnType<typeof tab>>): Promise<{ closing: Promise<void>; since: number }> {
  const s1 = await t.app.openProject(t.id);
  s1.compileNow();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.held).toHaveLength(1);
  const closing = s1.close();
  return { closing, since: t.inner.runs.length };
}

async function finish(t: Awaited<ReturnType<typeof tab>>, s2: ProjectSession, shown: CompileStats[], closing: Promise<void>) {
  t.held[0]?.();
  await closing;
  t.releaseAll();
  await vi.advanceTimersByTimeAsync(0);
  expect(s2.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
  expect(shown).toHaveLength(1);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the compile stats of a project reopened while the old session closes', () => {
  it('NoOldRunToNew (cx4): a run of the closing session that ends after the new Workspace subscribed is not counted', async () => {
    const t = await tab();
    const { closing, since } = await leaveDuringCompile(t);
    const s2 = await t.app.openProject(t.id);
    const shown: CompileStats[] = [];
    const off = new CompileStatsCounter((s) => shown.push(s)).watch(s2, t.monitor, since);
    s2.compileNow();
    await vi.advanceTimersByTimeAsync(0);
    await finish(t, s2, shown, closing);
    expect(shown[0]).toEqual({ runs: t.inner.runs.length - since, treeFetches: 1 });
    off();
    await s2.close();
  });

  it("NewStatsOwnRuns (cx5): the stats of the reopened project's first compile count only its own runs", async () => {
    const t = await tab();
    const { closing, since } = await leaveDuringCompile(t);
    const s2 = await t.app.openProject(t.id);
    s2.compileNow();
    await vi.advanceTimersByTimeAsync(0);
    const shown: CompileStats[] = [];
    const off = new CompileStatsCounter((s) => shown.push(s)).watch(s2, t.monitor, since);
    await finish(t, s2, shown, closing);
    expect(shown[0]).toEqual({ runs: t.inner.runs.length - since, treeFetches: 1 });
    off();
    await s2.close();
  });
});

describe('the monitored compiler', () => {
  it('leaving a project ends its run on the engine behind the monitor (compile loop, VERDICT-cx4)', async () => {
    const t = await tab();
    const { closing } = await leaveDuringCompile(t);
    await closing;
    await vi.advanceTimersByTimeAsync(0);
    expect(t.inner.inFlight).toBe(0);
  });
});

describe('a stopped compile', () => {
  it('is not counted: the stats stay those of the last finished compile, and the next one counts its own runs only', async () => {
    const t = await tab();
    const s = await t.app.openProject(t.id);
    const shown: CompileStats[] = [];
    const off = new CompileStatsCounter((stats) => shown.push(stats)).watch(s, t.monitor);
    s.compileNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.held).toHaveLength(1);
    s.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getCompileState().status).toBe('stopped');
    expect(shown).toEqual([]);

    t.releaseAll();
    s.compileNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual([{ runs: t.inner.runs.length - 1, treeFetches: 1 }]);
    off();
    await s.close();
  });
});
