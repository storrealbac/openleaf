// The history view's model (app/features/history): what it reads, and how it
// groups, pages and names versions. The screen itself is tested end to end
// (tests/e2e/60 to 67).
import type { Ports, ProjectHistory, ProjectSession } from '@core/application';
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
import { HistoryBrowser, NOW_REFRESH_MS, PAGE_SIZE, cleanName } from '../app/features/history/browser';
import { groupByDay } from '../app/features/history/dates';

const tex = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);

async function openSession(): Promise<ProjectSession> {
  const auth = new FakeAuth({ signedIn: true, account: { email: 'ada@example.test', name: 'Ada Lovelace' } });
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler({ delayMs: 1 }),
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth,
    remote: new MemoryRemoteStore({ auth }),
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    newId: () => `p${++n}`,
    now: () => NOW,
  };
  const app = createApp(ports);
  const session = await app.openProject(await app.createProject('Paper'));
  session.setAutoCompile(false);
  return session;
}

/** `count` versions, one minute apart, each with its own text of main.tex and a notes file. */
function record(session: ProjectSession, count: number): void {
  for (let i = 0; i < count; i++) {
    session.document.createText('main.tex', tex(`Version ${i}.`));
    session.document.createText('notes.tex', `Notes ${i % 7}.\n`);
    session.document.createVersion(NOW - (count - i) * 60_000, i % 10 === 0 ? `Milestone ${i}` : undefined, i % 2 === 0 ? 'Ada Lovelace' : 'Bob Babbage');
  }
}

/** The session's history, with every call counted. */
function counting(history: ProjectHistory) {
  const calls = { list: 0, read: 0, changes: 0 };
  const wrapped: ProjectHistory = {
    list: () => {
      calls.list++;
      return history.list();
    },
    onChange: (l) => history.onChange(l),
    read: (id) => {
      calls.read++;
      return history.read(id);
    },
    changes: (from, to) => {
      calls.changes++;
      return history.changes(from, to);
    },
    create: (label) => history.create(label),
    label: (id, label) => history.label(id, label),
    restore: (id) => history.restore(id),
    restoreFile: (id, path) => history.restoreFile(id, path),
  };
  return { calls, history: wrapped };
}

describe('the history view with 500 versions (Review Focus 3)', () => {
  let session: ProjectSession;
  beforeEach(async () => {
    session = await openSession();
    record(session, 500);
  });
  afterEach(async () => {
    vi.useRealTimers();
    await session.close();
  });

  it('opens without reading any version: the list, its days and its first page come from list() alone', () => {
    const decodes = vi.spyOn(session.document, 'readVersion');
    const { calls, history } = counting(session.history);
    const browser = new HistoryBrowser(history, session.document);
    browser.subscribe(() => {}); // as the view does
    const versions = history.list();
    expect(versions).toHaveLength(500);
    const page = versions.slice(0, PAGE_SIZE);
    expect(groupByDay(page, NOW, 'en', 'UTC').flatMap((g) => g.versions)).toHaveLength(PAGE_SIZE);
    expect(browser.getState().selected).toBeNull();
    expect(calls).toMatchObject({ read: 0, changes: 0 });
    expect(decodes).not.toHaveBeenCalled();
    browser.dispose();
  });

  it('selecting one version reads it and the version before it, and nothing else', () => {
    const decodes = vi.spyOn(session.document, 'readVersion');
    const { calls, history } = counting(session.history);
    const browser = new HistoryBrowser(history, session.document);
    browser.subscribe(() => {}); // as the view does
    const versions = history.list();
    const picked = versions[200];
    const before = versions[201];
    if (!picked || !before) throw new Error('no versions');

    browser.select({ kind: 'version', id: picked.id });
    expect(calls).toMatchObject({ read: 2, changes: 1 });
    // changes() reads the same two versions inside the session (it takes ids, not contents).
    expect(new Set(decodes.mock.calls.map(([id]) => id))).toEqual(new Set([picked.id, before.id]));
    const state = browser.getState();
    expect(state.from).toEqual({ kind: 'version', id: before.id });
    expect(state.to).toEqual({ kind: 'version', id: picked.id });
    expect(state.changes?.map((c) => c.path)).toContain('main.tex');
    expect(state.file?.before).toMatchObject({ kind: 'text', text: tex('Version 298.') });
    expect(state.file?.after).toMatchObject({ kind: 'text', text: tex('Version 299.') });

    // Another file of the same pair, and the same version again: nothing more is read.
    const other = state.changes?.find((c) => c.path === 'notes.tex');
    if (other) browser.selectFile(`${other.kind}:${other.path}`);
    browser.select({ kind: 'version', id: picked.id });
    expect(calls).toMatchObject({ read: 2, changes: 1 });

    // The next one down: the version it shares with the last pair is cached.
    browser.select({ kind: 'version', id: before.id });
    expect(calls).toMatchObject({ read: 3, changes: 2 });
    browser.dispose();
  });

  it('compares with the project now on request, and again after the document changes', () => {
    vi.useFakeTimers();
    const { calls, history } = counting(session.history);
    const browser = new HistoryBrowser(history, session.document);
    browser.subscribe(() => {}); // as the view does
    const picked = history.list()[3];
    if (!picked) throw new Error('no versions');
    browser.select({ kind: 'version', id: picked.id });
    browser.compareWith({ kind: 'now' });
    expect(browser.getState().from).toEqual({ kind: 'version', id: picked.id });
    expect(browser.getState().to).toEqual({ kind: 'now' });
    expect(browser.getState().file?.after).toMatchObject({ text: tex('Version 499.') });
    const asked = calls.changes;

    // A collaborator types: the comparison with now follows, once, after a short pause.
    session.document.createText('main.tex', tex('Typed meanwhile.'));
    session.document.createText('main.tex', tex('Typed meanwhile, and more.'));
    expect(calls.changes).toBe(asked);
    vi.advanceTimersByTime(NOW_REFRESH_MS);
    expect(calls.changes).toBe(asked + 1);
    expect(browser.getState().file?.after).toMatchObject({ text: tex('Typed meanwhile, and more.') });
    browser.dispose();
  });

  it('keeps a comparison between two versions fixed while the document changes', () => {
    vi.useFakeTimers();
    const { calls, history } = counting(session.history);
    const browser = new HistoryBrowser(history, session.document);
    browser.subscribe(() => {}); // as the view does
    const picked = history.list()[0];
    if (!picked) throw new Error('no versions');
    browser.select({ kind: 'version', id: picked.id });
    const asked = { ...calls };
    session.document.createText('main.tex', tex('Typed meanwhile.'));
    vi.advanceTimersByTime(NOW_REFRESH_MS * 2);
    expect(calls).toMatchObject({ read: asked.read, changes: asked.changes });
    browser.dispose();
  });
});

