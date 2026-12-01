// The review panel's model (app/features/review/model.ts): order and sections,
// the file tree's counts, coalesced reading, announcements, the selection given
// to the editors, and the range of a comment being written. The screen itself is
// tested end to end (tests/e2e/70 to 79).
import type { Ports, ProjectSession } from '@core/application';
import { createApp } from '@core/application';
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
import type { ReviewMark, ReviewMarksSource } from '@lib/editor';
import { describe, expect, it } from 'vitest';
import {
  ReviewFeed,
  ReviewSelection,
  confirmAll,
  confirmThread,
  confirmed,
  countsByFile,
  draftOn,
  followDraft,
  mapRange,
  preview,
  sections,
  when,
  type ChangeView,
  type ThreadView,
} from '../app/features/review/model';

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const ADA = 'Ada Lovelace';
const GRACE = 'Grace Hopper';
const TEXT = 'Gannets dive for fish. Puffins nest in burrows. Terns migrate far.\n';

async function openSession(): Promise<ProjectSession> {
  const auth = new FakeAuth({ signedIn: true, account: { email: 'ada@example.test', name: ADA } });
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
  session.document.createText('main.tex', TEXT);
  session.document.createText('notes.tex', 'Notes.\n');
  return session;
}

/** Stands in for an editor: the memory document's own helper, so review anchors move as with Yjs. */
function edit(session: ProjectSession, from: number, removedLength: number, inserted: string): void {
  (session.document as unknown as { editText(path: string, from: number, removedLength: number, inserted: string): void }).editText('main.tex', from, removedLength, inserted);
}

const at = (word: string) => {
  const from = TEXT.indexOf(word);
  return { from, to: from + word.length };
};

/** A feed whose reads run when `flush` is called. */
function manualFeed(session: ProjectSession, me = ADA) {
  let pending: (() => void) | null = null;
  const feed = new ReviewFeed(session.review, session.document, () => me, (run) => {
    pending = run;
    return () => {
      pending = null;
    };
  });
  return {
    feed,
    flush() {
      const run = pending;
      pending = null;
      run?.();
    },
    pending: () => pending !== null,
  };
}

describe('sections and counts', () => {
  it('interleaves open threads and suggestions in text order; detached and resolved threads apart', async () => {
    const session = await openSession();
    const review = session.review;
    review.startThread('main.tex', at('Terns'), 'Which terns?');
    review.startThread('main.tex', at('Gannets'), 'Northern gannets.');
    const resolved = review.startThread('main.tex', at('fish'), 'Done.');
    review.setResolved(resolved.id, true);
    const detached = review.startThread('main.tex', at('nest'), 'On the cliffs?');
    // Delete the commented word: the thread is detached.
    edit(session, at('nest').from, 'nest '.length, '');
    // Grace's tracked insertion after "Gannets".
    edit(session, 7, 0, 'X');
    session.document.review.record('main.tex', { from: 7, removed: '', inserted: 'X' }, GRACE, NOW);

    const s = sections(review.threads('main.tex'), review.changes('main.tex'), session.document.readText('main.tex'));
    expect(s.open.map((v) => (v.kind === 'thread' ? v.messages[0]?.text : `${v.kind}:${v.text}`))).toEqual(['Northern gannets.', 'insert:X', 'Which terns?']);
    expect(s.detached.map((v) => v.id)).toEqual([detached.id]);
    expect(s.detached[0]?.quote).toBe('nest');
    expect(s.resolved.map((v) => v.id)).toEqual([resolved.id]);

    const counts = countsByFile(review.threads(), review.changes());
    expect([...counts]).toEqual([['main.tex', 4]]);
  });

  it('puts a deletion before a thread that starts at its position', () => {
    const s = sections(
      [{ id: 't', path: 'a.tex', range: { from: 4, to: 8 }, quote: 'abcd', resolved: false, messages: [{ id: 'm', author: ADA, at: NOW, text: 'x', edited: false }] }],
      [{ id: 'd', path: 'a.tex', kind: 'delete', position: 4, text: 'gone', author: GRACE, at: NOW }],
      '0123456789',
    );
    expect(s.open.map((v) => v.id)).toEqual(['d', 't']);
    expect((s.open[0] as ChangeView).text).toBe('gone');
  });
});

