// A suggestion accepted or rejected on one copy while its author, on another, still adds to it (formal review,
// tracked-changes cx2, cx3, cx4): what the reviewer's copy had not seen becomes a new pending suggestion of the author;
// what it had seen never does. The order is forced by when the copies exchange their changes. The last tests make
// random edits, reviews and exchanges on three copies.
import { describe, expect, it } from 'vitest';
import type { ProjectDocument } from '@core/application';
import type { YjsProjectDocument } from '../src/document';
import { createYjsDocuments } from '../src/index';
import { SETTINGS, random, send, settle, trackedEdit as tracked } from './helpers';

const port = createYjsDocuments();

function fresh(text: string): YjsProjectDocument {
  const doc = port.create(SETTINGS) as YjsProjectDocument;
  doc.createText('main.tex', text);
  doc.review.setTracking(true);
  return doc;
}

const copyOf = (doc: ProjectDocument): YjsProjectDocument => port.decode(doc.encode()) as YjsProjectDocument;

function type(doc: YjsProjectDocument, author: string, from: number, text: string): void {
  for (let i = 0; i < text.length; i++) tracked(doc, author, from + i, 0, text.charAt(i));
}

const shown = (doc: ProjectDocument) =>
  doc.review.changes().map((c) => [c.kind, c.author, c.kind === 'insert' ? doc.readText(c.path).slice(c.range.from, c.range.to) : c.text]);

const only = (doc: ProjectDocument): string => {
  const [c, ...more] = doc.review.changes();
  if (!c || more.length > 0) throw new Error('expected one suggestion');
  return c.id;
};

/** Ada's copy with the pending insertion "big " in "The cat.", and Bob's copy of it. */
function withInsertion(): { ada: YjsProjectDocument; bob: YjsProjectDocument; id: string } {
  const ada = fresh('The cat.');
  type(ada, 'Ada', 4, 'big ');
  const bob = copyOf(ada);
  return { ada, bob, id: only(bob) };
}

/** Ada's copy with her pending deletion of "cd" in "abcdef.", and Bob's copy of it. */
function withDeletion(): { ada: YjsProjectDocument; bob: YjsProjectDocument; id: string } {
  const ada = fresh('abcdef.');
  tracked(ada, 'Ada', 3, 1, '');
  tracked(ada, 'Ada', 2, 1, '');
  const bob = copyOf(ada);
  return { ada, bob, id: only(bob) };
}

