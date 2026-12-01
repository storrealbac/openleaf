// ProjectSession.review (M4b) on one device, and on two devices that meet only
// through Drive. The room cases are in collab-session.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_NAME_LENGTH, beforeEdit } from '@core/domain';
import type { Ports, ProjectSession } from '../index';
import { NotOwnMessageError, ReadOnlyProjectError, ReviewItemGoneError } from '../index';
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
  FakeReferenceSource,
  type MemoryProjectDocument,
} from '../testing/index';
import { createApp } from './create-app';
import { AUTOSAVE_DEBOUNCE_MS, COMPILE_DEBOUNCE_MS } from './project-session';
import { SIGNED_OUT_AUTHOR } from '../shared/errors';
import { UPLOAD_DEBOUNCE_MS, contentFingerprint } from '../features/drive-sync/sync';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const tex = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const BODY = tex('The quick brown fox.');
/** Where "quick" starts in BODY. */
const Q = BODY.indexOf('quick');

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

const editor = (s: ProjectSession) => s.document as MemoryProjectDocument;

async function open(d: Device): Promise<ProjectSession> {
  const session = await d.app.openProject(await d.app.createProject('Paper'));
  session.setAutoCompile(false);
  editor(session).setText('main.tex', BODY);
  return session;
}

/** A tracked edit, as the editor binding makes and records it. */
function typed(s: ProjectSession, author: string, from: number, removedLength: number, inserted: string): void {
  const doc = editor(s);
  const before = beforeEdit(doc.review.changes('main.tex'), from, removedLength);
  const removed = doc.readText('main.tex').slice(from, from + removedLength);
  doc.editText('main.tex', from, removedLength, inserted);
  doc.review.record('main.tex', { from, removed, inserted, before }, author, Date.now());
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('review: reading, the author, the own-message rule (step 4)', () => {
  it("writes the account's name as the author of threads and replies, with the time", async () => {
    const s = await open(device(new MemoryRemoteStore()));
    const t = s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'Quick?');
    expect(t).toMatchObject({ path: 'main.tex', range: { from: Q, to: Q + 5 }, quote: 'quick', resolved: false });
    expect(t.messages).toEqual([{ id: expect.any(String), author: 'Ada Lovelace', at: Date.now(), text: 'Quick?', edited: false }]);
    const r = s.review.reply(t.id, 'Yes.');
    expect(r).toMatchObject({ author: 'Ada Lovelace', text: 'Yes.' });
    expect(s.review.threads()).toEqual(s.document.review.threads());
    expect(s.review.threads('main.tex')[0]?.messages).toHaveLength(2);
    await s.close();
  });

  it('uses the email without a name, and a fixed neutral word when signed out', async () => {
    const remote = new MemoryRemoteStore();
    const s = await open(device(remote, { email: 'bob@example.test', name: null }));
    expect(s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'B').messages[0]?.author).toBe('bob@example.test');
    await s.close();
    const out = await open(device(remote, null));
    expect(out.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'Nobody').messages[0]?.author).toBe(SIGNED_OUT_AUTHOR);
    expect(SIGNED_OUT_AUTHOR).toBe('Anonymous');
    await out.close();
  });

  it("editing or deleting someone else's message throws NotOwnMessageError and changes nothing", async () => {
    const s = await open(device(new MemoryRemoteStore()));
    const t = s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'Mine.');
    const theirs = s.document.review.reply(t.id, 'Bob', 5, 'Theirs.');
    const before = s.review.threads();
    const updates: Uint8Array[] = [];
    s.document.onLocalUpdate((u) => updates.push(u));
    expect(() => s.review.editMessage(t.id, theirs.id, 'Changed.')).toThrow(NotOwnMessageError);
    expect(() => s.review.deleteMessage(t.id, theirs.id)).toThrow(NotOwnMessageError);
    expect(s.review.threads()).toEqual(before);
    expect(updates).toEqual([]);
    // One's own: fine.
    s.review.editMessage(t.id, t.messages[0]?.id ?? '', 'Mine, edited.');
    s.review.deleteMessage(t.id, t.messages[0]?.id ?? '');
    expect(s.review.threads()[0]?.messages.map((m) => m.text)).toEqual(['Theirs.']);
    expect(() => s.review.editMessage(t.id, 'no-such-message', 'x')).toThrow();
    expect(new NotOwnMessageError('x')).toBeInstanceOf(Error);
    await s.close();
  });

  it('onChange fires for a change here and for an edit of the text, and no listener is left after close()', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    let calls = 0;
    s.review.onChange(() => calls++);
    const t = s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'A');
    expect(calls).toBe(1);
    s.review.setTracking(true);
    expect(s.review.isTracking()).toBe(true);
    expect(calls).toBe(2);
    // Typing moves ranges: listeners hear of it.
    editor(s).editText('main.tex', 0, 0, '% ');
    expect(calls).toBe(3);
    expect(s.review.threads()[0]?.range).toEqual({ from: Q + 2, to: Q + 7 });
    s.review.setResolved(t.id, true);
    expect(calls).toBe(4);
    // close() drops the listeners at once, before its last save; a change made meanwhile reaches none.
    const closing = s.close();
    editor(s).editText('main.tex', 0, 0, '%');
    await closing;
    expect(() => s.review.reply(t.id, 'after close')).toThrow();
    expect(calls).toBe(4);
  });
});

