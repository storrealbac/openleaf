import { createI18n, isLanguage, type Catalogs, type Language, type Namespace } from '@lib/i18n';
import type { i18n as I18n } from 'i18next';

/** The namespaces the public pages show. */
export const PUBLIC_NAMESPACES = ['common', 'landing', 'privacy'] as const satisfies readonly Namespace[];

/**
 * What the public layout's loader returns. The loader runs at build time
 * (the pages are prerendered), so each page's HTML carries its own language's
 * catalogs and nothing else; the JavaScript bundle carries none.
 */
export interface PublicCatalogs {
  language: Language;
  catalogs: Catalogs;
}

/** The public layout's loader data, found among the matches a `meta` function gets. */
export function publicCatalogsOf(matches: readonly { id: string; loaderData: unknown }[]): PublicCatalogs | null {
  for (const match of matches) {
    const data = match.loaderData as Partial<PublicCatalogs> | undefined;
    if (match.id === 'routes/public-layout' && data && isLanguage(data.language) && data.catalogs) {
      return { language: data.language, catalogs: data.catalogs };
    }
  }
  return null;
}

const instances = new Map<Language, I18n>();

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The public pages' i18n, from the catalogs of the page's language: ready
 * synchronously, so a page prerenders and hydrates in the language of its URL.
 * Picking a language here is remembered for the editor too.
 */
export function publicI18n({ language, catalogs }: PublicCatalogs): I18n {
  let instance = instances.get(language);
  if (!instance) {
    instance = createI18n(language, { [language]: catalogs }, { storage: storage(), document: null });
    instances.set(language, instance);
  }
  // The language switcher changes the instance's language before the page of the
  // new language loads; this instance holds only its own language's catalogs.
  if (instance.language !== language) void instance.changeLanguage(language);
  return instance;
}
