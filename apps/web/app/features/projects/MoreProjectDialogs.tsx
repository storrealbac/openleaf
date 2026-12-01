// The dialogs of a project in the list: rename, copy, remove, and what an import reports. Loaded on demand (lazy/projects.tsx).
import { MAX_PROJECT_NAME_LENGTH } from '@core/application';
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
  cn,
} from '@lib/ui';
import { LoaderCircle } from 'lucide-react';
import { removalKinds, removalVerb } from './model';
import { NameForm, type FinalFocus } from './ProjectDialogs';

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
