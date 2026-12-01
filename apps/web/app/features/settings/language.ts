import { chooseLanguage, languageNames, useT, type Language } from '@lib/i18n';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

export function useLanguageFailed(): (language: Language) => void {
  const t = useT();
  return (language) => toast.error(t('language.failed', { language: languageNames[language] }));
}

export function useChooseLanguage(): (language: Language) => void {
  const { i18n } = useTranslation();
  const failed = useLanguageFailed();
  return (language) => {
    chooseLanguage(i18n, language).catch(() => failed(language));
  };
}
