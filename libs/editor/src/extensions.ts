import { closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentOnInput } from '@codemirror/language';
import { lintGutter, lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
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
import { editorThemeFor } from './theme';

/** Settings that can change while the editor is open, each in its own compartment. */
export interface DynamicSettings {
  readOnly: boolean;
  theme: 'light' | 'dark';
  ariaLabel: string;
  phrases: Readonly<Record<string, string>>;
}

export const compartments = {
  readOnly: new Compartment(),
  theme: new Compartment(),
  ariaLabel: new Compartment(),
  phrases: new Compartment(),
};

export function readOnlyExtension(readOnly: boolean): Extension {
  // The content stays focusable when read-only, so it can still be read, selected and searched.
  return EditorState.readOnly.of(readOnly);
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
    compartments.readOnly.of(readOnlyExtension(settings.readOnly)),
    compartments.theme.of(editorThemeFor(settings.theme)),
    compartments.ariaLabel.of(ariaLabelExtension(settings.ariaLabel)),
    compartments.phrases.of(phrasesExtension(settings.phrases)),
    // A contenteditable element is already in the tab order; the explicit tabindex lets
    // tools that only count tabindex (axe's scrollable-region-focusable) see that the
    // scrolling area has keyboard access.
    EditorView.contentAttributes.of({ tabindex: '0' }),
    binding ?? [],
  ];
}
