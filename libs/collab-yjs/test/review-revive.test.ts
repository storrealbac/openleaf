// A deletion rejected on two or more copies at once, each with the characters it had of it: every character that was
// brought back somewhere is in the text once, on every copy, in whatever order the copies meet. Yjs orders concurrent
// writes by client id, so the two orders of the ids are forced too.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { YjsProjectDocument } from '../src/document';
import { createYjsDocuments } from '../src/index';
import { SETTINGS, random, send, settle, trackedEdit as tracked, ytext } from './helpers';

const port = createYjsDocuments();

function fresh(text: string): YjsProjectDocument {
  const doc = port.create(SETTINGS) as YjsProjectDocument;
  doc.createText('main.tex', text);
  doc.review.setTracking(true);
  return doc;
}

const copyOf = (doc: YjsProjectDocument): YjsProjectDocument => port.decode(doc.encode()) as YjsProjectDocument;

const rejectAll = (doc: YjsProjectDocument): void => doc.review.reject(doc.review.changes().map((c) => c.id));

/** Ada's deletion "bcd" in "abcdef.", of which Bob's copy has only one character; a comment on "cd". */
function split(adaClient: number, bobClient: number, has: 'b' | 'c' | 'd' = 'c'): { ada: YjsProjectDocument; bob: YjsProjectDocument; thread: string } {
  const ada = fresh('abcdef.');
  const thread = ada.review.startThread('main.tex', { from: 2, to: 4 }, 'Cy', 1, 'cd?').id;
  const remove = (ch: string): void => tracked(ada, 'Ada', ada.readText('main.tex').indexOf(ch), 1, '');
  remove(has);
  const bob = copyOf(ada);
  ada.ydoc.clientID = adaClient;
  bob.ydoc.clientID = bobClient;
  for (const ch of has === 'b' ? 'cd' : has === 'c' ? 'bd' : 'cb') remove(ch);
  return { ada, bob, thread };
}

const IDS = [
  [5, 9],
  [9, 5],
] as const;

type Meeting = (ada: YjsProjectDocument, bob: YjsProjectDocument) => void;
const MEETINGS: Record<string, Meeting> = {
  'Ada hears first': (ada, bob) => send(bob, ada),
  'Bob hears first': (ada, bob) => send(ada, bob),
  'both at once': (ada, bob) => {
    const toBob = ada.updateSince(bob.stateVector());
    const toAda = bob.updateSince(ada.stateVector());
    bob.applyUpdate(toBob);
    ada.applyUpdate(toAda);
  },
  'by a merge': (ada, bob) => bob.merge(ada.encode()),
};

