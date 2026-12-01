import i18next, { type i18n, type InitOptions, type ResourceStore } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { formatBytes, formatDuration } from './format';
import { detectLanguage, isLanguage, supportedLanguages, type Language } from './languages';
import { lazyCatalogs, loadCatalog } from './lazy';
import type { Catalogs, Namespace } from './resources';

export interface LanguageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LanguageDocument {
  documentElement: { lang: string; dir: string };
}

export const LANGUAGE_STORAGE_KEY = 'ui-language';

const storages = new WeakMap<ResourceStore, LanguageStorage>();
const onDemand = new WeakSet<ResourceStore>();
let choices = 0;

function baseOptions(): InitOptions {
  return {
    fallbackLng: 'en',
    supportedLngs: [...supportedLanguages],
    nonExplicitSupportedLngs: false,
    load: 'languageOnly',
    defaultNS: 'common',
    fallbackNS: false,
    interpolation: { escapeValue: false },
    returnNull: false,
  };
}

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
    return null;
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
  language?: Language;
  namespaces?: readonly Namespace[];
  storage?: LanguageStorage | null;
  browserLanguages?: readonly string[];
  document?: LanguageDocument | null;
}

export function preferredLanguage(options: Pick<LoadI18nOptions, 'storage' | 'browserLanguages'> = {}): Language {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  return detectLanguage({ stored: readStored(storage), browser: options.browserLanguages ?? defaultBrowserLanguages() });
}

export function directionOf(language: Language): 'ltr' | 'rtl' {
  return i18next.dir(language);
}

export function rememberedLanguage(instance: i18n): Language | null {
  const stored = readStored(storages.get(instance.store) ?? null);
  return isLanguage(stored) ? stored : null;
}

function namespacesOf(instance: i18n): readonly string[] {
  return [instance.options.ns ?? []].flat();
}

export async function loadI18n(options: LoadI18nOptions = {}): Promise<i18n> {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const language = options.language ?? preferredLanguage(options);
  const instance = i18next.createInstance();
  instance.use(lazyCatalogs).use(initReactI18next);
  await instance.init({
    ...baseOptions(),
    lng: language,
    ns: ['common', ...(options.namespaces ?? []).filter((ns) => ns !== 'common')],
    fallbackLng: false,
  });
  onDemand.add(instance.store);
  if (storage) storages.set(instance.store, storage);
  const missing = namespacesOf(instance).filter((ns) => !instance.hasResourceBundle(language, ns));
  if (missing.length > 0) throw new Error(`could not load the catalogs ${missing.map((ns) => `${language}/${ns}`).join(', ')}`);
  wire(instance, options.document === undefined ? defaultDocument() : options.document);
  return instance;
}

export function rememberLanguage(instance: i18n, language: Language): void {
  if (!isLanguage(language)) throw new Error(`unsupported language ${String(language)}`);
  choices++;
  try {
    storages.get(instance.store)?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {}
}

export async function chooseLanguage(instance: i18n, language: Language): Promise<void> {
  if (!isLanguage(language)) throw new Error(`unsupported language ${String(language)}`);
  const choice = ++choices;
  if (onDemand.has(instance.store)) {
    const needed = namespacesOf(instance).filter((ns) => !instance.hasResourceBundle(language, ns));
    const catalogs = await Promise.all(needed.map(async (ns) => ({ ns, texts: await loadCatalog(language, ns) })));
    if (choice !== choices) return;
    for (const { ns, texts } of catalogs) instance.addResourceBundle(language, ns, texts);
  }
  rememberLanguage(instance, language);
  await instance.changeLanguage(language);
}
