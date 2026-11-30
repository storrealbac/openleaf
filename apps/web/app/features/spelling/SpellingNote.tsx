import type { ProjectSpelling, SpellingState } from '@core/application';
import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { LoaderCircle, RotateCw, SpellCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSpellingState } from './hooks';
import { spellLanguageKey } from './language';
import { percentOf } from './SpellingSettings';

/** A load shorter than this shows no note: it would only flicker. */
export const LOADING_NOTE_DELAY_MS = 400;

/**
 * The spell check's quiet notes at the foot of the editor (M4f), over the text, so they never
 * move the layout:
 * - while a dictionary loads (after LOADING_NOTE_DELAY_MS): a small progress note;
 * - when spell check is unavailable (no WebAssembly, a failed load): one note that says so,
 *   with "Try again" and a way to hide it. Hidden, it stays hidden for this project while it
 *   is open; editing is unaffected either way. Never a dialog, never a toast.
 * A polite live region, always there, so a note is announced once; the percentage is not.
 */
export function SpellingNote({ spelling, active, onRetry }: { spelling: ProjectSpelling; active: boolean; onRetry(): void }) {
  const state = useSpellingState(spelling);
  return <SpellingNoteView state={state} active={active} onRetry={onRetry} />;
}

/** The note for a state (stories draw it from a fixed state). */
export function SpellingNoteView({ state, active, onRetry, loadingDelayMs = LOADING_NOTE_DELAY_MS }: { state: SpellingState; active: boolean; onRetry(): void; loadingDelayMs?: number }) {
  const t = useT('editor');
  const [dismissed, setDismissed] = useState(false);
  const loading = active && state.status === 'loading';
  const [loadingShown, setLoadingShown] = useState(false);
  useEffect(() => {
    if (!loading || loadingDelayMs <= 0) return;
    const timer = setTimeout(() => setLoadingShown(true), loadingDelayMs);
    return () => {
      clearTimeout(timer);
      setLoadingShown(false);
    };
  }, [loading, loadingDelayMs]);
  const unavailable = active && state.status === 'unavailable' && !dismissed;
  const language = t(spellLanguageKey(state.language));
  const percent = percentOf(state.progress);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none absolute end-3 bottom-3 z-10 flex max-w-[min(26rem,calc(100%-1.5rem))] justify-end">
      {unavailable ? (
        <div
          data-slot="spellcheck-note"
          data-kind="unavailable"
          className="pointer-events-auto flex items-center gap-1.5 rounded-md border bg-popover py-1 ps-2.5 pe-1 text-xs text-popover-foreground shadow-sm"
        >
          <SpellCheck className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0">{t('spellcheck.status.unavailable')}</p>
          <Button variant="ghost" size="xs" onClick={onRetry} data-slot="spellcheck-note-retry">
            <RotateCw aria-hidden />
            {t('spellcheck.retry')}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label={t('spellcheck.dismiss')} title={t('spellcheck.dismiss')} onClick={() => setDismissed(true)}>
            <X aria-hidden />
          </Button>
        </div>
      ) : loading && (loadingShown || loadingDelayMs <= 0) ? (
        <p
          data-slot="spellcheck-note"
          data-kind="loading"
          className="flex items-center gap-1.5 rounded-md border bg-popover/95 px-2 py-1 text-xs text-muted-foreground shadow-xs"
        >
          <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
          {percent === null ? (
            <span>{t('spellcheck.status.loading', { language })}</span>
          ) : (
            <>
              {/* Said once, without the percentage, which changes as it loads. */}
              <span className="sr-only">{t('spellcheck.status.loading', { language })}</span>
              <span aria-hidden className="tabular-nums">
                {t('spellcheck.status.loadingProgress', { language, percent })}
              </span>
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}
