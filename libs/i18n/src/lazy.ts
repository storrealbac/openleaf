import type { BackendModule, ReadCallback } from 'i18next';
import { isLanguage } from './languages';
import { namespaces, type Namespace } from './resources';

function isNamespace(value: string): value is Namespace {
  return (namespaces as readonly string[]).includes(value);
}

/**
 * Loads one catalog. The bundler turns this template into one chunk per
 * language and namespace, so the app downloads only what it shows.
 */
export async function loadCatalog(language: string, namespace: string): Promise<Record<string, unknown>> {
  if (!isLanguage(language) || !isNamespace(namespace)) {
    throw new Error(`no catalog for ${language}/${namespace}`);
  }
  const module = (await import(`../locales/${language}/${namespace}.json`)) as { default: Record<string, unknown> };
  return module.default;
}

/** An i18next backend that reads the catalogs in locales/ on demand. */
export const lazyCatalogs: BackendModule = {
  type: 'backend',
  init() {},
  read(language: string, namespace: string, callback: ReadCallback) {
    loadCatalog(language, namespace).then(
      (data) => callback(null, data),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), false),
    );
  },
};
