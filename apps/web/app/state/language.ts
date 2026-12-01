import { isLanguage, type Language } from '@lib/i18n';
import { create } from 'zustand';

export function languageOfPath(pathname: string): Language {
  const first = pathname.split('/')[1] ?? '';
  return isLanguage(first) && first !== 'en' ? first : 'en';
}

export function pathInLanguage(pathname: string, language: Language): string {
  const current = languageOfPath(pathname);
  const rest = current === 'en' ? pathname : pathname.slice(current.length + 1) || '/';
  if (language === 'en') return rest;
  return rest === '/' ? `/${language}` : `/${language}${rest}`;
}

export function isPublicPath(pathname: string): boolean {
  const lang = languageOfPath(pathname);
  const rest = lang === 'en' ? pathname : pathname.slice(lang.length + 1) || '/';
  return rest === '/' || rest === '' || rest === '/privacy' || rest === '/privacy/' || rest === '/licenses' || rest === '/licenses/';
}

export const useLanguageStore = create<{ language: Language; set(language: string): void }>()((set) => ({
  language: 'en',
  set(language) {
    if (isLanguage(language)) set({ language });
  },
}));
