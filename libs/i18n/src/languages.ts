export const supportedLanguages = ['en', 'es', 'de', 'fr'] as const;
export type Language = (typeof supportedLanguages)[number];

export const languageNames: Readonly<Record<Language, string>> = {
  en: 'English',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (supportedLanguages as readonly string[]).includes(value);
}

export function detectLanguage(input: { stored: string | null; browser: readonly string[] }): Language {
  if (isLanguage(input.stored)) return input.stored;
  for (const tag of input.browser) {
    const base = tag.toLowerCase().split('-')[0];
    if (isLanguage(base)) return base;
  }
  return 'en';
}
