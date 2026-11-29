import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * CodeMirror's own panel text (search and replace, go to line, diagnostics,
 * completions, folding), keyed by the exact English phrase CodeMirror looks up,
 * mapped to the key under `editor:codemirror.` that translates it. A test scans
 * the installed @codemirror packages so a new phrase cannot slip through.
 * `$` in a phrase is where CodeMirror puts a number; translations keep it.
 */
export const codemirrorPhraseKeys = {
  // @codemirror/search
  Find: 'find',
  Replace: 'replace',
  next: 'next',
  previous: 'previous',
  all: 'all',
  'match case': 'matchCase',
  regexp: 'regexp',
  'by word': 'byWord',
  replace: 'replaceOne',
  'replace all': 'replaceAll',
  close: 'close',
  'current match': 'currentMatch',
  'on line': 'onLine',
  'replaced $ matches': 'replacedMatches',
  'replaced match on line $': 'replacedMatchOnLine',
  'Go to line': 'goToLine',
  go: 'go',
  // @codemirror/lint
  Diagnostics: 'diagnostics',
  'No diagnostics': 'noDiagnostics',
  // @codemirror/autocomplete
  Completions: 'completions',
  // @codemirror/language
  'Folded lines': 'foldedLines',
  'Unfolded lines': 'unfoldedLines',
  to: 'to',
  'folded code': 'foldedCode',
  unfold: 'unfold',
  'Fold line': 'foldLine',
  'Unfold line': 'unfoldLine',
  // @codemirror/view
  'Control character': 'controlCharacter',
  // @codemirror/commands
  'Selection deleted': 'selectionDeleted',
} as const satisfies Record<string, string>;

export type CodemirrorPhrase = keyof typeof codemirrorPhraseKeys;

/**
 * The phrases map for `EditorState.phrases.of(...)`, or the `phrases` prop
 * of `LatexEditor`, in the language of `t` (from `useTranslation('editor')` or `i18n.getFixedT(null, 'editor')`).
 */
export function codemirrorPhrases(t: TFunction<'editor'>): Readonly<Record<CodemirrorPhrase, string>> {
  const out = {} as Record<CodemirrorPhrase, string>;
  for (const [phrase, key] of Object.entries(codemirrorPhraseKeys) as [CodemirrorPhrase, (typeof codemirrorPhraseKeys)[CodemirrorPhrase]][]) {
    out[phrase] = t(`codemirror.${key}`);
  }
  return out;
}

/**
 * `codemirrorPhrases` in the current UI language. The same object until the
 * language changes, so the editor is not reconfigured on every render.
 */
export function useCodemirrorPhrases(): Readonly<Record<CodemirrorPhrase, string>> {
  const { t } = useTranslation('editor');
  return useMemo(() => codemirrorPhrases(t), [t]);
}
