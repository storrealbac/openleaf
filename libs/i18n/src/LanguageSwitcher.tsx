import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lib/ui';
import { useTranslation } from 'react-i18next';
import { isLanguage, languageNames, supportedLanguages, type Language } from './languages';
import { chooseLanguage, rememberLanguage } from './setup';

const items = supportedLanguages.map((value) => ({ value, label: languageNames[value] }));

export interface LanguageSwitcherProps {
  className?: string;
  /** Called after the new language is active. */
  onChange?(language: Language): void;
  /** Called when the language could not be loaded: the UI, and this select, stay in the current one. */
  onFailed?(language: Language): void;
  /**
   * Instead of switching this i18n instance, remember the choice and call
   * this (a page whose URL carries the language navigates to it). `onChange`
   * is not called then.
   */
  onNavigate?(language: Language): void;
}

/**
 * A select listing the UI languages, each in its own name. Choosing one
 * switches the whole UI, updates `<html lang>` and remembers the choice.
 */
export function LanguageSwitcher({ className, onChange, onFailed, onNavigate }: LanguageSwitcherProps) {
  const { t, i18n } = useTranslation('common');
  const current: Language = isLanguage(i18n.resolvedLanguage) ? i18n.resolvedLanguage : 'en';

  return (
    <Select
      items={items}
      value={current}
      onValueChange={(value) => {
        if (!isLanguage(value) || value === current) return;
        if (onNavigate) {
          rememberLanguage(i18n, value);
          onNavigate(value);
          return;
        }
        void chooseLanguage(i18n, value).then(
          () => onChange?.(value),
          () => onFailed?.(value),
        );
      }}
    >
      <SelectTrigger aria-label={t('language.label')} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value} lang={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
