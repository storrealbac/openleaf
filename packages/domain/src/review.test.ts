import { describe, expect, it } from 'vitest';
import {
  MAX_COMMENT_LENGTH,
  MAX_DELETED_TEXT_LENGTH,
  MAX_NAME_LENGTH,
  MAX_QUOTE_LENGTH,
  beforeEdit,
  cutText,
  trackEdit,
  type CutFrom,
  type TextEdit,
  type TrackedChange,
} from './review';
import { ReviewModel } from './review.model.test-data';

// The changes given to trackEdit are as they are AFTER the edit (see the top of review.ts).
const ins = (id: string, from: number, to: number, author = 'Ada', at = 1): TrackedChange => ({ id, kind: 'insert', range: { from, to }, author, at });
const del = (id: string, position: number, text: string, author = 'Ada', insertion?: CutFrom): TrackedChange => ({
  id,
  kind: 'delete',
  position,
  text,
  author,
  at: 1,
  ...(insertion ? { insertion } : {}),
});
const typed = (from: number, inserted: string): TextEdit => ({ from, removed: '', inserted });

describe('trackEdit: insertions', () => {
  it('an empty edit gives no op', () => {
    expect(trackEdit([ins('a', 0, 3)], { from: 2, removed: '', inserted: '' }, 'Ada')).toEqual([]);
    expect(trackEdit([], { from: 0, removed: '', inserted: '', before: { cuts: [], atStart: [], atEnd: [] } }, 'Ada')).toEqual([]);
  });

  it('text typed away from every suggestion is a new insertion', () => {
    expect(trackEdit([ins('a', 0, 3)], typed(5, 'xy'), 'Ada')).toEqual([{ op: 'add-insert', range: { from: 5, to: 7 } }]);
    expect(trackEdit([], typed(0, 'x'), 'Ada')).toEqual([{ op: 'add-insert', range: { from: 0, to: 1 } }]);
  });

  it('text typed inside a pending insertion of the same author needs no op: the anchored range already grew', () => {
    // "big" at [4, 7) by Ada; she types "x" at 5: the range is now [4, 8).
    expect(trackEdit([ins('a', 4, 8)], typed(5, 'x'), 'Ada')).toEqual([]);
    // Its first character was deleted, so its start is anchored to a tombstone and text typed there is inside.
    expect(trackEdit([ins('a', 4, 8)], typed(4, 'x'), 'Ada')).toEqual([]);
  });

  it('text typed right after or right before a pending insertion of the same author extends it', () => {
    // Ada's insertion [4, 7); she types at 7: anchors leave the new text out, so the range is still [4, 7).
    expect(trackEdit([ins('a', 4, 7)], typed(7, 'x'), 'Ada')).toEqual([{ op: 'extend-insert', id: 'a', range: { from: 4, to: 8 } }]);
    // She types at 4: the range moved to [5, 8).
    expect(trackEdit([ins('a', 5, 8)], typed(4, 'x'), 'Ada')).toEqual([{ op: 'extend-insert', id: 'a', range: { from: 4, to: 8 } }]);
  });

  it('a pending deletion between the end of an insertion and the new text keeps them apart', () => {
    // Ada inserted [0, 3), then deleted old text after it (position 3), then typed at 3.
    const changes = [ins('a', 0, 3), del('d', 3, 'old')];
    expect(trackEdit(changes, typed(3, 'x'), 'Ada')).toEqual([{ op: 'add-insert', range: { from: 3, to: 4 } }]);
  });

  it("text touching another author's insertion is a new suggestion", () => {
    expect(trackEdit([ins('a', 4, 7, 'Ada')], typed(7, 'x'), 'Bob')).toEqual([{ op: 'add-insert', range: { from: 7, to: 8 } }]);
    expect(trackEdit([ins('a', 5, 8, 'Ada')], typed(4, 'x'), 'Bob')).toEqual([{ op: 'add-insert', range: { from: 4, to: 5 } }]);
  });

  it("text typed inside another author's insertion splits it around the new text, which is its own suggestion", () => {
    // Ada's "abcd" at [0, 4); Bob types "XY" at 2: Ada's range grew to [0, 6).
    expect(trackEdit([ins('a', 0, 6, 'Ada')], typed(2, 'XY'), 'Bob')).toEqual([
      { op: 'split-insert', id: 'a', range: { from: 2, to: 4 } },
      { op: 'add-insert', range: { from: 2, to: 4 } },
    ]);
  });
});

