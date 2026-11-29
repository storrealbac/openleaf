import type { ProjectSession } from '@core/application';
import { useT } from '@lib/i18n';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { CircleAlert, Cloud, CloudCheck, LoaderCircle } from 'lucide-react';
import { useCallback, useSyncExternalStore } from 'react';

/** The session's save state (see the plan's "Contracts"). */
export type SaveState =
  | { status: 'saved' }
  | { status: 'unsaved' }
  | { status: 'saving' }
  | { status: 'error'; reason: 'storage-full' | 'other'; message: string };

interface WithSaveState {
  getSaveState(): SaveState;
  onSaveState(listener: (s: SaveState) => void): () => void;
}

function hasSaveState(session: ProjectSession): session is ProjectSession & WithSaveState {
  const s = session as Partial<WithSaveState>;
  return typeof s.getSaveState === 'function' && typeof s.onSaveState === 'function';
}

const NOOP = () => () => {};
const NONE = () => null;

export function useSaveState(session: ProjectSession): SaveState | null {
  const supported = hasSaveState(session);
  const subscribe = useCallback(
    (onChange: () => void) => (hasSaveState(session) ? session.onSaveState(onChange) : NOOP()),
    [session],
  );
  const get = useCallback(() => (hasSaveState(session) ? session.getSaveState() : null), [session]);
  return useSyncExternalStore(supported ? subscribe : NOOP, supported ? get : NONE);
}

/** "Saved in this browser", "Saving…", or why saving failed. */
export function SaveIndicator({ session }: { session: ProjectSession }) {
  const t = useT();
  const state = useSaveState(session);
  if (state === null) return null;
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
      <span className="hidden md:inline">{label}</span>
      <span className="sr-only md:hidden">{label}</span>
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
