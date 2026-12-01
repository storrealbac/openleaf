// Review data another copy wrote is never trusted for its size or its shape: a record of a few bytes that names billions
// of characters, or is not what it should be, costs nothing, throws nothing out of applyUpdate, and leaves the document
// usable. Each case ends with an ordinary change going through.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { YjsProjectDocument } from '../src/document';
import { createYjsDocuments } from '../src/index';
import { SETTINGS, send, settle, trackedEdit as tracked } from './helpers';

const port = createYjsDocuments();
const BILLIONS = 5_000_000_000;

function fresh(text: string): YjsProjectDocument {
  const doc = port.create(SETTINGS) as YjsProjectDocument;
  doc.createText('main.tex', text);
  doc.review.setTracking(true);
  return doc;
}

const copyOf = (doc: YjsProjectDocument): YjsProjectDocument => port.decode(doc.encode()) as YjsProjectDocument;

const shown = (doc: YjsProjectDocument) =>
  doc.review.changes().map((c) => [c.kind, c.author, c.kind === 'insert' ? doc.readText(c.path).slice(c.range.from, c.range.to) : c.text]);

/** Ada's pending insertion "big " in "The cat.", with "fat " that Eve does not have; or her deletion "cd" in "abcdef.", with "b" the same way. */
function setup(kind: 'insert' | 'delete'): { ada: YjsProjectDocument; eve: YjsProjectDocument; record: Y.Map<unknown>; id: string } {
  const ada = fresh(kind === 'insert' ? 'The cat.' : 'abcdef.');
  if (kind === 'insert') tracked(ada, 'Ada', 4, 0, 'big ');
  else tracked(ada, 'Ada', 2, 2, '');
  const eve = copyOf(ada);
  const id = eve.review.changes()[0]?.id ?? '';
  const record = eve.ydoc.getMap('reviewChanges').get(id) as Y.Map<unknown>;
  if (kind === 'insert') tracked(ada, 'Ada', 8, 0, 'fat ');
  else tracked(ada, 'Ada', 1, 1, '');
  return { ada, eve, record, id };
}

/** Nothing threw, and the next change arrives. */
function goesOn(ada: YjsProjectDocument, eve: YjsProjectDocument): void {
  eve.createText('next.tex', 'next');
  send(eve, ada);
  expect(ada.readText('next.tex')).toBe('next');
  settle(ada, eve);
  expect(eve.readText('main.tex')).toBe(ada.readText('main.tex'));
}