describe('trackEdit: removals', () => {
  it('removed text that lay inside a pending insertion of the same author needs no record', () => {
    // Ada's "abcd" at [0, 4); she deletes "bc": the range is now [0, 2).
    const edit: TextEdit = { from: 1, removed: 'bc', inserted: '', before: { cuts: [{ id: 'a', from: 0, to: 2 }], atStart: [], atEnd: [] } };
    expect(trackEdit([ins('a', 0, 2)], edit, 'Ada')).toEqual([]);
  });

  it('a pending insertion its author empties is removed', () => {
    const edit: TextEdit = { from: 3, removed: 'abc', inserted: '', before: { cuts: [{ id: 'a', from: 0, to: 3 }], atStart: [], atEnd: [] } };
    expect(trackEdit([ins('a', 3, 3)], edit, 'Ada')).toEqual([{ op: 'remove', id: 'a' }]);
  });

  it('removed old text becomes a tracked deletion', () => {
    expect(trackEdit([], { from: 2, removed: 'llo', inserted: '' }, 'Ada')).toEqual([{ op: 'add-delete', position: 2, text: 'llo' }]);
  });

  it('backspace extends a pending deletion of the same author before, forward delete after', () => {
    // "Hello" with "llo" deleted by Ada at 2; Ada backspaces "e" (it was at [1, 2), right before the deletion).
    const back: TextEdit = { from: 1, removed: 'e', inserted: '', before: beforeEdit([del('d', 2, 'llo')], 1, 1) };
    expect(back.before).toEqual({ cuts: [], atStart: [], atEnd: ['d'] });
    expect(trackEdit([del('d', 1, 'llo')], back, 'Ada')).toEqual([{ op: 'extend-delete', id: 'd', text: 'e', side: 'before' }]);
    // "Hello world" with "Hello" deleted at 0; Ada forward-deletes " " at 0.
    const forward: TextEdit = { from: 0, removed: ' ', inserted: '', before: beforeEdit([del('d', 0, 'Hello')], 0, 1) };
    expect(forward.before).toEqual({ cuts: [], atStart: ['d'], atEnd: [] });
    expect(trackEdit([del('d', 0, 'Hello')], forward, 'Ada')).toEqual([{ op: 'extend-delete', id: 'd', text: ' ', side: 'after' }]);
  });

  it("another author's deletion at the same position is not extended", () => {
    const edit: TextEdit = { from: 1, removed: 'e', inserted: '', before: { cuts: [], atStart: [], atEnd: ['d'] } };
    expect(trackEdit([del('d', 1, 'llo', 'Bob')], edit, 'Ada')).toEqual([{ op: 'add-delete', position: 1, text: 'e' }]);
  });

  it('removed text spanning an own insertion and old text is split in order: the old parts become one deletion', () => {
    // Old "abcd" with Ada's "XY" between b and c: "abXYcd", XY at [2, 4). Ada deletes "bXYc" at [1, 5).
    const changes = [ins('x', 2, 4)];
    const before = beforeEdit(changes, 1, 4);
    expect(before).toEqual({ cuts: [{ id: 'x', from: 1, to: 3 }], atStart: [], atEnd: [] });
    expect(trackEdit([ins('x', 1, 1)], { from: 1, removed: 'bXYc', inserted: '', before }, 'Ada')).toEqual([
      { op: 'add-delete', position: 1, text: 'bc' },
      { op: 'remove', id: 'x' },
    ]);
  });

  it("removed text across two authors' insertions and old text: own part goes, the other's part is a deletion cut from it", () => {
    // "ab" + Ada's "XY" + Bob's "PQ" + "cd": "abXYPQcd". Ada deletes "bXYPQc" at [1, 7).
    const changes = [ins('x', 2, 4, 'Ada', 10), ins('p', 4, 6, 'Bob', 20)];
    const before = beforeEdit(changes, 1, 6);
    const after = [ins('x', 1, 1, 'Ada', 10), ins('p', 1, 1, 'Bob', 20)];
    expect(trackEdit(after, { from: 1, removed: 'bXYPQc', inserted: '', before }, 'Ada')).toEqual([
      { op: 'add-delete', position: 1, text: 'b' },
      { op: 'add-delete', position: 1, text: 'PQ', insertion: { id: 'p', author: 'Bob', at: 20 } },
      { op: 'add-delete', position: 1, text: 'c' },
      { op: 'remove', id: 'x' },
      { op: 'remove', id: 'p' },
    ]);
  });

  it("text cut from another author's insertion extends only a deletion cut from that same insertion", () => {
    const fromBob: CutFrom = { id: 'p', author: 'Bob', at: 20 };
    // Bob's "PQR" at [0, 3); Ada deleted "R" (position 2, cut from p); she backspaces "Q".
    const edit: TextEdit = { from: 1, removed: 'Q', inserted: '', before: { cuts: [{ id: 'p', from: 0, to: 1 }], atStart: [], atEnd: ['r', 'old'] } };
    const after = [ins('p', 0, 1, 'Bob', 20), del('old', 1, 'z'), del('r', 1, 'R', 'Ada', fromBob)];
    expect(trackEdit(after, edit, 'Ada')).toEqual([{ op: 'extend-delete', id: 'r', text: 'Q', side: 'before' }]);
    // Old text next to a deletion cut from an insertion is a deletion of its own.
    const old: TextEdit = { from: 1, removed: 'q', inserted: '', before: { cuts: [], atStart: [], atEnd: ['r'] } };
    expect(trackEdit([del('r', 1, 'R', 'Ada', fromBob)], old, 'Ada')).toEqual([{ op: 'add-delete', position: 1, text: 'q' }]);
  });

  it("deleting text that includes a whole pending deletion's position leaves that deletion as it is, between two new ones", () => {
    // "abcd" with "X" deleted by Ada between b and c (position 2). Ada deletes "bc" at [1, 3).
    const before = beforeEdit([del('d', 2, 'X')], 1, 2);
    expect(before).toEqual({ cuts: [], atStart: [], atEnd: [], inside: [1] });
    // Each deletion's characters stay one block, so "b", "X", "c" come back in reading order whatever is rejected first.
    expect(trackEdit([del('d', 1, 'X')], { from: 1, removed: 'bc', inserted: '', before }, 'Ada')).toEqual([
      { op: 'add-delete', position: 1, text: 'b' },
      { op: 'add-delete', position: 1, text: 'c' },
    ]);
    const m = new ReviewModel('abXcd');
    m.edit('Ada', 2, 1, '');
    m.edit('Ada', 1, 2, '');
    expect(m.text()).toBe('ad');
    expect(m.pending().map((c) => (c.kind === 'delete' ? c.text : ''))).toEqual(['b', 'X', 'c']);
    m.reject(m.pending()[2]?.id ?? '');
    m.reject(m.pending()[0]?.id ?? '');
    expect(m.text()).toBe('abcd');
    m.reject(m.pending()[0]?.id ?? '');
    expect(m.text()).toBe('abXcd');
  });

  it('a pending deletion inside the removed text keeps it from extending a deletion beyond', () => {
    // Ada's deletion "q" at 1; inside the removed text [1, 3) another deletion sits at 2.
    const edit: TextEdit = { from: 1, removed: 'xy', inserted: '', before: { cuts: [{ id: 'own', from: 0, to: 1 }], atStart: ['q'], atEnd: [], inside: [1] } };
    expect(trackEdit([ins('own', 1, 1), del('q', 1, 'q'), del('mid', 1, 'm', 'Bob')], edit, 'Ada')).toEqual([
      { op: 'add-delete', position: 1, text: 'y' },
      { op: 'remove', id: 'own' },
    ]);
  });

  it('only the deletion right next to the removed text is extended', () => {
    // Bob's and then Ada's deletion at the end of the removed text: Bob's is next to it, so Ada's is not extended.
    const edit: TextEdit = { from: 1, removed: 'e', inserted: '', before: { cuts: [], atStart: [], atEnd: ['bob', 'ada'] } };
    expect(trackEdit([del('bob', 1, 'x', 'Bob'), del('ada', 1, 'y')], edit, 'Ada')).toEqual([{ op: 'add-delete', position: 1, text: 'e' }]);
  });

  it('without `before`, removed text is taken as old text touching no deletion', () => {
    expect(trackEdit([del('d', 1, 'x')], { from: 1, removed: 'e', inserted: '' }, 'Ada')).toEqual([{ op: 'add-delete', position: 1, text: 'e' }]);
  });
});

