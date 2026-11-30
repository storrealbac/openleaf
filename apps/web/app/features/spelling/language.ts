import { SPELL_LANGUAGES, type SpellLanguage } from '@core/application';

/*
 * The spell check's languages as the app shows them (M4f). The language is the project's
 * (ProjectSettings.spellLanguage); while a project has none, the session uses the one the
 * app was opened in, mapped here: English is checked as American English.
 */

/** The spell check language for a UI language (`en`, `es`, `de`, `fr`, or a tag such as `de-AT`). */
export function spellLanguageFor(uiLanguage: string | null | undefined): SpellLanguage {
  const base = (uiLanguage ?? '').toLowerCase().split('-')[0];
  if (base === 'es' || base === 'de' || base === 'fr') return base;
  return 'en-US';
}

/** In the order the select lists them. */
export const SPELL_LANGUAGE_CHOICES: readonly SpellLanguage[] = SPELL_LANGUAGES;

/** The catalog key of a language's name (editor.json, `spellcheck.languages`). */
export const spellLanguageKey = (language: SpellLanguage) => `spellcheck.languages.${language}` as const;

/** The files the spell check is given: LaTeX sources (`.tex`, `.ltx`), not `.bib` or anything else. */
export const isLatexPath = (path: string): boolean => /\.(tex|ltx)$/i.test(path);
