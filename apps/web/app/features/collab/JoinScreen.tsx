import { RemoteAuthError, RemoteNotFoundError, SharingUnavailableError } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, buttonVariants, cn } from '@lib/ui';
import { CircleAlert, ExternalLink, FileQuestion, FolderOpen, LoaderCircle, LogIn, Share2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { signInFromClick, useAuthState } from '../drive/hooks';
import { AppHeader } from '../settings/AppHeader';

/** Where Drive's "Shared with me" is, for the "Open with" steps. */
const DRIVE_SHARED_URL = 'https://drive.google.com/drive/shared-with-me';

export type JoinStage =
  | { status: 'invalid' }
  | { status: 'unavailable' }
  | { status: 'signed-out'; signingIn: boolean }
  | { status: 'opening' }
  | { status: 'needs-approval'; cancelled: boolean; busy: boolean }
  | { status: 'chooser-unavailable'; busy: boolean }
  | { status: 'not-found'; email: string | null }
  | { status: 'failed' }
  | { status: 'opened' };

type Phase = 'idle' | 'opening' | 'needs-approval' | 'chooser-unavailable' | 'not-found' | 'failed' | 'opened';

/**
 * `/join#<file id>` (a share link) and `/open?state=…` (Google Drive's "Open with"):
 * sign in, open the project, and for a link whose file this app may not read yet,
 * ask Google to approve it, or explain "Open with" when the chooser cannot load.
 */
export function JoinScreen({ remoteId, via }: { remoteId: string | null; via: 'link' | 'open-with' }) {
  const { app, drive } = useServices();
  const t = useT('projects');
  const navigate = useNavigate();
  const auth = useAuthState(app.auth);
  const signedIn = auth.status === 'signed-in';
  const [phase, setPhase] = useState<Phase>('idle');
  const [cancelled, setCancelled] = useState(false);
  const [busy, setBusy] = useState(false);
  const approved = useRef(false);
  /** The automatic open after signing in has been started (once per sign-in). */
  const started = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  /** Downloads (or finds) the project and goes to it. The phase it sets comes from the answer only. */
  const run = useCallback(() => {
    if (remoteId === null) return;
    app.openRemoteProject(remoteId).then(
      (localId) => {
        if (!live.current) return;
        setPhase('opened');
        void navigate(`/p/${localId}`, { replace: true });
      },
      (error: unknown) => {
        if (!live.current) return;
        if (error instanceof RemoteNotFoundError) {
          // A link to a file shared with this account: Google must first approve it for this app.
          setPhase(via === 'link' && !approved.current ? 'needs-approval' : 'not-found');
        } else if (error instanceof RemoteAuthError && app.auth.token() === null) {
          // Signed out meanwhile: the sign-in button is shown, and signing in tries again.
          started.current = false;
          setPhase('idle');
        } else {
          setPhase('failed');
        }
      },
    );
  }, [app, navigate, remoteId, via]);

  /** From a button: shows "opening" while it runs. */
  const open = () => {
    setPhase('opening');
    run();
  };

  // A sign-out drops the answer the last account got (not found, failed, approval, a cancelled chooser): the
  // next sign-in, maybe with the account the file was shared with, starts over.
  const [wasSignedIn, setWasSignedIn] = useState(signedIn);
  if (wasSignedIn !== signedIn) {
    setWasSignedIn(signedIn);
    if (!signedIn) {
      setCancelled(false);
      if (phase !== 'idle' && phase !== 'opened') setPhase('idle');
    }
  }

  // Opens once signed in (also right away when the account is already signed in). While
  // the phase is idle and signed in, the page shows "opening"; the answer moves it on.
  useEffect(() => {
    if (!signedIn) {
      started.current = false;
      approved.current = false;
      return;
    }
    if (phase !== 'idle' || remoteId === null || !drive || started.current) return;
    started.current = true;
    run();
  }, [signedIn, phase, remoteId, drive, run]);

  const signIn = () => {
    // Straight from the click: the sign-in window may open only inside the gesture.
    signInFromClick(app.auth).catch(() => toast.error(t('common:account.signInFailed')));
  };

  const approve = () => {
    if (remoteId === null) return;
    // Inside the click: Google's chooser may open only from a user gesture.
    const asked = app.requestRemoteAccess(remoteId);
    setBusy(true);
    setCancelled(false);
    asked
      .then(
        (outcome) => {
          if (!live.current) return;
          if (outcome === 'granted') {
            approved.current = true;
            open();
          } else {
            setCancelled(true);
          }
        },
        (error: unknown) => {
          if (!live.current) return;
          if (error instanceof SharingUnavailableError) setPhase('chooser-unavailable');
          else if (error instanceof RemoteAuthError) {
            started.current = false;
            setPhase('idle');
          } else setPhase('failed');
        },
      )
      .finally(() => {
        if (live.current) setBusy(false);
      });
  };

  /** "Try again" after the chooser did not work: back to the approval step, with the chooser open again. */
  const retryChooser = () => {
    setPhase('needs-approval');
    approve();
  };

  let stage: JoinStage;
  if (!drive) stage = { status: 'unavailable' };
  else if (remoteId === null) stage = { status: 'invalid' };
  else if (phase === 'opened') stage = { status: 'opened' };
  else if (!signedIn) stage = { status: 'signed-out', signingIn: auth.status === 'signing-in' };
  else if (phase === 'idle' || phase === 'opening') stage = { status: 'opening' };
  else if (phase === 'needs-approval') stage = { status: 'needs-approval', cancelled, busy };
  else if (phase === 'not-found') stage = { status: 'not-found', email: 'account' in auth ? auth.account.email : null };
  else if (phase === 'chooser-unavailable') stage = { status: 'chooser-unavailable', busy };
  else stage = { status: phase };

  return (
    <JoinView stage={stage} onSignIn={signIn} onPrepareSignIn={() => app.auth.prepare()} onApprove={approve} onRetryChooser={retryChooser} onRetry={open} />
  );
}

export interface JoinViewProps {
  stage: JoinStage;
  onSignIn(): void;
  onPrepareSignIn(): void;
  onApprove(): void;
  /** Opens Google's chooser again after it did not work. Called from the click, as onApprove is. */
  onRetryChooser(): void;
  onRetry(): void;
}

export function JoinView({ stage, onSignIn, onPrepareSignIn, onApprove, onRetryChooser, onRetry }: JoinViewProps) {
  const t = useT('projects');
  const back = (
    <Link to="/projects" className={buttonVariants({ variant: 'outline' })}>
      {t('join.back')}
    </Link>
  );
  let body: ReactNode;
  switch (stage.status) {
    case 'signed-out':
      body = (
        <Panel icon={<LogIn aria-hidden />} text={t('join.signedOut.body')}>
          <Button onClick={onSignIn} onPointerEnter={onPrepareSignIn} onFocus={onPrepareSignIn} disabled={stage.signingIn}>
            {stage.signingIn ? <LoaderCircle className="animate-spin" aria-hidden /> : <LogIn aria-hidden />}
            {t('join.signedOut.action')}
          </Button>
        </Panel>
      );
      break;
    case 'opening':
    case 'opened':
      body = (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          {stage.status === 'opening' ? t('join.opening') : t('join.opened')}
        </div>
      );
      break;
    case 'needs-approval':
      body = (
        <Panel icon={<Share2 aria-hidden />} text={t('join.needsApproval.body')}>
          {stage.cancelled ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('join.needsApproval.cancelled')}
            </p>
          ) : null}
          <Button onClick={onApprove} disabled={stage.busy}>
            {stage.busy ? <LoaderCircle className="animate-spin" aria-hidden /> : <FolderOpen aria-hidden />}
            {t('join.needsApproval.action')}
          </Button>
        </Panel>
      );
      break;
    case 'chooser-unavailable':
      body = (
        <Panel icon={<CircleAlert aria-hidden />} text={t('join.chooserUnavailable.body')} alert>
          <p className="text-sm">{t('join.chooserUnavailable.fix')}</p>
          <Button onClick={onRetryChooser} disabled={stage.busy}>
            {stage.busy ? <LoaderCircle className="animate-spin" aria-hidden /> : <FolderOpen aria-hidden />}
            {t('common:actions.retry')}
          </Button>
          <p className="text-sm">{t('join.chooserUnavailable.orDrive')}</p>
          <ol className="flex list-decimal flex-col gap-1 ps-5 text-sm">
            <li>{t('join.chooserUnavailable.step1')}</li>
            <li>{t('join.chooserUnavailable.step2')}</li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <a href={DRIVE_SHARED_URL} target="_blank" rel="noreferrer noopener" className={buttonVariants({ variant: 'outline' })}>
              <ExternalLink aria-hidden />
              {t('join.chooserUnavailable.openDrive')}
            </a>
            {back}
          </div>
        </Panel>
      );
      break;
    case 'not-found':
      body = (
        <Panel icon={<FileQuestion aria-hidden />} text={t('join.notFound', { email: stage.email ?? '' })} alert>
          {back}
        </Panel>
      );
      break;
    case 'failed':
      body = (
        <Panel icon={<CircleAlert aria-hidden />} text={t('join.failed')} alert>
          <div className="flex flex-wrap gap-2">
            <Button onClick={onRetry}>{t('common:actions.retry')}</Button>
            {back}
          </div>
        </Panel>
      );
      break;
    case 'invalid':
    case 'unavailable':
      body = (
        <Panel icon={<CircleAlert aria-hidden />} text={stage.status === 'invalid' ? t('join.invalid') : t('join.unavailable')} alert>
          {back}
        </Panel>
      );
      break;
  }
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main id="main" className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-6 px-4 py-12" data-slot="join" data-status={stage.status}>
        <h1 className="text-xl font-semibold tracking-tight">{t('join.title')}</h1>
        {body}
      </main>
    </div>
  );
}

function Panel({ icon, text, alert = false, children }: { icon: ReactNode; text: string; alert?: boolean; children?: ReactNode }) {
  return (
    <div className={cn('flex flex-col items-start gap-4 rounded-xl border p-5 [&>svg]:size-6 [&>svg]:text-muted-foreground')}>
      {icon}
      <p role={alert ? 'alert' : undefined} className="text-sm">
        {text}
      </p>
      {children}
    </div>
  );
}