describe('a suggestion resolved while its author adds to it', () => {
  it('accepted: what the author typed at its end meanwhile is a new pending suggestion of theirs, on both copies (cx2)', () => {
    const { ada, bob, id } = withInsertion();
    type(ada, 'Ada', 8, 'fat ');
    bob.review.accept(id);
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(d.readText('main.tex')).toBe('The big fat cat.');
      expect(shown(d)).toEqual([['insert', 'Ada', 'fat ']]);
    }
    expect(bob.review.changes()).toEqual(ada.review.changes());
    // A suggestion like any other.
    bob.review.reject(only(bob));
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big cat.', []]);
  });

  it('rejected: what the author typed at its end or start meanwhile stays, pending (cx2)', () => {
    const { ada, bob, id } = withInsertion();
    type(ada, 'Ada', 8, 'fat ');
    tracked(ada, 'Ada', 4, 0, '<');
    bob.review.reject(id);
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(d.readText('main.tex')).toBe('The <fat cat.');
      expect(shown(d)).toEqual([['insert', 'Ada', '<fat ']]);
    }
  });

  it('accepted or rejected: what the author typed inside it meanwhile is pending (cx3)', () => {
    for (const verb of ['accept', 'reject'] as const) {
      const { ada, bob, id } = withInsertion();
      type(ada, 'Ada', 6, 'XY');
      bob.review[verb](id);
      settle(ada, bob);
      for (const d of [ada, bob]) {
        expect(d.readText('main.tex'), verb).toBe(verb === 'accept' ? 'The biXYg cat.' : 'The XYcat.');
        expect(shown(d), verb).toEqual([['insert', 'Ada', 'XY']]);
      }
    }
  });

  it('a deletion accepted: the characters the author removed next to it meanwhile keep a pending deletion each side (cx4)', () => {
    const { ada, bob, id } = withDeletion();
    tracked(ada, 'Ada', 1, 1, ''); // b, before
    tracked(ada, 'Ada', 1, 1, ''); // e, after
    expect(shown(ada)).toEqual([['delete', 'Ada', 'bcde']]);
    bob.review.accept(id);
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(d.readText('main.tex')).toBe('af.');
      expect(shown(d)).toEqual([
        ['delete', 'Ada', 'b'],
        ['delete', 'Ada', 'e'],
      ]);
    }
    // They can still be rejected.
    bob.review.reject(bob.review.changes().map((c) => c.id));
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['abef.', []]);
  });

  it('a deletion rejected: its text is back, and the characters the author removed next to it meanwhile stay pending (cx4)', () => {
    const { ada, bob, id } = withDeletion();
    tracked(ada, 'Ada', 1, 1, '');
    tracked(ada, 'Ada', 1, 1, '');
    bob.review.reject(id);
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(d.readText('main.tex')).toBe('acdf.');
      expect(shown(d)).toEqual([
        ['delete', 'Ada', 'b'],
        ['delete', 'Ada', 'e'],
      ]);
    }
    for (const c of ada.review.changes()) ada.review.reject(c.id);
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['abcdef.', []]);
  });

  it('the same when the resolution reaches the author through a third copy that had their new text already, or by a merge', () => {
    for (const way of ['update', 'merge'] as const) {
      const { ada, bob, id } = withInsertion();
      const cy = copyOf(ada);
      type(ada, 'Ada', 8, 'fat ');
      tracked(ada, 'Ada', 6, 0, 'X');
      bob.review.accept(id);
      send(bob, cy);
      send(ada, cy);
      if (way === 'update') send(cy, ada);
      else ada.merge(cy.encode());
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) {
        expect(d.readText('main.tex'), way).toBe('The biXg fat cat.');
        expect(shown(d), way).toEqual([
          ['insert', 'Ada', 'X'],
          ['insert', 'Ada', 'fat '],
        ]);
      }
    }
  });

  it('the same when the resolution arrives before an earlier change of the reviewer that it builds on', () => {
    const { ada, bob, id } = withInsertion();
    type(ada, 'Ada', 8, 'fat ');
    const updates: Uint8Array[] = [];
    bob.onLocalUpdate((u) => updates.push(u));
    tracked(bob, 'Bob', 0, 0, '% ');
    bob.review.accept(id);
    for (const u of [...updates].reverse()) ada.applyUpdate(u);
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(d.readText('main.tex')).toBe('% The big fat cat.');
      expect(shown(d)).toEqual([
        ['insert', 'Bob', '% '],
        ['insert', 'Ada', 'fat '],
      ]);
    }
  });

  it('once more when the new suggestion is resolved too while the author goes on', () => {
    const { ada, bob, id } = withInsertion();
    type(ada, 'Ada', 8, 'fat ');
    bob.review.accept(id);
    settle(ada, bob);
    type(ada, 'Ada', 12, 'old ');
    bob.review.accept(only(bob));
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(d.readText('main.tex')).toBe('The big fat old cat.');
      expect(shown(d)).toEqual([['insert', 'Ada', 'old ']]);
    }
  });
});

