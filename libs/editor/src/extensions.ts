import { closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentOnInput } from '@codemirror/language';
import { lintGutter, lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Transaction, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { latex } from 'codemirror-lang-latex';
import { remoteCursorsExtension, type RemoteCursorSource } from './remote-cursors';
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
}

export const compartments = {
  readOnly: new Compartment(),
  remoteCursors: new Compartment(),
  theme: new Compartment(),
  ariaLabel: new Compartment(),
  phrases: new Compartment(),
  review: new Compartment(),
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
    highlightActiveLine(),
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
    // A contenteditable element is already in the tab order; the explicit tabindex lets
    // tools that only count tabindex (axe's scrollable-region-focusable) see that the
    // scrolling area has keyboard access.
    EditorView.contentAttributes.of({ tabindex: '0' }),
    binding ?? [],
  ];
}
