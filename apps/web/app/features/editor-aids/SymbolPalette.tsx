import { useT } from '@lib/i18n';
import { Button, Input, cn } from '@lib/ui';
import { Lock, Package, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { SYMBOLS } from './symbol-catalog';
import { SYMBOL_CATEGORIES, commandOf, searchSymbols, type SymbolCategory, type SymbolEntry } from './symbols';

/** Why nothing can be inserted: a viewer, a file linked to Zotero, no text file shown. */
export type SymbolPaletteBlock = 'viewer' | 'linked' | 'noFile';

type Sym = (typeof SYMBOLS)[number];

/**
 * The symbol palette (M4e): docked below the editor, so the text stays in view and the
 * cursor where it was. Categories, or a search by name (in the UI language) and by
 * LaTeX command. Each symbol shows its glyph, its command and, when it needs one, its
 * package; the line at the foot says the whole of the active symbol in words.
 *
 * Keyboard: the symbols are a listbox (one tab stop) whose arrow keys move in the grid
 * as it is drawn, Home and End go to the ends, Enter inserts. In the search field,
 * Down goes to the symbols and Enter inserts the first match. Escape closes. Each
 * symbol is named by its name and command (and package), never by the glyph alone.
 *
 * `onInsert` puts the text at the editor's cursor and gives the editor the focus back,
 * so typing goes on in the text. With `blocked` nothing is offered and the reason is
 * said in words.
 */
export function SymbolPalette({
  onInsert,
  onClose,
  blocked = null,
  initialQuery = '',
  initialCategory = 'greek',
  initialActive,
  autoFocus = true,
}: {
  onInsert(symbol: SymbolEntry): void;
  onClose(): void;
  blocked?: SymbolPaletteBlock | null;
  /** Stories: the palette as left after a search, a category, a move. */
  initialQuery?: string;
  initialCategory?: SymbolCategory;
  initialActive?: string;
  /** The search field takes the focus when the palette opens. */
  autoFocus?: boolean;
}) {
  const t = useT('editor');
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState<SymbolCategory>(initialCategory);
  const name = (s: Sym) => t(`editorAids.symbols.names.${s.id}`);
  const searching = query.trim() !== '';
  const shown: readonly Sym[] = useMemo(
    () => (searching ? searchSymbols(SYMBOLS, query, name) : SYMBOLS.filter((s) => s.category === category)),
    // `name` follows the language through `t`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searching, query, category, t],
  );
  const [activeId, setActiveId] = useState<string | undefined>(initialActive);
  const active = shown.find((s) => s.id === activeId) ?? shown[0];
  const base = useId();
  const optionId = (s: Sym) => `${base}-${s.id}`;
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const footId = useId();
  const titleId = useId();

  useEffect(() => {
    if (autoFocus && !blocked) search.current?.focus();
  }, [autoFocus, blocked]);

  useEffect(() => {
    if (active) list.current?.querySelector(`[id="${CSS.escape(optionId(active))}"]`)?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  const label = (s: Sym) =>
    'package' in s
      ? t('editorAids.symbols.itemNeeds', { name: name(s), command: commandOf(s), package: s.package })
      : t('editorAids.symbols.item', { name: name(s), command: commandOf(s) });

  /** How many symbols one row of the grid holds, as drawn. */
  const columns = (): number => {
    const items = list.current?.querySelectorAll<HTMLElement>('[role="option"]');
    if (!items || items.length === 0) return 1;
    const top = items[0]?.offsetTop ?? 0;
    let n = 0;
    for (const item of items) {
      if (item.offsetTop !== top) break;
      n++;
    }
    return Math.max(1, n);
  };

  const move = (to: number) => {
    if (shown.length === 0) return;
    const next = shown[Math.min(Math.max(to, 0), shown.length - 1)];
    if (next) setActiveId(next.id);
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = active ? shown.indexOf(active) : 0;
    const keys: Record<string, () => void> = {
      ArrowRight: () => move(at + 1),
      ArrowLeft: () => move(at - 1),
      ArrowDown: () => move(at + columns()),
      ArrowUp: () => (at - columns() < 0 ? search.current?.focus() : move(at - columns())),
      Home: () => move(0),
      End: () => move(shown.length - 1),
      Enter: () => active && onInsert(active),
      ' ': () => active && onInsert(active),
      Escape: onClose,
    };
    const run = keys[e.key];
    if (!run || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && shown.length > 0) {
      e.preventDefault();
      list.current?.focus();
    } else if (e.key === 'Enter' && active) {
      e.preventDefault();
      onInsert(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  const listName = searching ? t('editorAids.symbols.results') : t(`editorAids.symbols.categories.${category}`);

  return (
    <section
      aria-labelledby={titleId}
      data-slot="symbol-palette"
      data-blocked={blocked ?? undefined}
      className="flex h-60 shrink-0 flex-col border-t bg-background text-foreground"
    >
      <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1.5">
        <h2 id={titleId} className="shrink-0 text-sm font-medium">
          {t('editorAids.symbols.title')}
        </h2>
        {blocked ? null : (
          <Input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
            aria-label={t('editorAids.symbols.search')}
            placeholder={t('editorAids.symbols.searchPlaceholder')}
            className="h-7 max-w-80 min-w-0 flex-1 text-sm"
            data-slot="symbol-search"
          />
        )}
        <Button variant="ghost" size="icon-xs" className="ms-auto" aria-label={t('editorAids.symbols.close')} title={t('editorAids.symbols.close')} onClick={onClose}>
          <X aria-hidden />
        </Button>
      </div>
      {blocked ? (
        <p data-slot="symbol-palette-blocked" className="flex items-start gap-2 p-3 text-sm text-muted-foreground">
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t(`editorAids.symbols.readOnly.${blocked}`)}
        </p>
      ) : (
        <>
          {searching ? null : (
            <div role="group" aria-label={t('editorAids.symbols.categoriesLabel')} className="flex shrink-0 gap-1 overflow-x-auto px-2 pt-1.5">
              {SYMBOL_CATEGORIES.map((c) => (
                <Button
                  key={c}
                  size="xs"
                  variant={c === category ? 'secondary' : 'ghost'}
                  aria-pressed={c === category}
                  data-category={c}
                  onClick={() => {
                    setCategory(c);
                    setActiveId(undefined);
                  }}
                >
                  {t(`editorAids.symbols.categories.${c}`)}
                </Button>
              ))}
            </div>
          )}
          {/* Said politely as the search changes; empty while browsing a category. */}
          <p role="status" className={cn('shrink-0 px-2 pt-1 text-xs text-muted-foreground', !searching && 'sr-only')} data-slot="symbol-count">
            {searching ? (shown.length === 0 ? t('editorAids.symbols.none', { query: query.trim() }) : t('editorAids.symbols.found', { count: shown.length })) : ''}
          </p>
          {shown.length > 0 ? (
            <div
              ref={list}
              role="listbox"
              tabIndex={0}
              aria-label={listName}
              aria-activedescendant={active ? optionId(active) : undefined}
              aria-describedby={footId}
              onKeyDown={onListKey}
              data-slot="symbol-list"
              className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] content-start gap-1 overflow-y-auto p-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              {shown.map((s) => {
                const isActive = s === active;
                return (
                  <div
                    key={s.id}
                    id={optionId(s)}
                    role="option"
                    aria-selected={isActive}
                    data-symbol={s.id}
                    // Keep the focus where it is (the editor, the list or the search) until the insert gives it to the editor.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setActiveId(s.id);
                      onInsert(s);
                    }}
                    className={cn(
                      'relative flex h-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md border px-1 select-none',
                      isActive ? 'border-ring bg-accent text-accent-foreground' : 'border-transparent hover:bg-muted/50',
                    )}
                  >
                    {/* Named by its words (name, command, package), not by the glyph: the name is the hidden text. */}
                    <span className="sr-only">{label(s)}</span>
                    <span aria-hidden className="text-xl leading-none whitespace-nowrap">
                      {s.glyph}
                    </span>
                    <span aria-hidden className={cn('max-w-full truncate font-mono text-[11px]', isActive ? 'text-accent-foreground' : 'text-muted-foreground')}>
                      {commandOf(s)}
                    </span>
                    {/* A mark only: the package's name is in the item's name and in the line at the foot, where it cannot cover the glyph. */}
                    {'package' in s ? (
                      <Package aria-hidden data-slot="symbol-package-mark" className={cn('absolute top-1 right-1 size-3', isActive ? 'text-accent-foreground' : 'text-muted-foreground')} />
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="min-h-0 flex-1" />
          )}
          <div id={footId} data-slot="symbol-detail" className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t px-2 py-1 text-xs">
            {active ? (
              <>
                <span className="font-medium">
                  <span aria-hidden className="me-1.5">
                    {active.glyph}
                  </span>
                  {name(active)}
                </span>
                <code className="font-mono">{commandOf(active)}</code>
                {'package' in active ? (
                  <span data-slot="symbol-needs" className="font-medium">
                    {t('editorAids.symbols.needs', { usepackage: `\\usepackage{${active.package}}` })}
                  </span>
                ) : null}
              </>
            ) : null}
            <span className="ms-auto text-muted-foreground">{t('editorAids.symbols.keys')}</span>
          </div>
        </>
      )}
    </section>
  );
}
