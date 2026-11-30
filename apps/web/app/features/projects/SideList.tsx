import { MAX_TAGS, type ListFilter, type Tag } from '@core/domain';
import { useT } from '@lib/i18n';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, cn } from '@lib/ui';
import { Archive, FolderOpen, MoreHorizontal, Palette, Pencil, Plus, Tag as TagIcon, Tags, Trash2, User, Users } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { LISTS, sameFilter, type ListName } from './model';
import { TagSwatch } from './TagDialogs';

export interface ListCounts {
  all: number;
  owned: number;
  shared: number;
  archived: number;
  trashed: number;
  byTag: Readonly<Record<string, number>>;
  untagged: number;
}

const ICONS: Record<ListName, typeof FolderOpen> = { all: FolderOpen, owned: User, shared: Users, archived: Archive, trashed: Trash2 };

/**
 * The side list: the five lists with their counts, then the tags (each with its
 * count and a menu to rename, recolour or delete it), "New tag", and the projects
 * with no tag. The current one is marked with aria-current, not by colour alone.
 */
export function SideList({
  filter,
  counts,
  tags,
  onFilter,
  onNewTag,
  onEditTag,
  onDeleteTag,
}: {
  filter: ListFilter;
  counts: ListCounts | null;
  tags: readonly Tag[];
  onFilter(filter: ListFilter): void;
  onNewTag(): void;
  onEditTag(tag: Tag, focus: 'name' | 'color'): void;
  onDeleteTag(tag: Tag): void;
}) {
  const t = useT('projects');
  const tagsHeading = useId();
  const limitNote = useId();
  const atLimit = tags.length >= MAX_TAGS;
  return (
    <nav aria-label={t('lists.label')} data-slot="side-list" className="flex min-w-0 flex-col gap-5 text-sm">
      <ul className="flex flex-col gap-0.5">
        {LISTS.map((list) => {
          const Icon = ICONS[list];
          return (
            <li key={list}>
              <Entry current={sameFilter(filter, { list })} count={counts?.[list] ?? null} onClick={() => onFilter({ list })} data={{ 'data-list': list }}>
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{t(`lists.${list}`)}</span>
              </Entry>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 px-2">
          <h2 id={tagsHeading} className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <Tags className="size-3.5" aria-hidden />
            {t('tags.title')}
          </h2>
        </div>
        {tags.length > 0 ? (
          <ul aria-labelledby={tagsHeading} className="flex flex-col gap-0.5">
            {tags.map((tag) => (
              <li key={tag.id} className="group/tag relative flex items-center">
                <Entry current={sameFilter(filter, { tag: tag.id })} count={counts?.byTag[tag.id] ?? null} onClick={() => onFilter({ tag: tag.id })} data={{ 'data-tag': tag.id }} withMenu>
                  <TagSwatch color={tag.color} />
                  <span className="truncate" title={tag.name}>
                    {tag.name}
                  </span>
                </Entry>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="absolute end-1 opacity-70 group-hover/tag:opacity-100 focus-visible:opacity-100"
                        aria-label={t('tags.options', { name: tag.name })}
                        data-tag-options={tag.id}
                      />
                    }
                  >
                    <MoreHorizontal aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-44">
                    <DropdownMenuItem onClick={() => onEditTag(tag, 'name')}>
                      <Pencil aria-hidden />
                      {t('tags.rename')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => onEditTag(tag, 'color')}>
                      <Palette aria-hidden />
                      {t('tags.recolor')}
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => onDeleteTag(tag)}>
                      <Trash2 aria-hidden />
                      {t('tags.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
            <li>
              <Entry current={sameFilter(filter, { tag: null })} count={counts?.untagged ?? null} onClick={() => onFilter({ tag: null })} data={{ 'data-tag': '' }}>
                <TagIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{t('tags.none')}</span>
              </Entry>
            </li>
          </ul>
        ) : (
          <p className="px-2 text-xs text-muted-foreground">{t('tags.empty')}</p>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="justify-start"
          data-new-tag=""
          onClick={onNewTag}
          disabled={atLimit}
          aria-describedby={atLimit ? limitNote : undefined}
        >
          <Plus aria-hidden />
          {t('tags.new')}
        </Button>
        {atLimit ? (
          <p id={limitNote} className="px-2 text-xs text-muted-foreground">
            {t('tags.atLimit', { max: MAX_TAGS })}
          </p>
        ) : null}
      </div>
    </nav>
  );
}

function Entry({
  current,
  count,
  onClick,
  children,
  data,
  withMenu = false,
}: {
  current: boolean;
  count: number | null;
  onClick(): void;
  children: ReactNode;
  data: Record<string, string>;
  withMenu?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? 'true' : undefined}
      {...data}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50',
        current && 'bg-muted font-semibold text-foreground',
        withMenu && 'pe-9',
      )}
    >
      {children}
      {count !== null ? <span className={cn('ms-auto shrink-0 text-xs tabular-nums', current ? 'text-foreground' : 'text-muted-foreground')}>{count}</span> : null}
    </button>
  );
}
