import {
  RemoteAuthError,
  RemoteNetworkError,
  RemoteNotFoundError,
  RemoteQuotaError,
  SharingDeniedError,
  type ProjectSession,
  type SharePerson,
  type ShareRole,
} from '@core/application';
import { useT } from '@lib/i18n';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@lib/ui';
import { CircleAlert, CloudUpload, Copy, LoaderCircle, LogIn, Trash2, UserPlus, WifiOff } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { signInFromClick, useAuthState, useRole, useSyncState } from '../drive/hooks';
import { Avatar } from './PeoplePresent';
import { displayName } from './names';
import { shareStage, type ShareStage } from './share-stage';

export type ShareErrorKind = 'auth' | 'network' | 'notFound' | 'denied' | 'quota' | 'copy' | 'invalidEmail' | 'other';
export interface ShareError {
  kind: ShareErrorKind;
  message: string;
}

/** What went wrong, from the error a sharing call rejected with. */
export function shareError(error: unknown): ShareError {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof RemoteAuthError) return { kind: 'auth', message };
  if (error instanceof RemoteNetworkError) return { kind: 'network', message };
  if (error instanceof RemoteNotFoundError) return { kind: 'notFound', message };
  if (error instanceof SharingDeniedError) return { kind: 'denied', message };
  if (error instanceof RemoteQuotaError) return { kind: 'quota', message };
  return { kind: 'other', message };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sameEmail = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

function useOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** The Share dialog of a project, wired to its session. */
export function ShareDialog({ session, name, open, onOpenChange }: { session: ProjectSession; name: string; open: boolean; onOpenChange(open: boolean): void }) {
  const t = useT('editor');
  const { app, collab } = useServices();
  const auth = useAuthState(app.auth);
  const sync = useSyncState(session);
  const role = useRole(session);
  const online = useOnline();
  const [attempt, setAttempt] = useState(0);
  // A list belongs to one load (open, stage, attempt); another key shows as loading.
  const [loaded, setLoaded] = useState<{ key: string; people: readonly SharePerson[] | null } | null>(null);
  const [error, setError] = useState<ShareError | null>(null);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<ShareRole>('editor');
  const [inviting, setInviting] = useState(false);
  const [busyPerson, setBusyPerson] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<SharePerson | null>(null);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);

  const signedIn = auth.status === 'signed-in';
  // Read at each render: every change of the link comes with a new sync state, which renders this again.
  const linked = sync.status !== 'local-only' && session.isLinked();
  const stage = shareStage({ linked, signedIn, online });
  const me = 'account' in auth ? auth.account.email : null;
  const remoteId = useRemoteId(session, linked);
  const loadKey = `${open}:${stage}:${attempt}`;
  const people: readonly SharePerson[] | 'loading' | null = loaded !== null && loaded.key === loadKey ? loaded.people : 'loading';
  const setPeople = (list: readonly SharePerson[]) => setLoaded({ key: loadKey, people: list });

  useEffect(() => {
    if (!open || stage !== 'ready') return;
    let live = true;
    session.people().then(
      (list) => {
        if (live) setLoaded({ key: loadKey, people: list });
      },
      (e: unknown) => {
        if (!live) return;
        setLoaded({ key: loadKey, people: null });
        setError(shareError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [open, stage, session, loadKey]);

  /** Closing forgets the last error and the "copied" note; the list is loaded again on the next open. */
  const openChange = (next: boolean) => {
    if (!next) {
      setError(null);
      setCopied(false);
      setConfirmRemove(null);
    }
    onOpenChange(next);
  };

  const reload = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  const signIn = () => {
    // Straight from the click: the sign-in window may open only inside the gesture.
    signInFromClick(app.auth).catch(() => toast.error(t('common:account.signInFailed')));
  };

  const saveToDrive = () => {
    const ready = app.auth.token() !== null ? Promise.resolve(true) : signInFromClick(app.auth);
    setSaving(true);
    setError(null);
    ready
      .then(async (ok) => {
        if (ok) await session.linkToRemote();
      })
      .catch((e: unknown) => setError(shareError(e)))
      .finally(() => setSaving(false));
  };

  /** Sharing is turned on by inviting or copying the link (it makes the room and lists this device's key). */
  const ensureShared = async () => {
    if (role === 'editor' && !session.isShared()) await session.enableSharing();
  };

  const invite = (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!EMAIL.test(address)) {
      setError({ kind: 'invalidEmail', message: '' });
      return;
    }
    setInviting(true);
    setError(null);
    session
      .invite(address, inviteRole)
      .then(async (person) => {
        setEmail('');
        toast.success(t('share.invite.done', { email: person.email ?? address }));
        setPeople(await session.people());
      })
      .catch((e: unknown) => setError(shareError(e)))
      .finally(() => setInviting(false));
  };

  const changeRole = (person: SharePerson, next: ShareRole) => {
    if (person.role === next) return;
    setBusyPerson(person.id);
    setError(null);
    session
      .setPersonRole(person.id, next)
      .then((updated) => {
        if (Array.isArray(people)) setPeople(people.map((p) => (p.id === person.id ? { ...p, ...updated } : p)));
      })
      .catch((e: unknown) => setError(shareError(e)))
      .finally(() => setBusyPerson(null));
  };

  const remove = () => {
    const person = confirmRemove;
    if (!person) return;
    setConfirmRemove(null);
    setBusyPerson(person.id);
    setError(null);
    session
      .removePerson(person.id)
      .then(async () => {
        toast.success(t('share.removed', { name: displayName(person.name ?? person.email, t('share.noName')) }));
        setPeople(await session.people());
      })
      .catch((e: unknown) => setError(shareError(e)))
      .finally(() => setBusyPerson(null));
  };

  const link = remoteId && collab ? collab.shareLink(remoteId) : null;
  const copyLink = () => {
    if (!link) return;
    // The Clipboard API inside the click; turning sharing on can follow.
    navigator.clipboard.writeText(link).then(
      () => {
        setCopied(true);
        toast.success(t('share.link.copied'));
        ensureShared().catch((e: unknown) => setError(shareError(e)));
      },
      () => setError({ kind: 'copy', message: '' }),
    );
  };

  return (
    <ShareDialogView
      open={open}
      onOpenChange={openChange}
      name={name}
      stage={stage}
      people={people}
      me={me}
      canManage={role === 'editor'}
      link={link}
      email={email}
      onEmailChange={(value) => {
        setEmail(value);
        if (error?.kind === 'invalidEmail') setError(null);
      }}
      inviteRole={inviteRole}
      onInviteRoleChange={setInviteRole}
      inviting={inviting}
      busyPerson={busyPerson}
      error={error}
      copied={copied}
      saving={saving || (!linked && sync.status === 'syncing')}
      confirmRemove={confirmRemove}
      onSaveToDrive={saveToDrive}
      onSignIn={signIn}
      onPrepareSignIn={() => app.auth.prepare()}
      onRetry={reload}
      onInvite={invite}
      onRoleChange={changeRole}
      onAskRemove={setConfirmRemove}
      onConfirmRemove={remove}
      onCancelRemove={() => setConfirmRemove(null)}
      onCopyLink={copyLink}
    />
  );
}

/** The Drive file id of the session's project, from the store's listing (ProjectMeta.remoteId); null while not linked. */
function useRemoteId(session: ProjectSession, linked: boolean): string | null {
  const { app } = useServices();
  const [found, setFound] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!linked) return;
    let live = true;
    const read = (tries: number): Promise<void> =>
      app.listProjects().then(
        (list) => {
          const id = list.find((m) => m.id === session.id)?.remoteId ?? null;
          if (!live) return;
          if (id !== null) setFound({ id });
          // The link is stored right after the first upload: look again shortly, a few times.
          else if (tries > 0) setTimeout(() => live && void read(tries - 1), 500);
        },
        () => {},
      );
    void read(20);
    return () => {
      live = false;
    };
  }, [app, session, linked]);
  return linked ? (found?.id ?? null) : null;
}

export type { ShareStage } from './share-stage';

