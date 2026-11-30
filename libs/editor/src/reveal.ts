import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, keymap, type Command, type DecorationSet } from '@codemirror/view';
import { reviewColours } from './review-colours';

/*
 * Compile tools (M4d) in the editor: the "show in PDF" command and the brief mark of a
 * revealed line.
 *
 * - showInPdf (showInPdfKey, or the app's own control): calls back with the cursor's line
 *   (1-based) and column (0-based). Offered in a read-only editor too: it changes nothing.
 * - reveal: scrolls to a line, puts the cursor there and marks the whole line for a moment.
 *   The mark is a ring around the line with a pale fill: told by its shape, not its colour.
 *   It appears and goes at once (no fade), so a screenshot shows it or not, never half of it.
 *   It moves with the text while it stays, and goes after `durationMs`, or at once when
 *   another line is revealed.
 */

/**
 * The shortcut of "show in PDF". Bound by none of CodeMirror's keymaps the editor installs
 * (default, search, lint, history, completion, close brackets), nor by the review marks
 * (Mod-Alt-n, -p, -o, -m), nor by the app (Mod-s, Mod-Enter, Mod-k, Mod-Shift-p; the app
 * leaves Mod-Alt-Enter alone). Not Mod-Alt-j (LaTeX Workshop's): on macOS Chrome keeps
 * Cmd+Option+J for its console and the page never sees it. On Windows Ctrl+Alt is AltGr,
 * but AltGr+Enter types nothing.
 */
export const showInPdfKey = 'Mod-Alt-Enter';

/** How long a revealed line stays marked, in milliseconds. */
export const REVEAL_DURATION_MS = 2000;

const setRevealed = StateEffect.define<number | null>();
const revealedLine = Decoration.line({ class: 'cm-revealedLine', attributes: { 'data-revealed': '' } });

/** The start of the revealed line, as a line decoration; moves with the text. */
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
  // Specific enough to win over the cursor's line band, which the reveal also puts there.
  '.cm-line.cm-revealedLine': { outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '-2px', borderRadius: '2px' },
  '&light .cm-line.cm-revealedLine': { outlineColor: light.activeRing, backgroundColor: light.active },
  '&dark .cm-line.cm-revealedLine': { outlineColor: dark.activeRing, backgroundColor: dark.active },
});

/** The start of the line marked by reveal() now, or null (the visual mode shows the source of what it hides there). */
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

/** Always installed: the field that draws a revealed line, and its look. */
export const revealExtension: Extension = [revealField, revealTheme];

const timers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

export interface RevealOptions {
  /** Give the editor the focus as well. */
  focus?: boolean;
  /** How long the mark stays; Infinity holds it (stories). */
  durationMs?: number;
}

/**
 * Scrolls `line` (1-based, clamped to the text) into the middle of the view, puts the cursor
 * at `column` (0-based, clamped to the line; its start when not given) and marks the line.
 */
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
        // The view may be gone (the file closed) by then.
        if (view.dom.isConnected) view.dispatch({ effects: setRevealed.of(null) });
      }, Math.max(0, duration)),
    );
  }
}

/** The line and column of the main cursor: 1-based line, 0-based column. */
export function cursorPlace(view: EditorView): { line: number; column: number } {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  return { line: line.number, column: head - line.from };
}

/** The keymap of "show in PDF", for the editor's compartment; nothing when the app does not offer it. */
export function showInPdfExtension(onShowInPdf: ((place: { line: number; column: number }) => void) | null): Extension {
  if (!onShowInPdf) return [];
  const run: Command = (view) => {
    onShowInPdf(cursorPlace(view));
    return true;
  };
  return keymap.of([{ key: showInPdfKey, run, preventDefault: true }]);
}
