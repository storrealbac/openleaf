import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { YjsDocuments } from '../src/document';
import { yDocOf } from '../src/index';
import { contents, m1State, m1Text, record, SETTINGS, sync, ytext } from './helpers';

const HASH = 'd'.repeat(64);

describe('Yjs versions', () => {
  it('turns garbage collection off on created and decoded documents', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    expect(yDocOf(doc).gc).toBe(false);
    expect(yDocOf(port.decode(doc.encode())).gc).toBe(false);
  });

  it('readVersion gives texts as they were after typing, renames, removals and a new file at an old path', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'Hello world');
    doc.createText('sec/a.tex', 'Alpha');
    doc.createText('gone.tex', 'to be removed');
    const v1 = doc.createVersion(1000);

    // Typing, as an editor does: small inserts and deletes on the live Y.Text.
    const main = ytext(doc, 'main.tex');
    main.insert(5, ',');
    main.delete(7, 5);
    main.insert(7, 'there');
    doc.rename('sec', 'part');
    ytext(doc, 'part/a.tex').insert(5, ' beta');
    doc.remove('gone.tex');
    doc.createText('gone.tex', 'a different file');
    const v2 = doc.createVersion(2000);
    main.insert(0, '>> ');
    doc.remove('part');

    const expectV1 = {
      settings: SETTINGS,
      files: new Map([
        ['gone.tex', { kind: 'text', id: expect.any(String), text: 'to be removed', encoding: 'utf-8' }],
        ['main.tex', { kind: 'text', id: expect.any(String), text: 'Hello world', encoding: 'utf-8' }],
        ['sec/a.tex', { kind: 'text', id: expect.any(String), text: 'Alpha', encoding: 'utf-8' }],
      ]),
    };
    const expectV2 = {
      settings: SETTINGS,
      files: new Map([
        ['gone.tex', { kind: 'text', id: expect.any(String), text: 'a different file', encoding: 'utf-8' }],
        ['main.tex', { kind: 'text', id: expect.any(String), text: 'Hello, there', encoding: 'utf-8' }],
        ['part/a.tex', { kind: 'text', id: expect.any(String), text: 'Alpha beta', encoding: 'utf-8' }],
      ]),
    };
    expect(doc.readVersion(v1.id)).toEqual(expectV1);
    expect(doc.readVersion(v2.id)).toEqual(expectV2);
    expect(doc.readText('main.tex')).toBe('>> Hello, there');

    // The deleted content travels in the encoded state: another instance reads the same.
    const copy = new YjsDocuments().decode(doc.encode());
    expect(copy.readVersion(v1.id)).toEqual(expectV1);
    expect(copy.readVersion(v2.id)).toEqual(expectV2);
  });

  it('reading a version writes nothing: no Yjs update and no change event', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createText('gone.tex', 'gone');
    const v = doc.createVersion(1000);
    doc.createText('main.tex', 'two');
    doc.remove('gone.tex');
    const updates: Uint8Array[] = [];
    yDocOf(doc).on('update', (u: Uint8Array) => updates.push(u));
    const events = record(doc);
    const before = Y.encodeStateVector(yDocOf(doc));
    doc.readVersion(v.id);
    doc.listVersions();
    doc.referencedHashes();
    expect(updates).toEqual([]);
    expect(events).toEqual([]);
    expect(Y.encodeStateVector(yDocOf(doc))).toEqual(before);
  });

  it('counts a text typed and typed back as unchanged, and a file removed and made again as a change', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v1 = doc.createVersion(1000);
    ytext(doc, 'main.tex').insert(3, 'x');
    ytext(doc, 'main.tex').delete(3, 1);
    expect(doc.createVersion(2000)).toEqual(v1);

    // Same text, but a new file (another record): an editor bound to the old one
    // no longer edits it, so this is a change worth a version.
    doc.remove('main.tex');
    doc.createText('main.tex', 'one');
    const v2 = doc.createVersion(3000);
    expect(v2.id).not.toBe(v1.id);
  });

  it('restoreVersion is a new change: a peer holding the later state receives it as an ordinary update', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The first draft.');
    doc.setBinary('fig.png', HASH, 3);
    const v1 = doc.createVersion(1000);
    doc.createText('main.tex', 'A rewrite.');
    doc.remove('fig.png');
    doc.setSettings({ engine: 'xelatex' });

    const peer = port.decode(doc.encode());
    const peerEvents = record(peer);
    const updates: Uint8Array[] = [];
    yDocOf(doc).on('update', (u: Uint8Array) => updates.push(u));
    doc.restoreVersion(v1.id);

    expect(updates).toHaveLength(1);
    for (const u of updates) Y.applyUpdate(yDocOf(peer), u);
    expect(contents(peer)).toEqual(contents(doc));
    expect(peer.readText('main.tex')).toBe('The first draft.');
    expect(peer.listFiles().get('fig.png')).toEqual({ kind: 'binary', hash: HASH, size: 3 });
    expect(peer.getSettings()).toEqual(SETTINGS);
    expect(peerEvents).toEqual([{ paths: ['fig.png', 'main.tex'], settings: true }]);
  });

  it('restoreVersion rewrites only the part of a text that differs, so a concurrent edit elsewhere survives', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The quick brown fox');
    const v1 = doc.createVersion(1000);
    const text = ytext(doc, 'main.tex');
    text.delete(4, 5);
    text.insert(4, 'slow');
    expect(doc.readText('main.tex')).toBe('The slow brown fox');

    const peer = port.decode(doc.encode());
    const peerText = ytext(peer, 'main.tex');
    peerText.insert(peerText.length, ' jumps');

    doc.restoreVersion(v1.id);
    expect(ytext(doc, 'main.tex')).toBe(text);
    expect(doc.readText('main.tex')).toBe('The quick brown fox');

    doc.merge(peer.encode());
    peer.merge(doc.encode());
    expect(doc.readText('main.tex')).toBe('The quick brown fox jumps');
    expect(peer.readText('main.tex')).toBe('The quick brown fox jumps');
  });

  it('restoreVersion moves a renamed file back, keeping its text object', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('a.tex', 'A');
    const text = ytext(doc, 'a.tex');
    const v1 = doc.createVersion(1000);
    doc.rename('a.tex', 'b.tex');
    text.insert(1, '!');
    const events = record(doc);
    doc.restoreVersion(v1.id);
    expect([...doc.listFiles().keys()]).toEqual(['a.tex']);
    expect(ytext(doc, 'a.tex')).toBe(text);
    expect(doc.readText('a.tex')).toBe('A');
    expect(events).toEqual([{ paths: ['a.tex', 'b.tex'], settings: false }]);
  });

  it('restoreVersion writes nothing when the document already equals the version', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'same');
    doc.setBinary('fig.png', HASH, 1);
    const v1 = doc.createVersion(1000);
    const updates: Uint8Array[] = [];
    yDocOf(doc).on('update', (u: Uint8Array) => updates.push(u));
    const events = record(doc);
    doc.restoreVersion(v1.id);
    expect(updates).toEqual([]);
    expect(events).toEqual([]);
  });

  it('restoreVersion keeps surrogate pairs whole when only one emoji differs', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'a😀b');
    const v1 = doc.createVersion(1000);
    doc.createText('main.tex', 'a😃b');
    doc.restoreVersion(v1.id);
    expect(doc.readText('main.tex')).toBe('a😀b');
    expect(new YjsDocuments().decode(doc.encode()).readText('main.tex')).toBe('a😀b');
  });

  it('restores a text file that was removed since, as a new file with the old text', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('notes.tex', 'kept for later', 'windows-1252');
    const v1 = doc.createVersion(1000);
    doc.remove('notes.tex');
    doc.restoreVersion(v1.id);
    expect(doc.listFiles().get('notes.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
    expect(doc.readText('notes.tex')).toBe('kept for later');
  });

  it('a label set on one copy and a version made on another both survive a merge', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'one');
    const v1 = a.createVersion(1000);
    const b = port.decode(a.encode());
    a.labelVersion(v1.id, 'submitted');
    b.createText('main.tex', 'two');
    const v2 = b.createVersion(2000, 'after review');
    a.merge(b.encode());
    b.merge(a.encode());
    const expected = [
      { id: v1.id, at: 1000, label: 'submitted', author: null },
      { id: v2.id, at: 2000, label: 'after review', author: null },
    ];
    expect(a.listVersions()).toEqual(expected);
    expect(b.listVersions()).toEqual(expected);
  });

  it('two peers syncing live (Yjs updates, no merge call) also share versions', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'one');
    const b = port.decode(a.encode());
    const v = a.createVersion(1000, 'live');
    sync(yDocOf(a), yDocOf(b));
    expect(b.listVersions()).toEqual([v]);
    expect(b.readVersion(v.id).files.get('main.tex')).toEqual({ kind: 'text', id: expect.any(String), text: 'one', encoding: 'utf-8' });
  });
});

