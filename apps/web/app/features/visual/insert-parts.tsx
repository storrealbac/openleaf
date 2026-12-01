import type { DocEntry, ProjectSession } from '@core/application';
import { MAX_LABEL_KEY_LENGTH } from '@core/domain';
import { useT } from '@lib/i18n';
import { Input, Label } from '@lib/ui';
import { Info } from 'lucide-react';
import { useMemo, type Ref } from 'react';
import { labelProblem, loadedPackages, captionProblem, type CaptionProblem, type LabelProblem, type NeededPackage } from './insert-latex';

/*
 * What the two insert dialogs share: the caption and label fields with their
 * errors, the line that says a package is missing, and the project's labels and packages.
 */

/** The project's labels (from its index), each with the first file that defines it. */
export function projectLabels(session: ProjectSession): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const l of session.index.labels()) if (!out.has(l.key)) out.set(l.key, l.path);
  return out;
}

/** The packages the project's LaTeX files load (.tex, .sty, .cls), read once per change of the file list. */
export function useLoadedPackages(session: ProjectSession, files: ReadonlyMap<string, DocEntry>): ReadonlySet<string> {
  return useMemo(() => {
    const texts: string[] = [];
    for (const [path, entry] of files) {
      if (entry.kind !== 'text' || !/\.(tex|ltx|sty|cls)$/i.test(path)) continue;
      try {
        texts.push(session.document.readText(path));
      } catch {
        // A file removed meanwhile: nothing to read.
      }
    }
    return loadedPackages(texts);
  }, [session, files]);
}

/** The label's problem, with the file that has it already for a duplicate. */
export function checkLabel(label: string, labels: ReadonlyMap<string, string>): { problem: LabelProblem; path?: string } | null {
  const problem = labelProblem(label, new Set(labels.keys()));
  if (!problem) return null;
  return problem === 'duplicate' ? { problem, path: labels.get(label.trim()) ?? '' } : { problem };
}

export const checkCaption = (caption: string): CaptionProblem | null => captionProblem(caption);

/** An error said in words next to its field (aria-describedby points here). */
export function FieldError({ id, children }: { id: string; children: string | null }) {
  if (children === null) return null;
  return (
    <p id={id} data-slot="insert-field-error" className="text-sm text-destructive">
      {children}
    </p>
  );
}

/** Said while the file cannot be edited: the dialog stays, with what was typed, and inserts nothing. */
export function InsertBlocked({ blocked }: { blocked: boolean }) {
  const t = useT('editor');
  if (!blocked) return null;
  return (
    <p role="alert" data-slot="insert-blocked" className="text-sm text-destructive">
      {t('visualInsert.errors.blocked')}
    </p>
  );
}

/** "Needs \usepackage{…} in the preamble.": a note, not an error; nothing is changed in the preamble. */
export function NeedsPackage({ name }: { name: NeededPackage }) {
  const t = useT('editor');
  return (
    <p role="note" data-slot="insert-needs" data-package={name} className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm text-muted-foreground">
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{name === 'graphicx' ? t('visualInsert.needsGraphicx') : t('visualInsert.needsBooktabs')}</span>
    </p>
  );
}

export function useCaptionError(): (problem: CaptionProblem | null) => string | null {
  const t = useT('editor');
  return (problem) => (problem === null ? null : t(`visualInsert.errors.caption.${problem}`));
}

export function useLabelError(): (checked: { problem: LabelProblem; path?: string } | null, label: string) => string | null {
  const t = useT('editor');
  return (checked, label) => {
    if (checked === null) return null;
    if (checked.problem === 'duplicate') return t('visualInsert.errors.label.duplicate', { label: label.trim(), path: checked.path ?? '' });
    return t(`visualInsert.errors.label.${checked.problem}`, { max: MAX_LABEL_KEY_LENGTH });
  };
}

/** The caption and label fields, each with its hint and its error. */
export function CaptionAndLabel({
  id,
  caption,
  onCaptionChange,
  captionError,
  label,
  onLabelChange,
  labelError,
  labelPlaceholder,
  captionRef,
  labelRef,
}: {
  id: string;
  caption: string;
  onCaptionChange(value: string): void;
  captionError: string | null;
  label: string;
  onLabelChange(value: string): void;
  labelError: string | null;
  labelPlaceholder: string;
  captionRef?: Ref<HTMLInputElement>;
  labelRef?: Ref<HTMLInputElement>;
}) {
  const t = useT('editor');
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        <Label htmlFor={`${id}-caption`}>{t('visualInsert.caption')}</Label>
        <Input
          ref={captionRef}
          id={`${id}-caption`}
          data-slot="insert-caption"
          value={caption}
          onChange={(e) => onCaptionChange(e.target.value)}
          autoComplete="off"
          aria-invalid={captionError !== null}
          aria-describedby={captionError ? `${id}-caption-error ${id}-caption-hint` : `${id}-caption-hint`}
        />
        <p id={`${id}-caption-hint`} className="text-xs text-muted-foreground">
          {t('visualInsert.captionHint')}
        </p>
        <FieldError id={`${id}-caption-error`}>{captionError}</FieldError>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <Label htmlFor={`${id}-label`}>{t('visualInsert.label')}</Label>
        <Input
          ref={labelRef}
          id={`${id}-label`}
          data-slot="insert-label"
          value={label}
          placeholder={labelPlaceholder}
          onChange={(e) => onLabelChange(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          className="font-mono"
          aria-invalid={labelError !== null}
          aria-describedby={labelError ? `${id}-label-error ${id}-label-hint` : `${id}-label-hint`}
        />
        <p id={`${id}-label-hint`} className="text-xs text-muted-foreground">
          {t('visualInsert.labelHint')}
        </p>
        <FieldError id={`${id}-label-error`}>{labelError}</FieldError>
      </div>
    </>
  );
}
