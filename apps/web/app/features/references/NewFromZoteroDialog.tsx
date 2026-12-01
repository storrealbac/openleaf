import {
  ReferenceNotFoundError,
  type BibFormat,
  type BibKeyReport,
  type DocEntry,
  type LinkTarget,
  type ProjectSession,
  type ReferenceAccount,
  type ReferenceLibrary,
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@lib/ui';
import { BookMarked, CircleCheck, Info, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useServices } from '../../composition/services';
import {
  DEFAULT_BIB_PATH,
  checkBibPath,
  collectionTree,
  libraryLabel,
  referenceError,
  whichIsGone,
  type BibPathProblem,
  type CollectionRow,
  type ReferenceError,
} from './model';
import { AccountSummary, ErrorLine, KeyForm, KeyWarnings, firstField } from './parts';
import { useConnect } from './ZoteroAccountDialog';

/** The collection select's value for "the whole library" (collection ids are Zotero's 8-character keys). */
const WHOLE = '__whole-library__';
const FORMATS: readonly BibFormat[] = ['bibtex', 'biblatex'];

export interface NewFromZoteroDialogProps {
  session: ProjectSession;
  files: ReadonlyMap<string, DocEntry>;
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Opens the linked file in the editor once the dialog has closed. */
  onOpenFile(path: string): void;
}

type Loaded<T> = { key: string; value: T | null; error: ReferenceError | null };

/** "New file from Zotero": choose a library, a collection, the format and the name; fetch with progress; then the warnings about keys. */
export function NewFromZoteroDialog({ session, files, open, onOpenChange, onOpenFile }: NewFromZoteroDialogProps) {
  const t = useT('editor');
  const { app } = useServices();
  const references = app.references;
  const c = useConnect(open);
  const account = c.account;
  const [attempt, setAttempt] = useState(0);
  const [libraries, setLibraries] = useState<Loaded<ReferenceLibrary[]> | null>(null);
  const [collections, setCollections] = useState<Loaded<CollectionRow[]> | null>(null);
  const [chosenLibrary, setChosenLibrary] = useState<string | null>(null);
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [format, setFormat] = useState<BibFormat>('bibtex');
  const [path, setPath] = useState(DEFAULT_BIB_PATH);
  const [pathProblem, setPathProblem] = useState<{ problem: BibPathProblem; path?: string } | null>(null);
  const [error, setError] = useState<ReferenceError | null>(null);
  const [confirmReplace, setConfirmReplace] = useState<{ path: string; target: LinkTarget | null } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number | null } | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [result, setResult] = useState<{ path: string; entries: number; keys: BibKeyReport; source: string } | null>(null);
  const run = useRef<{ id: number; controller: AbortController } | null>(null);
  const runs = useRef(0);
  const opened = useRef<string | null>(null);

  // A fetch in flight stops when the dialog goes (this person became a viewer, the project closed): nobody would see its end.
  useEffect(
    () => () => {
      run.current?.controller.abort(new DOMException('The fetch was cancelled', 'AbortError'));
      run.current = null;
    },
    [],
  );

  // The libraries the key can read, once per opening and account (and again on a retry).
  const librariesKey = `${open}:${account?.userId ?? ''}:${attempt}`;
  useEffect(() => {
    if (!open || !account) return;
    let live = true;
    references.libraries().then(
      (list) => live && setLibraries({ key: librariesKey, value: list, error: null }),
      (e: unknown) => live && setLibraries({ key: librariesKey, value: null, error: referenceError(e, { connected: true }) }),
    );
    return () => {
      live = false;
    };
  }, [open, account, references, librariesKey]);
  const libraryList = libraries?.key === librariesKey ? libraries : null;
  const libraryId = libraryList?.value?.some((l) => l.id === chosenLibrary) ? chosenLibrary : (libraryList?.value?.[0]?.id ?? null);
  const library = libraryList?.value?.find((l) => l.id === libraryId) ?? null;

  // The collections of the chosen library. A group the key cannot read says so here, before any fetch.
  const collectionsKey = `${librariesKey}:${libraryId ?? ''}`;
  useEffect(() => {
    if (!open || !account || libraryId === null) return;
    let live = true;
    references.collections(libraryId).then(
      (list) => live && setCollections({ key: collectionsKey, value: collectionTree(list), error: null }),
      (e: unknown) => live && setCollections({ key: collectionsKey, value: null, error: referenceError(e, { connected: true }) }),
    );
    return () => {
      live = false;
    };
  }, [open, account, references, libraryId, collectionsKey]);
  const collectionList = collections?.key === collectionsKey ? collections : null;
  const collection = collectionList?.value?.find((r) => r.collection.id === collectionId)?.collection ?? null;

  const reset = () => {
    c.reset();
    setChosenLibrary(null);
    setCollectionId(null);
    setFormat('bibtex');
    setPath(DEFAULT_BIB_PATH);
    setPathProblem(null);
    setError(null);
    setConfirmReplace(null);
    setCancelled(false);
    setResult(null);
  };

  const openChange = (next: boolean) => {
    // Not by accident while fetching, nor while the key is checked: Cancel stops a fetch.
    if (!next && (progress !== null || c.connecting)) return;
    if (!next) reset();
    onOpenChange(next);
  };

  /** `confirmed`: what was there when the person said so (null: nothing). */
  const start = (target: string, confirmed: LinkTarget | null) => {
    if (!library || !account) return;
    const id = ++runs.current;
    const controller = new AbortController();
    run.current = { id, controller };
    const names = { library: library.kind === 'user' ? account.name : library.name, collection: collection?.name ?? null };
    const source = collection ? `${libraryLabel(library, t('references.newFile.myLibrary'))} › ${collection.name}` : libraryLabel(library, t('references.newFile.myLibrary'));
    const libraryOf = library.id;
    setError(null);
    setCancelled(false);
    setProgress({ done: 0, total: null });
    session.references
      .link(target, { libraryId: libraryOf, collectionId: collection?.id ?? null, format }, names, {
        signal: controller.signal,
        onProgress: (done, total) => {
          if (run.current?.id === id) setProgress({ done, total });
        },
        confirmed,
      })
      .then((r) => {
        if (run.current?.id !== id) return;
        setResult({ path: target, entries: r.entries, keys: r.keys, source });
      })
      .catch(async (e: unknown) => {
        if (run.current?.id !== id || controller.signal.aborted) return;
        const shown = e instanceof ReferenceNotFoundError ? await whichIsGone(references, libraryOf, names.collection) : referenceError(e, { connected: references.account() !== null, collection: names.collection });
        if (run.current?.id === id) setError(shown);
      })
      .finally(() => {
        if (run.current?.id !== id) return;
        run.current = null;
        setProgress(null);
      });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (progress !== null) return;
    const checked = checkBibPath(path, files);
    if ('problem' in checked) {
      setPathProblem(checked);
      return;
    }
    if (files.has(checked.path)) {
      const fileId = session.document.fileIds().get(checked.path);
      setConfirmReplace({ path: checked.path, target: fileId === undefined ? null : { id: fileId, link: session.references.links().get(checked.path) ?? null } });
      return;
    }
    start(checked.path, null);
  };

  const cancel = () => {
    const current = run.current;
    if (!current) return;
    // At once: the screen goes back, and the fetch is stopped; nothing was written.
    run.current = null;
    current.controller.abort(new DOMException('The fetch was cancelled', 'AbortError'));
    setProgress(null);
    setCancelled(true);
  };

  const stage: NewFromZoteroStage = result ? 'done' : progress ? 'fetching' : account ? 'choose' : 'connect';

  return (
    <NewFromZoteroDialogView
      open={open}
      onOpenChange={openChange}
      onOpenChangeComplete={(isOpen) => {
        const target = opened.current;
        opened.current = null;
        if (!isOpen && target !== null) onOpenFile(target);
      }}
      stage={stage}
      account={account}
      connecting={c.connecting}
      forgetting={c.forgetting}
      keyHeld={c.held}
      keyError={c.error}
      remember={c.remember}
      onRememberChange={c.setRemember}
      onConnect={c.connect}
      onInvalidKey={c.setError}
      onClearKeyError={() => c.setError(null)}
      onForget={c.forget}
      libraries={libraryList ? (libraryList.value ?? null) : 'loading'}
      librariesError={libraryList?.error ?? null}
      libraryId={libraryId}
      onLibraryChange={(id) => {
        setChosenLibrary(id);
        setCollectionId(null);
        setError(null);
      }}
      collections={collectionList ? (collectionList.value ?? null) : libraryId === null ? null : 'loading'}
      collectionsError={collectionList?.error ?? null}
      collectionId={collectionId}
      onCollectionChange={(id) => {
        setCollectionId(id);
        setError(null);
      }}
      format={format}
      onFormatChange={setFormat}
      path={path}
      onPathChange={(value) => {
        setPath(value);
        setPathProblem(null);
      }}
      pathProblem={pathProblem}
      error={error}
      cancelled={cancelled}
      progress={progress}
      result={result}
      confirmReplace={confirmReplace?.path ?? null}
      onConfirmReplace={() => {
        const answered = confirmReplace;
        setConfirmReplace(null);
        if (answered !== null) start(answered.path, answered.target);
      }}
      onCancelReplace={() => setConfirmReplace(null)}
      onSubmit={submit}
      onCancelFetch={cancel}
      onRetry={() => {
        setError(null);
        setAttempt((n) => n + 1);
      }}
      onOpenFile={() => {
        if (!result) return;
        opened.current = result.path;
        openChange(false);
      }}
    />
  );
}

