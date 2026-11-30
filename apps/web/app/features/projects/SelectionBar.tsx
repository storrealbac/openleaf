import { MAX_TAGS_PER_PROJECT, type Organization } from '@core/domain';
import { useT } from '@lib/i18n';
import { Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@lib/ui';
import { Archive, ArchiveRestore, ChevronDown, Download, LogOut, Plus, RotateCcw, Tags, Trash2, X } from 'lucide-react';
import { atTagLimit, tagCoverage, wouldPassProjectLimit, type ListActions, type RemovalKinds, removalVerb } from './model';
import { TagSwatch } from './TagDialogs';

/**
 * The actions on the selected projects (as Overleaf's project tools): download,
 * archive or unarchive, trash or restore, tags, and in the trash list "delete",
 * "leave" or both. Says how many are selected; the screen announces the count.
 */
export function SelectionBar({
  count,
  keys,
  actions,
  organization,
  kinds,
  busy,
  onDownload,
  onArchive,
  onTrash,
  onTag,
  onNewTag,
  onRemove,
  onClear,
}: {
  count: number;
  keys: readonly string[];
  actions: ListActions;
  organization: Organization;
  kinds: RemovalKinds;
  busy: boolean;
  onDownload(): void;
  onArchive(on: boolean): void;
  onTrash(on: boolean): void;
  onTag(tagId: string, on: boolean): void;
  onNewTag(): void;
  onRemove(): void;
  onClear(): void;
}) {
  const t = useT('projects');
  const verb = removalVerb(kinds);
  return (
    <div role="group" aria-label={t('selection.label')} data-slot="selection-bar" className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/40 px-2 py-1.5">
      <span className="px-1 text-sm font-medium tabular-nums" data-slot="selection-count">
        {t('selection.count', { count })}
      </span>
      <span className="mx-1 h-5 w-px bg-border" aria-hidden />
      {actions.download ? (
        <Button size="sm" variant="ghost" onClick={onDownload} disabled={busy}>
          <Download aria-hidden />
          {t('actions.download')}
        </Button>
      ) : null}
      {actions.archive ? (
        <Button size="sm" variant="ghost" onClick={() => onArchive(true)} disabled={busy}>
          <Archive aria-hidden />
          {t('actions.archive')}
        </Button>
      ) : null}
      {actions.unarchive ? (
        <Button size="sm" variant="ghost" onClick={() => onArchive(false)} disabled={busy}>
          <ArchiveRestore aria-hidden />
          {t('actions.unarchive')}
        </Button>
      ) : null}
      {actions.trash ? (
        <Button size="sm" variant="ghost" onClick={() => onTrash(true)} disabled={busy}>
          <Trash2 aria-hidden />
          {t('actions.trash')}
        </Button>
      ) : null}
      {actions.restore ? (
        <Button size="sm" variant="ghost" onClick={() => onTrash(false)} disabled={busy}>
          <RotateCcw aria-hidden />
          {t('actions.restore')}
        </Button>
      ) : null}
      {actions.tags ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant="ghost" disabled={busy} data-slot="selection-tags" />}>
            <Tags aria-hidden />
            {t('selection.tags')}
            <ChevronDown aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64 max-w-[calc(100vw-2rem)]">
            {organization.tags.map((tag) => {
              const coverage = tagCoverage(organization, keys, tag.id);
              const full = coverage !== 'all' && wouldPassProjectLimit(organization, keys, tag.id);
              return (
                <DropdownMenuCheckboxItem key={tag.id} checked={coverage === 'all'} disabled={full} onCheckedChange={() => onTag(tag.id, coverage !== 'all')} data-tag={tag.id}>
                  <TagSwatch color={tag.color} />
                  <span className="min-w-0 truncate" title={tag.name}>
                    {tag.name}
                  </span>
                  {coverage === 'some' ? <span className="shrink-0 text-xs text-muted-foreground">{t('selection.tagSome')}</span> : null}
                  {full ? <span className="shrink-0 text-xs text-muted-foreground">{t('selection.tagFull', { max: MAX_TAGS_PER_PROJECT })}</span> : null}
                </DropdownMenuCheckboxItem>
              );
            })}
            {organization.tags.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onClick={onNewTag} disabled={atTagLimit(organization)}>
              <Plus aria-hidden />
              {atTagLimit(organization) ? t('tags.atLimitShort') : t('selection.newTag')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {actions.deleteOrLeave ? (
        <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={onRemove} disabled={busy}>
          {verb === 'leave' ? <LogOut aria-hidden /> : <Trash2 aria-hidden />}
          {verb === 'leave' ? t('actions.leave') : verb === 'delete' ? t('actions.delete') : t('actions.deleteOrLeave')}
        </Button>
      ) : null}
      <Button size="icon-sm" variant="ghost" className="ms-auto" onClick={onClear} aria-label={t('selection.clear')}>
        <X aria-hidden />
      </Button>
    </div>
  );
}
