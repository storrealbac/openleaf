import * as Y from 'yjs';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap, type Command, type ViewUpdate } from '@codemirror/view';
import { YSyncConfig, ySyncAnnotation, ySyncFacet, type YRange } from 'y-codemirror.next';
import type { ProjectDocument } from '@core/application';
import { RESTORE_ORIGIN, YjsProjectDocument } from './document';
import type { CursorState, RelativeJson } from './presence';
import type { ReviewMark } from './review/review';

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
function unlessReadOnly(run: Command): Command {
  return (view) => view.state.readOnly || run(view);
}

/** What editorBinding is given besides the file. */
export interface EditorBindingOptions {
  /**
   * The name local edits are recorded under while the project's track changes
   * switch is on. Absent, or giving null or '': nothing is recorded.
   */
  author?: () => string | null;
  /** The time a recorded edit gets (default Date.now). */
  now?: () => number;
}

interface StackItemLike { meta: Map<unknown, unknown>; deletions: Y.Transaction['deleteSet'] }

/**
 * CodeMirror binding for one text file of a document made by
 * createYjsDocuments(), on y-codemirror.next's sync config and annotation (its
 * ySync and undo plugins are replaced by this binding's, which write a tracked
 * edit with its record). Throws when the document came from another adapter,
 * or when `path` is not a text file.
 *
 * - The binding is to the file's Y.Text, not to its path: after a rename (local or
 *   remote) the editor keeps editing the same text, now listed under the new path.
 * - Once the file is removed, replaced by a binary, or the document is destroyed,
 *   or once another record takes its path (a file of that name made apart on
 *   another copy, which wins), the editor rejects local edits (it shows the last
 *   text; nothing is written). Bind a new editor to the path to edit what is there.
 * - Each binding has its own undo history (Mod-z / Mod-y / Mod-Shift-z): undo
 *   reverts only edits typed in this editor, and a restoreVersion's change to this
 *   file's text. Changes from peers (applyUpdate), merges and API writes stay out
 *   of it. Do not add CodeMirror's history().
 * - Read-only (EditorState.readOnly, as LatexEditor's `readOnly` sets it): every
 *   change that does not come from the Y.Text is rejected, and undo and redo do
 *   nothing, while peers' changes still appear. The history is kept for when the
 *   editor becomes writable again.
 * - Track changes (M4b): while document.review.isTracking() and `opts.author()`
 *   gives a name, each change the user makes in this editor is recorded as
 *   review.record() would record it, in the same Yjs transaction as the text (one
 *   update for collaborators, one undo step), each change of a CodeMirror
 *   transaction with the positions it has when it is recorded. Never a peer's
 *   change, an accept, a reject, a restore or an undo: those reach the editor
 *   from the Y.Text. Undo of a tracked edit removes its record with its text, and
 *   redo brings both back. Accept and reject are not in any editor's history
 *   (they are API writes, not the user's typing): an undo after one undoes the
 *   typing as an ordinary edit, and leaves no record describing text that is
 *   not there. An undo step never mixes tracked and untracked edits: a change
 *   made in the other mode than the previous one, and every turn of the
 *   switch, start a new step (Y.UndoManager otherwise joins edits less than
 *   500 ms apart). A change of the visual editor's table grid (the user event
 *   `input.table`) is a step of its own.
 * - Presence: while the editor has focus, its selection is published as this
 *   copy's cursor (document.presence), with the file's current path and the
 *   positions as Yjs relative positions; it stays published on blur, is
 *   republished after a rename, and is withdrawn when the view is destroyed or
 *   the file goes. Other people's cursors are drawn by the editor from
 *   remoteCursorSource(document, path), review marks from reviewMarksSource.
 * - Use one binding per EditorView. Destroying the view releases its history.
 * - Pass `doc: document.readText(path)` to EditorState.create; an editor created
 *   with another doc is filled from the file one microtask later.
 */