describe('a record removed with a `seen` that is not what it should be', () => {
  const good = { had: [], gone: [], accepted: true };
  const cases: [string, unknown][] = [
    ['gone names billions of characters', { ...good, gone: [1, 0, BILLIONS] }],
    ['gone names them for every client', { ...good, gone: Array.from({ length: 300 }, (_, i) => [i, 0, BILLIONS]).flat() }],
    ['gone is half a run', { ...good, gone: [1, 0] }],
    ['gone has a negative length', { ...good, gone: [1, 0, -5] }],
    ['gone is an object', { ...good, gone: { length: BILLIONS } }],
    ['gone is absent', { had: [], accepted: true }],
    ['had is odd', { ...good, had: [1, 2, 3] }],
    ['had is a text', { ...good, had: 'x'.repeat(100) }],
    ['had has a clock that is none', { ...good, had: [1, 1e300] }],
    ['had is nested', { ...good, had: [[1, 2]] }],
    ['accepted is a word', { ...good, accepted: 'yes' }],
    ['start and end are none', { ...good, gone: [], start: 'x', end: [1, -BILLIONS] }],
    ['start and end are nowhere', { ...good, start: [1, BILLIONS], end: [BILLIONS, BILLIONS] }],
    ['it is a list of billions', [1, 0, BILLIONS]],
    ['it is null', null],
    ['it is a number', BILLIONS],
  ];
  for (const kind of ['insert', 'delete'] as const) {
    for (const [name, seen] of cases) {
      it(`${kind}: ${name}`, () => {
        const { ada, eve, record, id } = setup(kind);
        eve.ydoc.transact(() => {
          record.set('seen', seen);
          eve.ydoc.getMap('reviewChanges').delete(id);
        });
        send(eve, ada);
        goesOn(ada, eve);
        expect(ada.readText('main.tex')).toBe(kind === 'insert' ? 'The big fat cat.' : 'aef.');
        // A value that cannot be read counts as none (an earlier version's removal); a list of billions is a list like another.
        if (!/^gone names|^start and end/.test(name)) expect(shown(ada)).toEqual([]);
        for (const c of ada.review.changes()) ada.review.reject(c.id);
        goesOn(ada, eve);
      });
    }
  }

  it('the characters of a deletion another copy says it resolved: billions', () => {
    const { ada, eve, record, id } = setup('delete');
    // Ada's own write of the runs stays the last one: what Eve says counts as what the resolution knew.
    eve.ydoc.clientID = 1;
    eve.ydoc.transact(() => {
      record.set('runs', [1, 0, BILLIONS]);
      record.set('text', 'cd');
      record.set('seen', { had: [eve.ydoc.clientID, 1_000_000], gone: [], accepted: true });
      eve.ydoc.getMap('reviewChanges').delete(id);
    });
    send(eve, ada);
    goesOn(ada, eve);
  });

  it('a removed insertion that reaches over the whole text', () => {
    const { ada, eve, record, id } = setup('insert');
    const { text } = eve.textAt('main.tex');
    const first = Y.createRelativePositionFromTypeIndex(text, 0).item;
    const last = Y.createRelativePositionFromTypeIndex(text, text.length - 1).item;
    eve.ydoc.transact(() => {
      record.set('start', [first?.client ?? 0, first?.clock ?? 0]);
      record.set('end', [last?.client ?? 0, last?.clock ?? 0]);
      record.set('seen', { had: [], gone: [], accepted: true });
      eve.ydoc.getMap('reviewChanges').delete(id);
    });
    send(eve, ada);
    goesOn(ada, eve);
  });
});

describe('values of reviewRevived that are not what they should be', () => {
  it('billions of characters brought back, from and to anywhere, also upon each other', () => {
    const ada = fresh('abcdef.');
    tracked(ada, 'Ada', 2, 2, '');
    const eve = copyOf(ada);
    const revived = eve.ydoc.getMap('reviewRevived');
    const { client, clock } = Y.createRelativePositionFromTypeIndex(eve.textAt('main.tex').text, 0).item ?? { client: 0, clock: 0 };
    eve.ydoc.transact(() => {
      revived.set(`${client}:${clock}`, [BILLIONS, client, clock + 1]);
      revived.set(`${client}:${clock + 2}`, [BILLIONS, client, clock]);
      revived.set(`${client}:${clock + 3}`, [BILLIONS, client, clock + 2]);
      revived.set(`${client}:${BILLIONS}`, [BILLIONS, client, BILLIONS]);
      revived.set('1:0', [Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER]);
    });
    send(eve, ada);
    goesOn(ada, eve);
    expect(copyOf(ada).readText('main.tex')).toBe(ada.readText('main.tex'));
    ada.review.reject(ada.review.changes().map((c) => c.id));
    goesOn(ada, eve);
  });

  it('twenty thousand that overlap', () => {
    const ada = fresh('abcdef.');
    tracked(ada, 'Ada', 1, 4, '');
    const eve = copyOf(ada);
    const revived = eve.ydoc.getMap('reviewRevived');
    eve.ydoc.transact(() => {
      for (let i = 0; i < 20_000; i++) revived.set(`1:${i}`, [BILLIONS, 1, i + 1]);
    });
    send(eve, ada);
    goesOn(ada, eve);
    tracked(ada, 'Ada', 0, 1, '');
    ada.review.reject(ada.review.changes().map((c) => c.id));
    goesOn(ada, eve);
  }, 5_000);
});
