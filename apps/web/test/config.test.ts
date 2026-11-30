import { describe, expect, it } from 'vitest';
import config, { PUBLIC_PATHS } from '../react-router.config';
import { isPublicPath, languageOfPath, pathInLanguage } from '../app/state/language';

describe('web app build config', () => {
  it('builds static files only, prerendering the public pages in every language', () => {
    expect(config.ssr).toBe(false);
    expect(config.prerender).toEqual(PUBLIC_PATHS);
    expect(PUBLIC_PATHS).toEqual(['/', '/privacy', '/licenses', '/es', '/es/privacy', '/es/licenses', '/de', '/de/privacy', '/de/licenses', '/fr', '/fr/privacy', '/fr/licenses']);
  });
});

describe('public page languages', () => {
  it('reads the language from the URL prefix', () => {
    expect(languageOfPath('/')).toBe('en');
    expect(languageOfPath('/de/privacy')).toBe('de');
    expect(languageOfPath('/projects')).toBe('en');
  });

  it('maps a page to the same page in another language', () => {
    expect(pathInLanguage('/', 'fr')).toBe('/fr');
    expect(pathInLanguage('/es/privacy', 'de')).toBe('/de/privacy');
    expect(pathInLanguage('/fr', 'en')).toBe('/');
    expect(pathInLanguage('/fr/privacy', 'en')).toBe('/privacy');
  });

  it('knows which paths are public', () => {
    expect(isPublicPath('/es')).toBe(true);
    expect(isPublicPath('/privacy')).toBe(true);
    expect(isPublicPath('/de/licenses')).toBe(true);
    expect(isPublicPath('/projects')).toBe(false);
    expect(isPublicPath('/p/abc')).toBe(false);
  });
});
