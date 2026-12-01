import { closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export function insertText(view: EditorView, text: string, cursorOffset: number | undefined): void {
  if (view.state.readOnly || typeof text !== 'string') return;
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
