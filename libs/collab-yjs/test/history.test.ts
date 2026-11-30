// M4a on the Yjs adapter: authors, file ids and the restore of one file, beyond
// the shared contract (contract.test.ts): the layouts older documents have, and
// the CRDT properties the in-memory fake does not have.
import { MAX_AUTHOR_LENGTH } from '@core/application';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { YjsDocuments } from '../src/document';
import { yDocOf } from '../src/index';
import { m1State, m1Text, record, SETTINGS, ytext } from './helpers';

const HASH = 'd'.repeat(64);

/** Writes a version record exactly as M2 and M3 did: no `author` key. */
function m2Version(ydoc: Y.Doc, id: string, at: number, label: string | null): void {
  const files: Record<string, string | number>[] = [];
  for (const [recordId, value] of ydoc.getMap<Y.Map<unknown>>('files')) {
    const path = value.get('path') as string;
    if (value.get('kind') === 'text') files.push({ path, id: recordId, kind: 'text', encoding: 'utf-8' });
    else files.push({ path, id: recordId, kind: 'binary', hash: value.get('hash') as string, size: value.get('size') as number });
  }
  const snapshot = Y.encodeSnapshot(Y.snapshot(ydoc));
  ydoc.transact(() => {
    const r = new Y.Map<unknown>();
    ydoc.getMap('versions').set(id, r);
    r.set('at', at);
    r.set('label', label);
    r.set('snapshot', snapshot);
    r.set('settings', { ...SETTINGS });
    r.set('files', files);
  });
}

describe('Yjs history: authors', () => {
  it('stores the author in the version record, under `author`, cut to MAX_AUTHOR_LENGTH', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'x');
    const v = doc.createVersion(1000, 'named', 'Ada Lovelace');
    const r = yDocOf(doc).getMap('versions').get(v.id) as Y.Map<unknown>;
    expect(r.get('author')).toBe('Ada Lovelace');
    doc.createText('main.tex', 'y');
    const long = doc.createVersion(2000, 'long', 'z'.repeat(5000));
    expect((yDocOf(doc).getMap('versions').get(long.id) as Y.Map<unknown>).get('author')).toHaveLength(MAX_AUTHOR_LENGTH);
    // No author: no key at all, as in versions recorded before M4a.
    doc.createText('main.tex', 'z');
    const none = doc.createVersion(3000);
    expect((yDocOf(doc).getMap('versions').get(none.id) as Y.Map<unknown>).has('author')).toBe(false);
  });

  it('reads a version recorded before M4a as author null, and everything else about it still works', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'Old text.');
    doc.setBinary('fig.png', HASH, 4);
    m2Version(yDocOf(doc), 'old-version', 1000, 'from M2');
    const state = doc.encode();
    const old = port.decode(state);
    expect(old.listVersions()).toEqual([{ id: 'old-version', at: 1000, label: 'from M2', author: null }]);
    const files = old.readVersion('old-version').files;
    expect(files.get('main.tex')).toEqual({ kind: 'text', id: old.fileIds().get('main.tex'), text: 'Old text.', encoding: 'utf-8' });
    // Unchanged since: createVersion returns it.
    expect(old.createVersion(2000).id).toBe('old-version');
    old.rename('main.tex', 'thesis.tex');
    old.createText('thesis.tex', 'New text.');
    old.restoreVersionFile('old-version', 'main.tex');
    expect(old.readText('main.tex')).toBe('Old text.');
    expect([...old.listFiles().keys()].sort()).toEqual(['fig.png', 'main.tex']);
    old.labelVersion('old-version', 'renamed');
    expect(old.listVersions()[0]).toEqual({ id: 'old-version', at: 1000, label: 'renamed', author: null });
    old.createText('main.tex', 'Changed again.');
    old.restoreVersion('old-version');
    expect(old.readText('main.tex')).toBe('Old text.');
  });

  it('a document saved by M1 still decodes, with no versions; its first version gets an author', () => {
    const port = new YjsDocuments();
    const old = port.decode(m1State((files) => m1Text(files, 'abc', 'main.tex', 'M1 text')));
    expect(old.listVersions()).toEqual([]);
    expect(old.fileIds().get('main.tex')).toBe('abc');
    const v = old.createVersion(1000, undefined, 'Ada');
    expect(v.author).toBe('Ada');
    expect(old.readVersion(v.id).files.get('main.tex')).toEqual({ kind: 'text', id: 'abc', text: 'M1 text', encoding: 'utf-8' });
  });

  it('reads an author another device wrote as anything but a string as null, and a long one cut', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'x');
    const v = doc.createVersion(1000, 'v', 'Ada');
    const r = yDocOf(doc).getMap('versions').get(v.id) as Y.Map<unknown>;
    r.set('author', { html: '<script>' });
    expect(doc.listVersions()[0]?.author).toBeNull();
    r.set('author', 42);
    expect(doc.listVersions()[0]?.author).toBeNull();
    r.set('author', 'q'.repeat(MAX_AUTHOR_LENGTH + 1));
    expect(doc.listVersions()[0]?.author).toBe('q'.repeat(MAX_AUTHOR_LENGTH));
    // The version itself stays readable.
    expect(doc.readVersion(v.id).files.get('main.tex')).toMatchObject({ text: 'x' });
  });
});

