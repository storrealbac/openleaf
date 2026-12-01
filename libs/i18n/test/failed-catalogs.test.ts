// Catalogs that do not arrive (offline, or a deploy removed them): no page is ever drawn with raw keys, and a catalog
// that failed is asked for again. The real catalogs, each download of one held or failed by the test.
import type { i18n as I18n, ReadCallback } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Lazy from '../src/lazy';
import { chooseLanguage, createI18n, loadI18n, rememberLanguage, type LanguageStorage } from '../src/index';

/** What stands before a catalog's download: `es/editor` fails, or waits, while it has an entry. */
const before = vi.hoisted(() => new Map<string, () => Promise<void>>());
const asked = vi.hoisted((): string[] => []);

vi.mock('../src/lazy', async (original) => {
  const real = await original<typeof Lazy>();
  const loadCatalog = async (language: string, namespace: string) => {
    asked.push(`${language}/${namespace}`);
    await before.get(`${language}/${namespace}`)?.();
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      real.lazyCatalogs.read(language, namespace, (error, data) => (error ? reject(error as Error) : resolve(data as Record<string, unknown>)));
    });
  };
  const read = (language: string, namespace: string, callback: ReadCallback) => {
    loadCatalog(language, namespace).then(
      (data) => callback(null, data),
      (error: Error) => callback(error, false),
    );
  };
  return { loadCatalog, lazyCatalogs: { ...real.lazyCatalogs, read } };
});

const offline = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));

/** Holds a catalog's download until the test lets it arrive. */
function hold(catalog: string): () => void {
  let arrive = (): void => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  before.set(catalog, () => held);
  return arrive;
}

function memoryStorage(initial: string | null = null): LanguageStorage & { value: string | null } {
  return {
    value: initial,
    getItem() {
      return this.value;
    },
    setItem(_key: string, value: string) {
      this.value = value;
    },
  };
}

/** The i18n a component gets: not the instance itself, but a Proxy of it that react-i18next makes. */
function inAComponent(instance: I18n): I18n {
  let given: I18n | null = null;
  function Switcher() {
    given = useTranslation('common').i18n;
    return null;
  }
  renderToStaticMarkup(createElement(I18nextProvider, { i18n: instance }, createElement(Switcher)));
  if (!given) throw new Error('nothing was rendered');
  return given;
}

beforeEach(() => {
  before.clear();
  asked.length = 0;
});

describe('loadI18n when a catalog does not arrive (shell, cx1 and cx2)', () => {
  it.each(['common', 'projects'] as const)('rejects when %s fails, and asked again it gives the texts', async (namespace) => {
    before.set(`en/${namespace}`, offline);
    const load = () => loadI18n({ namespaces: ['projects', 'editor'], storage: null, browserLanguages: ['en'], document: null });
    await expect(load().then((i18n) => i18n.t('projects:title'))).rejects.toThrow(`en/${namespace}`);

    before.clear();
    const i18n = await load();
    expect(i18n.t('common:language.label')).toBe('Language');
    expect(i18n.t('projects:title')).toBe('Projects');
    expect(asked.filter((c) => c === `en/${namespace}`)).toHaveLength(2);
  });
});

describe.each([
  ['given the instance', (i18n: I18n) => i18n],
  ['given a component’s i18n, as the switcher and the menus do', inAComponent],
])('chooseLanguage when a catalog does not arrive (shell, cx3), %s', (_how, as) => {
  const load = async (storage: LanguageStorage) => as(await loadI18n({ namespaces: ['projects', 'editor'], storage, browserLanguages: ['en'], document: null }));

  it.each(['common', 'editor'] as const)('rejects when its %s fails: the language, its texts and the remembered choice stay', async (namespace) => {
    const storage = memoryStorage();
    const i18n = await load(storage);
    const told: string[] = [];
    i18n.on('languageChanged', (lng) => told.push(lng));
    before.set(`es/${namespace}`, offline);
    await expect(chooseLanguage(i18n, 'es')).rejects.toThrow('Failed to fetch');
    expect(i18n.language).toBe('en');
    expect(i18n.resolvedLanguage).toBe('en');
    expect(i18n.t('common:language.label')).toBe('Language');
    expect(i18n.t('editor:recompile')).toBe('Recompile');
    expect(told).toEqual([]);
    expect(storage.value).toBeNull();

    // Chosen again with the network back, it is asked for again.
    before.clear();
    await chooseLanguage(i18n, 'es');
    expect(i18n.language).toBe('es');
    expect(i18n.t('common:language.label')).toBe('Idioma');
    expect(i18n.t('editor:recompile')).toBe('Volver a compilar');
    expect(storage.value).toBe('es');
  });

  it('stays in the old language until the new one is whole, and loads only the namespaces in use', async () => {
    const storage = memoryStorage();
    const i18n = await load(storage);
    asked.length = 0;
    const arrive = hold('de/editor');
    const chosen = chooseLanguage(i18n, 'de');
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    expect(i18n.language).toBe('en');
    expect(i18n.t('projects:title')).toBe('Projects');
    expect(storage.value).toBeNull();
    arrive();
    await chosen;
    expect(i18n.language).toBe('de');
    expect(i18n.t('projects:title')).toBe('Projekte');
    expect(storage.value).toBe('de');
    expect([...asked].sort()).toEqual(['de/common', 'de/editor', 'de/projects']);
  });

  it('the last choice wins, however late the one before it arrives', async () => {
    const storage = memoryStorage();
    const i18n = await load(storage);
    const arrive = hold('es/common');
    const spanish = chooseLanguage(i18n, 'es');
    await chooseLanguage(i18n, 'de');
    expect(i18n.language).toBe('de');
    arrive();
    await spanish;
    expect(i18n.language).toBe('de');
    expect(storage.value).toBe('de');
  });

  it('also when the last choice was made on a public page, which has its own instance and only remembers', async () => {
    const storage = memoryStorage();
    const i18n = await load(storage);
    const publicPage = as(createI18n('fr', { fr: { common: {} } }, { storage, document: null }));
    const arrive = hold('es/common');
    const spanish = chooseLanguage(i18n, 'es');
    rememberLanguage(publicPage, 'fr');
    arrive();
    await spanish;
    expect(i18n.language).toBe('en');
    expect(storage.value).toBe('fr');
  });
});
