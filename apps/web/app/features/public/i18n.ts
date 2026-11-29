import { initI18n, type Language } from '@lib/i18n';
import type { i18n as I18n } from 'i18next';

const instances = new Map<Language, I18n>();

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The public pages' i18n: every catalog bundled, so a page prerenders and
 * hydrates synchronously in the language of its URL. Picking a language here is
 * remembered for the editor too.
 */
export function publicI18n(language: Language): I18n {
  let instance = instances.get(language);
  if (!instance) {
    instance = initI18n(language, { storage: storage(), document: null });
    instances.set(language, instance);
  }
  return instance;
}
