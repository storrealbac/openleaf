import { describe, expect, it } from 'vitest';
import { initI18n } from '../src/bundled';
import { chooseLanguage, createI18n, loadI18n, namespaces, rememberLanguage, supportedLanguages, type LanguageStorage } from '../src/index';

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

function fakeDocument() {
  return { documentElement: { lang: '', dir: '' } };
}

describe('initI18n (bundled, synchronous)', () => {
  it('translates every namespace right away', () => {
    const i18n = initI18n('es');
    expect(i18n.t('common:language.label')).toBe('Idioma');
    for (const ns of namespaces) expect(i18n.hasLoadedNamespace(ns)).toBe(true);
    expect(i18n.t('pdf:zoomIn')).not.toBe('zoomIn');
  });

  // The product name lives only in common:appName; every other value nests it, so it must resolve.
  it('resolves every $t(...) nested in a catalog, in every language', () => {
    for (const lang of supportedLanguages) {
      const i18n = initI18n(lang);
      // Keys built at run time: the typed t accepts only the literal keys of the catalogs.
      const translate = i18n.t as (key: string) => string;
      const name = translate('common:appName');
      expect(name).not.toBe('appName');
      let nested = 0;
      for (const ns of namespaces) {
        const walk = (node: unknown, path: string[]): void => {
          if (typeof node === 'string') {
            if (!node.includes('$t(')) return;
            nested++;
            const key = `${ns}:${path.join('.')}`;
            const out = translate(key);
            expect(out, `${lang} ${key}`).not.toContain('$t(');
            if (node.includes('$t(common:appName)')) expect(out, `${lang} ${key}`).toContain(name);
          } else if (node && typeof node === 'object') {
            for (const [k, v] of Object.entries(node)) walk(v, [...path, k]);
          }
        };
        walk(i18n.getResourceBundle(lang, ns), []);
      }
      expect(nested, lang).toBeGreaterThan(0);
    }
  });

  it('sets lang and dir on the document it is given', () => {
    const doc = fakeDocument();
    initI18n('de', { document: doc });
    expect(doc.documentElement).toEqual({ lang: 'de', dir: 'ltr' });
  });
});

describe('createI18n (catalogs in hand, synchronous)', () => {
  it('translates the namespaces it is given, right away', () => {
    const i18n = createI18n(
      'de',
      { de: { common: { appName: 'X', language: { label: 'Sprache' } }, pdf: { zoomIn: 'Vergrößern' } } },
      { document: null },
    );
    expect(i18n.t('common:language.label')).toBe('Sprache');
    expect(i18n.t('pdf:zoomIn')).toBe('Vergrößern');
    expect(i18n.exists('editor:recompile')).toBe(false);
  });
});

describe('plural forms (Intl.PluralRules)', () => {
  it('uses one and other in English and German', () => {
    expect(initI18n('en').t('compile:status.latexError', { count: 1 })).toBe('1 LaTeX error');
    expect(initI18n('en').t('compile:status.latexError', { count: 3 })).toBe('3 LaTeX errors');
    expect(initI18n('de').t('compile:status.latexError', { count: 1 })).toBe('1 LaTeX-Fehler');
  });

  it('treats 0 as singular in French and 1,000,000 as "many" in Spanish', () => {
    expect(initI18n('fr').t('files:upload.done', { count: 0 })).toBe('0 fichier ajouté.');
    expect(initI18n('fr').t('files:upload.done', { count: 2 })).toBe('2 fichiers ajoutés.');
    expect(initI18n('es').t('projects:list.count', { count: 1_000_000 })).toBe('1.000.000 de proyectos');
    expect(initI18n('es').t('projects:list.count', { count: 2 })).toBe('2 proyectos');
  });
});

