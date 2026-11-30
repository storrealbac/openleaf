import * as Y from 'yjs';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { ViewPlugin, keymap } from '@codemirror/view';
import { yCollab, ySyncAnnotation, ySyncFacet, yUndoManagerKeymap } from 'y-codemirror.next';
import type { ProjectDocument } from '@core/application';
import { RESTORE_ORIGIN, YjsProjectDocument } from './document';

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
 *   file's text. Do not add CodeMirror's history().
 * - Use one binding per EditorView. Destroying the view releases its history.
 * - Pass `doc: document.readText(path)` to EditorState.create; an editor created
 *   with another doc is filled from the file one microtask later.
 */
export function editorBinding(document: ProjectDocument, path: string): Extension {
  if (!(document instanceof YjsProjectDocument)) {
    throw new Error(
      'editorBinding: this document was not created by @lib/collab-yjs createYjsDocuments(); only Yjs documents can be bound to an editor',
    );
  }
  const { id, text } = document.textAt(path);
  // Tracks this editor's own edits (yCollab adds its origin) and restoreVersion,
  // which is a change the user asked for in the UI: undo here reverts the restore
  // of this text. API writes, merges and remote peers stay out of this history.
  const undoManager = new Y.UndoManager(text, { trackedOrigins: new Set<unknown>([RESTORE_ORIGIN]) });

  const detachGuard = EditorState.transactionFilter.of((tr) =>
    tr.docChanged && tr.annotation(ySyncAnnotation) === undefined && !document.isLive(id, text) ? [] : tr,
  );

  const lifecycle = ViewPlugin.define((view) => {
    let destroyed = false;
    if (view.state.doc.toString() !== text.toString()) {
      queueMicrotask(() => {
        if (destroyed || !document.isLive(id, text)) return;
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

  return [
    detachGuard,
    yCollab(text, null, { undoManager }),
    Prec.high(keymap.of(yUndoManagerKeymap)),
    lifecycle,
  ];
}
