import type { EditorMode } from '@lib/editor';
import { useT } from '@lib/i18n';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { Code, Eye } from 'lucide-react';
import { useId, useRef, type KeyboardEvent } from 'react';

const MODES: readonly EditorMode[] = ['source', 'visual'];

/**
 * "Code | Visual" (M4h), in the editor's tab bar: a radio group named "Editing mode", one tab
 * stop; the arrow keys move between the two and choose (as radio buttons do). The choice is this
 * device's (editor-aids/settings.ts) and applies to every open LaTeX editor at once.
 *
 * `unavailable`: the shown file is not LaTeX (a .bib, a text file). It stays in code; the group
 * says why in words (its description, and a tooltip), and the radios cannot be chosen.
 */
export function ModeSwitch({
  mode,
  onChange,
  unavailable = false,
}: {
  mode: EditorMode;
  onChange(mode: EditorMode): void;
  unavailable?: boolean;
}) {
  const t = useT('editor');
  const reason = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const shown: EditorMode = unavailable ? 'source' : mode;
  const label = (m: EditorMode) => (m === 'source' ? t('visualBar.mode.code') : t('visualBar.mode.visual'));
  const hint = (m: EditorMode) => (m === 'source' ? t('visualBar.mode.codeHint') : t('visualBar.mode.visualHint'));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (unavailable || e.altKey || e.ctrlKey || e.metaKey) return;
    const at = MODES.indexOf(shown);
    const keys: Record<string, number> = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: MODES.length - 1 };
    const to = keys[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const index = (to + MODES.length) % MODES.length;
    const next = MODES[index];
    if (!next) return;
    if (next !== shown) onChange(next);
    refs.current[index]?.focus();
  };

  const group = (
    <div
      role="radiogroup"
      aria-label={t('visualBar.mode.label')}
      aria-describedby={unavailable ? reason : undefined}
      aria-disabled={unavailable || undefined}
      data-slot="editor-mode"
      data-mode={shown}
      data-unavailable={unavailable || undefined}
      onKeyDown={onKeyDown}
      className={cn('mb-1 flex h-7 shrink-0 items-center self-end rounded-md border bg-background p-0.5 text-xs', unavailable && 'opacity-60')}
    >
      {MODES.map((m, i) => {
        const checked = m === shown;
        return (
          <button
            key={m}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-disabled={unavailable || undefined}
            tabIndex={checked ? 0 : -1}
            title={unavailable ? undefined : hint(m)}
            data-mode={m}
            onClick={() => {
              if (!unavailable && !checked) onChange(m);
            }}
            className={cn(
              'flex h-full items-center gap-1 rounded-sm px-2 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              checked ? 'bg-secondary text-secondary-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
              unavailable && 'cursor-not-allowed hover:text-muted-foreground',
            )}
          >
            {m === 'source' ? <Code className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
            {label(m)}
          </button>
        );
      })}
      {unavailable ? (
        <span id={reason} className="sr-only">
          {t('visualBar.mode.notLatex')}
        </span>
      ) : null}
    </div>
  );
  if (!unavailable) return group;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="mb-1 flex shrink-0 self-end" data-slot="editor-mode-why" />}>{group}</TooltipTrigger>
      <TooltipContent className="max-w-72">{t('visualBar.mode.notLatex')}</TooltipContent>
    </Tooltip>
  );
}
