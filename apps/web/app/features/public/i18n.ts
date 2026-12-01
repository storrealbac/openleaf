import { createI18n, isLanguage, type Catalogs, type Language, type Namespace } from '@lib/i18n';
import type { i18n as I18n } from 'i18next';

export const PUBLIC_NAMESPACES = ['common', 'landing', 'privacy'] as const satisfies readonly Namespace[];

export interface PublicCatalogs {
  language: Language;
  catalogs: Catalogs;
}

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

export function publicI18n({ language, catalogs }: PublicCatalogs): I18n {
  let instance = instances.get(language);
  if (!instance) {
    instance = createI18n(language, { [language]: catalogs }, { storage: storage(), document: null });
    instances.set(language, instance);
  }
  if (instance.language !== language) void instance.changeLanguage(language);
  return instance;
}
