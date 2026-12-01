// ProjectSession.history (M4a) on one device, and on two devices that meet
// only through Drive. The room cases are in collab-session.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ports, ProjectSession } from '../index';
import { ReadOnlyProjectError } from '../index';
import type { Account } from '../shared/ports/auth';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  type MemoryProjectDocument,
  FakeReferenceSource,
} from '../testing/index';
import { createApp } from './create-app';
import { BEFORE_RESTORE_LABEL } from '../features/history/history';
import { AUTO_VERSION_MS, AUTOSAVE_DEBOUNCE_MS, COMPILE_DEBOUNCE_MS } from './project-session';
import { UPLOAD_DEBOUNCE_MS } from '../features/drive-sync/sync';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const tex = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const bytes = (seed: number) => Uint8Array.from({ length: 64 }, (_, i) => (i * seed + 3) % 256);

interface Device {
  ports: Ports;
  store: MemoryProjectStore;
  compiler: FakeCompiler;
  auth: FakeAuth;
  app: ReturnType<typeof createApp>;
}

function device(remote: MemoryRemoteStore, account: Account | null = { email: 'ada@example.test', name: 'Ada Lovelace' }): Device {
  const store = new MemoryProjectStore();
  const compiler = new FakeCompiler({ delayMs: 10 });
  const auth = account ? new FakeAuth({ signedIn: true, account }) : new FakeAuth();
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
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    newId: () => `p${++n}`,
    now: () => Date.now(),
  };
  return { ports, store, compiler, auth, app: createApp(ports) };
}

async function open(d: Device): Promise<ProjectSession> {
  const session = await d.app.openProject(await d.app.createProject('Paper'));
  session.setAutoCompile(false);
  editor(session).setText('main.tex', tex('Start.'));
  return session;
}

const editor = (s: ProjectSession) => s.document as MemoryProjectDocument;

