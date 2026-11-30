import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { ProjectDocument, ProjectSettings } from '@core/application';
import { createYjsDocuments, yDocOf } from '../src/index';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };
const HASH = 'c'.repeat(64);

type ChangeEvent = { paths: string[]; settings: boolean };

function record(doc: ProjectDocument): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push({ paths: [...e.paths].sort(), settings: e.settings }));
  return events;
}

/** Sends every change `from` has that `to` lacks, as a network peer would. */
function sync(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
}

describe('Yjs project document', () => {
  it('round-trips files, settings and text through encode and decode', () => {
    const port = createYjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'Hello 🎉\n');
    doc.createText('sec/a.tex', 'A');
    doc.setBinary('fig.png', HASH, 42);
    doc.setSettings({ mainFile: 'sec/a.tex', engine: 'xelatex' });
    doc.rename('sec', 'chapters');

    const copy = createYjsDocuments().decode(doc.encode());
    expect(new Map(copy.listFiles())).toEqual(
      new Map([
        ['main.tex', { kind: 'text', encoding: 'utf-8' }],
        ['chapters/a.tex', { kind: 'text', encoding: 'utf-8' }],
        ['fig.png', { kind: 'binary', hash: HASH, size: 42 }],
      ]),
    );
    expect(copy.readText('main.tex')).toBe('Hello 🎉\n');
    expect(copy.readText('chapters/a.tex')).toBe('A');
    expect(copy.getSettings()).toEqual({ name: 'Thesis', mainFile: 'sec/a.tex', engine: 'xelatex' });
  });

  it('opens a project saved with the engine lualatex and reads it as stored, writing nothing', () => {
    // As a version that offered LuaLaTeX wrote it: the string in the settings map.
    const old = createYjsDocuments().create(SETTINGS);
    yDocOf(old).getMap('settings').set('engine', 'lualatex');
    old.createVersion(1000, 'with LuaLaTeX');
    const state = old.encode();

    const doc = createYjsDocuments().decode(state);
    const updates: Uint8Array[] = [];
    doc.onLocalUpdate((u) => updates.push(u));
    expect(doc.getSettings()).toEqual({ ...SETTINGS, engine: 'lualatex' });
    const [version] = doc.listVersions();
    expect(version?.label).toBe('with LuaLaTeX');
    expect(doc.readVersion(version?.id ?? '').settings.engine).toBe('lualatex');
    expect(updates).toEqual([]);
  });

  it('keeps rejecting settings whose engine names no engine, as before', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    yDocOf(doc).getMap('settings').set('engine', 'context');
    expect(() => createYjsDocuments().decode(doc.encode())).toThrow(/not a collab-yjs/);
  });

  it('rejects bytes that are not one of its documents', () => {
    const port = createYjsDocuments();
    expect(() => port.decode(new Uint8Array([1, 2, 3, 4, 5]))).toThrow();
    expect(() => port.decode(Y.encodeStateAsUpdate(new Y.Doc()))).toThrow(/not a collab-yjs/);
  });

  it('renames a 50-file folder in one change event, keeping each text object', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    const before = new Map<string, Y.Text>();
    for (let i = 0; i < 50; i++) doc.createText(`old/f${i}.tex`, `text ${i}`);
    doc.createText('older.tex', 'stays');
    const files = yDocOf(doc).getMap<Y.Map<unknown>>('files');
    for (const record of files.values()) before.set(String(record.get('path')), record.get('text') as Y.Text);

    const events = record(doc);
    doc.rename('old', 'new/place');

    expect(events).toHaveLength(1);
    const expected = Array.from({ length: 50 }, (_, i) => [`old/f${i}.tex`, `new/place/f${i}.tex`]).flat().sort();
    expect(events[0]).toEqual({ paths: expected, settings: false });
    for (let i = 0; i < 50; i++) {
      expect(doc.readText(`new/place/f${i}.tex`)).toBe(`text ${i}`);
    }
    expect(doc.readText('older.tex')).toBe('stays');
    for (const record of files.values()) {
      const path = String(record.get('path'));
      if (path.startsWith('new/place/')) {
        expect(record.get('text')).toBe(before.get(path.replace('new/place/', 'old/')));
      }
    }
  });

  it('removes a folder in one change event', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('sec/a.tex', 'a');
    doc.setBinary('sec/b.png', HASH, 1);
    doc.createText('sec.tex', 's');
    const events = record(doc);
    doc.remove('sec');
    expect(events).toEqual([{ paths: ['sec/a.tex', 'sec/b.png'], settings: false }]);
    expect([...doc.listFiles().keys()]).toEqual(['sec.tex']);
  });

  it('rename onto an existing file replaces it', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('a.tex', 'A');
    doc.createText('b.tex', 'B');
    doc.rename('a.tex', 'b.tex');
    expect([...doc.listFiles().keys()]).toEqual(['b.tex']);
    expect(doc.readText('b.tex')).toBe('A');
  });

  it('turns a binary path into a text file and back', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.setBinary('x.dat', HASH, 3);
    doc.createText('x.dat', 'now text');
    expect(doc.listFiles().get('x.dat')).toEqual({ kind: 'text', encoding: 'utf-8' });
    expect(doc.readText('x.dat')).toBe('now text');
    doc.setBinary('x.dat', HASH, 4);
    expect(doc.listFiles().get('x.dat')).toEqual({ kind: 'binary', hash: HASH, size: 4 });
    expect(doc.listFiles().size).toBe(1);
  });

  it('createText on an existing text file keeps the same Y.Text and reports one change', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'old');
    const files = yDocOf(doc).getMap<Y.Map<unknown>>('files');
    const [first] = [...files.values()];
    const text = first?.get('text');
    const events = record(doc);
    doc.createText('main.tex', 'new');
    expect(events).toEqual([{ paths: ['main.tex'], settings: false }]);
    expect([...files.values()][0]?.get('text')).toBe(text);
  });

  it('reads a text record saved before encodings existed as UTF-8', () => {
    // Format 1 as M1 wrote it: no `encoding` key on text records.
    const old = new Y.Doc();
    old.getMap('meta').set('format', 1);
    const settings = old.getMap('settings');
    settings.set('name', 'Old');
    settings.set('mainFile', 'main.tex');
    settings.set('engine', 'pdflatex');
    const record = new Y.Map<unknown>();
    old.getMap('files').set('id1', record);
    record.set('path', 'main.tex');
    record.set('kind', 'text');
    record.set('text', new Y.Text('Grüße'));
    const doc = createYjsDocuments().decode(Y.encodeStateAsUpdate(old));
    expect(doc.listFiles().get('main.tex')).toEqual({ kind: 'text', encoding: 'utf-8' });
    expect(doc.readText('main.tex')).toBe('Grüße');
  });

  it('changes only the encoding when createText repeats the text, keeping the Y.Text, and a peer sees it', () => {
    const local = createYjsDocuments().create(SETTINGS);
    local.createText('talk.tex', 'Universität', 'windows-1252');
    const remote = createYjsDocuments().decode(local.encode());
    const files = yDocOf(local).getMap<Y.Map<unknown>>('files');
    const text = [...files.values()][0]?.get('text');
    const events = record(remote);

    local.createText('talk.tex', 'Universität', 'utf-8');
    expect([...files.values()][0]?.get('text')).toBe(text);
    expect(local.listFiles().get('talk.tex')).toEqual({ kind: 'text', encoding: 'utf-8' });
    sync(yDocOf(local), yDocOf(remote));
    expect(remote.listFiles().get('talk.tex')).toEqual({ kind: 'text', encoding: 'utf-8' });
    expect(events).toEqual([{ paths: ['talk.tex'], settings: false }]);
  });

  it('reports changes applied from another Y.Doc (a remote peer)', () => {
    const port = createYjsDocuments();
    const local = port.create(SETTINGS);
    local.createText('main.tex', 'Hello');
    local.createText('sec/a.tex', 'A');
    local.createText('sec/b.tex', 'B');

    const remote = new Y.Doc();
    sync(yDocOf(local), remote);
    const events = record(local);

    // A peer types into main.tex, straight on its Y.Doc.
    const files = remote.getMap<Y.Map<unknown>>('files');
    const main = [...files.values()].find((r) => r.get('path') === 'main.tex');
    (main?.get('text') as Y.Text).insert(5, ' world');
    sync(remote, yDocOf(local));
    expect(local.readText('main.tex')).toBe('Hello world');
    expect(events).toEqual([{ paths: ['main.tex'], settings: false }]);

    // A peer renames a folder and changes the engine through its own ProjectDocument.
    events.length = 0;
    const peer = port.decode(Y.encodeStateAsUpdate(remote));
    peer.rename('sec', 'part');
    peer.setSettings({ engine: 'xelatex' });
    sync(yDocOf(peer), yDocOf(local));
    expect([...local.listFiles().keys()].sort()).toEqual(['main.tex', 'part/a.tex', 'part/b.tex']);
    expect(local.getSettings().engine).toBe('xelatex');
    expect(events).toEqual([
      { paths: ['part/a.tex', 'part/b.tex', 'sec/a.tex', 'sec/b.tex'], settings: true },
    ]);
  });

  it('merges concurrent edits: a rename on one peer and typing on the other keep both', () => {
    const port = createYjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('ch1.tex', 'one');
    const b = port.decode(a.encode());

    b.rename('ch1.tex', 'chapters/ch1.tex');
    const files = yDocOf(a).getMap<Y.Map<unknown>>('files');
    (([...files.values()][0]?.get('text')) as Y.Text).insert(3, ' two');

    sync(yDocOf(a), yDocOf(b));
    sync(yDocOf(b), yDocOf(a));
    for (const doc of [a, b]) {
      expect([...doc.listFiles().keys()]).toEqual(['chapters/ch1.tex']);
      expect(doc.readText('chapters/ch1.tex')).toBe('one two');
    }
  });

  it('resolves two peers creating the same path to the same single file on both', () => {
    const port = createYjsDocuments();
    const a = port.create(SETTINGS);
    const b = port.decode(a.encode());
    a.createText('new.tex', 'from a');
    b.createText('new.tex', 'from b');
    sync(yDocOf(a), yDocOf(b));
    sync(yDocOf(b), yDocOf(a));
    expect(a.listFiles().size).toBe(1);
    expect(b.listFiles().size).toBe(1);
    expect(a.readText('new.tex')).toBe(b.readText('new.tex'));
  });

  it('destroy releases the Y.Doc and every listener', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    const ydoc = yDocOf(doc);
    const events = record(doc);
    let destroyed = false;
    ydoc.on('destroy', () => {
      destroyed = true;
    });
    doc.destroy();
    expect(destroyed).toBe(true);
    // A late update reaching the destroyed Y.Doc reaches no listener.
    const other = createYjsDocuments().create(SETTINGS);
    other.createText('late.tex', 'x');
    sync(yDocOf(other), ydoc);
    expect(events).toEqual([]);
    expect(() => doc.createText('a.tex', 'a')).toThrow(/destroyed/);
    expect(() => doc.destroy()).not.toThrow();
  });

  it('yDocOf rejects a document from another adapter', async () => {
    const { MemoryProjectDocumentPort } = await import('@core/application/testing');
    const foreign = new MemoryProjectDocumentPort().create(SETTINGS);
    expect(() => yDocOf(foreign)).toThrow(/not created by @lib\/collab-yjs/);
  });
});

describe('the spell check language in the settings (M4f)', () => {
  it('a document from before M4f has none; a value that is no language reads as null', () => {
    const port = createYjsDocuments();
    const doc = port.create(SETTINGS);
    expect(doc.getSettings()).toEqual(SETTINGS);
    expect('spellLanguage' in doc.getSettings()).toBe(false);
    const ydoc = yDocOf(doc);
    for (const odd of ['klingon', 42, { lang: 'de' }, 'EN-us']) {
      ydoc.getMap('settings').set('spellLanguage', odd);
      expect(port.decode(doc.encode()).getSettings().spellLanguage).toBeNull();
    }
    ydoc.getMap('settings').set('spellLanguage', 'es');
    expect(port.decode(doc.encode()).getSettings().spellLanguage).toBe('es');
  });

  it('create keeps a language given with the settings, and a version does not record it', () => {
    const port = createYjsDocuments();
    const doc = port.create({ ...SETTINGS, spellLanguage: 'fr' });
    expect(doc.getSettings().spellLanguage).toBe('fr');
    doc.createText('main.tex', 'x');
    const v = doc.createVersion(1_800_000_000_000);
    expect(doc.readVersion(v.id).settings).toEqual(SETTINGS);
  });
});
