import { closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * EditorApi.insert: `text` at each cursor, in place of each selection, with the cursor
 * `cursorOffset` characters into it (clamped; at its end when not a finite number).
 *
 * - The user event is `input.insert`: the user's input (the read-only filter rejects it; a
 *   binding writes every change that does not come from the shared text as the user's, a
 *   suggestion while track changes is on), but not typing (`input.type`), which would open
 *   CodeMirror's completion list. A list that is open is closed.
 * - One undo step of its own: CodeMirror's history is told not to join it with the typing
 *   before or after it (isolateHistory). A binding's undo manager groups by its own rules.
 * - Nothing at all in a read-only editor.
 */
export function insertText(view: EditorView, text: string, cursorOffset: number | undefined): void {
  if (view.state.readOnly || typeof text !== 'string') return;
  // Line breaks as the document holds them (one character each), so the offset counts the same.
  const normal = text.replace(/\r\n?/g, '\n');
  const offset = cursorOffset === undefined || !Number.isFinite(cursorOffset) ? normal.length : Math.min(Math.max(Math.trunc(cursorOffset), 0), normal.length);
  const lines = view.state.toText(normal);
  const spec = view.state.changeByRange((range) => ({
    changes: { from: range.from, to: range.to, insert: lines },
    range: EditorSelection.cursor(range.from + offset),
  }));
  view.dispatch(spec, {
    userEvent: 'input.insert',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
  if (completionStatus(view.state) !== null) closeCompletion(view);
}