export function editorBinding(document: ProjectDocument, path: string, opts: EditorBindingOptions = {}): Extension {
  const doc = yjsDocument(document, 'editorBinding');
  const { id, text } = doc.textAt(path);
  const conf = new YSyncConfig(text, null);
  // Tracks this editor's own edits (`conf` is their origin; their records live in
  // the review's suggestions map, so it is in scope) and restoreVersion, which is
  // a change the user asked for in the UI: undo here reverts the restore of this
  // text. API writes (accept and reject included), merges and remote peers stay
  // out of this history.
  const undoManager = new Y.UndoManager([text, doc.review.changesType], { trackedOrigins: new Set<unknown>([RESTORE_ORIGIN, conf]) });
  const now = opts.now ?? Date.now;
  // An undo step never mixes edits recorded as suggestions with edits that are not:
  // a local change made in the other mode than the last one, and any turn of the
  // project's switch, start a new step.
  let lastTracked: boolean | null = null;
  const isGridChange = (update: ViewUpdate): boolean => update.transactions.some((tr) => tr.docChanged && tr.isUserEvent('input.table'));
  let wasTracking = doc.review.isTracking();
  const offSwitch = doc.review.onChange(() => {
    const tracking = doc.review.isTracking();
    if (tracking === wasTracking) return;
    wasTracking = tracking;
    undoManager.stopCapturing();
  });

  const guard = EditorState.transactionFilter.of((tr) =>
    tr.docChanged && tr.annotation(ySyncAnnotation) === undefined && (tr.startState.readOnly || !doc.isLive(id, text)) ? [] : tr,
  );

  /** The author a local change is recorded under, or null. */
  const recorder = (update: ViewUpdate): string | null => {
    if (update.startState.readOnly || !doc.review.isTracking()) return null;
    const author = opts.author?.();
    return typeof author === 'string' && author !== '' ? author : null;
  };

  // The text both ways, as y-codemirror's ySync does, except that a local change
  // is written with its record in one transaction.
  const sync = ViewPlugin.define((view) => {
    const observer = (event: Y.YTextEvent, tr: Y.Transaction): void => {
      if (tr.origin === conf) return;
      const changes: { from: number; to: number; insert: string }[] = [];
      let pos = 0;
      for (const d of event.delta) {
        if (typeof d.insert === 'string') {
          changes.push({ from: pos, to: pos, insert: d.insert });
        } else if (d.delete !== undefined) {
          changes.push({ from: pos, to: pos + d.delete, insert: '' });
          pos += d.delete;
        } else {
          pos += d.retain ?? 0;
        }
      }
      view.dispatch({ changes, annotations: [ySyncAnnotation.of(conf)] });
    };
    text.observe(observer);
    return {
      update(update: ViewUpdate) {
        if (!update.docChanged || update.transactions[0]?.annotation(ySyncAnnotation) === conf) return;
        if (!doc.isLive(id, text)) return;
        const author = recorder(update);
        const grid = isGridChange(update);
        if (grid || (lastTracked !== null && lastTracked !== (author !== null))) undoManager.stopCapturing();
        lastTracked = author !== null;
        const at = author === null ? 0 : now();
        const start = update.startState.doc;
        doc.ydoc.transact(() => {
          let adj = 0;
          update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
            const insert = inserted.sliceString(0, inserted.length, '\n');
            const from = fromA + adj;
            if (author !== null) {
              doc.review.trackedEdit(id, text, from, start.sliceString(fromA, toA, '\n'), insert, author, at);
            } else {
              if (toA > fromA) text.delete(from, toA - fromA);
              if (insert.length > 0) text.insert(from, insert);
            }
            adj += insert.length - (toA - fromA);
          });
        }, conf);
        if (grid) undoManager.stopCapturing();
      },
      destroy() {
        text.unobserve(observer);
      },
    };
  });

  // Undo and redo, as y-codemirror's yUndoManager does: the selection before a
  // change is kept with its undo step and put back when the step is popped.
  // After each undo or redo, the characters it brought back are written down, so
  // anchors on them follow on every copy.
  const history = ViewPlugin.define((view) => {
    let selection: YRange | null = null;
    const store = (): void => {
      selection = conf.toYRange(view.state.selection.main);
    };
    const added = ({ stackItem, changedParentTypes }: { stackItem: StackItemLike; changedParentTypes: Map<unknown, unknown> }): void => {
      if (changedParentTypes.has(text) && selection && !stackItem.meta.has(conf)) stackItem.meta.set(conf, selection);
    };
    const popped = ({ stackItem }: { stackItem: StackItemLike }): void => {
      if (doc.isLive(id, text)) doc.review.noteRedone(text, stackItem.deletions);
      const sel = stackItem.meta.get(conf) as YRange | undefined;
      if (!sel) return;
      try {
        const range = conf.fromYRange(sel);
        view.dispatch(view.state.update({ selection: range, effects: [EditorView.scrollIntoView(range)] }));
      } catch {
        // The position is not in this text any more: the selection stays.
      }
      store();
    };
    undoManager.on('stack-item-added', added);
    undoManager.on('stack-item-popped', popped);
    return {
      update(update: ViewUpdate) {
        if (update.selectionSet && update.transactions[0]?.annotation(ySyncAnnotation) !== conf) store();
      },
      destroy() {
        undoManager.off('stack-item-added', added);
        undoManager.off('stack-item-popped', popped);
      },
    };
  });

  const undo: Command = () => {
    undoManager.undo();
    return true;
  };
  const redo: Command = () => {
    undoManager.redo();
    return true;
  };

  // Undo and redo also run on the `historyUndo` and `historyRedo` input events; in a read-only editor they are swallowed.
  const historyInput = Prec.highest(
    EditorView.domEventHandlers({
      beforeinput(event, view) {
        if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return false;
        if (view.state.readOnly) {
          event.preventDefault();
          return true;
        }
        return event.inputType === 'historyUndo' ? undo(view) : redo(view);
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
          annotations: [ySyncAnnotation.of(conf)],
        });
      });
    }
    return {
      destroy() {
        destroyed = true;
        offSwitch();
        undoManager.destroy();
      },
    };
  });

  // Placed after the sync plugin, so the Y.Text already holds a local change when this runs.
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
    ySyncFacet.of(conf),
    sync,
    history,
    Prec.high(
      keymap.of([
        { key: 'Mod-z', run: unlessReadOnly(undo), preventDefault: true },
        { key: 'Mod-y', mac: 'Mod-Shift-z', run: unlessReadOnly(redo), preventDefault: true },
        { key: 'Mod-Shift-z', run: unlessReadOnly(redo), preventDefault: true },
      ]),
    ),
    lifecycle,
    cursor,
  ];
}