/** Every hash the document's files name is one the session holds. */
function holdsEveryHash(s: ProjectSession): void {
  for (const [path, entry] of s.document.listFiles()) if (entry.kind === 'binary') expect(() => s.readBinary(path), path).not.toThrow();
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('history: list, read, changes (step 2)', () => {
  it('lists versions newest first, each with the account name as author, automatic ones included', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    const v1 = s.history.create('first');
    editor(s).setText('main.tex', tex('Second.'));
    await tick(AUTO_VERSION_MS);
    const auto = s.document.listVersions().at(-1);
    expect(auto?.label).toBeNull();
    editor(s).setText('main.tex', tex('Third.'));
    const v3 = s.createVersion('third');
    expect(s.history.list()).toEqual([v3, auto, v1]);
    expect(s.history.list().map((v) => v.author)).toEqual(['Ada Lovelace', 'Ada Lovelace', 'Ada Lovelace']);
    await s.close();
  });

  it("uses the account's email without a name, and no author when signed out", async () => {
    const remote = new MemoryRemoteStore();
    const s = await open(device(remote, { email: 'bob@example.test', name: null }));
    expect(s.history.create('by email').author).toBe('bob@example.test');
    await s.close();
    const out = await open(device(remote, null));
    expect(out.history.create('signed out').author).toBeNull();
    await out.close();
  });

  it('lists 500 versions without reading the content of any, and reads one only when asked', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    for (let i = 0; i < 500; i++) {
      editor(s).setText('main.tex', tex(`Edit ${i}.`));
      s.document.createVersion(1000 + i, i % 50 === 0 ? `named ${i}` : undefined, 'Ada');
    }
    let reads = 0;
    const read = s.document.readVersion.bind(s.document);
    s.document.readVersion = (id) => {
      reads++;
      return read(id);
    };
    const list = s.history.list();
    expect(list).toHaveLength(500);
    expect(list[0]?.at).toBe(1499);
    expect(list.at(-1)?.at).toBe(1000);
    // The same list object while nothing changed, so a view can keep it.
    expect(s.history.list()).toBe(list);
    expect(reads).toBe(0);
    const content = s.history.read(list[10]?.id ?? '');
    expect(reads).toBe(1);
    expect(content.files.get('main.tex')).toMatchObject({ kind: 'text', text: tex('Edit 489.') });
    await s.close();
  });

  it('changes: between any two versions, in either order, and against the project now', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    editor(s).createText('intro.tex', 'Intro.');
    editor(s).createText('gone.tex', 'Gone.');
    await s.addBinary('fig.png', bytes(3));
    const v1 = s.history.create('one');
    editor(s).rename('intro.tex', 'chapters/intro.tex');
    editor(s).setText('chapters/intro.tex', 'Intro, longer.');
    editor(s).remove('gone.tex');
    editor(s).createText('new.tex', 'New.');
    await s.addBinary('fig.png', bytes(5));
    const v2 = s.history.create('two');
    const forward = [
      { kind: 'renamed', from: 'intro.tex', path: 'chapters/intro.tex', binary: false, changed: true },
      { kind: 'changed', path: 'fig.png', binary: true },
      { kind: 'removed', path: 'gone.tex', binary: false },
      { kind: 'added', path: 'new.tex', binary: false },
    ];
    expect(s.history.changes(v1.id, v2.id)).toEqual(forward);
    expect(s.history.changes(v2.id, v1.id)).toEqual([
      { kind: 'changed', path: 'fig.png', binary: true },
      { kind: 'added', path: 'gone.tex', binary: false },
      { kind: 'renamed', from: 'chapters/intro.tex', path: 'intro.tex', binary: false, changed: true },
      { kind: 'removed', path: 'new.tex', binary: false },
    ]);
    // `to` null: the project now. Nothing changed since v2, then one edit.
    expect(s.history.changes(v2.id, null)).toEqual([]);
    editor(s).setText('main.tex', tex('Now.'));
    expect(s.history.changes(v2.id, null)).toEqual([{ kind: 'changed', path: 'main.tex', binary: false }]);
    expect(s.history.changes(v1.id, null)).toEqual([...forward.slice(0, 3), { kind: 'changed', path: 'main.tex', binary: false }, forward[3]]);
    // `from` null: the empty state before anything.
    expect(s.history.changes(null, v1.id)).toEqual([
      { kind: 'added', path: 'fig.png', binary: true },
      { kind: 'added', path: 'gone.tex', binary: false },
      { kind: 'added', path: 'intro.tex', binary: false },
      { kind: 'added', path: 'main.tex', binary: false },
    ]);
    expect(() => s.history.changes('no-such-version', null)).toThrow();
    await s.close();
  });

  it('onChange fires for a version made here, by the automatic timer and by a label, and for nothing else', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    let calls = 0;
    const off = s.history.onChange(() => calls++);
    s.history.create('named');
    expect(calls).toBe(1);
    editor(s).setText('main.tex', tex('Typing does not fire it.'));
    expect(calls).toBe(1);
    await tick(AUTO_VERSION_MS);
    expect(calls).toBe(2);
    const id = s.history.list()[0]?.id ?? '';
    s.history.label(id, 'renamed');
    expect(calls).toBe(3);
    // A createVersion that returns the last version changes nothing.
    s.createVersion();
    expect(calls).toBe(3);
    off();
    s.history.create('after off');
    expect(calls).toBe(3);
    await s.close();
  });

  it('onChange fires when a version or a label arrives through a merge from Drive, and leaves no listener after close', async () => {
    const remote = new MemoryRemoteStore();
    const a = device(remote);
    const sa = await open(a);
    await sa.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    const b = device(remote, { email: 'bob@example.test', name: 'Bob' });
    const sb = await b.app.openProject(await b.app.openRemoteProject(remoteId));
    sb.setAutoCompile(false);
    await tick(0);

    let calls = 0;
    sa.history.onChange(() => calls++);
    const vb = sb.history.create('from Bob');
    await sb.syncNow();
    await sa.syncNow();
    expect(calls).toBe(1);
    expect(sa.history.list()[0]).toEqual(vb);
    expect(sa.history.list()[0]?.author).toBe('Bob');

    sb.history.label(vb.id, 'renamed by Bob');
    await sb.syncNow();
    await sa.syncNow();
    expect(calls).toBe(2);
    expect(sa.history.list()[0]?.label).toBe('renamed by Bob');

    // close() records a last automatic version; no listener hears it.
    editor(sa).setText('main.tex', tex('Closing.'));
    await sa.close();
    expect(calls).toBe(2);
    await sb.close();
  });
});

