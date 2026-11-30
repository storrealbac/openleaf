import { MAX_PROJECT_NAME_LENGTH, projectNameProblem } from '@core/application';
import type { ListedProject } from '@core/domain';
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
  cn,
} from '@lib/ui';
import { LayoutTemplate, LoaderCircle } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { removalKinds, removalVerb } from './model';

/** Where focus goes when a dialog closes (base-ui's finalFocus). */
export type FinalFocus = () => HTMLElement | null;

/**
 * A project name field with its submit. A name that cannot be one is refused
 * here with the reason; `onSubmit` returns an error message to show, or null.
 */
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
  onSubmit(name: string): Promise<string | null>;
  onCancel(): void;
}) {
  const t = useT('projects');
  const id = useId();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitForm = async (e: FormEvent) => {
    e.preventDefault();
    if (projectNameProblem(name) !== null) {
      setError(name.trim() === '' ? t('new.nameRequired') : t('names.invalid', { max: MAX_PROJECT_NAME_LENGTH }));
      return;
    }
    setBusy(true);
    try {
      const problem = await onSubmit(name.trim());
      if (problem !== null) setError(problem);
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
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
          {submit}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** "New project": a blank project by name, or the templates gallery instead. */
export function NewProjectDialog({
  open,
  onClose,
  onCreate,
  onTemplate,
  finalFocus,
  driveOn,
}: {
  open: boolean;
  onClose(): void;
  onCreate(name: string): Promise<string | null>;
  onTemplate(): void;
  finalFocus: FinalFocus;
  /** Google Drive is set up in this build: a project can be saved there too, and the note says so. */
  driveOn: boolean;
}) {
  const t = useT('projects');
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{t('new.title')}</DialogTitle>
          <DialogDescription>{driveOn ? t('storageNoteDrive') : t('storageNote')}</DialogDescription>
        </DialogHeader>
        <Button variant="outline" className="justify-start" onClick={onTemplate} data-slot="from-template">
          <LayoutTemplate aria-hidden />
          {t('new.fromTemplate')}
        </Button>
        {open ? <NameForm label={t('new.nameLabel')} initial={t('new.defaultName')} submit={t('new.submit')} onSubmit={onCreate} onCancel={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

export function RenameProjectDialog({
  project,
  onClose,
  onRename,
  finalFocus,
}: {
  project: ListedProject | null;
  onClose(): void;
  onRename(project: ListedProject, name: string): Promise<string | null>;
  finalFocus: FinalFocus;
}) {
  const t = useT('projects');
  return (
    <Dialog open={project !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{t('rename.title')}</DialogTitle>
          {project && project.remoteId !== null ? <DialogDescription>{t('rename.inDrive')}</DialogDescription> : null}
        </DialogHeader>
        {project ? (
          <NameForm label={t('rename.nameLabel')} initial={project.name} submit={t('rename.submit')} onSubmit={(name) => onRename(project, name)} onCancel={onClose} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function CopyProjectDialog({
  project,
  onClose,
  onCopy,
  finalFocus,
}: {
  project: ListedProject | null;
  onClose(): void;
  onCopy(project: ListedProject, name: string): Promise<string | null>;
  finalFocus: FinalFocus;
}) {
  const t = useT('projects');
  return (
    <Dialog open={project !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{t('copy.title')}</DialogTitle>
          <DialogDescription>{t('copy.body')}</DialogDescription>
        </DialogHeader>
        {project ? (
          <NameForm label={t('copy.nameLabel')} initial={t('copy.defaultName', { name: [...project.name].slice(0, MAX_PROJECT_NAME_LENGTH - 20).join('') })} submit={t('copy.submit')} onSubmit={(name) => onCopy(project, name)} onCancel={onClose} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Delete" or "Leave" from the trash list, for one project or a selection. Says
 * what happens to each kind: a Drive file of this account goes to Drive's trash;
 * a project only in this browser is removed for good; someone else's leaves this
 * list and this browser, and nothing changes for its owner.
 */
export function RemoveDialog({
  projects,
  busy,
  onClose,
  onConfirm,
  finalFocus,
}: {
  projects: readonly ListedProject[] | null;
  busy: boolean;
  onClose(): void;
  onConfirm(): void;
  finalFocus: FinalFocus;
}) {
  const t = useT('projects');
  const list = projects ?? [];
  const kinds = removalKinds(list);
  const verb = removalVerb(kinds);
  const one = list.length === 1 ? list[0] : undefined;
  const title = one
    ? verb === 'leave'
      ? t('remove.leaveTitle', { name: one.name })
      : t('remove.deleteTitle', { name: one.name })
    : verb === 'leave'
      ? t('remove.leaveManyTitle', { count: list.length })
      : verb === 'delete'
        ? t('remove.deleteManyTitle', { count: list.length })
        : t('remove.mixedTitle', { count: list.length });
  const confirm = verb === 'leave' ? t('remove.leaveConfirm') : verb === 'delete' ? t('remove.deleteConfirm') : t('remove.mixedConfirm');
  return (
    <AlertDialog open={projects !== null} onOpenChange={(o) => (o || busy ? null : onClose())}>
      <AlertDialogContent finalFocus={finalFocus} className="data-[size=default]:sm:max-w-md" data-slot="remove-dialog" data-verb={verb}>
        <AlertDialogHeader>
          <AlertDialogTitle className={cn(one && 'break-words')}>{title}</AlertDialogTitle>
          <AlertDialogDescription render={<div />} className="flex flex-col gap-2 text-start">
            {kinds.deleteDrive > 0 ? <p data-kind="delete-drive">{one ? t('remove.driveOne') : t('remove.drive', { count: kinds.deleteDrive })}</p> : null}
            {kinds.deleteLocal > 0 ? <p data-kind="delete-local">{one ? t('remove.localOne') : t('remove.local', { count: kinds.deleteLocal })}</p> : null}
            {kinds.leave > 0 ? <p data-kind="leave">{one ? t('remove.leaveOne') : t('remove.leave', { count: kinds.leave })}</p> : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!one && list.length > 0 ? (
          <ul aria-label={t('remove.listLabel')} className="max-h-32 overflow-auto rounded-md border bg-muted/40 px-3 py-2 text-xs">
            {list.map((p) => (
              <li key={p.key} className="truncate" title={p.name}>
                {p.name}
              </li>
            ))}
          </ul>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('common:actions.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface ImportReport {
  id: string;
  name: string;
  skipped: readonly string[];
}

export function ImportReportDialog({ report, onClose, onOpen }: { report: ImportReport | null; onClose(): void; onOpen(id: string): void }) {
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
            <ul className="max-h-40 overflow-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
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
