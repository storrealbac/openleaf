// Public API of @lib/i18n: the UI languages, the i18next setup, the language
// switcher, and helpers that turn the catalogs into the text props other
// libraries take (CodeMirror phrases, PDF viewer labels). See README.md.
import { useTranslation } from 'react-i18next';
import type { Namespace, Resources } from './resources';

export { detectLanguage, isLanguage, languageNames, supportedLanguages, type Language } from './languages';
export { namespaces, type Namespace, type Resources } from './resources';
export {
  chooseLanguage,
  initI18n,
  loadI18n,
  LANGUAGE_STORAGE_KEY,
  type LanguageDocument,
  type LanguageStorage,
  type LoadI18nOptions,
} from './setup';
export { formatBytes, formatDuration, formatRelativeTime } from './format';
export { codemirrorPhraseKeys, codemirrorPhrases, useCodemirrorPhrases, type CodemirrorPhrase } from './codemirror';
export { pdfViewerLabels, usePdfViewerLabels, type PdfLabels } from './pdf';
export { LanguageSwitcher, type LanguageSwitcherProps } from './LanguageSwitcher';

// Keys are typed from the English catalogs: `t('editor:recompile')` and
// `useT('compile')('status.upToDate')` are checked at compile time.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: Resources;
  }
}

/** The translate function for one namespace (default `common`). Other namespaces: `t('ns:key')`. */
export function useT<N extends Namespace = 'common'>(namespace?: N) {
  return useTranslation(namespace ?? 'common').t;
}