describe('trackEdit: replacements', () => {
  it('is its removal, then its insertion', () => {
    // "cat" -> select "a", type "u".
    expect(trackEdit([], { from: 1, removed: 'a', inserted: 'u' }, 'Ada')).toEqual([
      { op: 'add-delete', position: 1, text: 'a' },
      { op: 'add-insert', range: { from: 1, to: 2 } },
    ]);
  });

  it('inside an own insertion it needs no op', () => {
    // Ada's "hello" at [0, 5); she replaces "ll" with "LL": the range is [0, 5) again.
    const edit: TextEdit = { from: 2, removed: 'll', inserted: 'LL', before: { cuts: [{ id: 'a', from: 0, to: 2 }], atStart: [], atEnd: [] } };
    expect(trackEdit([ins('a', 0, 5)], edit, 'Ada')).toEqual([]);
  });

  it('a replacement of a whole own insertion removes it and records the new text', () => {
    const edit: TextEdit = { from: 0, removed: 'hello', inserted: 'x', before: { cuts: [{ id: 'a', from: 0, to: 5 }], atStart: [], atEnd: [] } };
    expect(trackEdit([ins('a', 0, 0)], edit, 'Ada')).toEqual([{ op: 'remove', id: 'a' }, { op: 'add-insert', range: { from: 0, to: 1 } }]);
  });

  it('the deletion a replacement records keeps its insertion apart from an insertion ending there', () => {
    // Ada's "ab" at [0, 2) then old "cd"; she replaces "c" with "X".
    expect(trackEdit([ins('a', 0, 2)], { from: 2, removed: 'c', inserted: 'X' }, 'Ada')).toEqual([
      { op: 'add-delete', position: 2, text: 'c' },
      { op: 'add-insert', range: { from: 2, to: 3 } },
    ]);
  });
});

