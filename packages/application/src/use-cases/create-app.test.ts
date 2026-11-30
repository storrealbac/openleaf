import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ports } from '../index';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRemoteStore,
} from '../testing/index';
import { blankMainTex, createApp } from './create-app';

function setup() {
  let n = 0;
  let clock = 100;
  const compiler = new FakeCompiler();
  const ports: Ports = {
    compiler,
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth(),
    remote: new MemoryRemoteStore(),
    newId: () => `id${++n}`,
    now: () => (clock += 10),
  };
  return { ports, compiler, app: createApp(ports) };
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
