import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { placeDiagnostics, type EditorDiagnostic } from './diagnostics';
import {
  ariaLabelExtension,
  compartments,
  editorExtensions,
  phrasesExtension,
  readOnlyExtension,
  remoteCursorsCompartment,
} from './extensions';
import type { RemoteCursorSource } from './remote-cursors';
import { editorThemeFor } from './theme';

export type { EditorDiagnostic } from './diagnostics';
export type { RemoteCursor, RemoteCursorSource } from './remote-cursors';
export interface EditorApi { revealLine(line: number): void; focus(): void }
export interface LatexEditorProps {
  binding?: Extension;          // supplies the document content, for example a Yjs binding
  initialText?: string;         // used when there is no binding
  diagnostics: readonly EditorDiagnostic[];
  /**
   * The user cannot change the text (typing, paste, drop, cut, undo, redo, commands);
   * changes a binding brings from peers still appear. Announced as read-only.
   */
  readOnly?: boolean;
  remoteCursors?: RemoteCursorSource;   // other people's cursors in this file, for example from @lib/collab-yjs remoteCursorSource
  theme: 'light' | 'dark';
  ariaLabel: string;            // accessible name of the editing area
  phrases?: Readonly<Record<string, string>>;   // translations for CodeMirror's own panels (EditorState.phrases)
  onReady?(api: EditorApi): void;
}

const HOST_STYLE = { height: '100%', width: '100%', overflow: 'hidden' } as const;
const NO_PHRASES: Readonly<Record<string, string>> = {};

function apiFor(view: EditorView): EditorApi {
  return {
    revealLine(line) {
      const doc = view.state.doc;
      const number = Math.min(Math.max(Math.trunc(line) || 1, 1), doc.lines);
      const pos = doc.line(number).from;
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    },
    focus() {
      view.focus();
    },
  };
}

/**
 * CodeMirror 6 editor for one LaTeX file. Mount one per open file: `initialText` and
 * `binding` are read when the view is created (a new `binding` recreates the view);
 * `diagnostics`, `readOnly`, `remoteCursors`, `theme`, `ariaLabel` and `phrases` update in place.
 */
export function LatexEditor(props: LatexEditorProps): JSX.Element {
  const { binding, diagnostics, readOnly = false, remoteCursors, theme, ariaLabel, phrases = NO_PHRASES } = props;
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Latest props, read when the view is (re)created, without making the view depend on them.
  // Declared before the effect that creates the view, so it runs first.
  const latest = useRef({ props, readOnly, remoteCursors, phrases, diagnostics });
  const clamped = useRef(false);
  useLayoutEffect(() => {
    latest.current = { props, readOnly, remoteCursors, phrases, diagnostics };
  });

  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const { props: p, readOnly: ro, remoteCursors: rc, phrases: ph } = latest.current;
    const settings = { readOnly: ro, remoteCursors: rc, theme: p.theme, ariaLabel: p.ariaLabel, phrases: ph };
    const reapplyWhenTextArrives = EditorView.updateListener.of((update) => {
      // Diagnostics that arrived before the document (a binding fills it after mount)
      // were clamped to the lines that existed then; place them again once it grows.
      // Deferred: an update listener must not dispatch while the update runs.
      if (update.docChanged && clamped.current) {
        queueMicrotask(() => {
          if (viewRef.current === update.view) applyDiagnostics(update.view);
        });
      }
    });
    const state = EditorState.create({
      doc: binding === undefined ? (p.initialText ?? '') : '',
      extensions: [editorExtensions(settings, binding), reapplyWhenTextArrives],
    });
    const view = new EditorView({ state, parent });
    viewRef.current = view;
    applyDiagnostics(view);
    p.onReady?.(apiFor(view));
    return () => {
      viewRef.current = null;
      view.destroy();
    };

    function applyDiagnostics(target: EditorView) {
      const placed = placeDiagnostics(target.state, latest.current.diagnostics);
      clamped.current = placed.clamped;
      target.dispatch(placed.spec);
    }
  }, [binding]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const placed = placeDiagnostics(view.state, diagnostics);
    clamped.current = placed.clamped;
    view.dispatch(placed.spec);
  }, [diagnostics]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.readOnly.reconfigure(readOnlyExtension(readOnly, binding !== undefined)) });
  }, [readOnly, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.remoteCursors.reconfigure(remoteCursorsCompartment(remoteCursors)) });
  }, [remoteCursors, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.theme.reconfigure(editorThemeFor(theme)) });
  }, [theme]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.ariaLabel.reconfigure(ariaLabelExtension(ariaLabel)) });
  }, [ariaLabel]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.phrases.reconfigure(phrasesExtension(phrases)) });
  }, [phrases]);

  return (
    <div
      ref={host}
      data-slot="latex-editor"
      data-theme={theme}
      // Inline size, so the editor fills its parent and scrolls inside even where the
      // page's stylesheet was not built from this file.
      style={HOST_STYLE}
      className={theme === 'dark' ? 'dark' : undefined}
    />
  );
}
