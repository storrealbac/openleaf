import { SPELL_LANGUAGES, type SpellLanguage } from '@core/application';

export function spellLanguageFor(uiLanguage: string | null | undefined): SpellLanguage {
  const base = (uiLanguage ?? '').toLowerCase().split('-')[0];
  if (base === 'es' || base === 'de' || base === 'fr') return base;
  return 'en-US';
}

export const SPELL_LANGUAGE_CHOICES: readonly SpellLanguage[] = SPELL_LANGUAGES;

export const spellLanguageKey = (language: SpellLanguage) => `spellcheck.languages.${language}` as const;

export const isLatexPath = (path: string): boolean => /\.(tex|ltx)$/i.test(path);
