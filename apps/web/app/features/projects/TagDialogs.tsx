import { MAX_TAG_NAME_LENGTH, TAG_COLORS, type Tag } from '@core/domain';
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
import { Check } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { colorName, tagNameProblem } from './model';
import type { FinalFocus } from './ProjectDialogs';

/** A tag's colour as a small swatch. Never the only sign of a tag: its name is always beside it. */
export function TagSwatch({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-full ring-1 ring-foreground/20', className)} style={{ backgroundColor: color }} />;
}

export type TagDialogState =
  | { kind: 'new'; applyTo: readonly string[] }
  | { kind: 'edit'; tag: Tag; focus: 'name' | 'color' };

/**
 * New tag, or rename and recolour one. A name is trimmed, 1 to 50 characters,
 * and unique without regard to case: a refused name says why. The colour is one
 * of TAG_COLORS, each a named radio button.
 */
export function TagDialog({
  state,
  tags,
  defaultColor,
  onClose,
  onSave,
  finalFocus,
}: {
  state: TagDialogState | null;
  tags: readonly Tag[];
  defaultColor: string;
  onClose(): void;
  onSave(state: TagDialogState, tag: { name: string; color: string }): Promise<void>;
  finalFocus: FinalFocus;
}) {
  const t = useT('projects');
  return (
    <Dialog open={state !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent closeLabel={t('common:actions.close')} finalFocus={finalFocus} data-slot="tag-dialog">
        {state ? <TagForm key={state.kind === 'edit' ? state.tag.id : 'new'} state={state} tags={tags} defaultColor={defaultColor} onClose={onClose} onSave={onSave} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function TagForm({
  state,
  tags,
  defaultColor,
  onClose,
  onSave,
}: {
  state: TagDialogState;
  tags: readonly Tag[];
  defaultColor: string;
  onClose(): void;
  onSave(state: TagDialogState, tag: { name: string; color: string }): Promise<void>;
}) {
  const t = useT('projects');
  const id = useId();
  const editing = state.kind === 'edit' ? state.tag : null;
  const [name, setName] = useState(editing?.name ?? '');
  const [color, setColor] = useState(editing?.color ?? defaultColor);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = tagNameProblem(name, tags, editing?.id ?? null);
    if (problem !== null) {
      setError(t(`tags.problems.${problem}`, { max: MAX_TAG_NAME_LENGTH, name: name.trim() }));
      return;
    }
    setBusy(true);
    try {
      await onSave(state, { name: name.trim(), color });
    } finally {
      setBusy(false);
    }
  };

  const focusColor = state.kind === 'edit' && state.focus === 'color';
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{editing ? t('tags.editTitle', { name: editing.name }) : t('tags.newTitle')}</DialogTitle>
        {state.kind === 'new' && state.applyTo.length > 0 ? <DialogDescription>{t('tags.newApplies', { count: state.applyTo.length })}</DialogDescription> : null}
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{t('tags.nameLabel')}</Label>
        <Input
          id={id}
          value={name}
          autoFocus={!focusColor}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
        />
        {error ? (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : (
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {t('tags.nameHint', { max: MAX_TAG_NAME_LENGTH })}
          </p>
        )}
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{t('tags.colorLabel')}</legend>
        <div className="flex flex-wrap gap-2">
          {TAG_COLORS.map((c) => {
            const checked = c === color;
            return (
              <label key={c} className="relative flex cursor-pointer" title={t(`tags.colors.${colorName(c)}` as 'tags.colors.grey')}>
                <input
                  type="radio"
                  name={`${id}-color`}
                  value={c}
                  checked={checked}
                  autoFocus={focusColor && checked}
                  onChange={() => setColor(c)}
                  aria-label={t(`tags.colors.${colorName(c)}` as 'tags.colors.grey')}
                  className="peer absolute inset-0 z-[1] size-full cursor-pointer appearance-none rounded-full opacity-0"
                />
                <span
                  aria-hidden
                  className="flex size-7 items-center justify-center rounded-full ring-1 ring-foreground/20 peer-focus-visible:ring-3 peer-focus-visible:ring-ring peer-checked:ring-2 peer-checked:ring-foreground"
                  style={{ backgroundColor: c }}
                >
                  {checked ? <Check className="size-4 text-neutral-950" /> : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {editing ? t('tags.save') : t('tags.create')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Deleting a tag asks first and says how many projects carry it (they are not deleted). */
export function DeleteTagDialog({
  tag,
  count,
  onClose,
  onConfirm,
  finalFocus,
}: {
  tag: Tag | null;
  count: number;
  onClose(): void;
  onConfirm(tag: Tag): void;
  finalFocus: FinalFocus;
}) {
  const t = useT('projects');
  return (
    <AlertDialog open={tag !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{t('tags.deleteTitle', { name: tag?.name ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{count === 0 ? t('tags.deleteBodyNone') : t('tags.deleteBody', { count })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => tag && onConfirm(tag)}>
            {t('tags.deleteConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
