import type { ProjectSession, SaveState, SyncState } from '@core/application';
import { useT } from '@lib/i18n';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { CircleAlert, Cloud, CloudCheck, CloudOff, CloudUpload, HardDrive, LoaderCircle, LogIn } from 'lucide-react';
import { useCallback, useSyncExternalStore, type ReactNode } from 'react';
import { useServices } from '../../composition/services';
import { useSyncState } from '../drive/hooks';

export function useSaveState(session: ProjectSession): SaveState {
  const subscribe = useCallback((onChange: () => void) => session.onSaveState(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.getSaveState());
}

/**
 * The one status of the project's saving: in this browser and, for a project
 * linked to Google Drive, in Drive. Without Drive it is the M1 indicator.
 */
export function SaveIndicator({ session }: { session: ProjectSession }) {
  const { drive } = useServices();
  const save = useSaveState(session);
  const sync = useSyncState(session);
  return <StatusLine save={save} sync={drive ? sync : { status: 'local-only' }} />;
}

interface Shown {
  icon: ReactNode;
  label: string;
  detail: string | null;
  tone: 'muted' | 'error' | 'warning';
}

/**
 * Picks the one text that is true of both states. Local saving comes first: a
 * change not saved in this browser is not in Drive either. Once saved here, the
 * Drive state says how far it got; "saved in this browser" never reads as "in Drive".
 */
function useShown(save: SaveState, sync: SyncState): Shown {
  const t = useT();
  if (save.status === 'error') {
    return {
      icon: <CircleAlert aria-hidden />,
      label: t('status.saveFailed'),
      detail: save.reason === 'storage-full' ? t('errors.storageFull') : t('status.saveFailedDetail', { message: save.message }),
      tone: 'error',
    };
  }
  if (save.status === 'saving') return { icon: <LoaderCircle className="animate-spin" aria-hidden />, label: t('status.saving'), detail: null, tone: 'muted' };
  if (save.status === 'unsaved') return { icon: <Cloud aria-hidden />, label: t('status.unsaved'), detail: null, tone: 'muted' };
  switch (sync.status) {
    case 'local-only':
      return { icon: <CloudCheck aria-hidden />, label: t('status.saved'), detail: null, tone: 'muted' };
    case 'synced':
      return { icon: <CloudCheck aria-hidden />, label: t('sync.synced'), detail: t('sync.syncedDetail'), tone: 'muted' };
    case 'pending':
      return { icon: <HardDrive aria-hidden />, label: t('sync.pending'), detail: t('sync.pendingDetail'), tone: 'muted' };
    case 'syncing':
      return { icon: <CloudUpload aria-hidden />, label: t('sync.syncing'), detail: null, tone: 'muted' };
    case 'needs-sign-in':
      return { icon: <LogIn aria-hidden />, label: t('sync.needsSignIn'), detail: t('sync.needsSignInDetail'), tone: 'warning' };
    case 'offline':
      return { icon: <CloudOff aria-hidden />, label: t('sync.offline'), detail: t('sync.offlineDetail'), tone: 'warning' };
    case 'error':
      if (sync.reason === 'remote-full') return { icon: <CircleAlert aria-hidden />, label: t('sync.remoteFull'), detail: t('sync.remoteFullDetail'), tone: 'error' };
      if (sync.reason === 'remote-gone') return { icon: <CircleAlert aria-hidden />, label: t('sync.remoteGone'), detail: t('sync.remoteGoneDetail'), tone: 'error' };
      return { icon: <CircleAlert aria-hidden />, label: t('sync.failed'), detail: t('sync.failedDetail', { message: sync.message }), tone: 'error' };
  }
}

/** The status as shown: an icon, a short text and, where there is more to say, a tooltip. */
export function StatusLine({ save, sync }: { save: SaveState; sync: SyncState }) {
  const { icon, label, detail, tone } = useShown(save, sync);
  const content = (
    <span
      data-slot="save-state"
      data-status={save.status}
      data-sync={sync.status}
      data-reason={sync.status === 'error' ? sync.reason : undefined}
      tabIndex={detail ? 0 : undefined}
      className={cn(
        'flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&>svg]:size-3.5 [&>svg]:shrink-0',
        tone === 'error' && 'bg-destructive/10 text-destructive',
        tone === 'warning' && 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
      )}
    >
      {icon}
      {/* Shown from md up; below, read by screen readers only. One element, so the text is said once.
          Long translations are cut with an ellipsis; the tooltip and the screen-reader text keep all of it. */}
      <span
        data-slot="save-state-label"
        /* Without Drive the M1 indicator, pixel for pixel; the Drive texts are longer and may be cut. */
        className={cn('sr-only md:not-sr-only', sync.status !== 'local-only' && 'md:max-w-56 md:truncate')}
      >
        {label}
      </span>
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
