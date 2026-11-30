import type { ListSort, ListedProject, Organization } from '@core/domain';
import { formatRelativeTime, useT } from '@lib/i18n';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, cn } from '@lib/ui';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Cloud,
  CloudUpload,
  Copy,
  Download,
  Eye,
  HardDrive,
  LoaderCircle,
  LogOut,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ariaSort, isMine, tagsOf, whereSaved, type ListName } from './model';
import { TagSwatch } from './TagDialogs';

export interface RowHandlers {
  openRemote(p: ListedProject): void;
  rename(p: ListedProject): void;
  copy(p: ListedProject): void;
  download(p: ListedProject): void;
  saveToDrive(p: ListedProject): void;
  archive(p: ListedProject, on: boolean): void;
  trash(p: ListedProject, on: boolean): void;
  remove(p: ListedProject): void;
}

/** A native checkbox in the app's look; `indeterminate` is set on the element (aria-checked "mixed"). */
function Checkbox({ label, checked, indeterminate = false, disabled = false, onChange }: { label: string; checked: boolean; indeterminate?: boolean; disabled?: boolean; onChange(on: boolean): void }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.currentTarget.checked)}
      className="block size-4 cursor-pointer rounded accent-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default"
    />
  );
}

function SortHeader({ sort, by, onSort, className, children }: { sort: ListSort; by: ListSort['by']; onSort(by: ListSort['by']): void; className?: string; children: ReactNode }) {
  const state = ariaSort(sort, by);
  const Icon = state === 'ascending' ? ArrowUp : state === 'descending' ? ArrowDown : ArrowUpDown;
  return (
    <th scope="col" aria-sort={state} className={cn('px-2 py-2 text-start font-medium', className)}>
      <button
        type="button"
        onClick={() => onSort(by)}
        data-sort={by}
        className={cn(
          'inline-flex max-w-full items-center gap-1 rounded-md px-1 py-0.5 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
          state !== 'none' && 'text-foreground',
        )}
      >
        <span className="truncate">{children}</span>
        <Icon className={cn('size-3.5 shrink-0', state === 'none' && 'opacity-40')} aria-hidden />
      </button>
    </th>
  );
}

/**
 * The project table: a real table with column headers, sortable by name, owner
 * and last change (aria-sort says which and how); each row's checkbox and menu
 * are named by its project. Names are other people's text: plain, cut with an
 * ellipsis, the full name in the link's name and on hover.
 */
