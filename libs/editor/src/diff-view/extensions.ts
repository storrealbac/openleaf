import { defaultKeymap } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { latexLanguage } from 'codemirror-lang-latex';
import { bibtexLanguage } from '../bibtex';
import { themeFollowingDarkClass } from '../theme';
import { diffColours, type DiffColours } from './colours';

export type DiffLanguage = 'latex' | 'bibtex' | 'plain';

export const diffCompartments = {
  language: new Compartment(),
  label: new Compartment(),
  phrases: new Compartment(),
};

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

const diffTheme = EditorView.theme({
  '&': colourVariables(diffColours.light),
  '.dark &': colourVariables(diffColours.dark),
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
    EditorView.contentAttributes.of({ tabindex: '0' }),
  ];
}
