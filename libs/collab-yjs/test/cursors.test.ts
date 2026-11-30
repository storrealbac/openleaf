import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { PresenceUser, ProjectDocument } from '@core/application';
import { YjsDocuments, type YjsProjectDocument } from '../src/document';
import { editorBinding, remoteCursorSource } from '../src/index';
import { SETTINGS, ytext } from './helpers';

const ADA: PresenceUser = { name: 'Ada', color: '#d9480f' };

const views: EditorView[] = [];
const docs: ProjectDocument[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  for (const d of docs.splice(0)) d.destroy();
});

function open(doc: ProjectDocument, path: string, extra: Extension = []): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: doc.readText(path), extensions: [editorBinding(doc, path), extra] }) });
  views.push(view);
  return view;
}

/** Two linked copies: document updates and presence flow both ways at once, as in a live room. */
function room(text: string): [YjsProjectDocument, YjsProjectDocument] {
  const a = new YjsDocuments().create(SETTINGS);
  a.createText('main.tex', text);
  a.createText('other.tex', 'other file');
  const b = new YjsDocuments().decode(a.encode());
  docs.push(a, b);
  a.onLocalUpdate((u) => b.applyUpdate(u));
  b.onLocalUpdate((u) => a.applyUpdate(u));
  a.presence.onLocalUpdate((u) => b.presence.applyRemote(u));
  b.presence.onLocalUpdate((u) => a.presence.applyRemote(u));
  return [a, b];
}

function select(view: EditorView, anchor: number, head = anchor): void {
  view.focus();
  view.dispatch({ selection: EditorSelection.single(anchor, head) });
}

describe('publishing this copy’s cursor', () => {
  it('publishes the focused editor’s selection with the path of its file', () => {
    const [a, b] = room('hello world');
    a.presence.setUser(ADA);
    const view = open(a, 'main.tex');
    select(view, 6, 11);
    expect(b.presence.peers()).toEqual([{ id: a.presence.id, user: ADA, path: 'main.tex' }]);
    expect(remoteCursorSource(b, 'main.tex').current()).toEqual([
      { id: a.presence.id, name: 'Ada', color: '#d9480f', anchor: 6, head: 11 },
    ]);
  });

  it('keeps the cursor in place while others type before it', () => {
    const [a, b] = room('hello world');
    a.presence.setUser(ADA);
    select(open(a, 'main.tex'), 6);
    const source = remoteCursorSource(b, 'main.tex');
    ytext(b, 'main.tex').insert(0, '>>> ');
    expect(a.readText('main.tex')).toBe('>>> hello world');
    expect(source.current()).toEqual([{ id: a.presence.id, name: 'Ada', color: '#d9480f', anchor: 10, head: 10 }]);
  });

  it('does not list a cursor that is in another file', () => {
    const [a, b] = room('hello');
    a.presence.setUser(ADA);
    select(open(a, 'other.tex'), 2);
    expect(b.presence.peers()[0]?.path).toBe('other.tex');
    expect(remoteCursorSource(b, 'main.tex').current()).toEqual([]);
    expect(remoteCursorSource(b, 'other.tex').current()).toHaveLength(1);
  });

  it('publishes the new path after a rename, and no cursor once the editor is closed', () => {
    const [a, b] = room('hello');
    a.presence.setUser(ADA);
    const view = open(a, 'main.tex');
    select(view, 1);
    b.rename('main.tex', 'chapters/main.tex');
    expect(b.presence.peers()[0]?.path).toBe('chapters/main.tex');
    view.destroy();
    expect(b.presence.peers()).toEqual([{ id: a.presence.id, user: ADA, path: null }]);
  });

  it('publishes nothing while this copy has no user, and the cursor once a user is set', () => {
    const [a, b] = room('hello');
    select(open(a, 'main.tex'), 3);
    expect(b.presence.peers()).toEqual([]);
    a.presence.setUser(ADA);
    expect(b.presence.peers()).toEqual([{ id: a.presence.id, user: ADA, path: 'main.tex' }]);
  });

  it('tells a subscriber when a peer’s cursor moves and when the text changes', () => {
    const [a, b] = room('hello world');
    a.presence.setUser(ADA);
    const view = open(a, 'main.tex');
    const source = remoteCursorSource(b, 'main.tex');
    let calls = 0;
    const off = source.subscribe(() => calls++);
    select(view, 2);
    const afterMove = calls;
    expect(afterMove).toBeGreaterThan(0);
    b.createText('main.tex', 'replaced');
    expect(calls).toBeGreaterThan(afterMove);
    off();
    const final = calls;
    select(view, 3);
    expect(calls).toBe(final);
  });
});

describe('a read-only editor', () => {
  const readOnly = EditorState.readOnly.of(true);

  it('shows changes from peers and keeps their cursors moving', () => {
    const [a, b] = room('hello');
    const viewB = open(b, 'main.tex', readOnly);
    a.presence.setUser(ADA);
    const viewA = open(a, 'main.tex');
    select(viewA, 5);
    viewA.dispatch({ changes: { from: 5, insert: ' there' }, selection: { anchor: 11 }, userEvent: 'input.type' });
    expect(viewB.state.doc.toString()).toBe('hello there');
    expect(remoteCursorSource(b, 'main.tex').current()[0]?.head).toBe(11);
  });

  it('rejects typing, commands, undo and redo, and leaves the text unchanged', async () => {
    const [a] = room('hello');
    const mode = new Compartment();
    const view = open(a, 'main.tex', mode.of(EditorState.readOnly.of(false)));
    view.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input.type' });
    expect(a.readText('main.tex')).toBe('hello!');
    // The same view turns read-only: its undo history still holds the edit above.
    view.dispatch({ effects: mode.reconfigure(readOnly) });
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
    view.dispatch({ changes: { from: 0, insert: 'y' } });
    select(view, 6);
    await userEvent.keyboard('abc{Enter}{Backspace}{Tab}');
    await userEvent.keyboard('{Control>}z{/Control}{Control>}y{/Control}{Control>}{Shift>}z{/Shift}{/Control}');
    for (const inputType of ['historyUndo', 'historyRedo', 'insertText']) {
      view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { inputType, data: 'q', bubbles: true, cancelable: true }));
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(a.readText('main.tex')).toBe('hello!');
    expect(view.state.doc.toString()).toBe('hello!');
    // Once writable again, undo works: the history was kept, not lost.
    view.dispatch({ effects: mode.reconfigure(EditorState.readOnly.of(false)) });
    view.focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(a.readText('main.tex')).toBe('hello');
  });
});
