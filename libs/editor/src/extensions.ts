import { closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentOnInput } from '@codemirror/language';
import { lintGutter, lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, RangeSetBuilder, Transaction, type Extension } from '@codemirror/state';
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
import { latexSupport } from './visual/groups';
import { visualExtension, type VisualSettings } from './visual/index';
import { completionExtension, completionSourceExtension, type CompletionSource } from './completion';
import { keepPlaceWhenHidden } from './keep-place';
import { keyBindingsExtension, type KeyBindingsSettings } from './key-bindings';
import { remoteCursorsExtension, type RemoteCursorSource } from './remote-cursors';
import { revealExtension, showInPdfExtension } from './reveal';
import { reviewExtension, type ReviewOptions } from './review-marks';
import { spellingExtension, type SpellingConfig } from './spelling';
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
  completion: CompletionSource | undefined;
  completeWhileTyping: boolean;
  keyBindings: KeyBindingsSettings;
  fontSize: number | undefined;
  lineWrapping: boolean;
  /** The spell check (spelling.ts): null without a source or in a read-only editor. */
  spelling: SpellingConfig | null;
  /** Source or visual mode (visual/). */
  visual: VisualSettings;
}

export const compartments = {
  completion: new Compartment(),
  completeWhileTyping: new Compartment(),
  keyBindings: new Compartment(),
  fontSize: new Compartment(),
  lineWrapping: new Compartment(),
  readOnly: new Compartment(),
  remoteCursors: new Compartment(),
  theme: new Compartment(),
  ariaLabel: new Compartment(),
  phrases: new Compartment(),
  review: new Compartment(),
  showInPdf: new Compartment(),
  spelling: new Compartment(),
  mode: new Compartment(),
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

/**
 * The app's shortcuts that a keymap the editor installs would also use to edit: only
 * Mod-Enter (compile), which CodeMirror's defaultKeymap binds to insertBlankLine. Here it is
 * taken first and does nothing in the editor, in every key-binding mode (Vim and Emacs leave
 * Ctrl-Enter to the keymaps). The browser's default is prevented (Chrome inserts a line break
 * for Ctrl-Enter in an editable element), but the event is not stopped: it goes on to the
 * app's listener on `window`, which compiles whatever the editor did with the key.
 * The other app shortcuts (Mod-s, Mod-k, Mod-Shift-p, Mod-Alt-Enter, Mod-Alt-n/p/o/m) are
 * bound by none of the installed keymaps (default, search, lint, history, completion, close
 * brackets, codemirror-lang-latex) except the editor's own show-in-PDF and review keys.
 */
export const appShortcutsLeftToTheApp: Extension = Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => true, preventDefault: true }]));

/** The default size of the editor's text, in CSS pixels (theme.ts). */
export const DEFAULT_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 48;

/** The text size, clamped to MIN_FONT_SIZE..MAX_FONT_SIZE; the theme's when not a finite number. */
export function fontSizeExtension(size: number | undefined): Extension {
  if (size === undefined || !Number.isFinite(size)) return [];
  const px = Math.min(Math.max(size, MIN_FONT_SIZE), MAX_FONT_SIZE);
  return Prec.high(EditorView.theme({ '&': { fontSize: `${px}px` } }));
}

/** Long lines wrap at the edge (the default) or scroll sideways. */
export function lineWrappingExtension(wrap: boolean): Extension {
  return wrap ? EditorView.lineWrapping : [];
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
    // First, so that a mode's keys come before every keymap (key-bindings.ts).
    compartments.keyBindings.of(keyBindingsExtension(settings.keyBindings)),
    appShortcutsLeftToTheApp,
    // Before the editor's keymaps: its keys take Shift-F10 and the context menu key only on a misspelling.
    compartments.spelling.of(spellingExtension(settings.spelling)),
    // The visual mode: its keys (lists) come after Vim's and Emacs's and before CodeMirror's.
    compartments.mode.of(visualExtension(settings.visual)),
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
    compartments.lineWrapping.of(lineWrappingExtension(settings.lineWrapping)),
    compartments.fontSize.of(fontSizeExtension(settings.fontSize)),
    search({ top: true }),
    lintGutter(),
    // LaTeX grammar, bracket matching, auto-closing brackets and \end{...}. Its own linter
    // is off: diagnostics come from the compile log through the `diagnostics` prop, and a
    // linter source would replace them on every edit. Its hover tooltips are off: their
    // text is English only. Its autocompletion is replaced by completionExtension, which
    // keeps its commands and environments and adds labels, keys and files (completion.ts).
    // With the node groups the visual mode reads (visual/groups.ts), in both modes.
    latexSupport({ enableLinting: false, enableTooltips: false, enableAutocomplete: false }),
    compartments.completeWhileTyping.of(completionExtension(settings.completeWhileTyping)),
    compartments.completion.of(completionSourceExtension(settings.completion)),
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
    keepPlaceWhenHidden,
    // A contenteditable element is already in the tab order; the explicit tabindex lets
    // tools that only count tabindex (axe's scrollable-region-focusable) see that the
    // scrolling area has keyboard access.
    EditorView.contentAttributes.of({ tabindex: '0' }),
    binding ?? [],
  ];
}
