import type { ProjectSession, SpellLanguage } from '@core/application';
import { useT } from '@lib/i18n';
import { toast } from 'sonner';
import { pathInLanguage, useLanguageStore } from '../../state/language';
import { EditorSettingsDialog, type EditorSettingsFocus } from '../editor-aids/EditorSettingsDialog';
import type { EditorSettings } from '../editor-aids/settings';
import { useLearnedWords, useSpellingState } from './hooks';

export function retrySpelling(session: ProjectSession): void {
  session.spelling.setEnabled(false);
  session.spelling.setEnabled(true);
}

export function ProjectEditorSettings({
  session,
  readOnly,
  open,
  onOpenChange,
  settings,
  onChange,
  focus,
}: {
  session: ProjectSession;
  readOnly: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  settings: EditorSettings;
  onChange(patch: Partial<EditorSettings>): void;
  focus: EditorSettingsFocus | null;
}) {
  const t = useT('editor');
  const spelling = session.spelling;
  const state = useSpellingState(spelling);
  const words = useLearnedWords(spelling);
  const appLanguage = useLanguageStore((s) => s.language);
  const setLanguage = (language: SpellLanguage) => {
    try {
      spelling.setLanguage(language);
    } catch {
      toast.error(t('spellcheck.languageFailed'));
    }
  };
  return (
    <EditorSettingsDialog
      open={open}
      onOpenChange={onOpenChange}
      settings={settings}
      onChange={onChange}
      focus={focus}
      spelling={{
        state,
        onLanguageChange: readOnly ? null : setLanguage,
        words,
        onRemoveWord: (word) => {
          spelling.unlearn(word).catch(() => toast.error(t('spellcheck.removeFailed', { word })));
        },
        onRetry: () => retrySpelling(session),
        licensesHref: pathInLanguage('/licenses', appLanguage),
      }}
    />
  );
}