describe('beforeEdit', () => {
  it('lists the insertions the removed text cuts into and the deletions at its two ends', () => {
    const changes = [ins('a', 0, 3), ins('b', 5, 9), del('s', 2, 'x'), del('e', 6, 'y'), del('in', 4, 'z')];
    expect(beforeEdit(changes, 2, 4)).toEqual({ cuts: [{ id: 'a', from: 0, to: 1 }, { id: 'b', from: 3, to: 4 }], atStart: ['s'], atEnd: ['e'], inside: [2] });
  });

  it('is empty when nothing is removed', () => {
    expect(beforeEdit([ins('a', 0, 3), del('d', 2, 'x')], 2, 0)).toEqual({ cuts: [], atStart: [], atEnd: [] });
  });
});

describe('limits', () => {
  it('are the plan limits', () => {
    expect([MAX_NAME_LENGTH, MAX_COMMENT_LENGTH, MAX_QUOTE_LENGTH, MAX_DELETED_TEXT_LENGTH]).toEqual([200, 10_000, 200, 100_000]);
  });

  it('cutText keeps short text, cuts long text, never inside a surrogate pair', () => {
    expect(cutText('short', 10)).toBe('short');
    expect(cutText('abcdef', 3)).toBe('abc');
    expect(cutText('ab🎉', 3)).toBe('ab');
    expect(cutText('a🎉', 3)).toBe('a🎉');
  });
});

// --- through the reference model: anchors that move as in Yjs ---

/** Ada types `text` one character at a time from `at`. */
function type(m: ReviewModel, author: string, at: number, text: string): void {
  for (let i = 0; i < text.length; i++) m.edit(author, at + i, 0, text.charAt(i));
}

