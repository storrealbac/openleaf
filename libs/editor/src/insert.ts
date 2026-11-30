import { isolateHistory } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * EditorApi.insert: `text` at each cursor, in place of each selection, with the cursor
 * `cursorOffset` characters into it (clamped; at its end when not a finite number).
 *
 * - The user event is a typed insertion's (`input.type`): the read-only filter rejects it, a
 *   binding writes it as the user's edit (a suggestion while track changes is on), and the
 *   modes and the completion see it as typing.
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
    userEvent: 'input.type',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
}
