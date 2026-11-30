import type { CollabState, ProjectSession } from '@core/application';
import { useT } from '@lib/i18n';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { CircleAlert, LoaderCircle, Radio, UserX, Users, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useServices } from '../../composition/services';
import { useCollabState } from '../drive/hooks';
import { PeoplePresent } from './PeoplePresent';

/** The live session's one line in the top bar, and the people in it. Nothing when collaboration is off. */
export function CollabStatus({ session, onOpenFile }: { session: ProjectSession; onOpenFile?(path: string): void }) {
  const { collab } = useServices();
  const state = useCollabState(session);
  if (!collab) return null;
  return <CollabStatusView state={state} onOpenFile={onOpenFile} />;
}

interface Shown {
  icon: ReactNode;
  label: string;
  detail: string;
  tone: 'muted' | 'live' | 'warning' | 'error';
}

function useShown(state: CollabState): Shown | null {
  const t = useT('editor');
  switch (state.status) {
    case 'off':
      return null;
    case 'connecting':
      return { icon: <LoaderCircle className="animate-spin" aria-hidden />, label: t('collab.state.connecting'), detail: t('collab.state.connectingDetail'), tone: 'muted' };
    case 'live': {
      const count = state.peers.length + 1;
      return { icon: <Radio aria-hidden />, label: t('collab.state.live', { count }), detail: t('collab.state.liveDetail', { count }), tone: 'live' };
    }
    case 'unreachable':
      return state.reason === 'room-full'
        ? { icon: <Users aria-hidden />, label: t('collab.state.roomFull'), detail: t('collab.state.roomFullDetail'), tone: 'warning' }
        : { icon: <WifiOff aria-hidden />, label: t('collab.state.noRelay'), detail: t('collab.state.noRelayDetail'), tone: 'warning' };
    case 'access-lost':
      return { icon: <UserX aria-hidden />, label: t('collab.state.accessLost'), detail: t('collab.state.accessLostDetail'), tone: 'error' };
  }
}

/** The state as shown: an icon, a short text, the longer reason in a tooltip and for screen readers; then the people present. */
export function CollabStatusView({ state, onOpenFile }: { state: CollabState; onOpenFile?(path: string): void }) {
  const shown = useShown(state);
  if (!shown) return null;
  const { icon, label, detail, tone } = shown;
  const content = (
    <span
      data-slot="collab-state"
      data-status={state.status}
      data-reason={state.status === 'unreachable' ? state.reason : undefined}
      data-people={state.status === 'live' ? state.peers.length + 1 : undefined}
      data-saver={state.status === 'live' ? state.saver : undefined}
      data-relays={state.status === 'live' ? state.relaysOpen : undefined}
      tabIndex={0}
      className={cn(
        'flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&>svg]:size-3.5 [&>svg]:shrink-0',
        tone === 'live' && 'text-emerald-700 dark:text-emerald-300',
        tone === 'warning' && 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
        tone === 'error' && 'bg-destructive/10 text-destructive',
      )}
    >
      {icon}
      {/* Shown from lg up; below, read by screen readers only. Long translations are cut; the tooltip keeps all of it. */}
      <span data-slot="collab-state-label" className="sr-only lg:not-sr-only lg:max-w-48 lg:truncate">
        {label}
      </span>
      <span className="sr-only">{detail}</span>
    </span>
  );
  return (
    <>
      <span role="status" aria-live="polite" className="contents">
        <Tooltip>
          <TooltipTrigger render={content} />
          <TooltipContent className="max-w-72">{detail}</TooltipContent>
        </Tooltip>
      </span>
      {state.status === 'live' ? <PeoplePresent peers={state.peers} onOpenFile={onOpenFile} /> : null}
    </>
  );
}

/** Under the top bar, when this account lost access: what happened and that the project is still here. */
export function CollabBanner({ session }: { session: ProjectSession }) {
  const { collab } = useServices();
  const state = useCollabState(session);
  if (!collab) return null;
  return <CollabBannerView state={state} />;
}

export function CollabBannerView({ state }: { state: CollabState }) {
  const t = useT('editor');
  if (state.status !== 'access-lost') return null;
  return (
    <div
      role="region"
      aria-label={t('collab.bannerLabel')}
      data-slot="collab-banner"
      data-kind="access-lost"
      className="flex shrink-0 items-center gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-sm text-destructive"
    >
      <CircleAlert className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">{t('collab.banner.accessLost')}</p>
    </div>
  );
}