describe('Yjs versions: a document saved by M1 (collection on, no versions)', () => {
  /** Edited and partly deleted under garbage collection, as M1 did. */
  function oldState(): Uint8Array {
    return m1State((files) => {
      const main = m1Text(files, 'aaaa', 'main.tex', 'Hello wonderful world');
      main.delete(6, 'wonderful '.length);
      main.insert(main.length, '!');
      m1Text(files, 'bbbb', 'notes.tex', 'removed in M1');
      files.delete('bbbb');
      m1Text(files, 'cccc', 'sec/a.tex', 'Section');
    });
  }

  it('opens with no versions, its files intact, and collection off from now on', () => {
    const doc = new YjsDocuments().decode(oldState());
    expect(doc.listVersions()).toEqual([]);
    expect(yDocOf(doc).gc).toBe(false);
    expect([...doc.listFiles().keys()].sort()).toEqual(['main.tex', 'sec/a.tex']);
    expect(doc.readText('main.tex')).toBe('Hello world!');
    expect(doc.referencedHashes()).toEqual(new Set());
  });

  it('versions start at the first opening: each one reads back whole, after any later edit or removal', () => {
    const port = new YjsDocuments();
    const doc = port.decode(oldState());
    const v1 = doc.createVersion(1000);
    const main = ytext(doc, 'main.tex');
    main.delete(0, 6);
    main.insert(0, 'Goodbye ');
    doc.remove('sec');
    const v2 = doc.createVersion(2000, 'after cuts');
    doc.createText('main.tex', 'rewritten');

    const v1Files = new Map([
      ['main.tex', { kind: 'text', id: expect.any(String), text: 'Hello world!', encoding: 'utf-8' }],
      ['sec/a.tex', { kind: 'text', id: expect.any(String), text: 'Section', encoding: 'utf-8' }],
    ]);
    expect(doc.readVersion(v1.id).files).toEqual(v1Files);
    expect(doc.readVersion(v2.id).files).toEqual(new Map([['main.tex', { kind: 'text', id: expect.any(String), text: 'Goodbye world!', encoding: 'utf-8' }]]));

    // Saved and opened again (now as an M2 document): the same.
    const again = port.decode(doc.encode());
    expect(again.readVersion(v1.id).files).toEqual(v1Files);
    again.restoreVersion(v1.id);
    expect(contents(again).texts).toEqual([
      ['main.tex', 'Hello world!'],
      ['sec/a.tex', 'Section'],
    ]);
  });

  it('keeps no trace of what M1 deleted: a file removed before the first opening is in no version', () => {
    const doc = new YjsDocuments().decode(oldState());
    const v = doc.createVersion(1000);
    expect([...doc.readVersion(v.id).files.keys()].sort()).toEqual(['main.tex', 'sec/a.tex']);
    // The deleted text was collected by M1: the encoded state no longer holds it.
    expect(new TextDecoder().decode(doc.encode())).not.toContain('removed in M1');
    expect(new TextDecoder().decode(doc.encode())).not.toContain('wonderful');
  });
});
