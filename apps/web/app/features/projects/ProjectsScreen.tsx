import {
  NewerFormatError,
  NotAProjectFileError,
  ProjectNameError,
  ReadOnlyProjectError,
  RemoteAuthError,
  RemoteNetworkError,
  MAX_PROJECT_NAME_LENGTH,
} from '@core/application';
import {
  counts,
  visibleProjects,
  withProjectsArchived,
  withProjectsTagged,
  withProjectsTrashed,
  withTag,
  withTagChanged,
  withoutTag,
  type ListFilter,
  type ListSort,
  type ListedProject,
  type Organization,
  type Tag,
} from '@core/domain';
import { useT } from '@lib/i18n';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Skeleton } from '@lib/ui';
import { ChevronDown, FileArchive, FilePlus2, FileText, FolderOpen, LayoutTemplate, Search, Upload, X } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { prepareSignIn, signInFromClick } from '../drive/hooks';
import { AppHeader } from '../settings/AppHeader';
import { httpTemplateCatalog, type TemplateCatalog } from '../templates/catalog';
import { TemplateGallery } from '../templates/TemplateGallery';
import { DriveNotice } from './DriveNotice';
import { ALL, DEFAULT_SORT, PAGE_SIZE, downloadName, freshColor, listActions, listOf, nextSort, removalKinds, sameFilter } from './model';
import { CopyProjectDialog, ImportReportDialog, NewProjectDialog, RemoveDialog, RenameProjectDialog, type ImportReport } from './ProjectDialogs';
import { ProjectTable, type RowHandlers } from './ProjectTable';
import { SelectionBar } from './SelectionBar';
import { SideList } from './SideList';
import { DeleteTagDialog, TagDialog, type TagDialogState } from './TagDialogs';
import { useProjectList } from './useProjectList';

function isZip(file: File): boolean {
  return /\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
}

/** The project name an imported zip gets: its file name without `.zip`. */
export function nameFromZip(fileName: string): string {
  return fileName.replace(/\.zip$/i, '').trim() || fileName;
}