describe('Yjs history: restoreVersionFile', () => {
  it('rewrites only the part of the text that differs, so a concurrent edit elsewhere in it survives', () => {
    const port = new YjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The quick brown fox');
    const v1 = doc.createVersion(1000);
    const text = ytext(doc, 'main.tex');
    text.delete(4, 5);
    text.insert(4, 'slow');
    const peer = port.decode(doc.encode());
    const peerText = ytext(peer, 'main.tex');
    // In the middle of the part the restore leaves alone: a rewrite of the whole text would move it to the end.
    peerText.insert('The slow brown'.length, ' big');
    peerText.insert(peerText.length, ' jumps');

    doc.restoreVersionFile(v1.id, 'main.tex');
    expect(ytext(doc, 'main.tex')).toBe(text);
    expect(doc.readText('main.tex')).toBe('The quick brown fox');
    doc.merge(peer.encode());
    peer.merge(doc.encode());
    expect(doc.readText('main.tex')).toBe('The quick brown big fox jumps');
    expect(peer.readText('main.tex')).toBe('The quick brown big fox jumps');
  });

  it('keeps the record and its Y.Text when moving a file back, so a bound editor keeps working', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('a.tex', 'A');
    const text = ytext(doc, 'a.tex');
    const v1 = doc.createVersion(1000);
    doc.rename('a.tex', 'b.tex');
    text.insert(1, '!');
    doc.restoreVersionFile(v1.id, 'a.tex');
    expect(ytext(doc, 'a.tex')).toBe(text);
    text.insert(1, '?');
    expect(doc.readText('a.tex')).toBe('A?');
  });

  it('is one transaction with the restore origin, and touches no other record, the settings or the versions', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createText('other.tex', 'other');
    const v1 = doc.createVersion(1000, 'v1', 'Ada');
    doc.createText('main.tex', 'two');
    doc.createText('other.tex', 'other, edited');
    const ydoc = yDocOf(doc);
    const changed = new Set<unknown>();
    const origins: unknown[] = [];
    // Yjs may follow a text deletion with an empty 'cleanup' transaction of its own; only changes count.
    ydoc.on('afterTransaction', (tr: Y.Transaction) => {
      if (tr.changed.size === 0 && tr.deleteSet.clients.size === 0) return;
      origins.push(tr.origin);
      for (const type of tr.changed.keys()) changed.add(type);
    });
    const updates: Uint8Array[] = [];
    ydoc.on('update', (u: Uint8Array) => updates.push(u));
    const events = record(doc);
    doc.restoreVersionFile(v1.id, 'main.tex');
    expect(updates).toHaveLength(1);
    expect(origins).toHaveLength(1);
    expect(String(origins[0])).toContain('restore');
    expect(changed.has(ydoc.getMap('versions'))).toBe(false);
    expect(changed.has(ydoc.getMap('settings'))).toBe(false);
    expect(changed.has(ytext(doc, 'other.tex'))).toBe(false);
    expect(events).toEqual([{ paths: ['main.tex'], settings: false }]);
  });

  it('writes nothing when the file already equals the version', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'same');
    const v1 = doc.createVersion(1000);
    const updates: Uint8Array[] = [];
    yDocOf(doc).on('update', (u: Uint8Array) => updates.push(u));
    const events = record(doc);
    doc.restoreVersionFile(v1.id, 'main.tex');
    expect(updates).toEqual([]);
    expect(events).toEqual([]);
  });

  it('reads the text of a removed file from the snapshot and creates it with a new record', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('gone.tex', 'Typed, then removed.');
    const v1 = doc.createVersion(1000);
    const oldId = doc.fileIds().get('gone.tex');
    doc.remove('gone.tex');
    doc.restoreVersionFile(v1.id, 'gone.tex');
    expect(doc.readText('gone.tex')).toBe('Typed, then removed.');
    expect(doc.fileIds().get('gone.tex')).not.toBe(oldId);
  });
});

describe('Yjs history: restoreVersion with keep', () => {
  it('leaves a kept record where it is even when a restored file of the version targets its path', () => {
    const doc = new YjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.setBinary('fig.png', HASH, 1);
    const v1 = doc.createVersion(1000);
    const fig = doc.fileIds().get('fig.png') ?? '';
    // main.tex is renamed away and the image takes its path.
    doc.rename('main.tex', 'body.tex');
    doc.rename('fig.png', 'main.tex');
    const updates: Uint8Array[] = [];
    yDocOf(doc).on('update', (u: Uint8Array) => updates.push(u));
    doc.restoreVersion(v1.id, new Set([fig]));
    expect(updates).toHaveLength(1);
    // The kept image stays at main.tex; the version's main.tex is not restored over it, so body.tex (not kept, not restorable) goes.
    expect([...doc.listFiles()]).toEqual([['main.tex', { kind: 'binary', hash: HASH, size: 1 }]]);
  });
});
