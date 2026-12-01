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

function unlessReadOnly(run: Command): Command {
  return (view) => view.state.readOnly || run(view);
}

export interface EditorBindingOptions {
  author?: () => string | null;
  now?: () => number;
}

interface StackItemLike { meta: Map<unknown, unknown>; deletions: Y.Transaction['deleteSet'] }

export function editorBinding(document: ProjectDocument, path: string, opts: EditorBindingOptions = {}): Extension {
  const doc = yjsDocument(document, 'editorBinding');
  const { id, text } = doc.textAt(path);
  const conf = new YSyncConfig(text, null);
  const undoManager = new Y.UndoManager([text, doc.review.changesType], { trackedOrigins: new Set<unknown>([RESTORE_ORIGIN, conf]) });
  const now = opts.now ?? Date.now;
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

  const recorder = (update: ViewUpdate): string | null => {
    if (update.startState.readOnly || !doc.review.isTracking()) return null;
    const author = opts.author?.();
    return typeof author === 'string' && author !== '' ? author : null;
  };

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
      } catch {}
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

export interface ReviewMarksSource { marks(): readonly ReviewMark[]; onChange(listener: () => void): () => void }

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

export interface RemoteCursor { id: string; name: string; color: string; anchor: number; head: number }
export interface RemoteCursorSource {
  current(): readonly RemoteCursor[];
  subscribe(listener: () => void): () => void;
}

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
