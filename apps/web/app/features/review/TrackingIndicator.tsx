import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { FilePenLine } from 'lucide-react';

/**
 * Said in words above the editor while the project's track changes switch is
 * on, for everyone who has the project open (the switch is the project's), with
 * the control that turns it off one step away for editors.
 */
export function TrackingIndicator({ onTurnOff }: { onTurnOff: (() => void) | null }) {
  const t = useT('editor');
  return (
    <div
      data-slot="tracking-indicator"
      className="flex min-h-8 shrink-0 items-center gap-2 border-b border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-foreground"
    >
      <FilePenLine aria-hidden className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
      <p className="min-w-0 flex-1 font-medium">{t('review.tracking.indicator')}</p>
      {onTurnOff ? (
        <Button variant="outline" size="xs" onClick={onTurnOff} data-slot="tracking-turn-off">
          {t('review.tracking.turnOff')}
        </Button>
      ) : null}
    </div>
  );
}
