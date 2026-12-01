import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { FileTrackedChange, ProjectDocument } from '@core/application';
import { presenceColor } from '@core/domain';
import { createYjsDocuments, editorBinding, reviewMarksSource, type ReviewMark } from '../src/index';
import { SETTINGS } from './helpers';

// The editor binding with track changes: what it records (only the user's own
// edits, while the project's switch is on and an author is given), undo and
// redo of tracked edits, two bound editors on two copies, and the marks the
// editor draws.

const views: EditorView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
});

const port = createYjsDocuments();

function fresh(text: string, tracking = true): ProjectDocument {
  const doc = port.create(SETTINGS);
  doc.createText('main.tex', text);
  if (tracking) doc.review.setTracking(true);
  return doc;
}

interface Opts { author?: () => string | null; now?: () => number; readOnly?: boolean }

function open(doc: ProjectDocument, opts: Opts = { author: () => 'Ada' }, path = 'main.tex'): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  let t = 1000;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: doc.readText(path),
      extensions: [editorBinding(doc, path, { now: () => t++, ...opts }), EditorState.readOnly.of(opts.readOnly === true)],
    }),
  });
  views.push(view);
  return view;
}

function type(view: EditorView, at: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.dispatch({ changes: { from: at + i, insert: text.charAt(i) }, userEvent: 'input.type' });
}

function backspace(view: EditorView, from: number, to: number): void {
  for (let at = to; at > from; at--) view.dispatch({ changes: { from: at - 1, to: at }, userEvent: 'delete.backward' });
}

async function key(view: EditorView, keys: string): Promise<void> {
  view.focus();
  await userEvent.keyboard(keys);
}
const undo = (view: EditorView) => key(view, '{Control>}z{/Control}');
const redo = (view: EditorView) => key(view, '{Control>}y{/Control}');

const textOf = (doc: ProjectDocument, c: FileTrackedChange) => (c.kind === 'insert' ? doc.readText(c.path).slice(c.range.from, c.range.to) : c.text);
const shown = (doc: ProjectDocument) => doc.review.changes().map((c) => [c.kind, c.author, textOf(doc, c)]);

/** Every suggestion describes the text as it is: an insertion's text is there; a deletion's text is not at its position. */
function consistent(doc: ProjectDocument): void {
  const text = doc.readText('main.tex');
  for (const c of doc.review.changes()) {
    if (c.kind === 'insert') expect(c.range.to).toBeGreaterThan(c.range.from);
    else expect(text.slice(c.position, c.position + c.text.length)).not.toBe(c.text);
  }
}

function exchange(a: ProjectDocument, b: ProjectDocument): void {
  const ua = a.updateSince(b.stateVector());
  const ub = b.updateSince(a.stateVector());
  b.applyUpdate(ua);
  a.applyUpdate(ub);
}