describe('what the reviewer had seen is not pending again', () => {
  it('when everything the author added had reached the reviewer', () => {
    for (const verb of ['accept', 'reject'] as const) {
      const { ada, bob, id } = withInsertion();
      type(ada, 'Ada', 8, 'fat ');
      tracked(ada, 'Ada', 6, 0, 'X');
      send(ada, bob);
      bob.review[verb](id);
      settle(ada, bob);
      for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)], verb).toEqual([verb === 'accept' ? 'The biXg fat cat.' : 'The cat.', []]);
    }
    const { ada, bob, id } = withDeletion();
    tracked(ada, 'Ada', 1, 1, '');
    send(ada, bob);
    bob.review.accept(id);
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['aef.', []]);
  });

  it('when its author resolves their own suggestion, or the suggestion goes another way than by a resolution', () => {
    const { ada, bob, id } = withInsertion();
    type(ada, 'Ada', 8, 'fat ');
    ada.review.accept(id);
    settle(ada, bob);
    expect(shown(ada)).toEqual([]);
    // A copy of a version that does not write down what it had seen: as before, the text stays, with no suggestion.
    const old = withInsertion();
    type(old.ada, 'Ada', 8, 'fat ');
    old.bob.ydoc.getMap('reviewChanges').delete(old.id);
    settle(old.ada, old.bob);
    for (const d of [old.ada, old.bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big fat cat.', []]);
  });

  it('when the author brings back, meanwhile, characters the reviewer knew', () => {
    for (const [from, length] of [
      [5, 2],
      [4, 2],
      [6, 2],
    ] as const) {
      const { ada, bob, id } = withInsertion();
      // Bob strikes out a part of Ada's insertion; Ada has that. Bob accepts the insertion while Ada rejects the deletion.
      tracked(bob, 'Bob', from, length, '');
      settle(ada, bob);
      const cut = ada.review.changes().find((c) => c.kind === 'delete')?.id ?? '';
      bob.review.accept(id);
      ada.review.reject(cut);
      settle(ada, bob);
      for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)], `${from}`).toEqual(['The big cat.', []]);
    }
  });

  it('when a second reviewer, whose resolution arrives later, had seen it', () => {
    const { ada, bob, id } = withInsertion();
    const cy = copyOf(ada);
    type(ada, 'Ada', 8, 'fat ');
    send(ada, cy);
    type(ada, 'Ada', 12, 'old ');
    bob.review.accept(id);
    cy.review.accept(id);
    send(bob, ada);
    expect(shown(ada)).toEqual([['insert', 'Ada', 'fat old ']]);
    send(cy, ada);
    settle(ada, bob, cy);
    for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big fat old cat.', [['insert', 'Ada', 'old ']]]);

    const del = withDeletion();
    const dee = copyOf(del.ada);
    tracked(del.ada, 'Ada', 1, 1, '');
    send(del.ada, dee);
    del.bob.review.accept(del.id);
    dee.review.accept(del.id);
    send(del.bob, del.ada);
    expect(shown(del.ada)).toEqual([['delete', 'Ada', 'b']]);
    send(dee, del.ada);
    settle(del.ada, del.bob, dee);
    for (const d of [del.ada, del.bob, dee]) expect([d.readText('main.tex'), shown(d)]).toEqual(['aef.', []]);
  });
});

describe('who makes the new suggestion', () => {
  it('only the copy that wrote the characters: not another copy of the same author, whatever reaches it', () => {
    const { ada, bob, id } = withInsertion();
    const tab = copyOf(ada);
    // Ada's other tab has recorded edits under her name too, in this same suggestion.
    tracked(tab, 'Ada', 8, 0, 'O');
    settle(ada, bob, tab);
    type(ada, 'Ada', 9, 'fat ');
    tracked(tab, 'Ada', 6, 0, 'X');
    bob.review.accept(id);
    send(ada, tab);
    // Both tabs learn of the acceptance with both edits there, before either hears from the other again.
    send(bob, tab);
    send(bob, ada);
    settle(ada, bob, tab);
    for (const d of [ada, bob, tab]) {
      expect(d.readText('main.tex')).toBe('The biXg Ofat cat.');
      expect(shown(d)).toEqual([
        ['insert', 'Ada', 'X'],
        ['insert', 'Ada', 'fat '],
      ]);
    }

    const del = withDeletion();
    const other = copyOf(del.ada);
    tracked(other, 'Ada', 0, 0, '<');
    settle(del.ada, del.bob, other);
    tracked(del.ada, 'Ada', 2, 1, ''); // b, next to the deletion
    del.bob.review.accept(del.id);
    send(del.ada, other);
    send(del.bob, other);
    settle(del.ada, del.bob, other);
    for (const d of [del.ada, del.bob, other]) {
      expect(shown(d)).toEqual([
        ['insert', 'Ada', '<'],
        ['delete', 'Ada', 'b'],
      ]);
    }
  });

  it('nobody, for text someone else typed inside the suggestion with track changes off', () => {
    const { ada, bob, id } = withInsertion();
    const cy = copyOf(ada);
    tracked(cy, 'Cy', 0, 0, '% ');
    const { text } = cy.textAt('main.tex');
    text.insert(8, 'X');
    bob.review.accept(id);
    send(bob, cy);
    settle(ada, bob, cy);
    for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)]).toEqual(['% The biXg cat.', [['insert', 'Cy', '% ']]]);
  });
});