describe('the history view on a small project', () => {
  let session: ProjectSession;
  beforeEach(async () => {
    session = await openSession();
  });
  afterEach(async () => {
    await session.close();
  });

  it('compares the oldest version with the empty project, and the project now with the newest version', () => {
    session.document.createText('main.tex', tex('First.'));
    const first = session.history.create('First');
    session.document.createText('main.tex', tex('Second.'));
    const browser = new HistoryBrowser(session.history, session.document);
    browser.select({ kind: 'version', id: first.id });
    expect(browser.getState().from).toEqual({ kind: 'start' });
    expect(browser.getState().changes?.every((c) => c.kind === 'added')).toBe(true);
    browser.select({ kind: 'now' });
    expect(browser.getState().from).toEqual({ kind: 'version', id: first.id });
    expect(browser.getState().to).toEqual({ kind: 'now' });
    expect(browser.getState().file?.after).toMatchObject({ text: tex('Second.') });
    browser.dispose();
  });

  it('orders the two sides by age whichever one is selected', () => {
    session.document.createText('main.tex', tex('One.'));
    const one = session.history.create('One');
    session.document.createText('main.tex', tex('Two.'));
    session.history.create('Two');
    session.document.createText('main.tex', tex('Three.'));
    const three = session.history.create('Three');
    const browser = new HistoryBrowser(session.history, session.document);
    browser.select({ kind: 'version', id: one.id });
    browser.compareWith({ kind: 'version', id: three.id });
    expect(browser.getState().from).toEqual({ kind: 'version', id: one.id });
    expect(browser.getState().to).toEqual({ kind: 'version', id: three.id });
    expect(browser.getState().file).toMatchObject({ before: { text: tex('One.') }, after: { text: tex('Three.') } });
    browser.dispose();
  });

  it('says what a restore did, and the state before it is the newest version', () => {
    session.document.createText('main.tex', tex('Old.'));
    const old = session.history.create('Old');
    session.document.createText('main.tex', tex('New.'));
    const browser = new HistoryBrowser(session.history, session.document);
    browser.select({ kind: 'version', id: old.id });
    browser.restore(old.id);
    expect(browser.getState().result).toEqual({ kind: 'restored', version: old.id, skipped: [] });
    expect(session.document.readText('main.tex')).toBe(tex('Old.'));
    expect(session.history.list()[0]?.label).toBe('Before restore');
    browser.dispose();
  });
});

describe('days and names', () => {
  it('groups by day in the time zone, with today and yesterday as words', () => {
    const v = (id: string, at: number) => ({ id, at, label: null, author: null });
    const groups = groupByDay([v('a', NOW - 60_000), v('b', NOW - DAY), v('c', NOW - 3 * DAY), v('d', NOW - 3 * DAY - 60_000)], NOW, 'en', 'UTC');
    expect(groups.map((g) => g.heading.kind)).toEqual(['today', 'yesterday', 'date']);
    expect(groups[2]).toMatchObject({ day: '2026-11-26', heading: { text: 'Thursday, November 26, 2026' } });
    expect(groups[2]?.versions.map((x) => x.id)).toEqual(['c', 'd']);
    expect(groupByDay([v('a', NOW - 3 * DAY)], NOW, 'de', 'UTC')[0]?.heading).toEqual({ kind: 'date', text: 'Donnerstag, 26. November 2026' });
  });

  it('trims a name, cuts it to the limit, and takes an empty one as no name', () => {
    expect(cleanName('  Draft for Ada  ', 100)).toBe('Draft for Ada');
    expect(cleanName('   ', 100)).toBeNull();
    expect(cleanName('', 100)).toBeNull();
    expect(cleanName('😀'.repeat(5), 3)).toBe('😀😀😀');
  });
});
