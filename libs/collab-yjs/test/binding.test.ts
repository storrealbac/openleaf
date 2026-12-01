import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ProjectDocument, ProjectSettings } from '@core/application';
import { MemoryProjectDocumentPort } from '@core/application/testing';
import { createYjsDocuments, editorBinding, yDocOf } from '../src/index';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };

const views: EditorView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
});

function open(doc: ProjectDocument, path: string, initial: string = doc.readText(path)): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: initial, extensions: [editorBinding(doc, path)] }),
  });
  views.push(view);
  return view;
}

function type(view: EditorView, at: number, text: string): void {
  view.dispatch({ changes: { from: at, insert: text }, userEvent: 'input.type' });
}

async function undoIn(view: EditorView): Promise<void> {
  view.focus();
  await userEvent.keyboard('{Control>}z{/Control}');
}

describe('editorBinding', () => {
  it('throws a clear error for a document from another adapter', () => {
    const foreign = new MemoryProjectDocumentPort().create(SETTINGS);
    foreign.createText('main.tex', 'x');
    expect(() => editorBinding(foreign, 'main.tex')).toThrow(/not created by @lib\/collab-yjs/);
  });

  it('throws for a missing path or a binary file', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.setBinary('fig.png', 'a'.repeat(64), 1);
    expect(() => editorBinding(doc, 'missing.tex')).toThrow(/no text file/);
    expect(() => editorBinding(doc, 'fig.png')).toThrow(/no text file/);
  });

  it('puts typed text into the document and reports it through onChange', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'Hello');
    const events: string[][] = [];
    doc.onChange((e) => events.push([...e.paths]));
    const view = open(doc, 'main.tex');
    type(view, 5, ' world');
    expect(doc.readText('main.tex')).toBe('Hello world');
    expect(events).toEqual([['main.tex']]);
  });

  it('accepts real keyboard input', async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', '');
    const view = open(doc, 'main.tex');
    view.focus();
    await userEvent.keyboard('abc');
    expect(doc.readText('main.tex')).toBe('abc');
  });

  it('fills an editor created with an empty doc from the file text', async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'from the file');
    const view = open(doc, 'main.tex', '');
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe('from the file');
    expect(doc.readText('main.tex')).toBe('from the file');
  });

  it('shows changes made through the API and by remote peers', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    const view = open(doc, 'main.tex');
    doc.createText('main.tex', 'replaced');
    expect(view.state.doc.toString()).toBe('replaced');

    const remote = new Y.Doc();
    Y.applyUpdate(remote, doc.encode());
    const record = [...remote.getMap<Y.Map<unknown>>('files').values()][0];
    (record?.get('text') as Y.Text).insert(0, '>> ');
    Y.applyUpdate(yDocOf(doc), Y.encodeStateAsUpdate(remote, Y.encodeStateVector(yDocOf(doc))));
    expect(view.state.doc.toString()).toBe('>> replaced');
  });

  it("undo reverts only that editor's own edits", async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'base');
    const a = open(doc, 'main.tex');
    const b = open(doc, 'main.tex');
    type(a, 4, ' A');
    type(b, 0, 'B ');
    expect(doc.readText('main.tex')).toBe('B base A');

    await undoIn(a);
    expect(doc.readText('main.tex')).toBe('B base');
    expect(a.state.doc.toString()).toBe('B base');
    expect(b.state.doc.toString()).toBe('B base');

    await undoIn(b);
    expect(doc.readText('main.tex')).toBe('base');
  });

  it('undo does not revert changes made through the API or by a remote peer', async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'x');
    const view = open(doc, 'main.tex');
    doc.createText('main.tex', 'api');
    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('api');
  });

  it('each change of the table grid is an undo step of its own, however close to the next change', async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'a & b');
    const view = open(doc, 'main.tex');
    type(view, 5, ' typed');
    view.dispatch({ changes: { from: 0, to: 1, insert: 'one' }, userEvent: 'input.table' });
    view.dispatch({ changes: { from: 6, to: 7, insert: 'two' }, userEvent: 'input.table' });
    type(view, 9, '!');
    type(view, 10, '!');
    expect(doc.readText('main.tex')).toBe('one & two!! typed');
    // Typing that follows is joined with itself as before, not with the grid's change.
    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('one & two typed');
    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('one & b typed');
    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('a & b typed');
    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('a & b');
  });

  it('shows a restoreVersion, keeps working after it, and undo reverts the restore of its file', async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v1 = doc.createVersion(1000);
    doc.createText('main.tex', 'two');
    const view = open(doc, 'main.tex');
    doc.restoreVersion(v1.id);
    expect(view.state.doc.toString()).toBe('one');

    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('two');
    expect(view.state.doc.toString()).toBe('two');

    type(view, 3, '!');
    expect(doc.readText('main.tex')).toBe('two!');
  });

  it('shows a restoreVersionFile, and undo gives the newer text back', async () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v1 = doc.createVersion(1000);
    doc.createText('main.tex', 'two');
    const view = open(doc, 'main.tex');
    doc.restoreVersionFile(v1.id, 'main.tex');
    expect(view.state.doc.toString()).toBe('one');

    await undoIn(view);
    expect(doc.readText('main.tex')).toBe('two');
    expect(view.state.doc.toString()).toBe('two');

    type(view, 3, '!');
    expect(doc.readText('main.tex')).toBe('two!');
  });

  it('keeps editing a file that restoreVersion moves back to its old path', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('a.tex', 'A');
    const v1 = doc.createVersion(1000);
    doc.rename('a.tex', 'b.tex');
    const view = open(doc, 'b.tex');
    doc.restoreVersion(v1.id);
    type(view, 1, '!');
    expect([...doc.listFiles().keys()]).toEqual(['a.tex']);
    expect(doc.readText('a.tex')).toBe('A!');
  });

  it('undo does not revert a merge', async () => {
    const port = createYjsDocuments();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'base');
    const other = port.decode(doc.encode());
    other.createText('main.tex', 'from the other copy');
    const view = open(doc, 'main.tex');
    doc.merge(other.encode());
    const merged = doc.readText('main.tex');
    expect(view.state.doc.toString()).toBe(merged);
    await undoIn(view);
    expect(doc.readText('main.tex')).toBe(merged);
  });

  it('keeps editing the same text after its file is renamed, now under the new path', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('sec/a.tex', 'A');
    const view = open(doc, 'sec/a.tex');
    doc.rename('sec', 'chapters');
    type(view, 1, '!');
    expect(doc.readText('chapters/a.tex')).toBe('A!');
    expect([...doc.listFiles().keys()]).toEqual(['chapters/a.tex']);
  });

  it('stops local edits once its file is removed, without throwing', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('a.tex', 'A');
    const view = open(doc, 'a.tex');
    doc.remove('a.tex');
    expect(() => type(view, 1, '!')).not.toThrow();
    expect(view.state.doc.toString()).toBe('A');
    expect(doc.listFiles().size).toBe(0);

    // A new file at the same path is a new text; the old editor stays detached.
    doc.createText('a.tex', 'new');
    type(view, 0, '?');
    expect(doc.readText('a.tex')).toBe('new');
  });

  it('stops local edits once a record made apart on another copy takes its path', () => {
    // Record ids are random; the greater one wins a path. Fix them so the other copy's wins.
    const withIdBytes = (byte: number, fn: () => void): void => {
      const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint8Array) array.fill(byte);
        return array;
      });
      try {
        fn();
      } finally {
        spy.mockRestore();
      }
    };
    const port = createYjsDocuments();
    const mine = port.create(SETTINGS);
    const theirs = port.decode(mine.encode());
    withIdBytes(0x00, () => mine.createText('notes.tex', 'mine'));
    withIdBytes(0xff, () => theirs.createText('notes.tex', 'theirs'));
    const view = open(mine, 'notes.tex');

    mine.applyUpdate(theirs.updateSince(mine.stateVector()));
    expect(mine.readText('notes.tex')).toBe('theirs');
    type(view, 0, '!');
    // Typing into the record that lost the path would put text where no reader of the file sees it.
    expect(view.state.doc.toString()).toBe('mine');
    expect(mine.readText('notes.tex')).toBe('theirs');
  });

  it('stops local edits once the document is destroyed', () => {
    const doc = createYjsDocuments().create(SETTINGS);
    doc.createText('a.tex', 'A');
    const view = open(doc, 'a.tex');
    doc.destroy();
    expect(() => type(view, 1, '!')).not.toThrow();
    expect(view.state.doc.toString()).toBe('A');
  });
});