/** What LatexEditor's `reviewMarks` prop reads: the marks to draw now, and a signal when they may have changed. */
export interface ReviewMarksSource { marks(): readonly ReviewMark[]; onChange(listener: () => void): () => void }

/**
 * The comments (attached ones), tracked insertions and tracked deletions of the
 * file at `path` (its record, so the same file after a rename), as marks for
 * LatexEditor's `reviewMarks` prop: in text order, each with its author and
 * presenceColor(author); a comment's author is its first message's. marks()
 * returns the same array while nothing changed. onChange fires after every
 * change of this file's text (marks move with it), of its threads and
 * suggestions, and after a rename of it, here or from another copy. Empty once
 * the file is gone. Throws like editorBinding.
 */
export function reviewMarksSource(document: ProjectDocument, path: string): ReviewMarksSource {
  const doc = yjsDocument(document, 'reviewMarksSource');
  const { id } = doc.textAt(path);
  const concerns = (paths: ReadonlySet<string>): boolean => {
    const at = doc.pathOf(id);
    return at !== null && paths.has(at);
  };
  return {
    marks: () => doc.review.marksOf(id),
    onChange(listener) {
      let last = doc.pathOf(id);
      const offText = doc.onChange((e) => {
        const at = doc.pathOf(id);
        const moved = at !== last;
        last = at;
        if (moved || concerns(e.paths)) listener();
      });
      const offReview = doc.review.onChange((e) => {
        if (concerns(e.paths)) listener();
      });
      return () => {
        offText();
        offReview();
      };
    },
  };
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