describe('review: the two additions of M4c', () => {
  it('author() is the author the session writes under: the name, else the email, else the neutral word, cut', async () => {
    const remote = new MemoryRemoteStore();
    const a = await open(device(remote));
    expect(a.review.author()).toBe('Ada Lovelace');
    expect(a.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'x').messages[0]?.author).toBe(a.review.author());
    await a.close();
    const b = await open(device(remote, { email: 'bob@example.test', name: null }));
    expect(b.review.author()).toBe('bob@example.test');
    await b.close();
    const c = await open(device(remote, null));
    expect(c.review.author()).toBe(SIGNED_OUT_AUTHOR);
    await c.close();
    const long = await open(device(remote, { email: 'l@example.test', name: 'n'.repeat(500) }));
    expect(long.review.author()).toHaveLength(MAX_NAME_LENGTH);
    await long.close();
  });

  it('an id that is not there (a collaborator removed it) throws ReviewItemGoneError from every member, changing nothing', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    s.review.setTracking(true);
    const t = s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'Mine.');
    typed(s, 'Ada Lovelace', Q, 0, 'very ');
    const own = t.messages[0]?.id ?? '';
    const gone = s.review.startThread('main.tex', { from: 0, to: 3 }, 'Soon gone.');
    // Removed as a collaborator's update would remove it: straight in the document.
    s.document.review.deleteThread(gone.id);
    const before = { threads: s.review.threads(), changes: s.review.changes() };
    const sent: Uint8Array[] = [];
    s.document.onLocalUpdate((u) => sent.push(u));
    const attempts: (() => unknown)[] = [
      () => s.review.reply(gone.id, 'x'),
      () => s.review.editMessage(gone.id, own, 'x'),
      () => s.review.editMessage(t.id, 'no-such-message', 'x'),
      () => s.review.deleteMessage(t.id, 'no-such-message'),
      () => s.review.deleteMessage('no-such-thread', own),
      () => s.review.setResolved(gone.id, true),
      () => s.review.deleteThread(gone.id),
      () => s.review.accept('no-such-change'),
      () => s.review.reject('no-such-change'),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(ReviewItemGoneError);
    expect(new ReviewItemGoneError('x')).toBeInstanceOf(Error);
    expect({ threads: s.review.threads(), changes: s.review.changes() }).toEqual(before);
    expect(sent).toEqual([]);
    await s.close();
  });
});

