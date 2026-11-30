import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { LoaderCircle, RotateCw, Sigma, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useMathStatus, type MathLoading, type MathStatus } from './math';

/** A load shorter than this shows no note: it would only flicker (as the spell check's). */
export const MATH_NOTE_DELAY_MS = 400;

/** The note for the shared typesetter, while the shown editor is in visual mode. */
export function MathNote({ math, active }: { math: MathLoading; active: boolean }) {
  const status = useMathStatus(math);
  return <MathNoteView status={status} active={active} onRetry={() => math.retry()} />;
}

/**
 * The formulas' quiet notes at the foot of the editor (M4h), over the text so the layout never
 * moves, at the start edge (the spell check's notes are at the end edge):
 * - while MathJax loads (after MATH_NOTE_DELAY_MS): a small note;
 * - when it could not be loaded: one note that formulas stay source, with "Try again" and a way
 *   to hide it. Never a dialog, never a toast. A polite live region, always there.
 */
export function MathNoteView({ status, active, onRetry, delayMs = MATH_NOTE_DELAY_MS }: { status: MathStatus; active: boolean; onRetry(): void; delayMs?: number }) {
  const t = useT('editor');
  const [dismissed, setDismissed] = useState(false);
  const loading = active && status === 'loading';
  const [loadingShown, setLoadingShown] = useState(false);
  useEffect(() => {
    if (!loading || delayMs <= 0) return;
    const timer = setTimeout(() => setLoadingShown(true), delayMs);
    return () => {
      clearTimeout(timer);
      setLoadingShown(false);
    };
  }, [loading, delayMs]);
  // Hidden, it stays hidden while the project is open (a retry is only offered by the note itself).
  const failed = active && status === 'failed' && !dismissed;
  return (
    <div role="status" aria-live="polite" className="pointer-events-none absolute start-3 bottom-3 z-10 flex max-w-[min(26rem,calc(50%-1.5rem))]">
      {failed ? (
        <div
          data-slot="math-note"
          data-kind="failed"
          className="pointer-events-auto flex items-center gap-1.5 rounded-md border bg-popover py-1 ps-2.5 pe-1 text-xs text-popover-foreground shadow-sm"
        >
          <Sigma className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0">{t('visualBar.math.failed')}</p>
          <Button variant="ghost" size="xs" onClick={onRetry} data-slot="math-note-retry">
            <RotateCw aria-hidden />
            {t('visualBar.math.retry')}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label={t('visualBar.math.dismiss')} title={t('visualBar.math.dismiss')} onClick={() => setDismissed(true)}>
            <X aria-hidden />
          </Button>
        </div>
      ) : loading && (loadingShown || delayMs <= 0) ? (
        <p data-slot="math-note" data-kind="loading" className="flex items-center gap-1.5 rounded-md border bg-popover/95 px-2 py-1 text-xs text-muted-foreground shadow-xs">
          <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
          {t('visualBar.math.loading')}
        </p>
      ) : null}
    </div>
  );
}
