import { isLanguage, type Language } from '@lib/i18n';
import { create } from 'zustand';

/** The language of a public page, from its URL prefix (`/es/privacy` is Spanish). */
export function languageOfPath(pathname: string): Language {
  const first = pathname.split('/')[1] ?? '';
  return isLanguage(first) && first !== 'en' ? first : 'en';
}

/** The URL of the same public page in another language. */
export function pathInLanguage(pathname: string, language: Language): string {
  const current = languageOfPath(pathname);
  const rest = current === 'en' ? pathname : pathname.slice(current.length + 1) || '/';
  if (language === 'en') return rest;
  return rest === '/' ? `/${language}` : `/${language}${rest}`;
}

/** Whether a path is one of the prerendered public pages. */
export function isPublicPath(pathname: string): boolean {
  const lang = languageOfPath(pathname);
  const rest = lang === 'en' ? pathname : pathname.slice(lang.length + 1) || '/';
  return rest === '/' || rest === '' || rest === '/privacy' || rest === '/privacy/' || rest === '/licenses' || rest === '/licenses/';
}

/** The app's current UI language, mirrored here so the root can set <html lang>. */
export const useLanguageStore = create<{ language: Language; set(language: string): void }>()((set) => ({
  language: 'en',
  set(language) {
    if (isLanguage(language)) set({ language });
  },
}));
