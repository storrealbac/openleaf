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

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: Resources;
  }
}

type WithOtherNamespaces<N extends Namespace> = readonly [N, ...Exclude<Namespace, N>[]];

export function useT<N extends Namespace = 'common'>(namespace?: N): TFunction<WithOtherNamespaces<N>> {
  return useTranslation(namespace ?? 'common').t as unknown as TFunction<WithOtherNamespaces<N>>;
}
