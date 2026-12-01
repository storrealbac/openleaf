import { chooseLanguage, languageNames, useT, type Language } from '@lib/i18n';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

/** Says that a language could not be loaded; the app stays in the one it is in. */
export function useLanguageFailed(): (language: Language) => void {
  const t = useT();
  return (language) => toast.error(t('language.failed', { language: languageNames[language] }));
}

/** Switches the app's language, or says that it could not be loaded. */
export function useChooseLanguage(): (language: Language) => void {
  const { i18n } = useTranslation();
  const failed = useLanguageFailed();
  return (language) => {
    chooseLanguage(i18n, language).catch(() => failed(language));
  };
}
