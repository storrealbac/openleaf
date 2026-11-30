import type { ProjectMeta } from '@core/application';
import { formatBytes, formatRelativeTime, useT } from '@lib/i18n';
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
  Skeleton,
  cn,
} from '@lib/ui';
import { Cloud, CloudUpload, FileArchive, FilePlus2, FolderOpen, HardDrive, MoreHorizontal, Pencil, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { prepareSignIn, signInFromClick } from '../drive/hooks';
import { AppHeader } from '../settings/AppHeader';
import { DriveSection } from './DriveSection';

interface ImportReport {
  id: string;
  name: string;
  skipped: readonly string[];
}

function isZip(file: File): boolean {
  return /\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
}

/** The project name an imported zip gets: its file name without `.zip`. */
export function nameFromZip(fileName: string): string {
  return fileName.replace(/\.zip$/i, '').trim() || fileName;
}

export interface ProjectsScreenProps {
  /** "Now" for the "edited 5 minutes ago" texts; stories fix it. */
  now?: () => number;
}

/** `/projects`: the projects saved in this browser. */
export function ProjectsScreen({ now = Date.now }: ProjectsScreenProps) {
  const t = useT('projects');
  const { i18n } = useTranslation();
  const { app, drive } = useServices();
  const navigate = useNavigate();
  const [projects, setProjects] = useState<readonly ProjectMeta[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<ProjectMeta | null>(null);
  const [deleting, setDeleting] = useState<ProjectMeta | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  /** With Drive: the local projects linked to a Drive file (null until read). */
  const [linked, setLinked] = useState<ReadonlySet<string> | null>(null);
  const [linking, setLinking] = useState<string | null>(null);

  const refreshLinked = useCallback(async () => {
    if (!drive) return;
    try {
      setLinked(await drive.linkedProjects());
    } catch {
      setLinked(new Set());
    }
  }, [drive]);

  const refresh = useCallback(async () => {
    try {
      setProjects(await app.listProjects());
      setLoadError(false);
    } catch {
      setLoadError(true);
      setProjects([]);
    }
    await refreshLinked();
  }, [app, refreshLinked]);

  useEffect(() => {
    let live = true;
    app.listProjects().then(
      (list) => live && setProjects(list),
      () => {
        if (!live) return;
        setLoadError(true);
        setProjects([]);
      },
    );
    drive?.linkedProjects().then(
      (set) => live && setLinked(set),
      () => live && setLinked(new Set()),
    );
    return () => {
      live = false;
    };
  }, [app, drive]);

  /** "Save to Google Drive" on a local project: signs in first when needed, then creates the Drive file. */
  const saveToDrive = (meta: ProjectMeta) => {
    // Straight from the click: the sign-in window may open only inside the gesture.
    const signedIn = app.auth.token() !== null ? Promise.resolve(true) : signInFromClick(app.auth);
    void (async () => {
      let ok: boolean;
      try {
        ok = await signedIn;
      } catch {
        toast.error(t('common:account.signInFailed'));
        return;
      }
      if (!ok) return;
      setLinking(meta.id);
      const pending = toast.loading(t('drive.linking', { name: meta.name }));
      try {
        const session = await app.openProject(meta.id);
        try {
          await session.linkToRemote();
        } finally {
          await session.close();
        }
        toast.success(t('drive.linked', { name: meta.name }), { id: pending });
      } catch {
        toast.error(t('drive.linkFailed', { name: meta.name }), { id: pending });
      } finally {
        setLinking(null);
        await refreshLinked();
      }
    })();
  };

  const importFile = async (file: File) => {
    if (!isZip(file)) {
      toast.error(t('import.notZip', { name: file.name }));
      return;
    }
    const name = nameFromZip(file.name);
    setImporting(name);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await app.importZip(name, bytes);
      if (result.skipped.length === 0) {
        void navigate(`/p/${result.id}`);
        return;
      }
      setReport({ id: result.id, name, skipped: result.skipped });
      await refresh();
    } catch {
      toast.error(t('import.failed', { name: file.name }));
    } finally {
      setImporting(null);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void importFile(file);
  };

  const remove = async (meta: ProjectMeta) => {
    await app.removeProject(meta.id);
    setDeleting(null);
    toast.success(t('delete.done', { name: meta.name }));
    await refresh();
    listHeading.current?.focus();
  };

  const rename = async (meta: ProjectMeta, name: string) => {
    const session = await app.openProject(meta.id);
    try {
      session.document.setSettings({ name });
      await session.flush();
    } finally {
      await session.close();
    }
    setRenaming(null);
    await refresh();
  };

  const count = projects?.length ?? 0;
  const language = i18n.language;

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main
        id="main"
        className="relative mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8"
        onDragEnter={(e) => {
          if (e.dataTransfer.types.includes('Files')) setDragging(true);
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 ref={listHeading} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
              {t('title')}
            </h1>
            <p className="text-sm text-muted-foreground">{drive ? t('storageNoteDrive') : t('storageNote')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={importing !== null}>
              <Upload aria-hidden />
              {t('import.button')}
            </Button>
            <Button onClick={() => setCreating(true)}>
              <FilePlus2 aria-hidden />
              {t('new.button')}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              data-testid="import-zip-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importFile(file);
              }}
            />
          </div>
        </div>

        {importing !== null ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            {t('import.inProgress', { name: importing })}
          </p>
        ) : null}
        {loadError ? (
          <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {t('common:errors.storageUnavailable')}
          </p>
        ) : null}

        {projects === null ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        ) : count === 0 ? (
          <EmptyState onNew={() => setCreating(true)} onImport={() => fileInput.current?.click()} />
        ) : (
          <section aria-label={t('list.label')} className="flex flex-col">
            <div className="grid grid-cols-[1fr_auto] items-center gap-4 border-b px-3 pb-2 text-xs font-medium text-muted-foreground sm:grid-cols-[1fr_11rem_6rem_2rem]">
              <span>{t('list.name')}</span>
              <span className="hidden sm:block">{t('list.lastEdited')}</span>
              <span className="hidden text-end sm:block">{t('list.size')}</span>
              <span className="text-end tabular-nums sm:hidden">{t('list.count', { count })}</span>
            </div>
            <ul className="flex flex-col">
              {projects.map((p) => (
                <li
                  key={p.id}
                  data-remote={drive && linked ? (linked.has(p.id) ? 'linked' : 'local') : undefined}
                  className="group relative grid grid-cols-[1fr_auto] items-center gap-4 border-b px-3 py-2.5 transition-colors hover:bg-muted/50 sm:grid-cols-[1fr_11rem_6rem_2rem]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                      <FolderOpen className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <Link
                        to={`/p/${p.id}`}
                        aria-label={t('list.open', { name: p.name })}
                        className="block truncate text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
                      >
                        {p.name}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground sm:hidden">
                        {t('list.editedAt', { when: formatRelativeTime(p.updatedAt, now(), language) })}
                      </span>
                      {drive && linked ? <WhereSaved inDrive={linked.has(p.id)} busy={linking === p.id} /> : null}
                    </div>
                  </div>
                  <span className="hidden truncate text-sm text-muted-foreground sm:block">
                    {formatRelativeTime(p.updatedAt, now(), language)}
                  </span>
                  <span className="hidden text-end text-sm text-muted-foreground tabular-nums sm:block">
                    {formatBytes(p.sizeBytes, language)}
                  </span>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="relative z-[1] justify-self-end"
                          aria-label={t('list.actions', { name: p.name })}
                        />
                      }
                    >
                      <MoreHorizontal aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-40">
                      {drive && linked && !linked.has(p.id) ? (
                        <DropdownMenuItem onClick={() => saveToDrive(p)} {...prepareSignIn(app.auth)} disabled={linking !== null}>
                          <CloudUpload aria-hidden />
                          {t('drive.saveToDrive')}
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem onClick={() => setRenaming(p)}>
                        <Pencil aria-hidden />
                        {t('rename.action')}
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={() => setDeleting(p)}>
                        <Trash2 aria-hidden />
                        {t('delete.action')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          </section>
        )}

        {drive ? <DriveSection now={now} /> : null}

        {dragging ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-primary/60 bg-background/90 text-sm font-medium"
          >
            <span className="flex items-center gap-2">
              <FileArchive className="size-4" aria-hidden />
              {t('import.dropActive')}
            </span>
          </div>
        ) : null}
      </main>

      <NewProjectDialog
        open={creating}
        onOpenChange={setCreating}
        onCreate={async (name) => {
          const id = await app.createProject(name);
          setCreating(false);
          void navigate(`/p/${id}`);
        }}
      />
      <RenameProjectDialog meta={renaming} onClose={() => setRenaming(null)} onRename={rename} />
      <AlertDialog open={deleting !== null} onOpenChange={(open) => (open ? null : setDeleting(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('delete.title', { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('delete.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => deleting && void remove(deleting)}>
              {t('delete.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ImportReportDialog report={report} onClose={() => setReport(null)} onOpen={(id) => void navigate(`/p/${id}`)} />
    </div>
  );
}

/** Where a project is saved, in words and with an icon (never by color alone). */
function WhereSaved({ inDrive, busy }: { inDrive: boolean; busy: boolean }) {
  const t = useT('projects');
  return (
    <span data-slot="where-saved" className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground [&>svg]:size-3 [&>svg]:shrink-0">
      {inDrive ? <Cloud aria-hidden /> : <HardDrive aria-hidden />}
      <span className="truncate">{busy ? t('drive.linkingShort') : inDrive ? t('drive.inDrive') : t('drive.localOnly')}</span>
    </span>
  );
}

function EmptyState({ onNew, onImport }: { onNew(): void; onImport(): void }) {
  const t = useT('projects');
  return (
    <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <FolderOpen className="size-5" aria-hidden />
      </span>
      <div className="flex max-w-sm flex-col gap-1">
        <h2 className="text-base font-medium">{t('empty.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('empty.body')}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={onImport}>
          <Upload aria-hidden />
          {t('import.button')}
        </Button>
        <Button onClick={onNew}>
          <FilePlus2 aria-hidden />
          {t('new.button')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('import.dropTarget')}</p>
    </div>
  );
}

function NameForm({
  label,
  initial,
  submit,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial: string;
  submit: string;
  onSubmit(name: string): Promise<void>;
  onCancel(): void;
}) {
  const t = useT('projects');
  const id = useId();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitForm = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('new.nameRequired'));
      return;
    }
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submitForm(e)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          value={name}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error ? (
          <p id={`${id}-error`} className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {submit}
        </Button>
      </DialogFooter>
    </form>
  );
}

function NewProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  onCreate(name: string): Promise<void>;
}) {
  const t = useT('projects');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t('common:actions.close')}>
        <DialogHeader>
          <DialogTitle>{t('new.title')}</DialogTitle>
          <DialogDescription>{t('storageNote')}</DialogDescription>
        </DialogHeader>
        {open ? (
          <NameForm
            label={t('new.nameLabel')}
            initial={t('new.defaultName')}
            submit={t('new.submit')}
            onSubmit={onCreate}
            onCancel={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RenameProjectDialog({
  meta,
  onClose,
  onRename,
}: {
  meta: ProjectMeta | null;
  onClose(): void;
  onRename(meta: ProjectMeta, name: string): Promise<void>;
}) {
  const t = useT('projects');
  return (
    <Dialog open={meta !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')}>
        <DialogHeader>
          <DialogTitle>{t('rename.title')}</DialogTitle>
        </DialogHeader>
        {meta ? (
          <NameForm
            label={t('rename.nameLabel')}
            initial={meta.name}
            submit={t('rename.submit')}
            onSubmit={(name) => onRename(meta, name)}
            onCancel={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ImportReportDialog({
  report,
  onClose,
  onOpen,
}: {
  report: ImportReport | null;
  onClose(): void;
  onOpen(id: string): void;
}) {
  const t = useT('projects');
  return (
    <Dialog open={report !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('import.report.title')}</DialogTitle>
          <DialogDescription>{t('import.report.imported', { name: report?.name ?? '' })}</DialogDescription>
        </DialogHeader>
        {report ? (
          <div className="flex flex-col gap-2 text-sm">
            <p>{t('import.report.skipped', { count: report.skipped.length })}</p>
            <ul className={cn('max-h-40 overflow-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs')}>
              {report.skipped.map((path) => (
                <li key={path} className="truncate">
                  {path}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">{t('import.report.skippedReason')}</p>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
          <Button onClick={() => report && onOpen(report.id)}>{t('import.report.open')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