describe('a deletion rejected on two copies at once with different characters of it', () => {
  for (const [a, b] of IDS) {
    for (const [name, meet] of Object.entries(MEETINGS)) {
      it(`is in the text once (${name}, clients ${a} and ${b})`, () => {
        for (const has of ['b', 'c', 'd'] as const) {
          const { ada, bob, thread } = split(a, b, has);
          rejectAll(ada);
          rejectAll(bob);
          meet(ada, bob);
          settle(ada, bob);
          for (const d of [ada, bob, copyOf(ada)]) {
            expect(d.readText('main.tex'), has).toBe('abcdef.');
            expect(d.review.changes(), has).toEqual([]);
            expect(d.review.threads().find((t) => t.id === thread)?.range, has).toEqual({ from: 2, to: 4 });
          }
        }
      });
    }
  }

  it('is in the text once on three copies that had three different parts of it', () => {
    for (const ids of [
      [1, 2, 3],
      [1, 3, 2],
      [2, 1, 3],
      [2, 3, 1],
      [3, 1, 2],
      [3, 2, 1],
    ] as const) {
      for (const first of [0, 1, 2]) {
        const ada = fresh('abcdefgh.');
        tracked(ada, 'Ada', 3, 1, ''); // d
        const bob = copyOf(ada);
        tracked(ada, 'Ada', 2, 2, ''); // c and e
        const cy = copyOf(ada);
        tracked(ada, 'Ada', 1, 2, ''); // b and f
        const docs = [ada, bob, cy];
        for (const [i, d] of docs.entries()) d.ydoc.clientID = 10 + (ids[i] ?? 0);
        for (const d of docs) rejectAll(d);
        const hub = docs[first] ?? ada;
        for (const d of docs) if (d !== hub) send(d, hub);
        settle(...docs);
        for (const d of [...docs, copyOf(bob)]) expect([d.readText('main.tex'), d.review.changes()], `${ids.join()} ${first}`).toEqual(['abcdefgh.', []]);
      }
    }
  });

  it('is in the text once when the copy that rejected it is closed, or reopened, before the two meet', () => {
    for (const [a, b] of IDS) {
      for (const whole of [true, false]) {
        const { ada, bob } = split(a, b);
        if (whole) settle(ada, bob); // the same characters on both
        rejectAll(ada);
        const saved = ada.encode();
        rejectAll(bob);
        // Ada never comes back: Bob reads what she saved.
        const alone = copyOf(bob);
        alone.merge(saved);
        bob.merge(saved);
        for (const d of [bob, alone, copyOf(bob)]) expect(d.readText('main.tex'), `${a} ${whole}`).toBe('abcdef.');
        // Or she does, under a new client id.
        const again = port.decode(saved) as YjsProjectDocument;
        settle(again, bob, alone);
        for (const d of [again, bob, alone]) expect(d.readText('main.tex'), `${a} ${whole}`).toBe('abcdef.');
      }
    }
  });

  it('is in the text once when what one copy brought back was removed and brought back again, on two copies', () => {
    for (const [a, b] of IDS) {
      const ada = fresh('abc.');
      tracked(ada, 'Ada', 1, 1, '');
      const [bob, cy] = [copyOf(ada), copyOf(ada)];
      for (const [i, d] of [ada, bob, cy].entries()) d.ydoc.clientID = [a, b, 7][i] ?? 0;
      rejectAll(ada);
      rejectAll(bob);
      // Ada's "b" is removed again, rejected on her copy and on Cy's, and then removed on hers once more.
      tracked(ada, 'Ada', 1, 1, '');
      send(ada, cy);
      rejectAll(ada);
      rejectAll(cy);
      tracked(ada, 'Ada', 1, 1, '');
      send(ada, bob);
      send(cy, bob);
      expect(bob.readText('main.tex'), `${a}`).toBe('abc.');
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy, copyOf(cy)]) expect(d.readText('main.tex'), `${a}`).toBe('abc.');
    }
  });

  it('keeps the characters a copy of an earlier version left in the text, whichever client id they have', () => {
    for (const [a, b] of IDS) {
      const { ada, bob } = split(a, b);
      rejectAll(ada);
      rejectAll(bob);
      // What an earlier version on Ada's side did when it heard of Bob's rejection: it removed her "c" and kept his.
      ytext(ada, 'main.tex').delete(2, 1);
      send(ada, bob);
      for (const d of [bob, copyOf(bob)]) expect([...d.readText('main.tex')].sort().join(''), `${a}`).toBe('.abcdef');
    }
  });
});

describe('comments and suggestions after that', () => {
  it('are the same on a copy that was there and on one opened later, when the character is removed again on both', () => {
    for (const [a, b] of IDS) {
      const { ada, bob, thread } = split(a, b);
      rejectAll(ada);
      rejectAll(bob);
      // Ada removes her "c" again before she hears of Bob's; his is the one in the text then, until he removes it too.
      tracked(ada, 'Ada', 2, 1, '');
      settle(ada, bob);
      tracked(bob, 'Bob', bob.readText('main.tex').indexOf('c'), 1, '');
      settle(ada, bob);
      const later = copyOf(bob);
      expect(later.readText('main.tex')).toBe('abdef.');
      expect(later.review.threads().map((t) => t.id)).toEqual([thread]);
      for (const d of [ada, bob]) {
        expect(d.review.threads(), `${a}`).toEqual(later.review.threads());
        expect(d.review.changes(), `${a}`).toEqual(later.review.changes());
      }
    }
  });
});

