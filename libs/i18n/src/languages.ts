/** UI languages, in the order the language switcher lists them. */
export const supportedLanguages = ['en', 'es', 'de', 'fr'] as const;
export type Language = (typeof supportedLanguages)[number];

/** Each language's name written in that language (shown as is, never translated). */
export const languageNames: Readonly<Record<Language, string>> = {
  en: 'English',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (supportedLanguages as readonly string[]).includes(value);
}

/**
 * The UI language: a stored choice if it is supported, else the first browser
 * language whose base code is supported (`es-419` is `es`), else English.
 */
export function detectLanguage(input: { stored: string | null; browser: readonly string[] }): Language {
  if (isLanguage(input.stored)) return input.stored;
  for (const tag of input.browser) {
    const base = tag.toLowerCase().split('-')[0];
    if (isLanguage(base)) return base;
  }
  return 'en';
}
