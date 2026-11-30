import { closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentOnInput } from '@codemirror/language';
import { lintGutter, lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, RangeSetBuilder, Transaction, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
  Decoration,
} from '@codemirror/view';
import { latex } from 'codemirror-lang-latex';
import { remoteCursorsExtension, type RemoteCursorSource } from './remote-cursors';
import { revealExtension, showInPdfExtension } from './reveal';
import { reviewExtension, type ReviewOptions } from './review-marks';
import { editorThemeFor } from './theme';

/** Settings that can change while the editor is open, each in its own compartment. */
export interface DynamicSettings {
  readOnly: boolean;
  remoteCursors: RemoteCursorSource | undefined;
  theme: 'light' | 'dark';
  ariaLabel: string;
  phrases: Readonly<Record<string, string>>;
  review: ReviewOptions;
  /** "Show in PDF" is offered (the callback reads the latest prop). */
  showInPdf: ((place: { line: number; column: number }) => void) | null;
}

export const compartments = {
  readOnly: new Compartment(),
  remoteCursors: new Compartment(),
  theme: new Compartment(),
  ariaLabel: new Compartment(),
  phrases: new Compartment(),
  review: new Compartment(),
  showInPdf: new Compartment(),
};

/**
 * Read-only: the content stays focusable, so it can still be read, selected,
 * searched and copied, and CodeMirror marks it aria-readonly. EditorState.readOnly
 * stops typing, paste, drop, cut and the built-in commands; on top of that a
 * filter rejects any change made by the user (any transaction with a userEvent),
 * which also catches a command that does not check readOnly. With no binding
 * nothing else may change the text, so every change is rejected. With a binding,
 * a change without a userEvent is the binding's (a peer's edit) and goes through;
 * the binding guards its own undo (see @lib/collab-yjs editorBinding).
 */
export function readOnlyExtension(readOnly: boolean, hasBinding: boolean): Extension {
  if (!readOnly) return EditorState.readOnly.of(false);
  return [
    EditorState.readOnly.of(true),
    EditorState.transactionFilter.of((tr) =>
      tr.docChanged && (!hasBinding || tr.annotation(Transaction.userEvent) !== undefined) ? [] : tr,
    ),
  ];
}

const activeLine = Decoration.line({ class: 'cm-activeLine' });

function caretLines(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let last = -1;
  const starts = view.state.selection.ranges
    .filter((r) => r.empty)
    .map((r) => view.lineBlockAt(r.head).from)
    .sort((a, b) => a - b);
  for (const from of starts) {
    if (from === last) continue;
    builder.add(from, from, activeLine);
    last = from;
  }
  return builder.finish();
}

/**
 * CodeMirror's highlightActiveLine, but only on the lines of carets with no selection.
 * CodeMirror draws the selection in a layer under the text; the band, painted on the line
 * itself, would hide it, so a line where the selection ends gets no band.
 */
export const caretLineBand = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = caretLines(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = caretLines(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

export function remoteCursorsCompartment(source: RemoteCursorSource | undefined): Extension {
  return source ? remoteCursorsExtension(source) : [];
}

export function ariaLabelExtension(ariaLabel: string): Extension {
  return EditorView.contentAttributes.of({ 'aria-label': ariaLabel });
}

export function phrasesExtension(phrases: Readonly<Record<string, string>>): Extension {
  return EditorState.phrases.of(phrases);
}

/**
 * Everything the editor installs. With `binding`, the binding owns the document and the
 * undo history, so no history extension or history keymap is installed.
 */
export function editorExtensions(settings: DynamicSettings, binding: Extension | undefined): Extension[] {
  const ownHistory = binding === undefined;
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    rectangularSelection(),
    crosshairCursor(),
    caretLineBand,
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    search({ top: true }),
    lintGutter(),
    // LaTeX grammar, completion for commands and environments, bracket matching,
    // auto-closing brackets and \end{...}. Its own linter is off: diagnostics come from
    // the compile log through the `diagnostics` prop, and a linter source would replace
    // them on every edit. Its hover tooltips are off: their text is English only.
    latex({ enableLinting: false, enableTooltips: false }),
    ownHistory ? history() : [],
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...(ownHistory ? historyKeymap : []),
      ...lintKeymap,
      indentWithTab,
    ]),
    compartments.readOnly.of(readOnlyExtension(settings.readOnly, !ownHistory)),
    compartments.remoteCursors.of(remoteCursorsCompartment(settings.remoteCursors)),
    compartments.theme.of(editorThemeFor(settings.theme)),
    compartments.ariaLabel.of(ariaLabelExtension(settings.ariaLabel)),
    compartments.phrases.of(phrasesExtension(settings.phrases)),
    compartments.review.of(reviewExtension(settings.review)),
    compartments.showInPdf.of(showInPdfExtension(settings.showInPdf)),
    revealExtension,
    // A contenteditable element is already in the tab order; the explicit tabindex lets
    // tools that only count tabindex (axe's scrollable-region-focusable) see that the
    // scrolling area has keyboard access.
    EditorView.contentAttributes.of({ tabindex: '0' }),
    binding ?? [],
  ];
}
