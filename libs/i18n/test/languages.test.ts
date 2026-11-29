import { describe, expect, it } from 'vitest';
import { detectLanguage, isLanguage, languageNames, supportedLanguages } from '../src/languages';

describe('supportedLanguages', () => {
  it('lists the four M1 languages, English first', () => {
    expect([...supportedLanguages]).toEqual(['en', 'es', 'de', 'fr']);
  });

  it('names each language in itself', () => {
    expect(languageNames).toEqual({ en: 'English', es: 'Español', de: 'Deutsch', fr: 'Français' });
  });

  it('recognizes only supported codes', () => {
    expect(isLanguage('de')).toBe(true);
    expect(isLanguage('it')).toBe(false);
    expect(isLanguage(null)).toBe(false);
  });
});

describe('detectLanguage', () => {
  it('prefers a stored choice', () => {
    expect(detectLanguage({ stored: 'fr', browser: ['de-DE', 'en'] })).toBe('fr');
  });

  it('ignores a stored value that is not a supported language', () => {
    expect(detectLanguage({ stored: 'it', browser: ['de-DE'] })).toBe('de');
  });

  it('takes the first browser language that is supported, by its base code', () => {
    expect(detectLanguage({ stored: null, browser: ['it-IT', 'es-419', 'fr'] })).toBe('es');
    expect(detectLanguage({ stored: null, browser: ['FR-ca'] })).toBe('fr');
  });

  it('falls back to English', () => {
    expect(detectLanguage({ stored: null, browser: ['ja-JP', 'pt-BR'] })).toBe('en');
    expect(detectLanguage({ stored: null, browser: [] })).toBe('en');
  });
});
