import { NewerFormatError, NotAProjectFileError, RemoteAuthError, type RemoteProjectMeta } from '@core/application';
import { formatBytes, formatRelativeTime, useT } from '@lib/i18n';
import { Button, Skeleton } from '@lib/ui';
import { CircleAlert, Cloud, LoaderCircle, LogIn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { remoteDisplayName } from '../../composition/drive';
import { useServices } from '../../composition/services';
import { prepareSignIn, signInFromClick, useAuthState } from '../drive/hooks';

type Listing =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'needs-sign-in' }
  | { status: 'ready'; projects: readonly RemoteProjectMeta[] };

/**
 * "In your Google Drive": the projects in the signed-in account's Drive that are
 * not on this device yet, each with Open. Shown only when Drive is configured.
 * Lists nothing, and asks Drive nothing, while signed out.
 */
export function DriveSection({ now }: { now: () => number }) {
  const t = useT('projects');
  const { i18n } = useTranslation();
  const { app } = useServices();
  const navigate = useNavigate();
  const auth = useAuthState(app.auth);
  const signedInAt = auth.status === 'signed-in' ? auth.expiresAt : null;
  const [attempt, setAttempt] = useState(0);
  // A listing belongs to one sign-in and one attempt; another key shows as loading.
  const key = `${signedInAt ?? 'none'}:${attempt}`;
  const [result, setResult] = useState<{ key: string; listing: Listing } | null>(null);
  const listing: Listing = result !== null && result.key === key ? result.listing : { status: 'loading' };
  const setListing = (next: Listing) => setResult({ key, listing: next });
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    if (signedInAt === null) return;
    let live = true;
    app.listRemoteProjects().then(
      (list) => live && setResult({ key, listing: { status: 'ready', projects: list.filter((l) => l.localId === null).map((l) => l.remote) } }),
      (error: unknown) => live && setResult({ key, listing: { status: error instanceof RemoteAuthError ? 'needs-sign-in' : 'failed' } }),
    );
    return () => {
      live = false;
    };
  }, [app, signedInAt, key]);

  // Straight from the click: the sign-in window may open only inside the gesture.
  const signIn = () => {
    signInFromClick(app.auth).catch(() => toast.error(t('common:account.signInFailed')));
  };

  const open = async (meta: RemoteProjectMeta) => {
    const name = remoteDisplayName(meta.name);
    setOpening(meta.remoteId);
    try {
      const id = await app.openRemoteProject(meta.remoteId);
      void navigate(`/p/${id}`);
    } catch (error) {
      if (error instanceof RemoteAuthError) setListing({ status: 'needs-sign-in' });
      toast.error(
        error instanceof NotAProjectFileError
          ? t('drive.notAProject', { name })
          : error instanceof NewerFormatError
            ? t('drive.newerFormat', { name })
            : t('drive.openFailed', { name }),
      );
    } finally {
      setOpening(null);
    }
  };

  const shown: Listing | { status: 'signed-out' } | { status: 'signing-in' } =
    auth.status === 'signed-in' ? listing : auth.status === 'signing-in' ? { status: 'signing-in' } : { status: 'signed-out' };
  const language = i18n.language;

  return (
    <section aria-labelledby="drive-heading" data-slot="drive-section" data-status={shown.status} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="drive-heading" className="flex items-center gap-2 text-base font-semibold">
          <Cloud className="size-4 text-muted-foreground" aria-hidden />
          {t('drive.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('drive.subtitle')}</p>
      </div>
      {shown.status === 'signed-out' || shown.status === 'signing-in' || shown.status === 'needs-sign-in' ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm">
          <LogIn className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 basis-56">{shown.status === 'needs-sign-in' ? t('drive.signInAgainPrompt') : t('drive.signInPrompt')}</p>
          <Button size="sm" variant="outline" onClick={signIn} {...prepareSignIn(app.auth)} disabled={shown.status === 'signing-in'}>
            {shown.status === 'signing-in' ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
            {t('drive.signIn')}
          </Button>
        </div>
      ) : shown.status === 'loading' ? (
        <div className="flex flex-col gap-2" aria-busy="true" role="status" aria-label={t('drive.loading')}>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : shown.status === 'failed' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="size-4 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1 basis-56">{t('drive.failed')}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : shown.projects.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">{t('drive.empty')}</p>
      ) : (
        <ul aria-label={t('drive.listLabel')} className="flex flex-col border-t">
          {shown.projects.map((p) => {
            const name = remoteDisplayName(p.name);
            return (
              <li
                key={p.remoteId}
                data-remote-id={p.remoteId}
                className="grid grid-cols-[1fr_auto] items-center gap-4 border-b px-3 py-2.5 sm:grid-cols-[1fr_11rem_6rem_auto]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <Cloud className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate text-sm font-medium">{name}</span>
                    <span className="block truncate text-xs text-muted-foreground sm:hidden">
                      {t('list.editedAt', { when: formatRelativeTime(p.modifiedAt, now(), language) })}
                    </span>
                  </div>
                </div>
                <span className="hidden truncate text-sm text-muted-foreground sm:block">{formatRelativeTime(p.modifiedAt, now(), language)}</span>
                <span className="hidden text-end text-sm text-muted-foreground tabular-nums sm:block">{formatBytes(p.sizeBytes, language)}</span>
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-self-end"
                  aria-label={t('drive.open', { name })}
                  disabled={opening !== null}
                  onClick={() => void open(p)}
                >
                  {opening === p.remoteId ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
                  {t('drive.openShort')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
