import type { FormatCommand, FormatState } from '@lib/editor';
import { useT } from '@lib/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@lib/ui';
import {
  AtSign,
  Bold,
  ImagePlus,
  Indent,
  Italic,
  Link,
  List,
  ListOrdered,
  MoreHorizontal,
  Outdent,
  Quote,
  Radical,
  Sigma,
  Table,
  type LucideIcon,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import type { KeyBindingsChoice } from '../editor-aids/settings';
import { FOLD_ORDER, HEADING_LEVELS, TOOLBAR_GROUPS, commandOf, isInsertCommand, keyHintFor, visibleCount, type InsertCommand, type ToolbarCommand } from './commands';

const ICONS: Readonly<Record<ToolbarCommand, LucideIcon>> = {
  bold: Bold,
  italic: Italic,
  itemize: List,
  enumerate: ListOrdered,
  indent: Indent,
  outdent: Outdent,
  inlineMath: Radical,
  displayMath: Sigma,
  link: Link,
  cite: Quote,
  ref: AtSign,
  insertFigure: ImagePlus,
  insertTable: Table,
};

function pressedOf(c: ToolbarCommand, state: FormatState | null): boolean | undefined {
  switch (c) {
    case 'bold':
      return state?.bold ?? false;
    case 'italic':
      return state?.italic ?? false;
    case 'itemize':
    case 'enumerate':
      return state?.list === c;
    default:
      return undefined;
  }
}

export function FormatToolbar({
  state,
  onFormat,
  onInsert,
  onFocusText,
  keyBindings = 'default',
}: {
  state: FormatState | null;
  onFormat(command: FormatCommand): void;
  onInsert(command: InsertCommand): void;
  onFocusText(): void;
  keyBindings?: KeyBindingsChoice;
}) {
  const t = useT('editor');
  const bar = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(FOLD_ORDER.length);
  const [active, setActive] = useState('heading');
  const chosen = useRef(false);
  const inserting = useRef<InsertCommand | null>(null);

  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth === 0) return;
      setShown(visibleCount(el.clientWidth, heading.current?.offsetWidth ?? 0));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const folded = new Set(FOLD_ORDER.slice(0, FOLD_ORDER.length - shown));
  const foldedInOrder = TOOLBAR_GROUPS.flat().filter((c) => folded.has(c));
  const keys = ['heading', ...TOOLBAR_GROUPS.flat().filter((c) => !folded.has(c)), ...(foldedInOrder.length > 0 ? ['more'] : [])];
  const current = keys.includes(active) ? active : 'heading';
  const tab = (key: string) => (key === current ? 0 : -1);

  const name = (c: ToolbarCommand) => (isInsertCommand(c) ? t(c === 'insertFigure' ? 'visualInsert.figure.command' : 'visualInsert.table.command') : t(`visualBar.commands.${c}`));
  const tip = (c: ToolbarCommand) => {
    const hint = keyHintFor(c, keyBindings);
    if (!hint) return name(c);
    return `${name(c)} (${hint.insertOnly ? t('visualBar.keyInInsertMode', { key: hint.label }) : hint.label})`;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-toolbar-item]')];
    const at = items.findIndex((item) => item.contains(target));
    if (at < 0) return;
    const to: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 };
    const index = to[e.key];
    if (index === undefined) return;
    e.preventDefault();
    const next = items[(index + items.length) % items.length];
    if (!next) return;
    setActive(next.dataset['toolbarItem'] ?? 'heading');
    next.focus();
  };

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>('[data-toolbar-item]');
    if (item && e.currentTarget.contains(item)) setActive(item.dataset['toolbarItem'] ?? 'heading');
  };

  const run = (c: ToolbarCommand) => (isInsertCommand(c) ? onInsert(c) : onFormat(commandOf(c)));

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t('visualBar.toolbar')}
      aria-orientation="horizontal"
      data-slot="format-toolbar"
      data-folded={foldedInOrder.length}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      className="flex h-9 shrink-0 items-center gap-0.5 overflow-hidden border-b bg-background px-1"
    >
      <Select
        items={HEADING_LEVELS.map((l) => ({ value: l, label: t(`visualBar.heading.${l}`) }))}
        value={state?.heading ?? null}
        onValueChange={(value) => {
          const level = HEADING_LEVELS.find((l) => l === value);
          if (!level) return;
          chosen.current = true;
          onFormat({ kind: 'heading', level });
        }}
        onOpenChangeComplete={(open) => {
          if (open || !chosen.current) return;
          chosen.current = false;
          onFocusText();
        }}
      >
        <SelectTrigger
          ref={heading}
          size="sm"
          aria-label={t('visualBar.heading.label')}
          title={t('visualBar.heading.label')}
          data-toolbar-item="heading"
          data-slot="format-heading"
          tabIndex={tab('heading')}
          className="w-40 shrink-0 text-xs [&>span]:truncate"
        >
          <SelectValue placeholder={t('visualBar.heading.mixed')} />
        </SelectTrigger>
        <SelectContent finalFocus={() => !chosen.current}>
          {HEADING_LEVELS.map((l) => (
            <SelectItem key={l} value={l} data-level={l}>
              {t(`visualBar.heading.${l}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {TOOLBAR_GROUPS.map((group, g) => {
        const visible = group.filter((c) => !folded.has(c));
        if (visible.length === 0) return null;
        return (
          <div key={g} role="group" className="flex shrink-0 items-center gap-0.5">
            <span aria-hidden className="mx-1 h-5 w-px bg-border" />
            {visible.map((c) => {
              const Icon = ICONS[c];
              const pressed = pressedOf(c, state);
              const hint = keyHintFor(c, keyBindings);
              return (
                <Tooltip key={c}>
                  <TooltipTrigger
                    render={
                      <Button
                        variant={pressed ? 'secondary' : 'ghost'}
                        size="icon-sm"
                        aria-label={name(c)}
                        {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
                        {...(hint?.aria ? { 'aria-keyshortcuts': hint.aria } : {})}
                        data-toolbar-item={c}
                        data-command={c}
                        tabIndex={tab(c)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => run(c)}
                      />
                    }
                  >
                    <Icon aria-hidden />
                  </TooltipTrigger>
                  <TooltipContent>{tip(c)}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        );
      })}
      {foldedInOrder.length > 0 ? (
        <>
          <span aria-hidden className="mx-1 h-5 w-px bg-border" />
          <DropdownMenu
            onOpenChangeComplete={(open) => {
              if (open) return;
              const insert = inserting.current;
              inserting.current = null;
              if (insert) onInsert(insert);
              if (!chosen.current) return;
              chosen.current = false;
              onFocusText();
            }}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('visualBar.more')}
                        data-toolbar-item="more"
                        data-slot="format-more"
                        tabIndex={tab('more')}
                        className="shrink-0"
                      />
                    }
                  />
                }
              >
                <MoreHorizontal aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t('visualBar.more')}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-56" finalFocus={() => !chosen.current}>
              {foldedInOrder.map((c) => {
                const Icon = ICONS[c];
                const pressed = pressedOf(c, state);
                const hint = keyHintFor(c, keyBindings);
                const content = (
                  <>
                    <Icon aria-hidden />
                    {name(c)}
                    {hint ? <kbd className={cn('ms-auto text-xs text-muted-foreground', hint.insertOnly && 'italic')}>{hint.label}</kbd> : null}
                  </>
                );
                const choose = () => {
                  if (isInsertCommand(c)) {
                    inserting.current = c;
                    return;
                  }
                  chosen.current = true;
                  run(c);
                };
                return pressed === undefined ? (
                  <DropdownMenuItem key={c} data-command={c} onClick={choose}>
                    {content}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuCheckboxItem key={c} data-command={c} checked={pressed} closeOnClick onCheckedChange={choose}>
                    {content}
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}
    </div>
  );
}
