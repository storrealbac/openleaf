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

export interface DynamicSettings {
  readOnly: boolean;
  remoteCursors: RemoteCursorSource | undefined;
  theme: 'light' | 'dark';
  ariaLabel: string;
  phrases: Readonly<Record<string, string>>;
  review: ReviewOptions;
  showInPdf: ((place: { line: number; column: number }) => void) | null;
  completion: CompletionSource | undefined;
  completeWhileTyping: boolean;
  keyBindings: KeyBindingsSettings;
  fontSize: number | undefined;
  lineWrapping: boolean;
  spelling: SpellingConfig | null;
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

export const appShortcutsLeftToTheApp: Extension = Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => true, preventDefault: true }]));

export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 48;

export function fontSizeExtension(size: number | undefined): Extension {
  if (size === undefined || !Number.isFinite(size)) return [];
  const px = Math.min(Math.max(size, MIN_FONT_SIZE), MAX_FONT_SIZE);
  return Prec.high(EditorView.theme({ '&': { fontSize: `${px}px` } }));
}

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

export function editorExtensions(settings: DynamicSettings, binding: Extension | undefined): Extension[] {
  const ownHistory = binding === undefined;
  return [
    compartments.keyBindings.of(keyBindingsExtension(settings.keyBindings)),
    appShortcutsLeftToTheApp,
    compartments.spelling.of(spellingExtension(settings.spelling)),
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
    EditorView.contentAttributes.of({ tabindex: '0' }),
    binding ?? [],
  ];
}