describe('review: changes, saves, uploads and compiles (step 4)', () => {
  it('acceptAll and rejectAll are one change each and say how many, per file or in all files', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    editor(s).createText('b.tex', 'Bee.');
    s.review.setTracking(true);
    typed(s, 'Ada Lovelace', Q, 0, 'very ');
    typed(s, 'Ada Lovelace', Q + 11, 6, '');
    expect(s.document.readText('main.tex')).toBe(tex('The very quick fox.'));
    editor(s).editText('b.tex', 3, 0, '!');
    s.document.review.record('b.tex', { from: 3, removed: '', inserted: '!' }, 'Bob', 1);
    editor(s).editText('b.tex', 0, 0, '> ');
    s.document.review.record('b.tex', { from: 0, removed: '', inserted: '> ' }, 'Bob', 2);
    const updates: Uint8Array[] = [];
    s.document.onLocalUpdate((u) => updates.push(u));
    expect(s.review.rejectAll('main.tex')).toBe(2);
    expect(updates).toHaveLength(1);
    expect(s.document.readText('main.tex')).toBe(BODY);
    expect(s.review.changes().map((c) => c.path)).toEqual(['b.tex', 'b.tex']);
    expect(s.review.acceptAll()).toBe(2);
    expect(updates).toHaveLength(2);
    expect(s.document.readText('b.tex')).toBe('> Bee!.');
    expect(s.review.acceptAll()).toBe(0);
    expect(s.review.rejectAll()).toBe(0);
    expect(updates).toHaveLength(2);
    await s.close();
  });

  it('each change is saved and uploaded like an edit; a compile runs only when the text changed', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const s = await open(d);
    await s.linkToRemote();
    s.setAutoCompile(true);
    await tick(COMPILE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + 1_000);
    const settle = () => tick(COMPILE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + 1_000);
    const revision = () => remote.files()[0]?.meta.revision;

    let runs = d.compiler.runs.length;
    let rev = revision();
    const t = s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'Quick?');
    expect(s.getSaveState().status).toBe('unsaved');
    await settle();
    expect(s.getSaveState().status).toBe('saved');
    expect(revision()).not.toBe(rev);
    expect(s.getSyncState().status).toBe('synced');
    expect(d.compiler.runs.length).toBe(runs);
    const stored = await d.store.load(s.id);
    expect(d.ports.documents.decode(stored?.state ?? new Uint8Array()).review.threads()).toEqual(s.review.threads());

    for (const change of [() => s.review.reply(t.id, 'Reply.'), () => s.review.setResolved(t.id, true), () => s.review.setTracking(true)]) {
      rev = revision();
      change();
      await settle();
      expect(revision()).not.toBe(rev);
      expect(d.compiler.runs.length).toBe(runs);
    }

    // A tracked edit compiles (the text changed); accepting it does not; rejecting one does.
    typed(s, 'Ada Lovelace', Q, 0, 'very ');
    await settle();
    expect(d.compiler.runs.length).toBeGreaterThan(runs);
    runs = d.compiler.runs.length;
    rev = revision();
    expect(s.review.acceptAll()).toBe(1);
    await settle();
    expect(revision()).not.toBe(rev);
    expect(d.compiler.runs.length).toBe(runs);
    typed(s, 'Ada Lovelace', Q, 5, '');
    await settle();
    runs = d.compiler.runs.length;
    rev = revision();
    s.review.reject(s.review.changes()[0]?.id ?? '');
    await settle();
    expect(revision()).not.toBe(rev);
    expect(d.compiler.runs.length).toBeGreaterThan(runs);
    expect(new TextDecoder().decode(d.compiler.runs.at(-1)?.files.get('main.tex'))).toBe(tex('The very quick brown fox.'));
    await s.close();
  });

  it('a change arriving through a merge from Drive is noticed: saved here, and onChange fires', async () => {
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
    sa.review.onChange(() => calls++);
    const t = sb.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'From Bob.');
    await sb.syncNow();
    await sa.syncNow();
    expect(calls).toBeGreaterThan(0);
    expect(sa.review.threads()).toEqual([t]);
    expect(sa.review.threads()[0]?.messages[0]?.author).toBe('Bob');
    expect(contentFingerprint(sa.document)).toBe(contentFingerprint(sb.document));
    await tick(AUTOSAVE_DEBOUNCE_MS + 1_000);
    const stored = await a.store.load(sa.id);
    expect(a.ports.documents.decode(stored?.state ?? new Uint8Array()).review.threads()).toEqual([t]);
    await sa.close();
    await sb.close();
  });

  it('a project without review data keeps the fingerprint it had before M4b', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    const before = contentFingerprint(s.document);
    const t = s.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'A');
    expect(contentFingerprint(s.document)).not.toBe(before);
    s.review.deleteThread(t.id);
    expect(contentFingerprint(s.document)).toBe(before);
    await s.close();
  });

  it('a viewer gets ReadOnlyProjectError from every change, and nothing changes, is saved or sent', async () => {
    const remote = new MemoryRemoteStore();
    const owner = await open(device(remote));
    owner.review.setTracking(true);
    const t = owner.review.startThread('main.tex', { from: Q, to: Q + 5 }, 'Owner.');
    typed(owner, 'Ada Lovelace', Q, 0, 'very ');
    await owner.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    remote.setCanEdit(remoteId, false);
    const v = device(remote, { email: 'ada@example.test', name: 'Ada Lovelace' });
    const s = await v.app.openProject(await v.app.openRemoteProject(remoteId));
    s.setAutoCompile(false);
    await tick(0);
    expect(s.getRole()).toBe('viewer');
    await tick(AUTOSAVE_DEBOUNCE_MS);

    const state = { threads: s.review.threads(), changes: s.review.changes(), tracking: s.review.isTracking(), text: s.document.readText('main.tex') };
    expect(state.threads).toHaveLength(1);
    expect(state.changes).toHaveLength(1);
    const saves = v.store.saves;
    const updates: Uint8Array[] = [];
    s.document.onLocalUpdate((u) => updates.push(u));
    let calls = 0;
    s.review.onChange(() => calls++);
    const id = state.changes[0]?.id ?? '';
    const own = t.messages[0]?.id ?? '';
    const attempts: (() => unknown)[] = [
      () => s.review.startThread('main.tex', { from: 0, to: 3 }, 'x'),
      () => s.review.reply(t.id, 'x'),
      () => s.review.editMessage(t.id, own, 'x'),
      () => s.review.deleteMessage(t.id, own),
      () => s.review.setResolved(t.id, true),
      () => s.review.deleteThread(t.id),
      () => s.review.setTracking(false),
      () => s.review.accept(id),
      () => s.review.reject(id),
      () => s.review.acceptAll(),
      () => s.review.rejectAll('main.tex'),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(ReadOnlyProjectError);
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS);
    expect({ threads: s.review.threads(), changes: s.review.changes(), tracking: s.review.isTracking(), text: s.document.readText('main.tex') }).toEqual(state);
    expect(updates).toEqual([]);
    expect(calls).toBe(0);
    expect(v.store.saves).toBe(saves);
    await s.close();
    await owner.close();
  });
});