describe('trackEdit through anchored text (Review Focus 1, 2 and 6)', () => {
  it('typing a word gives one tracked insertion, not one per letter', () => {
    const m = new ReviewModel('The cat.');
    type(m, 'Ada', 4, 'big ');
    expect(m.text()).toBe('The big cat.');
    expect(m.pending()).toEqual([ins('i1', 4, 8, 'Ada', 1)]);
  });

  it('backspacing through a sentence gives one tracked deletion holding the sentence in reading order', () => {
    const original = 'Keep this. Drop this sentence.';
    const m = new ReviewModel(original);
    for (let end = original.length; end > 11; end--) m.edit('Ada', end - 1, 1, '');
    expect(m.text()).toBe('Keep this. ');
    expect(m.pending()).toEqual([expect.objectContaining({ kind: 'delete', position: 11, text: 'Drop this sentence.', author: 'Ada' })]);
    // Forward-deleting through it gives the same record.
    const f = new ReviewModel(original);
    for (let i = 11; i < original.length; i++) f.edit('Ada', 11, 1, '');
    expect(f.pending()).toEqual([expect.objectContaining({ kind: 'delete', position: 11, text: 'Drop this sentence.', author: 'Ada' })]);
    m.reject(m.pending()[0]?.id ?? '');
    expect(m.text()).toBe(original);
  });

  it('two people typing in one paragraph: separate suggestions with the right author; accepting one leaves the other', () => {
    const m = new ReviewModel('One two three.');
    type(m, 'Ada', 4, 'and ');
    type(m, 'Bob', 11, ' or');
    expect(m.text()).toBe('One and two or three.');
    const [a, b] = m.pending();
    expect(a).toMatchObject({ kind: 'insert', author: 'Ada', range: { from: 4, to: 8 } });
    expect(b).toMatchObject({ kind: 'insert', author: 'Bob', range: { from: 11, to: 14 } });
    m.accept(a?.id ?? '');
    expect(m.pending()).toEqual([b]);
    expect(m.text()).toBe('One and two or three.');
  });

  it("Bob's word typed inside Ada's pending insertion is his own suggestion, in every order of accept and reject", () => {
    const start = () => {
      const m = new ReviewModel('A B.');
      type(m, 'Ada', 2, 'big red ');
      type(m, 'Bob', 6, 'very ');
      expect(m.text()).toBe('A big very red B.');
      expect(m.pending().map((c) => [c.author, c.kind === 'insert' ? m.text().slice(c.range.from, c.range.to) : ''])).toEqual([
        ['Ada', 'big '],
        ['Bob', 'very '],
        ['Ada', 'red '],
      ]);
      return m;
    };
    const ada = (m: ReviewModel) => m.pending().filter((c) => c.author === 'Ada').map((c) => c.id);
    const bob = (m: ReviewModel) => m.pending().filter((c) => c.author === 'Bob').map((c) => c.id);

    let m = start();
    for (const id of ada(m)) m.accept(id);
    expect(bob(m)).toHaveLength(1);
    for (const id of bob(m)) m.reject(id);
    expect(m.text()).toBe('A big red B.');

    m = start();
    for (const id of ada(m)) m.reject(id);
    expect(m.text()).toBe('A very B.');
    expect(bob(m)).toHaveLength(1);
    for (const id of bob(m)) m.accept(id);
    expect(m.text()).toBe('A very B.');

    m = start();
    for (const id of bob(m)) m.reject(id);
    for (const id of ada(m)) m.reject(id);
    expect(m.text()).toBe('A B.');

    m = start();
    for (const id of bob(m)) m.accept(id);
    for (const id of ada(m)) m.accept(id);
    expect(m.text()).toBe('A big very red B.');
    expect(m.pending()).toEqual([]);
  });

  it("deleting across someone's pending insertion and old text: the old part becomes a deletion, the pending part a deletion cut from it", () => {
    const m = new ReviewModel('Old text here.');
    type(m, 'Bob', 9, 'new ');
    expect(m.text()).toBe('Old text new here.');
    // Ada deletes "text new " ([4, 13)).
    m.edit('Ada', 4, 9, '');
    expect(m.text()).toBe('Old here.');
    expect(m.pending().map((c) => (c.kind === 'delete' ? [c.text, c.insertion?.author ?? null] : c.kind))).toEqual([
      ['text ', null],
      ['new ', 'Bob'],
    ]);
    // Rejecting the deletion of Bob's text makes it Bob's pending insertion again.
    const cut = m.pending().find((c) => c.kind === 'delete' && c.insertion);
    m.reject(cut?.id ?? '');
    expect(m.text()).toBe('Old new here.');
    expect(m.pending().find((c) => c.kind === 'insert')).toMatchObject({ author: 'Bob', range: { from: 4, to: 8 } });
  });

  it("deleting across one's own pending insertion and old text: the pending part just goes", () => {
    const m = new ReviewModel('Old text here.');
    type(m, 'Ada', 9, 'new ');
    m.edit('Ada', 4, 9, '');
    expect(m.text()).toBe('Old here.');
    expect(m.pending()).toEqual([expect.objectContaining({ kind: 'delete', text: 'text ', author: 'Ada' })]);
    m.reject(m.pending()[0]?.id ?? '');
    expect(m.text()).toBe('Old text here.');
  });

  it('a deletion rejected after others typed on both sides comes back between the same neighbours', () => {
    const m = new ReviewModel('abcdef');
    m.edit('Ada', 2, 2, '');
    expect(m.text()).toBe('abef');
    type(m, 'Bob', 2, 'XY');
    type(m, 'Bob', 0, '<');
    expect(m.text()).toBe('<abXYef');
    const d = m.pending().find((c) => c.kind === 'delete');
    m.reject(d?.id ?? '');
    // Text typed at a deletion goes after the deleted text, so "cd" comes back before "XY".
    expect(m.text()).toBe('<abcdXYef');
  });
});