function saveBytes(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function newTagId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `tag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export interface ProjectsScreenProps {
  /** "Now" for the "edited 5 minutes ago" texts; stories fix it. */
  now?: () => number;
  /** The templates gallery's data; the build's static files by default (stories pass their own). */
  templates?: TemplateCatalog;
}

/**
 * `/projects`: the dashboard. One list of the projects in this browser and in
 * the account's Google Drive (App.projects), with Overleaf's five lists, tags,
 * search, the three sorts, actions on a selection, and 20 rows at a time. The
 * rules of the lists are @core/domain's; this screen only arranges them.
 */
export function ProjectsScreen({ now = Date.now, templates }: ProjectsScreenProps) {
  const t = useT('projects');
  const { i18n } = useTranslation();
  const { app, drive: driveServices } = useServices();
  const navigate = useNavigate();
  const catalog = useMemo(() => templates ?? httpTemplateCatalog(), [templates]);
  const list = useProjectList(app, driveServices !== null);
  const { projects, organization } = list;
  const driveOn = driveServices !== null;

  const [filter, setFilter] = useState<ListFilter>(ALL);
  const [sort, setSort] = useState<ListSort>(DEFAULT_SORT);
  const [query, setQuery] = useState('');
  const searched = useDeferredValue(query);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const [creating, setCreating] = useState<'blank' | 'template' | null>(null);
  const [renaming, setRenaming] = useState<ListedProject | null>(null);
  const [copying, setCopying] = useState<ListedProject | null>(null);
  const [removing, setRemoving] = useState<readonly ListedProject[] | null>(null);
  const [tagDialog, setTagDialog] = useState<TagDialogState | null>(null);
  const [deletingTag, setDeletingTag] = useState<Tag | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const tableBox = useRef<HTMLDivElement>(null);
  /** Where focus goes when the open dialog closes: the control it came from, if it is still there. */
  const returnTo = useRef<() => HTMLElement | null>(() => null);
  const finalFocus = useCallback(() => returnTo.current() ?? listHeading.current, []);
  /** After "Show more": the index of the first new row, to focus it. */
  const focusRow = useRef<number | null>(null);
  const headingId = useId();

  // A tag deleted (here or in another tab) while its list is shown: back to all projects.
  const shownFilter: ListFilter = 'tag' in filter && filter.tag !== null && !organization.tags.some((g) => g.id === filter.tag) ? ALL : filter;

  const visible = useMemo(
    () => (projects ? visibleProjects(projects, organization, { filter: shownFilter, sort, query: searched }) : []),
    [projects, organization, shownFilter, sort, searched],
  );
  const tally = useMemo(() => (projects ? counts(projects, organization) : null), [projects, organization]);
  const shown = visible.slice(0, limit);
  const chosen = useMemo(() => visible.filter((p) => selected.has(p.key)), [visible, selected]);
  const chosenKeys = useMemo(() => chosen.map((p) => p.key), [chosen]);
  const shownSelected = shown.filter((p) => selected.has(p.key)).length;
  const allShown = shownSelected === 0 ? 'none' : shownSelected === shown.length ? 'all' : 'some';
  const actions = listActions(shownFilter);
  const kinds = removalKinds(chosen);

  useEffect(() => {
    const index = focusRow.current;
    if (index === null) return;
    focusRow.current = null;
    tableBox.current?.querySelectorAll<HTMLElement>('tbody tr')[index]?.querySelector<HTMLElement>('input[type="checkbox"]')?.focus();
  }, [limit]);

  /** A change of list, tag or search clears the selection and starts again at 20 rows. */
  const changeView = (next: { filter?: ListFilter; query?: string }) => {
    if (next.filter !== undefined) setFilter(next.filter);
    if (next.query !== undefined) setQuery(next.query);
    setSelected(new Set());
    setLimit(PAGE_SIZE);
  };

  /** Rows left the list (archived, trashed, deleted): focus goes to the list's heading. */
  const afterRowsLeft = () => {
    setSelected(new Set());
    requestAnimationFrame(() => listHeading.current?.focus());
  };

  const fromRow = (key: string) => () => tableBox.current?.querySelector<HTMLElement>(`[data-row-actions="${CSS.escape(key)}"]`) ?? null;
  const fromBar = () => () => document.querySelector<HTMLElement>('[data-slot="selection-bar"] button') ?? null;

  const organize = async (change: (o: Organization) => Organization, done: string | null): Promise<boolean> => {
    try {
      await app.projects.organize(change);
      list.refreshOrganization();
      if (done) toast.success(done);
      return true;
    } catch {
      toast.error(t('organize.failed'));
      return false;
    }
  };

  const archive = async (keys: readonly string[], on: boolean) => {
    if (await organize((o) => withProjectsArchived(o, keys, on), on ? t('done.archived', { count: keys.length }) : t('done.unarchived', { count: keys.length }))) afterRowsLeft();
  };
  const trash = async (keys: readonly string[], on: boolean) => {
    if (await organize((o) => withProjectsTrashed(o, keys, on), on ? t('done.trashed', { count: keys.length }) : t('done.restored', { count: keys.length }))) afterRowsLeft();
  };
  const tag = (keys: readonly string[], tagId: string, on: boolean) => {
    const name = organization.tags.find((g) => g.id === tagId)?.name ?? '';
    void organize((o) => withProjectsTagged(o, keys, tagId, on), on ? t('done.tagged', { name, count: keys.length }) : t('done.untagged', { name, count: keys.length }));
  };

  const download = async (targets: readonly ListedProject[]) => {
    if (targets.length === 0) return;
    setBusy(true);
    const pending = toast.loading(t('download.preparing', { count: targets.length }));
    let failed = 0;
    for (const p of targets) {
      try {
        const zip = await app.projects.exportZip(p.key);
        saveBytes(zip.bytes, downloadName(zip.name || p.name, 'zip'));
      } catch {
        failed++;
        toast.error(t('download.failed', { name: p.name }));
      }
    }
    setBusy(false);
    if (failed === 0) toast.success(t('download.done', { count: targets.length }), { id: pending });
    else toast.dismiss(pending);
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    const gone: string[] = [];
    let deleted = 0;
    let left = 0;
    for (const p of removing) {
      try {
        const outcome = await app.projects.deleteOrLeave(p.key);
        gone.push(p.key);
        if (outcome === 'deleted') deleted++;
        else left++;
      } catch (error) {
        // Nothing was removed for this one: Drive refused or could not be reached, so the row stays.
        toast.error(
          error instanceof RemoteNetworkError
            ? t('remove.offlineFailed', { name: p.name })
            : error instanceof RemoteAuthError
              ? t('remove.refused', { name: p.name })
              : t('remove.failed', { name: p.name }),
        );
      }
    }
    setBusy(false);
    setRemoving(null);
    list.forget(gone);
    list.refreshOrganization();
    if (deleted > 0) toast.success(t('done.deleted', { count: deleted }));
    if (left > 0) toast.success(t('done.left', { count: left }));
    afterRowsLeft();
  };

  const rename = async (p: ListedProject, name: string): Promise<string | null> => {
    try {
      await app.projects.rename(p.key, name);
    } catch (error) {
      if (error instanceof ReadOnlyProjectError) return t('rename.readOnly');
      if (error instanceof ProjectNameError) return t('names.invalid', { max: MAX_PROJECT_NAME_LENGTH });
      if (error instanceof RemoteNetworkError || error instanceof RemoteAuthError) return t('rename.driveFailed');
      return t('rename.failed');
    }
    setRenaming(null);
    list.reload();
    return null;
  };

  const copy = async (p: ListedProject, name: string): Promise<string | null> => {
    try {
      const id = await app.projects.copy(p.key, name);
      setCopying(null);
      void navigate(`/p/${id}`);
      return null;
    } catch (error) {
      if (error instanceof ProjectNameError) return t('names.invalid', { max: MAX_PROJECT_NAME_LENGTH });
      if (error instanceof RemoteNetworkError || error instanceof RemoteAuthError) return t('copy.driveFailed');
      return t('copy.failed');
    }
  };

  const openRemote = async (p: ListedProject) => {
    if (p.remoteId === null) return;
    setOpening(p.remoteId);
    try {
      const id = await app.openRemoteProject(p.remoteId);
      void navigate(`/p/${id}`);
    } catch (error) {
      toast.error(
        error instanceof NotAProjectFileError
          ? t('drive.notAProject', { name: p.name })
          : error instanceof NewerFormatError
            ? t('drive.newerFormat', { name: p.name })
            : t('drive.openFailed', { name: p.name }),
      );
      if (error instanceof RemoteAuthError) list.reload();
    } finally {
      setOpening(null);
    }
  };

  /** "Save to Google Drive" on a project only in this browser: signs in first when needed, then creates the Drive file. */
  const saveToDrive = (p: ListedProject) => {
    const localId = p.localId;
    if (localId === null) return;
    // Straight from the click: the sign-in window may open only inside the gesture.
    const signedIn = app.auth.token() !== null ? Promise.resolve(true) : signInFromClick(app.auth);
    void (async () => {
      let ok: boolean;
      try {
        ok = await signedIn;
      } catch {
        toast.error(t('common:account.signInFailed'));
        return;
      }
      if (!ok) return;
      setLinking(localId);
      const pending = toast.loading(t('drive.linking', { name: p.name }));
      try {
        const session = await app.openProject(localId);
        try {
          await session.linkToRemote();
        } finally {
          await session.close();
        }
        toast.success(t('drive.linked', { name: p.name }), { id: pending });
      } catch {
        toast.error(t('drive.linkFailed', { name: p.name }), { id: pending });
      } finally {
        setLinking(null);
        list.reload();
      }
    })();
  };

  const importFile = async (file: File) => {
    if (!isZip(file)) {
      toast.error(t('import.notZip', { name: file.name }));
      return;
    }
    const name = nameFromZip(file.name);
    setImporting(name);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await app.importZip(name, bytes);
      if (result.skipped.length === 0) {
        void navigate(`/p/${result.id}`);
        return;
      }
      setReport({ id: result.id, name, skipped: result.skipped });
      list.reload();
    } catch {
      toast.error(t('import.failed', { name: file.name }));
    } finally {
      setImporting(null);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void importFile(file);
  };

  const signIn = () => {
    signInFromClick(app.auth).catch(() => toast.error(t('common:account.signInFailed')));
  };

  const handlers: RowHandlers = {
    openRemote: (p) => void openRemote(p),
    rename: (p) => {
      returnTo.current = fromRow(p.key);
      setRenaming(p);
    },
    copy: (p) => {
      returnTo.current = fromRow(p.key);
      setCopying(p);
    },
    download: (p) => void download([p]),
    saveToDrive,
    archive: (p, on) => void archive([p.key], on),
    trash: (p, on) => void trash([p.key], on),
    remove: (p) => {
      returnTo.current = fromRow(p.key);
      setRemoving([p]);
    },
  };

  const openNew = (kind: 'blank' | 'template') => {
    returnTo.current = () => newButton.current;
    setCreating(kind);
  };

  const language = i18n.language;
  const loadingList = projects === null || (projects.length === 0 && list.drive === 'loading');
  const firstVisit = !loadingList && projects.length === 0;
  const listName = 'list' in shownFilter ? t(`lists.${shownFilter.list}`) : shownFilter.tag === null ? t('tags.none') : (organization.tags.find((g) => g.id === shownFilter.tag)?.name ?? '');
  const tagOf = (id: string) => organization.tags.find((g) => g.id === id);

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main
        id="main"
        className="relative mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-6"
        onDragEnter={(e) => {
          if (e.dataTransfer.types.includes('Files')) setDragging(true);
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
            <p className="text-sm text-muted-foreground">{driveOn ? t('storageNoteDrive') : t('storageNote')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={importing !== null}>
              <Upload aria-hidden />
              {t('import.button')}
            </Button>
            <NewProjectMenu buttonRef={newButton} onBlank={() => openNew('blank')} onTemplate={() => openNew('template')} />
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              data-testid="import-zip-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importFile(file);
              }}
            />
          </div>
        </div>

        {importing !== null ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            {t('import.inProgress', { name: importing })}
          </p>
        ) : null}
        {list.storeFailed ? (
          <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {t('common:errors.storageUnavailable')}
          </p>
        ) : null}

        <div data-slot="project-list" data-status={list.drive} className="flex min-w-0 flex-col gap-5">
          <DriveNotice drive={list.drive} onSignIn={signIn} onRetry={list.reload} signInProps={prepareSignIn(app.auth)} />
          {firstVisit ? (
            <EmptyState onBlank={() => openNew('blank')} onTemplate={() => openNew('template')} onImport={() => fileInput.current?.click()} />
          ) : (
            <div className="grid min-w-0 gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
              <SideList
                filter={shownFilter}
                counts={tally}
                tags={organization.tags}
                onFilter={(f) => {
                  if (!sameFilter(f, shownFilter)) changeView({ filter: f });
                }}
                onNewTag={() => {
                  returnTo.current = () => document.querySelector<HTMLElement>('[data-slot="side-list"] [data-new-tag]');
                  setTagDialog({ kind: 'new', applyTo: [] });
                }}
                onEditTag={(g, focus) => {
                  returnTo.current = () => document.querySelector<HTMLElement>(`[data-tag-options="${CSS.escape(g.id)}"]`);
                  setTagDialog({ kind: 'edit', tag: g, focus });
                }}
                onDeleteTag={(g) => {
                  returnTo.current = () => null;
                  setDeletingTag(g);
                }}
              />
              <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <h2 id={headingId} ref={listHeading} tabIndex={-1} className="min-w-0 max-w-full truncate text-base font-semibold outline-none" title={listName}>
                    {listName}
                  </h2>
                  {!loadingList ? (
                    <span className="text-sm text-muted-foreground tabular-nums" data-slot="list-count">
                      {t('list.count', { count: visible.length })}
                    </span>
                  ) : null}
                  <SearchBox
                    value={query}
                    onChange={(q) => changeView({ query: q })}
                  />
                </div>
                {chosen.length > 0 ? (
                  <SelectionBar
                    count={chosen.length}
                    keys={chosenKeys}
                    actions={actions}
                    organization={organization}
                    kinds={kinds}
                    busy={busy}
                    onDownload={() => void download(chosen)}
                    onArchive={(on) => void archive(chosenKeys, on)}
                    onTrash={(on) => void trash(chosenKeys, on)}
                    onTag={(id, on) => tag(chosenKeys, id, on)}
                    onNewTag={() => {
                      returnTo.current = () => document.querySelector<HTMLElement>('[data-slot="selection-tags"]');
                      setTagDialog({ kind: 'new', applyTo: chosenKeys });
                    }}
                    onRemove={() => {
                      returnTo.current = fromBar();
                      setRemoving(chosen);
                    }}
                    onClear={() => {
                      setSelected(new Set());
                      listHeading.current?.focus();
                    }}
                  />
                ) : null}
                {/* The selection count, said once when it changes. */}
                <p className="sr-only" role="status" data-slot="selection-announcement">
                  {chosen.length > 0 ? t('selection.count', { count: chosen.length }) : ''}
                </p>
                <div ref={tableBox} className="min-w-0">
                  {loadingList ? (
                    <div className="flex flex-col gap-2" aria-busy="true" role="status" aria-label={t('list.loading')}>
                      <Skeleton className="h-10" />
                      <Skeleton className="h-12" />
                      <Skeleton className="h-12" />
                      <Skeleton className="h-12" />
                    </div>
                  ) : visible.length === 0 ? (
                    <ListEmpty filter={shownFilter} query={searched} tagName={'tag' in shownFilter && shownFilter.tag !== null ? (tagOf(shownFilter.tag)?.name ?? '') : ''} onClearSearch={() => changeView({ query: '' })} />
                  ) : (
                    <ProjectTable
                      rows={shown}
                      headingId={headingId}
                      list={listOf(shownFilter)}
                      organization={organization}
                      selected={selected}
                      allShown={allShown}
                      onToggle={(key, on) =>
                        setSelected((s) => {
                          const next = new Set(s);
                          if (on) next.add(key);
                          else next.delete(key);
                          return next;
                        })
                      }
                      onToggleAll={(on) =>
                        setSelected((s) => {
                          const next = new Set(s);
                          for (const p of shown) {
                            if (on) next.add(p.key);
                            else next.delete(p.key);
                          }
                          return next;
                        })
                      }
                      sort={sort}
                      onSort={(by) => setSort((s) => nextSort(s, by))}
                      now={now()}
                      language={language}
                      driveOn={driveOn}
                      opening={opening}
                      linking={linking}
                      handlers={handlers}
                      saveToDriveProps={prepareSignIn(app.auth)}
                    />
                  )}
                </div>
                {visible.length > shown.length ? (
                  <div className="flex flex-wrap items-center justify-center gap-3 py-2">
                    <span className="text-sm text-muted-foreground">{t('list.showing', { shown: shown.length, count: visible.length })}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        focusRow.current = shown.length;
                        setLimit((n) => n + PAGE_SIZE);
                      }}
                    >
                      {t('list.showMore')}
                    </Button>
                  </div>
                ) : null}
              </section>
            </div>
          )}
        </div>

        {dragging ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-primary/60 bg-background/90 text-sm font-medium"
          >
            <span className="flex items-center gap-2">
              <FileArchive className="size-4" aria-hidden />
              {t('import.dropActive')}
            </span>
          </div>
        ) : null}
      </main>

      <NewProjectDialog
        open={creating === 'blank'}
        finalFocus={finalFocus}
        onClose={() => setCreating(null)}
        onCreate={async (name) => {
          try {
            const id = await app.createProject(name);
            setCreating(null);
            void navigate(`/p/${id}`);
            return null;
          } catch {
            return t('new.failed');
          }
        }}
      />
      <TemplateGallery open={creating === 'template'} onOpenChange={(o) => setCreating(o ? 'template' : null)} catalog={catalog} finalFocus={finalFocus} />
      <RenameProjectDialog project={renaming} onClose={() => setRenaming(null)} onRename={rename} finalFocus={finalFocus} />
      <CopyProjectDialog project={copying} onClose={() => setCopying(null)} onCopy={copy} finalFocus={finalFocus} />
      <RemoveDialog projects={removing} busy={busy} onClose={() => setRemoving(null)} onConfirm={() => void remove()} finalFocus={finalFocus} />
      <TagDialog
        state={tagDialog}
        tags={organization.tags}
        defaultColor={freshColor(organization)}
        onClose={() => setTagDialog(null)}
        finalFocus={finalFocus}
        onSave={async (state, value) => {
          if (state.kind === 'new') {
            const id = newTagId();
            const applyTo = state.applyTo;
            const ok = await organize(
              (o) => {
                const added = withTag(o, value, id);
                return applyTo.length > 0 ? withProjectsTagged(added, applyTo, id, true) : added;
              },
              applyTo.length > 0 ? t('done.tagged', { name: value.name, count: applyTo.length }) : t('done.tagCreated', { name: value.name }),
            );
            if (ok) setTagDialog(null);
          } else {
            const ok = await organize((o) => withTagChanged(o, state.tag.id, value), t('done.tagChanged', { name: value.name }));
            if (ok) setTagDialog(null);
          }
        }}
      />
      <DeleteTagDialog
        tag={deletingTag}
        count={deletingTag ? countTagged(organization, deletingTag.id) : 0}
        onClose={() => setDeletingTag(null)}
        finalFocus={finalFocus}
        onConfirm={(g) => {
          setDeletingTag(null);
          if ('tag' in shownFilter && shownFilter.tag === g.id) changeView({ filter: ALL });
          void organize((o) => withoutTag(o, g.id), t('done.tagDeleted', { name: g.name }));
        }}
      />
      <ImportReportDialog report={report} onClose={() => setReport(null)} onOpen={(id) => void navigate(`/p/${id}`)} />
    </div>
  );
}

/** How many projects carry a tag, in every list (deleting the tag takes it off all of them). */
function countTagged(organization: Organization, tagId: string): number {
  let n = 0;
  for (const ids of Object.values(organization.tagged)) if (ids.includes(tagId)) n++;
  return n;
}

function SearchBox({ value, onChange }: { value: string; onChange(value: string): void }) {
  const t = useT('projects');
  return (
    <InputGroup className="ms-auto w-full sm:w-64" data-slot="project-search">
      <InputGroupAddon align="inline-start">
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput type="search" value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('search.label')} placeholder={t('search.placeholder')} maxLength={200} />
      {value !== '' ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="icon-xs" aria-label={t('search.clear')} onClick={() => onChange('')}>
            <X aria-hidden />
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

function NewProjectMenu({ buttonRef, onBlank, onTemplate }: { buttonRef?: Ref<HTMLButtonElement>; onBlank(): void; onTemplate(): void }) {
  const t = useT('projects');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={buttonRef} />}>
        <FilePlus2 aria-hidden />
        {t('new.button')}
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onClick={onBlank}>
          <FileText aria-hidden />
          {t('new.blank')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onTemplate}>
          <LayoutTemplate aria-hidden />
          {t('new.fromTemplate')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EmptyState({ onBlank, onTemplate, onImport }: { onBlank(): void; onTemplate(): void; onImport(): void }) {
  const t = useT('projects');
  return (
    <div data-slot="first-visit" className="flex flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <FolderOpen className="size-5" aria-hidden />
      </span>
      <div className="flex max-w-sm flex-col gap-1">
        <h2 className="text-base font-medium">{t('empty.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('empty.body')}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={onImport}>
          <Upload aria-hidden />
          {t('import.button')}
        </Button>
        <Button variant="outline" onClick={onTemplate}>
          <LayoutTemplate aria-hidden />
          {t('new.fromTemplate')}
        </Button>
        <Button onClick={onBlank}>
          <FilePlus2 aria-hidden />
          {t('new.blank')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('import.dropTarget')}</p>
    </div>
  );
}

/** An empty list says why, by what is shown: nothing found, an empty tag, an empty trash. */
function ListEmpty({ filter, query, tagName, onClearSearch }: { filter: ListFilter; query: string; tagName: string; onClearSearch(): void }) {
  const t = useT('projects');
  let title: string;
  let body: ReactNode;
  let kind: string;
  if (query.trim() !== '') {
    kind = 'no-match';
    title = t('emptyList.noMatch', { query: query.trim() });
    body = (
      <Button variant="outline" size="sm" onClick={onClearSearch}>
        {t('search.clear')}
      </Button>
    );
  } else if ('tag' in filter) {
    kind = filter.tag === null ? 'untagged' : 'tag';
    title = filter.tag === null ? t('emptyList.untagged') : t('emptyList.tag', { name: tagName });
    body = filter.tag === null ? null : <p className="text-sm text-muted-foreground">{t('emptyList.tagHint')}</p>;
  } else {
    kind = filter.list;
    title = t(`emptyList.${filter.list}`);
    body = filter.list === 'trashed' || filter.list === 'archived' ? <p className="text-sm text-muted-foreground">{t(`emptyList.${filter.list}Hint`)}</p> : null;
  }
  return (
    <div data-slot="list-empty" data-kind={kind} className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
      <p className="max-w-md text-sm font-medium break-words">{title}</p>
      {body}
    </div>
  );
}
