import type { ProjectSession, SyncState } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, cn } from '@lib/ui';
import { CircleAlert, LogIn } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { signInFromClick, useSyncState } from '../drive/hooks';
import { editorLinkFailure } from './link-failure';

/** The Drive states that need the user: a line under the top bar with what to do. Nothing otherwise. */
export function SyncBanner({ session }: { session: ProjectSession }) {
  const { app, drive } = useServices();
  const sync = useSyncState(session);
  const t = useT('editor');
  const [busy, setBusy] = useState(false);
  if (!drive) return null;

  const signIn = () => {
    // Straight from the click: the sign-in window may open only inside the gesture.
    // Once signed in, the sync resumes by itself.
    signInFromClick(app.auth).catch(() => toast.error(t('common:account.signInFailed')));
  };
  const saveAsNew = async () => {
    setBusy(true);
    try {
      await session.linkToRemote();
    } catch (error) {
      toast.error(t(editorLinkFailure(error, 'drive.saveAsNewFailed')));
    } finally {
      setBusy(false);
    }
  };
  const keepLocal = async () => {
    setBusy(true);
    try {
      await session.unlinkFromRemote();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SyncBannerView
      sync={sync}
      busy={busy}
      onSignIn={signIn}
      onPrepareSignIn={() => app.auth.prepare()}
      onSaveAsNew={() => void saveAsNew()}
      onKeepLocal={() => void keepLocal()}
      onRetry={() => void session.syncNow()}
    />
  );
}

interface SyncBannerViewProps {
  sync: SyncState;
  busy?: boolean;
  onSignIn(): void;
  /** Loads what signing in needs, ahead of the click (pointer over or focus on Sign in). */
  onPrepareSignIn?(): void;
  onSaveAsNew(): void;
  onKeepLocal(): void;
  onRetry(): void;
}

function SyncBannerView({ sync, busy = false, onSignIn, onPrepareSignIn, onSaveAsNew, onKeepLocal, onRetry }: SyncBannerViewProps) {
  const t = useT('editor');
  const kind =
    sync.status === 'needs-sign-in'
      ? 'needs-sign-in'
      : sync.status === 'error' && sync.reason === 'remote-gone'
        ? 'remote-gone'
        : sync.status === 'error' && sync.reason === 'remote-full'
          ? 'remote-full'
          : null;
  if (kind === null) return null;
  return (
    <div
      role="region"
      aria-label={t('drive.bannerLabel')}
      data-slot="sync-banner"
      data-kind={kind}
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-1.5 text-sm',
        kind === 'needs-sign-in' ? 'bg-secondary text-secondary-foreground' : 'border-destructive/30 bg-destructive/10 text-destructive',
      )}
    >
      {kind === 'needs-sign-in' ? <LogIn className="size-4 shrink-0" aria-hidden /> : <CircleAlert className="size-4 shrink-0" aria-hidden />}
      <p className="min-w-0 flex-1 basis-64">{t(`drive.banner.${kind}`)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {kind === 'needs-sign-in' ? (
          <Button size="sm" onClick={onSignIn} onPointerEnter={onPrepareSignIn} onFocus={onPrepareSignIn}>
            {t('drive.signIn')}
          </Button>
        ) : kind === 'remote-gone' ? (
          <>
            <Button size="sm" onClick={onSaveAsNew} disabled={busy}>
              {t('drive.saveAsNew')}
            </Button>
            <Button size="sm" variant="outline" onClick={onKeepLocal} disabled={busy}>
              {t('drive.keepLocal')}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={onRetry}>
            {t('common:actions.retry')}
          </Button>
        )}
      </div>
    </div>
  );
}
