import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { DifferentProjectError } from '@core/application';
import { API_ORIGIN, RESTORE_ORIGIN, YjsDocuments } from '../src/document';
import { yDocOf } from '../src/index';
import { contents, m1State, m1Text, record, SETTINGS, ytext } from './helpers';

const PARAGRAPH = 'Results show that the method converges quickly on every test case.';

describe('Yjs merge', () => {
  it('two copies edit the same paragraph apart, then merge both ways: identical text holding both edits', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', `\\section{Results}\n${PARAGRAPH}\n`);
    const b = new YjsDocuments().decode(a.encode());

    // A, offline: inserts a word inside the paragraph and fixes another.
    const ta = ytext(a, 'main.tex');
    const at = a.readText('main.tex').indexOf('converges');
    ta.insert(at, 'always ');
    const q = a.readText('main.tex').indexOf('quickly');
    ta.delete(q, 'quickly'.length);
    ta.insert(q, 'fast');
    // B, offline: edits the same sentence, nearby.
    const tb = ytext(b, 'main.tex');
    const m = b.readText('main.tex').indexOf('the method');
    tb.delete(m, 'the method'.length);
    tb.insert(m, 'our solver');
    tb.insert(b.readText('main.tex').indexOf('.'), ' we tried');

    const eventsA = record(a);
    a.merge(b.encode());
    b.merge(a.encode());

    const expected = '\\section{Results}\nResults show that our solver always converges fast on every test case we tried.\n';
    expect(a.readText('main.tex')).toBe(expected);
    expect(b.readText('main.tex')).toBe(expected);
    expect(contents(a)).toEqual(contents(b));
    expect(eventsA).toEqual([{ paths: ['main.tex'], settings: false }]);
  });

  it('one copy renames a file while the other edits it: the edit is in the renamed file', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('intro.tex', 'Intro.');
    const b = port.decode(a.encode());
    a.rename('intro.tex', 'chapters/intro.tex');
    ytext(b, 'intro.tex').insert(5, ', edited on B');
    a.merge(b.encode());
    b.merge(a.encode());
    for (const doc of [a, b]) {
      expect([...doc.listFiles().keys()]).toEqual(['chapters/intro.tex']);
      expect(doc.readText('chapters/intro.tex')).toBe('Intro, edited on B.');
    }
  });

  it('fires onChange once, before merge returns, with exactly the touched paths', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    a.createText('untouched.tex', 'same');
    a.createText('sec/old.tex', 'old');
    const b = port.decode(a.encode());
    ytext(b, 'main.tex').insert(4, ' + b');
    b.createText('new.tex', 'new');
    b.rename('sec', 'part');
    b.setSettings({ mainFile: 'new.tex' });

    const events = record(a);
    let returned = false;
    let firedBeforeReturn = false;
    a.onChange(() => {
      firedBeforeReturn = !returned;
    });
    a.merge(b.encode());
    returned = true;
    expect(firedBeforeReturn).toBe(true);
    expect(events).toEqual([{ paths: ['main.tex', 'new.tex', 'part/old.tex', 'sec/old.tex'], settings: true }]);
  });

  it('merging the same state twice changes nothing and sends no update', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    const b = port.decode(a.encode());
    ytext(b, 'main.tex').insert(0, 'B: ');
    b.createVersion(1000, 'b');
    const state = b.encode();
    a.merge(state);
    const before = Y.encodeStateVector(yDocOf(a));
    const encoded = a.encode();
    const events = record(a);
    const updates: Uint8Array[] = [];
    yDocOf(a).on('update', (u: Uint8Array) => updates.push(u));
    a.merge(state);
    expect(events).toEqual([]);
    expect(updates).toEqual([]);
    expect(Y.encodeStateVector(yDocOf(a))).toEqual(before);
    expect(a.encode()).toEqual(encoded);
  });

  it('refuses a state from another project, and garbage, changing nothing', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'mine');
    const before = a.encode();
    const events = record(a);
    expect(() => a.merge(port.create(SETTINGS).encode())).toThrow(DifferentProjectError);
    // A Y.Doc that is not a project document at all.
    const stranger = new Y.Doc();
    stranger.getText('t').insert(0, 'hello');
    expect(() => a.merge(Y.encodeStateAsUpdate(stranger))).toThrow(/not a collab-yjs/);
    expect(() => a.merge(new Uint8Array([0, 0]))).toThrow();
    expect(() => a.merge(new Uint8Array([255, 255, 255, 255, 255]))).toThrow();
    expect(a.encode()).toEqual(before);
    expect(events).toEqual([]);
  });

  it('a merge is not in any editor undo history: a Y.UndoManager tracking API and restore origins ignores it', () => {
    const port = new YjsDocuments();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    const b = port.decode(a.encode());
    ytext(b, 'main.tex').insert(4, ' from b');
    const undo = new Y.UndoManager(ytext(a, 'main.tex'), { trackedOrigins: new Set<unknown>([RESTORE_ORIGIN, API_ORIGIN]) });
    a.merge(b.encode());
    expect(undo.undoStack).toHaveLength(0);
    undo.destroy();
  });
});

describe('Yjs merge: documents saved by M1 (no project key)', () => {
  function oldProject(name = 'Old'): Uint8Array {
    return m1State((files) => {
      const main = m1Text(files, 'aaaa', 'main.tex', 'Hello wonderful world');
      main.delete(6, 'wonderful '.length);
      m1Text(files, 'bbbb', 'old.tex', 'removed in M1');
      files.delete('bbbb');
    }, name);
  }

  it('two devices opening the same old document can merge each other, in both directions and again later', () => {
    const old = oldProject();
    const port = new YjsDocuments();
    const a = port.decode(old);
    const b = new YjsDocuments().decode(old);
    expect(a.readText('main.tex')).toBe('Hello world');
    ytext(a, 'main.tex').insert(0, 'A: ');
    a.createVersion(1000, 'on a');
    ytext(b, 'main.tex').insert(b.readText('main.tex').length, ' (B)');

    expect(() => a.merge(b.encode())).not.toThrow();
    expect(() => b.merge(a.encode())).not.toThrow();
    expect(a.readText('main.tex')).toBe('A: Hello world (B)');
    expect(b.readText('main.tex')).toBe('A: Hello world (B)');
    expect(b.listVersions().map((v) => v.label)).toEqual(['on a']);

    // The key is derived, never written: a third copy made from either still matches both.
    expect(yDocOf(a).getMap('meta').get('project')).toBeUndefined();
    const c = port.decode(a.encode());
    expect(() => c.merge(b.encode())).not.toThrow();
    expect(() => c.merge(old)).not.toThrow();
    expect(c.readText('main.tex')).toBe('A: Hello world (B)');
  });

  it('refuses another old project and a new project, in both directions', () => {
    const port = new YjsDocuments();
    const a = port.decode(oldProject());
    const otherOld = oldProject();
    const fresh = port.create(SETTINGS);
    expect(() => a.merge(otherOld)).toThrow(DifferentProjectError);
    expect(() => a.merge(fresh.encode())).toThrow(DifferentProjectError);
    expect(() => fresh.merge(a.encode())).toThrow(DifferentProjectError);
    expect(a.readText('main.tex')).toBe('Hello world');
  });
});