export interface ShareDialogViewProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  name: string;
  stage: ShareStage;
  /** 'loading', the list, or null when it could not be loaded (the error says why). */
  people: readonly SharePerson[] | 'loading' | null;
  /** This account's address, to mark its own row. */
  me: string | null;
  /** This account may change who the project is shared with (it is an editor). */
  canManage: boolean;
  link: string | null;
  email: string;
  onEmailChange(value: string): void;
  inviteRole: ShareRole;
  onInviteRoleChange(role: ShareRole): void;
  inviting: boolean;
  busyPerson: string | null;
  error: ShareError | null;
  copied: boolean;
  saving: boolean;
  confirmRemove: SharePerson | null;
  onSaveToDrive(): void;
  onSignIn(): void;
  onPrepareSignIn(): void;
  onRetry(): void;
  onInvite(event: FormEvent): void;
  onRoleChange(person: SharePerson, role: ShareRole): void;
  onAskRemove(person: SharePerson): void;
  onConfirmRemove(): void;
  onCancelRemove(): void;
  onCopyLink(): void;
}

export function ShareDialogView(props: ShareDialogViewProps) {
  const { open, onOpenChange, name, stage, error, confirmRemove } = props;
  const t = useT('editor');
  const unnamed = t('share.noName');
  const removeName = confirmRemove ? displayName(confirmRemove.name ?? confirmRemove.email, unnamed) : '';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-stage={stage} closeLabel={t('common:actions.close')}>
        <DialogHeader>
          <DialogTitle>{t('share.title', { name })}</DialogTitle>
          <DialogDescription>{t('share.description')}</DialogDescription>
        </DialogHeader>
        {error ? <ErrorLine error={error} /> : null}
        {stage === 'not-in-drive' ? (
          <Notice icon={<CloudUpload aria-hidden />} text={t('share.notInDrive.body')}>
            <Button onClick={props.onSaveToDrive} onPointerEnter={props.onPrepareSignIn} onFocus={props.onPrepareSignIn} disabled={props.saving}>
              {props.saving ? <LoaderCircle className="animate-spin" aria-hidden /> : <CloudUpload aria-hidden />}
              {props.saving ? t('drive.saving') : t('share.notInDrive.action')}
            </Button>
          </Notice>
        ) : stage === 'signed-out' ? (
          <Notice icon={<LogIn aria-hidden />} text={t('share.signedOut.body')}>
            <Button onClick={props.onSignIn} onPointerEnter={props.onPrepareSignIn} onFocus={props.onPrepareSignIn}>
              <LogIn aria-hidden />
              {t('share.signedOut.action')}
            </Button>
          </Notice>
        ) : stage === 'offline' ? (
          <Notice icon={<WifiOff aria-hidden />} text={t('share.offline')}>
            <Button variant="outline" onClick={props.onRetry}>
              {t('common:actions.retry')}
            </Button>
          </Notice>
        ) : (
          <Ready {...props} />
        )}
        {/* Nested in the Share dialog, so that dialog does not make the confirmation inert (both are modal). */}
        <AlertDialog open={confirmRemove !== null} onOpenChange={(o) => (o ? null : props.onCancelRemove())}>
          {confirmRemove ? (
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('share.confirm.title', { name: removeName })}</AlertDialogTitle>
                <AlertDialogDescription>{t('share.confirm.body', { name: removeName })}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={props.onConfirmRemove}>
                  {t('share.confirm.action')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          ) : null}
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function Notice({ icon, text, children }: { icon: ReactNode; text: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4 text-sm [&>svg]:size-5 [&>svg]:text-muted-foreground">
      {icon}
      <p>{text}</p>
      {children}
    </div>
  );
}

function ErrorLine({ error }: { error: ShareError }) {
  const t = useT('editor');
  const text = t(`share.errors.${error.kind}`);
  return (
    <p role="alert" data-slot="share-error" data-kind={error.kind} className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}

const ROLES: readonly ShareRole[] = ['editor', 'viewer'];

function Ready(props: ShareDialogViewProps) {
  const t = useT('editor');
  const { people, me, canManage, busyPerson } = props;
  const emailId = useId();
  const linkId = useId();
  const unnamed = t('share.noName');
  const roleItems = ROLES.map((r) => ({ value: r, label: t(`share.roles.${r}`) }));
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {canManage ? (
        <form onSubmit={props.onInvite} className="flex flex-col gap-2" noValidate>
          <Label htmlFor={emailId}>{t('share.invite.label')}</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={emailId}
              type="email"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('share.invite.placeholder')}
              value={props.email}
              onChange={(e) => props.onEmailChange(e.target.value)}
              disabled={props.inviting}
              className="min-w-40 flex-1"
            />
            <Select
              items={roleItems}
              value={props.inviteRole}
              onValueChange={(v) => {
                if (v === 'editor' || v === 'viewer') props.onInviteRoleChange(v);
              }}
              disabled={props.inviting}
            >
              <SelectTrigger aria-label={t('share.invite.role')} className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {roleItems.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="submit" disabled={props.inviting || props.email.trim() === ''}>
              {props.inviting ? <LoaderCircle className="animate-spin" aria-hidden /> : <UserPlus aria-hidden />}
              {props.inviting ? t('share.invite.inviting') : t('share.invite.submit')}
            </Button>
          </div>
        </form>
      ) : (
        <p className="rounded-md border bg-background px-3 py-2 text-sm text-foreground">{t('share.viewerNote')}</p>
      )}

      <section aria-labelledby={`${linkId}-people`} className="flex min-w-0 flex-col gap-2">
        <h3 id={`${linkId}-people`} className="text-sm font-medium">
          {t('share.people')}
        </h3>
        {people === 'loading' ? (
          <div role="status" aria-busy="true" aria-label={t('share.loading')} data-slot="share-loading" className="flex flex-col gap-2">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : people === null ? (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={props.onRetry}>
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : (
          <ul aria-label={t('share.people')} className="flex max-h-64 flex-col gap-1 overflow-auto" data-slot="share-people">
            {people.map((person) => {
              const shown = displayName(person.name ?? person.email, unnamed);
              const isMe = sameEmail(person.email, me);
              const editable = canManage && person.role !== 'owner' && !isMe;
              return (
                <li key={person.id} data-slot="share-person" data-role={person.role} data-email={person.email ?? undefined} className="flex min-w-0 items-center gap-2 rounded-md px-1 py-1">
                  <Avatar name={shown} color="#868e96" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">
                      {shown}
                      {isMe ? <span className="font-normal text-muted-foreground"> {t('share.you')}</span> : null}
                    </span>
                    {person.email && person.name ? <span className="truncate text-xs text-muted-foreground">{person.email}</span> : null}
                  </div>
                  {editable ? (
                    <>
                      <Select
                        items={roleItems}
                        value={person.role}
                        onValueChange={(v) => {
                          if (v === 'editor' || v === 'viewer') props.onRoleChange(person, v);
                        }}
                        disabled={busyPerson !== null}
                      >
                        <SelectTrigger size="sm" aria-label={t('share.roleOf', { name: shown })} className="w-28 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {roleItems.map((r) => (
                            <SelectItem key={r.value} value={r.value}>
                              {r.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button variant="ghost" size="icon-sm" aria-label={t('share.remove', { name: shown })} title={t('share.remove', { name: shown })} disabled={busyPerson !== null} onClick={() => props.onAskRemove(person)}>
                        {busyPerson === person.id ? <LoaderCircle className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
                      </Button>
                    </>
                  ) : (
                    <span className="shrink-0 px-2 text-xs text-muted-foreground">{t(`share.roles.${person.role}`)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {props.link ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={linkId}>{t('share.link.label')}</Label>
          <div className="flex gap-2">
            <Input id={linkId} readOnly value={props.link} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-xs" />
            <Button variant="outline" onClick={props.onCopyLink}>
              <Copy aria-hidden />
              {t('share.link.copy')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('share.link.hint')}</p>
          {/* Said to screen readers as well as shown: the toast may be missed. */}
          <p role="status" aria-live="polite" data-slot="share-copied" className="text-xs font-medium empty:hidden">
            {props.copied ? t('share.link.copied') : ''}
          </p>
        </div>
      ) : null}
    </div>
  );
}
