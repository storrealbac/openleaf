import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ProjectDocument } from '@core/application';
import { YjsDocuments, type YjsProjectDocument } from '../src/document';
import { editorBinding, yDocOf } from '../src/index';
import { contents, record, SETTINGS, ytext } from './helpers';

const views: EditorView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
});

function open(doc: ProjectDocument, path: string): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: doc.readText(path), extensions: [editorBinding(doc, path)] }) });
  views.push(view);
  return view;
}

function type(view: EditorView, at: number, text: string): void {
  view.dispatch({ changes: { from: at, insert: text }, userEvent: 'input.type' });
}

function collect(doc: ProjectDocument): Uint8Array[] {
  const out: Uint8Array[] = [];
  doc.onLocalUpdate((u) => out.push(u.slice()));
  return out;
}

/** Two copies of one project, as two devices hold it. */
function pair(text = 'base'): [YjsProjectDocument, YjsProjectDocument] {
  const a = new YjsDocuments().create(SETTINGS);
  a.createText('main.tex', text);
  const b = new YjsDocuments().decode(a.encode());
  return [a, b];
}

/** Sends every update `from` makes to `to` as soon as it is made, as a live room would. */
function link(from: ProjectDocument, to: ProjectDocument): void {
  from.onLocalUpdate((u) => to.applyUpdate(u));
}

describe('updates: which changes are local', () => {
  it('fires for every API method, versions included, and the updates rebuild them elsewhere', () => {
    const [a, b] = pair();
    const updates = collect(a);
    const steps: [string, () => void][] = [
      ['createText', () => a.createText('x.tex', 'x')],
      ['setBinary', () => a.setBinary('f.png', 'a'.repeat(64), 3)],
      ['rename', () => a.rename('x.tex', 'y.tex')],
      ['remove', () => a.remove('f.png')],
      ['setSettings', () => a.setSettings({ engine: 'xelatex' })],
      ['createVersion', () => a.createVersion(5, 'v')],
      ['labelVersion', () => a.labelVersion(a.listVersions()[0]?.id ?? '', 'w')],
      ['createText after the version', () => a.createText('y.tex', 'changed')],
      ['restoreVersion', () => a.restoreVersion(a.listVersions()[0]?.id ?? '')],
    ];
    for (const [name, step] of steps) {
      const before = updates.length;
      step();
      expect(updates.length, name).toBe(before + 1);
    }
    for (const u of updates) b.applyUpdate(u);
    expect(contents(b)).toEqual(contents(a));
    expect(b.listVersions()).toEqual(a.listVersions());
  });

  it('fires for typing in a bound editor and for undo in that editor', async () => {
    const [a] = pair();
    const updates = collect(a);
    const view = open(a, 'main.tex');
    type(view, 4, '!');
    expect(updates).toHaveLength(1);
    view.focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(a.readText('main.tex')).toBe('base');
    expect(updates).toHaveLength(2);
  });

  it('fires for a direct edit of the Y.Doc (any origin but a merge or a peer update)', () => {
    const [a] = pair();
    const updates = collect(a);
    ytext(a, 'main.tex').insert(0, '>');
    yDocOf(a).transact(() => ytext(a, 'main.tex').insert(0, '>'), 'some other origin');
    expect(updates).toHaveLength(2);
  });

  it('is silent for applyUpdate and merge, even when they change a text an editor shows', () => {
    const [a, b] = pair();
    const view = open(b, 'main.tex');
    const fromA = collect(a);
    const fromB = collect(b);
    a.createText('main.tex', 'from a');
    for (const u of fromA) b.applyUpdate(u);
    a.createText('other.tex', 'o');
    b.merge(a.encode());
    expect(view.state.doc.toString()).toBe('from a');
    expect(b.readText('other.tex')).toBe('o');
    expect(fromB).toEqual([]);
  });

  it('stops calling a listener once it unsubscribes, and after destroy', () => {
    const [a] = pair();
    const updates: Uint8Array[] = [];
    const off = a.onLocalUpdate((u) => updates.push(u));
    a.createText('a.tex', 'a');
    off();
    a.createText('b.tex', 'b');
    expect(updates).toHaveLength(1);
    a.onLocalUpdate((u) => updates.push(u));
    a.destroy();
    expect(updates).toHaveLength(1);
  });
});

