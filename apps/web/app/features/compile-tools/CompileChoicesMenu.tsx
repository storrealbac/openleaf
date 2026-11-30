import type { CompileChoices } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger, cn } from '@lib/ui';
import { ChevronDown } from 'lucide-react';
import { useId } from 'react';

export const DEFAULT_CHOICES: CompileChoices = { stopOnFirstError: false, draft: false };

export const isDefault = (c: CompileChoices): boolean => !c.stopOnFirstError && !c.draft;

/**
 * The compile choices, beside Recompile: a menu of two switches, kept on this
 * device for this project (a viewer may change their own). While either is not
 * the default the trigger carries a dot and says "changed" in its name; the PDF
 * pane says which one in words.
 */
export function CompileChoicesMenu({
  choices,
  onChange,
  defaultOpen,
}: {
  choices: CompileChoices;
  onChange(patch: Partial<CompileChoices>): void;
  /** Stories: the menu open from the start. */
  defaultOpen?: boolean;
}) {
  const t = useT('editor');
  const changed = !isDefault(choices);
  const name = changed ? t('compileTools.choices.triggerChanged') : t('compileTools.choices.trigger');
  const stopHint = useId();
  const draftHint = useId();
  return (
    <DropdownMenu {...(defaultOpen ? { defaultOpen: true } : {})}>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-sm"
            variant={changed ? 'secondary' : 'ghost'}
            aria-label={name}
            title={name}
            data-slot="compile-choices"
            data-draft={choices.draft || undefined}
            data-stop-on-first-error={choices.stopOnFirstError || undefined}
            className="relative"
          />
        }
      >
        <ChevronDown aria-hidden />
        {changed ? <span aria-hidden className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary ring-1 ring-background" /> : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('compileTools.choices.thisDevice')}</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            checked={choices.stopOnFirstError}
            onCheckedChange={(on: boolean) => onChange({ stopOnFirstError: on })}
            aria-label={t('compileTools.choices.stopOnFirstError')}
            aria-describedby={stopHint}
            className="items-start"
          >
            <ChoiceText label={t('compileTools.choices.stopOnFirstError')} hint={t('compileTools.choices.stopOnFirstErrorHint')} hintId={stopHint} />
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={choices.draft}
            onCheckedChange={(on: boolean) => onChange({ draft: on })}
            aria-label={t('compileTools.choices.draft')}
            aria-describedby={draftHint}
            className="items-start"
          >
            <ChoiceText label={t('compileTools.choices.draft')} hint={t('compileTools.choices.draftHint')} hintId={draftHint} />
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ChoiceText({ label, hint, hintId }: { label: string; hint: string; hintId: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span>{label}</span>
      <span id={hintId} className={cn('text-xs text-muted-foreground')}>
        {hint}
      </span>
    </span>
  );
}
