import { MAX_PROJECT_NAME_LENGTH, projectNameProblem } from '@core/application';
import { useT } from '@lib/i18n';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from '@lib/ui';
import { LayoutTemplate, LoaderCircle } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';

/** Where focus goes when a dialog closes (base-ui's finalFocus). */
export type FinalFocus = () => HTMLElement | null;

/**
 * A project name field with its submit. A name that cannot be one is refused
 * here with the reason; `onSubmit` returns an error message to show, or null.
 */
export function NameForm({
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