describe('applyUpdate', () => {
  it('fires onChange once per update, before it returns, with the paths it touched', () => {
    const [a, b] = pair();
    const updates = collect(a);
    a.createText('x.tex', 'x');
    const events = record(b);
    b.applyUpdate(updates[0] ?? new Uint8Array());
    expect(events).toEqual([{ paths: ['x.tex'], settings: false }]);
  });

  it('fires nothing for an update that brings nothing new', () => {
    const [a, b] = pair();
    const updates = collect(a);
    a.createText('main.tex', 'changed');
    a.remove('main.tex');
    for (const u of updates) b.applyUpdate(u);
    const events = record(b);
    for (const u of updates) b.applyUpdate(u);
    b.applyUpdate(a.updateSince(b.stateVector()));
    b.applyUpdate(Y.encodeStateAsUpdate(new Y.Doc()));
    expect(events).toEqual([]);
  });

  it('throws on bytes that are not an update and changes nothing, also for a cut-off real update', () => {
    const [a, b] = pair('hello world');
    const updates = collect(a);
    // One update that inserts and deletes: cut before its end, Yjs alone would
    // integrate the insertion and then fail on the deletions.
    yDocOf(a).transact(() => {
      ytext(a, 'main.tex').insert(11, '!');
      ytext(a, 'main.tex').delete(0, 6);
    });
    const [u] = updates;
    expect(u).toBeDefined();
    if (!u) return;
    const before = { state: b.encode(), vector: b.stateVector(), text: b.readText('main.tex') };
    const events = record(b);
    const fired = collect(b);
    for (const bad of [u.slice(0, u.length - 1), new Uint8Array(0), new TextEncoder().encode('not an update'), Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x13, 0x37])]) {
      expect(() => b.applyUpdate(bad)).toThrow(/not a document update/);
    }
    expect(b.readText('main.tex')).toBe(before.text);
    expect(b.stateVector()).toEqual(before.vector);
    expect(b.encode()).toEqual(before.state);
    expect(events).toEqual([]);
    expect(fired).toEqual([]);
    b.applyUpdate(u);
    expect(b.readText('main.tex')).toBe('world!');
  });

  it('holds an update that arrives before the one it builds on, and applies both once that one comes', () => {
    const [a, b] = pair();
    const updates = collect(a);
    a.createText('n.tex', 'one');
    ytext(a, 'n.tex').insert(3, ' two');
    const [first, second] = updates;
    if (!first || !second) throw new Error('expected two updates');
    b.applyUpdate(second);
    expect(b.listFiles().has('n.tex')).toBe(false);
    expect(b.lacks(a.stateVector())).toBe(true);
    b.applyUpdate(first);
    expect(b.readText('n.tex')).toBe('one two');
    expect(b.lacks(a.stateVector())).toBe(false);
  });

  it('throws once the document is destroyed', () => {
    const [a, b] = pair();
    const update = a.updateSince(b.stateVector());
    b.destroy();
    expect(() => b.applyUpdate(update)).toThrow(/destroyed/);
  });
});

describe('stateVector, updateSince, lacks', () => {
  it('lacks is about what this copy is missing, not what the other copy is missing', () => {
    const [a, b] = pair();
    a.createText('only-a.tex', 'a');
    expect(b.lacks(a.stateVector())).toBe(true);
    expect(a.lacks(b.stateVector())).toBe(false);
    b.applyUpdate(a.updateSince(b.stateVector()));
    expect(b.lacks(a.stateVector())).toBe(false);
  });

  it('a deletion does not show in a state vector: lacks stays false, updateSince still carries it', () => {
    const [a, b] = pair('keep this, drop that');
    ytext(a, 'main.tex').delete(9, 11);
    expect(b.lacks(a.stateVector())).toBe(false);
    b.applyUpdate(a.updateSince(b.stateVector()));
    expect(b.readText('main.tex')).toBe('keep this');
  });

  it('throws on a state vector that is not one', () => {
    const [a] = pair();
    for (const bad of [new Uint8Array(0), Uint8Array.from([2, 1]), Uint8Array.from([0xff, 0xff, 0xff])]) {
      expect(() => a.lacks(bad)).toThrow(/not a state vector/);
      expect(() => a.updateSince(bad)).toThrow(/not a state vector/);
    }
  });

  it('updateSince the empty vector of a fresh copy rebuilds the whole document', () => {
    const [a] = pair();
    a.createText('ch/one.tex', 'one');
    const fresh = new Y.Doc({ gc: false });
    Y.applyUpdate(fresh, a.updateSince(Y.encodeStateVector(new Y.Doc())));
    expect(Y.encodeStateVector(fresh)).toEqual(a.stateVector());
    expect(contents(new YjsDocuments().decode(Y.encodeStateAsUpdate(fresh)))).toEqual(contents(a));
  });
});

describe('undo with peers', () => {
  it("A types, B types, A presses undo: only A's text goes, B's stays", async () => {
    const [a, b] = pair('base');
    link(a, b);
    link(b, a);
    const viewA = open(a, 'main.tex');
    const viewB = open(b, 'main.tex');
    type(viewA, 4, ' A');
    expect(b.readText('main.tex')).toBe('base A');
    type(viewB, 0, 'B ');
    expect(a.readText('main.tex')).toBe('B base A');
    viewA.focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(a.readText('main.tex')).toBe('B base');
    expect(b.readText('main.tex')).toBe('B base');
    expect(viewB.state.doc.toString()).toBe('B base');
    // A second undo in A has nothing left to revert: B's edit stays.
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(a.readText('main.tex')).toBe('B base');
  });
});
