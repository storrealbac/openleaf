// Public API of @lib/i18n: the UI languages, the i18next setup, the language
// switcher, and helpers that turn the catalogs into the text props other
// libraries take (CodeMirror phrases, PDF viewer labels). See README.md.
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { Namespace, Resources } from './resources';

export { detectLanguage, isLanguage, languageNames, supportedLanguages, type Language } from './languages';
export { namespaces, type Catalogs, type Namespace, type Resources } from './resources';
export {
  chooseLanguage,
  createI18n,
  directionOf,
  loadI18n,
  preferredLanguage,
  rememberedLanguage,
  rememberLanguage,
  LANGUAGE_STORAGE_KEY,
  type LanguageDocument,
  type LanguageStorage,
  type LoadI18nOptions,
} from './setup';
export { textsWithoutCatalogs, type TextsWithoutCatalogs } from './without-catalogs';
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

/** A namespace first, then every other one: the shape that lets `t` take `ns:key`. */
type WithOtherNamespaces<N extends Namespace> = readonly [N, ...Exclude<Namespace, N>[]];

/**
 * The translate function for one namespace (default `common`): its keys bare,
 * and the keys of any other namespace as `t('ns:key')`, all typed.
 * Only `namespace` is waited for (the component suspends until it loads); a
 * key of another namespace needs that namespace loaded already, for example
 * through `loadI18n({ namespaces })`, or it renders as the key.
 */
export function useT<N extends Namespace = 'common'>(namespace?: N): TFunction<WithOtherNamespaces<N>> {
  // At runtime i18next resolves `ns:key` with any t; only the type is widened.
  return useTranslation(namespace ?? 'common').t as unknown as TFunction<WithOtherNamespaces<N>>;
}