describe('ReviewFeed', () => {
  it('reads a burst of changes once, on the next frame, and keeps the objects of items that look the same', async () => {
    const session = await openSession();
    const thread = session.review.startThread('main.tex', at('Terns'), 'Which terns?');
    const { feed, flush, pending } = manualFeed(session);
    feed.setPath('main.tex');
    let calls = 0;
    const off = feed.subscribe(() => calls++);
    const first = feed.getSnapshot();
    expect(first.open).toHaveLength(1);
    const item = first.open[0] as ThreadView;
    expect(item.id).toBe(thread.id);

    // Typing before the thread moves its range, three times: one read, nothing new to draw.
    for (const ch of 'abc') edit(session, 0, 0, ch);
    expect(pending()).toBe(true);
    expect(calls).toBe(0);
    flush();
    expect(feed.getSnapshot()).toBe(first);
    expect(calls).toBe(0);

    // A reply is new: the thread's object changes, and listeners hear once.
    session.review.reply(thread.id, 'Arctic terns.');
    flush();
    expect(calls).toBe(1);
    expect((feed.getSnapshot().open[0] as ThreadView).messages).toHaveLength(2);
    off();
  });

  it('lists nothing when no text file is open, or the file is gone', async () => {
    const session = await openSession();
    session.review.startThread('main.tex', at('Terns'), 'Which terns?');
    const { feed } = manualFeed(session);
    expect(feed.getSnapshot().open).toHaveLength(0);
    feed.setPath('missing.tex');
    expect(feed.getSnapshot().open).toHaveLength(0);
    expect(feed.getSnapshot().counts.get('main.tex')).toBe(1);
  });

  it('announces another person’s new comment or reply, never one’s own, never what was there before', async () => {
    const session = await openSession();
    const thread = session.document.review.startThread('main.tex', at('Terns'), GRACE, NOW, 'Old comment.');
    const { feed, flush } = manualFeed(session);
    feed.setPath('main.tex');
    const off = feed.subscribe(() => {});
    expect(feed.getSnapshot().arrival).toBeNull();

    session.review.reply(thread.id, 'My own reply.');
    flush();
    expect(feed.getSnapshot().arrival).toBeNull();

    session.document.review.reply(thread.id, GRACE, NOW, 'Arctic terns, I think.');
    flush();
    expect(feed.getSnapshot().arrival).toMatchObject({ kind: 'reply', author: GRACE, text: 'Arctic terns, I think.' });

    session.document.review.startThread('main.tex', at('Gannets'), GRACE, NOW, 'New one.');
    flush();
    expect(feed.getSnapshot().arrival).toMatchObject({ kind: 'comment', text: 'New one.' });
    off();
  });

  it('says whether tracking is on and how many suggestions the file has', async () => {
    const session = await openSession();
    const { feed, flush } = manualFeed(session);
    feed.setPath('main.tex');
    const off = feed.subscribe(() => {});
    session.review.setTracking(true);
    flush();
    expect(feed.getSnapshot().tracking).toBe(true);
    expect(feed.getSnapshot().changeCount).toBe(0);
    off();
  });
});

