import type { SpellLanguage, SpellingState } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from '@lib/ui';
import { ExternalLink, Lock, RotateCw, X } from 'lucide-react';
import { useId } from 'react';
import { PersonalSyncSetting } from '../personal-sync/PersonalSyncSetting';
import { SPELL_LANGUAGE_CHOICES, spellLanguageKey } from './language';

/** What the spell check part of the editor settings shows and changes. */
export interface SpellingSettingsProps {
  /** This device's switch (editor-aids/settings.ts). */
  enabled: boolean;
  onEnabledChange(on: boolean): void;
  /** The session's spell check: its status and the project's language. */
  state: SpellingState;
  /** Changes the project's language; null for a viewer, who sees it and cannot change it. */
  onLanguageChange: ((language: SpellLanguage) => void) | null;
  /** This person's own words, sorted. */
  words: readonly string[];
  onRemoveWord(word: string): void;
  /** Tries to load the spell check again after it failed. */
  onRetry(): void;
  /** The "Licenses" page. */
  licensesHref: string;
}

/** The percentage loaded, or null when the size is not known. */
export function percentOf(progress: SpellingState['progress']): number | null {
  if (!progress || progress.total === null || progress.total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)));
}

/**
 * The spell check in the editor settings (M4f): the switch (this device's), the language
 * (the project's: an editor changes it for everyone, a viewer sees it), "My words" (this
 * device's, each with a remove button), where the spell check stands, and the licences.
 * Words come from files other people wrote: they are shown as text, never as markup.
 */
export function SpellingSettings({ enabled, onEnabledChange, state, onLanguageChange, words, onRemoveWord, onRetry, licensesHref }: SpellingSettingsProps) {
  const t = useT('editor');
  const ids = { title: useId(), switchLabel: useId(), switchHint: useId(), language: useId(), languageHint: useId(), words: useId(), wordsHint: useId() };
  const viewer = onLanguageChange === null;
  const languageName = t(spellLanguageKey(state.language));
  const percent = percentOf(state.progress);
  return (
    <section aria-labelledby={ids.title} data-slot="spellcheck-settings" data-status={state.status} className="flex flex-col gap-4 border-t pt-4">
      <h3 id={ids.title} className="text-sm font-semibold">
        {t('spellcheck.title')}
      </h3>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={ids.switchLabel} className="text-sm font-medium">
            {t('spellcheck.enabled')}
          </span>
          <span id={ids.switchHint} className="text-xs text-muted-foreground">
            {t('spellcheck.enabledHint')}
          </span>
        </div>
        <Switch
          className="mt-0.5"
          checked={enabled}
          onCheckedChange={(on: boolean) => onEnabledChange(on)}
          aria-labelledby={ids.switchLabel}
          aria-describedby={ids.switchHint}
          data-slot="spell-check"
        />
      </div>
      <div role="status" aria-live="polite" data-slot="spellcheck-status" className="empty:hidden">
        {!enabled ? (
          <p className="text-xs text-muted-foreground">{t('spellcheck.status.off')}</p>
        ) : state.status === 'loading' ? (
          <p className="text-xs text-muted-foreground">
            {percent === null ? t('spellcheck.status.loading', { language: languageName }) : t('spellcheck.status.loadingProgress', { language: languageName, percent })}
          </p>
        ) : state.status === 'ready' ? (
          <p className="text-xs text-muted-foreground">{t('spellcheck.status.ready', { language: languageName })}</p>
        ) : state.status === 'unavailable' ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-xs">
            <p className="min-w-0 flex-1">{t('spellcheck.status.unavailable')}</p>
            <Button variant="outline" size="xs" onClick={onRetry} data-slot="spellcheck-retry">
              <RotateCw aria-hidden />
              {t('spellcheck.retry')}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <span id={ids.language} className="text-sm font-medium">
            {t('spellcheck.language')}
          </span>
          <Select
            items={SPELL_LANGUAGE_CHOICES.map((l) => ({ value: l, label: t(spellLanguageKey(l)) }))}
            value={state.language}
            disabled={viewer}
            onValueChange={(value) => {
              const next = SPELL_LANGUAGE_CHOICES.find((l) => l === value);
              if (next && onLanguageChange) onLanguageChange(next);
            }}
          >
            <SelectTrigger size="sm" aria-labelledby={ids.language} aria-describedby={ids.languageHint} className="w-56" data-slot="spell-language">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SPELL_LANGUAGE_CHOICES.map((l) => (
                <SelectItem key={l} value={l}>
                  {t(spellLanguageKey(l))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p id={ids.languageHint} className="flex items-start gap-1.5 text-xs text-muted-foreground" data-slot="spell-language-hint">
          {viewer ? <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : null}
          {viewer ? t('spellcheck.languageViewer') : t('spellcheck.languageHint')}
        </p>
      </div>
      <section aria-labelledby={ids.words} aria-describedby={ids.wordsHint} tabIndex={-1} data-slot="my-words" className="flex flex-col gap-1.5 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <div className="flex items-baseline justify-between gap-3">
          <h4 id={ids.words} className="text-sm font-medium">
            {t('spellcheck.myWords')}
          </h4>
          {words.length > 0 ? <span className="text-xs text-muted-foreground">{t('spellcheck.myWordsCount', { count: words.length })}</span> : null}
        </div>
        <p id={ids.wordsHint} className="text-xs text-muted-foreground">
          {t('spellcheck.myWordsHint')}
        </p>
        {words.length === 0 ? (
          <p data-slot="my-words-empty" className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
            {t('spellcheck.myWordsEmpty')}
          </p>
        ) : (
          <ul aria-labelledby={ids.words} data-slot="my-words-list" className="flex max-h-44 flex-col overflow-y-auto rounded-md border">
            {words.map((word) => (
              <li key={word} data-word={word} className="flex items-center justify-between gap-2 border-b px-2.5 py-1 last:border-b-0">
                <span dir="auto" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                  {word}
                </span>
                <Button variant="ghost" size="icon-xs" aria-label={t('spellcheck.remove', { word })} title={t('spellcheck.remove', { word })} onClick={() => onRemoveWord(word)}>
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* M4g Task 6: beside "My words", the switch that keeps them (and the tags) in the user's Drive. Only where Drive can be used. */}
      <PersonalSyncSetting place="editor" />
      <a
        href={licensesHref}
        target="_blank"
        rel="noopener"
        data-slot="spellcheck-licenses"
        className="inline-flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {t('spellcheck.licenses')}
        <ExternalLink className="size-3" aria-hidden />
      </a>
    </section>
  );
}
