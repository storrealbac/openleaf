import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { MAX_COMMENT_LENGTH, MAX_DELETED_TEXT_LENGTH, MAX_NAME_LENGTH, MAX_QUOTE_LENGTH, beforeEdit } from '@core/domain';
import type { ProjectDocument } from '@core/application';
import type { YjsProjectDocument } from '../src/document';
import { createYjsDocuments } from '../src/index';
import { SETTINGS, m1State, m1Text, ytext } from './helpers';

// The Yjs side of the review section: what the contract suite leaves to each
// adapter (old documents, records from another copy) and what only Yjs makes
// hard (two copies editing around a rejected deletion, a deletion rejected on
// both at once).

const port = createYjsDocuments();

function fresh(text: string): YjsProjectDocument {
  const doc = port.create(SETTINGS) as YjsProjectDocument;
  doc.createText('main.tex', text);
  return doc;
}

/** A local edit as an editor makes one: one transaction on the Y.Text. */
function edit(doc: YjsProjectDocument, from: number, removedLength: number, inserted: string, path = 'main.tex'): void {
  const t = ytext(doc, path);
  doc.ydoc.transact(() => {
    if (removedLength > 0) t.delete(from, removedLength);
    if (inserted.length > 0) t.insert(from, inserted);
  });
}

/** A tracked edit, recorded as the binding records it. */
function tracked(doc: YjsProjectDocument, author: string, at: number, from: number, removedLength: number, inserted: string, path = 'main.tex'): void {
  const before = beforeEdit(doc.review.changes(path), from, removedLength);
  const removed = doc.readText(path).slice(from, from + removedLength);
  edit(doc, from, removedLength, inserted, path);
  doc.review.record(path, { from, removed, inserted, before }, author, at);
}

function type(doc: YjsProjectDocument, author: string, at: number, from: number, text: string): void {
  for (let i = 0; i < text.length; i++) tracked(doc, author, at + i, from + i, 0, text.charAt(i));
}

/** Two copies exchange what each lacks. */
function exchange(a: ProjectDocument, b: ProjectDocument): void {
  const ua = a.updateSince(b.stateVector());
  const ub = b.updateSince(a.stateVector());
  b.applyUpdate(ua);
  a.applyUpdate(ub);
}

const shown = (doc: ProjectDocument) =>
  doc.review.changes().map((c) => [c.kind, c.author, c.kind === 'insert' ? doc.readText(c.path).slice(c.range.from, c.range.to) : c.text]);