describe('the panel’s confirmations', () => {
  /** Grace's tracked insertion of `inserted` at `from`, as her copy records it and the relay brings it. */
  function suggest(session: ProjectSession, from: number, inserted: string): void {
    edit(session, from, 0, inserted);
    session.document.review.record('main.tex', { from, removed: '', inserted }, GRACE, NOW);
  }

  it('accepts or rejects all only the suggestions the dialog listed, not one a collaborator added while it was open', async () => {
    for (const kind of ['accept-all', 'reject-all'] as const) {
      const session = await openSession();
      const { feed, flush } = manualFeed(session);
      feed.setPath('main.tex');
      const off = feed.subscribe(() => {});
      suggest(session, at('fish').from, 'big ');
      flush();
      const listed = session.review.changes('main.tex').map((c) => c.id);
      const dialog = confirmAll(kind, 'main.tex', feed.getSnapshot());
      // While the dialog is open, Grace types a word with tracking on; it reaches this copy.
      suggest(session, session.document.readText('main.tex').indexOf('Terns'), 'Arctic ');
      const added = session.review.changes('main.tex').filter((c) => !listed.includes(c.id));
      expect(added).toHaveLength(1);
      confirmed(session.review, dialog);
      expect(session.review.changes('main.tex').map((c) => c.id), kind).toContain(added[0]?.id);
      expect(session.document.readText('main.tex'), kind).toContain('Arctic Terns');
      off();
    }
  });

  it('deletes a thread only with the messages the dialog counted: a reply that arrived while it was open stays', async () => {
    const session = await openSession();
    const thread = session.review.startThread('main.tex', at('Terns'), 'Which terns?');
    const { feed } = manualFeed(session);
    feed.setPath('main.tex');
    const off = feed.subscribe(() => {});
    const view = feed.getSnapshot().open[0] as ThreadView;
    expect(view.messages).toHaveLength(1);
    const dialog = confirmThread(view);
    // While the dialog is open, Grace replies; her reply reaches this copy.
    session.document.review.reply(thread.id, GRACE, NOW, 'Arctic terns, I think.');
    confirmed(session.review, dialog);
    expect(session.review.threads('main.tex').flatMap((t) => t.messages.map((m) => m.text))).toContain('Arctic terns, I think.');
    off();
  });

  it('changes nothing then and shows the dialog again with what is there now; confirmed again, it acts on that', async () => {
    const session = await openSession();
    const { feed, flush } = manualFeed(session);
    feed.setPath('main.tex');
    const off = feed.subscribe(() => {});
    suggest(session, at('fish').from, 'big ');
    const thread = session.review.startThread('main.tex', at('Terns'), 'Which terns?');
    flush();
    const all = confirmAll('accept-all', 'main.tex', feed.getSnapshot());
    const del = confirmThread(feed.getSnapshot().open.find((v) => v.id === thread.id) as ThreadView);
    suggest(session, 0, 'The ');
    session.document.review.reply(thread.id, GRACE, NOW, 'Arctic terns, I think.');

    const again = confirmed(session.review, all);
    expect(again).toMatchObject({ kind: 'changed', confirm: { kind: 'accept-all', count: 2, changed: true } });
    expect(session.review.changes('main.tex')).toHaveLength(2);
    if (again.kind === 'changed') expect(confirmed(session.review, again.confirm)).toEqual({ kind: 'done', count: 2 });
    expect(session.review.changes('main.tex')).toEqual([]);

    const shown = confirmed(session.review, del);
    expect(shown.kind === 'changed' && shown.confirm.kind === 'thread' ? shown.confirm.thread.messages.length : null).toBe(2);
    expect(session.review.threads('main.tex')).toHaveLength(1);
    if (shown.kind === 'changed') confirmed(session.review, shown.confirm);
    expect(session.review.threads('main.tex')).toEqual([]);

    // A listed suggestion a collaborator accepted meanwhile is no reason to stop.
    suggest(session, 0, 'A ');
    suggest(session, session.document.readText('main.tex').length - 1, ' Z');
    flush();
    const listed = confirmAll('reject-all', 'main.tex', feed.getSnapshot());
    session.review.accept(session.review.changes('main.tex')[0]?.id ?? '');
    expect(confirmed(session.review, listed)).toEqual({ kind: 'done', count: 1 });
    off();
  });
});

