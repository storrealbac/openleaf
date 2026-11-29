import { describe, expect, it } from 'vitest';
import { initI18n, supportedLanguages } from '../src/index';

describe('i18n scaffold', () => {
  it('supports the four M1 languages', () => {
    expect([...supportedLanguages]).toEqual(['en', 'es', 'de', 'fr']);
  });

  it('translates synchronously from the bundled catalogs', () => {
    expect(initI18n('es').t('placeholder.action')).toBe('Empezar');
    expect(initI18n('fr').t('placeholder.action')).toBe('Commencer');
  });
});
