import i18next, { type i18n, type InitOptions, type ResourceStore } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { formatBytes, formatDuration } from './format';
import { detectLanguage, isLanguage, supportedLanguages, type Language } from './languages';
import { lazyCatalogs, loadCatalog } from './lazy';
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

// Kept by the instance's `store`, not by the instance: the `i18n` a component gets from useTranslation is a Proxy of the
// instance, a new one for each component and language, and the store behind it is the same object. An instance has its
// store from `init` on.
const storages = new WeakMap<ResourceStore, LanguageStorage>();
/** The instances whose catalogs are fetched on demand, by their store. */
const onDemand = new WeakSet<ResourceStore>();
/** The person's choices of language on this page so far, counted: a choice still loading gives way to a later one. */
let choices = 0;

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
  if (options.storage) storages.set(instance.store, options.storage);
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

/** The language `loadI18n` uses: the stored choice, else the browser's, else English. */
export function preferredLanguage(options: Pick<LoadI18nOptions, 'storage' | 'browserLanguages'> = {}): Language {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  return detectLanguage({ stored: readStored(storage), browser: options.browserLanguages ?? defaultBrowserLanguages() });
}

/** The direction a language is read in, for `<html dir>`. */
export function directionOf(language: Language): 'ltr' | 'rtl' {
  return i18next.dir(language);
}

/** The choice in the instance's storage, which another page may have changed since the instance was made. */
export function rememberedLanguage(instance: i18n): Language | null {
  const stored = readStored(storages.get(instance.store) ?? null);
  return isLanguage(stored) ? stored : null;
}

/** The namespaces an instance has been asked for. */
function namespacesOf(instance: i18n): readonly string[] {
  return [instance.options.ns ?? []].flat();
}

/**
 * The app's i18next instance: language from the stored choice, else the
 * browser, else English; catalogs fetched per language and namespace on
 * demand; `<html lang>` kept in sync. Resolves once `common` and the given
 * namespaces are loaded, and rejects when one of them does not arrive (asked
 * again, it starts anew).
 */
export async function loadI18n(options: LoadI18nOptions = {}): Promise<i18n> {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const language = options.language ?? preferredLanguage(options);
  const instance = i18next.createInstance();
  instance.use(lazyCatalogs).use(initReactI18next);
  await instance.init({
    ...baseOptions(),
    lng: language,
    ns: ['common', ...(options.namespaces ?? []).filter((ns) => ns !== 'common')],
    // No English fallback to download as well: `bun run i18n:check` guarantees every
    // language has every key, so only the active language's catalogs are fetched.
    fallbackLng: false,
  });
  onDemand.add(instance.store);
  if (storage) storages.set(instance.store, storage);
  // i18next resolves all the same, never asks again and would draw the keys.
  const missing = namespacesOf(instance).filter((ns) => !instance.hasResourceBundle(language, ns));
  if (missing.length > 0) throw new Error(`could not load the catalogs ${missing.map((ns) => `${language}/${ns}`).join(', ')}`);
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
  choices++;
  try {
    storages.get(instance.store)?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
}

/**
 * Switches the UI language because the user chose it, and remembers the
 * choice, once the new language's catalogs are here for every namespace in
 * use. Rejects when one does not arrive: the language and the remembered
 * choice are then what they were. A choice made meanwhile takes its place.
 */
export async function chooseLanguage(instance: i18n, language: Language): Promise<void> {
  if (!isLanguage(language)) throw new Error(`unsupported language ${String(language)}`);
  const choice = ++choices;
  if (onDemand.has(instance.store)) {
    // i18next switches whether or not the catalogs come, and never asks again for one that did not.
    const needed = namespacesOf(instance).filter((ns) => !instance.hasResourceBundle(language, ns));
    const catalogs = await Promise.all(needed.map(async (ns) => ({ ns, texts: await loadCatalog(language, ns) })));
    if (choice !== choices) return;
    for (const { ns, texts } of catalogs) instance.addResourceBundle(language, ns, texts);
  }
  rememberLanguage(instance, language);
  await instance.changeLanguage(language);
}
