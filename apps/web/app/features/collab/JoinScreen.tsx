import { useT } from '@lib/i18n';
import { Button, buttonVariants, cn } from '@lib/ui';
import { CircleAlert, ExternalLink, FileQuestion, FolderOpen, LoaderCircle, LogIn, Share2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { signInFromClick, useAuthState } from '../drive/hooks';
import { AppHeader } from '../settings/AppHeader';
import { ChooserCancel } from './ChooserCancel';
import { askForAccess, joinStage, openLink, phaseAfterAuth, signedInAs, type JoinFailure, type JoinPhase, type JoinStage } from './join';

const DRIVE_SHARED_URL = 'https://drive.google.com/drive/shared-with-me';

export function JoinScreen({ remoteId, via }: { remoteId: string | null; via: 'link' | 'open-with' }) {
  const { app, drive } = useServices();
  const t = useT('projects');
  const navigate = useNavigate();
  const auth = useAuthState(app.auth);
  const account = signedInAs(auth);
  const [phase, setPhase] = useState<JoinPhase>('idle');
  const [cancelled, setCancelled] = useState(false);
  const [busy, setBusy] = useState(false);
  const approved = useRef(false);
  const started = useRef(false);
  const startedAs = useRef<string | null>(null);
  const giveUp = useRef<(() => void) | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      giveUp.current?.();
    };
  }, []);

  const moveTo = useCallback((next: JoinFailure) => {
    if (next.startOver) started.current = false;
    setPhase(next.phase);
  }, []);

  const run = useCallback(() => {
    if (remoteId === null) return;
    openLink({
      auth: app.auth,
      via,
      approved: () => approved.current,
      open: () => app.openRemoteProject(remoteId),
      opened: (localId) => {
        if (!live.current) return;
        setPhase('opened');
        void navigate(`/p/${localId}`, { replace: true });
      },
      failed: (next) => {
        if (live.current) moveTo(next);
      },
    });
  }, [app, moveTo, navigate, remoteId, via]);

  const open = () => {
    setPhase('opening');
    run();
  };

  const [shownTo, setShownTo] = useState(account);
  if (shownTo !== account) {
    setShownTo(account);
    setCancelled(false);
    setPhase(phaseAfterAuth(phase));
  }

  useEffect(() => {
    if (account === null || startedAs.current !== account) {
      startedAs.current = account;
      started.current = false;
      approved.current = false;
    }
    if (account === null || phase !== 'idle' || remoteId === null || !drive || started.current) return;
    started.current = true;
    run();
  }, [account, phase, remoteId, drive, run]);

  const signIn = () => {
    signInFromClick(app.auth).catch(() => toast.error(t('common:account.signInFailed')));
  };

  const approve = () => {
    if (remoteId === null) return;
    giveUp.current = askForAccess({
      auth: app.auth,
      ask: (signal) => app.requestRemoteAccess(remoteId, signal),
      answered: (answer) => {
        giveUp.current = null;
        if (!live.current) return;
        setBusy(false);
        if (answer.kind === 'granted') {
          approved.current = true;
          open();
        } else if (answer.kind === 'cancelled') setCancelled(true);
        else if (answer.kind === 'failed') moveTo(answer.next);
      },
    });
    setBusy(true);
    setCancelled(false);
  };

  const choose = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const cancelChooser = useCallback(() => {
    refocus.current = true;
    giveUp.current?.();
  }, []);
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    choose.current?.focus();
  }, [busy]);

  const retryChooser = () => {
    setPhase('needs-approval');
    approve();
  };

  const stage = joinStage({ drive: Boolean(drive), remoteId, phase, auth, cancelled, busy });

  return (
    <>
      <JoinView stage={stage} chooseRef={choose} onSignIn={signIn} onPrepareSignIn={() => app.auth.prepare()} onApprove={approve} onRetryChooser={retryChooser} onRetry={open} />
      {busy ? <ChooserCancel onCancel={cancelChooser} /> : null}
    </>
  );
}

interface JoinViewProps {
  stage: JoinStage;
  chooseRef: Ref<HTMLButtonElement>;
  onSignIn(): void;
  onPrepareSignIn(): void;
  onApprove(): void;
  onRetryChooser(): void;
  onRetry(): void;
}

function JoinView({ stage, chooseRef, onSignIn, onPrepareSignIn, onApprove, onRetryChooser, onRetry }: JoinViewProps) {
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
          <Button ref={chooseRef} onClick={onApprove} disabled={stage.busy}>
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