export function ProjectTable({
  rows,
  headingId,
  list,
  organization,
  selected,
  allShown,
  onToggle,
  onToggleAll,
  sort,
  onSort,
  now,
  language,
  driveOn,
  opening,
  linking,
  handlers,
  saveToDriveProps,
}: {
  rows: readonly ListedProject[];
  headingId: string;
  list: ListName;
  organization: Organization;
  selected: ReadonlySet<string>;
  allShown: 'all' | 'some' | 'none';
  onToggle(key: string, on: boolean): void;
  onToggleAll(on: boolean): void;
  sort: ListSort;
  onSort(by: ListSort['by']): void;
  now: number;
  language: string;
  driveOn: boolean;
  opening: string | null;
  linking: string | null;
  handlers: RowHandlers;
  saveToDriveProps: { onPointerEnter(): void; onFocus(): void };
}) {
  const t = useT('projects');
  return (
    <table aria-labelledby={headingId} data-slot="project-table" className="w-full table-fixed border-collapse text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr className="border-b">
          <th scope="col" className="w-10 px-2 py-2 text-start font-medium">
            <Checkbox label={t('table.selectAll')} checked={allShown === 'all'} indeterminate={allShown === 'some'} onChange={onToggleAll} disabled={rows.length === 0} />
          </th>
          <SortHeader sort={sort} by="name" onSort={onSort}>
            {t('table.name')}
          </SortHeader>
          <SortHeader sort={sort} by="owner" onSort={onSort} className="hidden w-40 sm:table-cell">
            {t('table.owner')}
          </SortHeader>
          <SortHeader sort={sort} by="updated" onSort={onSort} className="hidden w-36 sm:table-cell">
            {t('table.updated')}
          </SortHeader>
          <th scope="col" className="w-12 px-2 py-2 text-end font-medium">
            <span className="sr-only">{t('table.actions')}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => {
          const where = whereSaved(p);
          const tags = tagsOf(organization, p.key);
          const owner = ownerText(t, p);
          const when = formatRelativeTime(p.updatedAt, now, language);
          const checked = selected.has(p.key);
          return (
            <tr
              key={p.key}
              data-slot="project-row"
              data-key={p.key}
              data-remote={driveOn ? where : undefined}
              data-selected={checked || undefined}
              className={cn('border-b transition-colors hover:bg-muted/50', checked && 'bg-muted/40')}
            >
              <td className="px-2 py-2 align-middle">
                <Checkbox label={t('table.select', { name: p.name })} checked={checked} onChange={(on) => onToggle(p.key, on)} />
              </td>
              <th scope="row" className="min-w-0 px-2 py-2 text-start align-middle font-normal">
                <div className="flex min-w-0 flex-col gap-0.5">
                  {p.localId !== null ? (
                    <Link
                      to={`/p/${p.localId}`}
                      aria-label={t('list.open', { name: p.name })}
                      title={p.name}
                      className="block min-w-0 truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {p.name}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handlers.openRemote(p)}
                      disabled={opening !== null}
                      aria-label={t('drive.open', { name: p.name })}
                      title={p.name}
                      className="flex min-w-0 items-center gap-1.5 rounded-sm text-start font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-70"
                    >
                      <span className="truncate">{p.name}</span>
                      {opening === p.remoteId ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden /> : null}
                    </button>
                  )}
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {driveOn ? <WhereSaved where={where} busy={linking !== null && linking === p.localId} /> : null}
                    {!p.canEdit ? (
                      <span className="flex items-center gap-1">
                        <Eye className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{t('table.viewOnly')}</span>
                      </span>
                    ) : null}
                    {tags.length > 0 ? <TagChips names={tags.map((g) => ({ id: g.id, name: g.name, color: g.color }))} /> : null}
                    <span className="truncate sm:hidden">{`${owner} · ${when}`}</span>
                  </div>
                </div>
              </th>
              <td className="hidden truncate px-2 py-2 align-middle text-muted-foreground sm:table-cell" title={p.owner && !p.owner.me && p.owner.name ? p.owner.name : undefined}>
                {owner}
              </td>
              <td className="hidden truncate px-2 py-2 align-middle text-muted-foreground sm:table-cell">
                <time dateTime={new Date(p.updatedAt).toISOString()}>{when}</time>
              </td>
              <td className="px-2 py-2 text-end align-middle">
                <RowMenu p={p} list={list} driveOn={driveOn} linking={linking} handlers={handlers} saveToDriveProps={saveToDriveProps} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ownerText(t: ReturnType<typeof useT<'projects'>>, p: ListedProject): string {
  if (isMine(p)) return t('owner.you');
  return p.owner?.name ? p.owner.name : t('owner.unknown');
}

const MAX_CHIPS = 3;

function TagChips({ names }: { names: readonly { id: string; name: string; color: string }[] }) {
  const t = useT('projects');
  const shown = names.slice(0, MAX_CHIPS);
  const more = names.length - shown.length;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1" data-slot="row-tags">
      <span className="sr-only">{t('table.tags')}</span>
      {shown.map((g) => (
        <span key={g.id} title={g.name} className="inline-flex max-w-32 items-center gap-1 rounded-full border px-1.5 py-px text-[0.7rem] text-foreground">
          <TagSwatch color={g.color} className="size-2" />
          <span className="truncate">{g.name}</span>
        </span>
      ))}
      {more > 0 ? (
        <span className="text-[0.7rem]" title={names.slice(MAX_CHIPS).map((g) => g.name).join(', ')}>
          {t('table.moreTags', { count: more })}
        </span>
      ) : null}
    </span>
  );
}

/** Where a project is saved, in words and with an icon (never by colour alone). */
function WhereSaved({ where, busy }: { where: 'local' | 'linked' | 'remote'; busy: boolean }) {
  const t = useT('projects');
  return (
    <span data-slot="where-saved" className="flex min-w-0 items-center gap-1 [&>svg]:size-3 [&>svg]:shrink-0">
      {where === 'local' ? <HardDrive aria-hidden /> : <Cloud aria-hidden />}
      <span className="truncate">{busy ? t('drive.linkingShort') : where === 'local' ? t('drive.localOnly') : where === 'linked' ? t('drive.inDrive') : t('drive.notHere')}</span>
    </span>
  );
}

function RowMenu({
  p,
  list,
  driveOn,
  linking,
  handlers,
  saveToDriveProps,
}: {
  p: ListedProject;
  list: ListName;
  driveOn: boolean;
  linking: string | null;
  handlers: RowHandlers;
  saveToDriveProps: { onPointerEnter(): void; onFocus(): void };
}) {
  const t = useT('projects');
  const trashed = list === 'trashed';
  const archived = list === 'archived';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t('list.actions', { name: p.name })} data-row-actions={p.key} />}>
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {trashed ? (
          <>
            <DropdownMenuItem onClick={() => handlers.trash(p, false)}>
              <RotateCcw aria-hidden />
              {t('actions.restore')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => handlers.download(p)}>
              <Download aria-hidden />
              {t('actions.downloadZip')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => handlers.remove(p)}>
              {isMine(p) ? <Trash2 aria-hidden /> : <LogOut aria-hidden />}
              {isMine(p) ? t('actions.delete') : t('actions.leave')}
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {p.canEdit ? (
              <DropdownMenuItem onClick={() => handlers.rename(p)}>
                <Pencil aria-hidden />
                {t('rename.action')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => handlers.copy(p)}>
              <Copy aria-hidden />
              {t('copy.action')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => handlers.download(p)}>
              <Download aria-hidden />
              {t('actions.downloadZip')}
            </DropdownMenuItem>
            {driveOn && p.remoteId === null && p.localId !== null ? (
              <DropdownMenuItem onClick={() => handlers.saveToDrive(p)} {...saveToDriveProps} disabled={linking !== null}>
                <CloudUpload aria-hidden />
                {t('drive.saveToDrive')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => handlers.archive(p, !archived)}>
              {archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
              {archived ? t('actions.unarchive') : t('actions.archive')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => handlers.trash(p, true)}>
              <Trash2 aria-hidden />
              {t('actions.trash')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
