import * as Y from 'yjs';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap, type Command } from '@codemirror/view';
import { yCollab, ySyncAnnotation, ySyncFacet, yUndoManagerKeymap } from 'y-codemirror.next';
import type { ProjectDocument } from '@core/application';
import { RESTORE_ORIGIN, YjsProjectDocument } from './document';
import type { CursorState, RelativeJson } from './presence';

function yjsDocument(document: ProjectDocument, caller: string): YjsProjectDocument {
  if (!(document instanceof YjsProjectDocument)) {
    throw new Error(
      `${caller}: this document was not created by @lib/collab-yjs createYjsDocuments(); only Yjs documents can be bound to an editor`,
    );
  }
  return document;
}

function relative(text: Y.Text, index: number): RelativeJson {
  const at = Math.max(0, Math.min(index, text.length));
  return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, at)) as RelativeJson;
}

/** In a read-only editor, an undo or redo key is taken and does nothing; otherwise the Y.UndoManager runs. */
function unlessReadOnly(run: Command | undefined): Command {
  return (view) => view.state.readOnly || (run?.(view) ?? false);
}

/**
 * CodeMirror binding (y-codemirror.next) for one text file of a document made by
 * createYjsDocuments(). Throws when the document came from another adapter, or
 * when `path` is not a text file.
 *
 * - The binding is to the file's Y.Text, not to its path: after a rename (local or
 *   remote) the editor keeps editing the same text, now listed under the new path.
 * - Once the file is removed, replaced by a binary, or the document is destroyed,
 *   the editor rejects local edits (it shows the last text; nothing is written).
 * - Each binding has its own undo history (Mod-z / Mod-y / Mod-Shift-z): undo
 *   reverts only edits typed in this editor, and a restoreVersion's change to this
 *   file's text. Changes from peers (applyUpdate), merges and API writes stay out
 *   of it. Do not add CodeMirror's history().
 * - Read-only (EditorState.readOnly, as LatexEditor's `readOnly` sets it): every
 *   change that does not come from the Y.Text is rejected, and undo and redo do
 *   nothing, while peers' changes still appear. The history is kept for when the
 *   editor becomes writable again.
 * - Presence: while the editor has focus, its selection is published as this
 *   copy's cursor (document.presence), with the file's current path and the
 *   positions as Yjs relative positions; it stays published on blur, is
 *   republished after a rename, and is withdrawn when the view is destroyed or
 *   the file goes. Other people's cursors are drawn by the editor from
 *   remoteCursorSource(document, path).
 * - Use one binding per EditorView. Destroying the view releases its history.
 * - Pass `doc: document.readText(path)` to EditorState.create; an editor created
 *   with another doc is filled from the file one microtask later.
 */
export function editorBinding(document: ProjectDocument, path: string): Extension {
  const doc = yjsDocument(document, 'editorBinding');
  const { id, text } = doc.textAt(path);
  // Tracks this editor's own edits (yCollab adds its origin) and restoreVersion,
  // which is a change the user asked for in the UI: undo here reverts the restore
  // of this text. API writes, merges and remote peers stay out of this history.
  const undoManager = new Y.UndoManager(text, { trackedOrigins: new Set<unknown>([RESTORE_ORIGIN]) });

  const guard = EditorState.transactionFilter.of((tr) =>
    tr.docChanged && tr.annotation(ySyncAnnotation) === undefined && (tr.startState.readOnly || !doc.isLive(id, text)) ? [] : tr,
  );

  // y-codemirror also undoes on the `historyUndo` and `historyRedo` input events; in a read-only editor they are swallowed first.
  const historyInput = Prec.highest(
    EditorView.domEventHandlers({
      beforeinput(event, view) {
        if (!view.state.readOnly || (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo')) return false;
        event.preventDefault();
        return true;
      },
    }),
  );

  const lifecycle = ViewPlugin.define((view) => {
    let destroyed = false;
    if (view.state.doc.toString() !== text.toString()) {
      queueMicrotask(() => {
        if (destroyed || !doc.isLive(id, text)) return;
        const current = text.toString();
        if (view.state.doc.toString() === current) return;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: current },
          annotations: [ySyncAnnotation.of(view.state.facet(ySyncFacet))],
        });
      });
    }
    return {
      destroy() {
        destroyed = true;
        undoManager.destroy();
      },
    };
  });

  // Placed after yCollab, so the Y.Text already holds a local change when this runs.
  const cursor = ViewPlugin.define((view) => {
    const owner = {};
    const publish = (): void => {
      const at = doc.pathOf(id);
      if (!at || !doc.isLive(id, text)) {
        doc.presence.clearCursor(owner);
        return;
      }
      const { anchor, head } = view.state.selection.main;
      const state: CursorState = { anchor: relative(text, anchor), head: relative(text, head) };
      doc.presence.setCursor(owner, at, state);
    };
    if (view.hasFocus) publish();
    // A rename changes the published path; removing the file withdraws the cursor.
    const offChange = doc.onChange(() => {
      if (doc.presence.ownsCursor(owner)) publish();
    });
    return {
      update(update) {
        if (!view.hasFocus) return;
        if (update.selectionSet || update.docChanged || update.focusChanged) publish();
      },
      destroy() {
        offChange();
        doc.presence.clearCursor(owner);
      },
    };
  });

  return [
    guard,
    historyInput,
    yCollab(text, null, { undoManager }),
    Prec.high(keymap.of(yUndoManagerKeymap.map((binding) => ({ ...binding, run: unlessReadOnly(binding.run) })))),
    lifecycle,
    cursor,
  ];
}

/** Another person's cursor in one file, in the editor's current text. */
export interface RemoteCursor { id: string; name: string; color: string; anchor: number; head: number }
/** What LatexEditor's `remoteCursors` prop reads: the cursors to draw now, and a signal when they may have changed. */
export interface RemoteCursorSource {
  current(): readonly RemoteCursor[];
  subscribe(listener: () => void): () => void;
}

/**
 * The cursors of the other people in the file at `path` (its Y.Text, so the same
 * file after a rename), for LatexEditor's `remoteCursors` prop. A cursor in
 * another file, or at a position this copy has not received yet, is left out.
 * Names and colors were cleaned when the presence arrived. `subscribe` fires
 * when a peer's presence changes and after every change to the document (the
 * text a cursor points into may have just arrived). Throws like editorBinding.
 */
export function remoteCursorSource(document: ProjectDocument, path: string): RemoteCursorSource {
  const doc = yjsDocument(document, 'remoteCursorSource');
  const { id, text } = doc.textAt(path);
  const resolve = (json: RelativeJson): number | null => {
    try {
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc.ydoc);
      return abs && abs.type === text ? abs.index : null;
    } catch {
      return null;
    }
  };
  return {
    current() {
      if (!doc.isLive(id, text)) return [];
      const out: RemoteCursor[] = [];
      for (const peer of doc.presence.remoteStates()) {
        if (!peer.cursor) continue;
        const anchor = resolve(peer.cursor.anchor);
        const head = resolve(peer.cursor.head);
        if (anchor === null || head === null) continue;
        out.push({ id: peer.id, name: peer.user.name, color: peer.user.color, anchor, head });
      }
      return out;
    },
    subscribe(listener) {
      const offPresence = doc.presence.onRemoteChange(listener);
      const offChange = doc.onChange(() => listener());
      return () => {
        offPresence();
        offChange();
      };
    },
  };
}
