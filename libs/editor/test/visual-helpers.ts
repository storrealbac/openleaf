import { Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { visualField } from '../src/visual/field';
import { frames } from './mount';

export function drawnText(view: EditorView): string {
  return view.contentDOM.innerText;
}

export function hiddenRanges(view: EditorView): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  view.state.field(visualField, false)?.replaced.between(0, view.state.doc.length, (from, to) => {
    out.push({ from, to });
  });
  return out;
}

export function isHidden(view: EditorView, from: number, to: number): boolean {
  return hiddenRanges(view).some((r) => r.from < to && r.to > from);
}

export function at(view: EditorView, needle: string, nth = 0): number {
  const text = view.state.doc.toString();
  let pos = -1;
  for (let i = 0; i <= nth; i++) {
    pos = text.indexOf(needle, pos + 1);
    if (pos < 0) throw new Error(`no ${needle}`);
  }
  return pos;
}

export async function cursor(view: EditorView, pos: number): Promise<void> {
  view.dispatch({ selection: { anchor: pos }, userEvent: 'select' });
  await frames();
}

export function recordingBinding(text: string) {
  const changes: Transaction[] = [];
  let filled = false;
  const extension = [
    ViewPlugin.define((view) => {
      queueMicrotask(() => {
        view.dispatch({ changes: { from: 0, insert: text }, annotations: Transaction.addToHistory.of(false) });
        filled = true;
      });
      return {};
    }),
    EditorView.updateListener.of((u) => {
      if (filled) for (const tr of u.transactions) if (tr.docChanged) changes.push(tr);
    }),
  ];
  return { extension, changes };
}
