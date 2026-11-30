import { defaultKeymap } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { latexLanguage } from 'codemirror-lang-latex';
import { bibtexLanguage } from '../bibtex';
import { themeFollowingDarkClass } from '../theme';
import { diffColours, type DiffColours } from './colours';

export type DiffLanguage = 'latex' | 'bibtex' | 'plain';

/** Settings that change in place, one compartment each, in every view of the diff. */
export const diffCompartments = {
  language: new Compartment(),
  label: new Compartment(),
  phrases: new Compartment(),
};

/**
 * Highlighting only: the LaTeX grammar the editor uses, without its completion, linting
 * or tooltips, or the small BibTeX tokenizer.
 */
export function languageExtension(language: DiffLanguage): Extension {
  if (language === 'latex') return latexLanguage;
  if (language === 'bibtex') return bibtexLanguage;
  return [];
}

export function labelExtension(label: string): Extension {
  return EditorView.contentAttributes.of({ 'aria-label': label });
}

export function phrasesExtension(phrases: Readonly<Record<string, string>>): Extension {
  return EditorState.phrases.of(phrases);
}

/**
 * Nothing in the diff is editable. EditorState.readOnly stops typing, paste, drop, cut and
 * the commands, and CodeMirror marks the content aria-readonly; the filter drops any
 * transaction that would still change the text, whatever its origin. The content stays
 * focusable (contenteditable), so a keyboard or screen reader user can move through it
 * line by line, select, copy and search. New texts replace the whole state instead.
 */
const readOnly: Extension = [
  EditorState.readOnly.of(true),
  EditorState.transactionFilter.of((tr) => (tr.docChanged ? [] : tr)),
];

function colourVariables(c: DiffColours): Record<string, string> {
  return {
    '--cm-ol-diff-added': c.added,
    '--cm-ol-diff-added-text': c.addedText,
    '--cm-ol-diff-added-mark': c.addedMark,
    '--cm-ol-diff-removed': c.removed,
    '--cm-ol-diff-removed-text': c.removedText,
    '--cm-ol-diff-removed-mark': c.removedMark,
  };
}

// Colours of the changes (colours.ts, where their contrast is explained and tested).
// Custom properties, so the `.dark` class of the page switches them.
const diffTheme = EditorView.theme({
  '&': colourVariables(diffColours.light),
  '.dark &': colourVariables(diffColours.dark),
  // Base themes of @codemirror/merge use up to four classes (`&light.cm-merge-b ...`); each
  // rule here repeats the editor's class to match them, and a theme wins a tie over a base theme.
  // Side by side: the before side is `cm-merge-a`, the after side and the unified view `cm-merge-b`.
  '&.cm-editor.cm-merge-a .cm-changedLine, &.cm-editor .cm-deletedChunk': { backgroundColor: 'var(--cm-ol-diff-removed)' },
  '&.cm-editor.cm-merge-b .cm-changedLine': { backgroundColor: 'var(--cm-ol-diff-added)' },
  '&.cm-editor.cm-merge-a .cm-changedText, &.cm-editor .cm-deletedChunk .cm-deletedText': {
    background: 'var(--cm-ol-diff-removed-text)',
    boxShadow: 'inset 0 -2px 0 var(--cm-ol-diff-removed-mark)',
  },
  '&.cm-editor.cm-merge-b .cm-changedText': {
    background: 'var(--cm-ol-diff-added-text)',
    boxShadow: 'inset 0 -2px 0 var(--cm-ol-diff-added-mark)',
  },
  '&.cm-editor .cm-deletedChunk': { paddingLeft: '0' },
  '.cm-deletedChunk .cm-deletedLine': { padding: '0 2px 0 6px' },
  '&.cm-editor .cm-collapsedLines': {
    color: 'var(--cm-ol-mutedForeground)',
    background: 'var(--cm-ol-muted)',
    borderTop: '1px solid var(--cm-ol-border)',
    borderBottom: '1px solid var(--cm-ol-border)',
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
    fontSize: '13px',
  },
  '&.cm-editor .cm-collapsedLines:hover': { color: 'var(--cm-ol-foreground)' },
  '.cm-diffSigns .cm-gutterElement': {
    padding: '0 4px',
    color: 'var(--cm-ol-foreground)',
    fontWeight: '700',
    textAlign: 'center',
  },
  '.cm-diffSigns [data-sign="removed"]': { color: 'var(--cm-ol-syntax-invalid)' },
  '.cm-diffSigns [data-sign="added"]': { color: 'var(--cm-ol-syntax-string)' },
  // Visually hidden, still read by screen readers (the usual sr-only rule).
  '.cm-diffSr': {
    position: 'absolute',
    width: '1px',
    height: '1px',
    padding: '0',
    margin: '-1px',
    overflow: 'hidden',
    clip: 'rect(0, 0, 0, 0)',
    whiteSpace: 'nowrap',
    border: '0',
  },
  '.cm-line, .cm-deletedLine': { position: 'relative' },
});

export interface CommonSettings {
  language: DiffLanguage;
  label: string;
  phrases: Readonly<Record<string, string>>;
  next: () => boolean;
  previous: () => boolean;
}

/**
 * What every view of the diff installs, besides the merge extension. No line wrapping:
 * a removed block's gutter signs line up with its lines only when each takes one row,
 * and a long line scrolls sideways, as in most diff tools. Each line takes its own text
 * direction, so right-to-left lines read right to left
 * (https://codemirror.net/docs/ref/#view.EditorView^perLineTextDirection).
 */
export function commonExtensions(settings: CommonSettings): Extension[] {
  return [
    lineNumbers(),
    EditorView.perLineTextDirection.of(true),
    readOnly,
    search({ top: true }),
    Prec.high(
      keymap.of([
        { key: 'Alt-ArrowDown', run: () => settings.next(), preventDefault: true },
        { key: 'Alt-ArrowUp', run: () => settings.previous(), preventDefault: true },
      ]),
    ),
    keymap.of([...defaultKeymap, ...searchKeymap]),
    themeFollowingDarkClass(),
    diffTheme,
    diffCompartments.language.of(languageExtension(settings.language)),
    diffCompartments.label.of(labelExtension(settings.label)),
    diffCompartments.phrases.of(phrasesExtension(settings.phrases)),
    // A contenteditable element is already in the tab order; the explicit tabindex lets
    // tools that only count tabindex (axe's scrollable-region-focusable) see it.
    EditorView.contentAttributes.of({ tabindex: '0' }),
  ];
}