describe('ReviewSelection', () => {
  const marks: ReviewMark[] = [
    { kind: 'comment', id: 'c1', from: 0, to: 4, author: ADA, color: '#000000' },
    { kind: 'comment', id: 'c2', from: 5, to: 9, author: ADA, color: '#000000' },
    { kind: 'insert', id: 'i1', from: 10, to: 12, author: GRACE, color: '#000000' },
  ];
  function source(): ReviewMarksSource & { set(next: ReviewMark[]): void } {
    let current: readonly ReviewMark[] = marks;
    const listeners = new Set<() => void>();
    return {
      marks: () => current,
      onChange(l) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      set(next) {
        current = next;
        for (const l of listeners) l();
      },
    };
  }

  it('marks the selected one active, leaves resolved threads out, and returns the same array while nothing changed', () => {
    const selection = new ReviewSelection();
    const base = source();
    const wrapped = selection.marks(base);
    expect(wrapped.marks()).toBe(marks);
    let heard = 0;
    const off = wrapped.onChange(() => heard++);
    selection.select('i1', 'panel');
    expect(heard).toBe(1);
    const one = wrapped.marks();
    expect(one.find((m) => m.id === 'i1')?.active).toBe(true);
    expect(one.filter((m) => m.active)).toHaveLength(1);
    expect(wrapped.marks()).toBe(one);
    selection.setHidden(new Set(['c2']));
    expect(wrapped.marks().map((m) => m.id)).toEqual(['c1', 'i1']);
    // The same set again: nobody is told.
    selection.setHidden(new Set(['c2']));
    expect(heard).toBe(2);
    off();
  });

  it('clears the selection quietly when its item is gone', () => {
    const selection = new ReviewSelection();
    selection.select('i1', 'editor');
    expect(selection.get()).toEqual({ id: 'i1', from: 'editor' });
    selection.keepOnly(new Set(['c1', 'i1']));
    expect(selection.get().id).toBe('i1');
    selection.keepOnly(new Set(['c1']));
    expect(selection.get().id).toBeNull();
  });
});

describe('a comment being written', () => {
  it('follows typing before, inside and after its text', () => {
    const before = 'Gannets dive for fish.';
    const range = { from: 8, to: 12 }; // dive
    expect(mapRange(range, before, `Big ${before}`)).toEqual({ from: 12, to: 16 });
    expect(mapRange(range, before, before.replace('dive', 'diXve'))).toEqual({ from: 8, to: 13 });
    expect(mapRange(range, before, `${before} More.`)).toEqual(range);
    // Typed at either edge: outside.
    expect(mapRange(range, before, before.replace('dive', 'Xdive'))).toEqual({ from: 9, to: 13 });
    expect(mapRange(range, before, before.replace('dive ', 'diveX '))).toEqual({ from: 8, to: 12 });
  });

  it('shrinks when part of its text goes, and is gone when all of it goes', () => {
    const before = 'Gannets dive for fish.';
    const range = { from: 8, to: 16 }; // dive for
    expect(mapRange(range, before, 'Gannets dive.')).toEqual({ from: 8, to: 12 });
    expect(mapRange(range, before, 'Gannets fish.')).toBeNull();
    expect(mapRange(range, before, 'Gone.')).toBeNull();
  });

  it('keeps its words when the text goes, and can be placed on new text', () => {
    const text = 'Gannets dive for fish.';
    const draft = draftOn('main.tex', { from: 8, to: 12 }, text);
    expect(draft.quote).toBe('dive');
    const gone = followDraft(draft, 'Gannets for fish.');
    expect(gone.range).toBeNull();
    expect(gone.quote).toBe('dive');
    expect(followDraft(gone, 'Gannets dive again.').range).toBeNull();
    expect(followDraft(draft, text)).toBe(draft);
  });
});

describe('texts and dates', () => {
  it('cuts long texts by characters, not halves of a character', () => {
    expect(preview('short', 10)).toEqual({ text: 'short', cut: false });
    expect(preview('x'.repeat(10_000), 600)).toEqual({ text: 'x'.repeat(600), cut: true });
    expect(preview('😀😀😀', 2)).toEqual({ text: '😀😀', cut: true });
  });

  it('says today’s time, yesterday, or the date, in the language and time zone', () => {
    expect(when(NOW - 3600_000, NOW, 'en', 'UTC')).toEqual({ kind: 'today', text: '11:00 AM' });
    expect(when(NOW - 3600_000, NOW, 'de', 'UTC')).toEqual({ kind: 'today', text: '11:00' });
    expect(when(NOW - 24 * 3600_000, NOW, 'en', 'UTC').kind).toBe('yesterday');
    expect(when(NOW - 5 * 24 * 3600_000, NOW, 'en', 'UTC')).toEqual({ kind: 'date', text: 'Nov 24, 2026, 12:00 PM' });
  });
});
