import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, keymap, type Command, type DecorationSet } from '@codemirror/view';
import { reviewColours } from './review-colours';

export const showInPdfKey = 'Mod-Alt-Enter';

export const REVEAL_DURATION_MS = 2000;

const setRevealed = StateEffect.define<number | null>();
const revealedLine = Decoration.line({ class: 'cm-revealedLine', attributes: { 'data-revealed': '' } });

const revealField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = tr.docChanged ? value.map(tr.changes) : value;
    for (const e of tr.effects) {
      if (e.is(setRevealed)) next = e.value === null ? Decoration.none : Decoration.set([revealedLine.range(e.value)]);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const light = reviewColours.light;
const dark = reviewColours.dark;

const revealTheme = EditorView.baseTheme({
  '.cm-line.cm-revealedLine': { outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '-2px', borderRadius: '2px' },
  '&light .cm-line.cm-revealedLine': { outlineColor: light.activeRing, backgroundColor: light.active },
  '&dark .cm-line.cm-revealedLine': { outlineColor: dark.activeRing, backgroundColor: dark.active },
});

export function revealedLineStart(state: EditorState): number | null {
  const set = state.field(revealField, false);
  if (!set || set.size === 0) return null;
  let start: number | null = null;
  set.between(0, state.doc.length, (from) => {
    start = from;
    return false;
  });
  return start;
}

export const revealExtension: Extension = [revealField, revealTheme];

const timers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

export interface RevealOptions {
  focus?: boolean;
  durationMs?: number;
}

export function reveal(view: EditorView, line: number, column: number | undefined, options: RevealOptions = {}): void {
  const doc = view.state.doc;
  const number = Math.min(Math.max(Math.trunc(Number.isFinite(line) ? line : 1), 1), doc.lines);
  const target = doc.line(number);
  const offset = column === undefined || !Number.isFinite(column) ? 0 : Math.min(Math.max(Math.trunc(column), 0), target.length);
  const pos = target.from + offset;
  const previous = timers.get(view);
  if (previous !== undefined) clearTimeout(previous);
  timers.delete(view);
  view.dispatch({
    selection: { anchor: pos },
    effects: [setRevealed.of(target.from), EditorView.scrollIntoView(pos, { y: 'center' })],
  });
  if (options.focus) view.focus();
  const duration = options.durationMs ?? REVEAL_DURATION_MS;
  if (Number.isFinite(duration)) {
    timers.set(
      view,
      setTimeout(() => {
        timers.delete(view);
        if (view.dom.isConnected) view.dispatch({ effects: setRevealed.of(null) });
      }, Math.max(0, duration)),
    );
  }
}

export function cursorPlace(view: EditorView): { line: number; column: number } {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  return { line: line.number, column: head - line.from };
}

export function showInPdfExtension(onShowInPdf: ((place: { line: number; column: number }) => void) | null): Extension {
  if (!onShowInPdf) return [];
  const run: Command = (view) => {
    onShowInPdf(cursorPlace(view));
    return true;
  };
  return keymap.of([{ key: showInPdfKey, run, preventDefault: true }]);
}