describe("someone else's pending deletion of characters that a rejection brings back", () => {
  const deletions = (doc: YjsProjectDocument) => doc.review.changes().map((c) => [c.kind, c.author, c.kind === 'delete' ? c.text : '']);
  /** Ada and Bob both delete "two " before they meet. */
  function both(): { ada: YjsProjectDocument; bob: YjsProjectDocument } {
    const ada = fresh('one two three');
    const bob = copyOf(ada);
    tracked(ada, 'Ada', 4, 4, '');
    tracked(bob, 'Bob', 4, 4, '');
    return { ada, bob };
  }
  const rejectAdas = (doc: YjsProjectDocument): void => doc.review.reject(doc.review.changes().filter((c) => c.author === 'Ada').map((c) => c.id));

  for (const order of ['before', 'after'] as const) {
    it(`stays listed, on every copy, until it is accepted or rejected, which changes nothing (Bob's arrives ${order} the rejection)`, () => {
      for (const verb of ['accept', 'reject'] as const) {
        const { ada, bob } = both();
        if (order === 'before') settle(ada, bob);
        rejectAdas(ada);
        settle(ada, bob);
        for (const d of [ada, bob, copyOf(ada)]) {
          expect(d.readText('main.tex')).toBe('one two three');
          expect(deletions(d)).toEqual([['delete', 'Bob', 'two ']]);
        }
        const c = bob.review.changes()[0]?.id ?? '';
        bob.review[verb](c);
        settle(ada, bob);
        for (const d of [ada, bob, copyOf(ada)]) expect([d.readText('main.tex'), deletions(d)], verb).toEqual(['one two three', []]);
      }
    });
  }

  it('never comes back by itself: decided once, it is gone also when the characters are removed with track changes off', () => {
    const { ada, bob } = both();
    settle(ada, bob);
    rejectAdas(ada);
    settle(ada, bob);
    expect(deletions(ada)).toHaveLength(1);
    rejectAll(ada);
    ytext(ada, 'main.tex').delete(4, 4);
    settle(ada, bob);
    for (const d of [ada, bob, copyOf(bob)]) expect([d.readText('main.tex'), deletions(d)]).toEqual(['one three', []]);
  });

  it('loses nothing of what its author is adding to it at that moment', () => {
    for (const [a, b] of IDS) {
      const ada = fresh('one two three');
      const bob = copyOf(ada);
      tracked(ada, 'Ada', 4, 4, '');
      tracked(bob, 'Bob', 6, 4, '');
      settle(ada, bob);
      const cy = copyOf(ada);
      bob.ydoc.clientID = a;
      cy.ydoc.clientID = b;
      rejectAdas(cy);
      tracked(bob, 'Bob', bob.readText('main.tex').indexOf('ree'), 1, '');
      settle(ada, bob, cy);
      for (const d of [ada, bob, cy]) expect([d.readText('main.tex'), deletions(d)], `${a}`).toEqual(['one two ee', [['delete', 'Bob', 'o thr']]]);
    }
  });

  it('keeps the characters it shares with the rejected one, as it was made', () => {
    const ada = fresh('one two three');
    const bob = copyOf(ada);
    tracked(ada, 'Ada', 4, 4, '');
    tracked(bob, 'Bob', 6, 4, '');
    settle(ada, bob);
    rejectAdas(bob);
    settle(ada, bob);
    for (const d of [ada, bob, copyOf(ada)]) expect([d.readText('main.tex'), deletions(d)]).toEqual(['one two ree', [['delete', 'Bob', 'o th']]]);
    rejectAll(ada);
    settle(ada, bob);
    for (const d of [ada, bob]) expect([d.readText('main.tex'), deletions(d)]).toEqual(['one two three', []]);
  });
});

// --- random ---

const SEED = 20261202;
const RUNS = 400;
const ORIGINAL = 'abcdefghijkl';

