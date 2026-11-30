import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { CircleAlert, CloudOff, LoaderCircle, LogIn } from 'lucide-react';
import type { DriveListing } from './useProjectList';

/**
 * What the list says about Google Drive, above the projects: sign in (signed out,
 * or Google asks again), Drive's projects on their way, or Drive unreachable or
 * failing (the list then shows this browser's projects only, and Retry lists
 * again). Nothing when Drive answered or is not configured.
 */
export function DriveNotice({
  drive,
  onSignIn,
  onRetry,
  signInProps,
}: {
  drive: DriveListing;
  onSignIn(): void;
  onRetry(): void;
  signInProps: { onPointerEnter(): void; onFocus(): void };
}) {
  const t = useT('projects');
  if (drive === 'off' || drive === 'ready') return null;
  if (drive === 'signed-out' || drive === 'signing-in' || drive === 'needs-sign-in') {
    return (
      <div data-slot="drive-notice" data-kind="sign-in" className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm">
        <LogIn className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="min-w-0 flex-1 basis-56">{drive === 'needs-sign-in' ? t('drive.signInAgainPrompt') : t('drive.signInPrompt')}</p>
        <Button size="sm" variant="outline" onClick={onSignIn} {...signInProps} disabled={drive === 'signing-in'}>
          {drive === 'signing-in' ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
          {t('drive.signIn')}
        </Button>
      </div>
    );
  }
  if (drive === 'loading') {
    return (
      <p data-slot="drive-notice" data-kind="loading" role="status" className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
        {t('drive.loading')}
      </p>
    );
  }
  return (
    <div
      data-slot="drive-notice"
      data-kind={drive}
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
    >
      {drive === 'offline' ? <CloudOff className="size-4 shrink-0" aria-hidden /> : <CircleAlert className="size-4 shrink-0" aria-hidden />}
      <p className="min-w-0 flex-1 basis-56">{drive === 'offline' ? t('drive.offline') : t('drive.error')}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        {t('common:actions.retry')}
      </Button>
    </div>
  );
}
