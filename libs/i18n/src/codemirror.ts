import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export const codemirrorPhraseKeys = {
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
  Diagnostics: 'diagnostics',
  'No diagnostics': 'noDiagnostics',
  Completions: 'completions',
  'Folded lines': 'foldedLines',
  'Unfolded lines': 'unfoldedLines',
  to: 'to',
  'folded code': 'foldedCode',
  unfold: 'unfold',
  'Fold line': 'foldLine',
  'Unfold line': 'unfoldLine',
  'Control character': 'controlCharacter',
  'Selection deleted': 'selectionDeleted',
} as const satisfies Record<string, string>;

export type CodemirrorPhrase = keyof typeof codemirrorPhraseKeys;

export function codemirrorPhrases(t: TFunction<'editor'>): Readonly<Record<CodemirrorPhrase, string>> {
  const out = {} as Record<CodemirrorPhrase, string>;
  for (const [phrase, key] of Object.entries(codemirrorPhraseKeys) as [CodemirrorPhrase, (typeof codemirrorPhraseKeys)[CodemirrorPhrase]][]) {
    out[phrase] = t(`codemirror.${key}`);
  }
  return out;
}

export function useCodemirrorPhrases(): Readonly<Record<CodemirrorPhrase, string>> {
  const { t } = useTranslation('editor');
  return useMemo(() => codemirrorPhrases(t), [t]);
}