describe('history: create, label, restore, restoreFile (step 3)', () => {
  it('create and label: named, renamed, unnamed, saved like any change', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    const v = s.history.create('draft');
    expect(v).toEqual({ id: expect.any(String), at: Date.now(), label: 'draft', author: 'Ada Lovelace' });
    s.history.label(v.id, 'final');
    expect(s.history.list()[0]).toEqual({ ...v, label: 'final' });
    expect(s.getSaveState().status).toBe('unsaved');
    await tick(AUTOSAVE_DEBOUNCE_MS);
    const stored = await d.store.load(s.id);
    expect(d.ports.documents.decode(stored?.state ?? new Uint8Array()).listVersions()).toEqual([{ ...v, label: 'final' }]);
    s.history.label(v.id, null);
    expect(s.history.list()[0]?.label).toBeNull();
    expect(() => s.history.label('no-such-version', 'x')).toThrow();
    await s.close();
  });

  it('restore records the present first, then makes the project equal to the version, as one change', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    editor(s).createText('notes.tex', 'Notes.');
    const v1 = s.history.create('one');
    editor(s).setText('main.tex', tex('Rewritten.'));
    editor(s).remove('notes.tex');
    const events: unknown[] = [];
    s.document.onChange((e) => events.push(e));
    const result = s.history.restore(v1.id);
    expect(result).toEqual({ skipped: [] });
    expect(s.document.readText('main.tex')).toBe(tex('Start.'));
    expect(s.document.readText('notes.tex')).toBe('Notes.');
    // One change event for the restore itself.
    expect(events).toHaveLength(1);
    const [before, ...rest] = s.history.list();
    expect(rest[0]).toEqual(v1);
    expect(before).toMatchObject({ label: BEFORE_RESTORE_LABEL, author: 'Ada Lovelace' });
    expect(s.history.read(before?.id ?? '').files.get('main.tex')).toMatchObject({ text: tex('Rewritten.') });
    // Restoring that one brings the newer text back.
    s.history.restore(before?.id ?? '');
    expect(s.document.readText('main.tex')).toBe(tex('Rewritten.'));
    expect(s.document.listFiles().has('notes.tex')).toBe(false);
    await s.close();
  });

  it('restore makes no version first when nothing changed since the last one', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    const v1 = s.history.create('one');
    editor(s).setText('main.tex', tex('Two.'));
    const v2 = s.history.create('two');
    s.history.restore(v1.id);
    expect(s.history.list()).toEqual([v2, v1]);
    // An automatic version as the last one: it is reused, and named so its binaries are kept.
    editor(s).setText('main.tex', tex('Three.'));
    const auto = s.createVersion();
    s.history.restore(v1.id);
    expect(s.history.list()).toEqual([{ ...auto, label: BEFORE_RESTORE_LABEL }, v2, v1]);
    await s.close();
  });

  it('after a restore the project is saved, uploaded and recompiled', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const s = await open(d);
    await s.linkToRemote();
    s.setAutoCompile(true);
    const v1 = s.history.create('one');
    editor(s).setText('main.tex', tex('Later.'));
    await tick(UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + 1_000);
    const runs = d.compiler.runs.length;
    const uploads = remote.files()[0]?.meta.revision;

    s.history.restore(v1.id);
    expect(s.getSaveState().status).toBe('unsaved');
    await tick(COMPILE_DEBOUNCE_MS + 1_000);
    expect(d.compiler.runs.length).toBeGreaterThan(runs);
    expect(new TextDecoder().decode(d.compiler.runs.at(-1)?.files.get('main.tex'))).toBe(tex('Start.'));
    await tick(UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + 1_000);
    expect(s.getSaveState().status).toBe('saved');
    const stored = await d.store.load(s.id);
    expect(d.ports.documents.decode(stored?.state ?? new Uint8Array()).readText('main.tex')).toBe(tex('Start.'));
    expect(remote.files()[0]?.meta.revision).not.toBe(uploads);
    expect(s.getSyncState().status).toBe('synced');
    await s.close();
  });

  it('skips a binary whose old content is not held, leaves it as it is and reports it', async () => {
    const d = device(new MemoryRemoteStore());
    let s = await open(d);
    await s.addBinary('fig.png', bytes(3));
    await s.addBinary('logo.png', bytes(4));
    const unnamed = s.createVersion();
    await s.addBinary('fig.png', bytes(5));
    editor(s).remove('logo.png');
    editor(s).setText('main.tex', tex('Later.'));
    await s.flush();
    await s.close();

    // Reopened: the session holds the bytes of the current files and of named versions only.
    s = await d.app.openProject(s.id);
    s.setAutoCompile(false);
    const figNow = s.document.listFiles().get('fig.png');
    const result = s.history.restore(unnamed.id);
    expect(result).toEqual({ skipped: ['fig.png', 'logo.png'] });
    expect(s.document.listFiles().get('fig.png')).toEqual(figNow);
    expect(s.document.listFiles().has('logo.png')).toBe(false);
    expect(s.document.readText('main.tex')).toBe(tex('Start.'));
    holdsEveryHash(s);
    await s.close();
  });

  it('restores an image from a named version, and the version made before the restore keeps the newer bytes', async () => {
    const d = device(new MemoryRemoteStore());
    let s = await open(d);
    await s.addBinary('fig.png', bytes(3));
    const named = s.history.create('with the old figure');
    await s.addBinary('fig.png', bytes(5));
    await s.flush();
    await s.close();
    s = await d.app.openProject(s.id);
    s.setAutoCompile(false);

    expect(s.history.restore(named.id)).toEqual({ skipped: [] });
    expect(s.readBinary('fig.png')).toEqual(bytes(3));
    const before = s.history.list()[0];
    expect(before?.label).toBe(BEFORE_RESTORE_LABEL);
    await s.flush();
    await s.close();
    s = await d.app.openProject(s.id);
    s.setAutoCompile(false);
    expect(s.history.restore(before?.id ?? '')).toEqual({ skipped: [] });
    expect(s.readBinary('fig.png')).toEqual(bytes(5));
    holdsEveryHash(s);
    await s.close();
  });

  it('restoreFile: one file back, the others as they are; a binary it lacks is not restored and nothing changes', async () => {
    const d = device(new MemoryRemoteStore());
    let s = await open(d);
    editor(s).createText('intro.tex', 'Intro.');
    await s.addBinary('fig.png', bytes(3));
    const v1 = s.createVersion();
    editor(s).rename('intro.tex', 'chapters/intro.tex');
    editor(s).setText('chapters/intro.tex', 'Intro, longer.');
    editor(s).setText('main.tex', tex('Later.'));
    await s.addBinary('fig.png', bytes(5));
    await s.flush();
    await s.close();
    s = await d.app.openProject(s.id);
    s.setAutoCompile(false);

    const versions = s.history.list().length;
    const updates: Uint8Array[] = [];
    s.document.onLocalUpdate((u) => updates.push(u));
    expect(s.history.restoreFile(v1.id, 'fig.png')).toEqual({ restored: false });
    expect(s.history.list()).toHaveLength(versions);
    expect(updates).toEqual([]);
    holdsEveryHash(s);

    expect(s.history.restoreFile(v1.id, 'intro.tex')).toEqual({ restored: true });
    expect([...s.document.listFiles().keys()].sort()).toEqual(['fig.png', 'intro.tex', 'main.tex']);
    expect(s.document.readText('intro.tex')).toBe('Intro.');
    expect(s.document.readText('main.tex')).toBe(tex('Later.'));
    expect(s.history.list()[0]?.label).toBe(BEFORE_RESTORE_LABEL);
    expect(s.getSaveState().status).toBe('unsaved');
    expect(() => s.history.restoreFile(v1.id, 'missing.tex')).toThrow();
    await s.close();
  });

  it('a viewer gets ReadOnlyProjectError from create, label, restore and restoreFile, and nothing changes', async () => {
    const remote = new MemoryRemoteStore();
    const owner = await open(device(remote));
    const v1 = owner.history.create('one');
    editor(owner).setText('main.tex', tex('Later.'));
    await owner.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    remote.setCanEdit(remoteId, false);
    const v = device(remote, { email: 'vera@example.test', name: 'Vera' });
    const s = await v.app.openProject(await v.app.openRemoteProject(remoteId));
    s.setAutoCompile(false);
    await tick(0);
    expect(s.getRole()).toBe('viewer');
    await tick(AUTOSAVE_DEBOUNCE_MS);

    const versions = s.history.list();
    const text = s.document.readText('main.tex');
    const saves = v.store.saves;
    const updates: Uint8Array[] = [];
    s.document.onLocalUpdate((u) => updates.push(u));
    let calls = 0;
    s.history.onChange(() => calls++);

    expect(() => s.history.create('nope')).toThrow(ReadOnlyProjectError);
    expect(() => s.history.label(v1.id, 'nope')).toThrow(ReadOnlyProjectError);
    expect(() => s.history.restore(v1.id)).toThrow(ReadOnlyProjectError);
    expect(() => s.history.restoreFile(v1.id, 'main.tex')).toThrow(ReadOnlyProjectError);
    // Browsing and comparing work.
    expect(s.history.read(v1.id).files.get('main.tex')).toMatchObject({ text: tex('Start.') });
    expect(s.history.changes(v1.id, null)).toEqual([{ kind: 'changed', path: 'main.tex', binary: false }]);

    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS);
    expect(s.history.list()).toBe(versions);
    expect(s.document.readText('main.tex')).toBe(text);
    expect(updates).toEqual([]);
    expect(calls).toBe(0);
    expect(v.store.saves).toBe(saves);
    expect(s.getSaveState().status).toBe('saved');
    await s.close();
    await owner.close();
  });
});