describe('formatters', () => {
  it('formats byte counts in the UI language', () => {
    const t = initI18n('de').t;
    expect(t('compile:status.loadingEngine', { loaded: 12_345_678, total: 30_000_000 })).toBe(
      'LaTeX-Engine wird heruntergeladen: 12,3 MB von 30 MB',
    );
    // The project list no longer shows a size (M4g), so the small sizes are checked on the engine's line.
    expect(initI18n('en').t('compile:status.loadingEngineUnknownTotal', { loaded: 2048 })).toBe('Downloading the LaTeX engine: 2 kB');
    expect(initI18n('en').t('compile:status.loadingEngineUnknownTotal', { loaded: 512 })).toBe('Downloading the LaTeX engine: 512 byte');
  });

  it('formats durations as milliseconds below a second and seconds above', () => {
    const t = initI18n('en').t;
    expect(t('selftest:duration', { duration: 42 })).toBe('42 ms');
    expect(t('compile:status.details', { duration: 1234, count: 2 })).toBe('Compiled in 1.2 sec, 2 passes');
    expect(initI18n('fr').t('selftest:duration', { duration: 1500 })).toBe('1,5\u202fs');
  });
});

describe('loadI18n (detected language, namespaces on demand)', () => {
  it('uses the stored choice over the browser languages', async () => {
    const i18n = await loadI18n({ storage: memoryStorage('fr'), browserLanguages: ['de-DE'], document: null });
    expect(i18n.language).toBe('fr');
  });

  it('falls back to the browser language, then English', async () => {
    const de = await loadI18n({ storage: memoryStorage(), browserLanguages: ['de-AT', 'en'], document: null });
    expect(de.language).toBe('de');
    const en = await loadI18n({ storage: memoryStorage(), browserLanguages: ['ja'], document: null });
    expect(en.language).toBe('en');
  });

  it('loads only common at first, and other namespaces when asked', async () => {
    const i18n = await loadI18n({ language: 'es', storage: null, browserLanguages: [], document: null });
    expect(i18n.hasLoadedNamespace('common')).toBe(true);
    expect(i18n.exists('editor:recompile')).toBe(false);
    await i18n.loadNamespaces('editor');
    expect(i18n.t('editor:recompile')).toBe('Volver a compilar');
  });

  it('loads the catalogs of its language only, not English as a fallback', async () => {
    const i18n = await loadI18n({ language: 'de', namespaces: ['pdf'], storage: null, browserLanguages: [], document: null });
    expect(i18n.hasResourceBundle('de', 'common')).toBe(true);
    expect(i18n.hasResourceBundle('en', 'common')).toBe(false);
    expect(i18n.hasResourceBundle('en', 'pdf')).toBe(false);
    expect(i18n.hasLoadedNamespace('pdf')).toBe(true);
  });

  it('keeps <html lang> in sync and stores an explicit choice', async () => {
    const storage = memoryStorage();
    const doc = fakeDocument();
    const i18n = await loadI18n({ storage, browserLanguages: ['en-GB'], document: doc });
    expect(doc.documentElement.lang).toBe('en');
    expect(storage.value).toBeNull();

    await chooseLanguage(i18n, 'es');
    expect(i18n.language).toBe('es');
    expect(doc.documentElement.lang).toBe('es');
    expect(doc.documentElement.dir).toBe('ltr');
    expect(storage.value).toBe('es');
    expect(i18n.t('common:language.label')).toBe('Idioma');
  });

  it('remembers a choice without switching the instance', async () => {
    const storage = memoryStorage();
    const i18n = await loadI18n({ language: 'fr', storage, browserLanguages: [], document: null });
    rememberLanguage(i18n, 'de');
    expect(storage.value).toBe('de');
    expect(i18n.language).toBe('fr');
  });

  it('survives storage that throws', async () => {
    const broken: LanguageStorage = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    };
    const i18n = await loadI18n({ storage: broken, browserLanguages: ['fr'], document: null });
    expect(i18n.language).toBe('fr');
    await chooseLanguage(i18n, 'de');
    expect(i18n.language).toBe('de');
  });
});
