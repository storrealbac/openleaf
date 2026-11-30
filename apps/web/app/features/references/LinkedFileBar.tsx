import { ReferenceNotFoundError, type BibKeyReport, type FileLink, type ProjectSession } from '@core/application';
import { formatRelativeTime, useT } from '@lib/i18n';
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
} from '@lib/ui';
import { BookMarked, CircleCheck, Info, LoaderCircle, RefreshCw, Unlink, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { referenceError, refreshedByLabel, useReferenceAccount, whichIsGone, type ReferenceError } from './model';
import { ErrorLine, KeyWarnings } from './parts';
import { ZoteroAccountDialog } from './ZoteroAccountDialog';

/** What the bar shows under its first line. */
export type RefreshState =
  | { kind: 'idle' }
  | { kind: 'refreshing'; done: number; total: number | null }
  | { kind: 'cancelled' }
  | { kind: 'unchanged' }
  | { kind: 'updated'; entries: number; keys: BibKeyReport }
  | { kind: 'error'; error: ReferenceError };

export interface LinkedFileBarProps {
  session: ProjectSession;
  path: string;
  link: FileLink;
  /** A viewer: the bar and no action. */
  readOnly: boolean;
  /** The clock of "refreshed 5 minutes ago" (stories fix it). */
  now?: () => number;
}

/** Above a linked file's editor: where it comes from, when and by whom it was refreshed; Refresh and Unlink for editors. */
export function LinkedFileBar({ session, path, link, readOnly, now = Date.now }: LinkedFileBarProps) {
  const t = useT('editor');
  const { app } = useServices();
  const references = app.references;
  const account = useReferenceAccount(references);
  const [state, setState] = useState<RefreshState>({ kind: 'idle' });
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const run = useRef<{ id: number; controller: AbortController } | null>(null);
  const runs = useRef(0);

  // A refresh in flight stops when the bar goes (another file, the project closed).
  useEffect(
    () => () => {
      run.current?.controller.abort(new DOMException('The refresh was cancelled', 'AbortError'));
      run.current = null;
    },
    [],
  );

  const refresh = () => {
    if (run.current) return;
    if (!references.account()) {
      // Nothing is sent without a key: each person refreshes with their own.
      setState({ kind: 'error', error: { kind: 'noKey' } });
      return;
    }
    const id = ++runs.current;
    const controller = new AbortController();
    run.current = { id, controller };
    setState({ kind: 'refreshing', done: 0, total: null });
    const { libraryId, collectionName } = link;
    session.references
      .refresh(path, {
        signal: controller.signal,
        onProgress: (done, total) => {
          if (run.current?.id === id) setState({ kind: 'refreshing', done, total });
        },
      })
      .then((r) => {
        if (run.current?.id !== id) return;
        setState(r.status === 'unchanged' ? { kind: 'unchanged' } : { kind: 'updated', entries: r.entries, keys: r.keys });
      })
      .catch(async (e: unknown) => {
        if (run.current?.id !== id || controller.signal.aborted) return;
        const error =
          e instanceof ReferenceNotFoundError ? await whichIsGone(references, libraryId, collectionName) : referenceError(e, { connected: references.account() !== null, collection: collectionName });
        if (run.current?.id === id) setState({ kind: 'error', error });
      })
      .finally(() => {
        if (run.current?.id === id) run.current = null;
      });
  };

  const cancel = () => {
    const current = run.current;
    if (!current) return;
    run.current = null;
    current.controller.abort(new DOMException('The refresh was cancelled', 'AbortError'));
    setState({ kind: 'cancelled' });
  };

  const unlink = () => {
    setConfirmUnlink(false);
    try {
      session.references.unlink(path);
      toast.success(t('references.unlink.done', { path }));
    } catch (e) {
      setState({ kind: 'error', error: referenceError(e, { connected: account !== null }) });
    }
  };

  return (
    <>
      <LinkedFileBarView
        path={path}
        link={link}
        now={now()}
        canEdit={!readOnly}
        state={state}
        onRefresh={refresh}
        onCancel={cancel}
        onAskUnlink={() => setConfirmUnlink(true)}
        onAccount={() => setAccountOpen(true)}
        onDismiss={() => setState({ kind: 'idle' })}
        confirmUnlink={confirmUnlink}
        onConfirmUnlink={unlink}
        onCancelUnlink={() => setConfirmUnlink(false)}
      />
      {readOnly ? null : <ZoteroAccountDialog open={accountOpen} onOpenChange={setAccountOpen} />}
    </>
  );
}

export interface LinkedFileBarViewProps {
  path: string;
  link: FileLink;
  /** The time "refreshed … ago" counts from. */
  now: number;
  /** An editor: Refresh, Unlink and the Zotero account are offered. */
  canEdit: boolean;
  state: RefreshState;
  onRefresh(): void;
  onCancel(): void;
  onAskUnlink(): void;
  onAccount(): void;
  onDismiss(): void;
  confirmUnlink: boolean;
  onConfirmUnlink(): void;
  onCancelUnlink(): void;
}

export function LinkedFileBarView(props: LinkedFileBarViewProps) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const { path, link, canEdit, state } = props;
  const source = link.collectionName === null ? t('references.bar.source', { library: link.libraryName }) : t('references.bar.sourceCollection', { library: link.libraryName, collection: link.collectionName });
  const when = formatRelativeTime(link.refreshedAt, props.now, i18n.language);
  const by = refreshedByLabel(link, t('references.bar.anonymous'));
  const refreshing = state.kind === 'refreshing';
  return (
    <section
      aria-label={t('references.bar.label')}
      data-slot="linked-file-bar"
      data-path={path}
      data-state={state.kind}
      className="flex shrink-0 flex-col gap-1.5 border-b border-sky-500/40 bg-sky-500/10 px-2 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <BookMarked aria-hidden className="size-3.5 shrink-0 text-sky-700 dark:text-sky-400" />
        {/* At least this wide before the controls move to a line of their own; long names wrap to two lines, then are cut. */}
        <p className="flex min-w-48 flex-1 flex-col">
          <span className="line-clamp-2 font-medium break-words" data-slot="linked-file-source" title={source}>
            {source}
          </span>
          <span className="line-clamp-2 break-words" data-slot="linked-file-refreshed">
            {t('references.bar.refreshed', { when, name: by })} · {t('references.bar.readOnly')}
          </span>
        </p>
        {canEdit ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="outline" size="xs" onClick={props.onRefresh} disabled={refreshing} data-slot="linked-file-refresh">
              {refreshing ? <LoaderCircle className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
              {refreshing ? t('references.bar.refreshing') : t('references.bar.refresh')}
            </Button>
            <Button variant="ghost" size="xs" onClick={props.onAskUnlink} disabled={refreshing} data-slot="linked-file-unlink">
              <Unlink aria-hidden />
              {t('references.bar.unlink')}
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label={t('references.account.open')} title={t('references.account.open')} onClick={props.onAccount}>
              <UserRound aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>
      {state.kind === 'refreshing' ? (
        <div className="flex items-center gap-2">
          <p role="status" aria-live="polite" data-slot="linked-file-progress" className="min-w-0 flex-1 tabular-nums">
            {state.total === null ? t('references.progress.soFar', { count: state.done }) : t('references.progress.of', { done: state.done, count: state.total })}
          </p>
          <Button variant="outline" size="xs" onClick={props.onCancel} data-slot="linked-file-cancel">
            {t('common:actions.cancel')}
          </Button>
        </div>
      ) : state.kind === 'idle' ? null : (
        <div className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {state.kind === 'error' ? (
              <>
                <ErrorLine error={state.error} className="text-xs" />
                {state.error.kind === 'noKey' || state.error.kind === 'noAccess' ? (
                  <Button variant="outline" size="xs" className="w-fit" onClick={props.onAccount}>
                    <UserRound aria-hidden />
                    {t('references.bar.connect')}
                  </Button>
                ) : null}
              </>
            ) : state.kind === 'unchanged' || state.kind === 'cancelled' ? (
              <p role="status" data-slot="linked-file-status" className="flex items-start gap-1.5">
                <Info className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {state.kind === 'unchanged' ? t('references.bar.unchanged') : t('references.bar.cancelled')}
              </p>
            ) : (
              <>
                <p role="status" data-slot="linked-file-status" className="flex items-start gap-1.5">
                  <CircleCheck className="mt-px size-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
                  {t('references.bar.updated', { count: state.entries })}
                </p>
                <KeyWarnings keys={state.keys} />
              </>
            )}
          </div>
          <Button variant="ghost" size="icon-xs" aria-label={t('references.bar.dismiss')} title={t('references.bar.dismiss')} onClick={props.onDismiss}>
            <X aria-hidden />
          </Button>
        </div>
      )}
      <AlertDialog open={props.confirmUnlink} onOpenChange={(o) => (o ? null : props.onCancelUnlink())}>
        {props.confirmUnlink ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-all">{t('references.unlink.title', { path })}</AlertDialogTitle>
              <AlertDialogDescription>{t('references.unlink.body')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={props.onConfirmUnlink}>{t('references.unlink.confirm')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </section>
  );
}