describe('editorBinding with track changes', () => {
  it('records typing as one insertion per word, by the author, at the time given', () => {
    const doc = fresh('The fox.');
    const view = open(doc);
    type(view, 4, 'quick ');
    expect(doc.readText('main.tex')).toBe('The quick fox.');
    expect(doc.review.changes()).toEqual([{ id: expect.any(String), kind: 'insert', path: 'main.tex', range: { from: 4, to: 10 }, author: 'Ada', at: 1000 }]);
  });

  it('records backspacing as one deletion in reading order', () => {
    const doc = fresh('Keep this. Drop this. Stay.');
    const view = open(doc);
    backspace(view, 11, 22);
    expect(doc.readText('main.tex')).toBe('Keep this. Stay.');
    expect(shown(doc)).toEqual([['delete', 'Ada', 'Drop this. ']]);
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(view.state.doc.toString()).toBe('Keep this. Drop this. Stay.');
    expect(doc.review.changes()).toEqual([]);
  });

  it('records nothing while the switch is off, with no author, or with an empty author', () => {
    const off = fresh('abc', false);
    type(open(off), 3, 'd');
    expect(off.review.changes()).toEqual([]);
    const nobody = fresh('abc');
    type(open(nobody, {}), 3, 'd');
    type(open(nobody, { author: () => null }), 0, 'x');
    type(open(nobody, { author: () => '' }), 0, 'y');
    expect(nobody.readText('main.tex')).toBe('yxabcd');
    expect(nobody.review.changes()).toEqual([]);
  });

  it('follows the switch as it changes, here or on another copy', () => {
    const doc = fresh('abc', false);
    const view = open(doc);
    type(view, 3, 'd');
    const other = port.decode(doc.encode());
    other.review.setTracking(true);
    doc.applyUpdate(other.updateSince(doc.stateVector()));
    type(view, 4, 'e');
    expect(shown(doc)).toEqual([['insert', 'Ada', 'e']]);
  });

  it('changes nothing in a read-only editor', () => {
    const doc = fresh('abc');
    const view = open(doc, { author: () => 'Ada', readOnly: true });
    type(view, 3, 'd');
    expect(doc.readText('main.tex')).toBe('abc');
    expect(doc.review.changes()).toEqual([]);
  });

  it("does not record a peer's edit, an accept, a reject or a restore", () => {
    const doc = fresh('one two three');
    const view = open(doc);
    const v1 = doc.createVersion(1);
    const peer = port.decode(doc.encode());
    peer.createText('main.tex', 'one two three four');
    doc.applyUpdate(peer.updateSince(doc.stateVector()));
    expect(view.state.doc.toString()).toBe('one two three four');
    expect(doc.review.changes()).toEqual([]);
    type(view, 0, 'A ');
    backspace(view, 6, 10); // "two "
    expect(doc.readText('main.tex')).toBe('A one three four');
    const [ins, del] = doc.review.changes();
    doc.review.reject(ins?.id ?? '');
    doc.review.reject(del?.id ?? '');
    expect(view.state.doc.toString()).toBe('one two three four');
    expect(doc.review.changes()).toEqual([]);
    type(view, 0, 'B');
    doc.review.accept(doc.review.changes()[0]?.id ?? '');
    doc.restoreVersion(v1.id);
    expect(view.state.doc.toString()).toBe('one two three');
    expect(doc.review.changes()).toEqual([]);
  });

  it('records each change of one transaction with the positions it has when recorded', () => {
    const doc = fresh('aaa bbb ccc');
    const view = open(doc);
    view.dispatch({
      changes: [
        { from: 0, insert: 'X' },
        { from: 4, to: 8 }, // "bbb "
        { from: 11, insert: 'Y' },
      ],
    });
    expect(doc.readText('main.tex')).toBe('Xaaa cccY');
    expect(shown(doc)).toEqual([
      ['insert', 'Ada', 'X'],
      ['delete', 'Ada', 'bbb '],
      ['insert', 'Ada', 'Y'],
    ]);
    expect(doc.review.changes()[1]).toMatchObject({ position: 5 });
  });

  it('sends the text and its record as one update', () => {
    const doc = fresh('abc');
    const view = open(doc);
    const peer = port.decode(doc.encode());
    const updates: Uint8Array[] = [];
    doc.onLocalUpdate((u) => updates.push(u));
    type(view, 3, 'd');
    backspace(view, 0, 1);
    expect(updates).toHaveLength(2);
    peer.applyUpdate(updates[0] ?? new Uint8Array());
    expect([peer.readText('main.tex'), shown(peer)]).toEqual(['abcd', [['insert', 'Ada', 'd']]]);
    peer.applyUpdate(updates[1] ?? new Uint8Array());
    expect([peer.readText('main.tex'), shown(peer)]).toEqual([
      'bcd',
      [
        ['delete', 'Ada', 'a'],
        ['insert', 'Ada', 'd'],
      ],
    ]);
  });

  it('never puts untracked and tracked edits in one undo step, however quickly one follows the other', async () => {
    // The e2e 78 order: the whole text replaced with tracking off, the switch turned on, then typing, all within 500 ms.
    const doc = fresh('template\n', false);
    const view = open(doc);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Kittiwakes nest.\n' }, userEvent: 'input.paste' });
    doc.review.setTracking(true);
    type(view, 16, ' Soon.');
    expect(shown(doc)).toEqual([['insert', 'Ada', ' Soon.']]);
    await undo(view);
    expect(doc.readText('main.tex')).toBe('Kittiwakes nest.\n');
    expect(doc.review.changes()).toEqual([]);
    await undo(view);
    expect(doc.readText('main.tex')).toBe('template\n');
    // And back: tracked typing, the switch off, untracked typing.
    await redo(view);
    await redo(view);
    expect(doc.readText('main.tex')).toBe('Kittiwakes nest. Soon.\n');
    doc.review.setTracking(false);
    type(view, 0, '> ');
    await undo(view);
    expect(doc.readText('main.tex')).toBe('Kittiwakes nest. Soon.\n');
    expect(shown(doc)).toEqual([['insert', 'Ada', ' Soon.']]);
  });

  it('starts a new undo step when edits start being recorded without a turn of the switch (an author appears)', async () => {
    const doc = fresh('ab');
    let who: string | null = null;
    const view = open(doc, { author: () => who });
    type(view, 2, 'c');
    who = 'Ada';
    type(view, 3, 'd');
    expect(shown(doc)).toEqual([['insert', 'Ada', 'd']]);
    await undo(view);
    expect(doc.readText('main.tex')).toBe('abc');
    expect(doc.review.changes()).toEqual([]);
  });

  it('starts a new undo step at every turn of the switch, even with no edit in between', async () => {
    const doc = fresh('ab', false);
    const view = open(doc);
    type(view, 2, 'c');
    doc.review.setTracking(true);
    doc.review.setTracking(false);
    type(view, 3, 'd');
    await undo(view);
    expect(doc.readText('main.tex')).toBe('abc');
  });

  it('undo of a tracked insertion removes its suggestion, redo brings both back', async () => {
    const doc = fresh('The fox.');
    const view = open(doc);
    type(view, 4, 'red ');
    expect(shown(doc)).toEqual([['insert', 'Ada', 'red ']]);
    await undo(view);
    expect(doc.readText('main.tex')).toBe('The fox.');
    expect(doc.review.changes()).toEqual([]);
    await redo(view);
    expect(doc.readText('main.tex')).toBe('The red fox.');
    expect(shown(doc)).toEqual([['insert', 'Ada', 'red ']]);
    // What was redone is a suggestion like any: rejecting it removes it.
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(doc.readText('main.tex')).toBe('The fox.');
  });

  it('undo of a tracked deletion removes its record, redo brings both back', async () => {
    const doc = fresh('The red fox.');
    const view = open(doc);
    backspace(view, 4, 8);
    expect(shown(doc)).toEqual([['delete', 'Ada', 'red ']]);
    await undo(view);
    expect(doc.readText('main.tex')).toBe('The red fox.');
    expect(doc.review.changes()).toEqual([]);
    await redo(view);
    expect(doc.readText('main.tex')).toBe('The fox.');
    expect(shown(doc)).toEqual([['delete', 'Ada', 'red ']]);
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(doc.readText('main.tex')).toBe('The red fox.');
  });

  it('never leaves a record describing text that is not there, whatever is undone after an accept or a reject', async () => {
    for (const step of ['accept', 'reject'] as const) {
      for (const kind of ['insert', 'delete'] as const) {
        const doc = fresh('The red fox.');
        const view = open(doc);
        if (kind === 'insert') type(view, 4, 'big ');
        else backspace(view, 4, 8);
        const id = doc.review.changes()[0]?.id ?? '';
        doc.review[step](id);
        const settled = doc.readText('main.tex');
        await undo(view);
        consistent(doc);
        expect(doc.review.changes(), `${step} ${kind}`).toEqual([]);
        await redo(view);
        consistent(doc);
        expect(doc.review.changes(), `${step} ${kind}`).toEqual([]);
        // Accept and reject are not undone: an undo after one is an undo of the typing, as an ordinary edit.
        if (step === 'reject') expect(doc.readText('main.tex'), kind).toBe(settled);
      }
    }
  });

  it('undo of a tracked deletion another copy has rejected leaves the text once', async () => {
    const doc = fresh('The red fox.');
    const peer = port.decode(doc.encode());
    const view = open(doc);
    backspace(view, 4, 8);
    exchange(doc, peer);
    peer.review.reject(peer.review.changes()[0]?.id ?? '');
    exchange(doc, peer);
    expect(doc.readText('main.tex')).toBe('The red fox.');
    await undo(view);
    exchange(doc, peer);
    for (const d of [doc, peer]) {
      expect(d.readText('main.tex')).toBe('The red fox.');
      expect(d.review.changes()).toEqual([]);
    }
  });

  it('undo of what stayed pending because a reviewer had not seen it removes its suggestion, redo brings both back', async () => {
    for (const verb of ['accept', 'reject'] as const) {
      for (const kind of ['insert', 'delete'] as const) {
        const doc = fresh('one two three');
        const view = open(doc);
        if (kind === 'insert') type(view, 4, 'big ');
        else backspace(view, 6, 8);
        const other = port.decode(doc.encode());
        // Ada goes on while the other copy resolves what it has of the suggestion.
        if (kind === 'insert') type(view, 8, 'fat ');
        else backspace(view, 4, 6);
        other.review[verb](other.review.changes().map((c) => c.id));
        exchange(doc, other);
        exchange(doc, other);
        const pending = [[kind, 'Ada', kind === 'insert' ? 'fat ' : 'tw']];
        const text = doc.readText('main.tex');
        for (const d of [doc, other]) expect(shown(d), `${verb} ${kind}`).toEqual(pending);
        await undo(view);
        exchange(doc, other);
        for (const d of [doc, other]) {
          expect(d.readText('main.tex'), `${verb} ${kind}`).toBe('one two three');
          expect(shown(d), `${verb} ${kind}`).toEqual([]);
          consistent(d);
        }
        await redo(view);
        exchange(doc, other);
        for (const d of [doc, other]) {
          expect(d.readText('main.tex'), `${verb} ${kind}`).toBe(text);
          expect(shown(d), `${verb} ${kind}`).toEqual(pending);
        }
      }
    }
  });

  it('what such an undo took back does not come back as a suggestion when the text is removed with track changes off', async () => {
    const doc = fresh('one two three');
    const view = open(doc);
    backspace(view, 6, 8);
    const other = port.decode(doc.encode());
    backspace(view, 4, 6);
    other.review.accept(other.review.changes().map((c) => c.id));
    exchange(doc, other);
    exchange(doc, other);
    await undo(view);
    doc.review.setTracking(false);
    view.dispatch({ changes: { from: 4, to: 8 }, userEvent: 'delete.selection' });
    exchange(doc, other);
    for (const d of [doc, other]) {
      expect(d.readText('main.tex')).toBe('one three');
      expect(shown(d)).toEqual([]);
    }
  });

  it('undo of an untracked deletion brings a thread back on the other copies too', async () => {
    const doc = fresh('One two three.', false);
    const t = doc.review.startThread('main.tex', { from: 4, to: 7 }, 'Ada', 1, 'two?');
    const peer = port.decode(doc.encode());
    const view = open(doc);
    backspace(view, 3, 7);
    exchange(doc, peer);
    expect(peer.review.threads()[0]?.range).toBeNull();
    await undo(view);
    exchange(doc, peer);
    expect(peer.readText('main.tex')).toBe('One two three.');
    for (const d of [doc, peer]) expect(d.review.threads()).toEqual([expect.objectContaining({ id: t.id, range: { from: 4, to: 7 } })]);
  });

  it('two bound editors on two copies: each sees the other’s suggestions, and the texts end equal', async () => {
    const a = fresh('The cat sat on the mat.');
    const b = port.decode(a.encode());
    const ada = open(a, { author: () => 'Ada' });
    const bob = open(b, { author: () => 'Bob' });
    a.onLocalUpdate((u) => b.applyUpdate(u));
    b.onLocalUpdate((u) => a.applyUpdate(u));
    type(ada, 4, 'big ');
    type(bob, 8, 'black ');
    type(ada, 6, 'x'); // inside her own word
    backspace(bob, 26, 30); // Bob deletes "the "
    type(ada, 0, '> ');
    expect(ada.state.doc.toString()).toBe(bob.state.doc.toString());
    expect(shown(a)).toEqual(shown(b));
    const authors = new Set(a.review.changes().map((c) => c.author));
    expect(authors).toEqual(new Set(['Ada', 'Bob']));
    for (const c of a.review.changes()) {
      const t = textOf(a, c);
      if (c.author === 'Ada') expect(['bixg ', '> ']).toContain(t);
      else expect(['black ', 'the ']).toContain(t);
    }
    // Accepts and rejects on either side, in a mix.
    const ids = a.review.changes().map((c) => c.id);
    a.review.accept(ids[0] ?? '');
    b.review.reject(ids[1] ?? '');
    a.review.reject(ids[2] ?? '');
    b.review.accept(ids.slice(3));
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
    expect(ada.state.doc.toString()).toBe(a.readText('main.tex'));
    expect(bob.state.doc.toString()).toBe(b.readText('main.tex'));
    expect(a.review.changes()).toEqual([]);
    expect(b.review.changes()).toEqual([]);
    // Undo after it all leaves both consistent and equal.
    await undo(ada);
    await undo(bob);
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
    consistent(a);
    consistent(b);
  });

  it('two bound editors on two copies: concurrent typing in one paragraph, then accepts and rejects crossing', () => {
    const a = fresh('Alpha beta gamma.');
    const b = port.decode(a.encode());
    const ada = open(a, { author: () => 'Ada' });
    const bob = open(b, { author: () => 'Bob' });
    // Offline from each other: both type, then exchange.
    type(ada, 6, 'ADA ');
    backspace(ada, 0, 6);
    type(bob, 11, 'BOB ');
    backspace(bob, 11, 15); // his own pending text: no record
    type(bob, 11, 'B ');
    backspace(bob, 13, 18); // "gamma"
    exchange(a, b);
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
    expect(shown(a)).toEqual(shown(b));
    expect(new Set(a.review.changes().map((c) => c.author))).toEqual(new Set(['Ada', 'Bob']));
    // Crossing: each side handles every suggestion at once, a accepts what b rejects and back.
    const ids = a.review.changes().map((c) => c.id);
    a.review.accept(ids.filter((_, i) => i % 2 === 0));
    a.review.reject(ids.filter((_, i) => i % 2 === 1));
    b.review.reject(ids.filter((_, i) => i % 2 === 0));
    b.review.accept(ids.filter((_, i) => i % 2 === 1));
    exchange(a, b);
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
    expect(ada.state.doc.toString()).toBe(bob.state.doc.toString());
    expect([a.review.changes(), b.review.changes()]).toEqual([[], []]);
  });
});

