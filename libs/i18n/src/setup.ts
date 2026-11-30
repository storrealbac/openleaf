import i18next, { type i18n, type InitOptions } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { formatBytes, formatDuration } from './format';
import { detectLanguage, isLanguage, supportedLanguages, type Language } from './languages';
import { lazyCatalogs } from './lazy';
import type { Catalogs, Namespace } from './resources';

/** Where the chosen language is remembered. `localStorage` fits. */
export interface LanguageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The part of `document` kept in sync with the language: `<html lang dir>`. */
export interface LanguageDocument {
  documentElement: { lang: string; dir: string };
}

/** The storage key of the chosen language. */
export const LANGUAGE_STORAGE_KEY = 'ui-language';

const storages = new WeakMap<i18n, LanguageStorage>();

function baseOptions(): InitOptions {
  return {
    fallbackLng: 'en',
    supportedLngs: [...supportedLanguages],
    nonExplicitSupportedLngs: false,
    load: 'languageOnly',
    defaultNS: 'common',
    fallbackNS: false,
    // React escapes text itself.
    interpolation: { escapeValue: false },
    returnNull: false,
  };
}

/** Adds the catalogs' own formatters and keeps `<html lang dir>` in step. */
function wire(instance: i18n, doc: LanguageDocument | null): void {
  instance.services.formatter?.add('bytes', (value: number, lng: string | undefined) => formatBytes(value, lng ?? 'en'));
  instance.services.formatter?.add('duration', (value: number, lng: string | undefined) =>
    formatDuration(value, lng ?? 'en'),
  );
  if (doc) {
    const sync = (lng: string) => {
      doc.documentElement.lang = lng;
      doc.documentElement.dir = instance.dir(lng);
    };
    instance.on('languageChanged', sync);
    if (instance.language) sync(instance.language);
  }
}

function defaultDocument(): LanguageDocument | null {
  return typeof document === 'undefined' ? null : document;
}

function defaultStorage(): LanguageStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // some browsers throw on access when storage is blocked
  }
}

function defaultBrowserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages.length > 0 ? navigator.languages : [navigator.language];
}

function readStored(storage: LanguageStorage | null): string | null {
  try {
    return storage?.getItem(LANGUAGE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * An i18next instance from catalogs already in hand, ready synchronously: a
 * prerendered page hydrating with the catalogs its build-time loader returned,
 * for example. Only the namespaces given are available. Does not remember
 * choices unless given a `storage`. For every catalog bundled, see
 * `initI18n` in `@lib/i18n/bundled`.
 */
export function createI18n(
  language: Language,
  resources: Readonly<Partial<Record<Language, Catalogs>>>,
  options: { document?: LanguageDocument | null; storage?: LanguageStorage | null } = {},
): i18n {
  const instance = i18next.createInstance();
  instance.use(initReactI18next);
  const ns = [...new Set(Object.values(resources).flatMap((catalogs) => Object.keys(catalogs ?? {})))];
  void instance.init({
    ...baseOptions(),
    lng: language,
    ns: ns.length > 0 ? ns : ['common'],
    resources: resources as Record<string, Record<string, Record<string, unknown>>>,
    initAsync: false,
  });
  if (options.storage) storages.set(instance, options.storage);
  wire(instance, options.document === undefined ? defaultDocument() : options.document);
  return instance;
}

export interface LoadI18nOptions {
  /** Use this language instead of detecting one (a prerendered `/es` page, for example). */
  language?: Language;
  /** Namespaces to load before resolving, besides `common`. Others load when first used. */
  namespaces?: readonly Namespace[];
  /** Defaults to `localStorage` when available. `null` remembers nothing. */
  storage?: LanguageStorage | null;
  /** Defaults to `navigator.languages`. */
  browserLanguages?: readonly string[];
  /** Defaults to `document`. `null` leaves the page alone. */
  document?: LanguageDocument | null;
}

/**
 * The app's i18next instance: language from the stored choice, else the
 * browser, else English; catalogs fetched per language and namespace on
 * demand; `<html lang>` kept in sync. Resolves once `common` and the given
 * namespaces are loaded.
 */
export async function loadI18n(options: LoadI18nOptions = {}): Promise<i18n> {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const language =
    options.language ??
    detectLanguage({ stored: readStored(storage), browser: options.browserLanguages ?? defaultBrowserLanguages() });
  const instance = i18next.createInstance();
  instance.use(lazyCatalogs).use(initReactI18next);
  if (storage) storages.set(instance, storage);
  await instance.init({
    ...baseOptions(),
    lng: language,
    ns: ['common', ...(options.namespaces ?? []).filter((ns) => ns !== 'common')],
    // No English fallback to download as well: `bun run i18n:check` guarantees every
    // language has every key, so only the active language's catalogs are fetched.
    fallbackLng: false,
  });
  wire(instance, options.document === undefined ? defaultDocument() : options.document);
  return instance;
}

/**
 * Remembers the user's choice of language (in the instance's `storage`),
 * without switching the instance. For a page whose URL carries the language:
 * it remembers, then navigates to the page in that language.
 */
export function rememberLanguage(instance: i18n, language: Language): void {
  if (!isLanguage(language)) throw new Error(`unsupported language ${String(language)}`);
  try {
    storages.get(instance)?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
}

/**
 * Switches the UI language because the user chose it, and remembers the
 * choice. Resolves when the new language's loaded namespaces are ready.
 */
export async function chooseLanguage(instance: i18n, language: Language): Promise<void> {
  rememberLanguage(instance, language);
  await instance.changeLanguage(language);
}
