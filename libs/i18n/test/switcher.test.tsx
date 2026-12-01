// Server-side render of the switcher: its accessible name and current value
// follow the UI language. Choosing a language is covered by chooseLanguage's
// tests, and in a real browser by e2e 6 (tests/e2e/06-languages.spec.ts).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { initI18n } from '../src/bundled';
import { LanguageSwitcher } from '../src/index';

function render(language: 'en' | 'es' | 'de' | 'fr') {
  const i18n = initI18n(language, { document: null });
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(LanguageSwitcher)));
}

describe('LanguageSwitcher', () => {
  it('is named "Language" in the UI language', () => {
    expect(render('en')).toContain('aria-label="Language"');
    expect(render('es')).toContain('aria-label="Idioma"');
    expect(render('de')).toContain('aria-label="Sprache"');
    expect(render('fr')).toContain('aria-label="Langue"');
  });

  it('shows the current language in its own name', () => {
    expect(render('de')).toContain('Deutsch');
    expect(render('fr')).toContain('Français');
  });
});