export type NewFromZoteroStage = 'connect' | 'choose' | 'fetching' | 'done';

interface NewFromZoteroDialogViewProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  onOpenChangeComplete?(open: boolean): void;
  stage: NewFromZoteroStage;
  account: ReferenceAccount | null;
  connecting: boolean;
  forgetting: boolean;
  keyHeld: boolean;
  keyError: ReferenceError | null;
  remember: boolean;
  onRememberChange(on: boolean): void;
  onConnect(key: string): Promise<boolean>;
  onInvalidKey(error: ReferenceError): void;
  onClearKeyError(): void;
  onForget(): void;
  /** 'loading', the list, or null when it could not be loaded (librariesError says why). */
  libraries: readonly ReferenceLibrary[] | 'loading' | null;
  librariesError: ReferenceError | null;
  libraryId: string | null;
  onLibraryChange(id: string): void;
  collections: readonly CollectionRow[] | 'loading' | null;
  collectionsError: ReferenceError | null;
  /** null: the whole library. */
  collectionId: string | null;
  onCollectionChange(id: string | null): void;
  format: BibFormat;
  onFormatChange(format: BibFormat): void;
  path: string;
  onPathChange(path: string): void;
  pathProblem: { problem: BibPathProblem; path?: string } | null;
  /** The last fetch failed: why, and the form stays as it was. */
  error: ReferenceError | null;
  /** The last fetch was cancelled: nothing was written. */
  cancelled: boolean;
  progress: { done: number; total: number | null } | null;
  result: { path: string; entries: number; keys: BibKeyReport; source: string } | null;
  /** A file is at the chosen path: replace it? */
  confirmReplace: string | null;
  onConfirmReplace(): void;
  onCancelReplace(): void;
  onSubmit(event: FormEvent): void;
  onCancelFetch(): void;
  onRetry(): void;
  onOpenFile(): void;
}