describe('random deletions and rejections on three copies', () => {
  it(`no character brought back by someone is missing at the end, and none is there twice (seed ${SEED}, ${RUNS} runs)`, () => {
    const rand = random(SEED);
    const int = (n: number) => Math.floor(rand() * n);
    let crossed = 0;
    for (let run = 0; run < RUNS; run++) {
      const first = fresh(ORIGINAL);
      const docs = [first, copyOf(first), copyOf(first)];
      const script: string[] = [];
      /** Each copy's undo, as the editor binding has it. */
      const undoOf = (doc: YjsProjectDocument): Y.UndoManager => {
        const { text } = doc.textAt('main.tex');
        const um = new Y.UndoManager([text, doc.review.changesType], { trackedOrigins: new Set(['editor']), captureTimeout: 0 });
        um.on('stack-item-popped', ({ stackItem }: { stackItem: { deletions: Y.Transaction['deleteSet'] } }) => doc.review.noteRedone(text, stackItem.deletions));
        return um;
      };
      const undo = docs.map(undoOf);
      /** How often each character was brought back. */
      const back = new Map<string, number>();
      /** Removed again by someone who had it back: it may be missing. */
      const again = new Set<string>();
      for (let i = 0; i < 30; i++) {
        const who = int(3);
        const doc = docs[who] ?? first;
        const text = doc.readText('main.tex');
        const k = int(14);
        if (k < 4 && text.length > 0) {
          const from = int(text.length);
          const length = 1 + int(Math.min(3, text.length - from));
          const removed = text.slice(from, from + length);
          for (const ch of removed) if (back.has(ch)) again.add(ch);
          script.push(`${who} removes ${removed}`);
          doc.ydoc.transact(() => tracked(doc, `author ${who % 2}`, from, length, ''), 'editor');
        } else if (k < 8) {
          const changes = doc.review.changes();
          const c = changes[int(changes.length)];
          if (c?.kind !== 'delete') continue;
          if (int(4) === 0) {
            script.push(`${who} accepts ${c.text}`);
            doc.review.accept(c.id);
          } else {
            script.push(`${who} rejects ${c.text}`);
            for (const ch of c.text) back.set(ch, (back.get(ch) ?? 0) + 1);
            doc.review.reject(c.id);
          }
        } else if (k === 8) {
          // The page is reloaded: the same document under a new client id.
          script.push(`${who} reloads`);
          const reopened = copyOf(doc);
          docs[who] = reopened;
          undo[who] = undoOf(reopened);
        } else if (k === 9) {
          undo[who]?.undo();
          const now = doc.readText('main.tex');
          script.push(`${who} undoes: ${now}`);
          for (const ch of now) if (!text.includes(ch)) back.set(ch, (back.get(ch) ?? 0) + 1);
        } else {
          const to = (who + 1 + int(2)) % 3;
          const other = docs[to] ?? first;
          script.push(`${who} -> ${to}`);
          if (int(4) === 0) other.merge(doc.encode());
          else send(doc, other);
        }
      }
      settle(...docs);
      crossed += [...back.values()].filter((n) => n > 1).length;
      try {
        const [a, b, c] = docs.map((d) => d.readText('main.tex'));
        expect(b).toBe(a);
        expect(c).toBe(a);
        const text = a ?? '';
        // One removed again on one copy while another brings it back there may come out beside its place.
        if (again.size === 0) expect(text, 'in the order they were').toBe([...text].sort().join(''));
        expect(new Set(text).size, `twice: ${text}`).toBe(text.length);
        for (const ch of back.keys()) if (!again.has(ch)) expect(text.includes(ch), `${ch} is missing: ${text}`).toBe(true);
        // A copy that reads it all at once has it so too.
        expect(copyOf(docs[0] ?? first).readText('main.tex')).toBe(text);
        for (const d of [...docs, copyOf(docs[0] ?? first)]) expect(d.review.changes(), 'the lists').toEqual((docs[0] ?? first).review.changes());
        // Then everyone rejects what is left, at once.
        const left = (docs[0] ?? first).review.changes().flatMap((c) => (c.kind === 'delete' ? [...c.text] : []));
        for (let round = 0; round < 3; round++) {
          for (const d of docs) rejectAll(d);
          settle(...docs);
        }
        const end = (docs[0] ?? first).readText('main.tex');
        for (const d of docs) expect([d.readText('main.tex'), d.review.changes()]).toEqual([end, []]);
        expect(new Set(end).size, `twice after the last rejections: ${end}`).toBe(end.length);
        for (const ch of [...text, ...left]) expect(end.includes(ch), `${ch} is missing after the last rejections: ${end}`).toBe(true);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`run ${run}: ${message}\n--- script ---\n${script.join('\n')}`, { cause: error });
      }
    }
    // The generator does make what it is about.
    expect(crossed).toBeGreaterThan(RUNS / 2);
  });
});