describe('review section, Yjs adapter', () => {
  it('reads a document saved before M4b as having no review data, and works on it', () => {
    const old = port.decode(m1State((files) => void m1Text(files, 'f1', 'main.tex', 'Old text.')));
    expect([old.review.threads(), old.review.changes(), old.review.isTracking()]).toEqual([[], [], false]);
    const t = old.review.startThread('main.tex', { from: 4, to: 8 }, 'Ada', 1, 'text?');
    expect(port.decode(old.encode()).review.threads()).toEqual([t]);
  });

  it('writes nothing for reads, so a new document is as before M4b until review data is written', () => {
    const doc = fresh('abc');
    const updates: Uint8Array[] = [];
    doc.onLocalUpdate((u) => updates.push(u));
    doc.review.threads();
    doc.review.changes();
    doc.review.isTracking();
    expect(updates).toEqual([]);
    const shares = [...doc.ydoc.share.entries()].filter(([, type]) => type._start !== null || type._map.size > 0).map(([key]) => key);
    expect(shares.sort()).toEqual(['files', 'meta', 'settings']);
  });

  it('skips records another copy wrote that it cannot read, and never throws reading them', () => {
    const doc = fresh('The quick brown fox.');
    doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'quick?');
    doc.review.setTracking(true);
    tracked(doc, 'Ada', 2, 0, 4, '');
    const keep = doc.review.threads();
    const good = doc.review.changes();
    const fileId = doc.fileIds().get('main.tex') ?? '';
    const y = doc.ydoc;
    y.transact(() => {
      const threads = y.getMap('reviewThreads');
      const changes = y.getMap('reviewChanges');
      const bad = (fields: Record<string, unknown>, messages?: Record<string, Record<string, unknown>>): Y.Map<unknown> => {
        const m = new Y.Map<unknown>();
        for (const [k, v] of Object.entries(fields)) m.set(k, v);
        if (messages) {
          const ms = new Y.Map<unknown>();
          m.set('messages', ms);
          for (const [id, f] of Object.entries(messages)) {
            const mm = new Y.Map<unknown>();
            for (const [k, v] of Object.entries(f)) mm.set(k, v);
            ms.set(id, mm);
          }
        }
        return m;
      };
      const msg = { author: 'Eve', at: 1, text: 'hi', edited: false };
      threads.set('t-wrong-file', bad({ file: 42, start: [0, 0], end: [0, 0], quote: 'x', resolved: false }, { m: msg }));
      threads.set('t-no-messages', bad({ file: fileId, start: [0, 0], end: [0, 0], quote: 'x', resolved: false }, {}));
      threads.set('t-bad-message', bad({ file: fileId, start: [0, 0], end: [0, 0], quote: 'x', resolved: false }, { m: { author: null, at: 'x' } }));
      threads.set('t-unknown-anchor', bad({ file: fileId, start: [999_999, 5], end: [999_999, 9], quote: 'x', resolved: false }, { m: msg }));
      threads.set('t-anchor-shape', bad({ file: fileId, start: 'nope', end: [1], quote: 'x', resolved: false }, { m: msg }));
      threads.set('t-not-a-map', 'a string');
      changes.set('c-kind', bad({ kind: 'move', file: fileId, author: 'Eve', at: 1 }));
      changes.set('c-runs', bad({ kind: 'delete', file: fileId, author: 'Eve', at: 1, text: 'x', runs: [1, 2] }));
      changes.set('c-negative', bad({ kind: 'delete', file: fileId, author: 'Eve', at: 1, text: 'x', runs: [1, -2, 1] }));
      changes.set('c-unknown', bad({ kind: 'delete', file: fileId, author: 'Eve', at: 1, text: 'x', runs: [999_999, 0, 1] }));
      changes.set('c-insert', bad({ kind: 'insert', file: fileId, author: 'Eve', at: 'later', start: [0, 0], end: [0, 0] }));
      changes.set('c-anchor', bad({ kind: 'insert', file: fileId, author: 'Eve', at: 1, start: [999_999, 0], end: [999_999, 1] }));
      changes.set('c-not-a-map', [1, 2, 3]);
      y.getMap('review').set('tracking', 'yes');
      y.getMap('reviewRevived').set('nonsense', [1, 2]);
      y.getMap('reviewRevived').set('5:6', [1, 999_999, 0]);
    });
    const read = port.decode(doc.encode());
    expect(read.review.threads()).toEqual(keep);
    expect(read.review.changes()).toEqual(good);
    expect(read.review.isTracking()).toBe(false);
    // Unknown ids still throw, readable ones still work.
    expect(() => read.review.accept('c-kind')).toThrow();
    expect(() => read.review.reply('t-no-messages', 'Ada', 3, 'x')).toThrow();
    read.review.reject(good.map((c) => c.id));
    expect(read.readText('main.tex')).toBe('The quick brown fox.');
  });

  it('cuts names, texts, quotes and kept text written by another copy when reading them', () => {
    const doc = fresh('The quick brown fox.');
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'quick?');
    tracked(doc, 'Bob', 2, 10, 6, '');
    const y = doc.ydoc;
    const long = (c: string, n: number) => `${c.repeat(n - 1)}🎉tail`;
    y.transact(() => {
      const thread = y.getMap('reviewThreads').get(t.id) as Y.Map<unknown>;
      thread.set('quote', long('q', MAX_QUOTE_LENGTH));
      const messages = thread.get('messages') as Y.Map<Y.Map<unknown>>;
      const first = messages.get(t.messages[0]?.id ?? '');
      first?.set('author', long('N', MAX_NAME_LENGTH));
      first?.set('text', long('C', MAX_COMMENT_LENGTH));
      const change = [...y.getMap('reviewChanges').values()][0] as Y.Map<unknown>;
      change.set('author', long('B', MAX_NAME_LENGTH));
      const insertion = { id: 'x', author: long('I', MAX_NAME_LENGTH), at: 1 };
      change.set('insertion', insertion);
      change.set('text', long('k', MAX_DELETED_TEXT_LENGTH));
    });
    const read = port.decode(doc.encode());
    const [thread] = read.review.threads();
    expect(thread?.quote).toBe('q'.repeat(MAX_QUOTE_LENGTH - 1));
    expect(thread?.messages[0]?.author).toBe('N'.repeat(MAX_NAME_LENGTH - 1));
    expect(thread?.messages[0]?.text).toBe('C'.repeat(MAX_COMMENT_LENGTH - 1));
    const [change] = read.review.changes();
    expect(change?.author).toBe('B'.repeat(MAX_NAME_LENGTH - 1));
    expect(change?.kind === 'delete' ? [change.text.length, change.insertion?.author] : null).toEqual([MAX_DELETED_TEXT_LENGTH - 1, 'I'.repeat(MAX_NAME_LENGTH - 1)]);
  });

  it('brings a rejected deletion back between the same neighbours after both copies typed around it', () => {
    const a = fresh('Keep this. Drop this. And this stays.');
    const b = port.decode(a.encode()) as YjsProjectDocument;
    a.review.setTracking(true);
    tracked(a, 'Ada', 1, 11, 10, '');
    exchange(a, b);
    // Each copy types at the deletion's position and around it, at once.
    edit(b, 11, 0, 'B1 ');
    edit(b, 10, 0, '<');
    edit(a, 11, 0, 'A1 ');
    edit(a, a.readText('main.tex').length, 0, '!');
    exchange(a, b);
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
    const id = a.review.changes()[0]?.id ?? '';
    b.review.reject(id);
    exchange(a, b);
    for (const d of [a, b]) {
      const text = d.readText('main.tex');
      expect(text.replace(/<|A1 |B1 |!/g, '')).toBe('Keep this. Drop this. And this stays.');
      // Typed at the deletion's position: after its text, as it came back.
      expect(text.indexOf('Drop this. ')).toBeLessThan(text.indexOf('A1 '));
      expect(text.indexOf('Drop this. ')).toBeLessThan(text.indexOf('B1 '));
      expect(d.review.changes()).toEqual([]);
    }
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
  });

  it('makes a thread cover a rejected deletion again on the copy that receives the rejection', () => {
    const a = fresh('One two three.');
    const t = a.review.startThread('main.tex', { from: 4, to: 13 }, 'Ada', 1, 'two three?');
    tracked(a, 'Bob', 2, 4, 9, '');
    const b = port.decode(a.encode());
    expect(b.review.threads()[0]?.range).toBeNull();
    a.review.reject(a.review.changes()[0]?.id ?? '');
    for (const u of [a.updateSince(b.stateVector())]) b.applyUpdate(u);
    expect(b.readText('main.tex')).toBe('One two three.');
    expect(b.review.threads()).toEqual([expect.objectContaining({ id: t.id, range: { from: 4, to: 13 } })]);
    // And on a copy decoded later.
    expect(port.decode(a.encode()).review.threads()[0]?.range).toEqual({ from: 4, to: 13 });
  });

  it('puts a rejected deletion back before text another copy types at its position at the same time', () => {
    // Yjs orders concurrent insertions with the same neighbours by client id, which is random: try many pairs.
    for (let i = 0; i < 12; i++) {
      const a = fresh('abcdef');
      tracked(a, 'Ada', 1, 2, 2, '');
      const b = port.decode(a.encode()) as YjsProjectDocument;
      a.review.reject(a.review.changes()[0]?.id ?? '');
      edit(b, 2, 0, 'XY');
      exchange(a, b);
      for (const d of [a, b]) expect(d.readText('main.tex')).toBe('abcdXYef');
    }
  });

  it('lists deletions at one position in the order of their characters', () => {
    const doc = fresh('Keep one two three four five six end.');
    const authors = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'];
    // Each author deletes the next word at the same place: six deletions at position 5.
    for (const [i, who] of authors.entries()) {
      const word = doc.readText('main.tex').slice(5).split(' ')[0] ?? '';
      tracked(doc, who, i, 5, word.length + 1, '');
    }
    expect(doc.readText('main.tex')).toBe('Keep end.');
    expect(doc.review.changes().map((c) => [c.author, c.kind === 'delete' ? [c.position, c.text] : null])).toEqual([
      ['A1', [5, 'one ']],
      ['A2', [5, 'two ']],
      ['A3', [5, 'three ']],
      ['A4', [5, 'four ']],
      ['A5', [5, 'five ']],
      ['A6', [5, 'six ']],
    ]);
  });

  it('merging two copies: a message deleted on one while edited on the other is gone, the thread stays', () => {
    const a = fresh('The quick brown fox.');
    const t = a.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'First.');
    const r = a.review.reply(t.id, 'Bob', 2, 'Second.');
    const b = port.decode(a.encode());
    a.review.deleteMessage(t.id, r.id);
    b.review.editMessage(t.id, r.id, 'Second, edited.');
    exchange(a, b);
    for (const d of [a, b]) expect(d.review.threads()[0]?.messages.map((m) => m.text)).toEqual(['First.']);
  });

  it('keeps the order of two deletions at one position whichever is rejected first', () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const doc = fresh('Old text here.');
      type(doc, 'Bob', 10, 9, 'new ');
      tracked(doc, 'Ada', 20, 4, 9, '');
      const ids = doc.review.changes().map((c) => c.id);
      expect(ids).toHaveLength(2);
      for (const i of order) doc.review.reject(ids[i] ?? '');
      expect(doc.readText('main.tex'), order.join()).toBe('Old text new here.');
      expect(shown(doc)).toEqual([['insert', 'Bob', 'new ']]);
    }
  });

  it("removes a rejected insertion's whole range, a collaborator's untracked text typed inside it included, and leaves their tracked text", () => {
    const doc = fresh('A B.');
    type(doc, 'Ada', 10, 2, 'big red ');
    edit(doc, 4, 0, 'XX'); // untracked, inside Ada's range: part of it
    type(doc, 'Bob', 20, 8, 'very '); // tracked: a suggestion of its own
    expect(doc.readText('main.tex')).toBe('A biXXg very red B.');
    doc.review.reject(doc.review.changes().filter((c) => c.author === 'Ada').map((c) => c.id));
    expect(doc.readText('main.tex')).toBe('A very B.');
    expect(shown(doc)).toEqual([['insert', 'Bob', 'very ']]);
  });

  it('has the text once when two copies reject the same deletion at once', () => {
    const a = fresh('Keep. Drop. Stay.');
    const t = a.review.startThread('main.tex', { from: 6, to: 11 }, 'Ada', 1, 'drop?');
    tracked(a, 'Ada', 2, 6, 6, '');
    const b = port.decode(a.encode());
    const id = a.review.changes()[0]?.id ?? '';
    a.review.reject(id);
    b.review.reject(id);
    exchange(a, b);
    exchange(a, b);
    for (const d of [a, b]) {
      expect(d.readText('main.tex')).toBe('Keep. Drop. Stay.');
      expect(d.review.changes()).toEqual([]);
      expect(d.review.threads()[0]).toMatchObject({ id: t.id, range: { from: 6, to: 11 } });
    }
  });

  it('has the text once when a copy that rejected a deletion is reopened before the other copy, rejecting it too, reaches it', () => {
    const a = fresh('Keep. Drop. Stay.');
    tracked(a, 'Ada', 1, 6, 6, '');
    const b = port.decode(a.encode()) as YjsProjectDocument;
    const id = a.review.changes()[0]?.id ?? '';
    // Yjs keeps the write of the higher client id: Bob's copy of the characters wins over Ada's.
    a.ydoc.clientID = 2;
    b.ydoc.clientID = 3;
    a.review.reject(id);
    // Ada reloads the page: her copy is read from its saved state, under a new client id.
    const reopened = port.decode(a.encode()) as YjsProjectDocument;
    reopened.ydoc.clientID = 1;
    b.review.reject(id);
    exchange(reopened, b);
    exchange(reopened, b);
    for (const d of [reopened, b]) {
      expect(d.readText('main.tex')).toBe('Keep. Drop. Stay.');
      expect(d.review.changes()).toEqual([]);
    }
  });

  it('records an edit whose removed characters this copy cannot find (another transaction since) with tombstones of its text', () => {
    const doc = fresh('abcdef');
    const before = beforeEdit(doc.review.changes('main.tex'), 2, 2);
    edit(doc, 2, 2, '');
    edit(doc, 0, 0, 'Z'); // the last transaction is no longer the deletion
    doc.review.record('main.tex', { from: 3, removed: 'cd', inserted: '', before }, 'Ada', 1);
    expect(doc.readText('main.tex')).toBe('Zabef');
    expect(shown(doc)).toEqual([['delete', 'Ada', 'cd']]);
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(doc.readText('main.tex')).toBe('Zabcdef');
  });

  it('tells review listeners about a change from another copy once, after the text it came with is there', () => {
    const a = fresh('The quick brown fox.');
    const b = port.decode(a.encode());
    a.review.setTracking(true);
    const seen: { paths: string[]; changes: number; text: string }[] = [];
    b.review.onChange((e) => seen.push({ paths: [...e.paths], changes: b.review.changes().length, text: b.readText('main.tex') }));
    tracked(a, 'Ada', 1, 4, 0, 'very ');
    b.applyUpdate(a.updateSince(b.stateVector()));
    // One update holding the switch, the text and the record: one event, with the text already there.
    expect(seen).toEqual([{ paths: ['main.tex'], changes: 1, text: 'The very quick brown fox.' }]);
  });
});