function NewFromZoteroDialogView(props: NewFromZoteroDialogViewProps) {
  const t = useT('editor');
  const { open, onOpenChange, stage, confirmReplace } = props;
  const fetching = stage === 'fetching';
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)} onOpenChangeComplete={props.onOpenChangeComplete} disablePointerDismissal={fetching || props.connecting}>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        data-slot="zotero-new-file"
        data-stage={stage}
        // The key field, else the library: never "Forget key", which comes first in the choice.
        initialFocus={() => firstField('[data-slot="zotero-new-file"]', ['input[type="password"]', '[data-slot="zotero-library"]', '[data-slot="zotero-fetch"]'])}
        closeLabel={fetching || props.connecting ? undefined : t('common:actions.close')}
      >
        <DialogHeader>
          <DialogTitle>{t('references.newFile.title')}</DialogTitle>
          <DialogDescription>{t('references.newFile.description')}</DialogDescription>
        </DialogHeader>
        {stage === 'connect' ? (
          <KeyForm
            connecting={props.connecting}
            error={props.keyError}
            remember={props.remember}
            onRememberChange={props.onRememberChange}
            onConnect={props.onConnect}
            onInvalid={props.onInvalidKey}
            onClearError={props.onClearKeyError}
            held={props.keyHeld}
            forgetting={props.forgetting}
            onForget={props.onForget}
          />
        ) : stage === 'fetching' ? (
          <Fetching progress={props.progress} onCancel={props.onCancelFetch} />
        ) : stage === 'done' && props.result ? (
          <Done result={props.result} onOpenFile={props.onOpenFile} onClose={() => onOpenChange(false)} />
        ) : (
          <Choose {...props} />
        )}
        {/* Nested in the dialog, so that the dialog does not make the confirmation inert (both are modal). */}
        <AlertDialog open={confirmReplace !== null} onOpenChange={(o) => (o ? null : props.onCancelReplace())}>
          {confirmReplace !== null ? (
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-all">{t('references.replace.title', { path: confirmReplace })}</AlertDialogTitle>
                <AlertDialogDescription>{t('references.replace.body', { path: confirmReplace })}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={props.onConfirmReplace}>
                  {t('references.replace.confirm')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          ) : null}
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function Choose(props: NewFromZoteroDialogViewProps) {
  const t = useT('editor');
  const id = useId();
  const { account, libraries, libraryId, collections, collectionId, pathProblem } = props;
  const myLibrary = t('references.newFile.myLibrary');
  const libraryItems = useMemo(() => (Array.isArray(libraries) ? libraries.map((l) => ({ value: l.id, label: libraryLabel(l, myLibrary) })) : []), [libraries, myLibrary]);
  const collectionItems = useMemo(
    () => [{ value: WHOLE, label: t('references.newFile.wholeLibrary') }, ...(Array.isArray(collections) ? collections.map((r) => ({ value: r.collection.id, label: r.collection.name })) : [])],
    [collections, t],
  );
  const formatItems = FORMATS.map((f) => ({ value: f, label: t(`references.formats.${f}`) }));
  const listsReady = Array.isArray(libraries) && libraries.length > 0 && Array.isArray(collections);
  const pathText =
    pathProblem === null
      ? null
      : pathProblem.problem === 'folder'
        ? t('references.newFile.pathFolder', { path: pathProblem.path ?? '' })
        : pathProblem.problem === 'binary'
          ? t('references.newFile.pathBinary', { path: pathProblem.path ?? '' })
          : t('references.newFile.pathInvalid');

  return (
    <form onSubmit={props.onSubmit} noValidate className="flex min-w-0 flex-col gap-4" data-slot="zotero-choose">
      {account ? <AccountSummary account={account} forgetting={props.forgetting} onForget={props.onForget} compact /> : null}
      {props.error ? <ErrorLine error={props.error} /> : null}
      {props.cancelled ? (
        <p role="status" data-slot="zotero-cancelled" className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          {t('references.newFile.cancelled')}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label id={`${id}-library-label`}>{t('references.newFile.library')}</Label>
        {libraries === 'loading' ? (
          <Skeleton className="h-8" role="status" aria-busy="true" aria-label={t('references.newFile.loadingLibraries')} data-slot="zotero-libraries-loading" />
        ) : libraries === null ? (
          <div className="flex flex-col items-start gap-2">
            {props.librariesError ? <ErrorLine error={props.librariesError} /> : null}
            <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : libraries.length === 0 ? (
          <p className="rounded-md border px-3 py-2 text-sm">{t('references.newFile.noLibraries')}</p>
        ) : (
          <Select
            items={libraryItems}
            value={libraryId}
            onValueChange={(v) => {
              if (typeof v === 'string') props.onLibraryChange(v);
            }}
          >
            <SelectTrigger aria-label={t('references.newFile.library')} className="w-full min-w-0" data-slot="zotero-library">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {libraryItems.map((l) => (
                <SelectItem key={l.value} value={l.value}>
                  <span className="truncate">{l.label}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {Array.isArray(libraries) && libraries.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Label id={`${id}-collection-label`}>{t('references.newFile.collection')}</Label>
          {collections === 'loading' ? (
            <Skeleton className="h-8" role="status" aria-busy="true" aria-label={t('references.newFile.loadingCollections')} data-slot="zotero-collections-loading" />
          ) : collections === null ? (
            props.collectionsError ? <ErrorLine error={props.collectionsError} /> : null
          ) : (
            <Select
              items={collectionItems}
              value={collectionId ?? WHOLE}
              onValueChange={(v) => {
                if (typeof v === 'string') props.onCollectionChange(v === WHOLE ? null : v);
              }}
            >
              <SelectTrigger aria-label={t('references.newFile.collection')} aria-describedby={`${id}-collection-hint`} className="w-full min-w-0" data-slot="zotero-collection">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={WHOLE}>{t('references.newFile.wholeLibrary')}</SelectItem>
                {collections.map((r) => (
                  <SelectItem key={r.collection.id} value={r.collection.id} style={{ paddingInlineStart: `${0.375 + r.depth * 1}rem` }} data-depth={r.depth}>
                    <span className="truncate">{r.collection.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p id={`${id}-collection-hint`} className="text-xs text-muted-foreground">
            {t('references.newFile.subcollections')}
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <Label id={`${id}-format-label`}>{t('references.newFile.format')}</Label>
          <Select
            items={formatItems}
            value={props.format}
            onValueChange={(v) => {
              if (v === 'bibtex' || v === 'biblatex') props.onFormatChange(v);
            }}
          >
            <SelectTrigger aria-label={t('references.newFile.format')} aria-describedby={`${id}-format-hint`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {formatItems.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id={`${id}-format-hint`} className="text-xs text-muted-foreground">
            {t('references.newFile.formatHint')}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor={`${id}-path`}>{t('references.newFile.path')}</Label>
          <Input
            id={`${id}-path`}
            value={props.path}
            onChange={(e) => props.onPathChange(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            aria-invalid={pathText !== null}
            aria-describedby={pathText ? `${id}-path-error` : undefined}
          />
          {pathText ? (
            <p id={`${id}-path-error`} className="text-sm text-destructive">
              {pathText}
            </p>
          ) : null}
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={!listsReady} data-slot="zotero-fetch">
          <BookMarked aria-hidden />
          {t('references.newFile.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Fetching({ progress, onCancel }: { progress: { done: number; total: number | null } | null; onCancel(): void }) {
  const t = useT('editor');
  const done = progress?.done ?? 0;
  const total = progress?.total ?? null;
  const text = total === null ? t('references.progress.soFar', { count: done }) : t('references.progress.of', { done, count: total });
  return (
    <div className="flex min-w-0 flex-col gap-4" data-slot="zotero-fetching" data-done={done} data-total={total ?? ''}>
      <div className="flex items-center gap-2 text-sm font-medium">
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        {t('references.progress.fetching')}
      </div>
      <Progress value={total === null || total === 0 ? null : Math.min(100, (done / total) * 100)} aria-label={t('references.progress.fetching')} aria-valuetext={text} />
      {/* Said to screen readers as it moves, politely. */}
      <p role="status" aria-live="polite" data-slot="zotero-progress" className="text-sm tabular-nums">
        {text}
      </p>
      <p className="text-xs text-muted-foreground">{t('references.progress.nothingYet')}</p>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} data-slot="zotero-cancel">
          {t('common:actions.cancel')}
        </Button>
      </DialogFooter>
    </div>
  );
}

function Done({ result, onOpenFile, onClose }: { result: { path: string; entries: number; keys: BibKeyReport; source: string }; onOpenFile(): void; onClose(): void }) {
  const t = useT('editor');
  return (
    <div className="flex min-w-0 flex-col gap-4" data-slot="zotero-done" data-entries={result.entries}>
      <p role="status" className="flex items-start gap-2 text-sm">
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
        <span className="min-w-0 break-words">{t('references.newFile.linked', { count: result.entries, path: result.path, source: result.source })}</span>
      </p>
      <KeyWarnings keys={result.keys} />
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t('common:actions.close')}
        </Button>
        <Button onClick={onOpenFile}>{t('references.newFile.openFile', { path: result.path })}</Button>
      </DialogFooter>
    </div>
  );
}