describe('reviewMarksSource', () => {
  it('gives comments, insertions and deletions to draw, with their authors and colors', () => {
    const doc = fresh('The quick brown fox.');
    const ada = open(doc, { author: () => 'Ada' });
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Cy', 1, 'quick?');
    doc.review.startThread('main.tex', { from: 16, to: 19 }, 'Cy', 2, 'gone soon');
    type(ada, 0, 'Oh ');
    backspace(ada, 13, 19); // "brown "
    open(doc, { author: () => 'Bob' });
    const source = reviewMarksSource(doc, 'main.tex');
    const marks: readonly ReviewMark[] = source.marks();
    const ins = doc.review.changes().find((c) => c.kind === 'insert');
    const del = doc.review.changes().find((c) => c.kind === 'delete');
    expect(marks).toEqual([
      { kind: 'insert', id: ins?.id, from: 0, to: 3, author: 'Ada', color: presenceColor('Ada') },
      { kind: 'comment', id: t.id, from: 7, to: 12, author: 'Cy', color: presenceColor('Cy') },
      { kind: 'delete', id: del?.id, from: 13, to: 13, text: 'brown ', author: 'Ada', color: presenceColor('Ada') },
      expect.objectContaining({ kind: 'comment', from: 13, to: 16 }),
    ]);
    // A detached thread is not drawn.
    backspace(ada, 13, 16);
    expect(source.marks().filter((m) => m.kind === 'comment').map((m) => m.id)).toEqual([t.id]);
  });

  it('tells its listeners when marks change, also when they only move with text typed before them', () => {
    const doc = fresh('The quick brown fox.');
    doc.createText('other.tex', 'Other.');
    const view = open(doc, { author: () => 'Ada' });
    doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Cy', 1, 'quick?');
    const source = reviewMarksSource(doc, 'main.tex');
    let calls = 0;
    const off = source.onChange(() => calls++);
    doc.review.setTracking(false);
    type(view, 0, 'A');
    expect(calls).toBe(1);
    expect(source.marks()[0]).toMatchObject({ from: 5, to: 10 });
    doc.review.startThread('main.tex', { from: 0, to: 1 }, 'Cy', 2, 'A?');
    expect(calls).toBe(2);
    doc.review.startThread('other.tex', { from: 0, to: 1 }, 'Cy', 3, 'O?');
    doc.createText('other.tex', 'Changed.');
    expect(calls).toBe(2);
    // The same array while nothing changed.
    expect(source.marks()).toBe(source.marks());
    off();
    type(view, 0, 'B');
    expect(calls).toBe(2);
  });

  it('follows its file through a rename', () => {
    const doc = fresh('The quick brown fox.');
    const source = reviewMarksSource(doc, 'main.tex');
    doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Cy', 1, 'quick?');
    doc.rename('main.tex', 'renamed.tex');
    expect(source.marks()).toEqual([expect.objectContaining({ kind: 'comment', from: 4, to: 9 })]);
  });
});
