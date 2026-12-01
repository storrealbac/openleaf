import type { App } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, Switch, cn } from '@lib/ui';
import { Check, CircleAlert, CloudOff, LoaderCircle, LogIn, RotateCw } from 'lucide-react';
import { useState, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useOptionalServices } from '../../composition/services';
import { prepareSignIn, useAuthState } from '../drive/hooks';
import { usePersonalSyncState } from './hooks';
import { formatSyncedAt, offersRetry, shownOf, statusKey, switchEnabled, switchOn, type PersonalSyncShown } from './model';

/** Where the switch is shown: the dashboard's side list (under the tags), or the editor settings (beside "My words"). */
export type PersonalSyncPlace = 'dashboard' | 'editor';

export interface PersonalSyncViewProps {
  place: PersonalSyncPlace;
  shown: PersonalSyncShown;
  /** Signed in to Google now: "Try again" needs it. */
  signedIn: boolean;
  /** Straight from the click: turnOn() opens Google's window inside it. */
  onTurnOn(): void;
  onTurnOff(): void;
  /** Loads Google's script ahead of the click (prepareSignIn). */
  prepare?: { onPointerEnter(): void; onFocus(): void };
  /** For stories: the time zone the time of the last sync is shown in. Default the reader's. */
  timeZone?: string;
}

/**
 * The switch "Keep my tags and my words in my Google Drive" (M4g, Task 6): what it means in one
 * sentence, then where it stands in words (role="status"), what turning it off does while it is on,
 * and "Try again" after a declined permission or an error. The same view in both places.
 */
export function PersonalSyncView({ place, shown, signedIn, onTurnOn, onTurnOff, prepare, timeZone }: PersonalSyncViewProps) {
  const t = useT('projects');
  const { i18n } = useTranslation();
  const ids = { title: useId(), what: useId(), status: useId() };
  const on = switchOn(shown);
  const retry = offersRetry(shown, signedIn);
  const key = statusKey(shown);
  const text = shown.kind === 'synced' && shown.at !== null ? t('personalSync.status.synced', { when: formatSyncedAt(shown.at, i18n.language, timeZone) }) : t(`personalSync.status.${key}`);
  const alarming = shown.kind === 'error';
  return (
    <div
      role="group"
      aria-labelledby={ids.title}
      data-slot="personal-sync"
      data-place={place}
      data-status={shown.kind}
      data-reason={shown.kind === 'error' ? shown.reason : undefined}
      data-synced-at={shown.kind === 'synced' && shown.at !== null ? String(shown.at) : undefined}
      className={cn('flex min-w-0 flex-col gap-2 rounded-lg border p-3', place === 'editor' && 'rounded-md bg-muted/20')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={ids.title} className="text-sm font-medium">
            {t('personalSync.title')}
          </span>
          <span id={ids.what} className="text-xs text-muted-foreground">
            {t('personalSync.what')}
          </span>
        </div>
        <Switch
          className="mt-0.5"
          checked={on}
          disabled={!switchEnabled(shown)}
          onCheckedChange={(next: boolean) => (next ? onTurnOn() : onTurnOff())}
          aria-labelledby={ids.title}
          aria-describedby={`${ids.what} ${ids.status}`}
          data-slot="personal-sync-switch"
          {...prepare}
        />
      </div>
      <p
        id={ids.status}
        role="status"
        aria-live="polite"
        data-slot="personal-sync-status"
        className={cn('flex items-start gap-1.5 text-xs', alarming ? 'text-destructive' : 'text-muted-foreground')}
      >
        <StatusIcon shown={shown} />
        <span className="min-w-0">{text}</span>
      </p>
      {on && shown.kind !== 'asking' ? (
        <p data-slot="personal-sync-off-note" className="text-xs text-muted-foreground">
          {t('personalSync.offNote')}
        </p>
      ) : null}
      {retry ? (
        <Button variant="outline" size="xs" className="w-fit" onClick={onTurnOn} data-slot="personal-sync-retry" {...prepare}>
          <RotateCw aria-hidden />
          {t('personalSync.tryAgain')}
        </Button>
      ) : null}
    </div>
  );
}

function StatusIcon({ shown }: { shown: PersonalSyncShown }) {
  const cls = 'mt-px size-3.5 shrink-0';
  switch (shown.kind) {
    case 'needs-sign-in':
      return <LogIn className={cls} aria-hidden />;
    case 'asking':
    case 'syncing':
      return <LoaderCircle className={cn(cls, 'animate-spin')} aria-hidden />;
    case 'synced':
      return <Check className={cls} aria-hidden />;
    case 'offline':
      return <CloudOff className={cls} aria-hidden />;
    case 'declined':
    case 'error':
      return <CircleAlert className={cls} aria-hidden />;
    default:
      return null;
  }
}

/**
 * The switch wired to the app: shown only where Google Drive can be used at all (services.drive),
 * and nowhere outside the app's services (a story of another view, the public pages).
 */
export function PersonalSyncSetting({ place }: { place: PersonalSyncPlace }) {
  const services = useOptionalServices();
  if (!services?.drive) return null;
  return <ConnectedPersonalSync app={services.app} place={place} />;
}

function ConnectedPersonalSync({ app, place }: { app: App; place: PersonalSyncPlace }) {
  const state = usePersonalSyncState(app.personalSync);
  const auth = useAuthState(app.auth);
  const [asking, setAsking] = useState(false);
  const [turnedOff, setTurnedOff] = useState(false);
  const signedIn = auth.status === 'signed-in';
  const shown = shownOf({ state, signedIn, asking, turnedOff });
  const turnOn = () => {
    // First, with nothing before it: Google's window may open only inside this click. turnOn never rejects.
    const done = app.personalSync.turnOn();
    setTurnedOff(false);
    setAsking(true);
    // turnOn reports its failures through the sync state; the second handler only keeps a
    // rejection, should one ever come, from going unhandled.
    const stopAsking = () => setAsking(false);
    void done.then(stopAsking, stopAsking);
  };
  const turnOff = () => {
    app.personalSync.turnOff();
    setTurnedOff(true);
  };
  return <PersonalSyncView place={place} shown={shown} signedIn={signedIn} onTurnOn={turnOn} onTurnOff={turnOff} prepare={prepareSignIn(app.auth)} />;
}
