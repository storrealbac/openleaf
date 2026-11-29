// Scaffold for @lib/i18n (Task 1). Task 9 replaces this with the full setup:
// stored/browser language choice, namespaces loaded on demand, LanguageSwitcher,
// and catalogs for the whole M1 surface.
import i18next, { type i18n } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import deCommon from '../locales/de/common.json';
import enCommon from '../locales/en/common.json';
import esCommon from '../locales/es/common.json';
import frCommon from '../locales/fr/common.json';

export const supportedLanguages = ['en', 'es', 'de', 'fr'] as const;
export type Language = (typeof supportedLanguages)[number];

const resources = {
  en: { common: enCommon },
  es: { common: esCommon },
  de: { common: deCommon },
  fr: { common: frCommon },
};

/** Initializes i18next synchronously with the bundled catalogs. */
export function initI18n(language: Language = 'en'): i18n {
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    lng: language,
    fallbackLng: 'en',
    supportedLngs: [...supportedLanguages],
    ns: ['common'],
    defaultNS: 'common',
    resources,
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  return instance;
}

/** The translate function for a namespace (default `common`). */
export function useT(namespace = 'common') {
  return useTranslation(namespace).t;
}