describe('an insertion accepted while its author removes characters of it', () => {
  it('what the author removed, and the reviewer accepted, is a pending deletion of the author, on both copies', () => {
    const { ada, bob, id } = withInsertion();
    tracked(ada, 'Ada', 6, 1, ''); // g
    tracked(ada, 'Ada', 5, 1, ''); // i
    bob.review.accept(id);
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The b cat.', [['delete', 'Ada', 'ig']]]);
    expect(bob.review.changes()).toEqual(ada.review.changes());
    bob.review.reject(only(bob));
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big cat.', []]);
  });

  it('also when the author removed all of it, or replaced a part', () => {
    const all = withInsertion();
    tracked(all.ada, 'Ada', 4, 4, '');
    all.bob.review.accept(all.id);
    settle(all.ada, all.bob);
    for (const d of [all.ada, all.bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The cat.', [['delete', 'Ada', 'big ']]]);

    const part = withInsertion();
    tracked(part.ada, 'Ada', 5, 2, 'ol');
    part.bob.review.accept(part.id);
    settle(part.ada, part.bob);
    for (const d of [part.ada, part.bob]) {
      expect([d.readText('main.tex'), shown(d)]).toEqual([
        'The bol cat.',
        [
          ['delete', 'Ada', 'ig'],
          ['insert', 'Ada', 'ol'],
        ],
      ]);
    }
  });

  it('not what the reviewer had not seen, or knew to be removed, nor when they rejected it', () => {
    const unseen = withInsertion();
    type(unseen.ada, 'Ada', 8, 'fat ');
    tracked(unseen.ada, 'Ada', 8, 4, '');
    unseen.bob.review.accept(unseen.id);
    settle(unseen.ada, unseen.bob);
    for (const d of [unseen.ada, unseen.bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big cat.', []]);

    const known = withInsertion();
    tracked(known.ada, 'Ada', 5, 2, '');
    send(known.ada, known.bob);
    known.bob.review.accept(known.id);
    settle(known.ada, known.bob);
    for (const d of [known.ada, known.bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The b cat.', []]);

    for (const length of [2, 4]) {
      const rejected = withInsertion();
      tracked(rejected.ada, 'Ada', 4, length, '');
      rejected.bob.review.reject(rejected.id);
      settle(rejected.ada, rejected.bob);
      for (const d of [rejected.ada, rejected.bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The cat.', []]);
    }
  });

  it('not when someone else rejected it as well', () => {
    for (const first of ['bob', 'cy'] as const) {
      const { ada, bob, id } = withInsertion();
      const cy = copyOf(ada);
      tracked(ada, 'Ada', 5, 2, '');
      bob.review.accept(id);
      cy.review.reject(id);
      send(first === 'bob' ? bob : cy, ada);
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)], first).toEqual(['The cat.', []]);
    }
  });

  it('in as many deletions as someone else has between', () => {
    const { ada, bob, id } = withInsertion();
    tracked(bob, 'Bob', 5, 1, ''); // i
    settle(ada, bob);
    tracked(ada, 'Ada', 5, 1, ''); // g
    tracked(ada, 'Ada', 4, 1, ''); // b
    bob.review.accept(id);
    settle(ada, bob);
    for (const d of [ada, bob]) {
      expect(shown(d)).toEqual([
        ['delete', 'Ada', 'b'],
        ['delete', 'Bob', 'i'],
        ['delete', 'Ada', 'g'],
      ]);
    }
    bob.review.reject(bob.review.changes().map((c) => c.id));
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big cat.', []]);
  });

  it('by the copy that removed them alone, once', () => {
    const { ada, bob, id } = withInsertion();
    const tab = copyOf(ada);
    tracked(tab, 'Ada', 0, 0, '<');
    settle(ada, bob, tab);
    tracked(ada, 'Ada', 6, 2, '');
    bob.review.accept(id);
    send(ada, tab);
    send(bob, tab);
    send(bob, ada);
    settle(ada, bob, tab);
    for (const d of [ada, bob, tab]) {
      expect(shown(d)).toEqual([
        ['insert', 'Ada', '<'],
        ['delete', 'Ada', 'ig'],
      ]);
    }
  });
});

describe('an insertion resolved while someone else types inside it', () => {
  it('is resolved whole: only what they typed is pending', () => {
    for (const verb of ['accept', 'reject'] as const) {
      const { ada, bob, id } = withInsertion();
      const cy = copyOf(ada);
      tracked(cy, 'Cy', 6, 0, 'X');
      bob.review[verb](id);
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)], verb).toEqual([verb === 'accept' ? 'The biXg cat.' : 'The Xcat.', [['insert', 'Cy', 'X']]]);
    }
  });

  it('but the part after it stays pending when the reviewer knew of it and resolved the part before', () => {
    const { ada, bob, id } = withInsertion();
    const cy = copyOf(ada);
    tracked(cy, 'Cy', 6, 0, 'X');
    send(cy, bob);
    bob.review.accept(id);
    settle(ada, bob, cy);
    for (const d of [ada, bob, cy]) {
      expect(shown(d)).toEqual([
        ['insert', 'Cy', 'X'],
        ['insert', 'Ada', 'g '],
      ]);
    }
  });

  it('and so does what the author typed in that part meanwhile', () => {
    for (const way of ['Bob tells her', 'Cy tells her', 'Cy had it already']) {
      const { ada, bob, id } = withInsertion();
      const cy = copyOf(ada);
      tracked(cy, 'Cy', 6, 0, 'X');
      tracked(ada, 'Ada', 7, 0, 'Y');
      bob.review.accept(id);
      if (way === 'Cy had it already') send(ada, cy);
      if (way !== 'Bob tells her') {
        send(bob, cy);
        send(cy, ada);
      }
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) {
        expect(d.readText('main.tex'), way).toBe('The biXgY cat.');
        expect(shown(d), way).toEqual([
          ['insert', 'Cy', 'X'],
          ['insert', 'Ada', 'Y'],
        ]);
      }
    }
  });

  it('a deletion cut from that part is then one of accepted text', () => {
    const { ada, bob, id } = withInsertion();
    tracked(bob, 'Bob', 6, 1, ''); // g, cut from Ada's insertion
    settle(ada, bob);
    const cy = copyOf(ada);
    tracked(cy, 'Cy', 5, 0, 'X');
    bob.review.accept(id);
    settle(ada, bob, cy);
    for (const d of [ada, bob, cy]) {
      expect(d.review.changes().map((c) => [c.kind, c.author, c.kind === 'delete' ? c.insertion : undefined])).toEqual([
        ['insert', 'Cy', undefined],
        ['delete', 'Bob', undefined],
      ]);
    }
    bob.review.reject(bob.review.changes().map((c) => c.id));
    settle(ada, bob, cy);
    for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The big cat.', []]);
  });
});

describe('an insertion that someone types inside of while its author types at its ends', () => {
  /** Yjs keeps the write of the higher client id: either may be the one that is not kept. */
  const IDS = [
    [5, 9],
    [9, 5],
  ] as const;

  for (const [a, c] of IDS) {
    it(`leaves each with their own text pending, once (clients ${a} and ${c})`, () => {
      const { ada, bob } = withInsertion();
      const cy = copyOf(ada);
      ada.ydoc.clientID = a;
      cy.ydoc.clientID = c;
      tracked(cy, 'Cy', 6, 0, 'X');
      type(ada, 'Ada', 8, 'fat ');
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) {
        expect(d.readText('main.tex')).toBe('The biXg fat cat.');
        const pending = shown(d);
        expect(pending.filter((x) => x[1] === 'Cy')).toEqual([['insert', 'Cy', 'X']]);
        expect(pending.filter((x) => x[1] === 'Ada').map((x) => x[2]).join('|').replace('g |fat', 'g fat')).toBe('bi|g fat ');
      }
      // Rejecting the one leaves the other's.
      bob.review.reject(bob.review.changes().filter((x) => x.author === 'Ada').map((x) => x.id));
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The Xcat.', [['insert', 'Cy', 'X']]]);
    });

    it(`the same when a reviewer accepts it meanwhile, having seen neither (clients ${a} and ${c})`, () => {
      for (const way of ['Cy first', 'Bob first', 'at once'] as const) {
        const { ada, bob, id } = withInsertion();
        const cy = copyOf(ada);
        ada.ydoc.clientID = a;
        cy.ydoc.clientID = c;
        tracked(cy, 'Cy', 6, 0, 'X');
        type(ada, 'Ada', 8, 'fat ');
        bob.review.accept(id);
        if (way === 'Cy first') send(cy, ada);
        if (way === 'Bob first') send(bob, ada);
        if (way === 'at once') {
          send(bob, cy);
          send(cy, ada);
        }
        settle(ada, bob, cy);
        for (const d of [ada, bob, cy]) {
          expect(d.readText('main.tex'), way).toBe('The biXg fat cat.');
          expect(shown(d), way).toEqual([
            ['insert', 'Cy', 'X'],
            ['insert', 'Ada', 'fat '],
          ]);
        }
      }
    });

    it(`the same when the author goes on at its end in two windows (clients ${a} and ${c})`, () => {
      const { ada, bob } = withInsertion();
      const tab = copyOf(ada);
      ada.ydoc.clientID = a;
      tab.ydoc.clientID = c;
      type(tab, 'Ada', 8, 'one ');
      type(ada, 'Ada', 8, 'two ');
      settle(ada, bob, tab);
      for (const d of [ada, bob, tab]) {
        expect(shown(d).map((x) => x[2]).join('')).toBe(d.readText('main.tex').slice(4, -4));
      }
    });

    it(`a reviewer who had the author's text in no suggestion has not decided it (clients ${a} and ${c})`, () => {
      const { ada, bob } = withInsertion();
      const cy = copyOf(ada);
      ada.ydoc.clientID = a;
      cy.ydoc.clientID = c;
      tracked(cy, 'Cy', 6, 0, 'X');
      type(ada, 'Ada', 8, 'fat ');
      // Bob hears of both before they hear of each other, and accepts what the first suggestion is then.
      send(ada, bob);
      send(cy, bob);
      const first = bob.review.changes()[0];
      const saw = first?.kind === 'insert' ? bob.readText('main.tex').slice(first.range.from, first.range.to) : '';
      bob.review.accept(first?.id ?? '');
      send(bob, ada);
      settle(ada, bob, cy);
      const pending = shown(ada).filter((x) => x[1] === 'Ada').map((x) => x[2]).join('');
      expect(pending.includes('fat '), saw).toBe(!saw.includes('fat '));
      for (const d of [bob, cy]) expect(shown(d)).toEqual(shown(ada));
    });

    it(`and nothing twice when one of them was decided before the other is known (clients ${a} and ${c})`, () => {
      const { ada, bob } = withInsertion();
      const cy = copyOf(ada);
      ada.ydoc.clientID = a;
      cy.ydoc.clientID = c;
      type(ada, 'Ada', 8, 'fat ');
      settle(ada, bob);
      tracked(cy, 'Cy', 6, 0, 'X');
      bob.review.accept(only(bob));
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), shown(d)]).toEqual(['The biXg fat cat.', [['insert', 'Cy', 'X']]]);
      // Split again later: what was decided is not asked again.
      tracked(ada, 'Ada', 9, 0, 'Y');
      settle(ada, bob, cy);
      tracked(cy, 'Cy', 5, 0, 'W');
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) {
        expect(shown(d)).toEqual([
          ['insert', 'Cy', 'W'],
          ['insert', 'Cy', 'X'],
          ['insert', 'Ada', 'Y'],
        ]);
      }
    });
  }
});

