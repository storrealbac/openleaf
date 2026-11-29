import { describe, expect, it } from 'vitest';
import { chooseLanguage, initI18n, loadI18n, namespaces, type LanguageStorage } from '../src/index';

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

  it('keeps the scaffold keys the placeholder route uses', () => {
    expect(initI18n('es').t('placeholder.action')).toBe('Empezar');
    expect(initI18n('fr').t('placeholder.action')).toBe('Commencer');
  });

  it('nests the product name', () => {
    const i18n = initI18n('en');
    expect(i18n.t('landing:hero.subtitle')).toMatch(/^OpenLeaf compiles/);
  });

  it('sets lang and dir on the document it is given', () => {
    const doc = fakeDocument();
    initI18n('de', { document: doc });
    expect(doc.documentElement).toEqual({ lang: 'de', dir: 'ltr' });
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
    expect(initI18n('en').t('projects:list.sizeValue', { size: 2048 })).toBe('2 kB');
    expect(initI18n('en').t('projects:list.sizeValue', { size: 512 })).toBe('512 byte');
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
    expect(i18n.hasLoadedNamespace('editor')).toBe(false);
    await i18n.loadNamespaces('editor');
    expect(i18n.t('editor:recompile')).toBe('Volver a compilar');
  });

  it('preloads the namespaces it is given', async () => {
    const i18n = await loadI18n({ language: 'de', namespaces: ['pdf'], storage: null, browserLanguages: [], document: null });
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
