import type { ProjectSession, SaveState } from '@core/application';
import { useT } from '@lib/i18n';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { CircleAlert, Cloud, CloudCheck, LoaderCircle } from 'lucide-react';
import { useCallback, useSyncExternalStore } from 'react';

export function useSaveState(session: ProjectSession): SaveState {
  const subscribe = useCallback((onChange: () => void) => session.onSaveState(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.getSaveState());
}

/** "Saved in this browser", "Saving…", or why saving failed. */
export function SaveIndicator({ session }: { session: ProjectSession }) {
  const t = useT();
  const state = useSaveState(session);
  const { icon, label, detail } =
    state.status === 'saved'
      ? { icon: <CloudCheck aria-hidden />, label: t('status.saved'), detail: null }
      : state.status === 'saving'
        ? { icon: <LoaderCircle className="animate-spin" aria-hidden />, label: t('status.saving'), detail: null }
        : state.status === 'unsaved'
          ? { icon: <Cloud aria-hidden />, label: t('status.unsaved'), detail: null }
          : {
              icon: <CircleAlert aria-hidden />,
              label: t('status.saveFailed'),
              detail: state.reason === 'storage-full' ? t('errors.storageFull') : t('status.saveFailedDetail', { message: state.message }),
            };
  const content = (
    <span
      data-slot="save-state"
      data-status={state.status}
      tabIndex={detail ? 0 : undefined}
      className={cn(
        'flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&>svg]:size-3.5',
        state.status === 'error' && 'bg-destructive/10 text-destructive',
      )}
    >
      {icon}
      {/* Shown from md up; below, read by screen readers only. One element, so the text is said once. */}
      <span className="sr-only md:not-sr-only">{label}</span>
      {/* The reason, for screen readers (the tooltip shows it on hover and focus). */}
      {detail ? <span className="sr-only">{detail}</span> : null}
    </span>
  );
  return (
    <span role="status" aria-live="polite" className="contents">
      {detail ? (
        <Tooltip>
          <TooltipTrigger render={content} />
          <TooltipContent className="max-w-72">{detail}</TooltipContent>
        </Tooltip>
      ) : (
        content
      )}
    </span>
  );
}