// --- random ---

const SEED = 20261201;
const RUNS = 400;

const ORIGINAL = 'abcdefghijkl';

describe('random edits, reviews and exchanges on three copies', () => {
  it(`every character the author added or removed is pending once, or was in a suggestion that a reviewer resolved having seen it there (seed ${SEED}, ${RUNS} runs)`, () => {
    const rand = random(SEED);
    const int = (n: number) => Math.floor(rand() * n);
    const pick = <T,>(list: readonly T[]): T | undefined => list[int(list.length)];
    let late = 0;
    let checked = 0;
    for (let run = 0; run < RUNS; run++) {
      const ada = fresh(ORIGINAL);
      const docs = [ada, copyOf(ada), copyOf(ada)];
      // Every copy has recorded edits as Ada (she has three tabs open): her name does not tell which copy wrote a character.
      for (const d of docs) {
        tracked(d, 'Ada', 0, 0, '0');
        d.review.accept(only(d));
      }
      settle(...docs);
      const script: string[] = [];
      // Every character typed is a new one, so a character is known by itself.
      let next = 0x4e00;
      const removed = new Set<string>();
      const seen = { accepted: new Set<string>(), rejected: new Set<string>(), struck: new Set<string>(), back: new Set<string>() };

      const edit = () => {
        const text = ada.readText('main.tex');
        const mine = ada.review.changes().filter((c) => c.kind === 'insert');
        const kind = int(5);
        const target = pick(mine);
        if (kind <= 1 && target?.kind === 'insert') {
          // At the end, at the start or inside a suggestion of hers.
          const at = pick([target.range.from, target.range.to, target.range.to, target.range.from + int(target.range.to - target.range.from + 1)]) ?? 0;
          const ch = String.fromCharCode(next++);
          script.push(`type ${at} ${ch}`);
          tracked(ada, 'Ada', at, 0, ch);
        } else if (kind === 2) {
          const at = int(text.length + 1);
          const ch = String.fromCharCode(next++);
          script.push(`type ${at} ${ch}`);
          tracked(ada, 'Ada', at, 0, ch);
        } else {
          // An old character, often next to a deletion of hers, or one she typed, pending or accepted.
          const deletion = pick(ada.review.changes().filter((c) => c.kind === 'delete'));
          const wanted = deletion?.kind === 'delete' && int(3) > 0 ? pick([deletion.position - 1, deletion.position]) : int(text.length);
          if (wanted === undefined || wanted < 0 || wanted >= text.length || text.charAt(wanted) === '0') return;
          // Not one brought back before: two people may bring it back at once, and then one of the two copies of it goes.
          if (seen.back.has(text.charAt(wanted))) return;
          script.push(`remove ${wanted} ${text.charAt(wanted)}`);
          removed.add(text.charAt(wanted));
          tracked(ada, 'Ada', wanted, 1, '');
        }
      };
      const review = () => {
        // The author reviews too, now and then.
        const who = int(6) === 0 ? 0 : 1 + int(2);
        const doc = docs[who] ?? ada;
        const c = pick(doc.review.changes());
        if (!c) return;
        const verb = int(2) === 0 ? 'accept' : 'reject';
        const chars = new Set(c.kind === 'insert' ? doc.readText('main.tex').slice(c.range.from, c.range.to) : c.text);
        script.push(`${who} ${verb} ${c.kind} ${[...chars].join('')}`);
        const into = c.kind === 'delete' ? (verb === 'accept' ? seen.struck : seen.back) : verb === 'accept' ? seen.accepted : seen.rejected;
        for (const ch of chars) into.add(ch);
        if (verb === 'accept') doc.review.accept(c.id);
        else doc.review.reject(c.id);
      };
      const exchange = () => {
        const from = int(3);
        const to = (from + 1 + int(2)) % 3;
        const a = docs[from];
        const b = docs[to];
        if (!a || !b) return;
        script.push(`${from} -> ${to}`);
        if (int(4) === 0) b.merge(a.encode());
        else send(a, b);
      };
      for (let i = 0; i < 40; i++) {
        const k = int(8);
        if (k <= 3) edit();
        else if (k <= 5) review();
        else exchange();
      }
      const before = new Set(ada.review.changes().map((c) => c.id));
      settle(...docs);
      late += ada.review.changes().filter((c) => !before.has(c.id)).length;

      try {
        const text = ada.readText('main.tex');
        for (const d of docs) {
          expect(d.readText('main.tex')).toBe(text);
          expect(d.review.changes()).toEqual(ada.review.changes());
        }
        const inserted: string[] = [];
        const deleted: string[] = [];
        for (const c of ada.review.changes()) {
          expect(c.author).toBe('Ada');
          if (c.kind === 'insert') inserted.push(...text.slice(c.range.from, c.range.to));
          else deleted.push(...c.text);
        }
        // Pending once, and only what is there (an insertion) or is not (a deletion).
        expect(new Set(inserted).size).toBe(inserted.length);
        expect(new Set(deleted).size).toBe(deleted.length);
        for (const ch of deleted) expect(text.includes(ch), `${ch} is pending as deleted`).toBe(false);
        for (let code = 0x4e00; code < next; code++) {
          const ch = String.fromCharCode(code);
          checked++;
          if (deleted.includes(ch)) expect([seen.accepted.has(ch), seen.struck.has(ch)], `${ch} is pending as deleted, accepted as text, accepted as deleted`).toEqual([true, false]);
          else if (!text.includes(ch)) expect(seen.rejected.has(ch) || seen.struck.has(ch) || (removed.has(ch) && !seen.accepted.has(ch)), `${ch} went with nobody who saw it go`).toBe(true);
          else if (!inserted.includes(ch)) expect(seen.accepted.has(ch), `${ch} is text with no acceptance that saw it`).toBe(true);
          else expect(seen.accepted.has(ch) || seen.rejected.has(ch), `${ch} is pending though a reviewer saw it`).toBe(false);
        }
        for (const ch of ORIGINAL) {
          checked++;
          if (text.includes(ch)) continue;
          if (deleted.includes(ch)) expect(seen.struck.has(ch), `${ch} is pending though a reviewer saw it removed`).toBe(false);
          else expect(seen.struck.has(ch) || seen.rejected.has(ch), `${ch} is gone with no acceptance that saw it`).toBe(true);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`run ${run}: ${message}\n--- script ---\n${script.join('\n')}`, { cause: error });
      }
    }
    // The generator does make what it is about.
    expect(checked).toBeGreaterThan(RUNS * 10);
    expect(late).toBeGreaterThan(RUNS / 4);
  });

  it(`every character typed is in a pending suggestion of who typed it, wherever three people type (seed ${SEED + 2}, ${RUNS} runs)`, () => {
    const rand = random(SEED + 2);
    const int = (n: number) => Math.floor(rand() * n);
    for (let run = 0; run < RUNS; run++) {
      const first = fresh('0');
      const docs = [first, copyOf(first), copyOf(first)];
      const names = ['Ada', int(3) === 0 ? 'Ada' : 'Bob', 'Cy'];
      const by = new Map<string, string>();
      const script: string[] = [];
      let next = 0x4e00;
      for (let i = 0; i < 30; i++) {
        const who = int(3);
        const doc = docs[who] ?? first;
        const name = names[who] ?? '';
        if (int(3) > 0) {
          const length = doc.readText('main.tex').length;
          // Often at an end of a suggestion of theirs, or inside someone's.
          const changes = doc.review.changes();
          const c = changes[int(changes.length)];
          const at = c?.kind === 'insert' && int(4) > 0 ? ([c.range.to, c.range.to, c.range.from, c.range.from + int(c.range.to - c.range.from + 1)][int(4)] ?? 0) : int(length + 1);
          const ch = String.fromCharCode(next++);
          by.set(ch, name);
          script.push(`${who} types ${ch} at ${at}`);
          tracked(doc, name, at, 0, ch);
        } else {
          const to = (who + 1 + int(2)) % 3;
          script.push(`${who} -> ${to}`);
          send(doc, docs[to] ?? first);
        }
      }
      settle(...docs);
      try {
        const text = first.readText('main.tex');
        for (const d of docs) expect([d.readText('main.tex'), d.review.changes()]).toEqual([text, first.review.changes()]);
        for (const [ch, name] of by) {
          const at = text.indexOf(ch);
          const covers = first.review.changes().some((c) => c.kind === 'insert' && c.author === name && c.range.from <= at && at < c.range.to);
          expect(covers, `${ch} of ${name} is in no suggestion of theirs`).toBe(true);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`run ${run}: ${message}\n--- script ---\n${script.join('\n')}`, { cause: error });
      }
    }
  });

  it(`the copies end alike when everyone edits and reviews (seed ${SEED + 1}, ${RUNS} runs)`, () => {
    const rand = random(SEED + 1);
    const int = (n: number) => Math.floor(rand() * n);
    for (let run = 0; run < RUNS; run++) {
      const first = fresh(ORIGINAL);
      const docs = [first, copyOf(first), copyOf(first)];
      const names = ['Ada', 'Bob', int(2) === 0 ? 'Ada' : 'Cy'];
      for (let i = 0; i < 40; i++) {
        const who = int(3);
        const doc = docs[who] ?? first;
        const name = names[who] ?? '';
        const length = doc.readText('main.tex').length;
        const k = int(11);
        if (k < 3) {
          tracked(doc, name, int(length + 1), 0, 'xyz'.slice(0, 1 + int(3)));
        } else if (k < 5 && length > 0) {
          const from = int(length);
          tracked(doc, name, from, 1 + int(Math.min(3, length - from)), int(3) === 0 ? 'r' : '');
        } else if (k < 7) {
          const changes = doc.review.changes();
          const c = changes[int(changes.length)];
          if (c) doc.review[int(2) === 0 ? 'reject' : 'accept'](c.id);
        } else if (k === 7 && length > 1) {
          const from = int(length - 1);
          doc.review.startThread('main.tex', { from, to: from + 1 + int(Math.min(3, length - from)) }, name, i, 'here?');
        } else {
          send(doc, docs[(who + 1 + int(2)) % 3] ?? first);
        }
      }
      settle(...docs);
      for (const d of [...docs, copyOf(first)]) {
        expect(d.readText('main.tex'), `run ${run}`).toBe(first.readText('main.tex'));
        expect(d.review.threads(), `run ${run}`).toEqual(first.review.threads());
        expect(d.review.changes(), `run ${run}`).toEqual(first.review.changes());
      }
    }
  });
});
